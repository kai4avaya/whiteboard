// Sizes and positions, so agents can describe a diagram without choosing coordinates.
import { SIZES, parse } from './markdown.js';

const GAP = 40;
const MARGIN = 24;

export function wrap(text, width) {
  return text.split('\n').flatMap(line => {
    // Lines after the first keep belonging to the bullet or heading
    const [, bullet = '', heading = ''] = /^(\s*[-*]\s+(?=\S))?(#{1,3}\s+(?=\S))?/.exec(line);
    const first = bullet || heading;
    const next = bullet ? ' '.repeat(bullet.length) : heading;
    const out = [''];
    for (const word of line.slice(first.length).split(' ')) {
      const last = out[out.length - 1];
      if (last && first.length + last.length + 1 + word.length > width) out.push(word);
      else out[out.length - 1] = last ? `${last} ${word}` : word;
    }
    return out.map((part, i) => (i ? next : first) + part);
  }).join('\n');
}

export function sizeFor(type, text) {
  const lines = (text || ' ').split('\n');
  const chars = Math.max(...lines.map(l => l.length));
  if (type === 'text') {
    const sizes = parse(text || ' ').map(l => ({ size: SIZES[l.heading], chars: l.indent * 2 + l.runs.reduce((n, r) => n + r.text.length, 0) }));
    return {
      w: Math.ceil(Math.max(1, ...sizes.map(l => l.chars * (l.size > 15 ? l.size * 0.6 : 8.4))) + 18),
      h: Math.ceil(sizes.reduce((h, l) => h + l.size * 1.35, 0) + 12),
    };
  }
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

  const label = Math.max(0, ...inner.flatMap(l => (l.label || '').split('\n').map(line => line.length)));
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

const middle = r => ({ x: r.x + r.w / 2, y: r.y + r.h / 2 });

/** Does the straight line between two points pass through this rect? */
function crosses(p, q, r) {
  let from = 0;
  let to = 1;
  for (const [start, delta, low, high] of [[p.x, q.x - p.x, r.x - 6, r.x + r.w + 6], [p.y, q.y - p.y, r.y - 6, r.y + r.h + 6]]) {
    if (Math.abs(delta) < 1e-6) {
      if (start < low || start > high) return false;
      continue;
    }
    const [a, b] = [(low - start) / delta, (high - start) / delta].sort((m, n) => m - n);
    from = Math.max(from, a);
    to = Math.min(to, b);
    if (from > to) return false;
  }
  return true;
}

function groups(items, links) {
  const group = new Map(items.map(i => [i.id, [i]]));
  for (const l of links) {
    const [a, b] = [group.get(l.from), group.get(l.to)];
    if (!a || !b || a === b) continue;
    a.push(...b);
    b.forEach(i => group.set(i.id, a));
  }
  return [...new Set(group.values())];
}

/**
 * Position `items` without covering `others` (rects with ids). Each connected group goes to the
 * nearest free spot beside what it links to, preferring spots where no arrow crosses a shape.
 * `existing` links are only looked at, so that new shapes do not land on old arrows.
 */
export function arrange(items, links, others, { down = false, origin = null, existing = [] } = {}) {
  if (!items.length) return;
  const move = (list, dx, dy) => list.forEach(i => { i.x = Math.round(i.x + dx); i.y = Math.round(i.y + dy); });
  const placed = [...others];

  const place = list => {
    layered(list, links, down);
    const box = extent(list);
    const [w, h] = [box.right - box.x, box.bottom - box.y];
    const ids = new Set(list.map(i => i.id));
    const at = new Map(placed.map(o => [o.id, o]));
    const mine = links.filter(l => (ids.has(l.from) && at.has(l.to)) || (ids.has(l.to) && at.has(l.from)));
    const anchors = [...new Set(mine.map(l => at.get(ids.has(l.from) ? l.to : l.from)))];
    const old = [...existing, ...links].filter(l => at.has(l.from) && at.has(l.to)).map(l => [middle(at.get(l.from)), middle(at.get(l.to))]);

    let spots;
    if (origin) spots = [[origin.x, origin.y, 0]];
    else if (!placed.length) spots = [[100, 120, 0]];
    else {
      spots = [];
      const all = extent(placed);
      spots.push([all.x, all.bottom + 100, 900]);
      for (const a of anchors) {
        const c = middle(a);
        for (let n = 0; n < 25; n++) {
          const s = (n % 2 ? 1 : -1) * Math.ceil(n / 2) * 40;
          for (const gap of [90, 200, 320]) {
            const cost = Math.abs(s) + gap;
            spots.push([a.x + a.w + gap, c.y - h / 2 + s, cost + (down ? 60 : 0)]);
            spots.push([c.x - w / 2 + s, a.y + a.h + gap, cost + (down ? 0 : 60)]);
            spots.push([c.x - w / 2 + s, a.y - gap - h, cost + 80]);
            spots.push([a.x - gap - w, c.y - h / 2 + s, cost + 160]);
          }
        }
      }
    }
    let best = null;
    for (const [x, y, base] of spots) {
      const [dx, dy] = [x - box.x, y - box.y];
      if (best && base >= best.cost) continue;
      const now = list.map(i => ({ id: i.id, x: i.x + dx, y: i.y + dy, w: i.w, h: i.h }));
      if (now.some(i => placed.some(o => i.x < o.x + o.w + MARGIN && i.x + i.w + MARGIN > o.x && i.y < o.y + o.h + MARGIN && i.y + i.h + MARGIN > o.y))) continue;
      const where = new Map([...placed, ...now].map(r => [r.id, r]));
      let cost = base;
      for (const l of mine) {
        const [p, q] = [where.get(l.from), where.get(l.to)];
        cost += Math.hypot(middle(p).x - middle(q).x, middle(p).y - middle(q).y) / 4;
        for (const r of where.values()) if (r !== p && r !== q && crosses(middle(p), middle(q), r)) cost += 1000;
      }
      for (const [p, q] of old) for (const r of now) if (crosses(p, q, r)) cost += 600;
      if (!best || cost < best.cost) best = { dx, dy, cost };
    }
    if (!best) {
      const all = extent(placed);
      best = { dx: all.x - box.x, dy: all.bottom + 100 - box.y };
    }
    move(list, best.dx, best.dy);
    placed.push(...list);
  };

  if (origin) return place(items);
  // Groups that link to something already placed go first
  const waiting = groups(items, links);
  if (!placed.length && waiting.length > 1) return place(items);
  waiting.forEach(place);
}
