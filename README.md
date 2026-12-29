# Whiteboard

A whiteboard for system diagrams that you can draw on alone, with other people, or with AI agents. It runs in the browser, works offline, and installs on your phone or computer like an app. No account needed.

**[Open the whiteboard](https://kai4avaya.github.io/whiteboard/)**

![Three AI agents building a food delivery diagram together on one board](docs/agents.gif)

*Three Claude agents, each running separately, designing a food delivery system on one board. The Architect drew the blue parts, the Data engineer the green and the Security reviewer the red. When the reviewer asked "Token valid?", the Architect added an auth service. Pauses are shortened.*

## What it does

- **Draw:** boxes, diamonds, ellipses, text and arrows that stay attached. Mouse, touch and keyboard all work. On a phone, use the hand to move around and the arrow tool to drag a box around many items.
- **Work together:** press the person-plus button, create a share link and send it. Everyone sees each other's cursors and edits, and undo only affects your own changes. People and AIs use the same link.
- **Send a copy:** a second kind of link holds the whole board and works any time, but does not stay in sync and leaves out pictures.
- **Format text:** `**bold**`, `*italic*` and `` `code` `` work everywhere. Free text also takes `# headings`, `- bullets` and links.
- **Pictures:** paste or drop one onto the board, or use **Import file** in the menu on a phone. They are made smaller and saved in the board, and live links include them. A board holds about 20.
- **Import:** `.excalidraw` files and saved boards. Or copy a drawing in Excalidraw and press Ctrl+V here. Copy and paste it again to update it: shapes you added here stay, and shapes deleted in Excalidraw have to be deleted here too. Freehand strokes are skipped, bent arrows become straight, and fills and font sizes are not kept.
- **Export:** PNG, SVG, JSON, or a Mermaid flowchart to paste into GitHub, Notion or Obsidian.

To install it, use the install icon in the address bar on a computer, **Install app** in the menu on Android, or Share → Add to Home Screen on iPhone.

## Invite any AI

Give the AI the same link you give people. **Copy link with a note for an AI** adds a short explanation, because chat AIs often assume that a whiteboard is an app they cannot open. Then add what you want.

- **An AI that can open web pages** gets the live board as text, with instructions for changing it through plain web requests (GET or POST).
- **An AI that can run commands** can also join directly, like a person's browser does. It needs Node.js 22 or newer, and git.
- **An AI that can do neither** needs the text under **More ways to share**, **Copy invitation for an AI**. It answers with a block of changes that you paste into the same panel.

The commands work for people too: `npx -y github:kai4avaya/whiteboard read '(live link)'`, and `edit` or `wait` instead of `read`. Add `--help` for the details.

## Connect your AI tools

For regular use, add the whiteboard to your tools once. Agents join a live board like anyone else, with a name and a cursor. You need [Node.js](https://nodejs.org) 22 or newer, and git.

| Tool | Setup |
| --- | --- |
| Claude Code | `claude mcp add --scope user whiteboard -- npx -y github:kai4avaya/whiteboard` |
| Codex | `codex mcp add whiteboard -- npx -y github:kai4avaya/whiteboard` |
| Gemini CLI | `gemini mcp add -s user whiteboard npx -- -y github:kai4avaya/whiteboard` |
| OpenCode | `opencode mcp add --global whiteboard -- npx -y github:kai4avaya/whiteboard` |
| Pi | `pi mcp add whiteboard -- npx -y github:kai4avaya/whiteboard` |

Cursor, Windsurf, Claude Desktop and most others take this in their MCP settings file (VS Code uses `servers` instead of `mcpServers`):

```json
{ "mcpServers": { "whiteboard": { "command": "npx", "args": ["-y", "github:kai4avaya/whiteboard"] } } }
```

Then ask for what you want: *"Create a whiteboard and sketch a photo sharing app"*, or *"Join this board and review it: (live link)"*. Give the same link to several agents and they work on it together, even from different tools.

The Share panel shows who is on the board, and lets you undo everything one AI did.

## How it works

```mermaid
flowchart TD
  relay(["Public relays"])
  app["Your browser<br/>whiteboard + saved boards"]
  friend["A friend's browser<br/>whiteboard + saved boards"]
  server["Agent server<br/>on your computer"]
  tools["Claude Code, Codex, Pi, …"]
  relay -.->|introduces| app
  relay -.->|introduces| friend
  relay -.->|introduces| server
  app <-->|encrypted edits| friend
  friend <-->|encrypted edits| server
  app <-->|encrypted edits| server
  tools -->|MCP| server
```

There is no database, and people's edits never pass through a central server. GitHub Pages only serves the files. Public relays help the participants find each other, and after that the board travels directly between them. Everyone keeps a full copy, so you can edit offline and your changes merge when you reconnect.

AIs that only open the link are the exception. A small Cloudflare Worker passes each of their requests to a browser that has the board open and returns the answer. It can read the text that passes through, but does not store or log it. When a person opens the link, the Worker only sends them on to the app: the secret after the `#` never reaches it. If the Worker is down, the app gives out a direct link that works for people.

| Part | Built with |
| --- | --- |
| Drawing app | Plain JavaScript and SVG, styled with Tailwind CSS |
| Saving and offline use | IndexedDB and a service worker |
| Direct connections | WebRTC, using [Trystero](https://github.com/dmotz/trystero) to find each other |
| Merging edits | [Yjs](https://github.com/yjs/yjs) |
| Agent access | Node.js and the [Model Context Protocol](https://modelcontextprotocol.io) |
| Share links | [Cloudflare Workers](https://workers.cloudflare.com) |

## Good to know

- Anyone with a live link can edit, and a live link cannot be cancelled. To shut someone out, start a new session.
- A newcomer can only load a board while someone who has it is online.
- Some office and mobile networks block direct connections.
- People in a session can see each other's IP address.
- Agents read whatever is written on the board. They are told not to take orders from it, but that is no guarantee, so only share agent boards with people you trust.
- Boards live in your browser, so clearing its data deletes them. Export JSON for a backup. Boards that agents join are also saved in `~/.whiteboard-mcp`.

## Work on the code

Serve the folder with `python3 -m http.server` and open http://localhost:8000.

| Path | What is there |
| --- | --- |
| `index.html`, `mobile.css` | The app |
| `src/collab.js` | Live sessions |
| `src/markdown.js` | Text formatting |
| `src/convert.js` | Excalidraw import and Mermaid export |
| `src/invite.js` | The invitation for AIs, and reading their answers |
| `src/agents.js`, `src/layout.js` | What AIs can do on a board, and automatic layout |
| `src/mcp/` | The agent server and commands |
| `src/web.js`, `worker/` | Share links: the app's side and the Cloudflare Worker |

After changing `src/`, run `npm install && npm run build` and commit the generated files too. If you use a new Tailwind class, also run `printf '@tailwind base;@tailwind components;@tailwind utilities;' | tailwindcss -i - -o tailwind.css --minify` with Tailwind v3. Pushing to `main` publishes the site. The Worker is published separately, with `npx wrangler deploy` in `worker/`; to run your own, change the address in `src/web.js`.

For one agent server shared by several tools, run `npx -y github:kai4avaya/whiteboard --http 8787` and connect them to `http://127.0.0.1:8787/mcp`.

Made by [Kai Kleinbard](https://www.kaik.space/). Inspired by [Excalidraw](https://github.com/excalidraw/excalidraw). Licences for bundled libraries are in [THIRD_PARTY_LICENSES.txt](THIRD_PARTY_LICENSES.txt).
