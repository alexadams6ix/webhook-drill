import { randomUUID } from 'node:crypto';
import { fitting } from './pattern.js';

/** The place a `$ref` points to. What stands beside the `$ref` counts too. */
export function follow(document, node) {
  let at = node;
  for (let steps = 0; at?.$ref !== undefined; steps += 1) {
    const { $ref: ref, ...beside } = at;
    if (!ref.startsWith('#/')) throw new Error(`This document needs another file (${ref}). Put the files together into one first, with "redocly bundle" or "asyncapi bundle".`);
    if (steps > 50) throw new Error(`${ref} points to itself.`);
    const target = ref.slice(2).split('/').reduce((parent, key) => parent?.[decodeURIComponent(key).replace(/~1/g, '/').replace(/~0/g, '~')], document);
    if (target === undefined) throw new Error(`${ref} points to nothing in this document.`);
    at = { ...target, ...beside };
  }
  return at;
}

const types = (schema) => [schema.type ?? []].flat();
const typeOf = (value) => (value === null ? 'null' : Array.isArray(value) ? 'array' : Number.isInteger(value) ? 'integer' : typeof value);
const fits = (value, schema) => !types(schema).length || types(schema).includes(typeOf(value)) || (typeOf(value) === 'integer' && types(schema).includes('number'));

/** Two schemas that both hold, as one. */
function both(a, b) {
  const one = { ...a, ...b };
  if (a.properties && b.properties) {
    const shared = Object.keys(a.properties).filter((key) => key in b.properties);
    one.properties = { ...a.properties, ...b.properties, ...Object.fromEntries(shared.map((key) => [key, { allOf: [a.properties[key], b.properties[key]] }])) };
  }
  if (a.items && b.items) one.items = { allOf: [a.items, b.items] };
  if (a.required && b.required) one.required = [...a.required, ...b.required];
  if (a.enum && b.enum) one.enum = a.enum.filter((value) => b.enum.includes(value));
  const common = types(a).filter((type) => types(b).includes(type));
  if (common.length) one.type = common;
  return one;
}

/** Some schemas hold themselves, like a folder in a folder. Somewhere it has to end. */
const DEEP = 30;

const FORMATS = {
  'date-time': () => new Date().toISOString(),
  date: () => new Date().toISOString().slice(0, 10),
  time: () => new Date().toISOString().slice(11),
  duration: () => 'PT1M',
  email: () => 'someone@example.com',
  hostname: () => 'example.com',
  ipv4: () => '192.0.2.1',
  ipv6: () => '2001:db8::1',
  uuid: () => randomUUID(),
  uri: () => 'https://example.com/',
  url: () => 'https://example.com/',
  'uri-reference': () => 'https://example.com/',
};

function text(schema) {
  if (FORMATS[schema.format]) return FORMATS[schema.format]();
  const made = schema.pattern && fitting(schema.pattern, schema.minLength, schema.maxLength);
  return made ?? 'text'.padEnd(schema.minLength ?? 0, 'x').slice(0, schema.maxLength);
}

function number(schema) {
  const above = typeof schema.exclusiveMinimum === 'number' ? schema.exclusiveMinimum + 1 : undefined;
  let value = above ?? schema.minimum ?? 1;
  if (schema.maximum !== undefined) value = Math.min(value, schema.maximum);
  return schema.multipleOf ? Math.ceil(value / schema.multipleOf) * schema.multipleOf : value;
}

/**
 * A value that fits a schema: its own example if it has one, else made up. Where the schema leaves a choice, the choice that
 * is named like the event wins, so that `type` says "invoice.paid" in the event of that name.
 */
export function sample(document, schema, name, depth = 0) {
  const now = whole(document, schema);
  const choices = now.oneOf ?? now.anyOf;
  if (choices) {
    const open = choices.map((choice) => follow(document, choice)).filter((choice) => choice.type !== 'null');
    const chosen = open.find((choice) => JSON.stringify(choice).includes(JSON.stringify(name))) ?? open[0] ?? { type: 'null' };
    const { oneOf, anyOf, ...rest } = now;
    if (depth > DEEP) return null;
    return sample(document, both(rest, chosen), name, depth + 1);
  }

  if (now.enum?.includes(name)) return name;
  if (now.const !== undefined) return now.const;
  // Some documents give the example of a list as a list of examples.
  const given = [...(Array.isArray(now.examples) ? now.examples : []), now.example, now.default, now.examples].find((value) => value !== undefined && value !== null && fits(value, now));
  if (given !== undefined) return given;
  if (now.enum) return now.enum.find((value) => value !== null) ?? null;

  const type = types(now).find((one) => one !== 'null') ?? (now.properties ? 'object' : now.items ? 'array' : types(now)[0]);
  if (type === 'null') return null;
  if (type === 'boolean') return true;
  if (type === 'string') return text(now);
  if (type === 'integer' || type === 'number') return number(now);
  if (type === 'array') {
    if (now.prefixItems) return now.prefixItems.map((item) => sample(document, item, name, depth + 1));
    // A list may hold itself, like the replies to a reply.
    if (now.maxItems === 0 || !now.items || (depth > 6 && !now.minItems)) return [];
    return Array.from({ length: Math.max(1, now.minItems ?? 0) }, () => sample(document, now.items, name, depth + 1));
  }
  if (depth > DEEP) return {};
  const wanted = Object.entries(now.properties ?? {}).filter(([key]) => depth <= 6 || now.required?.includes(key));
  return Object.fromEntries(wanted.map(([key, value]) => [key, sample(document, value, name, depth + 1)]));
}

/** A schema with everything it takes from others: `$ref` and `allOf`. */
function whole(document, schema) {
  const { allOf = [], ...own } = follow(document, schema) ?? {};
  return allOf.reduce((sum, one) => both(sum, whole(document, one)), own);
}
