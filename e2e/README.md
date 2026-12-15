# Browser test suites

Real-browser checks driven by [Playwright for Python](https://playwright.dev/python/)
(`pip install playwright && playwright install chromium`). They talk to the real
server over real sockets — nothing is mocked.

## Against the dev servers

```bash
TURN_TIMEOUT_MS=6000 npm run dev     # from the repo root; a short turn clock keeps the suites fast
python3 e2e/play.py      # pass-and-play: rules, animations, full random games (2–4 players)
python3 e2e/lobby.py     # landing, guest setup, lobby, invite links, room rules
python3 e2e/online.py    # 2–4 browsers: real multiplayer, refresh, offline/online, leaving
python3 e2e/polish.py    # reactions, mobile layout, accessibility details
python3 e2e/audio.py     # audio system, settings persistence, autoplay rules
python3 e2e/resilience.py # seats survive outages, reloads, closing the tab and a second tab
python3 e2e/layout.py    # geometry matches layout-baseline.json (LAYOUT_RECORD=1 re-records); side panel on landscape phones and wide desktops
python3 e2e/orientation.py # 2–4 browsers: each player's yard bottom-left, cards beside yards, real touch moves, all screens agree
```

The turn timer suite needs a shorter clock still:

```bash
TURN_TIMEOUT_MS=4000 FORFEIT_AFTER_MS=8000 npm run dev
python3 e2e/turntimer.py # countdown, timeouts, Away, "I'm back", forfeit, everyone Away
```

These use the dev-only hooks (`window.__ludo*`), so they need `npm run dev`.

## Against a production build

```bash
npm run build -w @ludo/server
(cd server && PORT=3012 CLIENT_ORIGIN=http://localhost:4173 TURN_TIMEOUT_MS=6000 node dist/index.js) &
(cd client && VITE_SERVER_URL=http://localhost:3012 VITE_SITE_URL=https://ludosocial.example npx vite build && npx vite preview --port 4173) &
python3 e2e/prodsmoke.py
```

`prodsmoke.py` uses only the UI (no dev hooks), serves pages with the CSP from
`vercel.json`, and briefly pauses the server process (`SIGSTOP`) to check the
"can't connect" screen. Screenshots go to `$E2E_SHOTS` (default `/tmp/ludo-e2e-shots`).
