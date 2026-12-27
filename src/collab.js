// Live collaboration: Yjs merges edits, Trystero connects browsers over WebRTC.
// Built into ../collab.js (see README). Talks to the app through window.wbHost.
import * as Y from 'yjs';
import { joinRoom } from 'trystero';

const host = window.wbHost;
const $ = id => document.getElementById(id);

const APP_ID = 'kai4avaya.github.io/whiteboard';
const LOCAL = 'local';
const REMOTE = 'remote';
const PUSH_MS = 50;
const CURSOR_MS = 50;
const RESYNC_MS = 15000;
const MAX_COPY_BYTES = 5_000_000;
const NODE_TYPES = ['box', 'diamond', 'ellipse', 'text'];
const PEER_COLORS = ['#2563EB', '#059669', '#B45309', '#E11D48', '#7C3AED', '#0E7490', '#BE185D', '#4D7C0F'];
const ANIMALS = ['Otter', 'Heron', 'Lynx', 'Raven', 'Badger', 'Gecko', 'Marten', 'Ibis'];

const pick = list => list[Math.floor(Math.random() * list.length)];
const attempt = promise => Promise.resolve(promise).catch(() => {}); // sends fail when a peer drops; resync recovers

// ---------------------------------------------------------------- encoding
function toBase64Url(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
const fromBase64Url = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
const randomToken = bytes => toBase64Url(crypto.getRandomValues(new Uint8Array(bytes)));

async function readAll(stream, limit) {
  const chunks = [];
  let size = 0;
  const reader = stream.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > limit) {
      reader.cancel().catch(() => {});
      throw new Error('Too large');
    }
    chunks.push(value);
  }
  return new Uint8Array(await new Blob(chunks).arrayBuffer());
}
const pipe = (bytes, transform, limit = Infinity) => readAll(new Blob([bytes]).stream().pipeThrough(transform), limit);

// ---------------------------------------------------------------- validation
// Everything from a link or another person passes through here before it is drawn.
const num = v => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) < 1e7;
const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');
const color = v => (/^#[0-9a-f]{6}$/i.test(v) ? v : '#1E293B');
const point = p => (p && num(p.x) && num(p.y) ? { x: p.x, y: p.y } : null);
const refId = v => (typeof v === 'string' && v ? v : null);

function cleanNode(id, n) {
  if (!n || !NODE_TYPES.includes(n.type) || !num(n.x) || !num(n.y)) return null;
  const out = { id, type: n.type, x: n.x, y: n.y, text: str(n.text, 20000), color: color(n.color) };
  if (n.type !== 'text' || (num(n.w) && num(n.h))) {
    out.w = num(n.w) && n.w > 0 ? n.w : 160;
    out.h = num(n.h) && n.h > 0 ? n.h : 74;
    out.dashed = !!n.dashed;
  }
  return out;
}

function cleanEdge(id, e) {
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
  };
}

// ---------------------------------------------------------------- identity
const me = {
  name: localStorage.getItem('syswb_name') || `${pick(ANIMALS)} ${Math.floor(Math.random() * 90 + 10)}`,
  color: pick(PEER_COLORS),
};
localStorage.setItem('syswb_name', me.name);

// ---------------------------------------------------------------- session
let session = null;

