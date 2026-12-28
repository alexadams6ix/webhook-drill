import { readFile } from 'node:fs/promises';
import { parse } from 'yaml';
import { follow, sample } from './sample.js';

/** An API document, JSON or YAML, from a file or an address. */
export async function load(place) {
  let text;
  if (/^https?:\/\//.test(place)) {
    const response = await fetch(place, { headers: { 'user-agent': 'webhook-drill' } });
    if (!response.ok) throw new Error(`${place} answers ${response.status}.`);
    text = await response.text();
  } else {
    text = await readFile(place, 'utf8');
  }
  try {
    return JSON.parse(text);
  } catch {
    // The limit on aliases is there against bombs in YAML of strangers. This one is the user's own choice, and long ones exist.
    return parse(text, { maxAliasCount: -1 });
  }
}

/** Every event the document says its API sends: { name, body, headers }, and `example` when an event has several of them. */
export function events(document) {
  if (document?.openapi) return fromOpenApi(document);
  if (document?.asyncapi) return fromAsyncApi(document);
  throw new Error('This is neither an OpenAPI nor an AsyncAPI document.');
}

/** What the event calls itself: the field that says so, for instance { type: 'invoice.paid' }. */
export const kind = (body) => ['type', 'event_type', 'eventType', 'event', 'topic'].find((key) => typeof body?.[key] === 'string');

const isJson = (type) => /[/+]json\b/.test(type);

function fromOpenApi(document) {
  const found = [];
  for (const [name, item] of Object.entries(document.webhooks ?? document['x-webhooks'] ?? {})) {
    const path = follow(document, item);
    const operation = path.post ?? path.put;
    const content = follow(document, operation?.requestBody)?.content ?? {};
    const media = content[Object.keys(content).find(isJson)];
    if (!media) continue;
    const given = Object.entries(media.examples ?? {}).map(([example, one]) => [example, follow(document, one)?.value]).filter(([, value]) => value !== undefined);
    const bodies = given.length && media.example === undefined ? given : [['', media.example ?? sample(document, media.schema, name)]];
    const headers = [...(path.parameters ?? []), ...(operation.parameters ?? [])]
      .map((parameter) => follow(document, parameter))
      .filter((parameter) => parameter.in === 'header')
      .map((header) => [header.name.toLowerCase(), header.example ?? follow(document, header.schema)?.example ?? follow(document, header.schema)?.const])
      .filter(([, value]) => value !== undefined)
      .map(([header, value]) => [header, String(value)]);
    for (const [example, body] of bodies) found.push({ name: body?.[kind(body)] ?? name, ...(bodies.length > 1 && { example }), body, headers: Object.fromEntries(headers) });
  }
  return found;
}

function fromAsyncApi(document) {
  const messages = document.asyncapi.startsWith('2') ? sentInTwo(document) : sentInThree(document);
  const found = new Map();
  for (const [key, message] of messages) {
    if (message.contentType && !isJson(message.contentType)) continue;
    // Version 3 may wrap the schema to say which language it is written in. Avro and Protobuf are not for JSON over HTTP.
    const wrapped = message.payload?.schemaFormat !== undefined;
    if (wrapped && /avro|protobuf|raml/.test(message.payload.schemaFormat)) continue;
    const name = message.name ?? key;
    if (found.has(name)) continue;
    const examples = message.examples?.length ? message.examples : [{}];
    found.set(name, examples.map((example, i) => {
      const body = example.payload ?? sample(document, wrapped ? message.payload.schema : message.payload, name);
      const headers = Object.entries(example.headers ?? {}).filter(([, value]) => typeof value !== 'object').map(([header, value]) => [header.toLowerCase(), String(value)]);
      return { name: body?.[kind(body)] ?? name, ...(examples.length > 1 && { example: example.name ?? String(i + 1) }), body, headers: Object.fromEntries(headers) };
    }));
  }
  return [...found.values()].flat();
}

/** Version 2 looks from the outside: what others can subscribe to is what the API sends. */
function sentInTwo(document) {
  const channels = Object.entries(document.channels ?? {}).map(([address, channel]) => [address, follow(document, channel)]);
  const side = channels.some(([, channel]) => channel.subscribe) ? 'subscribe' : 'publish';
  return channels.flatMap(([address, channel]) => {
    const message = channel[side]?.message;
    if (!message) return [];
    return (follow(document, message).oneOf ?? [message]).map((one, i) => {
      const whole = follow(document, one);
      return [whole.messageId ?? one.$ref?.split('/').at(-1) ?? (i ? `${address} ${i + 1}` : address), whole];
    });
  });
}

/** Version 3 says it plainly: the operations with the action "send". */
function sentInThree(document) {
  const operations = Object.values(document.operations ?? {}).map((operation) => follow(document, operation));
  const sends = operations.filter(({ action }) => action === 'send');
  return (sends.length ? sends : operations).flatMap((operation) => {
    const all = Object.entries(follow(document, operation.channel)?.messages ?? {});
    const own = operation.messages?.map((message) => [message.$ref?.split('/').at(-1), message]);
    return (own ?? all).map(([key, message]) => [key, follow(document, message)]);
  });
}
