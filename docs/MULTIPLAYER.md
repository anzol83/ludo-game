# Multiplayer

Ludo Social multiplayer runs on Socket.IO, and the **server is the only authority**. Clients send requests. The server decides the result, then broadcasts it to everyone in the room, including the player who asked.

## Event design

Every client → server event is a **request with an acknowledgement** that resolves to `AckResult<T>` (`{ ok: true, data }` or `{ ok: false, error: { code, message } }`). Shared state reaches clients through two broadcasts. The full typed contract is in `shared/src/protocol/events.ts` and is used by both sides.

| Client → server (request + ack) | Who may send it | Effect |
| --- | --- | --- |
| `room:peek` `{ code }` | anyone | Public preview of a room (for invite links) |
| `room:create` `{ profile }` | anyone | New room. You become host and get a session token |
| `room:join` `{ code, profile, sessionToken? }` | anyone | Takes a seat, or reclaims your seat with a valid token |
| `room:setColor` `{ color }` | seated, lobby | Unique colours only |
| `room:setReady` `{ ready }` | seated, lobby | |
| `room:start` `{}` | host, lobby | Needs 2–4 players, with everyone else ready |
| `room:rematch` `{ vote }` | seated, after a game | Vote yes or no on a rematch. It starts automatically once every connected player has voted yes (minimum 2). Anyone offline who didn't vote is left out. |
| `room:react` `{ emoji }` | seated | Quick reaction from a fixed set of 8 emoji. Rate-limited to 4 per 3 s |
| `room:leave` `{}` | seated | Lobby: frees the seat. Mid-game: the seat stays and its turns are skipped |
| `game:roll` `{ round, version }` | the player whose turn it is | The **server** rolls the die |
| `game:move` `{ round, version, token }` | the player whose turn it is | Moves one of **your own** tokens with the pending roll |

| Server → client (broadcast) | When |
| --- | --- |
| `room:updated` (full `RoomSnapshot`) | Players join, leave, change colour or ready state, go offline or come back online, or a game starts, ends or is rematched |
| `game:updated` `{ code, round, game, events }` | Every accepted roll or move, and every server-side turn skip |
| `room:reaction` `{ id, playerId, emoji }` | Someone reacted |
| `room:left` `{ code, reason }` | This connection lost its seat: `replaced` (opened in another tab), `removed` (away too long in the lobby) or `expired` |

## What the server enforces

- **Identity:** a seat belongs to a connection only after `room:create`/`room:join`. Re-joining needs the seat's 256-bit session token, checked with a timing-safe comparison. Payloads never carry a player id or colour, and the strict Zod schemas reject any extra fields. A client therefore can't claim to be someone else, pick another colour's tokens, or choose a dice value.
- **Room scope:** every action is checked against the room and seat stored on that socket.
- **Turns and rules:**
  - It must be your colour's turn (`NOT_YOUR_TURN`).
  - You must be in the right phase (`WRONG_PHASE`).
  - The engine must accept the move (`ILLEGAL_MOVE`).
  - The server decides captures, extra turns, three-sixes forfeits and the winner.
- **Stale or duplicate actions:** each request names the `round` and `version` it was decided on. Anything else gets `STALE_STATE`, so double taps, replays and moves made against an outdated board are harmless. The client then re-syncs automatically.
- **Rate limits:** at most 8 game actions per 2 s, 4 reactions per 3 s, and 30 requests per 5 s per socket (`RATE_LIMITED`).
- **Game summary:** stats are folded on the server from the engine's own events (`applyEventsToStats`), so every client shows the same numbers.
- **Validation:** every payload goes through Zod before any logic runs.

## Disconnects and reconnects

| Situation | What happens |
| --- | --- |
| Network blip under 2 min | Socket.IO recovers the session and replays missed events. The server puts the player back online straight away. |
| Longer drop, refresh, or a new device or tab | The client re-joins with its session token and gets the current room and board. |
| Player offline (or idle) when it's their turn | Same rule for everyone: the turn clock (see below) runs out and the server skips the turn. Others see "offline — their turn will be skipped soon" and the countdown. Their tokens stay where they are. |
| Player leaves mid-game | The seat is kept so the board stays valid, and their turns are skipped instantly. Their token is revoked. If fewer than 2 players are left, the game ends with no winner. |
| Host leaves | The next connected player becomes host. |
| Detection speed | The heartbeat notices a silently dropped phone within about 18 s. The browser's own `offline`/`online` events show "reconnecting" immediately and reconnect as soon as the network is back. |

