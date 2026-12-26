import assert from 'node:assert/strict';
import { test } from 'node:test';
import { verify as verifyGitHub } from '@octokit/webhooks-methods';
import { Webhook } from 'standardwebhooks';
import Stripe from 'stripe';
import { drill, SCHEMES } from '../src/index.js';
import { receiver, SECRET, serverFor, verifyImageraWebhook } from './receiver.js';

const EVENTS = [
  { name: 'invoice.paid', body: { type: 'invoice.paid', timestamp: '2026-12-26T12:00:00Z', data: { id: 'in_1', total: 12.5, note: 'a/b' } } },
  { name: 'invoice.failed', body: { type: 'invoice.failed', timestamp: '2026-12-26T12:00:00Z', data: { id: 'in_2', total: 3 } } },
];

async function results(plan) {
  const all = [];
  for await (const result of drill({ events: EVENTS, secret: SECRET, timeout: 1, ...plan })) all.push(result);
  return all;
}
const wrong = (all) => all.filter(({ ok }) => !ok).map(({ check }) => check);

test('a receiver without a mistake passes, and handles a repeated event once', async () => {
  const server = await receiver();
  const all = await results({ url: server.url });
  server.close();
  assert.deepEqual(wrong(all), []);
  assert.deepEqual(all.map(({ check }) => check), [
    'a real event', 'a real event',
    'the same event again', 'the same JSON, written differently', 'an event with a new field', 'an event you do not know',
    'two signatures, the second one fits',
    'no signature', 'signed with another secret', 'changed after signing', 'an hour old', 'a signature cut short',
  ]);
  // Two real ones, the repeated one, the one written differently, the new field, the two signatures, and the last look.
  assert.equal(server.handled.length, 7);
});

const FORGED = ['no signature', 'signed with another secret', 'changed after signing', 'an hour old', 'a signature cut short'];
for (const [mistake, found] of Object.entries({
  checksNothing: FORGED,
  onlyLooksForSignature: FORGED.slice(1),
  forgetsTheTime: ['an hour old'],
  forgetsTheLength: ['a signature cut short'],
  stops: ['a signature cut short'],
  readsOneSignature: ['two signatures, the second one fits'],
  writesJsonAgain: ['the same JSON, written differently'],
  refusesRepeats: ['the same event again'],
  refusesNewFields: ['an event with a new field'],
  refusesNewEvents: ['an event you do not know'],
  stumblesWithoutSignature: ['no signature'],
  takesLong: ['a real event'],
  writesJsonLikePython: ['a real event'],
})) {
  test(`${mistake}: found, and nothing else`, async () => {
    const server = await receiver({ [mistake]: true });
    const all = await results({ url: server.url });
    server.close();
    assert.deepEqual(wrong(all), found);
    for (const { ok, why } of all) assert.equal(typeof why, ok ? 'undefined' : 'string');
  });
}

test('says why a real event is refused when only its writing is the reason', async () => {
  const server = await receiver({ writesJsonLikePython: true });
  const [first, ...rest] = await results({ url: server.url });
  server.close();
  assert.match(first.why, /parsed and written again/);
  assert.deepEqual(rest, []);
});

test('says when nobody is there', async () => {
  const server = await receiver();
  server.close();
  const [first, ...rest] = await results({ url: server.url });
  assert.match(first.why, /Nothing listens/);
  assert.deepEqual(rest, []);
});

test('the official libraries take what is real and refuse the rest', async () => {
  const standard = new Webhook(SECRET);
  const stripe = new Stripe('sk_test_none');
  const libraries = {
    standard: (body, headers) => standard.verify(body, headers),
    stripe: (body, headers) => stripe.webhooks.constructEvent(body, headers['stripe-signature'], SECRET),
    github: (body, headers) => verifyGitHub(SECRET, body, headers['x-hub-signature-256']),
    imagera: (body, headers) => verifyImageraWebhook(body, headers, SECRET),
  };
  for (const [scheme, verify] of Object.entries(libraries)) {
    const server = await serverFor(verify);
    const all = await results({ url: server.url, scheme });
    server.close();
    assert.deepEqual(wrong(all), [], scheme);
  }
});

test('signs like the examples in the guides of the senders', () => {
  const { standard, github, slack } = SCHEMES;
  const paid = { id: 'msg_p5jXN8AQM9LWM0D4loKWxJek', timestamp: '1614265330', body: '{"test": 2432232314}' };
  assert.equal(standard.headers(paid, [standard.mac(SECRET, paid)])['webhook-signature'], 'v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=');
  assert.equal(github.mac("It's a Secret to Everybody", { body: 'Hello, World!' }), '757107ea0eb2509fc211221cce984b8a37570b6d7586c22c46f4379c8b043e17');
  const body = 'token=xyzz0WbapA4vBCDEFasx0q6G&team_id=T1DC2JH3J&team_domain=testteamnow&channel_id=G8PSS9T3V&channel_name=foobar&user_id=U2CERLKJA&user_name=roadrunner&command=%2Fwebhook-collect&text=&response_url=https%3A%2F%2Fhooks.slack.com%2Fcommands%2FT1DC2JH3J%2F397700885554%2F96rGlfmibIGlgcZRskXaIFfN&trigger_id=398738663015.47445629121.803a0bc887a14d10d2c447fce8b6703c';
  assert.equal(slack.mac('8f742231b10e8888abcd99yyyzzz85a5', { timestamp: '1531420618', body }), 'a2114d57b48eac39b9ad189dd8316235a7b4a8d21a10bd27519666489c69b503');
});
