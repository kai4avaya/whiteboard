// Excalidraw import and Mermaid export. Pure functions, used by the app and the MCP server.
import { cleanEdge, cleanNode } from './model.js';
import { boundsOf, sizeFor } from './layout.js';
import { plain } from './markdown.js';

const DEFAULT = '#1E293B';
const SHAPES = { rectangle: 'box', diamond: 'diamond', ellipse: 'ellipse', image: 'box', embeddable: 'box', iframe: 'box' };

// ---------------------------------------------------------------- Excalidraw
export const isExcalidraw = data => !!data && Array.isArray(data.elements) && (/^excalidraw/.test(data.type) || !Array.isArray(data.nodes));

/**
 * Returns { nodes, edges, skipped }, where skipped counts drawings that have no equivalent here.
 * `onBoard(id)` tells whether a shape that is not in `data` is already on the board, so that
 * arrows copied without their shapes can stay attached.
 */
export function fromExcalidraw(data, onBoard = () => false) {
  const elements = data.elements.filter(e => e && !e.isDeleted && typeof e.id === 'string');
  const byId = new Map(elements.map(e => [e.id, e]));
  const labels = new Map();
  for (const e of elements) {
    if (e.type === 'text' && e.containerId && byId.has(e.containerId)) labels.set(e.containerId, String(e.text ?? '').trim());
  }
  // Excalidraw's own near-black becomes this app's default ink
  const color = c => (/^#[0-9a-f]{6}$/i.test(c) && !/^#(1e1e1e|000000)$/i.test(c) ? c : DEFAULT);
  const dashed = e => e.strokeStyle === 'dashed' || e.strokeStyle === 'dotted';
  const contains = (a, b) => a.type !== 'text' && b.x >= a.x && b.y >= a.y && b.x + b.width <= a.x + a.width && b.y + b.height <= a.y + a.height;
  const frames = [];
  const nodes = [];
  const edges = [];
  let skipped = 0;

  const addText = (list, id, e, text) => {
    // Text has one size here, so keep its anchor point rather than its corner
    const size = sizeFor('text', text);
    const w = Number(e.width) || 0;
    const x = e.textAlign === 'center' ? e.x + (w - size.w) / 2 : e.textAlign === 'right' ? e.x + w - size.w : e.x - 9;
    list.push({ id, type: 'text', x, y: e.y + ((Number(e.height) || size.h) - size.h) / 2, text, color: color(e.strokeColor) });
  };

  for (const e of elements) {
    if (e.type === 'text') {
      const text = String(e.text ?? '').trim();
      if (!labels.has(e.containerId) && text) addText(nodes, e.id, e, text);
    } else if (e.type === 'frame' || e.type === 'magicframe') {
      frames.push({ id: e.id, type: 'box', x: e.x, y: e.y, w: e.width, h: e.height, text: '', color: '#64748B', dashed: true });
      addText(frames, `${e.id}-name`, { x: e.x + 9, y: e.y - 34, strokeColor: '#64748B' }, e.name || 'Frame');
    } else if (SHAPES[e.type]) {
      nodes.push({
        id: e.id, type: SHAPES[e.type], x: e.x, y: e.y, w: e.width, h: e.height, color: color(e.strokeColor),
        text: labels.get(e.id) || (e.type === 'image' ? 'Image' : e.link && /^(embeddable|iframe)$/.test(e.type) ? e.link : ''),
        dashed: dashed(e) || e.type === 'image',
      });
    } else if ((e.type === 'arrow' || e.type === 'line') && Array.isArray(e.points) && e.points.length > 1) {
      const at = p => ({ x: e.x + p[0], y: e.y + p[1] });
      const end = binding => {
        const target = byId.get(binding?.elementId);
        if (!target && binding && onBoard(binding.elementId)) return binding.elementId;
        // An arrow attached to a label belongs to the shape around it
        const id = target?.type === 'text' && labels.has(target.containerId) ? target.containerId : target?.id;
        const t = byId.get(id)?.type;
        return t && (t === 'text' || t.endsWith('frame') || SHAPES[t]) ? id : null;
      };
      const base = { color: color(e.strokeColor), dashed: dashed(e) };
      let from = end(e.startBinding);
      let to = end(e.endBinding);
      // Attached arrows point at a shape's middle, which looks wrong for a box around the
      // other end. Leave that end where it was drawn.
      if (from && to && from !== to) {
        const [a, b] = [byId.get(from), byId.get(to)];
        if (!a || !b) { /* one is only on the board */ } else if (contains(a, b)) from = null;
        else if (contains(b, a)) to = null;
      }
      if (e.type === 'line' && !from && !to && e.points.length > 2) {
        // Free-standing outline: keep its bends as separate lines
        const points = e.points.slice(0, 60);
        points.slice(1).forEach((p, i) => edges.push({ ...base, id: `${e.id}-${i}`, fromPt: at(points[i]), toPt: at(p), arrowEnd: false }));
        continue;
      }
      const edge = { ...base, id: e.id, fromId: from, toId: to, fromPt: at(e.points[0]), toPt: at(e.points[e.points.length - 1]), label: (labels.get(e.id) || '').replace(/\s*\n\s*/g, ' '), arrowEnd: !!e.endArrowhead, bidirectional: !!e.startArrowhead && !!e.endArrowhead };
      if (e.startArrowhead && !e.endArrowhead) {
        // This app's single arrowhead is always at the end
        Object.assign(edge, { fromId: to, toId: from, fromPt: edge.toPt, toPt: edge.fromPt, arrowEnd: true });
      }
      if (from && from === to) skipped++;
      else edges.push(edge);
    } else if (e.type !== 'selection') skipped++;
  }
  const count = nodes.length + frames.length + edges.length;
  const out = {
    nodes: [...frames, ...nodes].map(n => cleanNode(n.id, n)).filter(Boolean),
    edges: edges.map(e => cleanEdge(e.id, e)).filter(Boolean),
  };
  return { ...out, skipped: skipped + count - out.nodes.length - out.edges.length };
}

// ---------------------------------------------------------------- Mermaid
const escape = text => text.trim()
  .replace(/[#&<>"`\\]/g, c => `#${c.charCodeAt(0)};`)
  .replace(/\s*\n\s*/g, '<br/>');

/** Returns { code, skipped }, where skipped counts arrows that do not connect two items. */
export function toMermaid({ nodes, edges }) {
  const area = b => b.w * b.h;
  const items = nodes.map((node, i) => ({ node, id: `n${i + 1}`, box: boundsOf(node), title: [node.type === 'image' ? 'Image' : plain(node.text || '', node.type === 'text')], kids: [], parent: null, used: false }));
  const byNode = new Map(items.map(i => [i.node.id, i]));

  // Arrow ends that were left just beside a shape still count as connected to it
  const near = pt => {
    let best = null;
    let bestDistance = 40;
    for (const i of items) {
      const dx = Math.max(i.box.x - pt.x, 0, pt.x - i.box.x - i.box.w);
      const dy = Math.max(i.box.y - pt.y, 0, pt.y - i.box.y - i.box.h);
      const d = Math.hypot(dx, dy);
      if (d < bestDistance || (best && d === bestDistance && area(i.box) < area(best.box))) {
        best = i;
        bestDistance = d;
      }
    }
    return best;
  };
  const links = edges.map(edge => ({ edge, from: byNode.get(edge.fromId) || near(edge.fromPt), to: byNode.get(edge.toId) || near(edge.toPt) }))
    .filter(l => l.from && l.to && l.from !== l.to);
  links.forEach(l => { l.from.used = l.to.used = true; });

  // Whatever lies inside a box belongs to it
  const boxes = items.filter(i => i.node.type !== 'text').sort((a, b) => area(a.box) - area(b.box));
  for (const i of items) {
    const { x, y, w, h } = i.box;
    const loose = i.node.type === 'text' && !i.used;
    const parent = boxes.find(b => b !== i && (loose
      ? x + w / 2 > b.box.x && x + w / 2 < b.box.x + b.box.w && y + h / 2 > b.box.y && y + h / 2 < b.box.y + b.box.h
      : b.node.type === 'box' && area(b.box) > area(i.box) && x >= b.box.x && y >= b.box.y && x + w <= b.box.x + b.box.w && y + h <= b.box.y + b.box.h));
    if (!parent) continue;
    if (loose) {
      i.merged = true; // a note inside a shape is part of its text
      parent.title.push(...i.title);
    } else {
      i.parent = parent;
      parent.kids.push(i);
    }
  }

  const inside = (a, b) => { for (let p = a.parent; p; p = p.parent) if (p === b) return true; return false; };
  const valid = links.filter(l => !inside(l.from, l.to) && !inside(l.to, l.from)); // Mermaid cannot draw these
  const spread = axis => valid.reduce((s, l) => s + Math.abs((l.to.box[axis] + l.to.box[axis === 'x' ? 'w' : 'h'] / 2) - (l.from.box[axis] + l.from.box[axis === 'x' ? 'w' : 'h'] / 2)), 0);
  const direction = spread('x') >= spread('y') ? 'LR' : 'TD';

  const out = [`flowchart ${direction}`];
  const styles = [];
  const write = (i, pad) => {
    if (i.merged) return;
    const label = `"${escape(i.title.filter(Boolean).join('\n')) || ' '}"`;
    if (i.kids.length) {
      out.push(`${pad}subgraph ${i.id}[${label}]`);
      i.kids.forEach(k => write(k, `${pad}  `));
      out.push(`${pad}end`);
    } else if (i.node.type === 'diamond') out.push(`${pad}${i.id}{${label}}`);
    else if (i.node.type === 'ellipse') out.push(`${pad}${i.id}([${label}])`);
    else out.push(`${pad}${i.id}[${label}]`);

    const css = [];
    if (i.node.type === 'text') css.push('fill:none', 'stroke:none');
    else if (i.node.color.toUpperCase() !== DEFAULT) css.push(`stroke:${i.node.color}`);
    if (i.node.dashed) css.push('stroke-dasharray:6 5');
    if (css.length) styles.push(`  style ${i.id} ${css.join(',')}`);
  };
  items.filter(i => !i.parent).forEach(i => write(i, '  '));
  valid.forEach(({ edge, from, to }, n) => {
    const line = edge.dashed ? '-.-' : '---';
    const backwards = edge.bidirectional && edge.arrowEnd === false; // its only head is at the start
    const arrow = backwards ? (edge.dashed ? '-.->' : '-->') : edge.bidirectional ? (edge.dashed ? '<-.->' : '<-->') : edge.arrowEnd === false ? line : edge.dashed ? '-.->' : '-->';
    const [a, b] = backwards ? [to, from] : [from, to];
    out.push(`  ${a.id} ${arrow}${edge.label ? `|"${escape(plain(edge.label, false))}"|` : ''} ${b.id}`);
    if (edge.color.toUpperCase() !== DEFAULT) styles.push(`  linkStyle ${n} stroke:${edge.color}`);
  });
  return { code: `${[...out, ...styles].join('\n')}\n`, skipped: edges.length - valid.length };
}
