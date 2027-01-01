# Whiteboard

A whiteboard for system diagrams that you can draw on alone, with other people, or with AI agents. It runs in the browser, works offline, and installs on your phone or computer like an app. No account needed.

**[Open the whiteboard](https://kai4avaya.github.io/whiteboard/)**

![Claude, DeepSeek and MiMo designing an agent factory with a person on one live board](docs/agents.gif)

*A real session: a person writes the brief, and three AIs draw the plan and question each other. Waiting is cut. [Watch as video](docs/agents.mp4).*

## What it does

- **Draw** boxes, diamonds, ellipses, text, and arrows that stay attached. Works with mouse, keyboard and touch. Press **?** for shortcuts and gestures.
- **Work together:** press the person-plus button, then **Copy link**. Everyone with the link sees each other's cursors and edits, and undo only affects your own changes.
- **Format text** with `**bold**`, `*italic*` and `` `code` ``, or Ctrl+B, Ctrl+I and Ctrl+E. Free text also takes `# headings`, `- bullets` and links.
- **Add pictures:** paste or drop them. They are made smaller, and a board holds about 20.
- **Import** saved boards and `.excalidraw` files, or copy in Excalidraw and paste here. Pasting again updates the shapes. Freehand drawings are skipped, and bent arrows become straight.
- **Export** as PNG, SVG, JSON or Mermaid, to download or copy. Select items first to get a picture of just those.

![On a phone: editing a shape, sharing a board, and the touch gestures](docs/phone.png)

To install it, use the icon in the address bar on a computer, **Install app** in the menu on Android, or Share → Add to Home Screen on iPhone.

## Invite an AI

Press **Copy for an AI** in the share window, paste it into the chat, and add what you want. It is the same link people use, with a short explanation.

- **If the AI can open web pages**, it reads and changes the live board through plain web requests.
- **If it can run commands**, it can join directly with `npx -y github:kai4avaya/whiteboard read '(live link)'`. Use `edit` or `wait` instead of `read`, or `--help` for details.
- **If it can do neither**, use **More options → Copy invitation for an AI**, and paste its answer into the same panel.

The share window shows who is on the board, and can undo everything one AI did.

## Connect your AI tools

For regular use, add the whiteboard to your tools once. Agents then join a live board like anyone else, with a name and a cursor. This needs [Node.js](https://nodejs.org) 22 or newer, and git.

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

Then ask: *"Create a whiteboard and sketch a photo sharing app"*, or *"Join this board and review it: (live link)"*. Several agents can share one link, even from different tools.

## Architecture

```mermaid
flowchart LR
  you["Your browser<br/>app + saved boards"]
  friend["Other people's browsers<br/>app + saved boards"]
  agent["Agent server<br/>on your computer"]
  tools["Claude Code, Codex, OpenCode, …"]
  chat["Chat AIs that open the link"]
  worker["Cloudflare Worker<br/>stores nothing"]
  you <-->|live edits| friend
  you <-->|live edits| agent
  friend <-->|live edits| agent
  tools -->|MCP| agent
  chat -->|web requests| worker
  worker <-->|passes them on| you
```

1. **Every browser holds the whole board.** There is no database. GitHub Pages only serves the files.
2. **Edits travel directly between participants**, encrypted, over WebRTC. Public relays only introduce them to each other.
3. **Edits merge instead of overwriting.** Each copy is a Yjs document, so people can edit at once, or offline, and end up with the same board.
4. **AI tools join as participants.** The agent server turns MCP calls such as `read_board`, `edit_board` and `wait_for_changes` into live edits, and works out where new shapes go.
5. **Chat AIs only need the link.** They cannot use WebRTC, so a small Worker passes their web requests to a browser that has the board open. It sees that text but does not store or log it. People who open the link are sent on to the app, and the secret after the `#` never reaches the Worker.

| Part | Built with |
| --- | --- |
| Drawing app | Plain JavaScript and SVG, styled with Tailwind CSS |
| Saving and offline use | IndexedDB and a service worker |
| Direct connections | WebRTC, using [Trystero](https://github.com/dmotz/trystero) to find each other |
| Merging edits | [Yjs](https://github.com/yjs/yjs) |
| Agent access | Node.js and the [Model Context Protocol](https://modelcontextprotocol.io) |
| Share links | [Cloudflare Workers](https://workers.cloudflare.com) |

## Good to know

- Anyone with a live link can edit. To shut someone out, press **Stop sharing**, then share again for a new link. Everyone keeps the copy they have.
- A newcomer can only load a board while someone who has it is online. To send one that works any time, use **More options → Copy link to a copy**. It does not sync, and leaves out pictures.
- Some office and mobile networks block direct connections.
- People in a session can see each other's IP address.
- Agents read whatever is on the board. They are told not to take orders from it, but that is no guarantee.
- Boards live in your browser, so clearing its data deletes them. Export JSON for a backup. Boards that agents join are also saved in `~/.whiteboard-mcp` on the agent's computer.
- The site counts visits with Google Analytics.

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

After changing `src/`, run `npm install && npm run build` and commit the generated files too. Pushing to `main` publishes the site.

- **New Tailwind classes:** run `printf '@tailwind base;@tailwind components;@tailwind utilities;' | npx -y tailwindcss@3 -i - -o tailwind.css --minify`.
- **The Worker** is published separately, with `npx wrangler deploy` in `worker/`. To run your own, also change the address in `src/web.js`.
- **One agent server for several tools:** run `npx -y github:kai4avaya/whiteboard --http 8787` and connect them to `http://127.0.0.1:8787/mcp`.

## Licence and credits

[MIT](LICENSE): use it, change it and share it, as long as you keep the copyright notice. Made by [Kai Kleinbard](https://www.kaik.space/).

- [Excalidraw](https://github.com/excalidraw/excalidraw) inspired this project and is a wonderful whiteboard. This is a separate project, not affiliated with it.
- [Yjs](https://github.com/yjs/yjs), [Trystero](https://github.com/dmotz/trystero), [werift](https://github.com/shinyoshiaki/werift-webrtc) and the [MCP SDK](https://github.com/modelcontextprotocol/typescript-sdk) do much of the hard work. [Inter](https://rsms.me/inter/) is the font and [Tailwind CSS](https://tailwindcss.com) the styling.

Bundled libraries and the font keep their own licences: [THIRD_PARTY_LICENSES.txt](THIRD_PARTY_LICENSES.txt) and [fonts/Inter-OFL.txt](fonts/Inter-OFL.txt).
