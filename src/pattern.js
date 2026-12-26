const SIGNS = `a0A${Array.from({ length: 95 }, (_, i) => String.fromCharCode(32 + i)).join('')}`;

/** The first plain character that a class like "[0-9a-f]" or "\\d" allows. */
function pick(source) {
  const one = new RegExp(`^${source}$`);
  const sign = [...SIGNS].find((candidate) => one.test(candidate));
  if (sign === undefined) throw new Error(`Nothing fits ${source}.`);
  return sign;
}

/** One text for a pattern made of characters, classes, groups and counts; `many` stands for "+", "*" and "{2,}". */
function write(pattern, many) {
  let at = 0;

  function times() {
    const [all, least, , most] = /^\{(\d+)(,(\d*))?\}\??/.exec(pattern.slice(at)) ?? [];
    if (all) {
      at += all.length;
      return all.includes(',') ? Math.min(Math.max(Number(least), many), most ? Number(most) : Infinity) : Number(least);
    }
    const [sign] = /^[+*?]\??/.exec(pattern.slice(at)) ?? [''];
    at += sign.length;
    return sign === '' ? 1 : sign.startsWith('?') ? 0 : many;
  }

  function one() {
    const sign = pattern[at];
    at += 1;
    if (sign === '^' || sign === '$') return '';
    if (sign === '.') return 'a';
    if (sign === '\\') {
      at += 1;
      return pick(`\\${pattern[at - 1]}`);
    }
    if (sign === '[') {
      const [set] = /^\[(\\.|[^\]\\])*\]/.exec(pattern.slice(at - 1));
      at += set.length - 1;
      return pick(set);
    }
    if (sign === '(') {
      const [opening] = /^(\?(:|<?[=!]|<\w+>))?/.exec(pattern.slice(at));
      at += opening.length;
      const text = several();
      at += 1;
      // "(?=" and "(?!" only look; they add nothing. Whether the text pleases them is seen at the end.
      return /[=!]$/.test(opening) ? '' : text;
    }
    return sign;
  }

  function several() {
    let text = '';
    while (at < pattern.length && pattern[at] !== ')' && pattern[at] !== '|') {
      const part = one();
      text += part.repeat(times());
    }
    // Of several choices the first will do. The others are read, not used.
    if (pattern[at] === '|') {
      at += 1;
      several();
    }
    return text;
  }

  return several();
}

/** A text that fits a pattern like "^evt_[0-9a-f]{24}$", or undefined when the pattern is too clever for that. */
export function fitting(pattern, least = 0, most = Infinity) {
  try {
    const whole = new RegExp(pattern);
    return [1, 4, 8, 16, 24, 32, 64, least]
      .map((many) => write(pattern, many))
      .find((text) => whole.test(text) && text.length >= least && text.length <= most);
  } catch {
    return undefined;
  }
}