function createSession({ room: roomId, key, doc: saved }) {
  const doc = new Y.Doc();
  const maps = { nodes: doc.getMap('nodes'), edges: doc.getMap('edges') };
  const meta = doc.getMap('meta');
  // What the app and the document last agreed on: id -> { field: JSON }
  const last = { nodes: new Map(), edges: new Map() };
  let lastName = host.board().name;

  const peers = new Map(); // peerId -> { name, color, x, y, el }
  let room = null;
  let send = null;
  let closed = false;
  let joining = Promise.resolve();
  let pushTimer = null;
  let pullTimer = null;
  let cursorTimer = null;
  let cursor = null;
  let problem = '';

  const fields = item => Object.fromEntries(Object.entries(item).filter(([k, v]) => k !== 'id' && v !== undefined).map(([k, v]) => [k, JSON.stringify(v)]));

  // App -> document: write only the fields that changed here
  function push() {
    clearTimeout(pushTimer);
    pushTimer = null;
    if (closed) return;
    const board = host.board();
    doc.transact(() => {
      for (const kind of ['nodes', 'edges']) {
        const map = maps[kind];
        const seen = new Set();
        let order = null;
        for (const item of board[kind]) {
          seen.add(item.id);
          const now = fields(item);
          const before = last[kind].get(item.id);
          if (!before) {
            if (order === null) {
              order = 0;
              map.forEach(m => { order = Math.max(order, m.get('order') || 0); });
            }
            const entry = new Y.Map();
            for (const k in now) entry.set(k, JSON.parse(now[k]));
            entry.set('order', ++order);
            map.set(item.id, entry);
          } else {
            const entry = map.get(item.id); // missing if someone just deleted it
            if (entry) for (const k in now) if (now[k] !== before[k]) entry.set(k, JSON.parse(now[k]));
          }
          last[kind].set(item.id, now);
        }
        for (const id of [...last[kind].keys()]) {
          if (seen.has(id)) continue;
          map.delete(id);
          last[kind].delete(id);
        }
      }
      if (board.name !== lastName) {
        lastName = board.name;
        meta.set('name', board.name);
      }
    }, LOCAL);
  }

  // Document -> app
  function pull() {
    clearTimeout(pullTimer);
    pullTimer = null;
    if (closed) return;
    push();
    show();
  }

  // On its own only when reopening a saved session: pushing first would re-add every
  // shape as new and bring back ones that others deleted in the meantime.
  function show() {
    const next = {};
    for (const [kind, clean] of [['nodes', cleanNode], ['edges', cleanEdge]]) {
      const items = [];
      maps[kind].forEach((entry, id) => {
        if (!(entry instanceof Y.Map)) return;
        const item = clean(id, entry.toJSON());
        if (item) items.push({ item, order: Number(entry.get('order')) || 0 });
      });
      items.sort((a, b) => a.order - b.order || (a.item.id < b.item.id ? -1 : 1));
      next[kind] = items.map(i => i.item);
      last[kind] = new Map(next[kind].map(item => [item.id, fields(item)]));
    }
    next.name = str(meta.get('name'), 200);
    if (next.name) lastName = next.name;
    host.applyRemote(next);
  }

  if (saved) Y.applyUpdate(doc, saved, REMOTE);
  else if (host.board().nodes.length || host.board().edges.length) {
    push();
    meta.set('name', host.board().name);
  }

  // Undo covers only this person's edits. The app marks each step with checkpoint().
  const undoManager = new Y.UndoManager([maps.nodes, maps.edges], { trackedOrigins: new Set([LOCAL]), captureTimeout: Infinity });
  for (const ev of ['stack-item-added', 'stack-item-popped', 'stack-cleared']) undoManager.on(ev, () => { if (session === api) host.updateUndoBtn(); });

  doc.on('update', (update, origin) => {
    // Passing on received updates bridges people who cannot reach each other directly.
    // It ends by itself: an update that brings nothing new raises no event.
    if (send) attempt(send.update(update));
    if (origin !== LOCAL && !pullTimer) pullTimer = setTimeout(pull, 16);
  });

  // ------------------------------------------------------------ network
  function connect() {
    joining = joining.then(async () => {
      if (room) {
        const old = room;
        room = null;
        send = null;
        clearPeers();
        await attempt(old.leave());
      }
      if (closed) return;
      problem = '';
      const joined = joinRoom({
        appId: APP_ID,
        password: key,
        identity: 'none', // each tab is its own participant, with no lasting ID
        relayConfig: { warnOnRelayFailure: false },
      }, roomId);
      room = joined;
      const update = joined.makeAction('update');
      const vector = joined.makeAction('vector');
      const presence = joined.makeAction('presence');
      send = {
        update: (data, target) => update.send(data, target && { target }),
        vector: target => vector.send(Y.encodeStateVector(doc), target && { target }),
        presence: target => presence.send({ name: me.name, color: me.color, x: cursor ? cursor.x : null, y: cursor ? cursor.y : null }, target && { target }),
      };
      update.onMessage(data => {
        if (room !== joined) return;
        try {
          Y.applyUpdate(doc, data, REMOTE);
        } catch (err) {
          console.error('Ignored a bad update:', err);
        }
      });
      vector.onMessage((data, { peerId }) => {
        if (room !== joined) return;
        push();
        try {
          const missing = Y.encodeStateAsUpdate(doc, data);
          if (missing.length > 2) attempt(send.update(missing, peerId));
        } catch (err) {
          console.error('Ignored a bad sync request:', err);
        }
      });
      presence.onMessage((data, { peerId }) => {
        const peer = peers.get(peerId);
        if (room !== joined || !peer || !data) return;
        const isNew = peer.name !== str(data.name, 24) || peer.color !== color(data.color);
        Object.assign(peer, { name: str(data.name, 24), color: color(data.color), x: num(data.x) ? data.x : null, y: num(data.y) ? data.y : null });
        drawCursor(peer);
        if (isNew) renderShare();
      });
      joined.onPeerJoin(({ peerId }) => {
        if (room !== joined) return;
        problem = '';
        if (!peers.has(peerId)) peers.set(peerId, { name: 'Guest', color: '#64748B', x: null, y: null, el: null });
        attempt(send.vector(peerId));
        attempt(send.presence(peerId));
        renderShare();
      }, { replay: true });
      joined.onPeerLeave(({ peerId }) => {
        if (room !== joined) return;
        const peer = peers.get(peerId);
        if (peer && peer.el) peer.el.remove();
        peers.delete(peerId);
        renderShare();
      });
      joined.onError(err => {
        if (room !== joined) return;
        console.warn('Collaboration:', err.code, err.message);
        if (err.code === 'peer-connect-failed') problem = 'Someone tried to join, but a network blocked the direct connection. Try another Wi-Fi or mobile data.';
        if (err.code === 'relay-failed') problem = 'Could not reach the services that introduce devices to each other. Check your connection.';
        renderShare();
      });
      renderShare();
    }).catch(err => {
      console.error('Could not join:', err);
      problem = 'Could not start the live connection.';
      renderShare();
    });
  }

  function clearPeers() {
    peers.forEach(p => p.el && p.el.remove());
    peers.clear();
  }

  // ------------------------------------------------------------ cursors
  function drawCursor(peer, jump) {
    if (peer.x === null || peer.y === null) {
      if (peer.el) peer.el.hidden = true;
      return;
    }
    if (!peer.el) {
      peer.el = document.createElement('div');
      peer.el.className = 'peer-cursor';
      peer.el.innerHTML = '<svg viewBox="0 0 18 18"><path d="M2 2l5 14 2.5-6L16 7.5z" stroke="#fff" stroke-width="1.5" stroke-linejoin="round"/></svg><span></span>';
      $('peer-cursors').appendChild(peer.el);
      jump = true;
    }
    const at = host.worldToScreen(peer.x, peer.y);
    peer.el.hidden = false;
    peer.el.style.transition = jump ? 'none' : '';
    peer.el.style.transform = `translate(${at.x - 2}px, ${at.y - 2}px)`;
    peer.el.querySelector('path').setAttribute('fill', peer.color);
    peer.el.querySelector('span').style.background = peer.color;
    peer.el.querySelector('span').textContent = peer.name;
  }

  function sendPresence() {
    if (cursorTimer) return;
    cursorTimer = setTimeout(() => {
      cursorTimer = null;
      if (send && peers.size) attempt(send.presence());
    }, CURSOR_MS);
  }

  const resync = setInterval(() => {
    if (send && peers.size) attempt(send.vector());
  }, RESYNC_MS);

  const api = {
    link: () => `${location.origin}${location.pathname}#room=${roomId}.${key}`,
    peers,
    connect,
    show,
    status: () => problem || (peers.size
      ? `Live with ${peers.size} other ${peers.size === 1 ? 'person' : 'people'}.`
      : !maps.nodes.size && !meta.size && !host.board().nodes.length ? 'Looking for someone who has this board open. It appears here as soon as they are online.'
      : 'Waiting for others. Send them the link and keep this board open.'),
    setCursor(point) {
      cursor = point;
      sendPresence();
    },
    presenceChanged: sendPresence,
    // called by the app
    changed() {
      if (!pushTimer) pushTimer = setTimeout(push, PUSH_MS);
    },
    checkpoint() {
      push();
      undoManager.stopCapturing();
    },
    undo() {
      push();
      undoManager.undo();
      pull();
    },
    redo() {
      push();
      undoManager.redo();
      pull();
    },
    canUndo: () => undoManager.canUndo(),
    canRedo: () => undoManager.canRedo(),
    viewportChanged: () => peers.forEach(p => drawCursor(p, true)),
    snapshot() {
      push();
      return { room: roomId, key, doc: Y.encodeStateAsUpdate(doc) };
    },
    close() {
      if (closed) return;
      push();
      closed = true;
      clearTimeout(pushTimer);
      clearTimeout(pullTimer);
      clearTimeout(cursorTimer);
      clearInterval(resync);
      clearPeers();
      const old = room;
      room = null;
      if (old) {
        const leave = joining.then(() => attempt(old.leave()));
        leaving.set(roomId, leave);
        leave.then(() => leaving.get(roomId) === leave && leaving.delete(roomId));
      }
      send = null;
      if (session === api) session = null;
      renderShare();
    },
  };
  joining = leaving.get(roomId) || joining; // rejoining is only allowed after leaving has finished
  return api;
}
const leaving = new Map();

