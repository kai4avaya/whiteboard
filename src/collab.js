// Live collaboration: Yjs merges edits, Trystero connects browsers over WebRTC.
// Built into ../collab.js (see README). Talks to the app through window.wbHost.
import * as Y from 'yjs';
import { joinRoom } from 'trystero';
import { APP_ID, num, str, color, refId, cleanNode, cleanEdge, parseRoom } from './model.js';
import { AgentBoard, BoardError, parseChanges } from './agents.js';
import { invitation, messageForAI, readAnswer, webPage } from './invite.js';
import { openWebLink } from './web.js';

const host = window.wbHost;
const $ = id => document.getElementById(id);

const LOCAL = 'local';
const REMOTE = 'remote';
const PUSH_MS = 50;
const CURSOR_MS = 50;
const RESYNC_MS = 15000;
const MAX_COPY_BYTES = 5_000_000;
const REPEAT_MS = 10 * 60_000;
const PEER_COLORS = ['#2563EB', '#059669', '#B45309', '#E11D48', '#7C3AED', '#0E7490', '#BE185D', '#4D7C0F'];
const ANIMALS = ['Otter', 'Heron', 'Lynx', 'Raven', 'Badger', 'Gecko', 'Marten', 'Ibis'];

const fingerprint = async text => toBase64Url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))).subarray(0, 12));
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

// ---------------------------------------------------------------- identity
const me = {
  name: localStorage.getItem('syswb_name') || `${pick(ANIMALS)} ${Math.floor(Math.random() * 90 + 10)}`,
  color: pick(PEER_COLORS),
};
localStorage.setItem('syswb_name', me.name);

// ---------------------------------------------------------------- session
let session = null;

