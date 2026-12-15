# Deploying Ludo Social

Ludo Social has three parts, and each one runs somewhere different:

| Part | Where | Why |
| --- | --- | --- |
| Client (`client/`) | **Vercel**, as a static site | A static React build. Vercel serves it from a CDN. |
| Game server (`server/`) | **A persistent Node host**: Render, Railway or Fly.io | Socket.IO keeps a WebSocket open to every player for the whole game, and the server holds live rooms in memory. Vercel Functions are serverless: they're short-lived, scale out per request and can't hold open sockets, so **they can't host this server**. |
| Database | **MongoDB Atlas** | Mirrors every room so games survive a server restart or redeploy. Idle rooms are deleted automatically by a TTL index. |

```
 phone/browser ──https──▶ Vercel (static client)
       │
       └──wss / https──▶ Game server (Render/Railway/Fly, 1 instance) ──▶ MongoDB Atlas
```

The examples below use `https://ludosocial.app` for the site and
`https://api.ludosocial.app` for the game server. Use your own domains, or the
`*.vercel.app` and `*.onrender.com` URLs the hosts give you.

---

## 1. Database: MongoDB Atlas

1. Create a project and a cluster at <https://cloud.mongodb.com>. The free **M0** tier
   is enough to launch. Each live room is one small document, and documents are
   deleted 2 hours after a room's last activity. Pick the **same region** as your
   game server.
2. **Database Access → Add new database user.** Use password authentication. Give it
   *Read and write to any database*, or scope it to the `ludo-social` database.
   Generate a long password, and avoid characters you'd have to URL-encode.
3. **Network Access → Add IP address.**
   - Render, Railway and Fly don't give you a fixed outbound IP on standard plans,
     so most setups use `0.0.0.0/0`. The database user's password is what protects
     the database.
   - If your host gives you static egress IPs (Render's paid plans list them under
     *Outbound IPs*; Fly has static egress), add only those instead.
4. **Connect → Drivers** gives you a connection string. Put the database name in the
   path:
   ```
mongodb+srv://<username>:<password>@<cluster-host>/<database>?retryWrites=true&w=majority
   ```
   Without `/ludo-social`, data goes into a database called `test`.
5. That's it. The server creates its `rooms` collection and TTL index on first boot
   (`syncIndexes`). There are no migrations to run.

**What's stored:** a `leases` collection with one small document (which server process
may serve rooms; see "Deploys and restarts"), and one document per room, with `_id` set to the room code. It holds
the room record (players, names, avatars, the game state and stats) and an
`expiresAt` date. Session tokens are stored only as SHA-256 hashes. Nothing
identifies a person beyond the display name they typed.

---

## 2. Game server: Render (recommended), Railway or Fly.io

Requirements on any host:

- Node 22+.
- A process that stays running. Use a paid, always-on instance: free tiers that sleep
  drop every open game, and the first visitor waits for a cold start.
