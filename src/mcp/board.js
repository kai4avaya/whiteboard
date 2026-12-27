// One live board, joined over WebRTC like any other participant.
import { randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { joinRoom } from 'trystero';
import { RTCPeerConnection } from 'werift';
import * as Y from 'yjs';
import { APP_ID, cleanEdge, cleanNode, str } from '../model.js';
import { toMermaid } from '../convert.js';
import { arrange, boundsOf, sizeFor, wrap } from './layout.js';

export const COLORS = { slate: '#1E293B', blue: '#2563EB', emerald: '#059669', amber: '#D97706', rose: '#E11D48', violet: '#7C3AED' };
const CURSOR_COLORS = ['#7C3AED', '#0E7490', '#BE185D', '#4D7C0F', '#B45309', '#2563EB', '#E11D48', '#059669'];
const SAVE_DIR = process.env.WHITEBOARD_DATA_DIR || join(homedir(), '.whiteboard-mcp');
const MAX_ITEMS = 3000;
const MAX_PER_CALL = 100;
const MAX_CALLS_PER_MINUTE = 60;
const MAX_AGENTS = 32;

export class BoardError extends Error {}
const attempt = promise => Promise.resolve(promise).catch(() => {}); // a dropped peer; resync recovers
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const colorName = hex => Object.keys(COLORS).find(k => COLORS[k] === hex.toUpperCase()) || hex;

export class Board {
  constructor({ room, key }, baseUrl) {
    this.roomId = room;
    this.key = key;
    this.link = `${baseUrl}#room=${room}.${key}`;
    this.doc = new Y.Doc();
    this.maps = { nodes: this.doc.getMap('nodes'), edges: this.doc.getMap('edges') };
    this.meta = this.doc.getMap('meta');
    this.agents = new Map();
    this.peers = new Map(); // peerId -> names
    this.synced = false;
    this.problem = '';
    this.waiters = new Set();
    this.doc.on('update', update => {
      if (this.send) attempt(this.send.update(update));
      this.waiters.forEach(wake => wake());
      this.saveTimer ||= setTimeout(() => this.save(), 1000);
    });
  }

  // ------------------------------------------------------------ connection
  async open() {
    const saved = await readFile(this.file).catch(() => null);
    if (saved) Y.applyUpdate(this.doc, saved);
    this.connect();
    this.resync = setInterval(() => { if (this.peers.size) attempt(this.send?.vector()); }, 15000);
  }

  connect() {
    const room = joinRoom({
      appId: APP_ID,
      password: this.key,
      identity: 'none',
      rtcPolyfill: RTCPeerConnection,
      relayConfig: { warnOnRelayFailure: false },
    }, this.roomId);
    this.room = room;
    this.problem = '';
    const update = room.makeAction('update');
    const vector = room.makeAction('vector');
    const presence = room.makeAction('presence');
    const control = room.makeAction('agents');
    this.send = {
      update: (data, target) => update.send(data, target && { target }),
      vector: target => vector.send(Y.encodeStateVector(this.doc), target && { target }),
      presence: target => presence.send({
        name: 'AI agents', color: '#64748B', x: null, y: null,
        agents: [...this.agents.values()].map(({ name, color, x, y }) => ({ name, color, x, y })),
      }, target && { target }),
    };
    const guard = fn => (...args) => {
      if (this.room !== room) return;
      try {
        fn(...args);
      } catch (err) {
        console.error('Ignored a bad message:', err.message);
      }
    };
    update.onMessage(guard(data => {
      Y.applyUpdate(this.doc, data, 'remote');
      this.synced = true;
    }));
    vector.onMessage(guard((data, { peerId }) => {
      const missing = Y.encodeStateAsUpdate(this.doc, data);
      if (missing.length > 2) attempt(this.send.update(missing, peerId));
    }));
    presence.onMessage(guard((data, { peerId }) => {
      const names = Array.isArray(data?.agents) ? data.agents.slice(0, MAX_AGENTS).map(a => `${str(a?.name, 32)} (agent)`) : [str(data?.name, 24) || 'Guest'];
      this.peers.set(peerId, names);
    }));
    control.onMessage(guard(data => {
      const agent = this.agents.get(str(data?.undo, 32));
      if (agent) this.undo(agent, Infinity);
    }));
    room.onPeerJoin(guard(({ peerId }) => {
      this.problem = '';
      if (!this.peers.has(peerId)) this.peers.set(peerId, ['Guest']);
      attempt(this.send.vector(peerId));
      attempt(this.send.presence(peerId));
    }), { replay: true });
    room.onPeerLeave(guard(({ peerId }) => this.peers.delete(peerId)));
    room.onError(guard(err => {
      console.error('Connection:', err.code, err.message);
      if (err.code === 'peer-connect-failed') this.problem = 'A network blocked the direct connection to another participant.';
      if (err.code === 'relay-failed') this.problem = 'Could not reach the public relays that introduce participants. Check the internet connection.';
    }));
  }

  async reconnect() {
    const old = this.room;
    this.room = null;
    this.send = null;
    this.peers.clear();
    await attempt(old?.leave());
    this.connect();
  }

  /** Wait for someone to send the board, or give up quietly. */
  async settle(ms) {
    const end = Date.now() + ms;
    let seen = 0;
    while (Date.now() < end && !this.synced) {
      if (this.peers.size) seen ||= Date.now();
      if (seen && Date.now() - seen > 1500) break; // connected, and their board is empty
      await sleep(50);
    }
  }

  get file() { return join(SAVE_DIR, `${this.roomId}.bin`); }

  async save() {
    clearTimeout(this.saveTimer);
    this.saveTimer = null;
    try {
      await mkdir(SAVE_DIR, { recursive: true, mode: 0o700 });
      const temp = `${this.file}.${process.pid}`;
      await writeFile(temp, Y.encodeStateAsUpdate(this.doc), { mode: 0o600 });
      await rename(temp, this.file);
    } catch (err) {
      console.error('Could not save the board:', err.message);
    }
  }

  async close() {
    clearInterval(this.resync);
    await this.save();
    const room = this.room;
    this.room = null;
    this.send = null;
    await attempt(room?.leave());
  }

  // ------------------------------------------------------------ agents
  agent(name) {
    let agent = this.agents.get(name);
    if (!agent) {
      if (this.agents.size >= MAX_AGENTS) throw new BoardError(`This server already has ${MAX_AGENTS} agents on the board. Reuse one of their names.`);
      const origin = { agent: name };
      agent = {
        name, origin, x: null, y: null, calls: [], seen: new Map(),
        color: CURSOR_COLORS[(this.agents.size + this.roomId.charCodeAt(0) + (process.pid % 8)) % CURSOR_COLORS.length],
        undo: new Y.UndoManager([this.maps.nodes, this.maps.edges], { trackedOrigins: new Set([origin]), captureTimeout: Infinity }),
      };
      this.agents.set(name, agent);
      this.presenceChanged();
    }
    return agent;
  }

  presenceChanged() {
    if (this.send && this.peers.size) attempt(this.send.presence());
  }

  get paused() { return this.meta.get('agentsPaused') === true; }

  // ------------------------------------------------------------ reading
  items() {
    const read = (map, clean) => {
      const out = [];
      map.forEach((entry, id) => {
        const item = entry instanceof Y.Map && clean(id, entry.toJSON());
        if (item) out.push({ ...item, by: str(entry.get('by'), 32), order: Number(entry.get('order')) || 0 });
      });
      return out.sort((a, b) => a.order - b.order || (a.id < b.id ? -1 : 1));
    };
    return { nodes: read(this.maps.nodes, cleanNode), edges: read(this.maps.edges, cleanEdge) };
  }

  lines() {
    const { nodes, edges } = this.items();
    const by = i => (i.by ? ` by ${JSON.stringify(i.by)}` : '');
    const color = i => (i.color.toUpperCase() === COLORS.slate ? '' : ` ${colorName(i.color)}`);
    const out = new Map();
    for (const n of nodes) {
      const b = boundsOf(n);
      out.set(n.id, `${n.id} ${n.type} ${JSON.stringify(n.text)} at ${Math.round(b.x)},${Math.round(b.y)} size ${Math.round(b.w)}x${Math.round(b.h)}${color(n)}${n.dashed ? ' dashed' : ''}${by(n)}`);
    }
    const end = (id, pt) => (this.maps.nodes.has(id) ? id : `(${Math.round(pt.x)},${Math.round(pt.y)})`);
    for (const e of edges) {
      const arrow = e.bidirectional ? '<->' : e.arrowEnd ? '->' : '--';
      out.set(e.id, `${e.id} ${end(e.fromId, e.fromPt)} ${arrow} ${end(e.toId, e.toPt)}${e.label ? ` ${JSON.stringify(e.label)}` : ''}${color(e)}${e.dashed ? ' dashed' : ''}${by(e)}`);
    }
    return { all: out, nodes: nodes.map(n => out.get(n.id)), edges: edges.map(e => out.get(e.id)) };
  }

  read(agent) {
    const lines = this.lines();
    agent.seen = lines.all;
    const people = [...this.peers.values()].flat();
    return [
      `Board: ${JSON.stringify(str(this.meta.get('name'), 200) || 'Untitled')}`,
      `Others online: ${people.length ? people.join(', ') : 'nobody'}${this.problem ? `. ${this.problem}` : ''}`,
      ...(this.paused ? ['Agents are PAUSED by a person: reading works, editing does not.'] : []),
      `Shapes and text (${lines.nodes.length}):`, ...lines.nodes,
      `Connections (${lines.edges.length}):`, ...lines.edges,
    ].join('\n');
  }

  mermaid() { return toMermaid(this.items()).code; }

  changes(agent) {
    const now = this.lines().all;
    const out = [];
    for (const [id, line] of now) {
      if (!agent.seen.has(id)) out.push(`added: ${line}`);
      else if (agent.seen.get(id) !== line) out.push(`changed: ${line}`);
    }
    for (const id of agent.seen.keys()) if (!now.has(id)) out.push(`removed: ${id}`);
    return { out, now };
  }

  /** Resolves with what others changed since this agent last looked, or [] after `ms`. */
  async waitForChanges(agent, ms, signal) {
    const end = Date.now() + ms;
    for (;;) {
      if (this.changes(agent).out.length) {
        await sleep(400); // let a burst of edits, or a drag, finish
        const { out, now } = this.changes(agent);
        if (out.length) {
          agent.seen = now;
          return out;
        }
      }
      const left = end - Date.now();
      if (left <= 0 || signal?.aborted) return [];
      await new Promise(resolve => {
        const done = () => {
          clearTimeout(timer);
          this.waiters.delete(done);
          signal?.removeEventListener('abort', done);
          resolve();
        };
        const timer = setTimeout(done, left);
        this.waiters.add(done);
        signal?.addEventListener('abort', done);
      });
    }
  }

  // ------------------------------------------------------------ editing
  /** Run an edit without reporting it back to the same agent as somebody else's change. */
  asOwn(agent, fn) {
    const before = this.lines().all;
    const result = fn();
    const after = this.lines().all;
    for (const id of new Set([...before.keys(), ...after.keys()])) {
      if (before.get(id) === after.get(id)) continue;
      if (after.has(id)) agent.seen.set(id, after.get(id));
      else agent.seen.delete(id);
    }
    return result;
  }

  checkAllowed(agent) {
    if (this.paused) throw new BoardError('A person has paused AI agents on this board. Do not retry in a loop: use wait_for_changes or ask them.');
    const now = Date.now();
    agent.calls = agent.calls.filter(t => now - t < 60000);
    if (agent.calls.length >= MAX_CALLS_PER_MINUTE) throw new BoardError(`Too many edits: at most ${MAX_CALLS_PER_MINUTE} calls a minute. Put more changes into each edit_board call.`);
    agent.calls.push(now);
  }

  edit(agent, { add = [], connect = [], update = [], remove = [], arrange: tidy = [], direction = 'right' }) {
    this.checkAllowed(agent);
    const total = add.length + connect.length + update.length + remove.length + tidy.length;
    if (!total) throw new BoardError('Nothing to do: give at least one of add, connect, update, remove, arrange.');
    if (total > MAX_PER_CALL) throw new BoardError(`Too much at once: at most ${MAX_PER_CALL} changes per call.`);
    const { nodes, edges } = this.items();
    if (nodes.length + edges.length + add.length + connect.length > MAX_ITEMS) throw new BoardError(`The board is full (${MAX_ITEMS} items).`);

    // Check everything first, so a call either applies completely or not at all
    const known = new Map([...nodes, ...edges].map(i => [i.id, i]));
    const nodeIds = new Set(nodes.map(n => n.id));
    const problems = [];
    const refs = new Map();
    const newId = prefix => `${prefix}_${randomBytes(6).toString('hex')}`;
    for (const n of add) {
      if (n.ref === undefined) continue;
      if (refs.has(n.ref) || known.has(n.ref)) problems.push(`ref ${JSON.stringify(n.ref)} is already used`);
      refs.set(n.ref, newId(n.type || 'box'));
    }
    const gone = new Set(remove);
    const resolve = id => refs.get(id) || id;
    const needNode = (id, where) => {
      if (!refs.has(id) && (!nodeIds.has(id) || gone.has(id))) problems.push(`${where}: no shape ${JSON.stringify(id)}`);
    };
    remove.forEach(id => known.has(id) || problems.push(`remove: no item ${JSON.stringify(id)}`));
    connect.forEach(c => { needNode(c.from, 'connect.from'); needNode(c.to, 'connect.to'); });
    update.forEach(u => (known.has(u.id) && !gone.has(u.id)) || problems.push(`update: no item ${JSON.stringify(u.id)}`));
    tidy.forEach(id => needNode(id, 'arrange'));
    if (problems.length) throw new BoardError(`Nothing was changed. ${problems.slice(0, 10).join('; ')}. Use read_board for current ids.`);

    const text = (value, type) => wrap(value.slice(0, 2000), type === 'text' ? 60 : 32);
    const created = add.map(n => {
      const type = n.type || 'box';
      const label = text(n.text || '', type);
      const auto = sizeFor(type, label);
      return {
        id: refs.get(n.ref) || newId(type), ref: n.ref, type, text: label, color: COLORS[n.color] || COLORS.slate, dashed: !!n.dashed,
        fixed: n.x !== undefined && n.y !== undefined, x: n.x, y: n.y, w: n.width || auto.w, h: n.height || auto.h,
      };
    });
    const links = connect.map(c => ({ id: newId('edge'), from: resolve(c.from), to: resolve(c.to), label: (c.label || '').slice(0, 200), c }));
    const down = direction === 'down';
    const rects = nodes.filter(n => !gone.has(n.id)).map(n => ({ id: n.id, ...boundsOf(n) }));
    rects.push(...created.filter(n => n.fixed));
    const drawn = edges.filter(e => !gone.has(e.id)).map(e => ({ from: e.fromId, to: e.toId, label: e.label }));
    arrange(created.filter(n => !n.fixed), links, rects, { down, existing: drawn });

    const moved = [];
    if (tidy.length) {
      const ids = new Set(tidy.map(resolve));
      const everything = [...rects.filter(r => !created.includes(r)), ...created.map(({ id, x, y, w, h }) => ({ id, x, y, w, h }))];
      moved.push(...everything.filter(r => ids.has(r.id)));
      const origin = { x: Math.min(...moved.map(r => r.x)), y: Math.min(...moved.map(r => r.y)) };
      arrange(moved, [...drawn, ...links], everything.filter(r => !ids.has(r.id)), { down, origin });
    }

    agent.undo.stopCapturing();
    this.asOwn(agent, () => this.doc.transact(() => {
      const top = map => { let o = 0; map.forEach(m => { o = Math.max(o, Number(m.get?.('order')) || 0); }); return o; };
      const put = (map, id, fields) => map.set(id, new Y.Map(Object.entries({ ...fields, by: agent.name })));
      for (const id of remove) {
        this.maps.edges.delete(id);
        if (!this.maps.nodes.has(id)) continue;
        this.maps.nodes.delete(id);
        for (const e of edges) if (e.fromId === id || e.toId === id) this.maps.edges.delete(e.id);
      }
      let order = top(this.maps.nodes);
      for (const n of created) {
        const fields = { type: n.type, x: n.x, y: n.y, text: n.text, color: n.color, order: ++order };
        put(this.maps.nodes, n.id, n.type === 'text' ? fields : { ...fields, w: n.w, h: n.h, dashed: n.dashed });
      }
      order = top(this.maps.edges);
      for (const { id, from, to, label, c } of links) {
        put(this.maps.edges, id, {
          fromId: from, toId: to, fromPt: { x: 0, y: 0 }, toPt: { x: 100, y: 0 }, label, color: COLORS[c.color] || COLORS.slate,
          dashed: !!c.dashed, bidirectional: !!c.bidirectional, arrowEnd: true, order: ++order,
        });
      }
      for (const u of update) {
        const item = known.get(u.id);
        const isNode = nodeIds.has(u.id);
        const entry = this.maps[isNode ? 'nodes' : 'edges'].get(u.id);
        const set = (k, v) => { if (v !== undefined && item[k] !== v) entry.set(k, v); };
        set('color', COLORS[u.color]);
        set('dashed', u.dashed);
        if (!isNode) {
          if (u.text !== undefined) set('label', u.text.slice(0, 200));
          continue;
        }
        const type = u.type || item.type;
        const label = u.text === undefined ? item.text : text(u.text, type);
        set('type', u.type);
        set('text', label);
        set('x', u.x);
        set('y', u.y);
        if (type !== 'text' && (u.text !== undefined || u.type || u.width || u.height)) {
          const auto = sizeFor(type, label);
          set('w', u.width || Math.max(item.w || 0, auto.w));
          set('h', u.height || Math.max(item.h || 0, auto.h));
        }
      }
      for (const m of moved) {
        const entry = this.maps.nodes.get(m.id);
        entry.set('x', m.x);
        entry.set('y', m.y);
      }
    }, agent.origin));

    const spot = moved[0] || created[created.length - 1] || known.get(update[0]?.id) || known.get(connect[0]?.to);
    if (Number.isFinite(spot?.x)) {
      const at = spot.w ? spot : boundsOf(spot);
      Object.assign(agent, { x: at.x + at.w - 6, y: at.y + at.h - 2 }); // the name hangs below the corner, clear of the text
    }
    this.presenceChanged();
    const line = this.lines().all;
    return [
      ...created.map(n => `${n.ref === undefined ? '' : `${n.ref} = `}${line.get(n.id)}`),
      ...links.map(l => line.get(l.id)),
      ...(update.length ? [`updated ${update.length}`] : []),
      ...(remove.length ? [`removed ${remove.length}`] : []),
      ...(moved.length ? [`arranged ${moved.length}`] : []),
    ].join('\n');
  }

  undo(agent, steps) {
    let done = 0;
    this.asOwn(agent, () => { while (done < steps && agent.undo.canUndo()) { agent.undo.undo(); done++; } });
    return done;
  }

  setName(name) { this.meta.set('name', name); }
}
