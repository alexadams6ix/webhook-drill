import { createHash, createHmac } from 'node:crypto';

const hmac = (key, text, encoding) => createHmac('sha256', key).update(text).digest(encoding);

const standard = (prefix) => ({
  dated: true,
  several: true,
  mac: (secret, { id, timestamp, body }) => hmac(Buffer.from(secret.replace(/^whsec_/, ''), 'base64'), `${id}.${timestamp}.${body}`, 'base64'),
  headers: ({ id, timestamp }, macs) => ({
    [`${prefix}-id`]: id,
    [`${prefix}-timestamp`]: timestamp,
    [`${prefix}-signature`]: macs.map((mac) => `v1,${mac}`).join(' '),
  }),
});

/**
 * How senders sign. `mac` makes one signature, `headers` puts one or more of them where the receiver looks for them.
 *
 * dated: the time of sending is signed too, so an old event can be told from a new one.
 * several: the header takes more than one signature, for the days in which a secret is being replaced.
 * named: the name of the event stands in a header.
 */
export const SCHEMES = {
  /** https://www.standardwebhooks.com */
  standard: standard('webhook'),
  svix: standard('svix'),

  /** https://docs.stripe.com/webhooks#verify-manually */
  stripe: {
    dated: true,
    several: true,
    mac: (secret, { timestamp, body }) => hmac(secret, `${timestamp}.${body}`, 'hex'),
    headers: ({ timestamp }, macs) => ({ 'stripe-signature': [`t=${timestamp}`, ...macs.map((mac) => `v1=${mac}`)].join(',') }),
  },

  /** https://docs.github.com/webhooks/using-webhooks/validating-webhook-deliveries */
  github: {
    named: true,
    mac: (secret, { body }) => hmac(secret, body, 'hex'),
    headers: ({ id, name }, [mac]) => ({ 'x-github-event': name, 'x-github-delivery': id, 'x-hub-signature-256': `sha256=${mac}` }),
  },

  /** https://docs.slack.dev/authentication/verifying-requests-from-slack */
  slack: {
    dated: true,
    mac: (secret, { timestamp, body }) => hmac(secret, `v0:${timestamp}:${body}`, 'hex'),
    headers: ({ timestamp }, [mac]) => ({ 'x-slack-request-timestamp': timestamp, 'x-slack-signature': `v0=${mac}` }),
  },

  /** https://shopify.dev/docs/apps/build/webhooks/subscribe/https */
  shopify: {
    named: true,
    mac: (secret, { body }) => hmac(secret, body, 'base64'),
    headers: ({ id, name }, [mac]) => ({ 'x-shopify-topic': name, 'x-shopify-webhook-id': id, 'x-shopify-hmac-sha256': mac }),
  },

  /** https://platform.imagera.ai/docs/webhooks */
  imagera: {
    dated: true,
    several: true,
    named: true,
    mac: (secret, { id, timestamp, body }) => hmac(secret, ['v1', id, timestamp, createHash('sha256').update(body).digest('hex')].join('\n'), 'hex'),
    headers: ({ id, timestamp, name }, macs) => ({
      'imagera-webhook-id': id,
      'imagera-webhook-timestamp': timestamp,
      'imagera-webhook-event-type': name,
      'imagera-webhook-signature': macs.map((mac) => `v1=${mac}`).join(' '),
    }),
  },
};