- WebSockets allowed. Render, Railway and Fly all support them.
- **Exactly one instance, and deploys that never overlap.** Live rooms are held in
  that one process. Many hosts start the new version *next to* the old one during a
  deploy; for this server that would mean two copies of every live room accepting
  moves independently. Each host section below says how to make deploys stop the old
  instance first. See [Deploys and restarts](#deploys-and-restarts).
- A health check pointed at `/health`.
- At least 25 seconds between `SIGTERM` and `SIGKILL`, so the server can save every
  room before it exits. It finishes within 20 s.

### Render (blueprint included)

1. Push the repo to GitHub, on the branch you deploy from (`main`).
2. Render dashboard → **New → Blueprint** → choose the repo. Render reads `render.yaml`:
   - Build: `npm ci --include=dev && npm run build -w @ludo/server`. The
     `--include=dev` matters: `NODE_ENV=production` is set during the build too, and
     a plain `npm ci` would skip the build tools.
   - Start: `npm run start -w @ludo/server`
   - Health check path: `/health`
   - Plan: `starter` (always on), one instance.
   - **A 1 GB persistent disk.** The app stores nothing on it. Render's docs say a
     persistent disk turns off zero-downtime deploys; without one, Render runs the
     old and new instance side by side for over a minute. The disk is a small extra
     monthly cost; see Render's pricing.
   - `maxShutdownDelaySeconds: 30`, the time Render waits after `SIGTERM`.
   - Change `region` in `render.yaml` to the region closest to your players and your
     Atlas cluster. For players in Australia, use Singapore, the closest region Render
     offers.
3. Fill in the two secrets it asks for:
   - `CLIENT_ORIGIN`: your site, for example `https://ludosocial.app,https://www.ludosocial.app`
   - `MONGODB_URI`: the Atlas string from step 1
4. Optional: add a custom domain such as `api.ludosocial.app` under **Settings → Custom
   Domains**.
5. Check it: `curl https://api.ludosocial.app/health` should return
   `{"status":"ok", "database":"connected", …}`, and `/ready` should return 200.

### Railway or Fly.io (Dockerfile included)

The root `Dockerfile` builds only the server and shared code, runs as the `node`
user, and includes a `HEALTHCHECK`.

- **Railway:** New project → Deploy from GitHub repo. It picks up the Dockerfile.
  - Set the variables listed in [Environment variables](#environment-variables),
    including `TRUST_PROXY=1`.
  - Keep replicas at 1, and set the health check path to `/health`. Railway sets
    `PORT` for you.
  - **Attach a small volume** (any mount path, such as `/data`). Railway never runs
    two deployments of a service with a volume at the same time, so each deploy stops
    the old one first.
  - Set `RAILWAY_DEPLOYMENT_DRAINING_SECONDS=30` so the old deployment has time to save
    its rooms after `SIGTERM`.
- **Fly.io:** `fly launch` (it detects the Dockerfile; say no to the Postgres and
  Redis add-ons).
  - Set `internal_port = 3001`, or set `PORT`.
  - Run `fly scale count 1`, then `fly secrets set MONGODB_URI=… CLIENT_ORIGIN=… TRUST_PROXY=1`.
  - Add an `http_service.checks` entry for `/health`.
  - Turn off `auto_stop_machines`, or a stopped machine will drop live games.
  - In `fly.toml`, keep `[deploy] strategy = "rolling"` (with one machine it replaces
    it in place; `bluegreen` and `canary` would overlap) and set `kill_timeout = 30`
    (Fly's default is a few seconds).

> **Docker build status:** `docker build .` was run with a real Docker daemon on this
> Dockerfile, and the image started, passed its `HEALTHCHECK` and ran as `node`.
> Docker Hub couldn't be reached in that environment, though, so the build ran on a
> stand-in `node:22-slim` assembled from a local Node 22. Your first build against the
> official image is the final check.

### Behind the host's proxy

All three hosts put one TLS-terminating proxy in front of your app. Each proxy
*appends* the address it received the request from to `X-Forwarded-For`, and a
client can put anything it likes in front of that. `TRUST_PROXY` is the number of
proxies in front of the server (`1` on Render, Railway and Fly). The server reads the
client's IP that many entries from the **right**; anything further left is ignored,
so a client can't dodge the per-IP limits by sending a fake header.

- `TRUST_PROXY=0` (the default) ignores the header. Behind a proxy, every player would
  then look like the proxy and they'd all share one set of limits.
- Too high a number lets clients choose their own IP again.

**Check it after every change of host or CDN** (the hop count is set by the
platform, and it couldn't be observed from here):

```bash
curl https://api.ludosocial.app/ip
# {"ip":"<your own public IP>","trustedHops":1}
curl -H "X-Forwarded-For: 6.6.6.6" https://api.ludosocial.app/ip
# must still show your own IP — never 6.6.6.6
```

If the first command shows a private address (`10.…`, `172.16–31.…`, `192.168.…`),
there are more proxies than `TRUST_PROXY` says: increase it by one and check again. If
the second shows `6.6.6.6`, `TRUST_PROXY` is too high. If you later put a CDN such as
Cloudflare in front of the server, the hop count changes.

---

## 3. Client: Vercel

1. Vercel → **Add New → Project** → import the repo.
2. **Root Directory: leave it as the repo root.** `vercel.json` sets everything else:
   - Install: `npm ci`, which needs the root lockfile and workspaces.
   - Build: `npm run build -w @ludo/client`
   - Output: `client/dist`
   - A SPA fallback, so deep links like `/room/AB12CD` work.
   - Security headers, a CSP, long-lived caching for hashed assets, and
     `X-Robots-Tag: noindex` on room, setup and pass-and-play pages.
3. **Environment variables** (Production, and Preview if you use preview deploys):
   - `VITE_SERVER_URL` = `https://api.ludosocial.app` (required). The build **fails on
     Vercel** if it's missing or isn't an https origin, so you can't accidentally ship
     a site that can't reach its server.
   - `VITE_SITE_URL` = `https://ludosocial.app` (recommended). It's used for the
     canonical link and the Open Graph image URL in invite previews. If it's unset,
     Vercel's production domain is used.
4. Deploy, then add your domain. Then go back and make sure the game server's
   `CLIENT_ORIGIN` lists **every** origin the site is served from, including `www`
   and the `*.vercel.app` URL if people will use it.

### Preview deployments

Each Vercel preview has its own origin, and the server rejects origins it doesn't
know. You have three choices:

- Add a wildcard **inside the hostname** to `CLIENT_ORIGIN` on a staging server, for
  example `https://ludo-social-*-yourteam.vercel.app`. A bare `*`, `https://*` and
  `https://*.vercel.app` are refused on purpose, since they'd let any Vercel site
  connect.
- Point previews at a separate staging server with its own database
  (`VITE_SERVER_URL` scoped to Preview).
- Accept that previews can't play online. Pass-and-play still works.

### The CSP

`vercel.json` ships `connect-src 'self' https: wss:`, so the site works with whatever
server URL you choose. Once your server domain is final, tighten it to
`connect-src 'self' https://api.ludosocial.app wss://api.ludosocial.app`.

---

## Environment variables

### Game server (`server/`)

| Variable | Required | Default | Production value / notes |
| --- | --- | --- | --- |
| `NODE_ENV` | yes | `development` | `production`. This turns on strict checks: `MONGODB_URI` is required, origins must be https, connections with no Origin header are refused, and logs are JSON. |
| `PORT` | no | `3001` | Usually injected by the host. |
| `CLIENT_ORIGIN` | yes | none in production (startup fails without it); `http://localhost:5173` in development | Comma-separated **origins** (scheme + host, no path). Spaces, wrapping quotes, trailing slashes and upper case are normalized away. The server logs the effective list as `allowedOrigins` in `server.listening` at every start. They're used for CORS *and* checked on the WebSocket handshake. One `*` is allowed inside a hostname label only. |
| `MONGODB_URI` | in production | — | The Atlas connection string, including the database name. In production the server won't start without it, and exits if Atlas can't be reached at boot, so the host restarts it and you see the error. |
| `TRUST_PROXY` | behind a proxy | `0` | Number of proxies in front of the server: `1` on Render, Railway and Fly. Verify it with `GET /ip` (see "Behind the host's proxy"). `true`/`false` still work and mean `1`/`0`. |
| `TURN_TIMEOUT_MS` | no | `20000` | Time for each decision (roll, then move) before the turn is skipped, for every player, connected or not; it starts after a 3 s animation grace. Range 1000–120000. `AWAY_TURN_MS` is the old name and still works. |
| `FORFEIT_AFTER_MS` | no | `300000` | Two-player games: how long the opponent must be Away before the other player may end the game by forfeit. |
| `LOG_LEVEL` | no | `info` in production | `debug`, `info`, `warn` or `error`. |
| `LOG_FORMAT` | no | `json` in production | `json` (one object per line, for the host's log search) or `pretty`. |
| `MAX_ROOMS` | no | `5000` | Live-room cap. Beyond it, creating a room fails with "Ludo Social is very busy right now…" (`SERVER_BUSY`). |
| `MAX_CONNECTIONS_PER_IP` | no | `20` | Concurrent sockets per IP. Allow for households and schools sharing one IP. |
| `ROOM_CREATES_PER_IP` | no | `20` | Rooms one IP can create per 10 minutes. |

These limits are fixed in code: game actions at 8 per 2 s per socket, lobby actions
and reactions have their own limits, a lobby player who disconnects is removed after
60 s, and rooms expire after 2 h without activity.

### Client (`client/`, read at build time)

| Variable | Required | Notes |
| --- | --- | --- |
| `VITE_SERVER_URL` | on Vercel | The game server's https origin. Leave it unset in development, where Vite proxies to `localhost:3001`. |
| `VITE_SITE_URL` | recommended | The public site origin, used for the canonical link and `og:image`. Defaults to Vercel's production domain. |
| `VITE_DEV_SERVER_PROXY` | no | Development only: where Vite proxies socket traffic. |

`VITE_*` values are baked into the JavaScript bundle and anyone can read them. Never
put secrets there.

---

## Health and monitoring

| Endpoint | Use |
| --- | --- |
| `GET /health` | Liveness, for the host's health check. Always 200 while the process is serving. Returns `status`, `version`, `uptimeSeconds`, `database` (`connected`, `disconnected` or `disabled`), the number of live `rooms` and the number of open `connections`. |
| `GET /ready` | Readiness: 200 only when MongoDB is connected **and** this instance serves games (owns the lease, rooms restored). 503 otherwise, including while a new instance waits for the lease during a deploy. Returns `ready`, `database` and `game` (`waiting_for_lease`, `restoring`, `ready`, `stopping`, `failed`). Point an uptime monitor at it, not the host's health check. |
| `GET /ip` | Your own IP as the rate limits see it, for checking `TRUST_PROXY`. |

Useful log events (JSON `msg` field):

- `server.started`, `server.stopping`, `server.rooms_saved` and `server.stopped`
- `lease.acquired` (with `waitedMs`), `lease.waiting`, `lease.released` and `lease.lost`
- `server.stats` (every 5 minutes)
- `room.created`, `room.started`, `game.finished` and `room.expired`
- `turn.timed_out` (with `away: true` for an Away player's quick skip) and `game.ended` (with `reason`)
- `socket.origin_rejected` (with the rejected `origin` and the `allowedOrigins` in force), which usually means `CLIENT_ORIGIN` is missing a domain
- `persistence.failing` (once, when saving starts to fail), `persistence.still_failing` (at most once a minute while it lasts, with counts and the last error) and `persistence.recovered`. Saves are retried per room with exponential backoff (2 s doubling to 60 s, with jitter)
- `rooms.restored` at boot (`restored`, `migrated`, `skipped`), and `room.restore_skipped` for each stored room that failed validation (left in the database to expire)
- `db.disconnected` and `db.reconnected`
- `socket.handler_failed` and `http.unhandled_error`, which are bugs worth investigating

### Deploys and restarts

**What a deploy looks like to players.** Every deploy and restart is a short outage
for live games. They aren't lost, but nobody can move until the new instance is up.
Rooms live in one process's memory, so there's no way to hand players from one
process to another without a gap. Deploys are configured not to overlap, because an
overlap would put two copies of every room in play.

1. The old instance gets `SIGTERM`. It **freezes**: new connections are refused, and
   any request is answered with "Ludo Social is restarting — reconnecting you in a
   moment". Lobby sweeps and turn timers stop, so room state is final.
2. It **saves** every room to MongoDB while players are still connected.
3. It **releases the lease** (see below), then **closes** the connections. It exits
   within 20 s.
4. The new instance starts, takes the lease, **loads** every room, and only then
   starts serving.
5. Browsers keep retrying. Each player reclaims their seat with the token saved in
   their tab, and play resumes from exactly the saved state. A refresh during the
   outage is safe: the page shows "Can't connect", keeps the seat, and rejoins on its
   own when the server is back.

Expect players to see "Reconnecting…" for roughly the time your host needs to start
the new instance: typically tens of seconds, after the build has finished. Turn
timers restart when the new instance loads the rooms. A player who doesn't come back
before their turn clock runs out has their turn skipped, as usual. Deploy at quiet times if
you can.

**A crash** (no `SIGTERM`) loses at most the last quarter-second of changes, since
saves are batched for 250 ms. The replacement waits up to 20 s for the crashed
process's lease to expire before loading rooms.

**The single-writer lease.** On top of the platform settings, the server keeps a
lease document in MongoDB (`leases` collection, `_id: "game-server"`). A process only
loads rooms and serves players while it holds the lease, and renews it every 5 s
(20 s expiry).

- A process opens its port and answers `/health` **at once** (`server.listening`, with
  the `allowedOrigins` it enforces), then waits for the lease. Until it holds the lease
  and has restored rooms it refuses every game connection ("Server is starting") and
  every room request, `/ready` returns 503, and `/health` reports `"game":"waiting_for_lease"`.
  Clients simply retry. `server.started` is logged when it begins serving games.
- If deploys overlap (no disk on Render, a second instance started by hand), the new
  process logs `lease.waiting` but still passes the health check, so the platform
  goes on: on Render it routes new requests to the new instance and sends SIGTERM to
  the old one about a minute later. The old instance keeps its existing players until
  then, saves, releases the lease, and the new one takes over within ~2 s. New
  connections made during that minute are refused and retried. Nothing diverges.
- Keep the health check on `/health`, never `/ready`: a replacement is never ready
  while the old instance holds the lease, so a `/ready` health check would hang every
  overlapping deploy.
- A process that finds another holds its lease (`lease.lost`) stops at once
  **without** saving, so it can't overwrite the new owner's rooms.

---

## Production testing checklist

Run this on the **real** deployment before announcing it. Use at least two real
phones on different networks: one on mobile data, one on Wi-Fi.

**Infrastructure**

- [ ] `GET /health` shows `"database":"connected"`, and `GET /ready` returns 200.
- [ ] Server logs show `server.started` with `"persistence":"mongodb"` and the right `origins`.
- [ ] In Atlas → Collections, `ludo-social.rooms` exists and has an `expiresAt_1` TTL index.
- [ ] `curl -H "Origin: https://evil.example" "https://api.ludosocial.app/socket.io/?EIO=4&transport=polling"` returns **403**.
- [ ] `GET /ip` shows your own public IP, and still does when you send `X-Forwarded-For: 6.6.6.6` (see "Behind the host's proxy").
- [ ] Logs show `lease.acquired` once per start. On Render, the service has a disk; on Railway, a volume.
- [ ] The site loads over https with no console errors (desktop Chrome DevTools, plus Safari Web Inspector on an iPhone).
- [ ] Response headers include the CSP, HSTS and `X-Frame-Options: DENY`, and `/room/XXXXXX` has `X-Robots-Tag: noindex`.

**Invite links**

- [ ] Paste the site URL and a room link into WhatsApp, iMessage, Discord and X. Each shows the "You're invited to play Ludo 🎲" card with the board image. If a card looks stale, use each platform's link debugger (Facebook Sharing Debugger, X Card Validator) to refresh it.
- [ ] Opening an invite link on a phone with no prior visit goes straight to "join this room".

**Multiplayer (the critical path)**

- [ ] Two phones: create → join → ready → start → play at least 10 turns. Both boards stay identical.
- [ ] Four devices in one room: turns rotate red → green → yellow → blue.
- [ ] Several rooms at once (ask friends in two or three separate groups). There's no cross-talk.
- [ ] Lock a phone mid-game for 20 s, then unlock it. It reconnects to the same seat and board.
- [ ] Switch a phone from Wi-Fi to mobile data mid-game. It recovers.
- [ ] Turn on airplane mode during a player's turn. The other players see them as offline and the countdown, and their turn is skipped when it runs out (about 23 s). Turn airplane mode off and they rejoin the same seat.
- [ ] **Turn clock on real phones:** leave a phone untouched for three turns. It's marked Away, its turns are then skipped in about 5 s, and "I'm back" restores it. In a two-player game, after 5 minutes Away the other phone is offered "End game — you win".
- [ ] **Reopen after closing the tab:** close the browser tab mid-game, then open the invite link again in the same browser. You're back in the same seat. (A different browser or app can't reclaim it.)
- [ ] **Landscape:** rotate a phone mid-game. The board sits on the left, the dice and status on the right, nothing is clipped.
- [ ] The host closes the tab in the lobby. After about 60 s, another player becomes host and can start.
- [ ] The host drops mid-game. Play continues, and the host gets their seat and host role back on return.
- [ ] In a 2-player game, one player taps Leave. The other sees "Everyone else left".
- [ ] Play a game to the end. The winner sheet shows, both players vote for a rematch, and a new round starts.
- [ ] **Deploy during a game:** trigger a manual deploy mid-game.
  - The logs show `server.stopping` → `server.rooms_saved` → `lease.released` → `server.stopped` from the old instance, then `lease.acquired` with a small `waitedMs` and `server.started` with `restoredRooms` ≥ 1 from the new one.
  - Players see "Reconnecting…", then carry on with the same board. Note how long the gap was.
  - *This is the first real test of MongoDB persistence and the lease (see limitations).*
- [ ] **Refresh during the outage:** during that deploy, refresh one phone. It shows "Can't connect" and then returns to its seat without tapping anything.
- [ ] An expired or unknown room code shows "Room not found".

**Audio and mobile**

- [ ] iPhone Safari: no sound before the first tap. After a tap, the dice, move and capture sounds play, mute persists, and audio resumes after the app is backgrounded.
- [ ] Android Chrome: same checks.
- [ ] A small phone (iPhone SE size) and a tablet: nothing is clipped, and the dice and tokens are easy to tap.

**Abuse limits (optional, on staging)**

- [ ] Creating more than 20 rooms from one IP in 10 minutes gives a polite refusal.
- [ ] More than 20 tabs from one IP: further tabs are refused with "Too many connections from this network".

---

## Known limitations

1. **The MongoDB persistence layer hasn't run against a real database yet.** The room
   repository, schema, TTL index definition, save ordering, retries and restart
   recovery are all covered by tests that use an in-memory repository and an
   unconnected Mongoose model. Neither a MongoDB server nor Docker images could be
   downloaded in the build environment, so the real `replaceOne`/`syncIndexes` calls
   against Atlas will run for the first time on your deployment. Do the
   restart-during-a-game check above before launch.
2. **Real iOS Safari and Android devices are untested.** Browser tests ran in
   Chromium, including mobile emulation, touch and narrow viewports. WebKit couldn't
   be downloaded. Web Audio on iOS, including the silent-switch behaviour, needs a
   check on a real iPhone.
3. **One server instance, and a short outage on every deploy.** Live rooms and the
   Socket.IO adapter are in-process, and MongoDB is a mirror for restarts, not a
   shared state store. Deploys are deliberately not zero-downtime: games pause for the
   restart and then resume (see "Deploys and restarts").
   - One small instance should handle thousands of concurrent players for a game this
     light, but this hasn't been load-tested.
   - Scaling out, or zero-downtime deploys, would need the Socket.IO Redis adapter
     plus room ownership (sticky routing by room code). That's a real project, not a
     config change.
   - The lease relies on reasonably synchronised clocks and on MongoDB being
     reachable. If the database is unreachable the holder keeps serving: availability
     beats strictness here, because no second instance can take the lease without the
     database either. A network split where only the *new* instance reaches the
     database isn't fully fenced.
4. **Turn clock values are fixed defaults, not tuned with players.** 20 s per decision,
   Away after 3 missed turns, 5 s skips while Away, forfeit after 5 min. Watch real games
   before changing them; `TURN_TIMEOUT_MS` and `FORFEIT_AFTER_MS` are configurable.
5. **Invite previews are the same for every room.** Chat apps don't run JavaScript,
   so the Open Graph card can't name the host or room. Per-room cards would need a
   small edge function that renders meta tags.
6. **The CSP's `connect-src` is broad** (`https: wss:`) until you pin it to your
   server domain. See "The CSP" above.
7. **Preview deployments can't play online** unless their origin is allowed. See
   "Preview deployments".
8. **No accounts or moderation.** Display names are free text (length-limited and
   validated). There's no profanity filter and no report button. Rooms are private by
   link, which limits exposure.
9. **The browser suites aren't in CI.** The Playwright suites in `e2e/` are Python
   scripts that need running dev or preview servers. `npm run check` (types, unit and
   integration tests, builds) is what a CI job would run today.
10. **The Docker image hasn't been built on the official base image** (see the note in
    step 2). It has been built and run with a real Docker daemon on a stand-in base.
11. **Seat recovery is per browser.** Seat tokens live in `localStorage`, so closing the
    tab and reopening the link works — but a different browser or app (for example
    WhatsApp's in-app browser, then Safari) has its own storage and can't reclaim the
    seat.
12. **The `TRUST_PROXY` hop count for your host hasn't been observed here.** It's set
    from the hosts' documented behaviour, so check it with `GET /ip` after deploying.

---

## Recommended next steps

1. **Before launch:** deploy to staging with Atlas, then work through the production
   checklist on real iOS and Android phones, especially the deploy-during-a-game test
   and the `GET /ip` check.
2. **Add CI** (GitHub Actions on PRs into `dev`): `npm ci && npm run check`, plus a job
   that starts the built server and preview and runs `e2e/prodsmoke.py`. Add a
   `docker build` job if you use the Dockerfile.
3. **Error monitoring:** Sentry, or similar, for the client (the ErrorBoundary is the
   hook) and the server (`socket.handler_failed`, `http.unhandled_error`). Add an uptime
   monitor on `/ready`.
4. **Pin the CSP** to the final server domain.
5. **Tune the turn clock** from real games (limitation 4).
6. **Load-test** one instance with many simulated sockets, for example an Artillery
   Socket.IO scenario, to know the real ceiling before you need more than one.
7. **Per-room invite previews** through a Vercel edge function, if sharing turns out
   to drive growth.
8. **Analytics** that respect privacy (rooms created, games finished, rematch rate)
   before adding features, so you know what people actually use.
