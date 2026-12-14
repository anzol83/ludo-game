# Ludo Social: rules and engine

The engine is in `shared/src/engine`. It is pure TypeScript and imports nothing from React, Socket.IO or Mongo. The server is the only caller allowed to change game state.

## Ruleset (classic)

1. 2–4 players, and each player has four tokens. Turn order goes clockwise: red → green → yellow → blue. Empty seats are skipped. A 2-player game uses red and yellow (opposite seats) by default. A 3-player game uses red, green and yellow. Any set of colours can be chosen.
2. You need a **6** to move a token out of the yard. The token goes onto its colour's start square.
3. Tokens move clockwise around a shared **52-square track**. After 51 squares a token turns into its own **5-square home lane** and then reaches **home**. That is 56 steps in total from the start square.
4. **Exact roll for home.** A move that would go past home is illegal.
5. **A six gives another roll**, including when the six couldn't be used to move.
6. **Three sixes in a row:** the third six is void and the turn passes. Moves made with the first two sixes stand.
7. **Capture:** if you land on a square where an opponent's token is sitting, and it is not a safe square, every opponent token on that square goes back to its yard. Captures only happen on the square you land on, never on squares you pass over.
8. **Safe squares:** each colour's start square and the star square 8 steps after it (8 in total). Tokens of any colour can share them, and nobody can be captured there. Home lanes are private, so they are always safe too.
9. If you have no legal move, the turn passes (except after a 6, see rule 5).
10. The **first player to bring all four tokens home wins**, and the game ends there.

House-rule choices I made on purpose (each is easy to change later):

- No blockades: two tokens of the same colour on a square don't block anyone.
- No bonus roll for capturing or for reaching home.
- Your own tokens can stack on the same square.

## Board model

| Concept | Definition |
| --- | --- |
| Track index | `0..51`, clockwise, with `0` = red's start square |
| Start square | `seat × 13` → red 0 · green 13 · yellow 26 · blue 39 |
| Safe squares | `start + 0` and `start + 8` for each seat → 0, 8, 13, 21, 26, 34, 39, 47 |
| Progress | Steps a token has travelled from its own start: 0–50 track · 51–55 lane · 56 home |
| Track index from progress | `(start(color) + progress) mod 52` |
| Home entry | Progress 50 = `start − 2`. Each colour turns into its lane before reaching its own start square again. |

Every number above is derived in `rules.ts` from `TRACK_LENGTH`, the seat count and `HOME_LANE_LENGTH`. Nothing else in the code holds board numbers.

**Coordinates** (`board.ts`) are for rendering only and are never stored. The board is a 15×15 grid. Only red's 13-square quarter is written out, as a short walk. The other three quarters, plus every lane, home cell and yard slot, come from rotating that quarter 90° about the centre. So all four colours are correct by construction. Tests check that the track is a closed clockwise loop of 52 unique adjacent squares, that it is fourfold symmetric, and that lanes connect each colour's entry square to the centre.

## State and actions

```ts
GameState {
  players: { color, tokens: TokenPosition[4] }[]  // turn order
  turn: { color, phase: 'awaitingRoll' | 'awaitingMove' | 'finished', dice, consecutiveSixes }
  winner: PlayerColor | null
  version: number                                  // +1 per accepted action
}
TokenPosition = yard | track(progress 0..50) | lane(step 1..5) | home
```

There are two actions, and both are pure functions:

- `rollDice(state, color, value)`: the server rolls the die (`rollDie(cryptoRandom)`) and passes the value in.
- `moveToken(state, color, tokenIndex)`

Each returns `{ ok: true, state, events }` or `{ ok: false, error: { code, message } }`. The error codes are `GAME_FINISHED`, `NOT_YOUR_TURN`, `WRONG_PHASE`, `INVALID_DICE`, `INVALID_TOKEN` and `ILLEGAL_MOVE`. The input state is never modified.

`events` say what happened (`diceRolled`, `tokenMoved`, `tokenCaptured`, `tokenReachedHome`, `noLegalMoves`, `turnForfeited`, `extraTurn`, `turnPassed`, `gameWon`) so that the client can animate it.

`getLegalMoves` / `currentLegalMoves` list every legal move, including its destination and any captures, so the UI can highlight valid tokens. The server still re-checks every move.