function createSession({ room: roomId, key, doc: saved, fresh }) {
  const doc = new Y.Doc();
  const helpers = new AgentBoard(doc); // AIs whose changes are opened or pasted in this tab
  const helperMarks = new Map();
  const maps = { nodes: doc.getMap('nodes'), edges: doc.getMap('edges') };
  const meta = doc.getMap('meta');
  // What the app and the document last agreed on: id -> { field: JSON }
  const last = { nodes: new Map(), edges: new Map() };
  let lastName = host.board().name;

  const peers = new Map(); // peerId -> { name, color, x, y, el, agents: Map(name -> same) or null }
  let room = null;
  let send = null;
  let closed = false;
  let joining = Promise.resolve();
  let pushTimer = null;
  let pullTimer = null;
  let cursorTimer = null;
  let cursor = null;
  let problem = '';

  // Picture data is long and never changes in part, so it stays as it is
  const fields = item => Object.fromEntries(Object.entries(item).filter(([k, v]) => k !== 'id' && v !== undefined).map(([k, v]) => [k, k === 'src' ? v : JSON.stringify(v)]));
  const value = (k, v) => (k === 'src' ? v : JSON.parse(v));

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
            for (const k in now) entry.set(k, value(k, now[k]));
            entry.set('order', ++order);
            map.set(item.id, entry);
          } else {
            const entry = map.get(item.id); // missing if someone just deleted it
            if (entry) for (const k in now) if (now[k] !== before[k]) entry.set(k, value(k, now[k]));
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
  else if (fresh) {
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
      const agents = joined.makeAction('agents');
      send = {
        update: (data, target) => update.send(data, target && { target }),
        undoAgent: (name, target) => agents.send({ undo: name }, { target }),
        vector: target => vector.send(Y.encodeStateVector(doc), target && { target }),
        presence: target => presence.send({ name: me.name, color: me.color, x: cursor ? cursor.x : null, y: cursor ? cursor.y : null, guests: guestList() }, target && { target }),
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
        const before = roster(peer);
        place(peer, data);
        // The agent server is one peer that speaks for several AI agents. A person's browser
        // can have AI guests too.
        peer.server = Array.isArray(data.agents);
        const list = peer.server ? data.agents : data.guests;
        if (Array.isArray(list) || peer.agents) {
          const old = peer.agents || new Map();
          peer.agents = new Map();
          for (const a of (Array.isArray(list) ? list : []).slice(0, 32)) {
            const name = a && str(a.name, 32);
            if (!name || peer.agents.has(name)) continue;
            const agent = old.get(name) || { el: null };
            old.delete(name);
            peer.agents.set(name, agent);
            place(agent, a);
            agent.name = name;
            agent.agent = true;
          }
          old.forEach(removeCursor);
        }
        marks(peer).forEach(m => drawCursor(m));
        if (roster(peer) !== before) renderShare();
      });
      agents.onMessage(data => {
        if (room === joined && data) undoHelper(str(data.undo, 32));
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
        if (peer) [peer, ...marks(peer)].forEach(removeCursor);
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
    peers.forEach(p => [p, ...marks(p)].forEach(removeCursor));
    peers.clear();
  }

  // ------------------------------------------------------------ cursors
  const marks = peer => [...(peer.server ? [] : [peer]), ...(peer.agents ? peer.agents.values() : [])];
  const roster = peer => JSON.stringify(marks(peer).map(m => [m.name, m.color]));
  const removeCursor = mark => {
    if (mark.el) mark.el.remove();
    mark.el = null;
  };
  const place = (mark, data) => Object.assign(mark, { name: str(data.name, 24), color: color(data.color), x: num(data.x) ? data.x : null, y: num(data.y) ? data.y : null });

  const guestList = () => [...helpers.agents.values()].map(({ name, color, x, y }) => ({ name, color, x, y }));
  helpers.online = () => [`${me.name} (has the board open)`, ...api.others().filter(o => !helpers.agents.has(o.name)).map(o => (o.agent ? `${o.name} (agent)` : o.name))];
  helpers.presenceChanged = () => {
    for (const guest of guestList()) {
      const mark = helperMarks.get(guest.name) || { el: null, agent: true };
      helperMarks.set(guest.name, mark);
      place(mark, guest);
      mark.name = guest.name;
      drawCursor(mark);
    }
    sendPresence();
    renderShare();
  };
  function undoHelper(name) {
    const agent = helpers.agents.get(name);
    if (!agent) return;
    push();
    helpers.undo(agent, Infinity);
    pull();
  }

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

  // ------------------------------------------------------------ AIs that open the link
  async function answerWeb(kind, changes) {
    if (!meta.size && !api.hasContent()) return null; // still waiting for the board itself
    if (kind === 'here') return {};
    try {
      if (kind === 'read') return { ok: true, text: webPage({ url: web.url, listing: api.listing() }) };
      // Tools and link previews repeat requests, which must not draw everything twice
      const mark = await fingerprint(changes);
      if (closed) return null;
      const stored = meta.get('webSeen');
      const seen = (Array.isArray(stored) ? stored : []).filter(s => s && Date.now() - s.at < REPEAT_MS);
      if (seen.some(s => s.mark === mark)) return { ok: true, text: `These exact changes were already made a moment ago, so nothing was added again.\n\n${api.listing()}` };
      const { result } = api.applyAnswer(readAnswer(changes));
      meta.set('webSeen', [...seen, { mark, at: Date.now() }].slice(-50));
      return { ok: true, text: `Done. Everyone on the board can see it.\n${result}` };
    } catch (err) {
      if (!(err instanceof BoardError)) console.error(err);
      return { ok: false, text: err instanceof BoardError ? err.message : 'Something went wrong. Read the board to see what is on it.' };
    }
  }
  const web = openWebLink({ room: roomId, key, answer: answerWeb, changed: () => { if (session === api) renderShare(); } });

  const api = {
    // One link for people and AIs. Without the service, the direct link still works for people.
    link: () => `${web.url && !web.failed ? web.url : location.origin + location.pathname}#room=${roomId}.${key}`,
    peers,
    connect,
    show,
    /** Everyone else. An AI whose requests reached several tabs counts once. */
    others() {
      const people = [];
      const ais = new Map();
      for (const peer of peers.values()) {
        for (const m of marks(peer)) {
          if (m.agent) ais.set(m.name, { name: m.name, color: m.color, agent: true });
          else people.push({ name: m.name, color: m.color });
        }
      }
      for (const m of helperMarks.values()) ais.set(m.name, { name: m.name, color: m.color, agent: true });
      return [...people, ...ais.values()];
    },
    undoAgent(name) {
      undoHelper(name);
      for (const [peerId, peer] of peers) if (send && peer.agents?.has(name)) attempt(send.undoAgent(name, peerId));
    },
    /** Apply an AI's answer. Returns its name and what was changed. */
    applyAnswer(input) {
      const changes = parseChanges(input);
      const name = (typeof input.agent === 'string' && input.agent.trim().slice(0, 32)) || 'AI';
      push();
      const result = helpers.edit(helpers.agent(name), changes);
      pull();
      return { name, result };
    },
    listing() {
      push();
      return helpers.read({});
    },
    web,
    hasContent: () => maps.nodes.size + maps.edges.size > 0,
    status() {
      const others = api.others();
      const ais = others.filter(o => o.agent).length;
      const people = others.length - ais + 1;
      const count = `${people === 1 ? '1 person' : `${people} people`}${ais ? ` and ${ais} AI${ais === 1 ? '' : 's'}` : ''} on this board.`;
      const looking = !peers.size && !maps.nodes.size && !meta.size && !host.board().nodes.length;
      return [count, problem || (looking ? 'Looking for someone who has it open. It appears here as soon as they are online.' : '')].join(' ').trim();
    },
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
    viewportChanged: () => [...[...peers.values()].flatMap(marks), ...helperMarks.values()].forEach(m => drawCursor(m, true)),
    snapshot() {
      push();
      return { room: roomId, key, doc: Y.encodeStateAsUpdate(doc) };
    },
    close() {
      if (closed) return;
      push();
      closed = true;
      web.close();
      helperMarks.forEach(removeCursor);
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
const startSession = () => openSession({ room: randomToken(16), key: randomToken(24), fresh: true });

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
  if (!kind) {
    if (location.search === '?shared') {
      history.replaceState(null, '', location.pathname);
      host.showToast('That share link is incomplete. Ask for the whole link.');
    }
    return false;
  }
  // Drop the secret from the address bar, and do not import again on reload
  history.replaceState(null, '', location.pathname);

  if (kind === 'room') {
    const { room, key } = parseRoom(value.split('&')[0]) || {};
    const answer = /&edit=/.test(value) ? `#${value}` : null;
    if (!room) {
      host.showToast('That live link is incomplete');
      return false;
    }
    if (session && host.savedCollab()?.room === room) {
      if (answer) applyLink(answer);
      return true;
    }
    host.flushSave();
    const known = (await host.listBoards()).find(b => b.collab && b.collab.room === room);
    if (known) {
      host.loadBoardObject(known); // reopens its session through onBoardOpened
    } else {
      host.createFreshBoard('Shared board');
      openSession({ room, key });
    }
    host.showToast('Joining live board…');
    if (answer) applyLink(answer);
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

// A link from an AI, with its changes inside. Clicking it twice must not draw them twice.
async function applyLink(answer) {
  const target = session;
  const used = JSON.parse(localStorage.getItem('syswb_ai_links') || '[]');
  const mark = await fingerprint(answer);
  if (used.includes(mark)) {
    host.showToast('These changes are already on the board');
    return;
  }
  try {
    const input = readAnswer(answer);
    // On a new device the board has to arrive first, or its ids are unknown
    for (let i = 0; i < 100 && session === target && !target.hasContent(); i++) await new Promise(resolve => setTimeout(resolve, 200));
    if (session !== target) return;
    if (!target.hasContent()) throw new BoardError('Nobody with this board is online. Open the link again when they are.');
    const { name } = target.applyAnswer(input);
    localStorage.setItem('syswb_ai_links', JSON.stringify([...used, mark].slice(-50)));
    window.wb.fitView();
    host.showToast(`Added the changes from ${name}`);
  } catch (err) {
    if (!(err instanceof BoardError)) console.error(err);
    // Too long for a toast, so show it where the answer can also be pasted
    $('ai-problem').textContent = err instanceof BoardError ? err.message : 'Something went wrong. Nothing was changed.';
    $('ai-problem').hidden = false;
    $('share-more').open = true;
    renderShare();
    if (!dialog.open) dialog.showModal();
    $('ai-problem').scrollIntoView({ block: 'center' });
  }
}

async function copyLinkUrl() {
  const board = host.board();
  // Pictures are far too large for a link. Arrows to them stay where they are.
  const pictures = new Set(board.nodes.filter(n => n.type === 'image').map(n => n.id));
  const nodes = board.nodes.filter(n => !pictures.has(n.id));
  const edges = board.edges.map(e => {
    if (!pictures.has(e.fromId) && !pictures.has(e.toId)) return e;
    const at = host.edgeEnds(e);
    return {
      ...e,
      ...(pictures.has(e.fromId) && { fromId: null, fromPt: { x: at.x1, y: at.y1 } }),
      ...(pictures.has(e.toId) && { toId: null, toPt: { x: at.x2, y: at.y2 } }),
    };
  });
  const { name } = board;
  const bytes = await pipe(new TextEncoder().encode(JSON.stringify({ name, nodes, edges })), new CompressionStream('deflate-raw'));
  return { url: `${location.origin}${location.pathname}#copy=${toBase64Url(bytes)}`, pictures: pictures.size };
}

// ---------------------------------------------------------------- UI
const dialog = $('share-dialog');

function renderShare() {
  const live = !!session;
  $('btn-share').classList.toggle('live', live);
  $('share-badge').hidden = !live;
  $('share-badge').textContent = live ? session.others().length + 1 : '';
  $('share-on').hidden = !live;
  if (document.activeElement !== $('share-name')) $('share-name').value = me.name;
  if (!live) return;
  $('share-status').textContent = session.status();
  $('share-link').value = session.link();
  const others = session.others();
  $('share-people').hidden = !others.length;
  $('share-people').replaceChildren(...[{ name: `${me.name} (you)`, color: me.color }, ...others].map(p => {
    const li = document.createElement('li');
    const dot = document.createElement('i');
    dot.style.background = p.color;
    li.append(dot, `${p.name || 'Guest'}${p.agent ? ' (AI)' : ''}`);
    if (p.agent) {
      const undo = document.createElement('button');
      undo.textContent = 'Undo all its edits';
      undo.addEventListener('click', () => session.undoAgent(p.name));
      li.append(undo);
    }
    return li;
  }));
}

async function shareUrl(button, url, message) {
  const label = button.dataset.label || (button.dataset.label = button.textContent);
  let done = 'Copied';
  if (matchMedia('(pointer: coarse)').matches && navigator.share) {
    try {
      await navigator.share(message ? { text: message } : { title: host.board().name, url });
      return;
    } catch (err) {
      if (err.name === 'AbortError') return;
    }
  }
  try {
    await navigator.clipboard.writeText(message || url);
  } catch {
    window.prompt('Copy this:', message || url);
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
$('share-stop').addEventListener('click', () => {
  host.setSession(null);
  renderShare();
  dialog.close();
  host.showToast('Sharing stopped');
});
// Optional, because a browser can briefly pair a cached older page with this newer script
$('ai-copy')?.addEventListener('click', async e => {
  const button = e.currentTarget;
  if (!session) startSession();
  const { web } = session;
  await web.ready;
  const link = session.link();
  shareUrl(button, link, web.failed ? invitation({ link, listing: session.listing(), web: '' }) : messageForAI(web.url));
});
$('ai-invite').addEventListener('click', async e => {
  const button = e.currentTarget;
  if (!session) startSession();
  const { web } = session;
  await web.ready;
  const link = session.link();
  shareUrl(button, link, invitation({ link, listing: session.listing(), web: web.failed ? '' : web.url }));
});
$('ai-apply').addEventListener('click', () => {
  if (!session) startSession();
  try {
    const { name } = session.applyAnswer(readAnswer($('ai-answer').value));
    $('ai-answer').value = '';
    $('ai-problem').hidden = true;
    dialog.close();
    window.wb.fitView();
    host.showToast(`Added the changes from ${name}`);
  } catch (err) {
    if (!(err instanceof BoardError)) console.error(err);
    $('ai-problem').textContent = err instanceof BoardError ? err.message : 'Something went wrong. Nothing was changed.';
    $('ai-problem').hidden = false;
  }
});
$('share-copy').addEventListener('click', async e => {
  const button = e.currentTarget;
  if (!session) startSession();
  await session.web.ready;
  shareUrl(button, session.link());
});
$('share-snapshot').addEventListener('click', async e => {
  const button = e.currentTarget;
  const { url, pictures } = await copyLinkUrl();
  if (pictures) host.showToast('Pictures do not fit in this link. Share live or export JSON to include them.');
  else if (url.length > 8000) host.showToast('Large board: some chat apps cut long links. Export JSON is safer.');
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
  if (document.visibilityState === 'hidden') {
    hiddenAt = Date.now();
  } else if (session) {
    session.web.wake();
    if (!session.peers.size && Date.now() - hiddenAt > 5000) session.connect();
  }
});
window.addEventListener('online', () => {
  if (!session) return;
  session.web.wake();
  if (!session.peers.size) session.connect();
});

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