function openSession(config) {
  session = createSession(config);
  host.setSession(session);
  if (config.doc) session.show();
  session.connect();
  renderShare();
}

// ---------------------------------------------------------------- links
async function openLink() {
  const hash = location.hash.slice(1);
  const [, kind, value] = /^(room|copy)=(.+)$/.exec(hash) || [];
  if (!kind) return false;
  // Drop the secret from the address bar, and do not import again on reload
  history.replaceState(null, '', location.pathname + location.search);

  if (kind === 'room') {
    const [, room, key] = /^([\w-]{16,64})\.([\w-]{16,64})$/.exec(value) || [];
    if (!room) {
      host.showToast('That live link is incomplete');
      return false;
    }
    if (session && host.savedCollab()?.room === room) return true;
    host.flushSave();
    const known = (await host.listBoards()).find(b => b.collab && b.collab.room === room);
    if (known) {
      host.loadBoardObject(known); // reopens its session through onBoardOpened
    } else {
      host.createFreshBoard('Shared board');
      openSession({ room, key });
    }
    host.showToast('Joining live board…');
    return true;
  }

  try {
    const bytes = await pipe(fromBase64Url(value), new DecompressionStream('deflate-raw'), MAX_COPY_BYTES);
    const data = JSON.parse(new TextDecoder().decode(bytes));
    const clean = (list, fn) => (Array.isArray(list) ? list : []).filter(i => i && refId(i.id)).map(i => fn(i.id, i)).filter(Boolean);
    const board = host.createFreshBoard(str(data.name, 200) || 'Shared copy');
    board.nodes = clean(data.nodes, cleanNode);
    board.edges = clean(data.edges, cleanEdge);
    window.wb.fitView();
    window.wb.clearSelection();
    host.showToast('Opened your own copy');
    return true;
  } catch (err) {
    console.error('Bad copy link:', err);
    host.showToast('That copy link is damaged or incomplete');
    return false;
  }
}

