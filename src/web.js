// Optional web link: lets an AI that can only open web addresses use a live board.
// This tab answers the requests that ../worker passes on.
const SERVICE = 'https://whiteboard-link.kai-kleinbard.workers.dev';
const PING_MS = 40_000;

export const isToken = v => typeof v === 'string' && /^[\w-]{43}$/.test(v);

/** `answer(kind, changes)` returns { ok, text }. `changed` is called when `url` or `online` change. */
export function openWebLink({ token, encode, answer, changed }) {
  let ws = null;
  let closed = false;
  let retry = null;
  let tries = 0;
  let heard = true;
  const api = {
    token,
    url: '',
    online: false,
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
      api.online = true;
      if (!closed) changed();
    };
    socket.onmessage = async event => {
      heard = true;
      if (closed || event.data === 'pong') return;
      const { id, kind, changes } = JSON.parse(event.data);
      const result = kind === 'here' ? {} : await answer(kind, changes);
      if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ ...result, id }));
    };
    socket.onclose = () => {
      if (ws !== socket || closed) return;
      ws = null;
      api.online = false;
      changed();
      retry = setTimeout(connect, Math.min(60_000, 1000 * 2 ** tries++) * (0.7 + Math.random() * 0.6));
    };
  }

  const ping = setInterval(() => {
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
  }, PING_MS);

  crypto.subtle.digest('SHA-256', new TextEncoder().encode(token)).then(digest => {
    if (closed) return;
    api.url = `${SERVICE}/b/${encode(new Uint8Array(digest).subarray(0, 16))}`;
    changed();
    connect();
  });
  return api;
}
