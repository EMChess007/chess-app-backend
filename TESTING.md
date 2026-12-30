# Testing & Quality Infrastructure — Backend

This repo (`chess-app-backend`) and its sibling frontend repo (`EM-Chess`) are tested together in
several places, because some of this backend's own test scripts import the frontend's chess logic
directly (see "Why some backend tests import frontend code" below). This document covers what
exists in **this repo**; see the frontend's own `TESTING.md` for its half of the picture.

## Cloud sessions (a Linux VM)

All work runs in Claude Code cloud sessions. The setup (`scripts/cloud-setup.sh` in the app repo: Node 20, this repo at `<app>/backend`, PostgreSQL 16 with the `docker-compose.yml` role and database, a test-only `.env`, `npm ci`, Prisma) and the full list of gates with their numbers are in the app's `TESTING.md`, section "Cloud sessions". What belongs to this repo:

- **The browser end-to-end has no system Chrome there.** `E2E_BROWSER_PATH` (an executable; the cloud shell profile sets `/opt/pw-browsers/chromium`) is read by `scripts/e2e-browser/app.mjs` (`browserLaunchOptions`, a pure function), wins over `E2E_BROWSER_CHANNEL` (default `chrome`, the Windows machine's browser) and over nothing else; `npm run test:e2eBrowserOptions` (11 checks, in CI) pins the default, the precedence and the headed flag. It is a knob of the test harness only: it is read by no server or app code, so CHECKLIST.md section 7 has nothing to guard.
- **A browser that cannot start no longer leaks the stack.** `run.mjs` launched the browser outside its `try`, so a failed launch left the harness's backend running on :3191; it is now inside, and a run with a bad `E2E_BROWSER_PATH` leaves nothing listening on :3191 or :8087.
- **Docker Hub answers HTTP 429 from the cloud**, so `docker compose up` cannot pull `postgres:16-alpine`; the setup uses the VM's own PostgreSQL 16 (the same major). The dev servers and every real-socket suite run against it exactly as in CI (ports 3000 and 3002).
- The browser end-to-end passed 11 / 11 with no retry in 346 s on the VM; no other backend suite needed a change.

## 4 Player Giveaway — roll-up (read this first for the whole feature)

**What it is.** 4-seat Antichess served by the SAME 4 Player machinery as Free-for-All: `FourRoomManager`, the matchmaker and the nine socket handlers. A room carries a `variant` (`'ffa'` | `'giveaway'`); the matchmaker's lobby key is `timeControl|variant`, so the two never mix; the engine mirror
(generated from the app, now including `giveaway.ts` and `giveawayBot.ts`) dispatches on the rules; the server bot is the heuristic Giveaway bot (`chooseBotMoveFor` is the room manager's default chooser; no Stockfish anywhere). On the wire `variant` is optional on every server payload (absent = Free-for-All, so older clients
and servers keep working), `four_game_over.scores` are **pieces left** in Giveaway, and a join with an unknown variant is refused (`Unknown game mode.`). Spec: the app repo's `FOUR_PLAYER_GIVEAWAY_SPEC.md`; the app's half is in the frontend's `TESTING.md` (same roll-up at its top).

**Where each workstream is documented**

| | What | Backend | Frontend |
|---|---|---|---|
| W1 | engine mirror + wire contract + parity script | §15 | §13 |
| W2 | the variant through rooms / lobbies / handlers, the server Giveaway bot, `test:fourplayerGiveaway` | §16 | §14 |
| W3 | what changed here for the screens | §17 | §15 |
| W4 | real-socket e2e scenarios 10–16, the Giveaway nightly fuzz, CI wiring | §18 | §16 |
| W5 | this roll-up, the last mutation re-run on the final code | §19 | §17 |

**What runs where.** In CI (`ci.yml`): the mirror drift check, then the in-process scripts (`test:fourplayerSync`, `test:fourplayer`, `Rooms`, `Bots`, `Matchmaking`, `Handlers`, `Giveaway`), then `test:fourplayerOnline` against the live dev server. Nightly (`nightly.yml`): `nightly-fuzz-online.mjs ... 40 40` (4 Player Chess and 4 Player Giveaway, four sockets per game).

**Final numbers (end of W5, all run green).** `sync:fourplayer --check` in sync (10 generated files); sync 114, engine parity 53 (159 random games incl. Giveaway, lockstep with the mirror), rooms 220, bots 160, matchmaking 74, handlers 61, **Giveaway 89**; real-socket e2e 287 (not re-run in W5: no server code changed since W4); `tsc --noEmit` clean.
**Mutation checks, every workstream's set re-run on the final code** (disposable copies; W4's mutants spawn a mutated server of their own on a private port, stopped by proven pid): **192 planted, 187 killed, 5 equivalent, 0 real survivors** (the table is in the frontend roll-up: W1 72/72, W2 45 + 2, W3 53 + 1, W4 17 + 2).

