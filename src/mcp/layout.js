// Sizes and positions, so agents can describe a diagram without choosing coordinates.
const GAP = 40;
const MARGIN = 24;

export function wrap(text, width) {
  return text.split('\n').flatMap(line => {
    const out = [''];
    for (const word of line.split(' ')) {
      const last = out[out.length - 1];
      if (last && last.length + 1 + word.length > width) out.push(word);
      else out[out.length - 1] = last ? `${last} ${word}` : word;
    }
    return out;
  }).join('\n');
}

export function sizeFor(type, text) {
  const lines = (text || ' ').split('\n');
  const chars = Math.max(...lines.map(l => l.length));
  if (type === 'text') return { w: Math.ceil(chars * 8.4 + 18), h: Math.ceil(lines.length * 20.25 + 12) };
  const w = chars * 8.1;
  const h = lines.length * 18;
  if (type === 'diamond') return { w: Math.max(160, Math.ceil(w * 1.6 + 40)), h: Math.max(104, h * 2 + 40) };
  if (type === 'ellipse') return { w: Math.max(160, Math.ceil(w * 1.4 + 24)), h: Math.max(74, Math.ceil(h * 1.5 + 24)) };
  return { w: Math.max(160, Math.ceil(w + 32)), h: Math.max(74, h + 32) };
}

export const boundsOf = node => ({ x: node.x, y: node.y, ...(node.type === 'text' ? sizeFor('text', node.text) : { w: node.w, h: node.h }) });

function extent(rects) {
  const x = Math.min(...rects.map(r => r.x));
  const y = Math.min(...rects.map(r => r.y));
  return { x, y, right: Math.max(...rects.map(r => r.x + r.w)), bottom: Math.max(...rects.map(r => r.y + r.h)) };
}

// Layered layout. items: [{ id, w, h }]; links: [{ from, to, label }]. Sets x and y from (0, 0).
function layered(items, links, down) {
  const byId = new Map(items.map(i => [i.id, i]));
  const next = new Map(items.map(i => [i.id, []]));
  const inner = links.filter(l => byId.has(l.from) && byId.has(l.to) && l.from !== l.to);
  for (const l of inner) next.get(l.from).push(l.to);

  // Depth-first order, ignoring links that close a cycle. Iterative, so long chains are safe.
  const state = new Map();
  const back = new Set();
  const order = [];
  for (const { id } of items) {
    if (state.has(id)) continue;
    const stack = [[id, 0]];
    state.set(id, 'open');
    while (stack.length) {
      const top = stack[stack.length - 1];
      const to = next.get(top[0])[top[1]++];
      if (to === undefined) {
        state.set(top[0], 'done');
        order.push(top[0]);
        stack.pop();
      } else if (state.get(to) === 'open') back.add(`${top[0]}>${to}`);
      else if (!state.has(to)) {
        state.set(to, 'open');
        stack.push([to, 0]);
      }
    }
  }
  const depth = new Map(items.map(i => [i.id, 0]));
  for (const id of order.reverse()) {
    for (const to of next.get(id)) if (!back.has(`${id}>${to}`)) depth.set(to, Math.max(depth.get(to), depth.get(id) + 1));
  }
  const layers = [];
  for (const i of items) (layers[depth.get(i.id)] ||= []).push(i);

  // Arrows are straight, so one that skips layers needs an empty lane to pass through
  const lanes = new Set();
  for (const l of inner) {
    const [a, b] = [depth.get(l.from), depth.get(l.to)].sort((p, q) => p - q);
    for (let n = a + 1; n < b; n++) {
      const id = `lane ${n} ${[l.from, l.to].sort()}`;
      if (lanes.has(id) || layers[n].filter(i => i.lane).length >= 3) continue;
      lanes.add(id);
      layers[n].push({ id, lane: true, w: Math.max(...layers[n].map(i => i.w)), h: Math.max(...layers[n].map(i => i.h)) });
    }
  }

  // Order each layer by the average position of what points at it
  const rank = new Map();
  layers.forEach((layer, n) => {
    if (n) {
      const pull = new Map(layer.map(i => {
        const from = inner.filter(l => l.to === i.id && rank.has(l.from)).map(l => rank.get(l.from));
        return [i.id, from.length ? from.reduce((a, b) => a + b, 0) / from.length : 0];
      }));
      layer.sort((a, b) => pull.get(a.id) - pull.get(b.id));
    }
    layer.forEach((i, k) => rank.set(i.id, k - (layer.length - 1) / 2));
  });

  const label = Math.max(0, ...inner.map(l => (l.label || '').length));
  const step = down ? 90 : Math.max(100, label * 7.3 + 70);
  let main = 0;
  for (const layer of layers) {
    const thick = Math.max(...layer.map(i => (down ? i.h : i.w)));
    let cross = -(layer.reduce((s, i) => s + (down ? i.w : i.h), 0) + GAP * (layer.length - 1)) / 2;
    for (const i of layer) {
      if (down) Object.assign(i, { x: cross, y: main + (thick - i.h) / 2 });
      else Object.assign(i, { x: main + (thick - i.w) / 2, y: cross });
      cross += (down ? i.w : i.h) + GAP;
    }
    main += thick + step;
  }
}

/** Position `items` next to whatever they link to, without covering `others` (rects with ids). */
export function arrange(items, links, others, { down = false, origin = null } = {}) {
  if (!items.length) return;
  layered(items, links, down);
  const box = extent(items);
  const ids = new Set(items.map(i => i.id));
  const linked = new Set(links.flatMap(l => (ids.has(l.from) ? [l.to] : ids.has(l.to) ? [l.from] : [])));
  const anchors = others.filter(o => linked.has(o.id));
  const move = (dx, dy) => items.forEach(i => { i.x += dx; i.y += dy; });

  if (origin) move(origin.x - box.x, origin.y - box.y);
  else if (anchors.length) {
    const a = extent(anchors);
    if (down) move((a.x + a.right) / 2 - (box.x + box.right) / 2, a.bottom + 90 - box.y);
    else move(a.right + 110 - box.x, (a.y + a.bottom) / 2 - (box.y + box.bottom) / 2);
  } else if (others.length) {
    const a = extent(others);
    move(a.x - box.x, a.bottom + 100 - box.y);
  } else move(100 - box.x, 120 - box.y);

  const clash = d => items.some(i => others.some(o => {
    const x = i.x + (down ? d : 0);
    const y = i.y + (down ? 0 : d);
    return x < o.x + o.w + MARGIN && x + i.w + MARGIN > o.x && y < o.y + o.h + MARGIN && y + i.h + MARGIN > o.y;
  }));
  let shift = 0;
  for (let n = 1; n <= 200 && clash(shift); n++) shift = (n % 2 ? 1 : -1) * Math.ceil(n / 2) * 30;
  if (clash(shift)) {
    const now = extent(items);
    move(0, extent(others).bottom + 100 - now.y);
  } else move(down ? shift : 0, down ? 0 : shift);
  items.forEach(i => { i.x = Math.round(i.x); i.y = Math.round(i.y); });
}
