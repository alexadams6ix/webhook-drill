import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import formats from 'ajv-formats';
import Ajv from 'ajv/dist/2020.js';
import { events, load } from '../src/index.js';
import { fitting } from '../src/pattern.js';

const read = async (name) => load(fileURLToPath(new URL(`documents/${name}`, import.meta.url)));

test('OpenAPI: takes the examples of the document and makes up the rest', async () => {
  const [paid, failed, settings, ...none] = events(await read('shop.openapi.yaml'));
  assert.deepEqual(none, [], 'a picture is not an event in JSON');

  assert.equal(paid.name, 'invoice.paid', 'named by what stands in the event, not by the key in the document');
  assert.match(paid.body.id, /^evt_[0-9a-f]{16}$/);
  assert.ok(Date.now() - Date.parse(paid.body.sent) < 60_000);
  assert.deepEqual(paid.body.data, { total: 1, currency: 'CAD', lines: ['tex', 'tex'], paid_by: { email: 'someone@example.com' }, tags: ['new', 'gift'] });

  assert.deepEqual(failed, { name: 'invoice.failed', body: { id: 'evt_5e6f7a8b', type: 'invoice.failed', data: { reason: 'card' } }, headers: { 'x-shop-region': 'ca' } });
  assert.equal(settings.body.event, 'settings.open', 'of several choices the one that is named like the event');
  assert.equal(settings.body.folder.inside[0].name, 'text', 'a folder in a folder comes to an end');
});

test('an event with several examples is sent with each', () => {
  const files = { picture: { type: 'run.done', pictures: ['a'] }, film: { type: 'run.done', films: ['b'] } };
  const wanted = Object.entries(files).map(([example, body]) => ({ name: 'run.done', example, body, headers: {} }));
  const examples = { ...Object.fromEntries(Object.entries(files).map(([name, value]) => [name, { value }])), elsewhere: { externalValue: 'https://example.com/run.json' }, empty: null };
  assert.deepEqual(events({ openapi: '3.1.0', webhooks: { done: { post: { requestBody: { content: { 'application/json': { examples } } } } } } }), wanted);

  const message = { name: 'done', examples: Object.entries(files).map(([name, payload]) => ({ name, payload })) };
  const twoChannels = { one: { subscribe: { message } }, two: { subscribe: { message } } };
  assert.deepEqual(events({ asyncapi: '2.6.0', channels: twoChannels }), wanted, 'the same message in two channels is one event');
});

test('AsyncAPI 3: what the API sends, not what it takes', async () => {
  assert.deepEqual(events(await read('shop.asyncapi.yaml')), [
    { name: 'invoice.paid', body: { type: 'invoice.paid', total: 12.5 }, headers: { 'x-try': '1' } },
    { name: 'invoice.failed', body: { total: 5 }, headers: {} },
  ]);
});

test('AsyncAPI 2: "subscribe" is what the API sends', async () => {
  assert.deepEqual(events(await read('shop-2.asyncapi.yaml')), [
    { name: 'invoice.paid', body: { type: 'invoice.paid' }, headers: {} },
    { name: '/ 2', body: { total: 1 }, headers: {} },
  ]);
});

test('made-up events are valid under the schema of the document', async () => {
  const document = await read('imagera.openapi.json');
  const ajv = new Ajv({ strict: false });
  formats(ajv);
  ajv.addSchema({ $id: 'document:/', ...document });
  const all = events(document);
  assert.deepEqual(all.map(({ name, example }) => [name, example].filter(Boolean).join(': ')), [
    'generation.completed: image', 'generation.completed: video', 'generation.completed: audio', 'generation.completed: model3d',
    'generation.failed', 'generation.cancelled', 'balance.low',
  ]);
  for (const { name, body } of all) {
    const check = ajv.compile({ $ref: `document:/#/webhooks/${name}/post/requestBody/content/application~1json/schema` });
    assert.ok(check(body), `${name}: ${ajv.errorsText(check.errors)}`);
  }
});

test('says what is wrong with a document', () => {
  const pointing = ($ref) => ({ openapi: '3.1.0', webhooks: { paid: { $ref } } });
  assert.throws(() => events({ swagger: '2.0' }), /neither an OpenAPI nor an AsyncAPI/);
  assert.throws(() => events(pointing('other.yaml#/paid')), /needs another file/);
  assert.throws(() => events(pointing('#/components/nothing')), /points to nothing/);
  assert.throws(() => events(pointing('#/webhooks/paid')), /points to itself/);
  assert.deepEqual(events({ openapi: '3.0.0', paths: {} }), []);
});

test('writes a text for a pattern, and gives up on clever ones', () => {
  for (const pattern of ['^evt_[A-Za-z0-9]{24}$', '^(usd|eur)$', '^\\d{4}-\\d{2}$', '^[^\\s@]+@[^\\s@]+\\.com$', '^v?\\d+(\\.\\d+){2}$', '^\\+[1-9]\\d{1,14}$', '^[\\w-]+$']) {
    assert.match(fitting(pattern), new RegExp(pattern));
  }
  assert.equal(fitting('^[a-z]+$', 10, 20).length, 16);
  assert.equal(fitting('^(?=.*\\d)(?=.*[a-z]).{8,}$'), undefined);
  assert.equal(fitting('(?i)abc'), undefined);
});
