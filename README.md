# Ludo Social

Ludo in the browser for 2–4 friends. Make a private room, share the link, and start playing. Nobody needs to download an app or create an account.

> **Status:** all of these are working:
>
> - The game engine (rules in [docs/RULES.md](docs/RULES.md)).
> - Local pass-and-play (`/play`).
> - The landing page.
> - Private rooms with a lobby.
> - **Social features:** emoji reactions, online/offline indicators, rematch voting and an end-of-game summary.
> - **Audio:** original sound effects and two music loops, all synthesised by the project, with a settings panel (see [tools/audio/README.md](tools/audio/README.md)).
> - **Real-time online multiplayer.** The server is authoritative; see [docs/MULTIPLAYER.md](docs/MULTIPLAYER.md) for the protocol, the security rules, and how to test across windows and devices.

## Stack

| Layer | Tech |
| --- | --- |
| Client | React 19, Vite, TypeScript, Tailwind CSS v4, Framer Motion, Zustand, React Router, SVG board |
| Server | Node 22, Express 5, Socket.IO 4, Mongoose, Zod |
| Shared | TypeScript source package: types, constants, Zod schemas, socket event contract, and the pure game engine |
| Tooling | npm workspaces, Vitest, tsup (server bundle), tsx (server dev) |

## Project structure

```
ludo-social/
├─ package.json            # npm workspaces and root scripts
├─ tsconfig.base.json      # strict TS settings shared by every package
├─ vitest.config.ts        # one test runner across workspaces
├─ shared/                 # @ludo/shared, with no React and no Socket.IO
│  └─ src/
│     ├─ constants.ts      # colours, player limits, room-code alphabet
│     ├─ types.ts          # PlayerColor, AppError, AckResult
│     ├─ protocol/
│     │  ├─ events.ts      # typed ClientToServer / ServerToClient events
│     │  └─ schemas.ts     # Zod schemas for every client → server payload
│     └─ engine/           # pure Ludo engine (rules, board, dice, moves, game) — see docs/RULES.md
├─ server/                 # @ludo/server, the authoritative game server
│  └─ src/
│     ├─ index.ts          # entrypoint: env → DB → listen → graceful shutdown
│     ├─ server.ts         # startServer(): HTTP + Socket.IO (also used by tests)
│     ├─ config/env.ts     # Zod-validated environment
│     ├─ db/mongo.ts       # Mongoose connection and status
│     ├─ http/app.ts       # Express app: helmet, CORS, /health, errors
│     └─ realtime/         # Socket.IO server, payload validation
│        # (next) rooms/, game service, persistence models
└─ client/                 # @ludo/client, the React app
   └─ src/
      ├─ app/              # App and router
      ├─ game/             # local gameplay
      │  ├─ board/         # SVG board: squares, yards, lanes, centre, Token, CaptureBurst
      │  ├─ dice/          # animated Dice
      │  ├─ players/       # PlayerCard
      │  ├─ screens/       # SetupScreen, GameScreen, WinOverlay, ConfirmDialog
      │  ├─ store/         # localGameStore: Zustand controller around the engine
      │  └─ lib/           # paths, stacking layout, geometry, timings, sound, crypto dice
      ├─ pages/            # route-level screens
      ├─ components/       # reusable UI (Button, ConnectionBadge, LudoMark)
      ├─ stores/           # Zustand stores
      ├─ lib/socket.ts     # the single typed Socket.IO client
      └─ styles/index.css  # Tailwind and design tokens (@theme)
```

### Design decisions

- **The server is authoritative.** Clients only send intents such as "roll" or "move token 2". The server decides dice results, which moves are legal, captures, turns and winners, and then broadcasts the resulting state.
- **The engine is pure.** `shared/src/engine` holds plain functions (`state + action → new state`) with injected randomness. It does not import React, Socket.IO or Mongo, so it is easy to test and can be reused anywhere.
- **Validation sits at the edge.** Every client → server payload goes through a Zod schema in `shared/protocol/schemas.ts` (`validatePayload` on the server) before any handler logic runs. Acknowledgements always have the shape `AckResult<T>`.
- **The socket contract is typed.** The client and the server both use the `ClientToServerEvents`/`ServerToClientEvents` interfaces, so the two sides can't drift apart without a type error.
- **Shared ships as TypeScript source.** Vite, tsx and Vitest read it directly. tsup bundles it into the server build, so there is no separate build step to keep in sync.
- **Reconnection.** Socket.IO `connectionStateRecovery` is turned on (2-minute window). Seat reclaiming at the room level comes with the rooms feature.