async function copyLinkUrl() {
  const { name, nodes, edges } = host.board();
  const bytes = await pipe(new TextEncoder().encode(JSON.stringify({ name, nodes, edges })), new CompressionStream('deflate-raw'));
  return `${location.origin}${location.pathname}#copy=${toBase64Url(bytes)}`;
}

// ---------------------------------------------------------------- UI
const dialog = $('share-dialog');

function renderShare() {
  const live = !!session;
  $('btn-share').classList.toggle('live', live);
  $('share-badge').hidden = !live;
  $('share-badge').textContent = live ? session.peers.size + 1 : '';
  $('share-off').hidden = live;
  $('share-on').hidden = !live;
  if (!live) return;
  $('share-status').textContent = session.status();
  $('share-link').value = session.link();
  if (document.activeElement !== $('share-name')) $('share-name').value = me.name;
  $('share-people').replaceChildren(...[{ name: `${me.name} (you)`, color: me.color }, ...session.peers.values()].map(p => {
    const li = document.createElement('li');
    const dot = document.createElement('i');
    dot.style.background = p.color;
    li.append(dot, p.name || 'Guest');
    return li;
  }));
}

async function shareUrl(button, url) {
  const label = button.dataset.label || (button.dataset.label = button.textContent);
  let done = 'Copied';
  if (matchMedia('(pointer: coarse)').matches && navigator.share) {
    try {
      await navigator.share({ title: host.board().name, url });
      return;
    } catch (err) {
      if (err.name === 'AbortError') return;
    }
  }
  try {
    await navigator.clipboard.writeText(url);
  } catch {
    window.prompt('Copy this link:', url);
    done = label;
  }
  button.textContent = done;
  setTimeout(() => { button.textContent = label; }, 1800);
}

