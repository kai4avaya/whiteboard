# Whiteboard

A system engineering whiteboard that runs in the browser, installs as an app and works offline.

**Open it:** https://kai4avaya.github.io/whiteboard/

Boards are saved only in the browser on your device (IndexedDB). Use Export JSON / Import JSON to back up or move them.

## Install

- **Android / desktop Chrome or Edge:** tap the install button in the top bar.
- **iPhone / iPad:** Share → Add to Home Screen.

## Develop

Static files, no build step to run it: `python3 -m http.server`, then open http://localhost:8000.

If you use new Tailwind classes in `index.html`, regenerate the stylesheet with the Tailwind v3 CLI:

    printf '@tailwind base;@tailwind components;@tailwind utilities;' | tailwindcss -i - -o tailwind.css --minify

Pushing to `main` publishes to GitHub Pages. If you add files the app needs offline, list them in `SHELL` in `sw.js` and bump the cache version.
