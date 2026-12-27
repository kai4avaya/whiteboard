# Whiteboard

A system engineering whiteboard that runs in the browser, installs as an app and works offline.

**Open it:** https://kai4avaya.github.io/whiteboard/

Boards are saved only in the browser on your device (IndexedDB). Use Export JSON / Import JSON to back up or move them.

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

## Develop

Static files, no build step to run it: `python3 -m http.server`, then open http://localhost:8000.

If you use new Tailwind classes in `index.html`, regenerate the stylesheet with the Tailwind v3 CLI:

    printf '@tailwind base;@tailwind components;@tailwind utilities;' | tailwindcss -i - -o tailwind.css --minify

After changing `src/collab.js`, run `npm install && npm run build` to regenerate `collab.js`.

Pushing to `main` publishes to GitHub Pages. If you add files the app needs offline, list them in `SHELL` in `sw.js` and bump the cache version.
