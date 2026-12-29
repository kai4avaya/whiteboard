// Answers a board's share link. A person's browser is sent on to the app. The secret after the #
// goes along with it and never reaches this service. An AI gets the board as text: this passes its request
// to a browser that has the board open and returns the answer.
// Nothing is stored here, and requests are not logged.
import { DurableObject } from 'cloudflare:workers';

const APP = 'https://kai4avaya.github.io/whiteboard/';
const SITE = /^(https:\/\/kai4avaya\.github\.io|http:\/\/(localhost|127\.0\.0\.1)(:\d+)?)$/;
const MAX_CHANGES = 100_000;
const MAX_ANSWER = 900_000;
const MAX_TABS = 30;
const FIND_TAB_MS = 4000;
const ANSWER_MS = 15000;

// Some AI services open pages with a real browser, but say so
const AI = /bot\b|gpt|claude|anthropic|perplexity|gemini|google-|mistral|-user\b|compatible;/i;

const HEADERS = {
  'Content-Type': 'text/plain; charset=utf-8',
  'Cache-Control': 'no-store',
  'X-Robots-Tag': 'noindex',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};
const reply = (text, status = 200) => new Response(`${text}\n`, { status, headers: HEADERS });

// The same text as a web page, because the page readers of some chat AIs refuse anything else
const escape = text => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const page = text => new Response(`<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>Live whiteboard</title></head>
<body><pre style="white-space:pre-wrap">${escape(text)}</pre></body></html>
`, { headers: { ...HEADERS, 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'" } });
// These read plain text well, and a command line has no use for a web page
const READS_TEXT = /gpt|openai|oai-|claude|anthropic|gemini|google|^(curl|wget|httpie|python|node|undici|go-http|okhttp|axios)|powershell\//i;
const wantsPlainText = headers => READS_TEXT.test(headers.get('User-Agent') || '') || /^text\/plain/i.test(headers.get('Accept') || '');

async function addressOf(token) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token)));
  return btoa(String.fromCharCode(...digest.subarray(0, 16))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: HEADERS });
    if (url.pathname === '/robots.txt') return reply('User-agent: *\nAllow: /');
    const [, id, action] = /^\/b\/([\w-]{22})(?:\/(edit|live))?\/?$/.exec(url.pathname) || [];
    if (!id) return reply(`Share links for ${APP}\nThis address is not a board. Check that the link is complete.`, url.pathname === '/' ? 200 : 404);
    if (!['GET', 'POST'].includes(request.method)) return reply('Use GET or POST.', 405);
    if (!(await env.LIMIT.limit({ key: id })).success) return reply('Too many requests for this board. Wait a minute.', 429);
    const board = env.BOARDS.get(env.BOARDS.idFromName(id));

    if (action === 'live') {
      // Only a tab that knows the board's secret may answer for it: the address is its fingerprint
      const [, token] = (request.headers.get('Sec-WebSocket-Protocol') || '').split(',').map(s => s.trim());
      if (request.headers.get('Upgrade') !== 'websocket' || !SITE.test(request.headers.get('Origin') || '') || !token || (await addressOf(token)) !== id) return reply('Not allowed.', 403);
      return board.fetch(request);
    }

    const visitor = request.headers.get('Sec-Fetch-Dest') === 'document' && !AI.test(request.headers.get('User-Agent') || '');
    if (visitor && request.method === 'GET' && !action && !url.search) {
      return new Response(null, { status: 302, headers: { ...HEADERS, Location: `${APP}?shared` } });
    }

    let changes = url.searchParams.get('changes');
    if (request.method === 'POST') {
      if (Number(request.headers.get('Content-Length')) > MAX_CHANGES) return reply('Nothing was changed: too much at once.', 413);
      changes = await request.text();
    }
    if (changes && changes.length > MAX_CHANGES) return reply('Nothing was changed: too much at once.', 413);
    const { status, text } = await board.ask(changes === null ? 'read' : 'edit', changes);
    if (request.method === 'POST') return reply(text, status);
    // Always 200: many AI tools hide the text of a failed GET, and the text is what explains the problem
    return wantsPlainText(request.headers) ? reply(text) : page(text);
  },
};

export class Board extends DurableObject {
  waiting = new Map();

  constructor(ctx, env) {
    super(ctx, env);
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  fetch() {
    if (this.ctx.getWebSockets().length >= MAX_TABS) return reply('Too many tabs.', 503);
    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server);
    return new Response(null, { status: 101, webSocket: client, headers: { 'Sec-WebSocket-Protocol': 'whiteboard' } });
  }

  /** Send to some tabs and wait for the first answer: { ws, data }, or null when none came in time. */
  request(tabs, message, ms) {
    const id = crypto.randomUUID();
    return new Promise(resolve => {
      const done = value => {
        clearTimeout(timer);
        this.waiting.delete(id);
        resolve(value);
      };
      const timer = setTimeout(done, ms, null);
      this.waiting.set(id, done);
      for (const ws of tabs) {
        try { ws.send(JSON.stringify({ ...message, id })); } catch { /* closed a moment ago */ }
      }
    });
  }

  async ask(kind, changes) {
    // Ask who is awake first (phones sleep), then give the request to exactly one tab
    const tabs = this.ctx.getWebSockets();
    const awake = tabs.length && await this.request(tabs, { kind: 'here' }, FIND_TAB_MS);
    if (!awake) return { status: 503, text: `${kind === 'edit' ? 'Nothing was changed. ' : ''}Nobody has this board open right now. Ask the person who gave you the link to open the board, then try again.` };
    const answer = await this.request([awake.ws], { kind, changes }, ANSWER_MS);
    if (!answer) return { status: 504, text: 'The board did not answer in time. Read it again before repeating a change, because the change may have been made.' };
    return { status: answer.data.ok ? 200 : 400, text: String(answer.data.text) };
  }

  webSocketMessage(ws, message) {
    if (typeof message !== 'string' || message.length > MAX_ANSWER) return;
    try {
      const data = JSON.parse(message);
      this.waiting.get(data.id)?.({ ws, data });
    } catch { /* not ours */ }
  }

  webSocketClose(ws) {
    try { ws.close(); } catch { /* already closed */ }
  }
}
