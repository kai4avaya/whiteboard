// One live board, joined over WebRTC like any other participant.
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { joinRoom } from 'trystero';
import { RTCPeerConnection } from 'werift';
import * as Y from 'yjs';
import { APP_ID, str } from '../model.js';
import { AgentBoard, MAX_AGENTS } from '../agents.js';
import { toMermaid } from '../convert.js';
import { webAddress } from '../web.js';

const SAVE_DIR = process.env.WHITEBOARD_DATA_DIR || join(homedir(), '.whiteboard-mcp');

const attempt = promise => Promise.resolve(promise).catch(() => {}); // a dropped peer; resync recovers
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

export class Board extends AgentBoard {
  constructor({ room, key }, baseUrl) {
    super(new Y.Doc());
    this.roomId = room;
    this.key = key;
    this.link = `${baseUrl}#room=${room}.${key}`;
    this.peers = new Map(); // peerId -> names
    this.synced = false;
    this.sending = Promise.resolve();
    this.waiters = new Set();
    this.doc.on('update', update => {
      if (this.send) this.sending = attempt(this.send.update(update));
      this.waiters.forEach(wake => wake());
      this.saveTimer ||= setTimeout(() => this.save(), 1000);
    });
  }

  // ------------------------------------------------------------ connection
  async open() {
    const saved = await readFile(this.file).catch(() => null);
    if (saved) Y.applyUpdate(this.doc, saved);
    // The same link that the app gives out, unless testing another copy of the app
    if (!process.env.WHITEBOARD_URL) this.link = `${(await webAddress({ room: this.roomId, key: this.key })).url}#room=${this.roomId}.${this.key}`;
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
      const agents = list => (Array.isArray(list) ? list.slice(0, MAX_AGENTS).map(a => `${str(a?.name, 32)} (agent)`) : []);
      const names = Array.isArray(data?.agents) ? agents(data.agents) : [str(data?.name, 24) || 'Guest', ...agents(data?.guests)];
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

  online() { return [...this.peers.values()].flat(); }

  presenceChanged() {
    if (this.send && this.peers.size) attempt(this.send.presence());
  }

  mermaid() { return toMermaid(this.items()).code; }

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

  setName(name) { this.meta.set('name', name); }
}
