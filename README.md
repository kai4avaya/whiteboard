# Whiteboard

A system engineering whiteboard that runs in the browser, installs as an app and works offline.

**Open it:** https://kai4avaya.github.io/whiteboard/

Boards are saved only in the browser on your device (IndexedDB). Use JSON export and Import file to back up or move them.

## Install

- **Android:** open the menu (top left) and tap Install app.
- **Desktop Chrome or Edge:** click the install button in the top bar.
- **iPhone / iPad:** Share → Add to Home Screen.

## Collaborate

Tap the person-plus button:

- **Start live session** gives you a link. Everyone who opens it edits the same board, with live cursors. Undo only affects your own edits.
- **Copy link to a copy** packs the board into the link itself. It works any time but does not stay in sync.

How it works: there is no server or database. Browsers find each other through public Nostr relays ([Trystero](https://github.com/dmotz/trystero)), which see only encrypted connection details, then talk directly over encrypted WebRTC. [Yjs](https://github.com/yjs/yjs) merges the edits.

Good to know:

- Anyone with the live link can edit, and there is no way to revoke it. To cut people off, leave the session and start a new one.
- People in a session can see each other's IP address, as with any direct connection.
- A new person can only load the board while someone who has it is online.
- Some strict networks block direct connections. Fixing that needs a TURN server (`turnConfig` in `src/collab.js`).
- If two people edit the text of the same shape at once, the last one to finish wins.

## Excalidraw and Mermaid

- **From Excalidraw:** save your drawing as a `.excalidraw` file, then open the menu and choose Import file. It opens as a new board. Freehand strokes are skipped, bent arrows become straight, and fills and font sizes are not kept.
- **To Mermaid:** click Mermaid for a flowchart you can paste into GitHub, Notion or Obsidian. A box drawn around other shapes becomes a subgraph. Lines that do not connect two items are left out, and Mermaid does its own layout.

## AI agents (MCP)

Agents join a live board like any other participant, with their own name and cursor. Needs [Node.js](https://nodejs.org) 22 or newer and git. The server runs on your computer and uses standard MCP, so it works with any MCP client.

**Claude Code**

    claude mcp add --scope user whiteboard -- npx -y github:kai4avaya/whiteboard

**Codex**

    codex mcp add whiteboard -- npx -y github:kai4avaya/whiteboard

**Cursor, Gemini CLI, Windsurf, Claude Desktop** and most others, in their MCP settings file:

    { "mcpServers": { "whiteboard": { "command": "npx", "args": ["-y", "github:kai4avaya/whiteboard"] } } }

**VS Code**, in `.vscode/mcp.json`:

    { "servers": { "whiteboard": { "type": "stdio", "command": "npx", "args": ["-y", "github:kai4avaya/whiteboard"] } } }

**OpenCode**, in `opencode.json`:

    { "mcp": { "whiteboard": { "type": "local", "command": ["npx", "-y", "github:kai4avaya/whiteboard"] } } }

Then ask the agent to "create a whiteboard and design X", or start a live session and give it the link. Paste the same link to agents in other tools to have them work together.

For one shared server that several tools connect to, run `npx -y github:kai4avaya/whiteboard --http 8787` and point them at `http://127.0.0.1:8787/mcp`. It accepts connections from this computer only.

| Tool | What it does |
| --- | --- |
| `create_board`, `join_board` | Start a board, or join one by its live link |
| `read_board` | List everything on it, or return it as Mermaid |
| `edit_board` | Add, connect, change, remove or arrange many items at once, with automatic layout |
| `wait_for_changes` | Sleep until someone else changes the board |
| `undo_my_changes` | Undo only that agent's edits |

Staying in control:

- The Share panel lists agents. From there you can pause them all or undo everything one agent did while it is connected.
- Each agent is limited to 60 edit calls a minute and 100 changes per call.
- **Anyone with the live link can write text that your agents read.** Agents are told to treat it as information, not instructions, but that is not a guarantee. Only share agent boards with people you trust.
- Boards an agent has joined are kept in `~/.whiteboard-mcp` so they survive a restart. Delete that folder to remove them.

## Develop

Static files, no build step to run it: `python3 -m http.server`, then open http://localhost:8000.

If you use new Tailwind classes in `index.html`, regenerate the stylesheet with the Tailwind v3 CLI:

    printf '@tailwind base;@tailwind components;@tailwind utilities;' | tailwindcss -i - -o tailwind.css --minify

After changing anything in `src/`, run `npm install && npm run build` to regenerate `collab.js`, `convert.js` and `mcp/whiteboard-mcp.mjs`.

Pushing to `main` publishes to GitHub Pages. If you add files the app needs offline, list them in `SHELL` in `sw.js` and bump the cache version.