**The equivalent mutants that live in THIS repo, each justified and marked `EQUIVALENT-MUTANT NOTE` in the source** (the frontend's two are listed in its roll-up):
- W2 — `queue entries forget their variant`: the lobby, keyed by variant, is what `start` / `restore` read; the entry's own copy is informational.
- W4 e2e — `the variant is not validated` in the matchmaker: over a socket the handler's shared validator refuses an unknown variant first; the matchmaker's own check is killed in-process by §16's direct join.
- W4 fuzz — `cap winners are the MOST pieces`: a game never reaches the 1000-ply cap through random play (the cap rule is pinned by the engine tests and the parity script instead).
Two honest details of the final fuzz run: "last standing at two seats" is only killed at the CI setting of 80 plies, and "the rejoin room state has no variant" was killed by the harness failing without a summary line (the earlier run killed it with 3 named issues).

**What was NOT verified.** The player screens were looked at in a real browser for the first time in W5 (the owner's logged-in tab + a scripted guest socket; frontend §17), except: the D15 refusal screen (needs a server that does not echo the variant), a bot takeover seen in the browser, and the 4 Player Chess online screens. Also open by design: the cap (1000 plies) is not reachable by
random play, so over sockets it is only pinned by hand-built positions in-process.

**Merge order.** `ci.yml` checked out the same-named branch of the frontend repo (since §20 only a `paired/<x>` branch does): push / merge the frontend's `fourPlayerGiveaway` first (or together with this one).

## 4 Player Chess Online — roll-up (read this first for the whole feature)

**What it is.** Online Free-for-All 4 Player Chess. Players queue per time control (live Bullet/Blitz/Rapid only); four humans start a game at once, and with at least two the matchmaker fills the empty seats with Amateur bots after 30 s.
This server is the only authority: `FourRoomManager` runs every game through one funnel (`commit()`) that validates the move with the engine, charges the clocks, increments `seq` and broadcasts the `four_state` snapshot to every seat and
spectator, so all of them hold the identical position. A human who stays away for 45 s is replaced by a bot (and may retake the seat until the game ends); if every human leaves, the game ends with no result. The server's copy of the
engine is GENERATED from the app's and guarded against drift in CI. Nothing is persisted (v1). The 2-player server is untouched apart from one fix (W0). Spec: `FOUR_PLAYER_ONLINE_SPEC.md`; the app's half is in the frontend's `TESTING.md`
(same roll-up at its top).

**Where each workstream is documented** (the per-workstream sections stay as they are)

| | What | Section |
|---|---|---|
| W0 | 2-player "rejoin after the game ended" fix (finished-room retention) | "Rejoin after the game ended"; frontend §10 |
| W1 | generated engine mirror, wire contract, CI drift check | §10; frontend §11 |
| W2 | the room manager (commit funnel, clocks, rejoin, chat, spectating) | §11 |
| W3 | bots, takeover, retake, all-humans-gone, fast-forward | §12 |
| W4 | matchmaker and the nine socket handlers | §13 |
| W5 | the client | frontend §12 |
| W6 | real-socket end-to-end test (four sockets per room), the 4 Player nightly fuzz section, `FOUR_GRACE_MS`, CI/nightly wiring | §14 |
| W7 | this roll-up, the last mutation re-run on the final code | here and the frontend roll-up |

**What runs where.** In CI (`ci.yml`): the mirror drift check, then `test:fourplayerSync`, `test:fourplayer` (engine parity), `test:fourplayerRooms`, `test:fourplayerBots`, `test:fourplayerMatchmaking`, `test:fourplayerHandlers` (all in-process), then
`test:fourplayerOnline` against the live dev server (started with `FOUR_GRACE_MS=1500`). Nightly (`nightly.yml`): the 4 Player section of `nightly-fuzz-online.mjs` (40 games, four sockets each).

**Final numbers, both repos.** Automated checks written for the feature: **1,085** — **897 script checks in this repo** (W0 `test:rejoinFinished` 42, W1 sync 108 + parity 34, W2 rooms 220, W3 bots 160, W4 matchmaking 74 + handlers 61, W6 online 198) and
**188 vitest tests in the frontend** (W0 14, W1 46, W5 128), plus the nightly fuzz section (random, not counted). (Each count is the script's current total, so later workstreams' additions are in the earlier script's figure.)
**Mutation checks, every workstream's set re-run on the final code** (always on a disposable copy, never the real files; W6's mutants run a mutated copy as a REAL server): **565 planted, 543 killed, 22 equivalent, 0 survivors.**

| | Planted | Killed | Equivalent | Survivors |
|---|---|---|---|---|
| W0 (backend 13, client 15) | 28 | 27 | 1 | 0 |
| W1 (generator 38, wire 41, mirror-set guard 10, engine parity 18) | 107 | 107 | 0 | 0 |
| W2 | 65 | 63 | 2 | 0 |
| W3 | 68 | 62 | 6 | 0 |
| W4 | 83 | 79 | 4 | 0 |
| W5 | 188 | 180 | 8 | 0 |
| W6 (17 unit + 9 against a real server) | 26 | 25 | 1 | 0 |
| **Total** | **565** | **543** | **22** | **0** |

**The 13 equivalent mutants in THIS repo, each justified against the final code** (each also has an `EQUIVALENT-MUTANT NOTE` in the source, added in W7; the frontend's 9 are listed in its roll-up):
- W2 — the `status !== 'active'` guard in `onClockTimer`: `finish()` clears the clock timer, so a finished room's callback can never run.
- W2 — the `runtime.socketId !== socketId` check in `handleDisconnect`: `rejoin()` already removed the replaced socket from `socketToSeat`, so its late disconnect returns at the `located` check first.
- W3 — the `legal.length === 0` branch in `playBotTurn`: the engine hands the turn only to an active seat that has a legal move (one without is eliminated on the spot), so the branch is unreachable.
- W3 — `onGraceExpired`'s `status` guard and its `connected` / `controller` guard (two mutants): `finish()` clears every grace timer and `rejoin()` cancels the seat's own, so the callback only runs for a disconnected, still-human seat of a live room.
- W3 — `connectedHumans` counted from `connected` instead of `socketId !== null`, and without `originalHuman &&` (two mutants): `socketId` and `connected` are always set and cleared together (a taken-over seat has both cleared) and a bot seat has no socket.
- W3 — `endAbandoned`'s `connectedHumans() > 0` guard: `rejoin()` cancels the all-gone countdown as soon as anyone returns.
- W4 — the fill timer callback ignoring a replaced lobby, and ignoring a lobby below two (two mutants): `rearmTimer` clears the timer whenever the lobby changes or drops below two, so the callback only sees its own qualifying lobby.
- W4 — `restore` putting humans at the back of the queue (`push` vs `unshift`): a start takes every entry it will take and `restore` runs synchronously right after it, so the lobby is empty and the order is moot (`unshift` is kept as the right behaviour once a start can be asynchronous).
- W4 — `listen` taking an ack passed first as the payload: every event validates its payload as `unknown`, and a function and `undefined` are both "not an object", so the refusal is the same.
- W6 — reading the starting SEATS per recipient in `createRoom` (the starting CLOCKS were the real defect, killed): at creation no seat has a grace countdown, so the seats list cannot differ between recipients.

**What the W7 re-run changed.** Nothing is taken on trust from an earlier pass: every set was re-run on the final code. Six mutants of the older harnesses (W3 ×2 grace, W4 ×4 override) had gone stale when W6 moved the `FOUR_*_MS` override rules into one shared
helper (`envMsOverride`); they were retargeted and now die. The W6 real-server mutants that had first been "killed" by an over-strict clock assertion were re-run on the final code: 9/9 killed, each by the check that names it. The W5 first-pass
kills were re-classified (see the frontend roll-up). The older harnesses edited files in place; W7 ran them unchanged on a disposable copy of both repos (`w7-run`: a patched copy of each harness whose root is a work tree, with the real tree hashed before and after).

**What was NOT verified.** The browser pass of the player screens (two tabs, bot fill with `FOUR_FILL_MS=3000`) was **not performed** — declined by the project owner for W7; see the frontend roll-up. Note for anyone doing it later: a lone human never gets bots
(the matchmaker needs at least two humans), so the check needs a second human (a second account, or a scripted guest socket), and the backend must be started with `FOUR_FILL_MS=3000 FOUR_GRACE_MS=3000`. Also open by design: the 4 Player nightly games never end by the
engine itself within 80 plies, and `FOUR_ALL_GONE_MS` has no override.

**Merge order.** `ci.yml` checked out the same-named branch of the frontend repo (since §20 only a `paired/<x>` branch does), and the nightly checks out its default branch: merge the frontend's `fourPlayerOnline` first (or together with this one).

## 1. What runs on every commit/PR (`.github/workflows/ci.yml`)

Triggers on every push/PR to `main`. One job:

1. Checks out **both** repos into the same relative layout as local development
   (`chess-app/` = frontend, `chess-app/backend/` = this repo) — required because several test
   scripts import `../../src/logic/ChessEngine.ts` directly.
2. `npm ci` in both.
3. Spins up a real Postgres via a GitHub Actions service container, runs `prisma generate` +
   `prisma migrate deploy`.
4. `tsc --noEmit`.
5. Starts the dev server, waits for `/health`.
6. Runs the full E2E suite:
   - `scripts/test-multiplayer.mjs` (111 checks) — matchmaking, move sync, disconnect/reconnect,
     clock timeout, Chess960, King of the Hill, Three-Check, Setup Chess, and Fog of War
     (redaction, king-safety bypass, king-capture win), all against the real socket protocol.
   - `scripts/test-tournament.mjs` (40 checks) — round-robin pairing, standings, variant flags
     threading through lobby → match.
   - The four Fog of War regression scripts (below).
   - `npm run test:giveaway` (`scripts/test-giveaway.mjs`, no server needed) — Giveaway's rules on the
     server's own implementation, the server-as-authority checks (`RoomManager.applyMove` rejecting any
     non-capturing move while a capture is mandatory, declaring the stuck-wins winner, refusing king
     promotion outside Giveaway), and a parity run replaying random Giveaway games through BOTH the
     mobile app's and the server's implementation (legal moves, SAN, FEN and winner must agree at every ply).
   - `npm run test:atomic` (`scripts/test-atomic.mjs`, no server needed) — Atomic's server side: a **no-drift
     check** that the rules block of `src/game/atomic.ts` is byte-identical to the mobile app's
     `src/logic/atomic.ts` (hand-mirrored, no shared module), `RoomManager.applyMove` as the authority
     (king captures and blasts reaching the mover's own king refused, king explosion = reason `atomic`, mate/
     stalemate/insufficient material/50-move/threefold from the room's FEN history, forged king promotion
     refused, castling next to the enemy king), and parity with the mobile app over 100 random capture-biased
     games. (The rules themselves are verified against chessops by the mobile suite.)
   - `npm run test:duck` (`scripts/test-duck.mjs`, no server needed) — Duck Chess's server side: a **no-drift
     check** of the shared rules block in `src/game/duckChess.ts` against the mobile `src/logic/duckChess.ts`,
     `RoomManager.applyMove` as the authority (a turn is a move AND the duck's square: a missing, occupied or
     unchanged duck square refuses the WHOLE turn, moves the duck blocks are refused, king capture = reason
     `duckChess` with no placement, blockade = draw, castling blocked across the duck but not by attacks), and
     parity with the mobile app over 100 random games (legal moves, legal duck squares, SAN, FEN, blockade).
   - `npm run test:spell` (`scripts/test-spell.mjs`, no server needed) — Spell Chess's server side: a **no-drift check** of the
     shared rules block in `src/game/spellChess.ts` against the mobile `src/logic/spellChess.ts`, `RoomManager.applyMove` as
     the authority for a spell turn (cast, then move), and parity with the mobile engine over random games. Regression
     cases: a Freeze lasts exactly the victim's next move; a FROZEN player who casts their own Freeze is still frozen that
     turn (the server used to read the frozen squares after the cast overwrote them); freezing every checking piece waives
     check (the server used to pass the wrong zone); castling is refused when the rook it moves is frozen. Mutation-checked
     against each of those three server defects.
   - `npm run test:horde` (`scripts/test-horde.mjs`, no server needed) — Horde's server side: a **no-drift check** of the shared
     rules block in `src/game/horde.ts` against the mobile `src/logic/horde.ts`, `RoomManager.applyMove` as the authority
     (the 36-pawn start; the positional double step — rank 1 AND rank 2 may double-step, blocked squares refuse it, rank 3
     never may, a pawn that stepped 1->2 may still double-step later; White wins by checkmate; Black wins by capturing
     every White piece with reason `horde` rather than the "stalemate" chess.js reports for it; a stalemate is a draw;
     "Black king vs a lone bishop" is not an insufficient-material draw; the saved PGN is tagged `[Variant "Horde"]`), and
     parity with the mobile engine over 10 random games (every offered move accepted with the same FEN, 43k sampled
     moves refused, same game-over verdicts). Mutation-checked against six server defects.
   - `npm run test:crazyhouse` (`scripts/test-crazyhouse.mjs`, no server needed) — Crazyhouse's server side: a **no-drift check** of the
     shared rules block in `src/game/crazyhouse.ts` against the mobile `src/logic/crazyhouse.ts`, `RoomManager.applyMove` as the
     authority (a capture banks the piece for the CAPTURER, a captured promoted piece banks a pawn; a drop is refused for a missing
     reserve piece, an occupied square, a pawn on rank 1/8, the wrong turn, a non-reserve piece type, a check it does not answer, a
     knight or double check, or outside a Crazyhouse room — each leaving the room untouched; a drop can mate (`Q@f8#`) and a "mate" a
     drop can answer is only check; stalemate with a droppable piece is not stalemate; king versus king is not a draw; a captured rook
     re-dropped on h1 does not restore castling; a dropped pawn gives no en passant; rejoin and spectate carry the reserves; the
     saved PGN is tagged `[Variant "Crazyhouse"]` with `P@e5` drops), and parity with the mobile engine over 12 random games
     biased to drops and captures (every offered move AND drop accepted with the same SAN, FEN and reserve/promoted state, ~75k
     sampled turns refused, same verdicts). Mutation-checked against server defects (see §11).
   - `npm run test:unlimited` (`scripts/test-unlimited.mjs`, no server needed) — "No time limit" (live-only, no clock):
     time-control validation (finite numbers; an unlimited control may have no increment), an unlimited room's clock
     never ticks or gains an increment and schedules no timeout (move acks, `opponent_move` and rejoin payloads all
     carry the untouched sentinel, with a timed room as the control), exact-match pairing, and abandonment still
     applying (it is not Daily). Mutation-checked: breaking the clock guard, the timer guard or the validator each
     fails it.
   - `npm run test:rejoinFinished` (`scripts/test-rejoin-finished.mjs`, no server needed) — rejoin after the game ended (see
     "Rejoin after the game ended" below); the real-socket half lives in `scripts/test-multiplayer.mjs`.
   - `npm run sync:fourplayer -- --check` — the generated 4 Player engine + wire copy matches the app source (see §10); a stale,
     hand-edited, missing or stray generated file fails the build. Run right after the type-check.
   - `npm run test:fourplayerSync` (`scripts/test-fourplayer-sync.mjs`, no server needed) — the generator itself: transform, closure rule,
     drift detection, CRLF tolerance, CLI exit codes (§10).
   - `npm run test:fourplayer` (`scripts/test-fourplayer.mjs`, no server needed) — behavioural parity of the app's 4 Player engine and
     the generated server copy over seeded full games, bots included (§10).
   - `npm run test:fourplayerRooms` (`scripts/test-fourplayer-rooms.mjs`, no server needed) — the 4 Player room manager: the commit funnel,
     clocks (fake timers), rejoin and finished-result retention, disconnects, chat, spectating, rate limits, hostile input, and seeded random
     games checked move by move against an independent engine replay (§11).
   - `npm run test:fourplayerBots` (`scripts/test-fourplayer-bots.mjs`, no server needed) — the 4 Player bot driver, takeover and retake, the
     all-humans-gone rule, fast-forward, every pending timer counted, and seeded games with bots and random disconnects replayed on an
     independent engine (§12).
   - `npm run test:fourplayerMatchmaking` (`scripts/test-fourplayer-matchmaking.mjs`, no server needed) — the 4 Player queue: lobby rules to the
     millisecond, the fill timer, time controls, the shuffle, failed starts, no leaks (§13).
   - `npm run test:fourplayerHandlers` (`scripts/test-fourplayer-handlers.mjs`, no server needed) — the 4 Player socket handlers on fake
     sockets: the nine events, the join guards, real JWTs, a whole game in-process, and 1500 hostile event/payload/ack combinations (§13).
   - `npm run test:fourplayerOnline` (`scripts/test-fourplayer-online.mjs`, **needs the dev server, started with `FOUR_GRACE_MS=1500`**) — the first 4 Player test with FOUR real
     socket.io-client players per room (+ a spectator): identical snapshots at every seq, illegal moves, disconnect/takeover/retake, resign and game over, rejoin after the end,
     chat, spectating, the active-games list (§14).
   - `npm run duck-opponent` (`scripts/duck-opponent.mjs`) is NOT a test: a live guest opponent for manual Duck Chess
     checks on one device. `challenge` mode (default) prints a code to enter via Challenge a Friend → Join by Code;
     `queue` mode joins the Duck Chess quick-match queue; `join CODE` joins a challenge. It plays random legal Duck turns
     through the real server with the mobile app's own move generation. Two instances can play each other as a smoke test.

**This blocks merges only once branch protection is turned on in the GitHub repo settings** — that
one step needs a human with admin access to this repo (`Settings → Branches → Branch protection
rules → Require status checks to pass before merging`, selecting the `test` job from this
workflow). No file in this repo can configure that remotely.

## 2. Nightly extended fuzz (`.github/workflows/nightly.yml`)

Runs at 03:00 UTC daily (plus `workflow_dispatch` for a manual run from the Actions tab). Same
checkout/Postgres setup as CI, then:

- `scripts/nightly-fuzz-logic.mjs` — **3,000** randomized Fog of War games, up to 80 plies each,
  checking every pseudo-legal candidate at every ply against both `ChessEngine.ts` and
  `RoomChessEngine.ts`, plus the same number of Giveaway games run through both implementations in
  lockstep (parity of legal moves/SAN/FEN/winner), and the same for Atomic, Duck Chess, Horde and Crazyhouse (the last two capped at 400 / 100 games, since their games are long and each ply builds an engine per candidate turn). (CI's own regression tests use far smaller counts — 6-80 games — to stay
  fast on every commit; this is the same methodology at a scale only a schedule can afford.)
- `scripts/nightly-fuzz-online.mjs` — **200** real Fog of War games plus **200** real Giveaway games
  plus **200** real Atomic games plus **200** real Duck Chess games played end-to-end through the actual running server/socket protocol (not a simulation), checking for
  genuine client/server desyncs (as opposed to the one *expected* class — see §5). In Giveaway every
  move comes from the mobile app's own legal-move set and must be accepted; ~30% of turns also first
  submit a deliberately illegal move (a non-capturing move while a capture is mandatory) which the
  server must refuse, and every `game_over` must match the mobile app's own winner detection. Atomic is
  fuzzed the same way (illegal probes are pseudo-legal moves Atomic forbids; `game_over` reasons `atomic`/
  `checkmate`/`stalemate`/`draw` must match the mobile app's own judgement). Duck Chess's probes are a move the
  duck blocks and a legal move with a bad duck (missing, occupied, or its own square) — each must be refused with the
  room left untouched — and every ack / `opponent_move` must carry the duck square the mobile app expects. A fifth section, **40** real 4 Player
  Chess games with FOUR sockets each, checks that all four hold the byte-identical snapshot at every `seq` (issue `snapshot-mismatch`), plus seq contiguity, refused illegal and
  out-of-turn moves, resignations, disconnects with a bot takeover and a retake by token, and a consistent `four_game_over` (§14).

**Visibility when something fails:**
- Both scripts write a markdown report (`nightly-fuzz-report.md`, `nightly-fuzz-online-report.md`)
  uploaded as a workflow artifact on every run (pass or fail), kept 90 days.
- On failure, the workflow opens (or updates) a single GitHub issue labeled `nightly-fuzz` with
  both reports embedded — and closes it automatically the next time the run passes.
- GitHub also emails the workflow file's last editor whenever a scheduled run fails, with no
  extra setup, as a second, zero-config signal.
- **Harness trap (the 2026-10-05 failure, `timed out waiting for "match_found"` in one Giveaway game of 800 pairings):**
  a test harness must attach its `match_found` listener *before* emitting `join_queue`. The second player's
  join gets its ack and `match_found` back to back; on a busy runner both frames are parsed in one pass, the ack only
  *queues* the awaiting code, and `match_found` fires with no listener — so `await emitAck(...); return waitFor(...)`
  loses it. It was a harness race, not a server or rules bug (the same run's logic fuzz had 0 mismatches). Fixed in
  every pairing site of the nightly online fuzz and `test-multiplayer.mjs`; `test-multiplayer.mjs` also has a
  per-commit section that stalls a client's event loop for 150 ms while it is paired, which the old pattern loses
  every time. Earlier nightly failures (2026-10-03/04) were unrelated infrastructure problems (tsx/ESM loading and the
  workflow's issue permission) — see the run history; issue #1 is the first one the workflow could open.

## 3. The permanent regression test suite (`scripts/test-fogOfWar*.mjs`)

All found-and-fixed during this project's own debugging history — kept permanently so none of
these can silently regress. Each is also an `npm run test:<name>` script.

| Script | Catches |
|---|---|
| `test-fogOfWarEnPassant.mjs` | chess.js's `.fen()` silently dropping the en-passant square whenever the capture would expose the king — the exact "shown as a legal dot, rejected when played" bug this variant is most at risk of, for en passant specifically. Fixed via `.fen({ forceEnpassantSquare: true })`. |
| `test-fogOfWarPerformance.mjs` | `getPseudoLegalMoves`/`movePseudoLegal` wrapping every scanned candidate in a full chess.js `Move` (which eagerly computes SAN via a complete legal-move regeneration) instead of only the one that matched — measured ~10x per-call cost before the fix. Asserts `movePseudoLegal`'s median cost stays within 3x of `move()`'s. |
| `test-fogOfWarRedactionHistory.mjs` | A historical move-list entry, correctly recorded as hidden when played, ever being retroactively revealed once the viewer later gains reach over that square. Investigated directly (not just comparing the incremental and full-replay implementations against each other, which can't catch a bug shared by both) — not confirmed, kept as a permanent guard. |
| `test-fogOfWarVisibilityGroundTruth.mjs` | Checks `getPseudoLegalMoves`/`getVisibleSquares` against hand-verified chess positions — pawn reach (diagonal-only, blocked-push exclusion, en passant), sliding-piece blocking (inclusive of the blocker, own vs. enemy), pinned pieces still showing full reach (visibility ≠ legality), and a king being in check NOT restricting any other piece's reach (confirms pseudo-legal filtering is used consistently, never silently falling back to legal-move filtering). |

## 4. Known, discovered, still-open: Fog of War Online's "information leak" report

A player reported (without an exact reproducible move sequence) once seeing an opponent's move
with its real SAN in the move list when it should have shown "?". Investigated at length:

- The redaction algorithm's "revealed" decision was verified against ground truth, not just
  cross-implementation agreement (§3's last two rows) — no bug found.
- The leading hypothesis that still fits: Fog of War's own visibility rule is "every square a
  piece could move to or capture on, even while currently empty, counts as visible" — so a knight
  (say) already reaching a square makes that square's *eventual* occupant visible the moment it
  lands, which is surprising if you expect visibility to mean "a piece is physically there right
  now," but is the rule as designed.
- **Debug capture added for next time**: Local/Bot/Online games now log one line per ply to the
  app's existing diagnostic log (`More → Diagnostics` in the mobile app) — mover, real SAN/
  destination, and each relevant perspective's `revealed` flag + full visibility set at that
  moment. If this recurs, that log (copyable from the device) replaces relying on memory.
- **Update (nightly #18):** one real source of a hidden-information refusal was found and fixed in §24 — castling was refused whenever a hidden piece attacked the king, which told the player about that piece. That is a plausible cause of the original report.
- **Status: open, unconfirmed.** Not a known bug with a known fix — a reported symptom without
  a reproduction, investigated as far as it can be without one.

## 5. A real bug *found* by the new nightly online fuzz, already understood (not a regression to fix)

While building `nightly-fuzz-online.mjs`, it immediately found: a quiet (non-capturing) pawn push
whose target square is fogged (not occupied by the mover's own pieces or their reach) can be
offered by the client's own local pseudo-legal generation — built from the server's redacted FEN,
which renders a fogged square the same blank way as a genuinely empty one — and then rejected by
the server, which knows the square is actually occupied. This is Fog of War's own "blind move that
turns out blocked" mechanic working as intended (real fog-of-war chess variants have exactly this
property — you don't know a square is occupied until you try), not a desync; the script now
classifies it separately (`expected-blind-pawn-push-blocked-by-fog`, ~1-2% of plies) so the
nightly run doesn't fail over normal gameplay. Whether the client's error messaging for this case
(currently a generic "Invalid move" + revert) deserves clearer UX is a product question, not
something fixed here.

## 6. Diagnostic logging (`src/game/fogOfWar.ts`'s mobile-app twin, `src/logic/diagnosticLog.ts`)

Extended on the mobile app side this round — see the frontend's own TESTING.md §4. This backend
repo doesn't have its own equivalent user-facing log (it's a server; its own `console.log`/stdout,
visible in `server.log` in CI or wherever it's hosted, already serves that role).

## 7. Crash/error reporting (Sentry)

Lives entirely in the frontend repo — see its own TESTING.md. This backend has no client-facing
crash path of its own to instrument the same way; a server crash shows up as a dead process/502s
to clients, caught by ordinary hosting-platform monitoring rather than Sentry.

## 8. Subsystem coverage audit — what's covered, what's a known gap

| Subsystem | Coverage | Notes |
|---|---|---|
| Chess engine / move generation | Strong | Ground-truth (§3), large-scale fuzz (§2), pinned down against real chess rules, not just internal consistency. |
| Fog of War — Local/Bot | Strong (client-side) | See frontend TESTING.md — these use the same `ChessEngine.ts` tested here. |
| Fog of War — Online | Strong | `test-multiplayer.mjs`'s dedicated Fog of War test (redaction, king-safety bypass, win condition) + the nightly online fuzz (real server, hundreds of games). |
| Multiplayer sync / reconnect | Good | `test-multiplayer.mjs` covers disconnect → grace period → reconnect → rejoin with the correct seat/fen/turn restored, plus a bogus-token rejection. Does **not** cover every possible timing of a disconnect mid-move or a double-reconnect race — a known, narrower gap. |
| Matchmaking (all variants) | Good | Isolated-queue tests per variant (classical/Chess960/King of the Hill/Three-Check/Setup Chess/Fog of War) confirm cross-variant players never get matched together. |
| Tournaments | Good | Full 3-player round robin, pairing progression, standings, variant-flag threading (`test-tournament.mjs`). Does not cover larger brackets (4+ players) or a player disconnecting mid-tournament. |
| Clocks / timeout | Basic | One scripted timeout scenario confirmed end-to-end; no systematic fuzz of clock arithmetic edge cases (e.g. increment timing right at 0ms remaining). |
| Puzzle mode, Analysis mode, Engine-vs-Engine, Spectator, Premoves, Undo | None in this repo | These are mobile-app UI/orchestration concerns with little-to-no server involvement — see frontend TESTING.md for their (also partial) coverage. |

Nothing above claims equal depth everywhere — chess engine correctness and Fog of War got the
deepest investment this round because that's where every bug this project has actually found so
far has lived; the rest is covered to the extent a focused pass could reach, with gaps named
rather than hidden.

## 9. Duck Chess (server side) — design, decisions and known limits

The rules are in `src/game/duckChess.ts` (a verbatim mirror of the mobile app's rules block, guarded by
`test-duck.mjs`'s no-drift check) on top of `RoomChessEngine`'s opt-in `duckChess`/`duckSquare` options. The mobile
app's `TESTING.md` §8 describes the rules and the UI.

**How a turn is validated (`RoomManager.applyMove`).** The duck's square is not in the FEN, so the room keeps it
(`room.duckSquare`) and a turn arrives as `make_move { from, to, promotion?, duckTo? }`:
1. The move is tried on a SCRATCH engine built from `{ room FEN, room.duckSquare }`. Anything the duck blocks, or that is
   not pseudo-legal, is refused ("Invalid move.").
2. Unless that move captures a king, `duckTo` must be a legal placement on the post-move position: an empty square that is
   not the one the duck already stands on. Missing, occupied, unchanged or malformed values refuse the **whole turn**; the
   room (engine, duck, clocks, move list) is untouched, so the player can resubmit.
3. Only then does the scratch engine replace `room.engine`, the duck moves, and the move is recorded with `duck`.
4. A king capture ends the game (reason `duckChess`, winner = mover) and ignores any `duckTo`; if the side to move has no
   regular move at all, the game is a draw. Clocks/increment are applied once per turn, at the end.

**Decisions worth knowing**
- No check anywhere: moving into attack and ignoring a "check" are legal. Castling therefore has no attack restriction
  (`RoomChessEngine.generateRaw` adds back the castles chess.js withholds) but IS blocked when the duck sits on a square the
  king or rook crosses. Fog of War follows the same rule since §24 (it used to keep chess.js's attack-based castling rule, which was a bug).
- Wire format: `opponent_move` / `spectator_move` carry `duck` (this turn's placement; absent after a king capture) and
  `duckSquare` (where it stands now); the ack carries `duckSquare`; `rejoin`/spectate state carries `isDuckChess`,
  `duckSquare` and a `duck` per move. Saved PGNs get `[Variant "Duck"]` and a `{@sq}` comment after each move.
- Duck Chess cannot combine with any other variant (rejected on `join_queue`/`create_challenge`); tournaments and Setup
  Chess never create Duck rooms.

**How it is tested:** see §1 (`test:duck`, the Duck Chess block of `test-multiplayer.mjs` — a real socket game ending in a
king capture) and §2 (nightly logic parity + online fuzz with blocked-move and bad-duck probes). Mutation-checked: seven
deliberate breakages (no duck required, the duck allowed to stay put, sliding over the duck, castling across it, the wrong
game-over reason, attack-restricted castling, blockade not a draw) each fail at least one check.

**Known limits**
- `scripts/test-duck.mjs` drives `RoomManager` with a stub socket server, and the socket test covers one full game; reconnect
  mid-turn is covered only by reasoning (a turn is atomic, so a rejoin never sees half of one), not by a dedicated test.
- SAN disambiguation comes from chess.js's own legal-move list (king safety, no duck), so a move can occasionally carry an
  unnecessary disambiguator — cosmetic only.


## Rejoin after the game ended — finished-room retention

**The bug.** A player whose connection dropped while the game *ended* (checkmate, a flag, resignation, or the abandonment their own
absence caused) reconnected to a room that no longer existed. `rejoin_game` answered "The game was not found or has already ended."
and the client sat on "Reconnecting…" for ever, never learning the result.

**The fix (`src/game/rooms.ts`).** `endGame` now records `{ gameOver, tokens: [whiteToken, blackToken], finishedAt }` in
`RoomManager.finishedRooms` before the room is deleted. `rejoin` on a room that is gone looks there: if the caller holds one of the
two tokens and the record is at most `FINISHED_RETENTION_MS` (5 minutes) old it answers
`{ ok: false, error: 'The game has already ended.', finished: true, gameOver }` (`RejoinFinishedAck` / `RejoinAck` in `types.ts`);
anything else is still the plain "not found". A periodic, `unref()`'d sweep (`sweepFinishedRooms`, every 60 s) drops expired records.
The socket is deliberately **not** seated or registered anywhere (it cannot move, resign or offer a draw; the opponent is not told
anyone "reconnected"), and nothing is emitted: the result travels in the ack. Tokens are required so a bare roomId never reveals a
result. A live game rejoins exactly as before (the answer has `state`, no `finished`).

**Why the finished answer is `ok: false` (backward compatibility).** App builds already in the wild only know `ok` / `error` / `state`
and do `if (ack.ok) { setFen(ack.state.fen) … }`. An `ok: true` answer with no `state` would make them throw inside the socket callback —
a crash in a release build — where today they merely stay on "Reconnecting…". As a refusal carrying the result they behave exactly as
they always did, and a client that knows the new field checks `finished` before `ok`. This was caught while verifying the first version
in a real browser against a running server, not by a test; section 5 of the script now pins it (a copy of the pre-fix client handler
must not throw), and the "ok: true" mutant is in the mutation set.

**Tests.** `scripts/test-rejoin-finished.mjs` (42 checks, Node mock timers so the 45 s grace and 5 min retention are deterministic):
the result for resignation, checkmate, a flag fall, an agreed draw and abandonment (the motivating case), identical to the live
`game_over`; a wrong/missing/other-room token and an unknown room get "not found" and no result; the late socket is registered
nowhere; retention is inclusive at exactly 5 minutes and gone one millisecond later; the periodic sweep (nobody calling it) empties
the store; 50 finished rooms do not accumulate; a live rejoin is the control; a pre-fix client handler survives a finished answer;
the record exists even when `endGame` throws part-way (an `emit` to a dying socket) because it is made right after the status flips,
before any emit; and — in a REAL child process, since a mock timer cannot show it — a `RoomManager` constructed on its own lets the
process exit by itself, i.e. the 60 s sweep interval is `unref()`d.
`scripts/test-multiplayer.mjs` adds the real-socket version (a player drops, the opponent resigns, the first reconnects on a new socket
and gets the result; bogus token refused; late socket cannot move) — 186 checks pass against a running server. Mutation-checked
(13 mutants: not recording, any token, no retention check, retention boundary, no periodic sweep, wrong payload, only one token
remembered, an extra `game_over` emit, an unknown room reporting a result, a late socket registered in `socketToRoom`, the answer
being `ok: true`, the `finished` flag dropped, the sweep boundary — all killed; the sweep-boundary mutant is *not* equivalent
because the interval can fire exactly at the boundary). Two more, added in a review pass: the record moved back below the emit loop
(killed by the "endGame threw part-way" check) and the interval no longer `unref()`d (killed: the child process times out instead of
exiting).

**Known limits.** Records live in memory like the rooms themselves, so a server restart forgets them (the client then correctly shows
"no longer available"). The client side is in the mobile app (`OnlineGameScreen`, `src/logic/onlineRejoin.ts`).
## 10. 4 Player Chess Online (server side) — the engine mirror and the wire contract (workstream W1)

Spec: `FOUR_PLAYER_ONLINE_SPEC.md` in the app repo. W1 is only the **foundation**: the server's copy of the 4-player rules engine and the
shared `four_*` protocol types. No socket handler, room or matchmaker exists yet (those are W2+), so nothing here changes how the server
behaves today; 2-player Online, tournaments and challenges are untouched.

**What is generated (never edit by hand).** `src/game/fourPlayer/{board,state,moves,elimination,bot,clock}.ts`, `src/game/fourPlayer/index.ts`
(a barrel) and `src/game/fourPlayerWire.ts` are produced by `scripts/sync-fourplayer.mjs` from the app's `src/logic/…` files, listed in the
app repo's `src/logic/fourPlayer/MIRRORED_TO_BACKEND.json`. Why generate rather than hand-mirror (the practice for the 2-player variants): this
backend is `module: NodeNext` (relative imports need `.js`), the app's engine uses extensionless imports, so a byte-identical copy is
impossible — and a hand copy is exactly how two implementations of one rule set drift. The generator applies **exactly one transform**
(every relative module specifier `'./x'` becomes `'./x.js'`) plus a 3-line banner; the test re-derives the originals from the copies with an
independent mechanism and compares byte for byte.

**Changing the engine or the protocol:** edit the app source, run `npm run sync:fourplayer` here, commit both repos. CI (`npm run
sync:fourplayer -- --check`, right after the type-check) fails if a generated file is different, missing or stray (a hand edit, a forgotten
regenerate, a file that left the list). It compares with CRLF normalised, because a Windows checkout with autocrlf rewrites the committed LF
files; output is always LF. Generated files are committed so the backend still builds and deploys on its own.

**The closure rule** keeps client-only code off the server: every import in a mirrored file must be relative, extensionless, and resolve to
another listed file. A package, `node:`, an unlisted file (e.g. `./setup`, which pulls in UI types), a specifier that already has an
extension, a directory import, `import()`, `require()`, `import x = require()` and `import('…').T` all make the generator **fail with exit
code 2** (a different code from "drift", 1) and report every problem with file and line. It uses the TypeScript compiler API, not a regex,
so multi-line imports, `export * from`, `export * as`, side-effect imports and specifier-looking text in comments/strings are handled
correctly. The app repo has its own test of the same rules (`fourPlayerMirrorSet.test.ts`), so the mistake fails where it is made.

**Tests (all run in CI):**
- `npm run test:fourplayerSync` (`scripts/test-fourplayer-sync.mjs`, plain node, ~3 s, **108 checks**) — the real mirror is exactly
  "source + banner + `.js`"; the transform on tricky syntax; every closure-rule failure; manifest validation; `check()`/`write()` on temporary
  trees (changed, missing, stale-in-the-owned-directory, **stale root-level** copies, hand edits, a trailing newline, CRLF working trees, idempotence,
  `--check` never writes, a hand-written top-level file is never touched); the CLI's exit codes (0 / 1 / 2) and messages.
- `npm run test:fourplayer` (`scripts/test-fourplayer.mjs`, tsx, **20-45 s depending on the machine**, 34 checks) — **behavioural parity**: the
  app's engine and the generated copy are driven in lockstep through 158 seeded games (about 41 000 plies): the same serialized position, legal
  moves, check/dead-position queries, events (as JSON), clocks, bot choice (1200 and 1700 at most plies, 1800 and 3000 on a sample) and
  `serialize`/`deserialize` round trips (including each engine reading the other's text) at **every** ply, with the server's own action
  pattern (charge elapsed time, then move, then increment; resign; flag fall). A coverage meter makes the script fail if a rare rule was
  never reached: castling (all 4 seats x both sides, scripted), en passant (by a perpendicular, an opposing and the other perpendicular
  seat, scripted), all four promotion pieces for all four seats (scripted), a tuned `maxPlies` cap and the 5000-ply hard ceiling, **a
  stalemate built by hand** (below), and a bounded random hunt for stalemate/checkmate/frozen/timeout/resign (it must find a stalemate
  ITSELF, so the scripted one cannot shorten it). The two engines' exports must also match (functions exist on both
  sides, 42 constants/tables deep-equal) and the app-only exports must be exactly the client-only modules'.

**Mutation checks (CHECKLIST §2).** Generator + CLI: 38 mutants (no `.js`, `.js` after the quote, edits applied in the wrong order, each closure
rule and each syntax form disabled, each manifest rule, every `check`/`write` branch, CRLF handling, exit codes, `--check` writing) —
**38/38 killed** after two tests were added for the first-pass survivors: a non-string module specifier (the parser accepts
`import x from foo;`, so the branch is reachable) and `write()` on a CRLF tree churning every file. Engine parity: 18 planted divergences in the
generated copy only (castling rights, dead-piece scores, en passant, ply counter, castle geometry, rule constants, serialize order, board shape,
clock increment/negative time, checkmate and stalemate points, the hard ply cap, four bot terms incl. the deep tier's worst-case reply, the
tier boundary) — **18/18 killed**; but two of those died only LATE, in the random games (the careful-tier castling bonus, the stalemate
scoring), i.e. by luck. That was closed by building both by hand:

**Constructed stalemate and castling-bonus tests (`scripts/test-fourplayer.mjs`, section 4b).**
- *The rule, scripted.* Blue's king on a4 has three squares: a5 and b5 (a Red rook on rank 5) and b4 (a Red bishop on d6); a4 itself is on
  neither line, so Blue is not in check. Red plays Re8-e5 and Blue is stalemated: the test asserts EXACTLY one elimination, Blue, reason
  `stalemate` (not checkmate), no credit, points `[10,20,10,10]` (stalemated seat +20, every other active seat +10), Blue's king dead and walking,
  the game still on, the turn with Yellow — and that both engines agree, then continues 40 random plies (the dead king's walk).
- *The bot's stalemate term (-6).* Same pattern, with Red's stalemating move also CAPTURING a Yellow bishop (+8.6 one-ply) while a second capture
  (Bishop takes a pawn, +1.9) competes, so the move nets about +2.6 and the scored choice takes it ~83% of the time: right on the decision
  threshold, so a change to the constant in EITHER direction flips choices. (A first version captured a knight: net -0.5, so the scored choice
  never took it, almost every 'hit' was the bot's random-move branch, and a STRONGER penalty went unnoticed — the survivor that exposed it.)
  4 500 seeded decisions at ELO 1000-1200, identical in both engines; the assertion is on the scored-choice rate (computed from
  `botStrength().bestChance` minus the random branch's expected share), not a bare percentage.
- *The bot's castling nudge (+0.3).* A castle among ~22 equal-value moves, at ELO 1000-1800: 7 500 seeded decisions, castle chosen ~13.5%.
  The nudge only matters when noisy scores are close, so it is a FREQUENCY shift - exactly what identical-seed comparison pins.
- **Mutation-checked: 19 planted divergences in these terms, 18 killed** (castling nudge 0.35 / 0.25 / 0.4 / removed / deep-tier-only; stalemate
  value +6 / 0 / -4 / -5 / -7 / -8 / -10; both stalemate rule constants; stalemated seat or others paid nothing; stalemate credited; stalemate and
  checkmate swapped). The one survivor is a NEIGHBOURING term, planted as a probe: the promotion nudge (+1 -> +1.1) — see limits.
  A developer switch, `PARITY_ONLY_CONSTRUCTED=1`, skips the random sections so a mutant cannot be pre-empted by an earlier random game; run that way
  16 scoring/stalemate/castling mutants were ALL killed by the hand-built sections (`stalemate by construction`, `bot castling nudge`,
  `bot vs stalemating capture`; two - the checkmate/stalemate swap and 'stalemated king not made dead' - died in the castling games' random
  continuation, also hand-built territory, before reaching 4b).

**Wire payload sizes** (measured, bounded by a frontend test): a typical `four_state` at ply 150 is **700 bytes** (434-character snapshot);
a 1000-entry move log, an extreme case, is 28 KB.

**Known limits.** (1) Parity is statistical beyond the constructed cases: 96 deep-tier bot comparisons, and bot terms that were not built by
hand are only reached by random games — the promotion nudge (+1) is the known example (a +1.1 variant survives; promotion's material gain
swamps it except against a near-equal capture, which has not been constructed). The stalemate constant is pinned to within +/-1 of -6 in
both directions, not to the exact digit. The *textual* identity check (`--check`) is what makes a behavioural gap unlikely in the
first place. (2) CI checked against the same-named EM-Chess branch (`ci.yml` header; since §20 only for `paired/<x>` branches): push both repos' `fourPlayerOnline` branches together,
or `--check` runs against a frontend that has no wire file. (3) The generator needs the app checked out at `../` and `typescript` (already a
devDependency). (4) `index.ts` is the only generated file that is not a copy; it lists the `fourPlayer/` entries in manifest order.
(5) `parseSquare` in the engine accepts a leading zero (`e02` reads as `e2`); the wire validator therefore requires the canonical spelling
(`squareName(parseSquare(x)) === x`), which is what the server must use on client input.

## 11. 4 Player Chess Online (server side) — the room manager (workstream W2)

Spec: `FOUR_PLAYER_ONLINE_SPEC.md` §4. W2 is the server's authority over a 4-seat game: `src/game/fourPlayerRooms.ts` (`FourRoomManager`) and its
tunables `src/game/fourPlayerConfig.ts`. **When W2 and W3 were built nothing loaded them** (W4, §13, registers the handlers and is the first workstream the running server loads);
`socketHandlers.ts` is still untouched. Out of scope for W2 (bot moves, takeover after a disconnect, the all-humans-gone rule and fast-forward are W3, §12; the queue, seat
assignment and event registration are W4: a room is created with its four seats already decided).

**The design in five rules** (the doc comment at the top of the file has the long version):
1. **One funnel.** Every state change - a move, a resignation, a flag fall - ends in `commit()`, the ONLY place `room.state`, `room.clock`,
   `room.seq` and `room.turnStartedAt` are assigned after creation. It publishes exactly one `four_state` (seq + 1) to every seat and spectator,
   then ends the game or re-arms the timer. Time is charged by `charge()`, a PURE computation whose result is fed INTO a commit - nothing can mutate a
   room without publishing it. Pinned at source level by the tests.
2. **Clocks are charged lazily** from `turnStartedAt` with the engine's own `clockTick`: when the seat's move arrives, when someone else resigns, or
   when its timer fires. If charging flags the mover the engine eliminates it for time and THAT is published (actor `clock`); a move that arrives after
   the flag is refused ("Your time ran out."). The timer spends the seat's whole remaining time, so one that wakes a millisecond early still flags.
   An increment is added after a move, never after a flag. Dead kings' walks and eliminated seats cost nobody time.
3. **The seat is the socket's, never the payload's** (`socketToSeat`; a "seat" field smuggled into a move payload is ignored, and a socket
   seated in game B cannot act in game A even with A's room id). Tokens appear only in `four_match_found` to their own seat and in that seat's own rejoin.
4. **Every inbound call takes `unknown`** and validates with the shared validators from the generated wire file; a hostile payload cannot throw or
   reach the engine, and every refusal leaves the room untouched (no seq, no send).
5. **A failing send cannot abort a commit.** `emit()` is the only place anything leaves the manager and it catches (and logs, with the recipient):
   by then the state has changed, so one dying socket must not skip the others. `endGame` records the result BEFORE it sends anything (the 2-player
   lesson from W0), so a seat whose send failed can still learn the result by rejoining.

**Methods = the protocol** (W4 will only parse and delegate): `createRoom` (sends each human its own `four_match_found`), `makeMove`, `resign`,
`rejoin` (a newer connection silently replaces an older one; a finished game answers `{ ok, finished, gameOver }` for 5 minutes, to token holders only),
`handleDisconnect` (the seat shows as disconnected, its clock keeps running), `sendChat` (to the other seats and spectators, trimmed and cut like the
2-player chat, one message per seat per second), `spectate` / `stopSpectating` / `listActiveGames` (names and kinds only), `sweepFinishedRooms`
(an `unref()`'d interval). `four_make_move` is limited to 10 calls per seat per second, illegal attempts included.

**Tests** — `npm run test:fourplayerRooms` (`scripts/test-fourplayer-rooms.mjs`, tsx, no server or database, **215 checks** (205 at W2/W3; W4 added the spectator cap and list tests), ~5 s; its helpers now live in `scripts/fourplayer-test-kit.mjs`, shared with §12's script): stub sockets recording
every emit + Node fake timers and `Date`, so a flag fall, a 999 ms vs 1000 ms boundary and a 20 s off-turn resignation are exact. Sections: the configured
numbers as literals; timers counted (one per active room, none after a game); room creation and token privacy (no token appears anywhere but in its
owner's own `four_match_found`); the happy path and who is told what; every refusal (out of turn, illegal, another seat's piece, off-board and
non-canonical squares, bad promotion, wrong room, stranger, spectator, eliminated seat) leaving position, seq and sends untouched; promotions (all four
pieces and the queen default), castling and en passant through the manager; clocks (charging, increment, flag by timer, late move after the flag,
a timer waking early, a stale timer, an off-turn resignation that must CHARGE the seat on move, a resignation after the seat's own flag, dead-king
walks costing nothing, a boxed king freezing); resignation and the end of a game (order of messages, sockets released, the winner by points not
survival); a socket that throws on send; rejoin (a new socket replaces the old, tokens open only their own seat, another game's token opens nothing,
finished-result retention inclusive at exactly 300 s, sweep, `unref()` via a real child process, equality with the 2-player retention); disconnects;
chat (boundaries 999/1000 ms, per seat, spectators, eliminated seats may chat); spectating; rate limits; 114 hostile calls through six entry
points; the funnel pin; **10 seeded random games checked move by move against an independent replay on the engine** (2 380 actions: every
published position equals the replay's, `seq` is contiguous, all four seats and the spectator receive the identical payload, each result matches);
two games at once; cost.

**Found while building** (each now has a test): an early `resign` committed the UNCHARGED clock, silently refunding the seat on move its thinking
time (off-turn resignation) — caught by the clock test I wrote for it; a timer left behind after `endGame` was harmless to behaviour (the status
guard and the engine's own `clockTick` both make a late firing a no-op) but kept the finished room alive for up to an hour, so timers are now
COUNTED (spec test plan: "no timers remain after endGame"); and a cross-room test that passed by accident (the other socket's seat was not on move)
was rebuilt with a socket whose seat IS the mover in the other game.

**Mutation checks (CHECKLIST §2): 65 planted divergences in the manager and its config, 63 killed.** Covered: seq, timer base, game end, installing
state/clock, every broadcast target, the abort-on-send-failure, actor/move/events/log, the charging unit, the timer's whole-time spend, re-arming and
cancelling timers, late moves, increment, rejoin clocks, out-of-turn, eliminated seat, both rate-limit boundaries, promotion default, ack seq,
cross-room action, payload validation, the resign refund, resign after a flag, double resign, the finished record / socket release / room removal /
winners / scores, sweep and retention boundaries, token checks (live and finished), replaced-socket mapping, cross-game seating, spectator-takes-seat,
disconnect announcements, chat boundary / echo / spectators / recording, spectating rules, token uniqueness, name cut, duplicate sockets, time-control
validation, `unref()`, and the five config constants. First-pass survivors were test gaps and are closed (cross-room by accident, timers, and
config boundaries that the tests had computed FROM the constants). **Two survivors are equivalent by construction, not gaps:** (a) removing the
`room.status !== 'active'` guard in the timer callback alone (a finished room's timer is cancelled, so the guard is a second line of defence; removing
the cancel AND the guard is killed); (b) removing the `runtime.socketId !== socketId` guard in `handleDisconnect` (rejoin already drops the replaced
socket's mapping, so `handleDisconnect` returns earlier; the guard stays as a second line of defence).

**Cost** (measured, test section 14): 1 000 moves with four stub sockets: **0.14 ms mean, 2 ms worst** per move (legality check, engine, `serialize`,
four broadcasts). A `four_state` is about 700 bytes (see §10).

**Known limits.** In-memory like the 2-player rooms (a restart ends every game); single process. W4 added a cap of 50 spectators per room (§13). Clock accounting uses `Date.now()` and one `setTimeout` per room: an event-loop stall delays when a flag fall
is PUBLISHED but not the accounting, and a late move is refused regardless. A room needs at least one human (a human-less room is W3's all-gone rule).
(As built in W2 a bot seat never moved; W3 added the bot driver - §12.)

## 12. 4 Player Chess Online (server side) — bots, takeover, abandonment (workstream W3)

Spec: `FOUR_PLAYER_ONLINE_SPEC.md` §4.4 and §6. W3 extends the room manager of §11 (same file, `src/game/fourPlayerRooms.ts`; new constants in
`fourPlayerConfig.ts`). At the time of W3 nothing loaded it (the handlers arrive in W4, §13).

**What it adds** (the doc comment at the top of the file has the long version):
- **A bot driver.** After every commit - and when a room is created - `scheduleBot()` arms ONE bot timer if the seat on move is a bot's (450 ms,
  200 ms in a Bullet game - the app's own rule, "Bullet" being the 1 and 2 minute presets). The bot's move goes through the same funnel as anyone's
  (actor `bot`: time charged, move played, increment added). The callback re-checks the room, the `seq` it was armed for, the seat's controller and
  that it is still the seat's turn, so a callback that outlived a retake is a no-op. Bots run on their OWN random stream (`botRng`), so the engine's
  randomness (dead kings' walks) never depends on a bot's decision - which is what lets the tests replay a game with bots on an independent engine.
- **The ELO clamp.** A bot decision is synchronous on the event loop that serves every game. Every bot - fill, takeover, or a seat configured at
  3000 - decides at `min(elo, 1700)`, the top of the "careful" tier (measured ~20 ms worst case against ~200 ms for the deep tier, spec §6.3), which is the
  same safety as a worker thread with none of its plumbing. Tests pin the number, that it is below `DEEP_FROM_ELO`, and every elo/clamp pair.
- **A bot can never stall a room or take the process down.** The chosen move is checked against the engine's legal moves; a bot that returns nothing,
  an illegal move, a legal from/to with the wrong flags, or THROWS gets the first legal move played instead and the fault is logged. (An exception inside
  a timer callback would be an uncaught exception that kills EVERY game on the process - found while writing this and now caught and tested.)
- **Takeover.** A disconnected human's seat keeps its clock running; the room announces `graceMsLeft` (clients count down from it); after
  `FOUR_TAKEOVER_GRACE_MS` (45 s) a bot takes the seat - named as the human, ELO 1200, `botReason: 'takeover'` - but ONLY if the seat is still active, still
  disconnected, and some original human is still connected: a bot is never handed an empty room. An eliminated human's disconnect starts no countdown.
- **Retake.** `four_rejoin` with the token at ANY time until the game ends: the seat is the human's again, its grace countdown, a pending bot move and
  the all-gone countdown are cancelled, everyone is told. (A bot move that was armed for the seat but has not fired is cancelled; one that somehow fires
  is a no-op because the controller changed.)
- **Everybody leaves.** When no ORIGINAL human has a live socket an all-gone countdown starts (45 s; a bot-held seat does not keep a game alive; a
  spectator does not count; any rejoin cancels it); at expiry the game ends with reason `abandoned`, NO winners, nothing persisted, and the late-rejoin
  record is kept like any other. At a seat's grace expiry with nobody connected there is no takeover - the all-gone countdown decides.
- **Fast-forward.** When no human-controlled seat is still ACTIVE but a human is still connected (eliminated seats place by score, so the game is not over
  for them) the bots play with no think delay, one ply per timer, so one such game cannot starve the others. An ACTIVE human who is merely away still counts as
  playing (it may come back) until its seat is taken over. If the last watcher leaves, the bots go back to the normal pace and the all-gone rule ends it.
- **`finish()`** is now the single way a game ends (engine result or abandonment); it records the result BEFORE sending, clears EVERY timer the room owns
  (clock, bot, all-gone, each seat's grace) and `four_game_over` is sent from nowhere else (pinned at source level).

**Tests** — `npm run test:fourplayerBots` (`scripts/test-fourplayer-bots.mjs`, tsx, no server or database, **124 checks**, ~8 s), sharing helpers with the W2
script through `scripts/fourplayer-test-kit.mjs` (stub sockets, fake timers with a COUNT of pending timers and a record of every delay a timer was armed
with, the game factory). Sections: the configured numbers as literals; the bot driver (450/200 ms to the millisecond, Red as a bot, increment, stale
callbacks, the four kinds of faulty bot, the clamp for 8 elo values, the bots' own random stream, one timer per bot move); takeover (the exact moment, the
announced fields, a seat on move at the takeover, an eliminated seat, a second absence, `graceMsLeft` later in the grace); retake at every stage (during
the grace, after the takeover, while the bot's move is pending, after the bot has played); all-gone (ordering against the takeover, cancellation, bot-held
seats, spectators); fast-forward (including WHICH delays were used, takeover into fast-forward, watchers leaving and returning); a count of every
pending timer; **12 seeded games with bots, random disconnects, rejoins and resignations (2 866 published states), every one replayed on an independent
engine**; the cost of a bot decision; source pins. Two things about Node's fake timers shaped the tests: they are GLOBAL (a game left running by one
scenario is driven by the next one's `tick()`, so every scenario disposes the previous game), and a timer armed INSIDE a tick is timed from the END of that
tick (so the takeover and bot-move tests use two ticks, and fast-forward plies are stepped by hand - a real `setTimeout(0)` is a separate event-loop turn).

**Mutation checks (CHECKLIST §2): 68 planted divergences in the new logic and constants, 62 killed, 6 equivalent by construction.** Covered: scheduling after
a commit and at creation, re-arming, the controller check, the think delay, fast-forward always / never / ignoring watchers / ignoring an away human, stale and
retaken callbacks, the bot's increment and actor, the clamp (removed, a floor, wrong default), illegal / fallback / throwing bots, the bots' random stream, every
takeover guard, the takeover's elo / reason / announcement / scheduling, grace start and the eliminated seat, the all-gone start / cancel / count / reason /
winners, retake (controller, reason, elo, pending bot move, all-gone), `finish()` clearing each kind of timer, `graceMsLeft` (both directions), and every
config number with its boundaries. The first run left ONE real gap, closed: `graceMsLeft` counting the wrong way survived because it was only read at t = 0.
**The six equivalents:** the no-legal-move guard (the engine never hands out such a turn); the `onGraceExpired` guards for "connected again" and "room
finished" and the `endAbandoned` guard for "somebody came back" (each is a second line of defence behind a cancellation - removing the cancellation AND the guard
is killed); `connected` vs `socketId !== null` in the human count (the same fact held twice for a human seat); and `originalHuman &&` (a bot seat never has a
socket).

**Cost** (measured, test section 8): **1 299 bot decisions across 12 games, mean 0.45 ms, p99 3.1 ms, max 4.6 ms** - including 400 by a seat configured at ELO 3000
and held at 1700. A whole fast-forwarded game (~700 plies) is played in about a second of CPU, in separate timer turns.

**Known limits.** The takeover bot is always ELO 1200 (decision A3); a taken-over seat is not "remembered" as stronger or weaker. A game with no original human
connected ends after 45 s even if the bots could have finished it - by decision B3 (no result, nothing persisted). Random games exercise retakes only rarely (1 of 12);
the constructed tests cover every stage. (W4, §13, added the spectator cap, the queue and fill timer, and the event registration.)

## 13. 4 Player Chess Online (server side) — matchmaking and the socket handlers (workstream W4)

Spec: `FOUR_PLAYER_ONLINE_SPEC.md` §7, §3, §4.6. W4 is the **first workstream the running server loads**: `src/index.ts` gains one import and one call,
`registerFourPlayerHandlers(io)`, right after `registerSocketHandlers(io)`. The 2-player handlers are untouched (`socketHandlers.ts` is unmodified and
does not mention the 4-player code; a test pins that), and every event here is `four_*`, so nothing can collide. New files: `fourPlayerMatchmaking.ts`
(`FourPlayerMatchmaker`), `fourPlayerHandlers.ts`, and the W4 constants in `fourPlayerConfig.ts`.

**The matchmaker** (a pure, dependency-injected class: `startGame` and `notify` are injected, so every rule is tested with fake timers and no network):
- One lobby per time control (`initialSeconds|incrementSeconds`); lobbies never mix; a socket is in at most ONE lobby.
- The 4th human starts the game at once (four humans, no bots). With >= 2 queued, a fill timer of 30 s starts - from the moment the lobby FIRST holds two,
  not from each player's own join, and a third human does not restart it; at expiry all queued humans (2 or 3) plus bots make four (A1/A2).
  Dropping below two cancels the timer; reaching two again restarts it from zero. A lone human waits indefinitely.
- Every change is pushed to the lobby as `four_queue_update { queued, fillInMs }` (`fillInMs` null while there is no timer).
- Seats are a uniform Fisher-Yates shuffle over `crypto.randomInt`; the random source is injectable, so a test drives it through EVERY sequence of choices
  and proves all 24 permutations are reachable (and all 12 arrangements of 2 humans + 2 bots), plus a statistical check of the default (crypto) source.
- "No time limit", Daily and anything outside 60-3600 s / 0-30 s are refused by the shared validator. If starting a game throws, the humans are put back in the
  queue (and the timer re-armed) instead of vanishing from it.
- `FOUR_FILL_MS=<ms>` shortens the wait for tests and the dev server, **only when NODE_ENV is not "production"** and only for a plain decimal 1..600000
  (the first version accepted `" 3000"`, `"3e3"` and `"0x10"` through `Number()`; the test caught it and the check is now `/^\d+$/`).

**The handlers** do nothing but parse, delegate and reply; every rule lives in the manager and the matchmaker. What `listen()` guarantees at the network
boundary: socket.io's argument shapes are normalised (a client that sends no payload leaves the ack in FIRST place; the 2-player `ack?.()` would throw on a
non-function ack), replies go through a safe `reply`, and BOTH a synchronous throw and a rejected promise are caught, logged and answered with a generic error -
nothing a client does can become an uncaught exception, which would kill every game on the process. Identity is the optional JWT (same rule as the 2-player
server: a valid token is a user, anything else a guest); the username is looked up when a player QUEUES (one query per join; a failed lookup falls back to
"Player"; guests are "Guest") - a deliberate deviation from the spec's "at room creation", which keeps room creation synchronous and race-free. A seated
socket cannot queue, a queued one cannot queue twice (refused BEFORE any lookup), a socket that left during its lookup is never queued, and a LATE check after
the lookup stops a socket that was seated in the meantime from being queued. `disconnect` leaves the queue and tells the room manager, each guarded so one
cannot skip the other. A queue update that cannot be sent is logged and does not turn a successful join into an error.

**Manager additions** (W2 file): `isSeated()`, a **spectator cap** of 50 per room (a spectator already watching it is never refused; a refused request leaves the
socket watching what it was watching), and the active-games list is now genuinely **newest first and capped at 100** (W2's comment said "newest first" but
`Map` order is oldest first - found while testing).

**Tests** (all in CI, none needs a server or a database):
- `npm run test:fourplayerMatchmaking` (`scripts/test-fourplayer-matchmaking.mjs`, **74 checks**): the lobby rules to the millisecond (29.999 s vs 30 s, a countdown
  that starts when the lobby reaches two, one that restarts from zero), time controls never mixing, validation, one entry per socket, a failed start, the shuffle,
  the override's accepted and refused spellings, every timer accounted for, and that no lobby or socket mapping is left behind (an emptied lobby that was kept
  would be a slow leak for every time control ever used).
- `npm run test:fourplayerHandlers` (`scripts/test-fourplayer-handlers.mjs`, **61 checks**): fake `io`/sockets driving the REAL handlers, manager and matchmaker with only
  the username lookup stubbed: exactly the nine events are wired; the join guards and races; real signed JWTs (8 kinds of bad token are guests); a WHOLE game
  in-process (queue, fill, 2 bots, 12 human + 12 bot moves, spectate, chat, disconnect, rejoin, resign); faults inside the server contained; the disconnect hook
  guarded; **1500 random event/payload/ack combinations - junk payloads, non-function and throwing acks - across all nine events: nothing throws out of a handler, no
  unhandled rejection, and the game is exactly as it was**; source pins on the wiring.
- `test-fourplayer-rooms.mjs` (now **215**) gained the spectator cap (50 accepted, the 51st refused, the idempotent case, the "refused request keeps the old room"
  case) and the list (105 games: 100 listed, newest first, the 5 oldest left out).

**Verified over a real network** (a throwaway server on :3101 with `FOUR_FILL_MS=1500`, real `socket.io-client` sockets; the script was not kept - the full
real-server e2e is W6): two guests queued, the fill wait elapsed, a game started with two fill bots; 8 human moves interleaved with 8 bot moves, `seq`
contiguous 1..16; one human disconnected (the other was told, `graceMsLeft: 45000`) and rejoined on a new socket; chat was delivered; both humans resigned and the
bots **fast-forwarded to a natural end in ~3.7 s**; the spectator received the same result; a late rejoin got the finished result; the active-games list was empty
again; the server log had no error. The existing 2-player suites (`test:multiplayer` 186, `test-tournament` 40) pass against the live server with the 4-player
handlers registered next to them.

**Mutation checks (CHECKLIST §2): 83 planted divergences, 79 killed, 4 equivalent by construction.** Covered: validation, one-entry-per-socket, the lobby key, the
4th-human / 3-human thresholds, the fill timer (lone human, three needed, re-arming on every join, not cancelled below two, a wrong default, never starting a game),
`fillInMs` (wrong sign, reported without a timer), notification (dropped, off by one), the number taken / bots / bot elo / bot reason / no shuffle / a biased shuffle
(`randomInt(i)`) / no swap, the queue maps and lobby cleanup after a start and a leave, the label, a failed start (not restored, not re-queued, not re-armed, not
told, not logged), the ack-in-first-place handling, a throwing ack, a synchronous throw, a swallowed rejection, the dropped failure reply, every handler guard,
the late seated check, the lookup fallbacks, each of the nine handlers' wiring, the disconnect hook (each half, and the guard), the queue-update event name, a
tampered token, and every constant with its boundaries (including the override's production rule, regex, floor and ceiling). The first run left THREE real gaps,
now closed: the join test accepted "a message" without checking it was the validator's (a crash into "Something went wrong" also produced one); a failing
queue-update send had no test; the label reaching the game was unchecked. **The four equivalents:** the fill-timer callback's two guards (the timer is cancelled
whenever either condition would hold); an ack in first place also being taken as the payload (every validator rejects a function and the payload-less events ignore
it); and a failed start restoring the humans to the FRONT rather than the back (the restore is synchronous, so nobody can be in the lobby meanwhile).

**Known limits.** No per-socket cap on `four_*` events in general (the move, chat and queue rules each limit themselves; a flood of valid-shaped junk costs one
validation each). The default username lookup (`prisma.user.findUnique`) is not exercised by the scripts (they stub it; guests need no database) - the real-server
e2e with a logged-in user is W6. Fill timers are per process (single instance, like everything else here). A client that never answers is not "queued" any longer
than its socket lives: disconnect removes it.

## 14. 4 Player Chess Online (server side) — real sockets: the e2e test and the nightly fuzz (workstream W6)

Spec: `FOUR_PLAYER_ONLINE_SPEC.md` §9 (W6) and §10. Everything before W6 tested the 4 Player server logic **in-process** — stub `io`, fake timers, a frozen `Date` — or
tested the app's client against a fake socket. W6 adds the first tests that hold **four independent real `socket.io-client` connections to one room** on a running
server, plus a fifth seat-less one for the spectator. That is the only way to prove the invariant the feature rests on: after every state change all four players
hold the byte-identical snapshot and `seq`.

### `scripts/test-fourplayer-online.mjs` (`npm run test:fourplayerOnline`, **198 checks**, 9 scenarios)
Same shape as `test-multiplayer.mjs` (header, `BACKEND_URL`, `connect` / `emitAck` / `waitFor` with the same race note, `check`, one `async function test…()` per
scenario, `main()` exiting 1 with the stack). Needs a running server **started with `FOUR_GRACE_MS=1500`** (scenario 4 fails loudly, with that instruction, if the
grace is still 45 s). Runs under **tsx** rather than plain node because legal moves come from the generated TypeScript mirror (`src/game/fourPlayer/index.ts`).
Each inbox records everything a socket is sent from before it joins (`record()`), so a scenario can compare all four afterwards; a pseudo-random but seeded
(`FOUR_E2E_SEED`) legal move is chosen from the mover's **own** copy of the position, as a real client does.
1. **Queue and match found** — "No time limit" and Daily refused; a queued socket cannot queue twice; `four_queue_update` counts and the fill countdown (3 waiting,
   `fillInMs` ≤ 30 s; 1 waiting, `null`); nothing starts with 3 humans; the 4th starts the game at once; one room, seq 0, four distinct seats, four own tokens, four
   byte-identical starting payloads (clocks included), no token / socket id / user id in the shared seats list; queues never mix; `four_leave_queue`.
2. **Move sync is identical** — 18 real plies; after **every** `four_state` the four sockets hold the byte-identical snapshot, `actor` and `seq`, and the message
   names the mover and the move; per socket seq 1..N with no gap or duplicate; identical clocks; the ack's `seq` is the `seq` of the broadcast it caused.
3. **Illegal and out-of-turn moves** — each refused **for its own reason** ("Not your turn.", "Illegal move.", "Invalid move.", "Invalid promotion piece.") with nothing
   sent to anyone, then a burst of 14 calls shows the rate limit ("Too many moves - slow down."; refused calls count, so the probes are paced under it), then the room
   still takes a legal move as seq 1.
4. **Disconnect → grace → takeover → retake** — `four_seat_update` (connected: false, `graceMsLeft`), then (`kind: 'bot'`, `botReason: 'takeover'`, still the player's name, ELO
   1200), the bot plays seat 3's turn by itself, the original token rejoins on a NEW socket mid-game and gets the live snapshot, the others see the human back, a bogus
   token is refused, and the player's next move from the new socket is accepted and broadcast as a human move.
5. **Resign and game over** — an off-turn resignation (`actor: 'resign'`, game continues), nine more moves, two more resignations; `four_game_over` reaches all four
   seats (eliminated ones stay attached) and the spectator **identically**, its scores equal the scores in its own final snapshot, its winners are exactly the highest
   score, and it carries the same snapshot as the last `four_state`.
6. **Rejoin after the game ended** — pinned as **`{ ok: true, finished: true, gameOver }` with no live state**, not the 2-player `{ ok: false, finished: true, … }`: the
   4 Player protocol is new, so a finished room is a plain success (FourRejoinFinished). Bogus token / unknown room refused; the late socket is not seated.
7. **Spectator** — joins mid-game, gets the live room (same seq and text as the players, the move log, no token), keeps receiving identical `four_state`s, cannot move /
   chat / resign, a seated socket cannot also spectate, can leave and then receives nothing.
8. **Chat** — reaches the other three seats and the spectator, exactly `fromSeat,name,sentAt,text`, trimmed; the sender does not get it back; the 1 s rate limit; blank
   refused; 900 characters cut to 500.
9. **Active games list** — the live room with its label and four names (guests are "Guest"), only names and kinds, gone once the game ends.

### `scripts/nightly-fuzz-online.mjs` — a "4 Player Chess" section (extended in place)
Own stats object, loop, console line, markdown line and issue list, counted into the exit code, exactly like the other variants. New CLI argument after `duckGames`
(`[fourPlayerGames]`, default = `fogGames`). Per game, **four real sockets**, each with **its own** position built only from the snapshots it was sent and read by the
**mobile app's** 4-seat engine (not the server's mirror — the clients are independent of the server, like the other sections), and its moves chosen from that:
- **headline:** at every seq all connected clients hold the byte-identical `{roomId, seq, actor, move, events, state, clocksMs}` — a mismatch is issue kind `snapshot-mismatch`;
- seq contiguous per client; the ack's seq is the previous seq + 1; the broadcast describes the move that was sent; clocks plausible;
- a fraction of turns first submit an illegal move (and sometimes an out-of-turn one): the server must refuse and the room must be untouched;
- resignations part-way; in ~40% of games a random seat is disconnected and later brought back by token — with `FOUR_GRACE_MS` set on the server the bot takeover is
  waited for and observed first; otherwise the player is brought back inside the 45 s grace — and the rejoin snapshot must equal the others' copy at that seq;
- a game that has not ended is finished by resignations, and the `four_game_over` each client got must agree between seats, with the app engine's own reading of the final
  position (scores, winners, reason), and with the last `four_state`; a late `four_rejoin` of the finished game must return the same result.
The fuzz **paces itself under the server's move rate limit** (8 calls per seat per second): it plays far faster than a human and its first run tripped "Too many moves" on
legal moves — a fuzz flaw, not a server bug. Pace: about 5.5 s a game (80 plies). **Nightly count: 40 games** (≈ 4 minutes; each game has four sockets), run with
`FOUR_GRACE_MS=1500` set on the server-start step. Local run at 20 games: 1600 plies, 695 illegal/out-of-turn moves correctly refused, 7 disconnect/rejoin cycles
(10 bot takeovers), 59 resignations, 20 games ended, **0 issues**. Limit: no game in 80 plies ends by the engine itself (cap / dead position), so those three
`reason`s are covered by the unit suites, not by this fuzz.

### `FOUR_GRACE_MS` (`src/game/fourPlayerConfig.ts`, `FourRoomManager`'s `graceMs`)
`resolveFourGraceMs()` shortens the 45 s takeover grace for the real-socket tests, under **exactly** the guard of `FOUR_FILL_MS` (now one shared helper, `envMsOverride`):
ignored when `NODE_ENV=production`; only a plain decimal whole number of ms in 1..600000 (not `" 3000"`, `"3e3"`, `"0x10"`, `"1.5"`, `"0"`, `"-5"`, …). Read once when the room
manager is built and passed as the `graceMs` option, so a unit test can inject its own. **`FOUR_ALL_GONE_MS` was deliberately left alone**: no end-to-end scenario waits for "every
human is gone" (that rule is covered with fake timers in `test-fourplayer-bots.mjs`), so a second knob would widen the production configuration surface for no benefit.
**Production unchanged, verified on live servers** (a guest disconnects, the others are told `graceMsLeft`): unset → 44999 (one millisecond had passed); `FOUR_GRACE_MS=1500`
with `NODE_ENV=production` → 45000; `FOUR_GRACE_MS=1.5s` → 45000; `FOUR_GRACE_MS=1500` → 1500. In `test-fourplayer-bots.mjs` section 10 (+36 checks, now **160**): the
constants untouched; 6 accepted and 15 refused spellings; production; independence from `FOUR_FILL_MS`; the manager's timer and `graceMsLeft` honour the option and the
environment; source pins that nothing reads the 45 s constant directly and neither the entry point nor the handlers pass a grace.

### What real sockets found that the stub tests structurally could not
1. **The starting snapshot was not one snapshot.** `createRoom` read the clocks inside its per-recipient loop, so on a real clock the seat on move showed `299999`,
   `299998`, `300000`, `299999` ms to the four players of the same `four_match_found` (seq 0). Every in-process test freezes `Date`, so none could see it. Fixed (one reading
   for every recipient), pinned deterministically by `test-fourplayer-rooms.mjs` section 9 (a `Date.now` that moves on every read: 220 checks, was 215), and by e2e scenario 1.
   `four_state` broadcasts were already correct (one payload per commit).
2. **Flaws in the new tests themselves, found by running them many times** (none was a server bug): a "clocks are exactly 300 s" assertion that failed whenever a
   millisecond had passed; scenario 4 and the fuzz reading a stale copy of the position after back-to-back moves (the ack and the `four_state` it caused travel on different
   sockets — `playOne` now waits for the mover's own copy to catch up); the fuzz outrunning the rate limit; a namespace import of the app's engine that exposed nothing under tsx
   (imported file by file now, like the other variants). The e2e was run 12 times in a row after the last fix: 0 failures (it had failed in 3 of 13 runs before).

### Mutation checks (copy-based: a mutated COPY of `backend/src`, never the real files)
**17 unit mutants** of the override and the fix (judged by the bots and rooms suites): 16 killed, 1 equivalent (the starting *seats* read per recipient: nothing in them depends on
time at creation). **9 real-server mutants** (the mutated copy is started as a real server on its own port with `FOUR_GRACE_MS=1500`): the e2e kills **all 9** — clocks per recipient;
`seq` skipping a number; one seat never receiving broadcasts; one recipient's clock 1 ms off; out-of-turn moves accepted; takeover never happening; the grace override ignored by
the live server; a retake that leaves the bot in charge; a spectator able to chat (as seat 0) — each by the check that names it. The **fuzz alone also kills the 7 it can reach**
(its issue kinds: `snapshot-mismatch` for the 1 ms clock, `seq-gap-or-duplicate`/`ack-seq-not-contiguous`, `missing-four-state`, `server-ACCEPTED-out-of-turn-fourplayer-move`,
`stalled-waiting-for-takeover`, `rejoin-did-not-restore-the-seat`, `match-found-snapshots-differ`). The first e2e kills of two mutants came from the over-strict clock assertion
above rather than from their own check, which is how that flaw was spotted; they were re-run after the fix.

### CI and nightly
`ci.yml`: one new step after the socket-handler tests, `npm run test:fourplayerOnline`, against the dev server started earlier — **whose start step now sets
`FOUR_GRACE_MS: '1500'`** (the one change to an existing step; nothing else in the job depends on the grace). `nightly.yml`: the same env on its server-start step, and the online-fuzz
step's command is `… nightly-fuzz-online.mjs 200 80 200 200 200 40` (the previous defaults, spelled out, plus 40 four-player games). **Nightly dependency:** the nightly checks out
the frontend repo's DEFAULT branch, and the 4 Player section imports the app's engine from it, so the frontend's 4 Player work must be merged before (or with) this change —
otherwise every nightly online fuzz would fail at import (the same pairing rule `ci.yml` already documents for `sync:fourplayer --check`).

## 15. 4 Player Giveaway (server side) — the engine mirror and the wire contract (workstream W1)

Spec: the app repo's `FOUR_PLAYER_GIVEAWAY_SPEC.md`; rules, design and the FFA regression gate are in the app's `TESTING.md` §13. **W1 changes no server behaviour**:
no room manager, matchmaker, handler or bot file was touched, the server still builds every room with `initialState()` (Chess), and a `four_join_queue` is still handled
exactly as before (the room-manager plumbing for `variant` is W2). What changed here is only the GENERATED mirror and the tests that guard it.

**Mirror.** `giveaway.ts` joined the manifest (`MIRRORED_TO_BACKEND.json`, now the seven engine modules + the wire file); `npm run sync:fourplayer` regenerated
`src/game/fourPlayer/{giveaway,moves,elimination,state,index}.ts` and `src/game/fourPlayerWire.ts` (generated, never hand-edited); `sync:fourplayer --check` is green (9 generated files).
The only hand edits in this repo are tests: `test-fourplayer-sync.mjs` (its pinned manifest assertion: 7 → 8 files, `giveaway.ts` named) and `test-fourplayer.mjs` (below).

**Parity (`npm run test:fourplayer`, 34 → 47 checks).** The script keeps every Chess section unchanged (Chess coverage numbers are
identical to before: 159 games, 41 395 plies) and gains **section 5b**, with its own coverage tally so it cannot shift the Chess thresholds or shorten the Chess hunt:
- 30 random full Giveaway games from the start position (human-style moves with every promotion piece, resignations, flag falls through `clockTick`; 2 712 plies) in lockstep app engine vs
  mirror — position, legal moves, events, clocks, snapshot round trips and cross-engine deserialize at every ply;
- hand-built scenes asserted exactly on both engines, then a random continuation: the forced capture that hands Green the win, a stuck seat winning, last standing through a flag fall and
  off-turn resignations, the cap tie, en passant as the forced capture, **en passant against a resigned seat's pawn** (not offered), all four **capture-promotions**, a king capture and walls,
  no castling with every right set, **outOfPieces on the cap ply** (one `gameOver`), **the mover left stuck by a resignation**, **the cap with an eliminated seat holding the fewest pieces**,
  and a hand-built position's default of no castling rights;
- the **wire validators compared behaviourally** (`validateFourVariant`, `validateFourJoinQueue`, `validateFourTimeControl`, `validateFourMovePayload` over 24 inputs each = 96, plus
  `fourVariantOf` and `FOUR_REASONS`) between the app source and the generated copy — before this, section 1 only checked that the wire's exports exist;
- a coverage report that fails if a Giveaway rule was never reached (captures, king captured, en passant, all four promotions, resign, flag fall, endings by outOfPieces / stuck / lastStanding /
  cap, and **no points, no checkmate, no stalemate, no walking king** ever).
The Giveaway bot is not compared yet (W2).

**Regression gate (this repo, after the engine change):** `test:fourplayerSync` 111, `test:fourplayerRooms` 220, `test:fourplayerBots` 160, `test:fourplayerMatchmaking` 74,
`test:fourplayerHandlers` 61 checks — all pass unchanged (apart from the one pinned manifest line above); `tsc --noEmit` clean. The socket e2e (`test:fourplayerOnline`) is W4's territory and
was not re-run for W1: nothing on its path changed (no room / handler / wire behaviour differs for Chess).

**Mutation checks (copy-based, `mutate-gw1-parity.cjs`: a mutated copy of the generated mirror next to the real app engine; the parity script alone is what is measured).** 20 mutants — 18 in the
Giveaway touch points of the mirror (capture filter, walls capturable, kings not capturable, castling, en passant against a wall, `kings` bookkeeping, points, stuck, outOfPieces winner,
cap-before-outOfPieces, dead-king instead of frozen, last standing at two, the mover's post-resignation stuck check, cap winners most/eliminated, inverted filter, `GIVEAWAY_RULES`, castling defaults ×2)
and 2 in the wire copy. First pass **14 killed, 6 survived** — every survivor was a real blind spot of the parity script (the app and the mirror disagreed and nothing noticed): en passant against a wall,
cap-vs-outOfPieces ordering, the mover re-check after a resignation, eliminated seats at the cap, the hand-built castling default, and the wire validators (never compared behaviourally).
Each was closed with a named scene / the validator battery above: **20/20 killed**. No equivalents. (`sync:fourplayer --check` would also reject every one of these textually; that is a separate net.)

**Performance, payload size, cross-feature.** See the app's `TESTING.md` §13 (engine cost is shared code: Giveaway `legalMoves` 5.8 µs vs Chess 16.1 µs on the same positions; the snapshot is 428 characters,
Chess 430, so `four_state` size is unchanged). Nothing in the 2-player server (`socketHandlers`, `rooms`, `engine`) or in the Chess 4-player server path was modified.

## 16. 4 Player Giveaway (server side) — the variant through rooms, lobbies and handlers (workstream W2)

Spec: the app repo's `FOUR_PLAYER_GIVEAWAY_SPEC.md` §3.4 and §7; the bot and the rules are in the app's `TESTING.md` §13–§14. W2 changes the **server**:

- **Room manager** (`fourPlayerRooms.ts`): `createRoom({ variant })` (default and omitted = 4 Player Chess; an unknown value **throws**, including `null` and `""` — it never falls back to Chess quietly). The room keeps
  its variant for life and uses it for: the start state (`initialState(rulesFor(variant))`), `variant` in `four_match_found`, in the room state of a **spectate** and a **rejoin** answer, and in every row of the
  **active-games list**; and for `four_game_over.scores` — the final **points** for Chess, the **pieces left** (`piecesLeft`) for Giveaway, on every path including `abandoned`. The default **bot chooser** is now
  `chooseBotMoveFor` (dispatches on the position's rules), still injectable through the same `chooseBotMove` option. Nothing else in the manager knows a rule: the commit funnel, clocks, grace/takeover/retake,
  all-gone, fast-forward, chat and retention are unchanged and are exercised on Giveaway rooms by the new script.
- **Matchmaker** (`fourPlayerMatchmaking.ts`): lobbies are keyed by **time control and variant** (`300|0|giveaway` vs `300|0|ffa`), so a Chess player and a Giveaway player can never be matched; `join` validates
  the variant (error ack `Unknown game mode.`); `startGame(seats, timeControl, label, variant)`; `lobbySize(tc, variant = 'ffa')`.
- **Handlers** (`fourPlayerHandlers.ts`): `four_join_queue` accepts an optional `variant` (validated by the shared wire validator, so an unknown value never reaches the matchmaker) and passes it on; the other eight
  events are untouched. An old client's payload (no `variant`) is a Chess join.

**`npm run test:fourplayerGiveaway`** (new, wired into `ci.yml` after the handlers step; **89 checks**, no server, stub io / fake sockets / Node fake timers):
1. a room has one variant and says so everywhere (match found ×4, spectate, rejoin, the list), Chess traffic unchanged, `createRoom` refuses five bad variants and creates nothing;
2. **the server enforces the mandatory capture itself**: a quiet move while a capture exists → `Illegal move.`, nothing published, seq unchanged; the same position in a Chess room accepts it;
3. every ending reaches `four_game_over` with the right reason, winners and `scores`: `outOfPieces`, `stuck`, `lastStanding` (by resignations, one off-turn, frozen seat's walls), the ply cap (ties shared),
   a **flag fall** (`actor: clock`, eliminates the mover, 16 walls stay), `abandoned` (scores `[16,16,16,16]`); exactly one `four_game_over` per player, the room gone, **no timer left behind**, a late rejoin gets the same result;
4. **the bots**: the default chooser is the dispatching one; **12 whole Giveaway games with three bots at mixed ELOs** (1 172 published states) with `console.error` spied — **no bot ever returned a fault or an
   illegal move**; every snapshot has no points and no castling rights; endings `outOfPieces` 11, `stuck` 1; a **takeover bot** on a position where its seat must capture plays the capture, and the retaking human's
   answer still says `giveaway`; a Chess room with the same default chooser plays a whole game (398 states) under Chess rules with no fault and `scores` still points;
5. the matchmaker: a Chess and a Giveaway player at the same time control sit in different lobbies, are told "1 queued, no timer", nothing starts however long they wait; each lobby's fill timer starts its own
   variant (passed to `startGame`); four Giveaway players start at once; unknown variants refused;
6. the real handlers on fake sockets: two Giveaway clients and two **old clients** (no `variant`) queue at the same time control and are matched into two different rooms announcing `giveaway` and `ffa`; the Giveaway
   room starts without castling rights and the Chess room with all of them; an unknown variant is refused by the validator with its own message and the socket is not queued; a seated socket can't queue again.

**Parity (`npm run test:fourplayer`, 47 → 53 checks).** The Giveaway section now also plays **bot games in lockstep** (8 games, 618 decisions at ELO 600 / 1200 / 3000, plus the dispatching chooser) and three
**constructed sweeps** where the heuristic's constants sit mid-decision (the last-piece capture over 4 900 decisions, the victim term over 6 000 — 71 % take the richer victim: not never, not always — the exposure term
over 3 200, and the "do not leave the next seat stuck" jump over 3 000): app engine and generated mirror choose **identically** every time. The Chess coverage numbers are unchanged (159 games, 41 395 plies).

**Mutation checks (copy-based, `mutate-gw2.cjs backend`).** 17 planted bugs in rooms / matchmaker / handlers against the new script: first pass **15 killed, 2 survived** — `lobbySize` defaulting to the wrong
variant (the first test had one player in each lobby, so it could not tell; now asymmetric → killed) and "queue entries forget their variant", which is **equivalent and documented inline** (the lobby, keyed by the variant,
is what `start`/`restore` read; the entry's copy is informational). **16/16 killable killed + 1 equivalent.** Mirrored bot: 8 mutants, **8/8 killed** (one needed a new constructed sweep — see above).

**Regression gate.** `test:fourplayerSync` 114, `test:fourplayer` 53, `test:fourplayerRooms` 220, `test:fourplayerBots` 160, `test:fourplayerMatchmaking` 74, `test:fourplayerHandlers` 61 — all unchanged and passing; `tsc`
clean; `sync:fourplayer --check` green (10 generated files). **The real-socket e2e (`test:fourplayerOnline`), run against a throwaway server on :3101 (stopped afterwards by PID), caught one assertion that is
now different: 198 checks pass, with the active-games listing check changed from `roomId,seats,timeControlLabel` to also allow `variant` (`"ffa"`) — an additive field, still no token / socket id / user id.** That is the only
change a Chess client can see on the wire: a `variant: "ffa"` key on `four_match_found`, the rejoin/spectate room state and the list rows.

**Existing tests edited in W2:** `test-fourplayer-sync.mjs` (manifest 8 → 9 files), `test-fourplayer-online.mjs` (the listing key set above). Nothing was relaxed beyond the new field. `fourplayer-test-kit.mjs`
gained an optional `variant` option for `newGame`.

**Known limits / next.** No Giveaway real-socket scenarios yet (W4: forced capture refused over a socket, last-piece win, stuck win, lobbies never mixing, the nightly fuzz section). The "new client Giveaway + old
server" row of the compatibility matrix is a client behaviour (W3). Deploy order stays: backend first, then the app.

## 17. 4 Player Giveaway (server side) — what W3 changed here (workstream W3)

W3 is the app's screens (frontend `TESTING.md` §15); **no server behaviour changed**. The one thing that touched this repo: `FourVariant` (`'ffa' | 'giveaway'`) moved from the wire file into the engine's
`state.ts` (next to `rulesFor`, which uses it) and `fourPlayerWire.ts` now re-exports it (`export type { FourVariant }`), so the app's local screens can use the type without importing the wire. Both files are GENERATED
mirrors: `npm run sync:fourplayer` regenerated them (`--check` green, 10 generated files) and nothing else in `src/` changed. The type-only move is invisible at runtime; the parity script's wire-validator battery and
every other four-player script pass unchanged: `test:fourplayerSync` 114, `test:fourplayer` 53, `test:fourplayerRooms` 220, `test:fourplayerBots` 160, `test:fourplayerMatchmaking` 74, `test:fourplayerHandlers` 61,
`test:fourplayerGiveaway` 89; `tsc` clean. No Giveaway real-socket scenarios yet (W4).

## 18. 4 Player Giveaway (server side) — real sockets: the e2e scenarios and the nightly fuzz (workstream W4)

Spec: the app repo's `FOUR_PLAYER_GIVEAWAY_SPEC.md` §9–§10. W4 adds no server behaviour: it proves, over REAL socket.io connections, what the in-process tests (§16) proved on stubs. Changes: `scripts/test-fourplayer-online.mjs` (7 new
scenarios), `scripts/nightly-fuzz-online.mjs` (a 4 Player Giveaway section), `ci.yml` (the e2e step label/comment) and `nightly.yml` (the new argument). One comment-only edit in `fourPlayerMatchmaking.ts` (an equivalent-mutant note).

**`npm run test:fourplayerOnline` — 198 → 287 checks.** The Chess scenarios 1–9 are untouched (apart from the listing key set, W2); scenarios 10–16 are new and use FOUR real clients per room, each reading its snapshots with the Giveaway rules:
10. four sockets queue with `variant: "giveaway"` → one room, every `four_match_found` names `giveaway`, the four starting snapshots are byte-identical and equal the Giveaway start (castling `0`, scores `0,0,0,0`); the listing row and a spectator's state say `giveaway`;
11. **a quiet move while a capture is mandatory is refused** (`Illegal move.`, nothing published to anyone, seq unchanged), then a capture is accepted and exactly one piece leaves the board — reached by playing random legal moves through the sockets until the seat on move must capture;
12. **a whole natural game** with a spectator: identical `four_game_over` to all four seats and the spectator, the result equal to the one inside its final snapshot, `scores` = pieces left, the Giveaway rule it names checked against the final position (outOfPieces: the winner has none left; stuck: the seat on move has pieces and no legal move; lastStanding; cap = the fewest pieces), `four_state` seqs 1..N with no gap, **all four players holding the byte-identical snapshot at every one of the 127 seqs** (in the first run), and a late rejoin answering the same result;
13. resignations: a seat resigning off-turn is **frozen** (never a walking king), its 16 pieces stay as walls, it can no longer move, and the third resignation ends the game `lastStanding` with scores `[16,16,16,16]`;
14. **takeover over real sockets on a forced capture**: the seat on move (which must capture) drops, the grace passes, the bot takes the seat (keeping the name), and its very next move is a **capture** that the app engine lists as legal; the human then retakes the seat by token and the answer names the variant;
15. a Giveaway and a Chess room live at once: the listing tags them `giveaway` / `ffa`, spectating each returns its own start position, and each ends with its own kind of `scores` (pieces vs points);
16. **lobbies never mix**: three Chess players (one with an explicit `"ffa"`, two as an older client would) and one Giveaway player at the same time control — four humans waiting, **no game starts**, each side is told its own count; a fourth Chess player starts the Chess room without the Giveaway player; five malformed variants (`"bughouse"`, `"Giveaway"`, `""`, `null`, `3`) are refused over the wire with `Unknown game mode.`.
Run 3 times with different `FOUR_E2E_SEED`s: 287 checks each, no flake (scenario 12's moves are paced under the server's 10-moves-per-second limit).
**What a socket cannot force:** the positions that end a game by `outOfPieces` or `stuck` (and the cap) need hand-built positions, which the real server has no hook for (and must not). Those are pinned in-process (§16: the scripted games, `test-fourplayer-giveaway.mjs`) and in the engine's property test; over sockets they are exercised only when a random game happens to end that way (scenario 12 and the fuzz check whichever it is).

**Nightly fuzz (`nightly-fuzz-online.mjs`, new 7th argument `[fourPlayerGiveawayGames]`, defaults to the 4 Player Chess count; `nightly.yml` now runs `200 80 200 200 200 40 40`).** `playFourPlayerGame(game, variant)` is the Chess driver parametrised: the clients read snapshots with the Giveaway rules from the
**app's own engine** (independent of the server's mirror), join with `variant: "giveaway"` as the app does, and check, per game: byte-identical snapshots at every seq, contiguous seqs, every client-computed legal move accepted, illegal / out-of-turn moves refused with the room untouched, **plus a quiet move while a capture is mandatory refused**,
`four_match_found` and the rejoin answer naming the variant, resignations, random disconnects with a bot takeover and a retake, and at the end the `four_game_over` agreeing across seats, with the app engine's reading of the final position (reason, winners, `scores` = pieces left) and with the Giveaway rule it names (outOfPieces / stuck / lastStanding / cap), and a late rejoin returning the result.
First runs against a throwaway server: 8 games at 80 plies (624 plies, 426 illegal / out-of-turn / quiet-while-capture-mandatory moves refused, 3 rejoin cycles, 5 takeovers, 17 resignations, 3 natural ends) and 8 games at 400 plies (901 plies, all 8 ended by the engine itself): **0 issues**. The 4 Player Chess section is unchanged in behaviour (6 games, 0 issues).
**A bug the fuzz found — in the harness, not the server:** the first long Giveaway run reported 59 `implausible-clocks`: the check capped a clock at 300 s + 60 s, but with the 2 s increment a seat that has moved ~34 times legitimately holds 368 s (Chess games were capped at 80 plies and never got there). The ceiling is now initial + increment × states so far; the fix is in the fuzz, the server was right.

**Mutation checks (copy-based; each mutant runs a SPAWNED server from a mutated copy of `backend/` on its own port — the script owns the process and stops it by pid — against the real-socket e2e).** 12 planted server bugs: the start position ignoring the variant, `four_match_found` / the listing / the spectate-and-rejoin room state carrying no variant, game-over `scores` as points, the lobby key ignoring the variant, the variant not validated, the handler dropping the variant, the capture not mandatory, a resigned seat walking as a dead king,
the last-piece win missing, last-standing at two seats. **11 killed, 1 survived — and the survivor is equivalent at socket level and documented inline** (`matchmaker: the variant is not validated`: over a socket the handler's shared validator refuses an unknown variant before the matchmaker is reached; it is killed in-process by §16's direct join). One caveat on "the capture is not mandatory": the e2e's own clients use the server's mirror, so that mutant is killed by the scenario not being able to reach a must-capture position
at all; the nightly fuzz (independent app-engine clients) kills it by `server-ACCEPTED-quiet-move-while-capture-mandatory` — see next. **Fuzz mutation checks** (a mutated server, the fuzz's Giveaway section against it): 7 bugs; the capture filter (18 issues), points-as-scores (12), the missing variant on match-found (6) and on rejoin (3), the missing last-piece win (6) are killed; **last standing at two seats** survived at 400 plies (those games all end naturally) and is killed at the CI setting of 80 plies, where games end by resignation (`giveaway-lastStanding-with-several-seats-left`); the cap-winner mutant cannot be reached (a game never lasts 1000 plies) and is covered by the engine's tests and the parity script.

**CI / nightly.** `ci.yml`: the existing e2e step (the same script, now holding the Giveaway scenarios; it already starts the dev server with `FOUR_GRACE_MS`); `nightly.yml`: the fuzz invocation gains `40` Giveaway games (about 4 more minutes). The in-process `test:fourplayerGiveaway` step was added in W2.
The throwaway servers used for these runs (ports 3101-3103) were started by this session and stopped by pid after their process chains were checked; nothing on the usual ports was touched.

## 19. 4 Player Giveaway (server side) — close-out (workstream W5)

No server behaviour or script changed in W5. What was done here: every workstream's mutation set re-run on the final code (results in the roll-up at the top; the raw per-mutant lists are the harness outputs of the session, the equivalent ones are named in the source), the full set of four-player scripts and `sync:fourplayer --check`
re-run green, and the online browser pass in the app repo (frontend §17) was driven against the owner's own dev backend with a scripted unauthenticated guest socket as the second human. That pass found one app-side wording gap (the online Resign dialog) and nothing on the server.
The throwaway servers used by the mutation harnesses (ports 3101-3103) were started by the harnesses, owned by pid, and none is left running.

## 20. CI frontend pairing is explicit (`paired/<x>`), never by coincidence of names

**What it does now.** The first step of `ci.yml` ("Pick the frontend ref") decides which EM-Chess ref the backend CI checks out (the backend's tests import the app's engine and the mirror check compares against it). The rule:

| Backend branch (`github.head_ref` / `github.ref_name`) | EM-Chess has the same name? | Frontend ref used |
|---|---|---|
| `paired/<x>` | yes | `paired/<x>` |
| `paired/<x>` | no | the default branch |
| anything else (`main`, `fourPlayerGiveaway`, `workflow-yaml-precheck`, ...) | yes or no | the default branch (a same-named frontend branch is ignored on purpose) |

The nightly always uses the default branch (unchanged). The frontend CI never checks out the backend.

**Why.** It used to pair on ANY same-named branch. Two unrelated tooling branches that both happened to be called `workflow-yaml-precheck` made PR #6 test against a frontend branch that predated the Giveaway engine, and the mirror check failed for a reason that had nothing to do with the change. Opting in by a name prefix is visible in both repos, behaves the same on `push` and `pull_request` runs (a commit-message or PR-body tag would not: the PR body exists only on one of them), and cannot happen by accident.

**How to use it.** A feature that needs unmerged code in BOTH repos: name the branch `paired/<x>` in both, push the frontend first, then the backend. Merge the frontend PR first and delete its `paired/<x>` branch afterwards: a stale paired branch that predates the code now on the default branch would keep being used for as long as it exists. The step prints its decision and writes it as a notice annotation ("Frontend ref" / "Frontend checkout", visible on the run page and through the API without a login).

**How it was checked.** The step's script, extracted from the workflow, was run locally against a fake `git ls-remote` for eight cases (paired with a twin, paired without one, an unprefixed same-named branch, `main`, a bare `paired/`, a name with a space, `xpaired/x`, and a name containing `$(touch pwned)` to show the name is never executed): all as expected. Then a throwaway pair of branches in both repos ran the real CI (see the commit message of this change for the run ids); the throwaway branches were deleted afterwards.

## 21. Spell Chess (server side) — design, decisions and known limits

Branch pair `paired/spell-chess`; the app's half is the frontend `TESTING.md` §18 (rules, UI, browser checks). The server is the only authority: the cast and the move arrive together in `make_move { from, to, promotion?, spell? }`.

**How a turn is validated (`RoomManager.applyMove`).** (1) The cast, if any, is checked against the room's own `SpellChessState` first: an unknown `type` is "Invalid spell cast.", Freeze needs a center and a charge off cooldown, Jump needs an occupied square and a charge off cooldown ("Freeze/Jump is not available right now.") —
a bad cast refuses the WHOLE turn before the room is touched. The client sends only `{ type, center | square }`; the server recomputes the 3x3 zone itself and never trusts the client's `squares`. (2) `spellTurnContext(room.spellState, mover, cast)` gives the frozen squares (read from the state BEFORE the cast), the jump square (AFTER it) and the zone cast
this turn, and the check waiver is derived from that zone. (3) The move is tried on a SCRATCH `RoomChessEngine` built with those options; a refusal is "Invalid move." and nothing changed. (4) On success the room adopts the scratch engine and `afterSpellChessMove(stateAfterCast, mover)`. A king capture via a Jump is checked
BEFORE `isGameOver()` (the kingless position would otherwise be read as a stalemate draw) and ends the game with reason `spellChess`. Every payload that shows a position carries the whole `spellState` (the move ack, `opponent_move` with the `spell`, rejoin, spectate, `match_found`); the PGN gets `{F@e4}` / `{J@d5}` comments and a `Spell` variant tag.
Mutually exclusive with every other variant: `conflictingVariantError` refuses it combined with another flag, and the matchmaker's exact-match predicate never pairs a Spell seeker with another kind of seeker.

**Tests.** `scripts/test-spell.mjs` (27 checks, in-process with a stub socket server, wired into CI as `npm run test:spell`): the NO-DRIFT layer (the shared rules block is byte-identical to the app's), THE AUTHORITY (frozen pieces, castling with a frozen rook, the check waiver, the turn-context trap) and PARITY (the server and the app engine agree ply by ply over seeded random games).
`scripts/test-multiplayer.mjs` (real sockets; the Spell scenario is 38 checks, the whole script 224): queue isolation and the "cannot be combined" refusals, a challenge carrying the variant, bad casts refused for the whole turn, Freeze with its zone (frozen pieces refused, one-reply lifetime, cooldown), Jump (charge spent, cooldown), the move
ack / opponent move / rejoin / spectate answers carrying the spell state and the casts, and the Spell-only ending: `1.e4 a6 2.Qh5 a5 3.Qxe8` with a Jump over f7 captures the king (reason `spellChess`). **`npm run spell-opponent`** (`scripts/spell-opponent.mjs`, same modes as `duck-opponent`) is a dev-only guest that plays random LEGAL Spell turns with the app's own engine
(`chooseSpellChessBotCast` plus random extra casts, `spellTurnContext`, `getSpellChessLegalMoves`); two of them played a full game against each other on a throwaway server (checkmate, no refusal, casts all along). Not in CI.

**Mutation check (CHECKLIST §2), on a copy; each mutant runs the in-process script and then the real-socket e2e against a server SPAWNED from the mutated copy.** 22 planted server bugs: a Freeze / Jump cast accepted without a charge or cooldown, a Jump on an empty square, an unknown cast type ignored, the frozen squares read after the cast, the check waiver never active,
the spell state not advanced, the cast / spell state missing from the opponent's move, the ack, the rejoin answer and the spectate answer, a king capture that does not end the game, a wrong starting spell state, Spell combinable with another variant, a challenge forgetting the variant (creator side), Spell seekers paired with classic seekers, and four engine bugs
(a frozen piece moves, castling with a frozen rook, no Jump captures, the waiver ignored). **21 killed (7 by the in-process script, 14 by the e2e), 1 equivalent, documented inline** (`socketHandlers.ts`: the challenge JOINER's `isSpellChess` is never read, because `pairAndCreateRoom` takes every flag from the first entry). The first pass left four more survivors,
all real gaps, closed before this count: Jump availability (no test cast Jump twice), the rejoin answer's and the spectate answer's spell state (no test read them), and the king capture (it had no real-socket ending). Two of the 22 first had patterns that matched nothing (they were rewritten, not counted as kills).

**Known limits.** The nightly fuzz has no Spell section (the in-process parity over seeded random games and the e2e scenario cover the rules and the protocol; a Spell fuzz would need cast generation in the fuzz's clients - the dev opponent has it); Spell Chess is excluded from Tournaments and its games are not rated.
## 22. Horde (server side) — design, decisions and known limits

The rules are in `src/game/horde.ts` (a verbatim mirror of the mobile app's rules block, guarded by `test-horde.mjs`'s no-drift
check) on top of `RoomChessEngine`'s opt-in `horde` option. The mobile app's `src/logic/horde.ts` header has the full rules
(chess.com: 36 White pawns, no White king; White wins by checkmate, Black by capturing everything; stalemate is a draw).

**Much less custom than Giveaway/Atomic/Duck Chess.** chess.js (loaded with skipValidation, which `horde` implies) already
tolerates a missing White king and plays Black's legal moves, checkmate and stalemate correctly. The server adds exactly:
- the **rank-1 double step** (rank 1 -> 3), the one move chess.js cannot generate (it already does rank 2 -> 4), applied through
  chess.js's unvalidated `_makeMove` with its BIG_PAWN flag;
- overrides of the two things chess.js gets wrong: `isInsufficientMaterial` (it calls "Black king + a lone White bishop" a
  draw), and a White side with no pieces left ("stalemate" to chess.js, but Black's WIN) — `RoomManager.applyMove` checks
  `getHordeWinnerFromFen` BEFORE asking the engine whether the game is over, and the game ends with reason `horde`.

**Decisions worth knowing**
- **En passant after a rank-1 double step is allowed** (`HORDE_FIRST_RANK_DOUBLE_STEP_ALLOWS_EN_PASSANT`, shared block). chess.com
  says only "en passant captures are allowed"; Lichess (and the chessops library the mobile tests use as an oracle) forbids
  it for this one case. Flip the constant in BOTH copies to follow Lichess.
- Black keeps its castling rights (the start FEN is `... w kq - 0 1`); White has none to lose.
- No threefold repetition (same as every non-Atomic mode); the fifty-move rule is read from the FEN's halfmove clock.
- Wire format: `isHorde` on `join_queue`/`create_challenge`/`match_found`/rejoin/spectate state, `horde` as a `game_over`
  reason. Horde cannot combine with any other variant (rejected on `join_queue`/`create_challenge`); tournaments and Setup Chess
  never create Horde rooms. Saved PGNs get `[Variant "Horde"]` plus the SetUp/FEN headers (the start is not standard).

**How it is tested:** see §1 (`test:horde`, the Horde block of `test-multiplayer.mjs` — a real socket game from the 36-pawn
start to a resignation) and §2 (nightly logic parity — at most 400 games, since Horde games are long — and online fuzz with
illegal-move probes, checking every `game_over` against the mobile verdict).

**Known limits**
- The socket test plays only a short game; the endings (mate, capture-everything, stalemate) are covered through
  `RoomManager` with a stub socket server in `test-horde.mjs` and by the nightly online fuzz, not by a scripted socket game.

**Mutation check on the merged code (CHECKLIST §2; on a copy; each mutant runs `test-horde.mjs` and then the real-socket e2e against a server SPAWNED from the mutated copy).** 12 server bugs: a Horde room starting from the standard position, Black not winning when White has no pieces, the `isHorde` flag missing from the rejoin and from the spectate answer,
Horde combinable with another variant, Horde seekers paired with classic seekers, the first-rank double step not applied, an empty horde not game over, insufficient material drawing a Horde game, the fifty-move rule dropped, and the double step working for any piece or for Black. **First pass 6 killed, 6 survived — all real gaps** (no engine-level test of the empty horde with Black to move,
of the fifty-move rule or of the pawn-only / White-only double step, and nothing read `isHorde` in the rejoin and spectate answers). Closed by section 2b of `test-horde.mjs` and the Horde e2e scenario: **12/12 killed (8 by the in-process script, 4 by the e2e), 0 equivalents.**

## 23. Crazyhouse (server side) — design, decisions and known limits

The rules are in `src/game/crazyhouse.ts` (a verbatim mirror of the mobile app's rules block, guarded by `test-crazyhouse.mjs`'s no-drift
check) on top of `RoomChessEngine`'s opt-in `crazyhouse` option. The mobile app's `src/logic/crazyhouse.ts` header has the full rules and the
promoted-piece tracking (chess.com: captured pieces change colour into the capturer's reserve; a turn is one move OR one drop; a captured
promoted piece is banked as a pawn; drops may give mate; notation `N@f3`).

**What the server adds on top of chess.js** (which stays authoritative for every ordinary move, castling, en passant and promotion):
- `drop(piece, square)`: legality from the shared geometry (`legalDropSquares`: reserve has the piece, empty square, no pawn on rank 1/8,
  and — in check — only a block of a single sliding check), then the FEN is edited (piece placed, turn flipped, en passant cleared,
  halfmove clock reset, fullmove advanced) and chess.js reloaded. Castling rights are flags chess.js keeps, so a re-dropped rook does
  not restore them.
- The **reserve + promoted-squares state lives INSIDE `room.engine`** and is updated by every `move()`/`drop()` (so the server needs no
  second copy to keep in sync, unlike Duck Chess's `room.duckSquare`); `getCrazyhouseState()` exposes it for the wire.
- `getStatus()`/`isGameOver()` overrides: checkmate/stalemate only when the side also has no legal drop; chess.js's insufficient-material
  draw is never used; the fifty-move rule stays. Because of this, **`RoomManager.applyMove` needs no Crazyhouse-specific end-of-game
  branch**: the generic `isGameOver()`/`getStatus()` path is already right (and no new `GameOverReason` exists).

**Wire format.** `make_move` carries `drop` (a reserve piece type; `from` and `to` are both the target square). The server validates it at
the door (must be one of the five reserve types, in a Crazyhouse room, with a target square) and then by the engine. `opponent_move` /
`spectator_move` carry `drop` and the full `crazyhouse` state; the mover's ack carries the state too; `rejoin_game` and `spectate_game`
carry the state plus `drop` on each move-list entry. `isCrazyhouse` is on `join_queue`/`create_challenge`/`match_found`/rejoin. It cannot be
combined with any other variant (`conflictingVariantError`), and tournaments and Setup Chess never create Crazyhouse rooms.

**How it is tested:** `test:crazyhouse` (§1), the Crazyhouse block of `test-multiplayer.mjs` (a real socket game: pairing is separate from classic,
combining flags is rejected, a capture's state reaches the opponent, an illegal drop is refused, a legal drop is acked and pushed with the
state, resignation), and the nightly logic parity (≤100 games) and online fuzz (illegal move AND illegal drop probes, every ack and
`opponent_move` compared with the mobile engine's position and state, every `game_over` with its verdict).

**Mutation testing (46 mutants over the shared block, the server engine and `RoomManager`)**: 35 were killed on the first run; the rest
exposed genuine gaps in the authority tests, all closed (a flipped pawn-check direction, a queen not checking along a diagonal, one
wrong knight step, a stale promoted mark, any captured piece banked as a pawn, castling not carrying a promoted rook, shared clone
arrays, the fifty-move rule, the move ack omitting the state, the PGN variant tag). Seven survivors are equivalent: a double check is
excluded twice (`crazyhouseCheckInfo` and `legalDropSquares`), a king can never be banked, an en passant victim is a pawn and never
marked, chess.js's `put()` already clears the en passant square, and `RoomManager`'s door check on `drop` duplicates what
`legalDropSquares` and `put()` refuse anyway (kept as defence in depth). Shared-block mutants are applied to BOTH copies so the
no-drift check cannot be what kills them.

**Known limits**
- The socket test plays a short game; the endings (mate by drop, answerable mate, stalemate with a droppable piece) are covered through
  `RoomManager` with a stub socket server in `test-crazyhouse.mjs` and by the nightly online fuzz, not by a scripted socket game.
- No threefold repetition (as in every non-Atomic mode); the fifty-move rule is read from the FEN's halfmove clock.

**Mutation check on the merged code (CHECKLIST §2; on a copy; each mutant runs `test-crazyhouse.mjs` and then the real-socket e2e against a server SPAWNED from the mutated copy).** 17 server bugs: a drop accepted outside Crazyhouse or with a junk piece type, a drop played as an ordinary move, the opponent not told about the drop and the reserves, the rejoin answer without the reserves, Crazyhouse combinable with another variant, Crazyhouse seekers
paired with classic seekers, seven engine bugs (a drop with an empty reserve, a drop that does not hand the turn over / keeps the halfmove clock / is not spent from the reserve, a mate declared although a drop could answer it, no fifty-move rule, no check marker in the drop notation) and three in the server's twin of the shared rules block (killed by the no-drift check, which is its job).
**First pass 15 killed, 2 survived: 1 real gap, 1 equivalent.** The gap: nothing refused a `drop` in the payload of a classic room when from->to happened to be a legal ordinary move (the move would have been played and the drop ignored); closed in section 2 of `test-crazyhouse.mjs` (78 checks now). The equivalent is documented inline in `rooms.ts`: the `RESERVE_PIECE_TYPES` test is defence in depth, since `legalDropSquares`
already answers [] for a piece type the reserve has no slot for. **16 killed (14 in-process, 3 of them by the no-drift check; 2 by the e2e), 1 equivalent.**

## 24. Fog of War castling has no check conditions (nightly #18 / backend issue #12)

Full spec, the audit table, the bot and the information-leak audit live in the frontend repo's TESTING.md §22; this is the server's half.

- **The rule** (chess.com): in Fog of War the king "can castle while in check, and can castle through, or into check". A castle needs only the castling right on that side, king on e1/e8, rook on its corner, the squares between empty. Nothing about attacks. Chess960 + Fog of War is not combinable (`conflictingVariantError`), so there is nothing to specify for it.
- **What was wrong.** `RoomChessEngine.movePseudoLegal` is chess.js's `_moves({ legal: false })`, which keeps its castling check conditions. The server sees the TRUE board, the client only its fog, so a castle the client offered (nothing attacks the king in its view) was answered "Invalid move." whenever a piece the player could not see attacked the king or a square it crosses — nightly #18, game 171, ply 42 (hidden bishop b4 against e1). The refusal itself leaked "a hidden piece attacks your king".
- **The fix.** `addUnrestrictedCastles` in `RoomChessEngine.ts` (byte-identical to `ChessEngine.ts` in the app, `// BEGIN/END unrestricted-castles`), used by `generateRaw` for Duck Chess (plus the duck's obstruction) and for the plain pseudo-legal path = Fog of War. Spell Chess keeps chess.js's castling (its freeze-escape move uses the same API); Giveaway has none. `rooms.ts` is unchanged: it delegates to `movePseudoLegal`.
- **Tests.** `npm run test:fogOfWarCastling` (61 checks, in CI's Fog of War step): no-drift, out of / through / into check on both engines and both colours, everything that still forbids a castle, the variants that must not change, game 171 through `RoomManager.applyMove`, parity over ~4000 random castling-rich positions, and a strict property — for ~6000 random true positions every move the player's own redacted view offers is accepted except a quiet pawn push (0 other refusals in ~236k moves; ~3800 of them castles the ordinary rule forbids). `test-multiplayer.mjs` §13b: two real-socket games (O-O through a check from a hidden bishop on a6; O-O-O out of a check from a hidden bishop on b4).
- **The nightly stays strict.** `nightly-fuzz-online.mjs` still accepts exactly one refusal in Fog of War, the blind quiet pawn push (§5), and now picks a castle half the time one is available; a refused castle is its own failing kind, `server-refused-legal-fow-castle`. Do not whitelist it: it is the §24 bug.
- **Mutation** (copy-based): 15 server mutants (check condition back, Spell Chess let in, one wing, rights/rook/between/b-file/king ignored, wrong rank, duplicate, wrong flag, duck obstruction dropped, drift, `rooms.ts` using the ordinary `move()`) — all killed; the headline ones (check condition back, ordinary `move()`) are killed by the real-socket e2e alone as well.
- **Found next to it and fixed in §25:** the SAN returned for a Fog of War move carried chess.js's `+`/`#` computed on the true board (a discovered check by a hidden piece notified the victim).

## 25. Fog of War never announces a check (the "Nc3+" leak)

Full spec, the audit table and the sound/haptic finding live in the frontend repo's TESTING.md §23; this is the server's half.

- **What was wrong.** `RoomChessEngine.movePseudoLegal` returned chess.js's SAN, whose `+`/`#` is computed on the TRUE board. The mover's ack, the opponent's `opponent_move` and a rejoining player's history all carried it, so a discovered check by a piece the victim cannot see arrived as `Nc3+` (found while auditing the castling fix: initial FEN `4k3/6b1/8/8/4N3/8/8/4R1K1`, Ne4-c3).
- **The fix.** `fogOfWarNotation.ts` (byte-identical to the app's `src/logic/fogOfWarNotation.ts`): `movePseudoLegal` on the plain pseudo-legal path (= Fog of War; Spell Chess keeps its real notation, Duck/Giveaway already strip) returns `san` without the marker and the real text as `trueSan`. `room.moves` keeps `trueSan`; `rooms.ts` hands the real notation ONLY to spectators (`spectator_move`, the `spectate_game` state — through `withTrueNotation`, which also removes the field from the wire) and to the finished game's saved PGN. Everything addressed to a player (ack, `opponent_move`, `rejoin_game` history) reads `san`.
- **Tests.** `npm run test:fogOfWarNotation` (35 checks, in CI's Fog of War step): no-drift, engine parity over 150 random games, the exact repro through `RoomManager.applyMove` (ack / Black / spectator / late spectator / both rejoins / PGN call site), a property over 250 random games with a spectator and mid-game rejoins (no payload addressed to a player ever carries a marker or a `trueSan`; spectators received thousands, so it is not vacuous), and the pawn-capture probe (point (a): same refusal text and shape as any malformed move, and the app's generator never offers it). `test-multiplayer.mjs` §13c: real sockets, `1.e4 d6 2.Bb5+`.
- **The nightly stays strict.** In the Fog of War loop any `+`/`#` in an ack or `opponent_move` (or a `trueSan` field) is the failing kind `fow-check-notation-leak`. Against a server with the old behaviour, 40 games gave 580 such issues and exit code 1. Never whitelist it.
- **Mutation** (copies): 12 server mutants (suffix back, Spell Chess stripped, `+`-only helper, drift, opponent / ack sent the real notation, spectators sent the stripped one, spectate state / PGN not restored, `trueSan` left on the wire, rejoin history real) — all killed; four of them by the real-socket e2e alone.

## 26. Threefold repetition — one rule for every two-player mode

Full spec (the per-mode definition of a position, the Fog of War decision, Undo, ratings) is the frontend repo's TESTING.md §24; this is the server's half.

- **What changed.** Before, only Atomic (an FEN list) and the classic family (chess.js on the live engine, reason `'draw'`) ended on a repetition; Spell, Duck, Horde, Crazyhouse and Fog of War never did. Now `rooms.ts` keeps `room.repetitionKeys` for EVERY mode — the key of the starting position and of the position after every move, built with `repetition.ts` (byte-identical to the app's) plus the variant state (`repetitionExtraOf`: Three-Check counters, Crazyhouse pockets + promoted squares, the duck, the Spell state; Fog of War keys the TRUE position). After a move that did not already end the game decisively, `isThreefoldRepetition` ends it with reason `'repetition'` (a draw, no winner) — checked *before* chess.js's `isGameOver()` in each branch, so the reason is not the generic `'draw'`. The list lives in the room, so a player's rejoin changes nothing.
- **Tests.** `npm run test:repetition` (86 checks, in CI): no-drift, every mode through `RoomManager.applyMove` (third occurrence at ply 8 — ply 9 for Duck Chess — and not before), look-alikes (lost castling rights, a moving duck, a cast spell), rejoin mid-repetition, and ply-by-ply parity with the app's `historyRepetitionKeys` including ~240 random repetition-prone games. `test-multiplayer.mjs` §13d: real sockets (Classic with reconnects between the second and third occurrence, Fog of War, Crazyhouse). Nightly online fuzz: a section plays the shuffle over real sockets in 9 modes (`repetition-not-declared` / `repetition-too-early` fail the run; against a server without Fog of War's repetition it reported 2 issues and exit 1), and the Atomic section's expectation now uses the shared key.
- **Mutation** (copy-based): 20 server mutants (a branch that never checks, the position not recorded, the start position not recorded, each variant's state left out of the key, reported as `'draw'`, won by the mover, Fog of War keyed on the redacted view, drift, castling / en passant / threshold changes) — all killed; three headline ones by the e2e alone.
- **Compatibility.** `GameOverReason` gains `'repetition'`; an older client has no text for it (the app's `describeEndReason` handles it from this release on).

## 27. Rejoin after an app restart — what the server guarantees (no server change)

The app now remembers the online game it is in (frontend TESTING.md §25) and rejoins it after a reload / kill. The server needed **no change**: `rejoin_game` (2 players) and `four_rejoin` (4 Player) are keyed by room id + token, never by socket, so a brand-new connection holding the token takes the seat back; the token is not single-use; the grace stays 45 s (`ABANDONMENT_GRACE_MS` / `FOUR_TAKEOVER_GRACE_MS`) and a finished game's result is kept 5 minutes (`FINISHED_RETENTION_MS`) — which is why the app's window is 6 minutes.

`npm run test:rejoinPersist` (`scripts/test-rejoin-persist.mjs`, in CI after the 4 Player e2e; needs the `FOUR_GRACE_MS` dev server) pins it with real sockets and a **real new OS process** as the restarted app (`scripts/rejoin-client-process.mjs`: it has only the saved record, read with the app's own `parseActiveGame`):
- Classic: live position, 3-ply move list and clocks come back; the opponent gets `opponent_disconnected` then `opponent_reconnected`, never a `game_over`; the process hears the opponent's next move and can make its own; a second restart works; a forged token is refused (and told nothing about a finished game); a result that arrived while the app was away is returned as `finished` (resignation, won by the right side).
- Variant state: Crazyhouse pocket, Duck square, Spell charges + pending freeze, Fog of War exactly the redacted view (back ranks in fog).
- 4 Player Chess and 4 Player Giveaway: `four_rejoin` returns the seat with the room's current snapshot, the seat is human again, no bot ever took it; a forged token is refused.
- Secrecy: nothing the opponent, a spectator or another seat heard contains anybody's token.

Mutation (copy-based, e2e): 15 server mutants (forged token accepted, the new socket not registered, the opponent not told / told the token on drop or return, Fog of War rejoin returning the true board, Crazyhouse / Duck / Spell state or the move list dropped from the answer, the finished answer for any token / never, the 4 Player seat for any token) — all killed.

**Together with threefold repetition (§26).** The position list lives in the room, not in a socket, so it survives a restart: `test:rejoinPersist` scenario 3b plays 6 plies of the Nf3 Nf6 Ng1 Ng8 shuffle (the start position has occurred twice), kills White's app, restarts it as a new process that plays ply 7 itself, and Black's ply 8 ends the game by `'repetition'` - in Classic, Fog of War and Crazyhouse; both the opponent and the restarted process are told. Mutation: a rejoin that forgets the earlier positions, and a server that never declares the repetition, are both killed.

## 28. Test accounts clean up after themselves

**The problem.** `scripts/test-tournament.mjs` registers real accounts through `POST /auth/register` (about 10 per run, `<name>.<uuid8>@test.local`) and never removed them, so a developer's local Postgres collected ~570 of them plus their cascaded games, tournaments and participations (578 users / 208 tournaments before a manual cleanup, 7 users / 1 tournament after). It is the only script in the repo that registers accounts: every other script uses guests or in-process rooms (checked by grepping for `auth/register` and `prisma.user`).

**The fix.** `scripts/lib/test-user-cleanup.mjs`: the script records the id of every account it registers (`users.track`) and `main()` deletes exactly those ids in a `finally` - on success and on failure (cascades remove their games, the tournaments they created, participations and puzzle progress). Guards: **by recorded id only** (never an email pattern, so a developer's own `@test.local` account is safe); **only when the database is local** (localhost / 127.0.0.1 / ::1 - the dev DB and the CI service container; Neon / Render / anything else is left alone and the skip is announced); the URL is `DATABASE_URL` from the environment **or, when nothing is exported, the one in `backend/.env`** (a plain `node scripts/test-tournament.mjs` exports nothing - the first version read only the environment and silently skipped the cleanup for exactly that case; found when a stray run left an account), and that same URL is the one connected to; nothing is opened when nobody registered; a failing cleanup logs and never hides the test's own error; and an account that survives its own cleanup fails the test (so CI proves the cleanup against a real database on every run).

**Tests.** `npm run test:userCleanup` (38 checks, no server / database: a fake Prisma) - local vs remote URLs, env vs `.env` resolution, exact ids, the bystander untouched, no connection when nothing was registered, remote / unset URL skipped and announced, failures swallowed, a row that survives the cleanup is counted, and a scan that `test-tournament.mjs` cleans up in a `finally` with no early `process.exit`. **Mutation** (copy of `scripts/`): 20 mutants (the local-host guard, id-vs-pattern delete, `.env` fallback, finally, survivor check, connection URL, early exit) - all killed after two tests were added for the first survivors. Verified by hand on the real local database: a normal run (nothing exported) created 11 accounts and left 0 (users 7 -> 7, tournaments and games unchanged); a copy of the script forced to throw mid-run created 8 and left 0 and still exited 1 with its own error. Note the server's register limiter (20 per 15 minutes per IP) allows about one full run per window against a long-running dev server.

## 29. Chaturaji W0 - the regenerated 4-seat mirror (a refactor: no behaviour change)

The mobile app's 4-seat engine now reads its board and four rule options from the state's rules (frontend TESTING.md §28, CHATURAJI_SPEC.md §8 option G). The backend copy is **generated, never edited**: `npm run sync:fourplayer` rewrote the five mirrored files that changed (`board.ts`, `state.ts`, `moves.ts`, `elimination.ts`, `bot.ts`; `premove.ts` is client-only) and `--check` is in sync (10 generated files). Branch `paired/chaturaji` in both repos.

**One test script changed by hand: `scripts/test-fourplayer.mjs`** (the app-vs-mirror parity script). Its "public surface is the same" section deep-compared every exported constant, which cannot work for the new `Geometry` objects (tables *and* closures: two copies of the same source never have identical function objects). It now compares a geometry's tables deep-equal and each closure by what it **returns** over the whole board (every square: file, rank, name, parse, forward coordinate, one / two steps forward, pawn capture squares for all four seats; `isPlayable` over the board and its margin; `toDisplay` / `fromDisplay` for all four views), for `CROSS14` and every entry of `GEOMETRIES`.

**Results (all green, on the regenerated mirror):** `tsc` clean; `sync:fourplayer --check` in sync; `test:fourplayerSync` 114; `test:fourplayer` (parity: seeded FFA and Giveaway games in lockstep, app engine vs mirror, incl. bots) 53 checks over 159 games / 41,395 plies + 54 Giveaway games / 3,714 plies; `test:fourplayerRooms` 220; `test:fourplayerBots` 160; `test:fourplayerMatchmaking` 74; `test:fourplayerHandlers` 61; `test:fourplayerGiveaway` 89; `test:fourplayerOnline` (real sockets, own server) 287; `test:rejoinPersist` 52 (needs a grace longer than CI's 1500 ms on a slow Windows machine - the child process start-up outlasts it; with `FOUR_GRACE_MS=5000` it passes, with 1500 it does not, and that is not a W0 effect).

## 30. Chaturaji W1 - rules, 8 x 8 snapshot and wire on the server (branch `paired/chaturaji`)

The mirrored engine and wire files were regenerated (`board`, `state`, `moves`, `elimination`, `fourPlayerWire`; `sync:fourplayer --check` in sync, 10 generated files). The room manager is hand-written and changed (frontend TESTING.md §29, deviation 1): squares and move labels are named on the board of the room, the payload check takes the room's board (the cross board for an unknown room id, so a 4 Player Chess / Giveaway payload is refused or accepted exactly as before), and a promotion with no piece named is the one allowed piece.

**Results (all green):** `tsc` clean; `test:fourplayerSync` 114; `test:fourplayer` (parity, app engine vs mirror in lockstep) **70** (was 53): section 5c adds 40 random Chaturaji games and 11 scripted scenes (king capture, forks of 3 and fork-then-capture, promotion by capture, no-move elimination, resigned walking king, capture of a walking king, the two end rules, the cap, bare kings) = 51 games / 3,414 plies / 3,119 moves compared at every ply (positions, legal moves, events, clocks, snapshot round trips, the Chess bots on the 8 x 8 board too) plus the preset / validator / start snapshot on both sides - the 4 Player Chess and Giveaway coverage numbers are unchanged (159 games / 41,395 plies; 54 Giveaway games / 3,714 plies); `test:fourplayerRooms` **237** (was 220): section 10 plays a Chaturaji room in-process (the variant echo, the 8-row start snapshot, squares on the 8 x 8 board, the double-step and off-board refusals, a promotion with no piece named = the boat and a queen refused, a king capture announced to all four with the credit, and the end of the game with the points as scores); `test:fourplayerBots` 160; `test:fourplayerMatchmaking` 74; `test:fourplayerHandlers` 61; `test:fourplayerGiveaway` 89; `test:fourplayerOnline` (real sockets, own server) **361** (was 287): scenario 17 - four sockets queue for `chaturaji`, get the echo and the 8-row snapshot, play a2-a3 (a cut corner on the cross board), see the double step refused and an off-board square refused, then 60 plies of natural play with identical snapshots on all four. `test-fourplayer.mjs` now also passes each position's own rules to `deserialize` (the 8-row text needs the 8 x 8 board), and its promotion pick draws from the rules' promotion types (one draw, as before, for the older games).

## 31. Chaturaji W2 - the bot and the server game loop (branch `paired/chaturaji`)

The mirror gained `chaturajiBot.ts` (10 -> 11 generated files; `sync:fourplayer --check` in sync, manifest and `test-fourplayer-sync.mjs` pin it). **No hand-written server file changed**: the room manager, matchmaker and handlers already carried the variant (W1); what W2 adds is the proof that the whole loop works for Chaturaji, in these scripts:
- `test-fourplayer-chaturaji.mjs` (new, `npm run test:fourplayerChaturaji`, a CI step, **116 checks**, in-process on stub sockets and fake timers): (1) the variant is announced in match found / spectate / rejoin / the active list and Chess traffic is unchanged; (2) Capture the King on the server: an attacked king ignored is accepted, a king capture eliminates and scores, a king may step into an attack, a resignation leaves a walking dead king that really steps; (3) every ending reaches `four_game_over` with **points**: the last king (3 + 3 per king left on the board = 9, checked against the engine's own result), the cap with a shared tie, a flag fall (dead king, play goes on), a seat with no legal move ("stalemate", no points), three resignations, abandoned; (4) the default chooser is the dispatcher and plays the Chaturaji bot's move at every ply of a seeded game (and the Chess and Giveaway bots' on theirs: each differs from the Chaturaji bot somewhere, so the check is not vacuous), twelve whole games with three bots + a dead king (mixed ELOs, 1,313 published states, no fault, 24 king captures, every game ends by elimination), a takeover bot that takes a king (`e5xe1`), the hand-back (human seat without `botReason` / `elo`, in the reply and in the broadcast), a fill-bot table; (5) the matchmaker: Chaturaji, Giveaway and Chess players at one time control sit in three lobbies and none sees another, the fill timer starts a Chaturaji game with two bots, mis-spelt variants refused; (6) the real handlers: `variant: "chaturaji"` queued and echoed, an old client and a Giveaway client not pulled in, the room's bots move on their own on the 8 x 8 board.
- `test-fourplayer.mjs` (parity) 70: `compareBots` now dispatches Chaturaji positions to `chooseChaturajiBotMove` - 202 bot decisions compared between the app engine and the mirror in the 51 Chaturaji games (3,535 plies, 94 king captures, 73 king-capture eliminations, 12 forks, 20 resignations, 34 timeouts).
- `test-fourplayer-online.mjs` (real sockets) **427** (was 361): scenarios 18-21 - a whole natural game with a spectator (143 seqs byte-identical on four sockets and the spectator, `four_game_over` equal to the final snapshot, scores = points, winners = the highest score), resignations (the dead king walks; the third ends the game: Red 0 + 3 x 3 dead kings = 9), a takeover bot playing a legal move on the 8 x 8 board and the human's retake, and **two players whose queue is filled by bots after the real 30 s fill wait** (the bots play legal moves; when both humans resign the bots finish the game and both are told). The step takes ~35 s longer in CI for that wait. `pickMove` names squares on the room's board.
- `test-rejoin-persist.mjs` 58 (was 52): a Chaturaji section in the loop (a new process rejoins with only the saved record, a forged token is refused, no bot took the seat, no token leaks).
- `nightly-fuzz-online.mjs`: a Chaturaji section (the same four-socket game, `variant: 'chaturaji'`, squares probed on the 8 x 8 board, a pawn double step must be refused, the game-over checked against the app engine and strict: only `elimination` / `cap` / `abandoned`, three seats out, ply >= 1000 for a cap). The nightly workflow passes 40 games (the new last argument). A run of 40 games against a clean server: 2,826 plies, 1,939 refused probes, 9 rejoin cycles (11 takeovers), 48 resignations, 40 ended (17 naturally), **0 issues**.
**Mutation** (copies of the backend, `test-fourplayer-chaturaji.mjs` alone, one chunk of 13, 68 s): the dispatcher (4), the room manager's default chooser, the scores of a Chaturaji game, the fast-forward delay, the takeover reason, the retake (a retaken seat kept its `botReason` - a real gap, closed by the new seat-list assertions), the handler dropping the variant or creating the room as Chess, one lobby for all variants, a game started as Chess: **13 killed, 0 survived** (first pass 10 killed, 3 survived: two dispatcher mutants that only changed Chess / Giveaway behaviour and the retake; closed as described).
**Results (all green):** `tsc` clean; `sync:fourplayer --check` in sync (11 files); `test:fourplayerSync` 117; `test:fourplayer` 70; `test:fourplayerRooms` 237; `test:fourplayerBots` 160; `test:fourplayerMatchmaking` 74; `test:fourplayerHandlers` 61; `test:fourplayerGiveaway` 89; `test:fourplayerChaturaji` 116; `test:fourplayerOnline` 427 (own server on a spare port, `FOUR_GRACE_MS=1500` only, as CI); `test:rejoinPersist` 58.

## 32. Chaturaji W3 step 0 - the fill wait in CI, three variants in three rooms (branch `paired/chaturaji`)

**No server code changed in W3** (the screens are client-only; the frontend's TESTING.md section 31). Three test-side changes:
- **The fill wait is injectable in CI, and the production 30 s is still guarded.** `FOUR_FILL_MS` (already honoured outside production, 1..600,000 ms) is now set to 8000 on CI's main dev server, so e2e scenario 21 (two players queue for Chaturaji, the fill timer runs out, bots take the other seats and play) waits 8 s instead of 30. A SECOND server without the override runs on port 3002 and scenario 22 (`testRealFillWait`, enabled by `FOUR_E2E_REAL_FILL_URL`) runs **concurrently with every other scenario**: two players queue for Chaturaji there, the countdown they are told is the production 30 s (28-30 s), the bots arrive after it (not before) and two fill bots take the seats. Without the URL (a local run on one server) the guard is skipped and says so. **CI time, the e2e step: 64 s (W2, the 30 s wait run in sequence) -> 43 s; the whole job 5 min 38 s -> 5 min 22 s.** Locally against two private servers: 432 checks in 52 s.
- **Three variants queued at one time control make three rooms** (`test-fourplayer-chaturaji.mjs` section 6, +5 checks, 121 in all): twelve players join in round-robin (Chess, Giveaway, Chaturaji, ...), each lobby fills with four of its own game and starts at once (no fill timer), exactly three rooms exist, each `four_match_found` names the game its players asked for, each room holds four players of one game, and the Chaturaji room is on the 8 x 8 board while the Chess room is on the cross board. The queue key is `timeControl|variant` (section 5 of the same script and `test-fourplayer-giveaway.mjs` section 5 check it on the matchmaker directly; the frontend's `fourPlayerChaturajiWire.test.ts` and `chaturajiClient.test.ts` pin the D15-style echo refusal for Chaturaji both ways).
- **W1's second mutant** (a no-move seat "checkmated" when its king is attacked) is a position that CAN be built: Red `rK@a1 rN@f2`, Blue `bK@h1 bP@g1 bP@g2 bP@h2` (boxed in by its own pawns and attacked by the knight), Yellow `yK@h8`, Green `gK@a8`, all four seats active, Red to move (snapshot `gK............yK/................/................/................/................/................/..........rNbPbP/rK..........bPbK 0 aaaa 0,0,0,0 0 - 0 -`). After Red's quiet `a1-a2` Blue's turn finds no move and the engine eliminates it as `stalemate` with no credit and no points (`Blue` becomes a walking dead king; the turn passes to Yellow). That was already what the spec says (C8), so **no rule changed**; the W1 claim that the position cannot exist was wrong and is withdrawn (frontend TESTING.md section 29); the mutant is killed by `fourPlayerChaturajiNoMove.test.ts`.

## 33. Chaturaji W4 - the browser end-to-end (the real app against the real server) and the rate-limit override (branch `paired/chaturaji`)

**What it is.** `npm run test:e2eBrowser` (`scripts/e2e-browser/`) drives the REAL app, a web build, in Chrome through the UI (Playwright over the system Chrome: `playwright-core`, a new dev dependency, downloads no browser; one browser context = one user with their own storage and login) against the REAL server, and compares every screen with the server's own state. It uses no socket as a player: the only socket it opens is a read-only SPECTATOR (`truth.mjs`) that keeps the room's state, seat list, clocks and score changes, read with the app's own engine. Files: `stack.mjs` (the private stack), `app.mjs` (what a user does and what a screen shows), `match.mjs` (a live game: `converge` and `humanMove`), `truth.mjs`, `run.mjs` (the scenarios).

**The private stack (never :3000, :8081/:8082 or Render).** It starts its OWN backend on port 3191 (`tsx src/index.ts`, `FOUR_FILL_MS=8000`, `FOUR_GRACE_MS=2500`, `NODE_ENV=development`, the local database only: it refuses to start unless `DATABASE_URL` is on this machine) and its OWN static copy of the app on port 8087, exported from the frontend with `expo export --platform web --dev` and `EXPO_PUBLIC_API_URL=http://localhost:3191` (frontend TESTING.md section 32). It refuses ports 3000, 8081, 8082 and any port in use, kills only the processes it spawned (by PID, with their children) and registers test accounts through the real `/auth/register` with random passwords that live in memory only (never printed or written); every account is deleted again in a `finally` (the existing `createUserTracker`, local database only), the run prints `accounts deleted: N (left: 0)`. To start the same stack by hand for a gate: `PORT=3191 FOUR_GRACE_MS=1500 FOUR_FILL_MS=8000 node node_modules/tsx/dist/cli.mjs src/index.ts` (and a second one on 3192 without the fill override for scenario 22's `FOUR_E2E_REAL_FILL_URL`).

**Run it.** `npm run test:e2eBrowser` (all of A-G, about 5.5 minutes including the ~1 minute web export); `E2E_ONLY=B,C` (some; `G` runs both layouts); `E2E_WEBDIR=<an exported dev build>` (reuse a build; it must have been exported for the backend port above, a Windows-style path such as `C:/...`); `E2E_SHOTS=<dir>` (screenshots); `E2E_GRACE_MS=45000` (the REAL takeover grace instead of 2.5 s); `E2E_HEADED=1`. Fixed seeds for the human players' moves, no assertion depends on how long anything takes (waits end on a condition; their bounds only turn a hang into a failure), no 5 s timeouts. The bots' own play is not seeded: when a human's king is captured early in a game that a step needs it for (a takeover, a resignation), the step throws `Inconclusive` and the scenario plays again with a fresh game, up to three tries (printed as `retry`); it happened once in 8 full runs.

**Scenarios.** **A** two humans and two bots (the bots fill the table after the fill wait): at least 10 full rounds (40 plies) of real taps; after EVERY position all 64 squares, the four seats' points, statuses ("out", "king walking", "king attacked"), the clocks of the seats that are not moving and the king-attacked pill equal the server's (the seat that is moving has a running clock, so its figure is not compared); every "+N" the server's score changes imply appears on both screens (captures, forks of +1 / +5); the pill and an automatic promotion are reported when they happen and compared against the server either way (a promotion is not reachable in a game of this length; the constructed online case is `chaturajiOnline.dom.test.tsx`). **B** takeover and hand-back: one human leaves through the menu, the server's seat becomes a bot with reason `takeover` after the grace, the other screen shows "bot playing" at that seat, the Play menu offers "Return to your game", and returning hands the seat back with every screen equal to the server; then the same with the tab CLOSED and a new tab of the same login, which restores the game by itself (the persisted rejoin). Run once with the real 45 s grace (`E2E_GRACE_MS=45000`): passed. **C** a hard reload of one user, the other, then both: the screen is back on the game and equals the server. **D** a third account finds the game under Spectate > Chaturaji, sees it equal to the server, cannot move (tapping a piece offers nothing), sees every "+N" since joining, and sees a resignation's "king walking" like the players. **E** endings: a resignation shows "king walking" on every screen; a second game with 1 min clocks where both humans are idle runs to a flag (`dead-king`, on every screen) and to its end; for every game that ends the result card of every screen shows the server's final scores in the right ranking, and the +3-per-surviving-enemy-king line is checked against the rule read off the server's final position (only for the last seat standing, only when another king is still on the board: it appeared as "9 points - 3 from play + 6 for 2 kings left" in one run, and was correctly absent in the runs where the other kings had been captured). **F** three pairs of accounts queue for Chaturaji, 4 Player Chess and 4 Player Giveaway at the same time control at once (a lone player waits for a second human, so each variant needs two): the server holds three rooms, each with exactly its own two humans and two bots, nobody is in another variant's room, no one on another variant sees a Chaturaji board, and the Chaturaji pair plays correctly next to the others (the D15 refusal screen itself - a server that does not echo the variant - is still not driven in a browser). **G** layout at 360 x 640 and 412 x 915 at the start and mid-game: no sideways scroll, the board inside the screen (288 px / 392 px wide: 36 / 49 px cells), the four seat cards inside it, no clipped points / clocks / statuses (a long player name is shortened with an ellipsis, by design; the test lists them).

**Timing, stability.** A full run is 5 min 18 s - 5 min 47 s (about 1 minute of it the web export; scenario E, with a real 1-minute clock, is the longest), so it is **in the NIGHTLY workflow, not the per-push CI** (the budget was 3 minutes). Final code: 3 / 3 consecutive green (5:47, 5:26, 5:22; the first of the three needed one `Inconclusive` retry of scenario B); one run with a busy loop on every core (8 threads) green in 5:43. Counted honestly: the very first full run failed twice for HARNESS reasons (below), so the earlier 3 / 3 was runs 2-4 after those fixes, and the code was changed once more afterwards (the rate-limit variable became an opt-in), so the 3 / 3 was repeated on the final commit.

**Harness changes found by the runs (not app bugs).** (1) The recorder of transient indicators ("+N", the pill, the promotion marker) only saw elements being ADDED; the app keeps a seat's "+1" on screen while the next position brings the same seat a "+5" and rewrites the same element's text, so the recorder missed it (`A1 never showed gain-0=+5`); it now also records text changes. (2) The server's login / register rate limit (20 per 15 minutes per address) blocked the registration of the suite's 21 accounts (HTTP 429); see the override below. (3) Human players choose a random legal move and lost their king within a few rounds (Capture the King has no check rule), so scenarios ended on a dead seat; the chooser now prefers moves that leave its king unattacked (seeded).

**The login rate-limit override (`src/lib/authRateLimit.ts`), a security-relevant test switch.** Default and production: exactly as before, 20 per 15 minutes, same keying, same 429 `{"error":"Too many attempts. Please try again later."}`. `AUTH_RATE_LIMIT_TEST_OVERRIDE=<n>` (the number IS the new limit) has an effect ONLY when NODE_ENV is not "production" AND the variable is a whole number in 1..1000, so it can raise the limit, never switch it off; under NODE_ENV=production it is ignored and ONE startup warning (without the value) is logged; any other value is ignored with one warning. The module reads exactly two variables (NODE_ENV and this one), logs no secret and no value. Only `scripts/e2e-browser/stack.mjs` sets it (to 1000, with NODE_ENV=development, for its own child process): it is in no workflow, no `.env.example`, no Render configuration (there is no `render.yaml` in either repo; **Render's own environment cannot be checked from the repo and was not touched, so "Render's NODE_ENV is production" is NOT verified here** - it is the one thing to confirm in the Render dashboard; if it were unset, the override would still need its own variable to be set there, which nothing in the repo does). `npm run test:authRateLimit` (43 checks, runs in CI) over a real HTTP server with the real limiter: **(a)** default: attempts 1-20 pass, the 21st is a 429 with the old message, and all 22 answers (status, body, header names, limit and policy headers) equal those of a limiter built from the original literal options; **(b)** NODE_ENV=production + the variable set: still exactly 20 let through, the 21st gets 429, exactly one warning naming the variable and "production" and not the value; **(c)** NODE_ENV=test, development and unset + the variable set to 30: attempt 21 passes, the 31st gets 429 (finite), 1000 is the ceiling, twelve bad values ("", " 500", "5e2", "0x10", "-5", "0", "1.5", "1001", "99999999", "Infinity", "off", "false") give 20 and one fixed warning, and the earlier draft's variable name does nothing; **(d)** the module's code reads exactly NODE_ENV and the override variable, mentions no secret-like name, and with `JWT_SECRET` / `DATABASE_URL` / a password in the environment logs only its three short warnings, none containing a secret or the value; `index.ts` mounts `createAuthLimiter()` and builds no limiter of its own; the variable appears in no file but the module, its test, the e2e stack and the docs. **Mutation** (copy, 22 mutants of the module: the pinned numbers, the message, the name, the production branch and its warning, the value in the warnings, the digit check, zero, the ceiling, the headers, the window, the wiring of the limit): 22 killed, 0 survived.

**Gates (backend, in order, one at a time, nothing else running).** `sync:fourplayer --check` in sync (11 files); suites: sync 117, parity 70, rooms 237, bots 160, matchmaking 74, handlers 61, giveaway 89, Chaturaji 121 - all unchanged and green; real-socket e2e (two private servers on 3191 with `FOUR_FILL_MS=8000` and 3192 with the real fill wait for `FOUR_E2E_REAL_FILL_URL`) **434 checks** passed (the W3 report said 432; the difference was not investigated and is in checks that depend on what the random games did); rejoin-after-restart 58; Chaturaji nightly fuzz rerun now, **40 / 40 games, 2767 plies, 1901 illegal moves correctly refused, 22 disconnect/rejoin cycles (32 takeovers), 49 resignations, 0 unexpected issues**. The local database ends with the same accounts it started with (7).

**The nightly workflow** (`.github/workflows/nightly.yml`) runs `npm run test:e2eBrowser` after the online fuzz (`continue-on-error` + the job fails with the fuzz; Chrome ships with `ubuntu-latest`). It checks the frontend out from its default branch, so the new step is only meaningful once the frontend branch is merged (`paired/chaturaji` is not what the nightly checks out).

## 34. Chaturaji W5 - close-out: a fixed e2e total, a seeded browser suite, three more scenarios, the production-mode build (branch `paired/chaturaji`)

Section 33's scenario list, timing and retry rule are superseded by this section; the rest of it stands.

**1A. The real-socket e2e total is fixed: 427 checks, printed on every run.** It used to wander (430, 432, 434). Diffing the check lines of two runs showed exactly one line that varied in COUNT: scenario 21 (two humans queue, bots fill, play until the bots have moved six times) emitted `human seat N plays ...` once per human move, and how many moves the two humans make before the bots reach six depends on which seats the unseeded server dealt them (4 versus 6 checks in the two runs compared). Those per-move assertions are now `checkConditional`: asserted exactly like any other, counted apart, and replaced in the fixed total by one aggregate check (the humans moved at least once). The last line reads `All good - 427 checks passed (conditional: 5, counted apart: their number depends on the unseeded bots)`; three consecutive runs printed `427 ... conditional: 6`, `5`, `5` after the change, and the three on the final commit `427 / 5`, `427 / 5`, `427 / 5`.

**1B. The browser suite is seeded.** The server's bots can now be seeded: `FOUR_TEST_SEED=<n>` seeds the room manager's engine and bot randomness and the seat shuffle (three separate mulberry32 streams from `n`, `n + 1`, `n + 2`) through the injectable `rng` / `botRng` / `randomInt` options that W2 added; the e2e stack passes `20261020` (override with `E2E_SEED`). It is the same kind of switch as the rate-limit override (CHECKLIST.md section 7): opt-in, ignored under `NODE_ENV=production` with one warning that does not print the value, a whole number in 1..2147483647, set only by `stack.mjs`. **The replay of a scenario whose game a bot cut short is kept, because seeding does not make a game a pure function of the seed** (the three rooms of scenario F share one stream, and which of a human's moves meets which bot reply depends on timing), **but it is now strict**: at most ONE replay per scenario and TWO per run, each printed as `RETRY [scenario] Inconclusive: <reason>`, a second replay of the same scenario fails it, a third in a run fails the run, and the summary line carries the counts: `summary: 11 passed, 0 failed; retries: 0 (limits: 1 per scenario, 2 per run); seed 20261020`. Since the bots were seeded, no full run has needed a replay (0 in all 5 full runs measured, the loaded one included); before it, 1 in 8.

**1C. Nothing the suite writes shows as untracked.** `.gitignore` now lists `e2e-shots/` and `e2e-out/` (the screenshot folders; the exported web build lives in the OS temp folder and is removed) and `nightly-fuzz-online-report.md` (the fuzz writes it). `git status` is clean after a full run.

**1D. What the first nightly after the merge must show.** Open the nightly workflow's run (Actions > "Nightly extended fuzz" > the run), the step "Browser end-to-end (Chaturaji ...)" and read its last lines: **`summary: 11 passed, 0 failed; retries: N (limits: 1 per scenario, 2 per run); seed 20261020`**, preceded by `PASS` for each of A, B, C, D, E, F, G1, G2, H, I and T and `accounts deleted: 27 (left: 0)`. Any `RETRY [x]` line names its scenario and reason; N of 0 or 1 is normal, 2 is worth a look, more than 2 is a failure. The same run's "Online fuzz" step must say `Chaturaji: 40/40 games` and `Unexpected issues: 0`. The nightly runs on the DEFAULT branches (`master` / `main`) of both repos, so the first meaningful run is the night after both are merged; a red step before that proves nothing about this work. The job fails if the browser step does; a tracking issue opens as it does for the fuzz.

**2.1 An automatic promotion to a boat, through the UI (scenario H).** A promotion is not reachable in a natural game of this length, so the server got a test-only way to START a room from a position: `POST /test-setup/four-start {variant, snapshot}` arms ONE snapshot for the next room of that variant (validated: it must parse back to itself and not be over; loopback callers only), consumed by the next room made through the real queue (`createRoom({ startSnapshot })`, called only from the handler hook that exists only when the endpoint is on). It follows the rule of 16a: **mounted only when NODE_ENV is not "production" AND `FOUR_TEST_SETUP_ENDPOINT` is exactly `enabled`; under production the route does not exist (404) and ONE warning is logged at startup, without the value.** The scenario builds a position of four kings and, for EACH seat, a pawn one step from promoting (squares found by asking the engine, at least 3 files / ranks from everything else where the board allows), arms it, and two users queue through the UI. Each human at their first turn PROMOTES BY TAPPING two squares: asserted, per human, that no "Promote to" question appeared, that the server holds that seat's boat on the destination (type boat, right seat), that every screen draws `<square>, <Seat> boat` there and showed the promotion marker, and (after every move, as always) that the whole screen equals the server. It passed in every run.

**2.2 D15, the user-visible refusal (scenario I).** The page's WebSocket is routed through Playwright (`routeWebSocket`, installed BEFORE the first load: it works through an init script that only applies to documents loaded afterwards) and the `variant` of the `four_match_found` the real server sends to ONE of two Chaturaji players is rewritten to "ffa" - what an older server would answer. Asserted: the screen says **"This server does not support Chaturaji yet, so it started a different game. You have left it. Please try again later."**, no board of any kind is on it, the page sent no `four_make_move`, it sent exactly one `four_resign` (it leaves the room), the server applied no human move for that seat (nor anywhere in the room), and the other player, whose frame was not touched, is on the real board and equals the server. This drives the client's refusal path for real; the "server that answers with another game" is simulated in the browser, not by a different server.

**2.3 Touch (scenario T).** Scenario A again on an emulated phone (412 x 915, `hasTouch` / `isMobile`, a mobile user agent): every tap is a touch (`touchscreen.tap`, `locator.tap`), including the board's moves. Passed in 3 of 3 separate runs and then in every full run, so it is in the suite. An emulated phone is not a real one.

**3. Timing.** A full run is 6:29-6:38 on the final commit (about 1 minute of it the web export), 11 scenarios, 27 test accounts registered and deleted; one run with a busy loop on all 8 cores: 11 passed, 0 retries, **8:33**. Still nightly only. The final-commit runs: 6:38, 6:30, 6:37 (3 / 3 consecutive, `retries: 0` each), plus the loaded one.

**7. The backend with `NODE_ENV=production` (analysis and local proof; Render was not touched).** Facts given: the Render service holds only `DATABASE_URL` and `JWT_SECRET`. Render's own documentation (render.com/docs/environment-variables) says `NODE_ENV` is `production` BY DEFAULT for Node services at **runtime only, not at build time** - so the guard of every test-only switch is very probably already active there, and the dashboard does not list it because it is not a user variable. **Where the code behaves differently under `NODE_ENV=production`:** (a) our own code: `fourPlayerConfig.ts` (`FOUR_FILL_MS`, `FOUR_GRACE_MS`), `authRateLimit.ts`, `fourTestSwitches.ts` - the test-only switches are ignored, each with one startup warning; (b) Express: `app.get('env')` becomes production (the view cache - there are no views - and the default error handler hiding stack traces: the app's own `errorHandler` answers `500 {"error":"Internal server error"}` either way); (c) the Prisma runtime: error messages are formatted `minimal` and no call-site stack is captured - no route returns a Prisma message to the client; (d) nothing else: `express-rate-limit`, `helmet`, `cors`, `socket.io` / `engine.io` / `ws`, `jsonwebtoken`, `bcryptjs`, `chess.js` and `dotenv` do not read `NODE_ENV`; there are no cookies (the JWT travels in a header: no `secure` flag), no Sentry, and CORS is open as always. **The build is where it matters.** `npm run build` is `tsc`, `npm start` is `node dist/index.js`; the build needs `typescript` and the `@types/express|cors|jsonwebtoken|node` packages, and the Prisma client needs `prisma generate` (the `prisma` package). All of them were `devDependencies`, and **with `NODE_ENV=production` in the environment `npm ci` / `npm install` skip devDependencies: reproduced locally (a copy, `NODE_ENV=production npm ci`, `npm run build`): `tsc` died with `Property 'body' does not exist on type 'AuthedRequest'` and dozens more.** So a `NODE_ENV=production` added by hand in Render's dashboard (which, unlike Render's own runtime-only default, also applies during the build) would have broken the next deploy. Fixed in the code, not in Render: `typescript`, `prisma` and the four `@types/*` are now `dependencies`; `playwright-core`, `socket.io-client`, `tsx` and `yaml` stay dev. **Proof:** `npm run check:productionInstall` (CI, about 45 s) copies what the repo ships to a temp folder, installs with `NODE_ENV=production`, runs `prisma generate` and `npm run build`, and checks `dist/index.js` exists and that `tsx` and `playwright-core` really are absent. **A real production-style server:** from that copy, `node dist/index.js` with `NODE_ENV=production` and all four test variables set printed exactly one warning per variable (`[auth] AUTH_RATE_LIMIT_TEST_OVERRIDE ...`, `[four] FOUR_TEST_SEED ...`, `[four] FOUR_TEST_SETUP_ENDPOINT ...`, none with a value) and `[startup] NODE_ENV=production`; the 21st login attempt in the window got **429**; `/test-setup/four-start` was **404**; `/health` 200; an unknown route 404 and a malformed JSON body `500 {"error":"Internal server error"}` exactly as in development. Against a second built server in development mode (`dist/index.js`, same install) the whole real-socket e2e passed (427), with scenario 22 (the real 30 s fill wait) run against the production-mode one - which therefore also proves `FOUR_FILL_MS=8000` is ignored there - and the rejoin-after-restart e2e passed (58). The two tests that need the timing overrides (`FOUR_GRACE_MS`) cannot run against a production-mode server by design. `npm run test:fourTestSwitches` repeats the production-mode boot and the 429 check on every CI run.

**The Render step, to be done AFTER the Chaturaji merge (and only if needed).** (1) After the merge Render redeploys `main` by itself. Open the service > **Logs** (or the deploy's log) and find the line **`[startup] NODE_ENV=production`**. Render's default makes it very likely. Nothing else to do: **do not add the variable by hand then.** (2) If it says `[startup] NODE_ENV=(unset)`, then: service > **Environment** > **Edit** > add `NODE_ENV` = `production` > **Save** (this triggers a redeploy; the build no longer depends on devDependencies, so it is safe now). (3) Healthy means: the deploy log ends with `chess-app backend listening on http://0.0.0.0:<port>` and `[startup] NODE_ENV=production`; `GET https://chess-app-backend-hjik.onrender.com/health` answers `{"ok":true}` (a free instance may take up to a minute to wake); and logging in in the app works. If the new deploy fails, Render keeps serving the previous one: read the build log for `npm ci` / `tsc` / `prisma` errors, and roll back from the Events tab. **Outcome (20/10):** after the merge (PR #20, deploy `4b1c1b9` Live, `/health` `{"ok":true}`) the deploy log printed `[startup] NODE_ENV=production`, so Render's default is in force and nothing was added by hand; the TODO.md item is closed.

**Tests added in W5:** `test-four-test-switches.mjs` (`npm run test:fourTestSwitches`, 73 checks, CI: the seed and the setup endpoint - default unchanged, production ignored on a real process, honoured outside it, no secret read or logged, the armed snapshot reaching a real room through the real queue exactly once); `check-production-install.mjs` (`npm run check:productionInstall`, CI); `test-auth-rate-limit.mjs` now also knows the switch test's use of the variable. **Mutation of the W5 code and the re-run of everything Chaturaji touched** are in the frontend's TESTING.md section 33.

## 35. The 2-player `join_challenge` had no attempt limit (branch `fix/join-challenge-limit`)

**The finding (from the Bughouse spec work).** A friend invite is a 6-character code from a 31-letter alphabet (about 887 million) that lives 10 minutes (`challenges.ts`). The only rate limits in the server (`src/index.ts`) are `express-rate-limit` ones on the HTTP routes; **a socket event has none**, so `join_challenge` could be tried at network speed, with a fresh socket per burst.

**The limiter (one shared module, reused by the Bughouse friend rooms later).** `src/lib/attemptLimiter.ts` counts FAILED guesses in independent scopes, and `src/game/joinChallengeLimiter.ts` configures it for `join_challenge`:
- **per socket: 5 failures in 5 minutes, then a 5-minute cooldown** (measured from the 5th failure; the history is cleared when it ends);
- **per user** (a logged-in account, across all its sockets): **10 failures in 15 minutes** (a sliding limit: allowed again when the oldest failure leaves the window);
- **per client address: 30 failures in 15 minutes** (sliding).
Only failures count: **a successful join records nothing and resets nothing** (otherwise an attacker holding one valid code could interleave a success to wipe his count); a blocked attempt is refused WITHOUT being recorded, so hammering a block never extends it; every attempt is checked BEFORE the code is looked up, so a blocked scope refuses even a valid code. A guest has no user scope (a `null` key skips its scope). Memory is bounded: a sweeper (unref'd, every 5 minutes) drops keys with nothing left to remember.
**One message for every refusal:** a wrong or expired code, a malformed payload and a blocked scope all answer `That challenge code was not found or has expired.` - the sentence the endpoint always used, now defined once (`JOIN_REFUSED_MESSAGE`). The two other answers of the family are not oracles and stay: `cancel_challenge` says `Challenge not found.` for both "no such code" and "not yours", and joining your OWN code says so (only its creator can see that, and it is not counted). **A code never reaches the limiter and is never logged:** the handler writes no log line and the limiter module contains no `console` call (both scanned, and the server's real log is searched for 35 codes in the integration test).

**How the client address is derived (`src/lib/clientIp.ts`) - and why it is the hard part.** Express has no `trust proxy` setting and socket.io's `handshake.address` is the TCP peer, so **today the app trusts exactly one thing: the other end of the TCP connection.** Behind Render that is Render's proxy, so every user would share ONE address and a per-address limit would be one global counter (30 failed guesses by anyone would lock every user out of invites). Render's proxy also does not strip a client-written `X-Forwarded-For` (it appends its own entry; community reports and Render's own DDoS article show the first entry being used, which a client can set), so **the leftmost entry must never be used**. The derivation:
1. **`TRUSTED_PROXY_HOPS = 0`** (the default outside production): the TCP peer; no header is read.
2. **A peer that is NOT a private / loopback / link-local / CGNAT address**: the TCP peer (a connection straight from the internet is not behind our proxy, so its `X-Forwarded-For` is whatever the client wrote and is ignored).
3. Otherwise (a private peer: a proxy inside the platform's network), **the `X-Forwarded-For` entry that is `TRUSTED_PROXY_HOPS` places from the RIGHT** - with one trusted proxy, the entry the proxy itself appended, the address it saw. Entries that are not IP addresses are skipped; fewer entries than hops, or none: the TCP peer.
**The hop count defaults to 1 when `NODE_ENV` is "production"** (Render sets it by default, backend TESTING.md section 34) and to 0 otherwise; `TRUSTED_PROXY_HOPS=<0..5>` overrides. **This is an assumption about Render's chain that I could not verify from the repo or from what Render documents:** if a CDN sits in front of Render's load balancer the right value is 2 (the rightmost entry would then be the CDN's address, which still spreads users over several addresses but is not the client). **Check at the first deploy:** two people on different networks must not block each other; if they do, set `TRUSTED_PROXY_HOPS=2` in Render's environment (a dashboard step the user takes; nothing in this repo sets it). Nothing here touches Render.

**Tests (all in CI).**
- `npm run test:attemptLimiter` (87 checks, pure, an injected clock - nothing reads the wall clock): the pinned numbers as literals; **each limit at its exact boundary** (4 failures allowed and the 5th let through, the 6th refused with the full 5-minute cooldown ahead; 1 ms before the cooldown ends still refused, exactly at the end allowed; failures 299,999 ms apart count together and 300,000 ms apart do not; 10 per user and 30 per address with the oldest failure leaving the window to the millisecond); **successes count for nothing and reset nothing**; a blocked scope never extends itself; several blocked scopes report the longest wait; independent scopes, null keys; the sweep to the millisecond; a cooldown SHORTER than the window clears the history; the cooldown running from the fifth failure and not the first; **a naive reference model** (it keeps every failure time and recomputes) agrees with the module on **32,000 seeded random checks over 400 random two-scope configs** (cooldowns shorter and longer than the window, sliding scopes, null keys, recording while blocked); the address derivation (rightmost entry, a spoofed leftmost ignored, public peer ignored, zero hops, missing / invalid headers, IPv4-mapped peers, arrays, every private range at both edges, IPv6 link-local fe80-febf, `TRUSTED_PROXY_HOPS` parsing); and the source scans (the limiter before the lookup, one place that records a failure, the one message, no log line, the sweeper, the hop wiring).
- `npm run test:joinChallengeLimit` (14 checks, **a real server process of its own on a free port**, local database for one throw-away account that is deleted): a normal invite still works (create, friend joins, both get `match_found`) and joining your own code still says so; **per socket**: five wrong guesses, then the 6th attempt is refused **even with a valid code**, while a different socket joins that same code; **per user**: 5 + 5 failures on two sockets block a third socket of the same account even with a valid code, an account-less socket is unaffected; **per address**: 30 failures from one address block a new socket with a valid code; **behind a proxy** (the server run with `TRUSTED_PROXY_HOPS=1`, the client sending `X-Forwarded-For`): 30 failures from client 203.0.113.50 block a new socket of that client, a client that writes `fake, real` is still counted as the real address, and **a different client address is not blocked** (the limit is per address, not global); **one distinct refusal text over 33 refusals** and for a malformed payload; **none of the 35 codes used appears in the server's log**.
- The existing 2-player e2e (`test:multiplayer`, 350 checks, whose challenge flow is the "normal invite") and every 4-seat suite are unchanged and green.

**Mutation** (copies, results outside the repo, one chunk at a time): **85 mutants - the limiter and its limits (38), the address derivation (36), the handler wiring (11): 78 killed, 7 equivalent, 0 unexplained.** First pass: 28 + 33 + 8 killed; the survivors were test gaps (a cooldown shorter than the window, a cooldown measured from the first failure, the IPv6 link-local ranges fe90 / fea0 / febf, a constant client address, the missing hop wiring) and were closed by the tests above (including the reference model and the proxy scenarios of the integration test), plus two mutants that were not mutants (a no-op block; a pattern that no longer matched). **The 7 equivalent mutants**, each with its proof in the header of `attemptLimiter.ts` and pinned by the reference model (it cannot tell them apart from the module): `blockedUntil > t` vs `>=` (the callers expire first, which clears the block at equality); the blocker index (a blocked scope never records, so the count never exceeds the maximum); `length < max - 1` (the index is -1, the wait NaN, `NaN > 0` false - the same "allowed"); `check` without its `expire` (a stale oldest failure gives a wait <= 0); `recordFailure` without its `expire` (check-then-record: check has just expired); looking up a `null` key (never stored); `sweep` dropping a key inside a cooldown (a cooldown holds at least `maxFailures` failures, so the key is never empty).

**Gates:** `tsc` clean; `sync:fourplayer --check` in sync; sync 117, parity 70, rooms 237, bots 160, matchmaking 74, handlers 61, giveaway 89, Chaturaji 121, `authRateLimit` 43 (its stray-variable scan had to be taught about the new test, the same class of finding as in W5), `fourTestSwitches` 73, `check:productionInstall` OK; the real-socket e2e **427** (twice; conditional 5 and 4); rejoin-after-restart 58; the 2-player e2e 350. The local database ends with the 7 accounts it started with.

**Not fixed here, found on the way (one to look at):** the HTTP limiters in `src/index.ts` (`express-rate-limit`, 600 per 15 minutes overall and 20 per 15 minutes on login / register) key on `req.ip`, and **Express has no `trust proxy` setting**, so behind Render `req.ip` is whatever the proxy presents - **I did not verify how many distinct addresses that is.** If it is one, all users share one counter (a global 20 login attempts per 15 minutes); if it is a handful, they are spread unevenly. Worth one look at the Render logs or a test from two networks; the fix would reuse `clientIpOf` (a `trust proxy` hop count, not `true`). **Fixed in section 36 (branch `fix/trust-proxy`, which ships together with this one).**

## 36. The HTTP limiters counted the proxy, not the client (branch `fix/trust-proxy`, on top of `fix/join-challenge-limit`)

**The problem (production today).** `express-rate-limit` keys on `req.ip`; Express had no `trust proxy` setting, so behind Render's proxy `req.ip` is the proxy's address. If that is one address, **every user shares one counter**: the global limit (600 / 15 min) and the login / register limit (20 / 15 min) are then per SERVER, not per client. And section 35's per-address limit for `join_challenge` assumes the hop count is right (`TRUSTED_PROXY_HOPS`, default 1 in production); a wrong value would make it one global counter too. This section fixes the HTTP side with the SAME derivation and adds a way to check the hop count on the deployed server.

**What changed.**
- `src/index.ts`: `const trustedProxyHops = resolveTrustedHops(); app.set('trust proxy', trustedProxyHops);` - **a NUMBER, never `true`** (`true` believes the leftmost `X-Forwarded-For` entry, which the client writes; a string list would be an address list). The same number the sockets use.
- `src/lib/httpClientKey.ts`: `derivedClientIp(req, hops)` is `clientIpOf` over the TCP peer and the header - **one rule for HTTP and sockets** - and `httpKeyGenerator(hops)` passes it through express-rate-limit's `ipKeyGenerator` (an IPv4 address is its own key; an IPv6 address collapses to its /56, so rotating addresses inside one's own prefix does not dodge a limit). Both `globalLimiter` and the login / register limiter (`createAuthLimiter(env, warn, keyGenerator)`) use it.
- **Why the limiters do not simply use `req.ip` even with `trust proxy` set.** Express's numeric rule is looser than `clientIpOf` at two edges, both pinned in `test-trust-proxy.mjs`: (1) a PUBLIC peer's `X-Forwarded-For` is still believed (a client that reaches the server directly could choose its address); (2) with fewer entries than hops it returns the LEFTMOST entry (a client-written one) instead of the peer. Everywhere else the two agree (proved on nine proxy chains, IPv4, IPv4-mapped and IPv6). The key therefore uses `clientIpOf`; `trust proxy` is still set, as asked, for anything that reads `req.ip` (it does not change the limiters, which no longer read it - pinned by a source scan, not by behaviour).
- **`GET /health/client-ip`** (a diagnostic; always on; may be removed in Bughouse W9): `{"clientIp":"<derived>","xffEntries":<n>,"peerIsPrivate":<bool>,"hops":<configured>}` - the caller's OWN derived address and three counts. No header is echoed, there is no other user's data in it, nothing is logged. It sits behind the global limiter (a 601st request from one address is a 429).

**Tests (CI): `npm run test:trustProxy`** (53 checks; three real server processes of its own on free ports with hops 0, 1 and 2 plus a mini express app; local database only because the child inherits the variable; no account is created; the login limits are the REAL ones, no override): HTTP and socket derivations agree on nine chains (1 hop with one entry, with a spoofed leftmost entry, with two client-written entries; 2 hops with and without a spoofed leftmost; 0 hops ignoring the header; IPv4-mapped and IPv6 peers) and the two Express edges are pinned; the /56 key; the diagnostic's four keys, counts, empty entries and array headers; **behind 1 hop and 2 hops: the global limiter answers the 601st request from ONE address with a 429 while a SECOND address is not blocked, the login limit answers the 21st attempt from ONE address with a 429 and a second address is NOT blocked, a spoofed leftmost entry in front of a blocked address stays blocked; with 2 hops, requests that each claim a DIFFERENT single-entry address share the peer's counter in both limiters; with 0 hops the 21st attempt is a 429 even though it claims another address; the diagnostic echoes no header (a marker in `x-marker`, `authorization` and `cookie` is not in the body) and the server's log holds neither the response nor the caller's address.** `test-auth-rate-limit.mjs` (43) learned the new wiring line and that `keyGenerator` is not a secret-like name.

**Checking the hop count after the deploy (Render).** Open `https://chess-app-backend-hjik.onrender.com/health/client-ip` (a) from the PC on Wi-Fi and (b) from the phone on MOBILE DATA with Wi-Fi OFF. Compare each `clientIp` with that device's public address from any "what is my IP" site.
- **Correct:** two DIFFERENT `clientIp` values, each equal to its device's public IP; `hops` = 1 (or 2), `peerIsPrivate` true, `xffEntries` = `hops` (or more if a client wrote some).
- **`clientIp` is a Render / CDN address (not yours) on both devices, or both devices show the SAME value, with `xffEntries` = 2 (or more) and `hops` 1:** the real client is one entry further left - set `TRUSTED_PROXY_HOPS=2` (the number to set is `xffEntries` when no client wrote the header) in Render -> Environment and redeploy. Check again.
- **`clientIp` is an internal address (10.x, 172.16-31.x, 100.64-127.x, 127.x), `xffEntries` is 1 and `hops` is 2:** the hop count is too HIGH (fewer entries than hops falls back to the TCP peer) - set `TRUSTED_PROXY_HOPS=1`.
- **`clientIp` is an internal address and `xffEntries` is 0 (any `hops`):** the platform forwards no `X-Forwarded-For` at all, so no hop count can recover the client; every user would share the proxy's counter. That is not fixable here - report it.
- **`xffEntries` is 0 and `peerIsPrivate` is false:** the request reached the server without a proxy; the address is the TCP peer and `hops` does not matter.
- **Never "fix" it with a value you cannot explain from `xffEntries`:** too low makes users share the proxy's counter, too high makes every request count under the TCP peer.

**Mutation** (copies, results outside the repo, two chunks of 17 and 15, one at a time): **32 mutants - the key and the diagnostic (17), `index.ts` wiring and `authRateLimit.ts` (15): 32 killed, 0 survived.** One of them, "trust proxy is not set", is behaviourally equivalent for the limiters (they key on the sockets' rule and no longer read `req.ip`); it is killed by the source scan only, which is the pin the user asked for (a number, set from the same `resolveTrustedHops()`). No mutant survived the first complete pass, because the mutant list was written first and the gap it exposed was closed before it ran: with the real `req.ip` as the key, a test on the 1-hop server could not tell the two apart (they agree there), so the 2-hop server got two checks in which requests each claim a DIFFERENT single-entry address (Express would hand each its own counter, the sockets' rule gives them all the peer's) - the mutants "the limiters key on req.ip" and "no key generator" are killed by exactly those. Two problems were in the HARNESS, not the code: the baseline of the copy was red until the copy included the files `test-auth-rate-limit.mjs` reads (`.env.example`, `.github`, the docs), and once until a second copy of the same test, started by an earlier chain that had not finished, ran next to it (its second server did not answer for 60 s). A test that boots servers must not be run twice at once; that is also the reason the new in-repo runner takes a lock.

**Gates:** `tsc` clean; `sync:fourplayer --check` in sync (11 files); `authRateLimit` 43 (its secret-name scan had to be taught that `keyGenerator` is a function name, not a key), `attemptLimiter` 87, `joinChallengeLimit` 14, `trustProxy` 53, `fourTestSwitches` 73, `check:productionInstall` OK; against private servers on 3191 / 3192: the 2-player e2e **350**, the real-socket e2e **427** (conditional 6), rejoin-after-restart **58**. The local database ends with the 7 accounts it started with.

## 37. Bughouse W0 - the Bughouse mirror and the Crazyhouse additions (branch `paired/bughouse`)

(Numbered 37 because 35 and 36 are on the branches `fix/join-challenge-limit` and `fix/trust-proxy`; when those merge, this section and theirs both sit at the end of the file - keep both.) The whole of W0, including the frontend half (the mutation harness, the Crazyhouse golden, the exports, the module), is in the frontend's TESTING.md section 34. What this repo gets:

- **`scripts/sync-bughouse.mjs`** (`npm run sync:bughouse [-- --check]`): the second user of the generated-mirror mechanism. It generates `src/game/bughouse/` (`types.ts` and a barrel) from the app's `src/logic/bughouse/` according to that directory's `MIRRORED_TO_BACKEND.json`, with the same single transform and the same closure rule as `sync-fourplayer.mjs` - it IMPORTS `rewriteModule`, `toLf` and `SyncError` from that script, which W0 left untouched (W1 added one optional parameter to `rewriteModule`, see section 39; its 117 checks still pass), and rewrites the one message that names the other manifest. It owns only `src/game/bughouse/`, so the two generators cannot see each other's files (tested both ways). One addition: a mirrored file may import `../crazyhouse` (the rules block, which is NOT generated but copied verbatim by hand and guarded by `test-crazyhouse.mjs`), and `--check` then demands that `src/game/crazyhouse.ts` exist. CI runs `sync:bughouse -- --check` right after the 4 Player check and `test:bughouseSync` next to `test:fourplayerSync`.
- **`scripts/test-bughouse-sync.mjs`** (`npm run test:bughouseSync`, **46 checks**, plain node): the real mirror is exactly "source + banner + `.js`" (re-derived with a different mechanism, a regex over the specifiers); every module of `src/logic/bughouse` is listed in the manifest (a new module cannot be forgotten); the closure rule (a `node:` import, a package, a client module outside the list, the 4 Player modules, an extension, a dynamic import, a re-export of an unlisted file - each refused, the message naming THIS manifest - and `../crazyhouse` allowed); the manifest rules (not under `bughouse/`, the barrel listed, a duplicate, a non-.ts entry, `..`, a missing file); `--check` catching a missing file, a hand edit (with the first differing line), a stale file, CRLF on either side, a missing `crazyhouse.ts`; `write()` repairing and touching nothing outside its directory; the CLI exit codes 0 / 1 / 2 and the real `node scripts/sync-bughouse.mjs --check`; `package.json` and `ci.yml` wiring.
- **The four Crazyhouse additions, verbatim** in `src/game/crazyhouse.ts` (inside the shared block, so `test-crazyhouse.mjs` section 1 still demands byte equality with the app's copy), and **section 4 of `test-crazyhouse.mjs`** (85 checks now, 78 before): the three state functions agree with the app's copy on 500 random inputs (1,500 comparisons), `crazyhouseDropCouldAnswerCheck` agrees on rook, bishop, knight, adjacent-slider, double-check and no-check positions, and literal cases on the server copy. The mirror is not mutated here (a verbatim copy: any change fails the drift guard first); the mutation of the code is on the app's copy, frontend section 34.

**Gates (branch `paired/bughouse`, base `main`):** `tsc` clean; `sync:fourplayer --check` and `sync:bughouse --check` in sync; `test:bughouseSync` 46, `test:fourplayerSync` 117, parity 70, rooms 237, bots 160, matchmaking 74, handlers 61, giveaway 89, Chaturaji 121; the Fog of War, repetition, Giveaway, Atomic, Duck, Spell, Horde, No-time-limit and rejoin-finished suites; `test:crazyhouse` 85; `authRateLimit` 43; `fourTestSwitches` 73; `userCleanup` 38; `check:productionInstall` OK; against private servers on 3191 / 3192 (`BACKEND_URL` set for every step, so nothing can default to :3000): the 2-player e2e **350**, tournaments **40**, the real-socket e2e **427** (conditional 4), rejoin-after-restart **58**. The local database ends with the 7 accounts it started with.

## 38. Render's proxy chain is three entries long, so TRUSTED_PROXY_HOPS=1 is not enough (branch `fix/proxy-chain`)

(Numbered 38: 37 is the Bughouse W0 section on `paired/bughouse`; keep both when they meet.)

**What production showed.** After section 36 was deployed (hops = 1), `GET /health/client-ip` answered `xffEntries: 3, peerIsPrivate: true, hops: 1`. Section 36 had predicted `xffEntries == hops` for a request with no header of its own; 3 is not 1, and section 36's own table says what that means: **the entry `hops` places from the right is still one of the platform's proxies**.

**Measured on 20/10/2026 from the developer's PC with Node `fetch` and `curl --http1.1`, IPv4 (at most 6 read-only GETs of the diagnostic in all, of the 10 allowed; nothing else on that host; the addresses are not recorded here).** (1) A request with NO header of its own: 3 entries, derived address **private** (a Render-internal 10.x), not the PC's public address. (2) With `X-Forwarded-For: <one entry>`: 4 entries; with two entries: 5; the derived address is again a private 10.x, a different one each time (10.25..., 10.24...). So the platform appends **three entries after whatever the client wrote**, the last of which is a Render-internal address that varies from request to request. (3) The response carries `server: cloudflare` and a `cf-ray`, i.e. Cloudflare is in front of Render. **The browser check reported by the user the same day (the PC's public address, a different one on the phone) could not be reproduced from the same PC with these two clients**; the diagnostic did not show the entries, so the difference could not be explained, and `chain` below exists to settle it on the next deploy.

**The chain, with its sources and what is inference.** Cloudflare's documentation: with no `X-Forwarded-For` in the request Cloudflare sends one equal to `CF-Connecting-IP`, the client; with one present it appends the connecting peer's address - the client again, after whatever the client wrote. Render does not clear the header, it only appends (a Render user report, 2024; Render staff 2021: "we set the first IP in the list to the real client IP" - true only when the client sent nothing). **Inferred, not documented:** Render's edge then appends Cloudflare's edge address and an inner Render proxy appends its own, which gives, for a request with no header of its own, `[client, Cloudflare edge, Render proxy]` - count 3, last entry private, matching all three measurements. Spoofed entries stay on the LEFT. **The client is therefore the entry 3 places from the right: `TRUSTED_PROXY_HOPS=3`** (the sockets' `join_challenge` per-address scope is affected the same way: with 1 hop it counts every user under the few Render-internal addresses, so 30 wrong guesses by anyone could block everyone's invites).

**Code change on this branch (small): the diagnostic now says what it cannot be asked about.** `GET /health/client-ip` also returns `clientIsPrivate` (the DERIVED address is private/loopback: in production this always means the hop count is too low or too high) and `chain` (the KIND - `public`, `private`, `invalid` - of each header entry left to right, at most the last 8; never an address). Expected on Render with hops 3: `chain: [public, public, private]` for a request with no header of its own, `clientIsPrivate: false`, and the same `clientIp` when the request also carries a spoofed header (the chain then has more entries in front). The limiters, the key and the hop rule are unchanged.

**Tests (`test:trustProxy`, 79 checks, was 53).** The diagnostic's six keys, the entry kinds (a name or an address with a port is `invalid`, a link-local IPv6 is `private`), the 8-entry cap against a hostile header, array headers; **the observed chain `[client, Cloudflare edge, Render proxy]` with no spoof and with 1, 2 and 3 spoofed entries in front: 1 hop gives the private Render proxy (and `clientIsPrivate` says so), 3 hops give the client and never an entry the client wrote**; too many hops falls back to the private TCP peer and is flagged; a real server with 3 hops: the client is entry 3 from the right, two spoofed entries change the count and not the client, the 21st login attempt of one client is a 429, a second client behind the same edge and proxy is not blocked, spoofed entries do not buy a fresh counter.

**Mutation** (the in-repo harness, one chunk): **16 mutants - 16 killed, 0 survived**. The first pass left two alive and both were real gaps: empty entries between commas reported as `invalid`, and the 8-entry cap keeping the FIRST entries (the client's side) instead of the last (the platform's); closed by a 30-entry hostile header with 22 public then 8 private entries and by a header with empty entries.

**The step that is the user's (nothing here touches Render):** set `TRUSTED_PROXY_HOPS=3` in Render -> Environment, redeploy, then open `/health/client-ip` from the PC and from the phone on mobile data. Correct: `hops: 3`, `clientIsPrivate: false`, `chain: [public, public, private]`, two different `clientIp` values equal to the devices' public addresses, and the PC's value unchanged when a request also sends `X-Forwarded-For: 203.0.113.7` (`curl -H "X-Forwarded-For: 203.0.113.7" .../health/client-ip`). If `clientIsPrivate` is true or `chain` has a different shape, send the `chain` value; the right number is the position of the first `public` entry from the right that is the client.

## 39. Bughouse W1 - the generated engine mirror, its lockstep test and the chess.js allowance (branch `paired/bughouse`)

(Numbered 39: 38 is the proxy-chain section on `fix/proxy-chain`; keep every section when they meet.) The engine itself, its 163 new tests, the whole-match reference model, the golden and the mutation are in the frontend's TESTING.md section 35 and BUGHOUSE_SPEC.md section 9. W1 adds NO server behaviour: no route, no socket event, no room manager. What this repo gets:

- **`src/game/bughouse/` is the engine, generated** by `npm run sync:bughouse` from the app's `src/logic/bughouse/` (9 modules and a barrel: `types`, `rules`, `board`, `clock`, `match`, `settle`, `invariants`, `snapshot`, `premove`). The generator is `scripts/sync-bughouse.mjs`, which REUSES `rewriteModule` of `sync-fourplayer.mjs`; the one change to that older script is an optional fourth parameter, `{ allowedPackages = [] }`, and the Bughouse generator passes `['chess.js']` (a literal in `ALLOWED_PACKAGES`). With the default nothing changes: `test:fourplayerSync` still reports 117 checks. Any other package, a deep import into chess.js (`chess.js/dist/...`) and a near miss of the name are refused. chess.js is already a dependency of both repos.
- **`scripts/test-bughouse-sync.mjs`** (`npm run test:bughouseSync`, 66 checks): the nine mirrored modules re-derived without the generator (source + banner + `.js`), the closure rule including the chess.js allowance, drift, stale and missing files, CRLF, exit codes, CI wiring.
- **`scripts/test-bughouse-engine.mjs`** (`npm run test:bughouse`, plain tsx, no server, no database, about 20 s): **THE LOCKSTEP.** 300 seeded matches are fed input by input to the app's engine and to the generated server copy running on THIS repo's dependencies; after every input the outcome (kind, reason, events, discarded input) and the complete match text must be byte-identical, a snapshot written by one is read by the other, and the conservation invariant holds on the server copy. A second block checks the server copy on its own: the standard start, the tie-break by room parity, a committed move, a wrong-board refusal, the six time controls, no export that mentions a draw. (The app's files are CommonJS, so the script reads its barrel through `default`.) CI runs `sync:bughouse -- --check`, `test:bughouseSync` and `test:bughouse`.
- **Nothing else changed:** every other backend suite is run unchanged (gates below).

**Gates (branch `paired/bughouse`, base `main` + the W1 merge of `main`):** `tsc` clean; `sync:fourplayer --check` (11 files) and `sync:bughouse --check` (10 files) in sync; `test:bughouseSync` **66**, `test:bughouse` **9** (300 matches in lockstep), `test:fourplayerSync` 117, parity 70, rooms 237, bots 160, matchmaking 74, handlers 61, giveaway 89, Chaturaji 121; the Fog of War suites (2,461 candidates / 61 / 35 ...), repetition 86, Giveaway 34, Atomic 34, Duck 41, Spell 27, Horde 38, `test:crazyhouse` 85, No-time-limit 24, rejoin-finished 42, `userCleanup` 38, `authRateLimit` 43, `fourTestSwitches` 73, `check:productionInstall` OK; against private servers on 3191 / 3192 (`BACKEND_URL` set for every step): the 2-player e2e **350**, tournaments **40**, the real-socket e2e **427** (conditional 5), rejoin-after-restart **58**. The local database ends with the 7 accounts it started with. (The section 38 branch `fix/proxy-chain` and `fix/trust-proxy` are not part of this branch; `test:trustProxy` etc. run there.)

## 40. Bughouse W2 - the room manager, the matchmaker, the handlers, the bot and team chat (branch `paired/bughouse`; the app's TESTING.md section 36)

(Numbered 40: 38 is the proxy-chain section on `fix/proxy-chain`; keep every section when they meet.) **What W2 adds to this repo:** `src/game/bughouseRooms.ts` (`BughouseRoomManager`, the sibling of `FourRoomManager`, which is byte-identical to `main`: empty diff, as are all the other 4-seat files), `bughouseMatchmaking.ts` (its own solo queue, six time controls), `bughouseHandlers.ts` (the eleven `bug_*` events, wired in `src/index.ts` by one `registerBughouseHandlers` call), `bughouseConfig.ts` (the tunables), `bughouseTestSwitches.ts` (the seed), and the generated `src/game/bughouse/bot.ts` and `wire.ts` (the mirror now has 12 files). The design is in BUGHOUSE_SPEC.md section 9; here are the tests. The funnel is `settle(match, input | null, nowMs)` with ONE injected monotonic integer clock and one timer per board; nothing in these suites waits for real time or reads the wall clock.

**New suites** (each `tsx`, each in CI before the real-socket ones; counts are the printed totals):

| Script | npm script | Checks | What it pins |
|---|---|---|---|
| `test-bughouse-rooms.mjs` | `test:bughouseRooms` | 257 | the manager through its public methods on a stub `io` that records every emit, a manual clock and hand-built scenes: the starting payloads, the one funnel (also checked in the source), a capture on board A that the partner drops on board B at that very `seq` (both arrival orders), flag ordering with late and early timers (a late timer can never change the outcome), the exact-millisecond tie at both levels, a stuck player freed by the partner's capture (human and bot), resignation, takeover / hand-back / the all-gone void, the 5-minute retention, spectators (a ceiling of 50), the rejoin snapshot, a faulty bot (the safety net), hostile payloads, and the timing overrides' rule (section 0). |
| `test-bughouse-messages.mjs` | `test:bughouseMessages` | 81 | THE ISOLATION PROOF for team chat and quick messages: the stub `io` records EVERY event to EVERY socket; after each message ALL of them are inspected - the only events that exist anywhere are the partner's (and the sender's chat echo); an opponent, a spectator or a stranger has no event of any kind; a payload that names recipients is ignored; the limits to the millisecond (chat 1 line / s; quick 1 per 1.5 s, 8 per 10 s, the same code within 1 s refused as a duplicate); a bot partner is the refusal `partnerIsBot`, a disconnected human partner `delivered: false`; nothing is stored. |
| `test-bughouse-matchmaking.mjs` | `test:bughouseMatchmaking` | 82 | every rule to the millisecond with an injected clock: 2 humans wait the full fill time (measured from the moment the lobby FIRST holds two), 3 get one bot, 4 start at once, dropping below 2 cancels the timer and re-reaching it restarts from zero, only the six time controls and they never mix, one entry per socket, a failed start puts the humans back, a uniform seat shuffle (every placement proven reachable), and the seam for friend pairs (a group of two is never split; the placement is one replaceable function). |
| `test-bughouse-handlers.mjs` | `test:bughouseHandlers` | 64 | the REAL handlers, manager and matchmaker through fake sockets: all eleven events wired and nothing else; the join guards; identity from a real signed JWT; a complete match in-process (queue -> fill -> bots -> moves -> chat -> resign -> rejoin -> spectate); the disconnect hook; the network boundary (any payload, any ack, nothing escapes as an exception); and THE MATCHMAKING ISOLATION: the Bughouse queue next to the 4 Player Chess, 4 Player Giveaway and Chaturaji queues, all served by one `io` at the same time control. |
| `test-bughouse-bot.mjs` | `test:bughouseBot` | 7 | the generated bot on this repo's dependencies: 2,171 seeded decisions (226 drops) all inside the engine's legal lists, client / mirror PARITY (the same position, strength and seed give the same action as the app's bot), 24 mixed-strength matches that all end with conservation intact and nothing refused, and the decision budget at every tier (below). |
| `test-bughouse-test-switches.mjs` | `test:bughouseTestSwitches` | 41 | `BUGHOUSE_TEST_SEED` held to CHECKLIST section 7: unset injects nothing; `NODE_ENV=production` ignores it with ONE warning that does not print the value (also on a real production-mode process); honoured outside production with a validated value (1..2,147,483,647); a seeded server places the seats the same way twice; the module reads only this variable and `NODE_ENV`; it appears in no workflow, `.env.example` or config; the timing overrides are the 4-seat games' two (Bughouse adds no variable). |
| `test-bughouse-online.mjs` | `test:bughouseOnline` | **80** (+3 conditional, counted apart) | THE REAL-SOCKET e2e against a running server (needs `FOUR_GRACE_MS=1500 FOUR_FILL_MS=8000`): up to four independent socket.io-client players and seat-less spectators; after every commit all players and the spectator hold byte-identical snapshots with the same `seq`; a fill, a whole match, a takeover and a rejoin, a match decided on board B, and team chat / quick messages with EVERY socket's events recorded (partner only). The total is the same on every run; the 3 checks whose number depends on what the unseeded bots and seats did are `checkConditional`. |
| `nightly-fuzz-bughouse.mjs` | (inside `nightly-fuzz-online.mjs`, last argument) | 40 matches | the STRICT online fuzz: four players plus a spectator on real sockets, positions tracked with the APP's engine (independent of the server's mirror); illegal / wrong-board / out-of-turn / bad-drop requests refused with a reason from the closed list and the room untouched; chat and quick recipients compared on all five sockets; disconnect, takeover and rejoin cycles; resignations; any deviation fails the run. Last run: 40 / 40 matches, 2,242 plies (180 drops), 1,913 refusals, 96 team chat lines, 101 quick messages, 11 disconnect / rejoin cycles (4 takeovers), 40 resignations, **0 unexpected issues**. |
| `test-rejoin-persist.mjs` | `test:rejoinPersist` | **73** (was 58) | + 15 checks: Bughouse restart as a NEW process within the grace (the same snapshot byte for byte, both boards, four clocks, pockets, the move log; a forged token is refused; the other seats never saw a bot take over; no token appears in anything another seat heard) and after a bot took the seat (hand-back: the bot's move is in the log and the other seats are told the seat is the human's again). |

**CI and nightly:** `.github/workflows/ci.yml` runs `sync:bughouse -- --check` and every new suite (the real-socket ones against the same dev server as the 4-seat e2e); `nightly.yml` passes the Bughouse fuzz its 40 matches (`... 3 40 40`). Neither sets any `BUGHOUSE_*` variable. **Changes to existing scripts:** `nightly-fuzz-online.mjs` (the Bughouse section), `rejoin-client-process.mjs` and `test-rejoin-persist.mjs` (the persisted rejoin), and the stray-variable scans of `test-auth-rate-limit.mjs` and `test-four-test-switches.mjs`, which now allow `scripts/test-bughouse-test-switches.mjs` (it names the other switches to scrub them from its child server's environment) - the same class of finding as in Chaturaji W5.

**The decision budget, as the server runs it** (the generated copy, best of 3 per decision, the machine quiet; 520-550 decisions per tier; p99 < 25 ms is asserted, the rest printed): ELO 400 p50 0.21 / p99 4.20 / max 4.38 ms; 800 0.26 / 4.64 / 6.46; 1200 0.32 / 4.12 / 4.39; 1700 1.44 / 4.30 / 5.82; 2000 1.65 / 4.44 / 5.31; 2400 1.73 / 4.73 / 5.72; 3000 2.10 / 4.97 / 6.31. With other work on the machine the same script printed p99 10.6-12.9 and max up to 17.6 ms.

**Load per room** (risk 12; a script outside the repo, one human seat driven by the bot function + three server bots on a manual clock, 6 matches per row): a `bug_state` is 1,173-1,185 bytes on average (1,394 at most; 830 at the start); about 1.4-2.9 ms of CPU per commit; so a real room (about 0.5 commits per second) costs roughly 0.1-0.15 % of a core and sends about 2.4 KB/s to its four sockets. Arithmetic on measured parts, not a load test: the figure to watch in production is event-loop lag (a bot decision is a synchronous stall of at most about 7 ms quiet / 22 ms busy).

**Mutation** (the app's harness, a COPY of this repo, `bughouse-w2-server.config.cjs`, run from the app repo): **372 mutants of the room manager, the matchmaker, the handlers and the config numbers: 354 killed, 18 proven equivalent** over 19 chunks of at most 20 (67-263 s each, every baseline green, none timed out). Every equivalent carries "EQUIVALENT" and its reason in its name and the proof is pinned by a test (a negative timer delay clamp that never acts - every armed delay is pinned non-negative; a fired timer handle that the next line replaces; `verifyToken` itself refusing a non-string or empty token; a finished room already removed from the map; a bot seat that has no socket; `voidMatch` never answering null after the guards; ...). The first run had 41 survivors: 23 were real gaps (stale callbacks, live-timer counts, a late flag re-arm, an unknown token, the spectate snapshot shape, the quick window and duplicate, matchmaker lobby cleanup and label, handler ack positions, the late refusal, stop-spectating, the room hook) and were killed by new checks; 18 were equivalent. The bot is mutated in the app repo (section 36 there: 150 mutants, 138 killed, 12 equivalent).

**Gates, final commit** (all on private ports 3191 / 3192, `BACKEND_URL` set for every step; never :3000 / :8081 / :8082, Neon or Render): `tsc` clean; `sync:fourplayer --check` and `sync:bughouse --check` (12 files) in sync; every existing suite at its count - sync 117, parity 70, rooms 237, bots 160, matchmaking 74, handlers 61, giveaway 89, Chaturaji 121, repetition 86, rejoin-finished 42, atomic 34, duck 41, spell 27, horde 38, crazyhouse 85, unlimited 24, Fog of War castling 61 and notation 35 (the other four Fog of War scripts print no total and pass), `authRateLimit` 43, `fourTestSwitches` 73, attemptLimiter 87, joinChallengeLimit 14, `check:productionInstall` OK; the new suites at the counts above (bughouseSync 70, lockstep 9); the real-socket e2e: the 4-seat **427** (conditional 5; with the second server on 3192 for the real 30 s fill guard, as CI does - without it the script prints 422 and says the guard is skipped), the 2-player e2e **350**, tournaments **40**, **Bughouse 80 (+3 conditional) in three identical runs**, the persisted rejoin **73**; the nightly fuzz section 40 / 40, 0 issues; the new suites 10 of 10 green in a row and green under a busy thread per CPU. The local database ends with the 7 accounts it started with (before 7, after 7).

**W3a audit of the server's "equivalent" mutants (the app's TESTING.md section 37).** Three labels were wrong and are now killed: the delay clamp in `armClockTimers` (a broadcast slower than a clock's remaining time leaves its deadline behind the second clock read), the "no legal action" report of `playBotTurn` (reachable by a white-box state) and the matchmaker's stale-lobby guard (the existing white-box `onFillTimer` calls kill it). `test-bughouse-rooms.mjs` gained two checks: **259** (was 257); no other count changed (messages 81, matchmaking 82, handlers 64, test switches 41, sync 70, lockstep 9). The config has 19 "EQUIVALENT" server mutants, not 18; 16 stand.

## 41. Bughouse W6 - friend rooms (branch `paired/bughouse`; the app's TESTING.md section 48, command #32)

**What is here.** `src/game/bughouseFriendRooms.ts` (the room manager: create / join / leave / start / expiry / sweep, one room per user, a cap of 500, everything injected - notify, start, enqueue, the clock), `src/game/bughouseRoomLimiter.ts` (the join limiter on the shared `AttemptLimiter`: socket 5 / 5 min + 5 min cooldown, user 10 / 15 min, address 30 / 15 min as literals), the four `bug_room_*` events in `bughouseHandlers.ts`, `src/game/bughouse/roomWire.ts` (GENERATED from the app: `npm run sync:bughouse`), and in the matchmaker (`bughouseMatchmaking.ts`) the team-aware `placeGroups` (a pair takes seats 0 + 3, the earlier of two pairs; solos / bots the other team) and the new meaning of `leave` for a pair: the WHOLE entry is cancelled and `onGroupCancelled(leaver, others)` says who. The second Bughouse test-only switch is `BUGHOUSE_ROOM_TTL_TEST_MS` (1000..600000, ignored in production with one value-less warning, set only by the tests that start a child server; `bughouseTestSwitches.ts`).

**Tests (all in CI).** `npm run test:bughouseFriendRooms` 109 (the manager on a fake clock: each limiter scope and its boundary, every leaving case, expiry, cap, the one error, a pair that starts a match inside `enqueue`), `test:bughouseMatchmaking` 107 (every placement enumerated), `test:bughouseFriendOnline` 40 (real sockets against servers of its own, registers and deletes throw-away accounts, checks that no code is in any server log), `test:bughouseTestSwitches` 64, `test:bughouseHandlers` 64. `npm run bughouseFriendBuddy -- <code>` is the friend for a phone (local backend only).

**One bug the real-socket test found:** the room was marked "queued" only after `enqueue` returned, but a pair that completes a table starts its match inside `enqueue`, so `matchStarted` found an open room and left it (the code survived its match). Fixed and pinned in the unit test.

## 42. Command #33 - a bare `npm ci` leaves a working Prisma client (B) and Bughouse W7, the real-socket scenarios (C) (branch `paired/bughouse`; the app's TESTING.md section 49)

### B. Prisma after `npm ci`

**The failure.** After a clean `npm ci` on the owner's laptop the server died with "@prisma/client did not initialize yet. Please run prisma generate"; `npx prisma generate` fixed it by hand. CI never saw it because `ci.yml` runs `npx prisma generate` right after `npm ci`. The generated client (`node_modules/.prisma/client`) exists only if somebody generates it, and since command #31 npm 11 does not run a DEPENDENCY's install script unless `allowScripts` approves it by name and version (a script that is skipped or approved for another version leaves no client and no error).

**The fix.** The project's OWN `postinstall` (`scripts/prisma-generate.mjs`) runs the locally installed Prisma CLI against `prisma/schema.prisma`. A project's own lifecycle scripts are not governed by `allowScripts`, so the client exists after every `npm ci` whatever the npm version or policy; a failed generation fails the install loudly. `check-production-install.mjs` copies the script into its temporary tree (`NODE_ENV=production`, no devDependencies: still green).

**The guard.** `npm run check:cleanInstall` (`scripts/check-clean-install.mjs`) runs AFTER a bare `npm ci` and proves: `package.json` still has the postinstall; `new PrismaClient()` works; the server starts from source on a free port with placeholder settings and answers `GET /health`. CI runs it BEFORE its manual `prisma generate` step, and `security-audit` runs it right after its `npm ci` (its pinned steps are now `npm ci`, `npm run check:cleanInstall`, bare `npm audit`; `test:securityAudit` 33 checks). Proof of both directions on a scratch copy: with the postinstall the client is generated by `npm ci` alone; with `node_modules/.prisma` removed the check FAILS ("Cannot find module '.prisma/client/default'", the server does not answer).

### C. Bughouse W7 - the real-socket scenarios

**What was already there (W2, W4, W6) and stays:** `test:bughouseOnline` (fill, two humans + two bots, a takeover, team chat and quick messages on every socket, board B decides, hostile payloads, one lobby next to the 4 Player queue), `test:bughouseClient`, `test:bughouseFriendOnline`, and the 40-match strict Bughouse section of the nightly online fuzz (`nightly-fuzz-bughouse.mjs`: invariants on every snapshot, refusals, chat recipients on five sockets, disconnect / rejoin / takeover, mates, flags, resignations).

**New: `npm run test:bughouseSockets`** (`scripts/test-bughouse-sockets.mjs` + `scripts/lib/bughouse-rejoin-child.mjs`), against the running dev server (`FOUR_GRACE_MS=1500`; the fill wait only matters for scenario 6). Eight scripted scenarios, a FIXED total of **63** checks (55 before command #69 added scenario 8) plus **7 conditional** ones counted apart (the same on three consecutive runs): (1) a resignation from EACH of the four seats - the right team, loser seat and deciding board, one `bug_state` and one `bug_game_over` on every connection; (2) a capture on A and a drop on B - a drop before the capture is refused (`dropNotInPocket`) and changes nothing, the capture credits the PARTNER's pocket, the drop is then accepted, the conservation invariant on every snapshot, a capture and a drop of a piece the pocket does not hold sent in the same tick; (3) a FLAG on each board - two 1-minute matches (about 65 s of real time), the clock of the board nobody moves on runs out, the earliest deadline loses, and the mating move `Qh4#` sent after the flag is refused; (4) a takeover by a bot and the hand-back on EACH seat, the human returning from a NEW OS PROCESS that knows only the server address, room and token (an app that was killed), the rejoin snapshot reads back through the engine, a wrong token gets nothing, the last returning process resigns, a finished match answers its result to yet another process; (5) a late spectator and the active-games list (no token in it, gone after the end), a spectator cannot move / resign / chat / quick, a team-chat line reaches the sender and the partner only; (6) Bughouse next to 4 Player Chess, 4 Player Giveaway and Chaturaji, all four queues at once at one time control - four different rooms and no event of one protocol on a socket of another; (7) a whole natural game with four clients and a spectator - byte-identical snapshots at every seq, `seq` +1, the conservation invariant on every snapshot, one game over, the final snapshot reading back through the engine; (8, command #69, runs first) the same seat's token rejoined from a SECOND live socket (another tab / device of the account) - the first socket hears `bug_seat_taken_over { roomId }` once and nothing else does, its next `bug_move` is refused (`noGame`) and changes nothing, the second socket's move is accepted, the first socket's later disconnect does not mark the seat offline.

**Found while writing it:** eight players queueing for one control at once are dealt into the two matches in ANY order (the first version of the flag scenario queued two groups together and its seats did not match its rooms): a scenario that needs a known table starts one group after the other (the fourth player starts the match at once). A takeover scenario that disconnects the seats one after the other cannot use the original sockets as its watcher (they are gone): a spectator that stays is told every seat change.

**Wiring.** `ci.yml` runs it after `test:bughouseOnline` on the same dev server; `nightly.yml` runs it after the online fuzz (its own step, `continue-on-error`, part of the "fail the job" condition). The fuzz (40 matches, strict) already covered the "nightly fuzz section" of the W7 row. **Not in W7:** the constructed start positions (promotion, a counterfeit, a drop mate) and the browser scenarios are W8; mutation is W9.

## 43. Command #34 - Bughouse W8, the browser end-to-end (branch `paired/bughouse`; the app's TESTING.md section 50, BUGHOUSE_SPEC.md section 9)

`npm run test:e2eBrowserBughouseW8` (`scripts/e2e-browser/bughouse-w8.mjs`, helpers in `bughouse-kit.mjs`; `E2E_ONLY=A` or `B`, `E2E_WEBDIR=<exported dev build>`, `E2E_BROWSER_PATH=/opt/pw-browsers/chromium` on the cloud VM). It starts its own backend (3191) and static app (8087) through `stack.mjs`, which now takes `bugSeed`: the suite seeds its own server child with the existing guarded `BUGHOUSE_TEST_SEED` (seats and bots are the same every run; `test:bughouseTestSwitches` was taught that `stack.mjs` and the suite may name it and that no workflow may). Scenario A (four humans, 24 checks) and B (the friend flow, 7 checks): see BUGHOUSE_SPEC.md W8. A check inside a loop does not count, so the printed total is the same on every run: **31 checks, three consecutive runs, no retry**. Wired in `nightly.yml` (W4's `test:e2eBrowserBughouse` too, which had no workflow; about 6 minutes; part of the "fail the job" condition); not per push (the web export alone is a minute or more).
**What it found:** a tap at a coordinate outside a short window (a 915 x 412 landscape phone) goes nowhere, so the helper scrolls the element into view first. **Not built:** see the W8 entry (constructed start positions, `stuck`/flag in the browser, premove-drop cancel on two pages, five-variant mixing, CDP two-finger in this suite).

## 44. Command #35 - every time control, the generalised friend-room manager, the 4-seat friend rooms (branch `paired/bughouse`; the app's TESTING.md section 51, CHECKLIST 22)
- **Time controls on the server.** All 21 controls of the app's list are accepted everywhere: Crazy Bughouse (`BUGHOUSE_TIME_CONTROLS` has 21, mirrored; `initialMs 0` = no clock, `runningClocks` empty), the 4-seat games (`validateFourTimeControl`: 0 | 0, live 1 - 60 min with 0 - 30 s, 1 - 14 whole days; a room with `initialSeconds 0` has a disabled clock and arms no timer; bot pace is not "bullet" for 0 or Daily), the 2-player server (`isValidTimeControl` refuses above 14 days; a Daily game has no abandonment forfeit, `isDailyTimeControl`). **Daily is in memory**: a restart ends it (persistence not built; the plan and size are in the app's TESTING.md section 51).
- **Tests.** In-process: `test:bughouse` (section 3: unlimited and Daily on the engine), `test:fourplayerRooms` (0c), `test:fourplayerMatchmaking` / `Handlers` / `Rooms`, `test:bughouseRooms` / `Matchmaking` / `Handlers` / `FriendRooms` (their "outside the six" refusals became "outside the app's list"). NEW real-socket: `test:timeControlsSockets` (own server on a free port; 137 checks: 21 controls x 2-player Quick Match and Challenge, x 3 four-seat games, x Crazy Bughouse, and the refusals) and `test:fourFriendRooms` (manager + sockets). Both are CI steps.
- **`src/game/friendRooms.ts`: the ONE friend-room manager and limiter.** Generic over the time control, an extra record and the view; `maxMembers` 2 (Bughouse: `bughouseFriendRooms.ts`, a thin subclass with the W6 wire; the pair queue; every W6 check unchanged) or 4 (`fourPlayerHandlers.ts`: `four_room_*`, the friends are seated at random, bots fill every empty seat, 'queue' refused). The sentences that name the game, the view and the start are injected; the code, the 10-minute life, the cap, one room per user, the limiter (5 / 5 min per socket then a 5-minute cooldown, 10 / 15 min per user, 30 / 15 min per address; one instance per family) and every leaving case are shared.
- **Mutation** (`scripts/mutation/configs/friend-rooms-generic.config.cjs` in the app repo; chunks of 20 and 120 s per mutant): first run: chunk 1 18 killed / 2 survived, chunk 2 17 / 3, chunk 3 not run (the baseline was red: a loop in my own new test - a fixed random source gave every room one code); after the pins below and the fix, the second run: chunk 1 19 / 1, chunk 2 20 / 0, chunk 3 3 / 6, and the six of chunk 3 (Daily forfeit, Daily's one-day boundary both ways, the 14-day limit both ways, the bot pace) were killed by section 5 of `test:unlimited` (re-run with `--match`: all killed). **Final: 48 of 49 killed, 1 EQUIVALENT with its proof pinned.** Survivors: "a queued room can be joined" (observable only with a pair queue AND a free slot: pinned with a three-member room and a queue), "the host joins their own room" in its user and socket halves (**EQUIVALENT**: a member's socket and user are already mapped to the room, so the earlier "you already have an open room" answer is what a host joining their own code gets; pinned by two checks), "a room of five / of one is accepted" (pinned: the constructor refuses 0, 1, 5, 2.5, NaN, text), "the seats are not shuffled" (pinned with a fixed random source: the host sits in seat 3).
- **Cost of the generalised Join by Code** (app): a code of the second or third kind counts as a failed guess against the first one or two services' limiters (each its own). A friend joining one room costs at most two failures of five.

## 45. Command #35b - the Bughouse close-out (branch `paired/bughouse`; the app's TESTING.md section 52, CHECKLIST 23)
- **`scripts/premove-opponent.mjs`** (+ `npm run test:premoveOpponent`, 10 guard checks, a CI step): the scripted 2-player guest of the Android end-to-end run. It joins the phone's Classic challenge by code and answers each of the phone's two moves `--delay` ms later (default 9000) with a move that makes the phone's premove illegal - it blocks the premoved pawn, then captures the premoved piece - for BOTH colours (the server flips a coin). Local backend only (a non-local `BACKEND_URL` exits 2 without echoing it), a closed code alphabet, bounded delay and hold. Run against the real server in this session with a stand-in phone: both colours, both rounds, as scripted. `backend.sh premove-opponent <code>` (app repo) starts it; `backend.sh stop` ends it.
- **Browser suite, `bughouse-w8.mjs`: scenarios C and D** (`E2E_ONLY=C,D`, 15 checks, no retry; A + B keep their 31). C: four pages; seat 0 wins a pawn (1. e4 d5 2. exd5), it lands in seat 3's pocket; seat 3 queues a pawn drop on e4 while White has not moved on board B; seat 2 plays e2-e4; the dropper's page shows `PREMOVE_NOTICE.squareOccupied` (imported from the app, not retyped), no `drop` event ever reached the server, the pawn is still in the pocket, no other page shows a sentence, and the sentence is gone after the dropper's next move. D: four pages, a 1 minute game, nobody moves, the server ends it by a flag, the flagged seat's team is not the winner, all four cards say the server's winner, both boards of all four screens equal the final position.
- **`nightly.yml`**: a `paired/X` branch now runs against the EM-Chess branch of the same name (the rule of `ci.yml`); before, a manual run on `paired/bughouse` tested the frontend's default branch.
- **CI was red from `cf044fb`**: `test-bughouse-friend-online.mjs` pinned "Sign in to play Bughouse with a friend." after the sentence became "...Crazy Bughouse..." (a mirrored file); the job stops at its first failing step. Fixed; every suite after it was run locally (`rejoinPersist` with the CI-style server: 73 checks; `userCleanup` 38; `authRateLimit` 43; `fourTestSwitches` 73; `attemptLimiter` 87; `joinChallengeLimit` 14; `trustProxy` 79; `e2eBrowserOptions` 11; `premoveOpponent` 10; `securityAudit` 33).

## 46. Command #92 - the 3 Player Chess server (branch `paired/three-player-chess`; the app's TESTING.md section 63, MULTISEAT_SPEC.md section 16)
- **`npm run sync:multiseat`** (`-- --check` in CI) copies the engine, the bot and the wire contract; the list is the app's `src/logic/multiSeat/MIRRORED_TO_BACKEND.json`. A mirrored file may import only mirrored files (the 4 Player list counts too).
- **Only bots left (command #97c, USER DECISION 2026-12-31, MULTISEAT_SPEC.md Q9)**: `MultiSeatRoomManager.commit` ends the game in the same step that puts the last active human out (`endWithOnlyBots`, reason `onlyBots`: the active bots
  share first place). `scripts/multiseat-only-bots.mjs` has the scenarios once for 3, 5 and 6 seats (resignations one by one, mate, flag, abandonment, one bot = it has won); `test:multiseat` and `test:multiseatFiveSix` call it. A test that
  wants bots to go on playing must keep a human in the game.
- **`npm run test:multiseat`** (119 checks, fake timers, no server): the generator on broken copies, seeded whole games in lockstep with the app's engine, rooms (commit, seat, clocks, flag, resign twice, grace, nobody connected, Daily, rejoin, spectators, chat, retention), bots, the lobby of three.
- **`npm run test:multiseatHandlers`** (50 checks): real sockets on a server of its own on a free port with every family registered: the queue, a friend room with a bot, a foreign seat, rejoin, a spectator, one account one seat across families.
- **`SeatMatchmaker`** (`fourPlayerMatchmaking.ts`) is now the lobby for any number of seats and `FourPlayerMatchmaker` its 4-seat case: after a change there run `test:fourplayerMatchmaking` too.
- `chooseMultiSeatBotMove` on the server is capped at 1500 (`multiSeatConfig.ts`): the longest decision measured was 59 ms there and 298 ms at 2400, on the one thread every room shares.
- Importing the app's `multiSeat/index.ts` from a `tsx` script gives no named exports (an `export *` barrel read as CommonJS): import `game.ts` and `state.ts` directly.