$('btn-share').addEventListener('click', () => {
  renderShare();
  dialog.showModal();
});
$('share-close').addEventListener('click', () => dialog.close());
dialog.addEventListener('click', e => { if (e.target === dialog) dialog.close(); });
$('share-start').addEventListener('click', () => openSession({ room: randomToken(16), key: randomToken(24) }));
$('share-stop').addEventListener('click', () => {
  host.setSession(null);
  renderShare();
});
$('share-copy').addEventListener('click', e => shareUrl(e.currentTarget, session.link()));
$('share-snapshot').addEventListener('click', async e => {
  const button = e.currentTarget;
  const url = await copyLinkUrl();
  if (url.length > 8000) host.showToast('Large board: some chat apps cut long links. Export JSON is safer.');
  shareUrl(button, url);
});
$('share-name').addEventListener('input', e => {
  me.name = e.target.value.trim().slice(0, 24) || 'Guest';
  localStorage.setItem('syswb_name', me.name);
  if (session) session.presenceChanged();
});
$('share-name').addEventListener('change', renderShare);

const svg = $('wb-svg');
const track = e => { if (session) session.setCursor(host.screenToWorld(e.clientX, e.clientY)); };
const untrack = () => { if (session) session.setCursor(null); };
svg.addEventListener('pointerdown', track);
svg.addEventListener('pointermove', track);
svg.addEventListener('pointerleave', untrack);
for (const ev of ['pointerup', 'pointercancel']) svg.addEventListener(ev, e => { if (e.pointerType !== 'mouse') untrack(); });

// Phones drop connections in the background; rejoin on return
let hiddenAt = 0;
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') hiddenAt = Date.now();
  else if (session && !session.peers.size && Date.now() - hiddenAt > 5000) session.connect();
});
window.addEventListener('online', () => { if (session && !session.peers.size) session.connect(); });

function resume() {
  const saved = host.savedCollab();
  if (saved && !session) openSession(saved);
  renderShare();
}

(async () => {
  await host.ready;
  host.onBoardOpened(resume);
  if (!(await openLink())) resume();
  window.addEventListener('hashchange', openLink);
})();
