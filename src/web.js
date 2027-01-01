// Makes the share link work for AIs that can only open web addresses.
// This tab answers the requests that ../worker passes on.
const SERVICE = 'https://whiteboard-link.kai-kleinbard.workers.dev';
const PING_MS = 40_000;

export const sha256 = async text => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
export function toBase64Url(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Everyone on a board gets the same address. It is one-way, so the service cannot work out the key. */
export async function webAddress({ room, key }) {
  const token = toBase64Url(await sha256(`web:${room}.${key}`));
  return { token, url: `${SERVICE}/b/${toBase64Url((await sha256(token)).subarray(0, 16))}` };
}

/** `answer(kind, changes)` returns { ok, text }, or null to leave the request to others. `changed` is called when `url` or `failed` change. */
export function openWebLink({ room, key, answer, changed }) {
  let ws = null;
  let closed = false;
  let retry = null;
  let tries = 0;
  let heard = true;
  let token = '';
  const api = {
    url: '',
    failed: false,
    /** After sleep or a network change: check the connection, or reconnect, right away. */
    wake() {
      if (!token) return;
      if (ws) {
        check();
        setTimeout(() => { if (!heard) check(); }, 5000);
        return;
      }
      clearTimeout(retry);
      connect();
    },
    close() {
      closed = true;
      clearTimeout(retry);
      clearInterval(ping);
      if (ws) ws.close();
    },
  };

  function connect() {
    if (closed) return;
    const socket = new WebSocket(`${api.url.replace(/^http/, 'ws')}/live`, ['whiteboard', token]);
    ws = socket;
    heard = true;
    socket.onopen = () => {
      tries = 0;
      api.failed = false;
      if (!closed) changed();
    };
    socket.onmessage = async event => {
      heard = true;
      if (closed || event.data === 'pong') return;
      const { id, kind, changes } = JSON.parse(event.data);
      const result = await answer(kind, changes);
      if (result && socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ ...result, id }));
    };
    socket.onclose = () => {
      if (ws !== socket || closed) return;
      ws = null;
      api.failed = tries > 0;
      changed();
      retry = setTimeout(connect, Math.min(60_000, 1000 * 2 ** tries++) * (0.7 + Math.random() * 0.6));
    };
  }

  function check() {
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    if (!heard) {
      // The network went away without closing the connection
      const dead = ws;
      dead.close();
      dead.onclose();
      return;
    }
    heard = false;
    ws.send('ping');
  }
  const ping = setInterval(check, PING_MS);

  api.ready = webAddress({ room, key }).then(address => {
    if (closed) return;
    token = address.token;
    api.url = address.url;
    changed();
    connect();
  });
  return api;
}