## Turn clock and Away status

The server owns one clock per room, tied to the exact game state (round + version)
it was set for; a stale timer can never affect a newer turn. Every update carries
the countdown as *relative* times, so each player sees the same clock whatever
their device's time setting.

| Rule | Value |
| --- | --- |
| Time per decision (roll, then move) | `TURN_TIMEOUT_MS`, 20 s by default, starting after a 3 s grace so the previous move can finish animating |
| On expiry | The engine's `skipTurn` with reason `timeout` (no automatic moves; a pending die is discarded) |
| Away | After 3 timeouts in a row. Any action, or the "I'm back" button, clears it and resets the count |
| An Away player's turn | Skipped after 5 s (reason `away`) |
| Forfeit | Two-player games only: once the opponent has been Away for `FORFEIT_AFTER_MS` (5 min), the other player may end the game and win. Never automatic |
| Everyone Away | The game ends with no winner ("Everyone was away"); the room stays open for a rematch |

Disconnected players follow exactly the same rules; there is no separate timer.

Lobby players who stay disconnected for 60 s are removed. A room closes when everyone has left, after 2 h of no activity, or when every player has been offline for 5 minutes.

## Automated tests

```bash
npm test
```

The server tests drive **real Socket.IO clients against a real server** (`server/test/gameSocket.test.ts`). They cover:

- Two and four clients joining one room.
- Dice and moves arriving identically at every client.
- Turn order.
- Illegal, stale, duplicate and spoofed requests (dice value, colour, player id).
- Acting on someone else's turn, from a stranger's socket, or from another room.
- Rate limiting.
- Disconnect, then away-turn skip, then reconnect with the token.
- A transport drop with session recovery.
- Leaving mid-game.
- A complete game played to the finish over the network, followed by a rematch.

## Testing by hand

### Several windows on one computer

Each browser **tab** is its own guest, because identity is stored per tab.

1. Run `npm run dev` and open http://localhost:5173.
2. Click **Play with Friends**, pick a name, and **Create room**.
3. Click **Copy link**. Open it in a **new window** (or a private window, or another browser) and join with a different name.
4. Repeat for up to 4 players. Each guest taps **I'm ready**, then the host taps **Start game**.
5. Arrange the windows side by side and play. Every roll and move should appear in all windows.

Things to try:

- **Refresh** a player's tab mid-game. They should come straight back to the same seat and board.
- In Chrome DevTools, open **Network**, set it to **Offline** for one window, and wait. The others show that player as *Offline*. When it's their turn, the server skips it after 30 s. Switch back to *No throttling* and the window catches up.
- Open the same invite link in a **duplicated tab** (which copies the session). The newer tab takes over the seat, and the old one shows "Opened in another tab".
- Try cheating from DevTools. Dev builds expose the socket as `window.__ludoSocket`:
  ```js
  await __ludoSocket.emitWithAck('game:roll', { round: 1, version: 0, value: 6 })   // VALIDATION_ERROR
  await __ludoSocket.emitWithAck('game:roll', { round: 1, version: 0 })             // NOT_YOUR_TURN when it isn't yours
  ```
- To test the turn clock faster, run with `TURN_TIMEOUT_MS=4000 FORFEIT_AFTER_MS=8000 npm run dev`.

### Phones and other devices on the same Wi-Fi

1. Run `npm run dev:lan`. Vite prints a **Network** URL such as `http://192.168.1.20:5173`.
2. Open that URL on each phone, and on the computer too. Invite links use whatever address the room was created on, so **create the room from the Network URL**, not from `localhost`.
3. Play as above. Phones reach the game server through the Vite dev server, so only port 5173 needs to be reachable. If a phone can't connect, allow Node through your computer's firewall.
4. Good tests on real devices: switch a phone to aeroplane mode for 10 s and back, lock the screen during someone else's turn, and switch between Wi-Fi and mobile data.

### Devices on different networks

Either deploy the app, or expose port 5173 through a tunnel (for example `cloudflared` or `ngrok`). If Vite refuses the tunnel's hostname, add it to `server.allowedHosts` in `client/vite.config.ts`. Create the room from the public URL so the invite links use it.

### Production-like run

```bash
npm run build
NODE_ENV=production MONGODB_URI=… CLIENT_ORIGIN=https://your-site npm start   # game server
# serve client/dist with any static host; set VITE_SERVER_URL to the game server URL at build time
```
