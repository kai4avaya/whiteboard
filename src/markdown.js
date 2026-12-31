// The Markdown that text on the board understands: **bold**, *italic*, `code`, and in free text
// also # headings, - bullets and links. Rules are strict, so names like snake_case, 2 * 3 or *.js stay as typed.

/** Text sizes: normal text, then headings 1 to 3. */
export const SIZES = [15, 24, 19, 16];

const CODE = /`([^`\n]+)`/y;
const LINK = /\[([^[\]]+)\]\(((?:https?:\/\/|mailto:)[^\s()<>]+(?:\([^\s()<>]*\)[^\s()<>]*)*)\)/y;
const URL = /https?:\/\/[^\s<>"`]+/y;
const STARS = /(\*{1,3})([^\s*](?:[\s\S]*?[^\s*])?)\1(?![\w*/])/y;
const BEFORE_STARS = /[\s([{"'“‘—–:-]/;

function inline(text, links, style, runs) {
  let plain = '';
  const flush = () => {
    if (plain) runs.push({ ...style, text: plain });
    plain = '';
  };
  for (let i = 0; i < text.length;) {
    const at = re => { re.lastIndex = i; return re.exec(text); };
    const c = text[i];
    let m;
    if (c === '`' && (m = at(CODE))) {
      flush();
      runs.push({ ...style, code: true, text: m[1] });
    } else if (c === '[' && links && (m = at(LINK))) {
      flush();
      inline(m[1], false, { ...style, href: m[2] }, runs);
    } else if (c === 'h' && !/\w/.test(text[i - 1] || '') && (m = at(URL))) {
      // Punctuation after an address belongs to the sentence, unless it closes a bracket within the address
      let url = m[0].replace(/[.,;:!?'*]+$/, '');
      if (url.endsWith(')') && !url.includes('(')) url = url.replace(/[).,;:!?'*]+$/, '');
      m = [url];
      if (links) {
        flush();
        runs.push({ ...style, href: url, text: url });
      } else plain += url;
    } else if (c === '*' && (i === 0 || BEFORE_STARS.test(text[i - 1])) && (m = at(STARS))) {
      flush();
      inline(m[2], links, { ...style, bold: style.bold || m[1].length > 1, italic: style.italic || m[1].length !== 2 }, runs);
    } else {
      plain += c;
      m = [c];
    }
    i += m[0].length;
  }
  flush();
}

/**
 * Returns one { heading, bullet, indent, runs } per line. A run is { text, bold, italic, code, href }.
 * `blocks`: also headings, bullets and links.
 */
export function parse(text, blocks = true) {
  const lines = [];
  let group = null;
  let item = null; // the bullet that an indented line below it continues
  for (const raw of String(text).split('\n')) {
    let m;
    const line = { heading: 0, bullet: false, indent: 0, runs: [] };
    let rest = raw;
    let starts = !raw.trim();
    if (blocks && (m = /^(#{1,3})\s+(\S.*)$/.exec(raw))) {
      line.heading = m[1].length;
      rest = m[2];
      starts = true;
    } else if (blocks && (m = /^(\s*)[-*]\s+(\S.*)$/.exec(raw))) {
      line.bullet = true;
      line.indent = 1 + Math.min(3, Math.floor(m[1].replace(/\t/g, '  ').length / 2));
      rest = m[2];
      starts = true;
    } else if (item && /^\s{2,}\S/.test(raw)) {
      line.indent = item.indent;
      rest = raw.trimStart();
    } else if (item) starts = true;
    if (line.bullet) item = line;
    else if (!line.indent) item = null;
    // Lines of one paragraph go together, so that bold text may run over a line break
    if (!group || starts) group = { lines: [], text: [] };
    if (!group.lines.length) lines.push(group);
    group.lines.push(line);
    group.text.push(rest);
    if (line.heading) group = null;
  }
  return lines.flatMap(({ lines, text }) => {
    const runs = [];
    inline(text.join('\n'), blocks, {}, runs);
    let n = 0;
    for (const run of runs) {
      run.text.split('\n').forEach((part, i) => {
        if (i) n++;
        if (part) lines[n].runs.push({ ...run, text: part });
      });
    }
    return lines;
  });
}

/** The same text without the symbols. */
export const plain = (text, blocks = true) => parse(text, blocks)
  .map(l => (l.bullet ? `${'  '.repeat(l.indent - 1)}• ` : '') + l.runs.map(r => r.text).join(''))
  .join('\n');

// ---------------------------------------------------------------- writing it (Ctrl+B and so on)
const LINE_START = /^\s*(?:[-*]\s+|#{1,3}\s+)?/;
const WHOLE = [CODE, LINK, URL].map(re => new RegExp(re.source, 'g')); // styled as a whole or not at all

// The letters of a line, each with its style: bold is 2, italic is 1, both is 3
function letters(line, offset = 0, style = 0) {
  const out = [];
  for (let i = 0; i < line.length;) {
    const at = re => { re.lastIndex = i; return re.exec(line); };
    let m;
    if ((m = at(CODE))) {
      for (const c of m[0].split('')) out.push({ c, style, at: offset + i++ });
    } else if (line[i] === '*' && (i === 0 || BEFORE_STARS.test(line[i - 1])) && (m = at(STARS))) {
      out.push(...letters(m[2], offset + i + m[1].length, style | m[1].length));
      i += m[0].length;
    } else out.push({ c: line[i], style, at: offset + i++ });
  }
  return out;
}

// Wraps every stretch that has all of `bits` in stars
function wrap(list, bits, inside = x => x) {
  const out = [];
  for (let i = 0; i < list.length;) {
    const has = (list[i].style & bits) === bits;
    let j = i;
    while (j < list.length && ((list[j].style & bits) === bits) === has) j++;
    const part = inside(list.slice(i, j));
    out.push(...(has ? ['*'.repeat(bits), ...part, '*'.repeat(bits)] : part));
    i = j;
  }
  return out;
}

function write(list) {
  // A space only has the style that both its neighbours have: stars cannot stand next to one
  for (let i = 0; i < list.length;) {
    let j = i;
    while (j < list.length && /\s/.test(list[j].c)) j++;
    const style = (list[i - 1]?.style ?? 0) & (list[j]?.style ?? 0);
    for (let k = i; k < j; k++) list[k].style = style;
    i = j + 1;
  }
  const flat = () => {
    const out = [];
    for (let i = 0; i < list.length;) {
      let j = i;
      while (j < list.length && list[j].style === list[i].style) j++;
      let [a, b] = [i, j];
      while (a < b && /\s/.test(list[a].c)) a++;
      while (b > a && /\s/.test(list[b - 1].c)) b--;
      const stars = a < b ? '*'.repeat(list[i].style) : '';
      out.push(...list.slice(i, a), stars, ...list.slice(a, b), stars, ...list.slice(b, j));
      i = j;
    }
    return out;
  };
  // Some ways of nesting are misread where stars meet, so take the first that reads back the same
  const string = out => out.map(x => x.c ?? x).join('');
  const look = l => l.map(x => (/\s/.test(x.c) ? x.c : x.c + x.style)).join('');
  const ways = [() => wrap(list, 2, l => wrap(l, 1)), () => wrap(list, 1, l => wrap(l, 2)), flat];
  let out;
  for (const way of ways) {
    out = way();
    if (look(letters(string(out))) === look(list)) break;
  }
  return out;
}

/**
 * Switches a style on or off for the part of `text` from `start` to `end`, or for the word there.
 * `mark` is **, * or `. Returns the new text and what to select.
 */
export function toggle(text, start, end, mark) {
  const caret = start === end;
  const size = mark.length;
  if (caret && text.slice(start - size, start) === mark && text.slice(end, end + size) === mark && !/[\w*`]/.test(text[end + size] || '') && (start === size || BEFORE_STARS.test(text[start - size - 1]))) {
    return { text: text.slice(0, start - size) + text.slice(end + size), start: start - size, end: start - size }; // nothing was typed
  }
  const closing = caret && start && !/[\s*`]/.test(text[start - 1]) ? /^(?:\*{1,3}|`)?/.exec(text.slice(start))[0] : '';
  if (closing[0] === mark[0] && closing.length & size && !/[\w*`]/.test(text[start + closing.length] || '')) {
    return { text, start: start + closing.length, end: start + closing.length }; // typed to the end of it: step out
  }

  const parts = [];
  let from = 0;
  const lines = text.split('\n').map(line => {
    let a = Math.max(start - from, 0);
    let b = Math.min(end - from, line.length);
    const base = from;
    from += line.length + 1;
    const head = LINE_START.exec(line)[0].length;
    let list = letters(line.slice(head), head);
    if (a > line.length || b < 0 || (!caret && a >= b)) return { list, line };

    a = Math.max(a, head);
    b = Math.max(a, b);
    while (a < b && /[\s*]/.test(line[a])) a++;
    while (b > a && /[\s*]/.test(line[b - 1])) b--;
    if (a === b && !caret) return { list, line };
    // Whole words only: stars in the middle of a word do not count
    if (caret || mark !== '`') {
      while (a > head && /[^\s([{"'“‘—–:*`-]/.test(line[a - 1])) a--;
      while (b < line.length && /[\w/]/.test(line[b])) b++;
    }
    for (const re of WHOLE) {
      for (const m of line.matchAll(re)) {
        const to = m.index + m[0].length;
        if (a < to && b > m.index) {
          a = Math.min(a, m.index);
          b = Math.max(b, to);
        }
      }
    }
    if (a === b) return { list, line };
    const part = { list, line, head, base, picked: list.filter(x => x.at >= a && x.at < b) };
    if (part.picked.length) parts.push(part);
    return part;
  });

  if (!parts.length) {
    if (!caret || [text[start - 1], text[start]].some(c => c === '*' || c === '`')) return { text, start, end };
    return { text: text.slice(0, start) + mark + mark + text.slice(start), start: start + size, end: start + size };
  }

  const isCode = p => p.picked[0].c === '`' && p.picked.at(-1).c === '`' && p.picked.length > 2;
  const isOn = p => (mark === '`' ? isCode(p) : p.picked.every(x => /\s/.test(x.c) || x.style & size));
  const on = !parts.every(isOn);
  for (const p of parts) {
    if (mark === '`') {
      if (on && isCode(p) && p.picked.filter(x => x.c === '`').length === 2) continue;
      const kept = p.picked.filter(x => x.c !== '`');
      if (!kept.length) continue;
      const tick = () => ({ c: '`', style: kept[0].style, at: -1 });
      const first = p.list.indexOf(p.picked[0]);
      p.list.splice(first, p.picked.length, ...(on ? [tick(), ...kept, tick()] : kept));
      p.picked = kept;
      if (on) kept.forEach(x => { x.style = kept[0].style; });
    } else for (const x of p.picked) x.style = on ? x.style | size : x.style & ~size;
    p.out = write(p.list);
  }

  const old = parts[0].picked.findLast(x => x.at + parts[0].base < start) || null;
  const result = { text: '', start: 0, end: 0 };
  let caretAt = null;
  lines.forEach((l, i) => {
    if (i) result.text += '\n';
    if (!l.out) {
      if (l === parts[0]) result.start = result.text.length + l.picked[0].at;
      if (l === parts.at(-1)) result.end = result.text.length + l.picked.at(-1).at + 1;
      result.text += l.line;
      return;
    }
    result.text += l.line.slice(0, l.head);
    for (const x of l.out) {
      if (x === parts[0].picked[0]) result.start = result.text.length;
      if (x === parts[0].picked[0] && !old) caretAt = result.text.length;
      result.text += x.c ?? x;
      if (x === old) caretAt = result.text.length;
      if (x === parts.at(-1).picked.at(-1)) result.end = result.text.length;
    }
  });
  if (caret) result.start = result.end = caretAt ?? result.end;
  return result;
}
