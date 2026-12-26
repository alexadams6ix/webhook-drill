import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';

export const SECRET = 'whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw';

/**
 * A receiver for Standard Webhooks that does everything right, unless it is told to make a mistake.
 *
 * @returns {Promise<{ url: string, handled: object[], close: () => void }>}
 */
export function receiver(mistakes = {}) {
  const key = Buffer.from(SECRET.slice('whsec_'.length), 'base64');
  const seen = new Set();
  const handled = [];

  function judge({ headers }, raw) {
    if (mistakes.checksNothing) return 204;
    const { 'webhook-id': id, 'webhook-timestamp': timestamp, 'webhook-signature': signatures } = headers;
    if (mistakes.stumblesWithoutSignature && signatures.length === 0) return 401;
    if (!id || !timestamp || !signatures) return 401;
    if (mistakes.onlyLooksForSignature) return 204;
    if (!mistakes.forgetsTheTime && Math.abs(Date.now() / 1000 - Number(timestamp)) > 300) return 401;

    const body = mistakes.writesJsonAgain ? JSON.stringify(JSON.parse(raw)) : mistakes.writesJsonLikePython ? likePython(JSON.parse(raw)) : raw;
    const expected = createHmac('sha256', key).update(`${id}.${timestamp}.${body}`).digest();
    const fits = (one) => {
      const got = Buffer.from(one.replace('v1,', ''), 'base64');
      if (!mistakes.forgetsTheLength && !mistakes.stops && got.length !== expected.length) return false;
      return timingSafeEqual(got, expected);
    };
    const given = signatures.split(' ');
    if (!(mistakes.readsOneSignature ? fits(given[0]) : given.some(fits))) return 401;

    const event = JSON.parse(raw);
    if (seen.has(id)) return mistakes.refusesRepeats ? 409 : 204;
    seen.add(id);
    if (mistakes.refusesNewFields && Object.keys(event).some((name) => !['type', 'timestamp', 'data'].includes(name))) return 422;
    if (!['invoice.paid', 'invoice.failed'].includes(event.type)) return mistakes.refusesNewEvents ? 400 : 204;
    handled.push(event);
    return 204;
  }

  const server = createServer(async (request, response) => {
    const parts = [];
    for await (const part of request) parts.push(part);
    let status;
    try {
      status = judge(request, Buffer.concat(parts).toString());
    } catch (error) {
      // Without a try/catch around it, one bad request ends the whole program.
      if (mistakes.stops && error instanceof RangeError) {
        server.close();
        server.closeAllConnections();
        return;
      }
      status = 500;
    }
    setTimeout(() => response.writeHead(status).end(), mistakes.takesLong ? 1500 : 0);
  });
  return new Promise((done) => {
    server.listen(0, '127.0.0.1', () => done({
      url: `http://127.0.0.1:${server.address().port}/webhooks`,
      handled,
      close() { server.close(); server.closeAllConnections(); },
    }));
  });
}

/** json.dumps(value) as Python writes it, for plain values. */
function likePython(value) {
  if (Array.isArray(value)) return `[${value.map(likePython).join(', ')}]`;
  if (value && typeof value === 'object') return `{${Object.entries(value).map(([key, one]) => `${JSON.stringify(key)}: ${likePython(one)}`).join(', ')}}`;
  return JSON.stringify(value);
}

/**
 * The receiver out of Imagera's guide, https://platform.imagera.ai/docs/webhooks, word for word.
 */
export function verifyImageraWebhook(rawBody, headers, secret) {
  const id = headers["imagera-webhook-id"];
  const ts = headers["imagera-webhook-timestamp"];
  const sig = headers["imagera-webhook-signature"] || "";
  if (!id || !ts || Math.abs(Date.now() / 1000 - Number(ts)) > 300) return false;
  const hash = createHash("sha256").update(rawBody).digest("hex");
  const expected = createHmac("sha256", secret).update(`v1\n${id}\n${ts}\n${hash}`).digest();
  return sig.split(/\s+/).filter((p) => p.startsWith("v1=")).some((p) => {
    const got = Buffer.from(p.slice(3), "hex");
    return got.length === expected.length && timingSafeEqual(got, expected);
  });
}

/** Any function that says yes or no, as a server. */
export function serverFor(verify) {
  const server = createServer(async (request, response) => {
    const parts = [];
    for await (const part of request) parts.push(part);
    let status = 401;
    try {
      if (await verify(Buffer.concat(parts).toString(), request.headers)) status = 200;
    } catch {
      // The official libraries throw when a signature does not fit.
    }
    response.writeHead(status).end();
  });
  return new Promise((done) => {
    server.listen(0, '127.0.0.1', () => done({ url: `http://127.0.0.1:${server.address().port}/`, close() { server.close(); server.closeAllConnections(); } }));
  });
}
