import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import { kind } from './document.js';
import { SCHEMES } from './schemes.js';

const HOUR = 3600;
const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);
const ways = {
  plain: (body) => JSON.stringify(body),
  // Spaces, line breaks and "\/" are gone as soon as somebody parses the JSON and writes it again.
  otherwise: (body) => JSON.stringify(body, null, 3).replaceAll('/', '\\/'),
  // What Python's json.dumps makes of it.
  python: (body) => JSON.stringify(body, null, 1).replace(/\n */g, ' ').replace(/([[{]) /g, '$1').replace(/ ([\]}])/g, '$1'),
};

/** The same kind of id, but a new one: "evt_1a2b3c4d" becomes "evt_9f0c7e2a". */
function freshId(old) {
  if (/^[0-9a-f]{8}-([0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(old)) return randomUUID();
  const start = old.lastIndexOf('_') + 1;
  if (old.length - start < 8) return `${old.slice(0, start)}${randomBytes(12).toString('hex')}`;
  const sign = (all) => () => all[randomInt(all.length)];
  return old.slice(0, start) + old.slice(start).replace(/[0-9]/g, sign('0123456789')).replace(/[a-z]/g, sign('abcdef')).replace(/[A-Z]/g, sign('ABCDEF'));
}

/** An event the way it would come in for the first time. Receivers that sort out repeated ones by an id in the body see a new one. */
function fresh(event) {
  const key = isObject(event.body) && ['event_id', 'eventId', 'id'].find((name) => typeof event.body[name] === 'string');
  return { ...event, id: `msg_${randomBytes(12).toString('hex')}`, body: key ? { ...event.body, [key]: freshId(event.body[key]) } : event.body };
}

/**
 * Practises with a receiver. Yields { check, event, ok, status, ms, why } for every check, as soon as it is known; `ok` is
 * null when nothing can be said, and `why` tells what to change.
 *
 * @param {object} plan
 * @param {{ name: string, body: any, headers?: object }[]} plan.events the first one is also used for the tricks
 * @param {string} plan.url where the receiver takes events
 * @param {string} plan.secret the one the receiver checks with
 * @param {string | object} [plan.scheme] a name out of SCHEMES, or a scheme of your own
 * @param {object} [plan.headers] sent along every time
 * @param {number} [plan.timeout] seconds the receiver has to answer
 */
export async function* drill({ events, url, secret, scheme = 'standard', headers = {}, timeout = 10 }) {
  const how = typeof scheme === 'string' ? SCHEMES[scheme] : scheme;
  if (!how) throw new Error(`There is no scheme "${scheme}". There are ${Object.keys(SCHEMES).join(', ')}.`);
  if (!events.length) throw new Error('There is no event to send.');

  async function send(event, { write = ways.plain, secrets = [secret], age = 0, macs, sent = event.body, unsigned = false } = {}) {
    const facts = { id: event.id, name: event.name, timestamp: String(Math.floor(Date.now() / 1000) - age), body: write(event.body) };
    const signature = unsigned ? {} : how.headers(facts, macs ?? secrets.map((one) => how.mac(one, facts)));
    const start = performance.now();
    const took = () => Math.round(performance.now() - start);
    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'user-agent': 'webhook-drill', ...event.headers, ...headers, ...signature },
        body: write(sent),
        redirect: 'manual',
        signal: AbortSignal.timeout(timeout * 1000),
      });
      await response.arrayBuffer();
      return { status: response.status, ms: took() };
    } catch (error) {
      const code = error.name === 'TimeoutError' ? 'TIMEOUT' : error.cause?.code ?? error.message;
      return { status: code === 'TIMEOUT' ? `no answer in ${timeout} s` : `no answer (${code})`, code, ms: took() };
    }
  }

  const why = ({ status, code }) => {
    if (code === 'ECONNREFUSED') return `Nothing listens at ${url}.`;
    if (code === 'TIMEOUT') return 'Senders wait for a few seconds only. Answer first, work afterwards.';
    if (code) return 'The connection ended without an answer.';
    if (status >= 300 && status < 400) return 'Senders do not follow redirects. Give them the address it leads to.';
    if (status >= 500) return 'Your server stumbled over it. Its own log says where.';
    return 'Your server should take this one. Check the secret, the scheme and the address.';
  };
  const took = ({ status }) => status >= 200 && status < 300;
  const refused = ({ status }) => status >= 400 && status < 500;
  const [first] = events;

  // 1. Every event of the document, once, as it is meant to come in.
  for (const event of events) {
    const answer = await send(fresh(event));
    const result = { check: 'a real event', event: event.name, ...(event.example && { example: event.example }), ok: took(answer), ...answer };
    if (!result.ok) {
      result.why = why(answer);
      // Refused only because of the way it is written? Then the reason is known.
      if (event === first && refused(answer) && took(await send(fresh(event), { write: ways.python }))) result.why = REWRITTEN;
    }
    yield result;
    // Whoever refuses real events refuses forged ones as well. That would prove nothing.
    if (event === first && !result.ok) return;
  }

  const wants = (check, accept, lesson, answer) => {
    const ok = answer.status === 429 ? null : accept ? took(answer) : refused(answer);
    if (ok) return { check, event: first.name, ok, ...answer };
    let reason = lesson;
    if (ok === null) reason = 'Too many requests, says your server. Switch that limit off for the drill, then ask again.';
    else if (!accept && !took(answer)) reason = 'Your server did not take it, but it stumbled over it. Refuse it with 400 or 401.';
    return { check, event: first.name, ok, ...answer, why: reason };
  };

  // 2. Things that happen to every receiver one day. It has to take them.
  const again = fresh(first);
  await send(again);
  yield wants('the same event again', true, 'Senders repeat an event when your answer got lost. Answer 2xx to one you have handled already, or it comes again and again.', await send(again));
  yield wants('the same JSON, written differently', true, REWRITTEN, await send(fresh(first), { write: ways.otherwise }));
  if (isObject(first.body)) {
    const more = fresh(first);
    more.body = { ...more.body, webhook_drill: 'a field you have never seen' };
    yield wants('an event with a new field', true, 'APIs get new fields over time. Leave the ones you do not know alone.', await send(more));
  }
  const field = kind(first.body);
  if (field || how.named) {
    const unknown = { ...fresh(first), name: 'webhook_drill.unknown' };
    if (field) unknown.body = { ...unknown.body, [field]: unknown.name };
    yield wants('an event you do not know', true, 'APIs get new events over time. Answer 2xx to one you do not need, or the sender tries again and may switch your address off.', await send(unknown));
  }
  const other = `whsec_${randomBytes(24).toString('base64')}`;
  if (how.several) yield wants('two signatures, the second one fits', true, 'While a secret is replaced, events carry a signature with the old and one with the new secret. One that fits is enough.', await send(fresh(first), { secrets: [other, secret] }));

  // 3. Things nobody sends by accident. It has to refuse them.
  yield wants('no signature', false, 'Anybody who knows the address can send you events. Check the signature before anything else.', await send(fresh(first), { unsigned: true }));
  yield wants('signed with another secret', false, 'There is a signature, but nobody checks it.', await send(fresh(first), { secrets: [other] }));
  const changed = fresh(first);
  yield wants('changed after signing', false, 'The signature is right, but for another body. Make it from the bytes you received and compare.', await send(changed, { sent: isObject(changed.body) ? { ...changed.body, webhook_drill: 'changed' } : [changed.body] }));
  if (how.dated) yield wants('an hour old', false, 'Whoever gets hold of an event can send it to you again at any time. Refuse what is older than five minutes.', await send(fresh(first), { age: HOUR }));

  const broken = await send(fresh(first), { macs: ['short'] });
  const alive = await send(fresh(first));
  const result = wants('a signature cut short', false, 'There is a signature, but nobody checks it.', broken);
  if (!result.ok && !took(broken)) result.why = 'Your server stumbled over it. In Node.js, timingSafeEqual throws when the lengths differ: compare those first.';
  if (!took(alive)) Object.assign(result, { ok: false, why: `Your server did not take a real event afterwards (${alive.status}). One bad request must not stop it.` });
  yield result;
}

const REWRITTEN = 'Your server checks the signature against JSON it has parsed and written again. Check the bytes as they came in.';
