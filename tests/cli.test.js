import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { receiver, SECRET } from './receiver.js';

const path = (name) => fileURLToPath(new URL(name, import.meta.url));
const SHOP = path('documents/shop.asyncapi.yaml');

/** The command as people type it. */
const run = (args, env = { WEBHOOK_SECRET: SECRET }) =>
  new Promise((done) => {
    execFile(process.execPath, [path('../cli.js'), ...args], { env: { ...process.env, WEBHOOK_SECRET: '', ...env } }, (error, stdout, stderr) => done({ code: error?.code ?? 0, stdout, stderr }));
  });

test('ends with 0 when all is right', async () => {
  const server = await receiver();
  const { code, stdout } = await run([SHOP, '--to', server.url]);
  server.close();
  assert.equal(code, 0, stdout);
  assert.match(stdout, /^ok {5}a real event: invoice\.paid {2,}204 in \d+ ms$/m);
  assert.match(stdout, /All 12 right\./);
});

test('ends with 1 and says what to change when something is wrong', async () => {
  const server = await receiver({ forgetsTheTime: true });
  const { code, stdout } = await run([SHOP, '--to', server.url, '--event', 'invoice.paid', '--secret', SECRET], {});
  server.close();
  assert.equal(code, 1);
  assert.match(stdout, /^WRONG {2}an hour old .*\n {7}Whoever gets hold of an event/m);
  assert.match(stdout, /1 of 11 to look at\./);
});

test('gives one line of JSON for each result', async () => {
  const server = await receiver();
  const { stdout } = await run([SHOP, '--to', server.url, '--json']);
  server.close();
  const lines = stdout.trim().split('\n').map((line) => JSON.parse(line));
  assert.equal(lines.length, 12);
  assert.ok(lines.every(({ ok, status }) => ok && Number.isInteger(status)));
});

test('takes an event and a scheme of your own', async () => {
  const server = await receiver();
  const { code, stdout } = await run(['--body', path('documents/event.json'), '--scheme', path('documents/scheme.js'), '--to', server.url]);
  server.close();
  assert.equal(code, 0, stdout);
  assert.doesNotMatch(stdout, /an hour old/, 'this scheme says nothing about time');
});

test('--show prints the events and sends nothing', async () => {
  const { code, stdout } = await run([SHOP, '--show'], {});
  assert.equal(code, 0);
  assert.deepEqual(JSON.parse(stdout).map(({ name }) => name), ['invoice.paid', 'invoice.failed']);
});

test('ends with 2 and a plain sentence when it cannot start', async () => {
  const to = ['--to', 'http://127.0.0.1:9/'];
  for (const [args, sentence, env] of [
    [[], /webhook-drill <document>/],
    [[SHOP], /Say where your server takes events/],
    [[SHOP, ...to], /Give the secret/, {}],
    [[SHOP, ...to, '--event', 'nothing'], /There is no event "nothing"\. There are:\n {2}invoice\.paid/],
    [[SHOP, ...to, '--scheme', 'nothing'], /There is no scheme "nothing"/],
    [[SHOP, ...to, '--timeout', 'soon'], /a number of seconds/],
    [[SHOP, ...to, '--header', 'nothing'], /A header looks like this/],
    [['nowhere.yaml', ...to], /nowhere\.yaml/],
    [[SHOP, ...to, '--wrong'], /--wrong/],
  ]) {
    const { code, stderr } = await run(args, env);
    assert.equal(code, 2, args.join(' '));
    assert.match(stderr, sentence);
  }
});
