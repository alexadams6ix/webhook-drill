# webhook-drill

A fire drill for your webhook receiver.

A server can take every real event for months and still have a hole: it takes forged events too, or it stops on the day the sender replaces a secret. webhook-drill sends your server the things it will meet one day and says which of them it handles wrongly.

You don't have to invent payloads. It reads the events out of the sender's own OpenAPI 3.1 or AsyncAPI document.

```sh
export WEBHOOK_SECRET=whsec_...
npx github:alexadams6ix/webhook-drill openapi.yaml --to http://localhost:3000/webhooks
```

This is a server with three common mistakes:

```
ok     a real event: invoice.paid                     204 in 22 ms
ok     a real event: invoice.failed                   204 in 3 ms
ok     the same event again                           204 in 2 ms
WRONG  the same JSON, written differently             401 in 3 ms
       Your server checks the signature against JSON it has parsed and written again. Check the bytes as they came in.
ok     an event with a new field                      204 in 2 ms
ok     an event you do not know                       204 in 10 ms
ok     two signatures, the second one fits            204 in 6 ms
ok     no signature                                   401 in 4 ms
ok     signed with another secret                     401 in 3 ms
ok     changed after signing                          401 in 2 ms
WRONG  an hour old                                    204 in 2 ms
       Whoever gets hold of an event can send it to you again at any time. Refuse what is older than five minutes.
WRONG  a signature cut short                          500 in 2 ms
       Your server stumbled over it. In Node.js, timingSafeEqual throws when the lengths differ: compare those first.

3 of 12 to look at.
```

It ends with 0 when all is right, with 1 when something is wrong and with 2 when it could not start, so it fits into a build.

## What it sends

| Your server gets | It should | Why |
| --- | --- | --- |
| every event of the document, once for each of its examples | take it (2xx) | If it refuses the first one, the drill ends there: a server that refuses everything also refuses forged events. |
| the same event again | take it | Senders repeat an event when your answer got lost. |
| the same JSON with other spaces and `\/` | take it | The signature belongs to the bytes, not to what `JSON.stringify` makes of them. |
| an event with a new field | take it | APIs get new fields. |
| an event you do not know | take it | APIs get new events, and some senders switch off an address that keeps refusing. |
| two signatures, the second one fits | take it | That is how secrets are replaced without a gap. |
| no signature | refuse it (4xx) | |
| a signature made with another secret | refuse it | |
| a body changed after signing | refuse it | |
| a good signature that is an hour old | refuse it | Otherwise a recorded event can be sent again and again. |
| a signature cut short | refuse it, and go on working | Comparing it can throw an error, and in some servers that ends the program. |

Checks that make no sense for a way of signing are left out. GitHub, for instance, sends no time.

## Where the events come from

- OpenAPI: `webhooks`, or `x-webhooks` in older documents
- AsyncAPI 3: the operations with `action: send`
- AsyncAPI 2: `subscribe`

The examples in the document are sent as they are. Where there is none, an event is made up from the schema. `--show` prints the events and sends nothing.

We tried it on three public documents. The 34 events of OpenAI and the 4 of our own API came out valid against their schemas. Of the 278 events of GitHub, 220 did; most of the others ask for a field that is an object and `null` at once.

Without a document, give it one event of your own: `--body event.json`.

## How the events are signed

| `--scheme` | Checked against |
| --- | --- |
| `standard` (default) | the official library of [Standard Webhooks](https://www.standardwebhooks.com) |
| `svix` | the same signature, in `svix-...` headers |
| `stripe` | the official `stripe` library |
| `github` | the official `@octokit/webhooks-methods` library |
| `slack` | the example in Slack's guide |
| `shopify` | nothing: it follows Shopify's guide, which has no example to compare with |
| `imagera` | the receiver in [our guide](https://platform.imagera.ai/docs/webhooks) |

For any other sender, write the scheme yourself and pass the file: `--scheme ./acme.js`

```js
import { createHmac } from 'node:crypto';

export default {
  dated: true, // the time is signed too, so old events can be refused
  mac: (secret, { timestamp, body }) => createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex'),
  headers: ({ timestamp }, [mac]) => ({ 'acme-time': timestamp, 'acme-signature': mac }),
};
```

Add `several: true` when the header can hold more than one signature (`headers` then gets all of them), and `named: true` when the name of the event stands in a header.

## In your own tests

```js
import assert from 'node:assert/strict';
import { drill, events, load } from 'webhook-drill';

const plan = { events: events(await load('openapi.yaml')), url: 'http://localhost:3000/webhooks', secret: 'whsec_...' };
for await (const { check, ok, why } of drill(plan)) assert.ok(ok, `${check}: ${why}`);
```

`npm install --save-dev github:alexadams6ix/webhook-drill` puts it into your project.

## Good to know

- Use a test server. The real events look real, and your server will act on them.
- It cannot see whether a repeated event was handled only once. Look into your own database for that.
- A server that answers 2xx first and checks the signature later looks as if it took the forged events.
- A made-up event fits the schema, but its values mean nothing: an id leads to no invoice. If your server looks things up first, use `--body` with an event it knows.

Run `webhook-drill --help` for the other options. It needs Node.js 20 or newer; your server can be written in anything.

## Who made this

The [imagera.ai Team](https://imagera.ai/). Our API makes pictures, films and voices, and tells your server by webhook when they are ready. We wrote this to test receivers for those events:

```sh
npx github:alexadams6ix/webhook-drill https://api.imagera.ai/openapi.json --scheme imagera --to http://localhost:3000/webhooks
```

The code was written with AI assistance (Claude Code). MIT license.
