# Web console

The console users see at `jm run` → `http://localhost:8765/`. React 19 + TypeScript + Vite + Tailwind v4.

The build output goes to `james_monitoring/web/` and **is committed**, so people installing james-monitoring never
need Node. Rebuild and commit it whenever you change anything here.

```bash
cd web
npm install
npm run dev     # http://localhost:5173 — proxies /api to a running `jm run` (JM_API=http://127.0.0.1:8765)
npm run build   # type-checks, then writes james_monitoring/web/
```

Open the dev server with `?k=<console key>` once; the key is kept in this browser.

- `src/components/ui.tsx` — design system primitives. Colours come only from the tokens in `src/index.css`
  (light + dark).
- `src/lib/` — API client, session (state, pulse polling, permissions), formatting.
- `src/layout/` — app shell and global overlays (toasts, ⌘K, notifications, new task, task drawer).
- `src/pages/` — one folder per screen.

The previous single-file console is still served at `/classic` until the new one has been verified screen by screen.
