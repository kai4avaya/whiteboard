# Whiteboard

A whiteboard for system diagrams that you can draw on alone, with other people, or with AI agents. It runs in the browser, works offline, and installs on your phone or computer like an app. No account needed.

**[Open the whiteboard](https://kai4avaya.github.io/whiteboard/)**

![Claude, DeepSeek and MiMo designing an agent factory with a person on one live board](docs/agents.gif)

*A real session: a person writes the brief, Claude (blue) draws the flow, DeepSeek (green) adds the data, and MiMo (red) questions both by name. They answer on the board, then the person asks one more. Each AI was given a role, and waiting is cut. [Watch as video](docs/agents.mp4).*

## What it does

- **Draw:** boxes, diamonds, ellipses, text and arrows that stay attached. Drag an arrow's end to connect it elsewhere. Mouse, touch and keyboard all work. On a phone, use the hand to move around and the arrow tool to drag a box around many items.
- **Work together:** press the person-plus button, then **Copy link**, and send it. Everyone sees each other's cursors and edits, and undo only affects your own changes. People and AIs use the same link.
- **Send a copy:** a second kind of link holds the whole board and works any time, but does not stay in sync and leaves out pictures.
- **Format text:** `**bold**`, `*italic*` and `` `code` `` work everywhere. Free text also takes `# headings`, `- bullets` and links. Or use Ctrl+B, Ctrl+I, Ctrl+E for code and Ctrl+K for a link.
- **Pictures:** paste or drop one onto the board, or use **Import file** in the menu on a phone. They are made smaller and saved in the board, and live links include them. A board holds about 20.
- **Import:** `.excalidraw` files and saved boards. Or copy a drawing in Excalidraw and press Ctrl+V here. Copy and paste it again to update it: shapes you added here stay, and shapes deleted in Excalidraw have to be deleted here too. Freehand strokes are skipped, arrows that bend become straight, and fills and font sizes are not kept.
- **Export:** PNG, SVG, JSON, or a Mermaid flowchart to paste into GitHub, Notion or Obsidian. Download or copy. Select items first to get a picture of just those.

![On a phone: editing a shape, sharing a board, and the touch gestures](docs/phone.png)

To install it, use the install icon in the address bar on a computer, **Install app** in the menu on Android, or Share → Add to Home Screen on iPhone.

## Invite any AI

Press **Copy for an AI** in the share window. It is the same link you give people, with a short explanation, because chat AIs often assume that a whiteboard is an app they cannot open. Then add what you want.

- **An AI that can open web pages** gets the live board as text, with instructions for changing it through plain web requests (GET or POST).
- **An AI that can run commands** can also join directly, like a person's browser does. It needs Node.js 22 or newer, and git.
- **An AI that can do neither** needs the text under **More options**, **Copy invitation for an AI**. It answers with a block of changes that you paste into the same panel.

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

1. **Every browser holds the whole board.** There is no database and no account. GitHub Pages only serves the files, and boards are saved in your browser.
2. **Edits travel directly between participants**, encrypted, over WebRTC. Public relays only introduce them to each other.
3. **Edits merge instead of overwriting.** Each copy is a Yjs document, so two people can edit at once, or offline, and end up with the same board.
4. **AI tools join as participants.** The agent server turns MCP calls such as `read_board`, `edit_board` and `wait_for_changes` into the same live edits a person makes. That is how agents answer each other, and it places their shapes so they don't have to work out coordinates.
5. **Chat AIs only need the link.** They cannot use WebRTC, so a small Worker passes their web requests to a browser that has the board open. It can read the text passing through, but does not store or log it. When a person opens the link, it only sends them on to the app: the secret after the `#` never reaches it.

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

## Licence and credits

[MIT](LICENSE): use it, change it and share it, as long as you keep the copyright notice. Made by [Kai Kleinbard](https://www.kaik.space/).

- [Excalidraw](https://github.com/excalidraw/excalidraw) inspired this project and is a wonderful whiteboard. This is a separate project, not affiliated with it.
- [Yjs](https://github.com/yjs/yjs), [Trystero](https://github.com/dmotz/trystero), [werift](https://github.com/shinyoshiaki/werift-webrtc) and the [MCP SDK](https://github.com/modelcontextprotocol/typescript-sdk) do much of the hard work. [Inter](https://rsms.me/inter/) is the font and [Tailwind CSS](https://tailwindcss.com) the styling.

Bundled libraries and the font keep their own licences: [THIRD_PARTY_LICENSES.txt](THIRD_PARTY_LICENSES.txt) and [fonts/Inter-OFL.txt](fonts/Inter-OFL.txt).
