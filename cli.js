#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { drill, events, kind, load, SCHEMES } from './src/index.js';

const HELP = `webhook-drill <document> --to <address> --secret <secret>

Sends your server the events an API document describes: real ones, repeated ones, old ones and
forged ones. Then it says which of them your server handles wrongly.

  <document>   OpenAPI 3.1 or AsyncAPI, JSON or YAML, a file or an address
  --to         where your server takes events, for instance http://localhost:3000/webhooks
  --secret     what the events are signed with; better set WEBHOOK_SECRET
  --scheme     how they are signed: ${Object.keys(SCHEMES).join(', ')},
               or a file of your own (default: standard)
  --event      only this event; may be given more than once
  --body       a JSON file with one event of your own, in place of a document
  --header     "Name: value", sent along every time; may be given more than once
  --timeout    seconds your server has to answer (default: 10)
  --show       print the events and send nothing
  --json       print the results as JSON, one per line
  --help       this text`;

function stop(message) {
  console.error(message);
  process.exit(2);
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      to: { type: 'string' },
      secret: { type: 'string', default: process.env.WEBHOOK_SECRET },
      scheme: { type: 'string', default: 'standard' },
      event: { type: 'string', multiple: true },
      body: { type: 'string' },
      header: { type: 'string', multiple: true, default: [] },
      timeout: { type: 'string', default: '10' },
      show: { type: 'boolean', default: false },
      json: { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });
  if (values.help) return console.log(HELP);
  if (positionals.length + (values.body ? 1 : 0) !== 1) stop(HELP);

  let found;
  if (values.body) {
    const body = JSON.parse(await readFile(values.body, 'utf8'));
    found = [{ name: body?.[kind(body)] ?? 'event', body }];
  } else {
    found = events(await load(positionals[0]));
    if (!found.length) stop('This document names no events. OpenAPI has them under "webhooks", AsyncAPI in the operations that send.');
  }
  if (values.event) {
    const missing = values.event.filter((name) => !found.some((event) => event.name === name));
    if (missing.length) stop(`There is no event "${missing[0]}". There are:\n  ${[...new Set(found.map(({ name }) => name))].join('\n  ')}`);
    found = values.event.flatMap((name) => found.filter((event) => event.name === name));
  }
  if (values.show) return console.log(JSON.stringify(found, null, 2));

  if (!values.to) stop('Say where your server takes events: --to http://localhost:3000/webhooks');
  if (!values.secret) stop('Give the secret your server checks events with: WEBHOOK_SECRET=... or --secret ...');
  if (!(Number(values.timeout) > 0)) stop('--timeout takes a number of seconds.');
  if (!values.header.every((line) => /^[^\s:]+:/.test(line))) stop('A header looks like this: --header "Name: value"');
  const headers = Object.fromEntries(values.header.map((line) => [line.slice(0, line.indexOf(':')).trim(), line.slice(line.indexOf(':') + 1).trim()]));
  const scheme = SCHEMES[values.scheme] ?? (/\.[cm]?js$/.test(values.scheme) ? (await import(pathToFileURL(resolve(values.scheme)))).default : values.scheme);

  let all = 0;
  let wrong = 0;
  for await (const result of drill({ events: found, url: values.to, secret: values.secret, scheme, headers, timeout: Number(values.timeout) })) {
    all += 1;
    if (!result.ok) wrong += 1;
    if (values.json) {
      console.log(JSON.stringify(result));
      continue;
    }
    const word = result.ok ? 'ok   ' : result.ok === null ? '?    ' : 'WRONG';
    const what = result.check === 'a real event' ? `${result.check}: ${result.event}${result.example ? ` (${result.example})` : ''}` : result.check;
    console.log(`${word}  ${what.padEnd(46)} ${result.status}${typeof result.status === 'number' ? ` in ${result.ms} ms` : ''}`);
    if (result.why) console.log(`       ${result.why}`);
  }
  if (!values.json) console.log(wrong ? `\n${wrong} of ${all} to look at.` : `\nAll ${all} right. One thing cannot be seen from outside: whether the repeated event was handled only once.`);
  process.exitCode = wrong ? 1 : 0;
}

main().catch((error) => stop(error.message));
