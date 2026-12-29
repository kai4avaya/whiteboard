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