## Getting started

Requirements: **Node 22+** and npm 10+. MongoDB is optional in development and required in production.

```bash
npm install
cp server/.env.example server/.env   # optional in dev
npm run dev
```

- Client: http://localhost:5173
- Server: http://localhost:3001 (health check at `/health`)

In development the client reaches the server through Vite's proxy (`/socket.io`, `/health`), so it is all one origin. To test on a phone on the same Wi-Fi, run `npm run dev:lan` and open the Network URL it prints (details in docs/MULTIPLAYER.md).

### Environment

Copy `server/.env.example` and `client/.env.example`; both are commented. The full
variable reference, with production values, is in [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md#environment-variables).
In development nothing needs setting: without `MONGODB_URI` the server keeps rooms in
memory and logs a warning.

## Scripts (run from the repo root)

| Command | What it does |
| --- | --- |
| `npm run dev` | Runs the server (tsx watch) and the client (Vite) together |
| `npm run dev:lan` | Same as `dev`, but reachable from phones on your Wi-Fi |
| `npm run dev:server` / `npm run dev:client` | Runs one of them |
| `npm run build` | Bundles the server to `server/dist` and builds the client to `client/dist` |
| `npm start` | Runs the built server |
| `npm test` | Runs all Vitest suites (shared and server) |
| `npm run test:watch` | Runs tests in watch mode |
| `npm run typecheck` | Runs strict `tsc` in every workspace |
| `npm run check` | Runs typecheck, then tests, then build (use before a PR) |

## Routes

| Path | What it is |
| --- | --- |
| `/` | Landing page with a live engine-driven board demo, "Play with Friends" and "Join a Room" |
| `/new` | Guest setup (name, avatar, preferred colour), then creates a room |
| `/room/:code` | Invite link. It looks the room up, then lets you join, reclaims your seat, or explains why you can't join. After that it shows the lobby, then the live online game. |
| `/play` | Pass-and-play on one device |

## Rooms and lobby

The **server is authoritative** (`server/src/rooms/roomService.ts`, which is pure logic and unit-tested). It enforces these rules:

- **Players:** 2–4. A fifth join is refused.
- **Colours:** each colour is unique. A joiner gets their preferred colour if it's free, otherwise the next free seat.
- **Starting:** only the host can start, only with at least 2 players, and only when every other player is ready. The host role passes on if the host leaves.
- **Late joins:** nobody can join a game that has already started, except to reclaim their own seat.

**Guest identity** (name, avatar, preferred colour) lives in `localStorage`, shared by the browser's tabs, and is re-validated with Zod whenever it's read back.

Joining returns a random 256-bit **session token**. It is stored per room in `localStorage` (and expires a few hours after the room's own expiry) and sent back to **reclaim the seat** after a refresh, a reconnect, or closing the tab and opening the invite link again. Tokens never appear in room snapshots, previews or logs. If the same seat is opened in another tab, the newer tab takes over and the older one is told why; two tabs joining the same room at once are serialised (Web Locks), so a browser never takes two seats.

**Cleanup:**

- A lobby player who disconnects shows as "Reconnecting". They are removed after 60 s.
- Rooms close when empty or after 2 h idle. Their links then show a friendly "Room not found".

**Socket events** (all payloads are validated with Zod and rate-limited per socket):

- Client → server: `room:peek`, `room:create`, `room:join`, `room:setColor`, `room:setReady`, `room:start`, `room:leave`.
- Server → client: `room:updated` (full snapshot) and `room:left`.

Rooms and games are **in memory**: restarting the server ends open rooms and games. Persisting them to MongoDB (so games survive a deploy) is the main remaining backend task.

Gameplay events, disconnect handling and a step-by-step multi-device testing guide are in [docs/MULTIPLAYER.md](docs/MULTIPLAYER.md).

## Local game (how the UI uses the engine)

- **One controller:** `localGameStore` is the only code that calls `rollDice` / `moveToken`. Components read state and engine queries (`currentLegalMoves`) and never apply rules.
- **Animations are derived:** each token's hop path comes from the engine's own `progress → position → coordOf` mapping. Track wrap-around, the turn into the lane and home entry can therefore never drift from the rules.
- **Input lock:** while dice roll, tokens travel, captures play or a "no move" notice shows, `busy` blocks every tap. Double taps are ignored because the lock is set in the same call as the move.
- **Auto-move:** when every legal move is the same move (one token, or identical tokens on one square), the game plays it for you. When there's a real choice, the tokens that can move glow and bob, and the others dim.
- **Sound:** synthesized with Web Audio (no asset files). Mute is saved per device.
- **Dice:** rolled with `crypto.getRandomValues`. In dev only, `window.__ludo` exposes the store so browser tests can force dice values and set up positions. It is stripped from production builds.

## Audio

The audio code is in `client/src/audio/`, kept separate from the UI.

- **`AudioManager.ts`:** a Web Audio graph with master, music and effects buses.
  - **Starting:** nothing plays until the first tap, click or key press. Inside that gesture it resumes the context and plays a silent buffer, which iOS needs before it will play anything.
  - **Loading:** effects are prefetched and decoded on unlock. Music downloads when its scene is first needed.
  - **Overlap control:** each effect has a voice cap and a minimum gap between plays, and there's a global limit on voices.
  - **Music:** crossfades between scenes and loops sample-accurately. It ducks under the win fanfare.
  - **Tidying up:** suspends while the tab is hidden, and closes on dispose (including on Vite hot reload).
- **`settingsStore.ts`:** master, music and effects volume, music on/off, effects on/off, and mute all. Saved in `localStorage` (`ludo:audio:v1`) and checked against a schema when read back.
- **`index.ts`:** the app-wide instance, plus the game's sound vocabulary (`sound.diceRoll()`, `sound.move(...)`, `sound.win()` and so on) that the stores call.
- **`useMusicScene(...)`:** each screen declares `'lobby'`, `'game'` or silence.
- **`AudioSettingsButton.tsx`:** the speaker button and settings panel in every lobby and game header.

To regenerate or re-check the assets, run `npm run audio:build`.

## Testing

- `shared/test` covers constants and schemas. `shared/test/engine` covers the board geometry, rules mappings, every game rule, 2/3/4-player setups, and 75 seeded full-game simulations that check invariants after every action.
- `client/src/game/**/*.test.ts` covers animation paths (no skipped squares for any colour), token stacking, and the controller flow with fake timers: no-move notices, auto-move, double-tap and double-roll locks, captures, three sixes, winning, quitting mid-animation, and rematch.
- `server/test/roomService.test.ts` covers every lobby rule. `server/test/roomSocket.test.ts` drives several real Socket.IO clients through create, join, broadcast, colour clashes, a full room, reclaiming a seat from another tab, disconnect grace and host hand-over.
- `server/test` also starts a real server on a random port. It hits `/health` with supertest and talks to it with a real `socket.io-client`, including a malformed payload, to prove validation. It also tests env validation.

- `server/test/production.test.ts` covers the launch hardening: env rules, origin checks on HTTP and on the socket handshake, per-IP connection and room-creation limits, the room cap, `/health` and `/ready`, hashed session tokens in storage, persistence ordering and retry, the Mongo schema and TTL index, restoring rooms after a server restart, 8 rooms at once, host loss in the lobby and mid-game, and idle room expiry.
- `e2e/` holds the real-browser suites (Playwright for Python) that drive the dev servers and the production build. See [e2e/README.md](e2e/README.md).

## Deployment

The frontend is a static site on **Vercel**. The game server is a long-running Node
process on a host that keeps WebSockets open (Render, Railway, Fly.io), backed by
**MongoDB Atlas**. Vercel can't host the Socket.IO server. Step-by-step setup, env vars,
the database, a production test checklist and known limitations are in
[docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).

## Git workflow

- `main` is production and `dev` is active development.
- Nobody pushes directly to `main` or `dev`. Branch from `dev` and open a PR into `dev`.
