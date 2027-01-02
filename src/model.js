// Shared by the app (collab.js) and the MCP server: the board format and its validation.
export const APP_ID = 'kai4avaya.github.io/whiteboard';
export const NODE_TYPES = ['box', 'diamond', 'ellipse', 'text'];

// Everything from a link or another person passes through here before it is drawn.
export const num = v => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) < 1e7;
export const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');
export const color = v => (/^#[0-9a-f]{6}$/i.test(v) ? v : '#1E293B');
const point = p => (p && num(p.x) && num(p.y) ? { x: p.x, y: p.y } : null);
export const refId = v => (typeof v === 'string' && v ? v : null);

// A picture carries its data. Checking a long one takes time, so remember the good ones.
const MAX_PICTURE = 600_000;
const pictures = new Set();
function picture(src) {
  if (pictures.has(src)) return true;
  if (typeof src !== 'string' || src.length > MAX_PICTURE || !/^data:image\/(webp|jpeg|png);base64,[A-Za-z0-9+/]+=*$/.test(src)) return false;
  if (pictures.size > 100) pictures.clear();
  pictures.add(src);
  return true;
}

export function cleanNode(id, n) {
  if (!n || !num(n.x) || !num(n.y)) return null;
  if (n.type === 'image') {
    if (!picture(n.src) || !num(n.w) || !num(n.h) || n.w <= 0 || n.h <= 0) return null;
    return { id, type: 'image', x: n.x, y: n.y, w: n.w, h: n.h, text: '', color: color(n.color), src: n.src };
  }
  if (!NODE_TYPES.includes(n.type)) return null;
  const out = { id, type: n.type, x: n.x, y: n.y, text: str(n.text, 20000), color: color(n.color) };
  if (n.type !== 'text' || (num(n.w) && num(n.h))) {
    out.w = num(n.w) && n.w > 0 ? n.w : 160;
    out.h = num(n.h) && n.h > 0 ? n.h : 74;
    out.dashed = !!n.dashed;
  }
  return out;
}

const bend = b => (b && (b.axis === 'x' || b.axis === 'y') && num(b.t) && num(b.off) ? { axis: b.axis, t: b.t, off: b.off, ...(num(b.pos) && { pos: b.pos }) } : null);

export function cleanEdge(id, e) {
  if (!e) return null;
  return {
    id,
    fromId: refId(e.fromId),
    toId: refId(e.toId),
    fromPt: point(e.fromPt) || { x: 0, y: 0 },
    toPt: point(e.toPt) || { x: 100, y: 0 },
    label: str(e.label, 2000),
    color: color(e.color),
    dashed: !!e.dashed,
    bidirectional: !!e.bidirectional,
    arrowEnd: e.arrowEnd !== false,
    ...(bend(e.bend) && { bend: bend(e.bend) }),
  };
}

// "<room id>.<key>", as found after "#room=" in a live link
export function parseRoom(value) {
  const [, room, key] = /^([\w-]{16,64})\.([\w-]{16,64})$/.exec(value) || [];
  return room ? { room, key } : null;
}
