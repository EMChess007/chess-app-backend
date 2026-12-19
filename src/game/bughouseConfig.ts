/**
 * Bughouse ONLINE - server tunables (hand-written; the limits that CLIENT AND SERVER share - the six time controls, the chat length, the id length, the ten quick-message codes -
 * live in the generated `bughouse/wire.ts`, one definition for both sides). See BUGHOUSE_SPEC.md HP2, HP5, HP10 and decisions B17, B19, B22.
 *
 * The numbers deliberately mirror the 4-seat games' (fourPlayerConfig.ts) where the spec says "as the 4-seat games" - the same 45 s grace, 30 s fill wait, 5-minute retention - but are
 * NEW constants here: fourPlayerConfig.ts is not touched by Bughouse, so a change to one mode's number can never move the other's.
 */

import { bughouseControlLabel } from './bughouse/rules.js';

/** How long a finished match's RESULT stays available to a late `bug_rejoin` (B22). */
export const BUG_FINISHED_RETENTION_MS = 5 * 60 * 1000;

/** Team chat: a seat may send at most one line per this long (the same limit as the 4-seat chat). */
export const BUG_CHAT_MIN_INTERVAL_MS = 1000;

/** Quick messages (HP10): at most one per 1.5 s and 8 per 10 s per seat; the same code again within 1 s is a duplicate. Excess is refused, never queued. */
export const BUG_QUICK_MIN_INTERVAL_MS = 1500;
export const BUG_QUICK_WINDOW_MS = 10_000;
export const BUG_QUICK_WINDOW_MAX = 8;
export const BUG_QUICK_DUPLICATE_MS = 1000;

/** `bug_move` / `bug_drop` rate limit per seat: at most `max` calls (legal or not) in any `windowMs`. */
export const BUG_ACTION_RATE_LIMIT = { windowMs: 1000, max: 10 } as const;

/** Display names are cut to this length. */
export const BUG_NAME_MAX_LENGTH = 40;

/** How long a disconnected human's seat is left alone (its clock keeps running) before a bot takes it over (B19). The human can take it back by rejoining until the match ends. */
export const BUG_TAKEOVER_GRACE_MS = 45_000;

/** How long a match with no original human connected is kept before it ends `voided` (rule 22). */
export const BUG_ALL_GONE_MS = 45_000;

/** The strength of a bot that FILLS a seat or TAKES OVER one: fixed Amateur for v1. The bot's cost does not grow with the strength dial (bughouse/bot.ts), so there is no clamp. */
export const BUG_BOT_ELO = 1200;
export const BUG_BOT_NAME = 'Bot (Amateur)';

/**
 * Bot PACING (command #71e, the user's decision: bots play at a human-like pace in the real app, not a test-only switch). The decision itself takes a few milliseconds; this is only how
 * long a bot waits before it moves. It used to be a flat 450 ms (200 ms in bullet) whatever the control, so two bots on one board finished a 60-minute game in 1-2 minutes, which also
 * ended the match for the humans on the other board and left the online screen never idle. Now, per move (`bugBotThinkMs`):
 *
 *   base   = initial / 60 + increment / 2, kept inside 1 s .. 8 s ("No time limit", which has no clock: 5 s)
 *            -> 1 min 1 s, 1 | 1 1.5 s, 2 | 1 2.5 s, 3 min 3 s, 3 | 2 4 s, 5 min 5 s, 5 | 2 6 s, 5 | 5 7.5 s, 10 min and longer (Daily too) 8 s
 *   spread = base x 0.8 .. 1.2, SEEDED by the match's sequence number and the seat (no random stream: the same position gives the same pause on the server and in the Local game, and
 *            the bots' move choices draw nothing extra), then never under the 1 s floor -> a bot never moves "instantly" at a normal clock, and never waits more than 9.6 s
 *   clock  = at most (own remaining - 1 s) / 30 + increment / 2: a bot that is low on time speeds up (below the 1 s floor when it must), and the pause is always at least 1 s short of
 *            its own flag, so the pacing can never make a bot lose on time.
 */
export const BUG_BOT_THINK_MIN_MS = 1000;
export const BUG_BOT_THINK_MAX_MS = 8000;
export const BUG_BOT_THINK_UNLIMITED_MS = 5000;
/** The base is initial / this (a 60-move budget of the starting clock). */
export const BUG_BOT_THINK_INITIAL_DIVISOR = 60;
/** The spread: the base times 1 - this .. 1 + this. */
export const BUG_BOT_THINK_SPREAD = 0.2;
/** The clock budget: what is left (less the safety margin) shared over this many moves still to play. */
export const BUG_BOT_THINK_MOVES_TO_GO = 30;
/** A bot's pause always ends at least this long before its own flag would fall. */
export const BUG_BOT_THINK_SAFETY_MS = 1000;

/** A number in [0, 1) from a whole number (mulberry32's finaliser): the seeded spread of one bot move. */
function paceUnit(salt: number): number {
  let t = (salt + 0x6d2b79f5) | 0;
  t = Math.imul(t ^ (t >>> 15), 1 | t);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

/**
 * The pause before a bot's move, in whole milliseconds. `remainingMs` is what the bot's OWN clock shows when its turn starts; `salt` seeds the spread (the match's sequence number times
 * four plus the seat). The app's Local game (src/logic/bughouseLocal.ts `bughouseBotThinkMs`) is the same function with the same numbers; test-bughouse-rooms.mjs proves the two agree.
 */
export function bugBotThinkMs(timeControl: { initialMs: number; incrementMs: number }, remainingMs: number, salt: number): number {
  const { initialMs, incrementMs } = timeControl;
  const base =
    initialMs === 0
      ? BUG_BOT_THINK_UNLIMITED_MS
      : Math.min(BUG_BOT_THINK_MAX_MS, Math.max(BUG_BOT_THINK_MIN_MS, initialMs / BUG_BOT_THINK_INITIAL_DIVISOR + incrementMs / 2));
  const paced = Math.max(BUG_BOT_THINK_MIN_MS, base * (1 - BUG_BOT_THINK_SPREAD + 2 * BUG_BOT_THINK_SPREAD * paceUnit(salt)));
  if (initialMs === 0) return Math.round(paced); // no clock runs: nothing can flag
  const spare = remainingMs - BUG_BOT_THINK_SAFETY_MS;
  const budget = spare / BUG_BOT_THINK_MOVES_TO_GO + incrementMs / 2;
  return Math.max(0, Math.floor(Math.min(paced, budget, spare)));
}

/** A game needs at least this many humans to start (B17); the empty seats are filled with bots. Four humans start at once. */
export const BUG_MIN_HUMANS = 2;
/** How long the lobby of one time control waits, measured from the moment it first holds BUG_MIN_HUMANS, before the bots fill the rest. */
export const BUG_FILL_WAIT_MS = 30_000;
/** The largest `FOUR_FILL_MS` / `FOUR_GRACE_MS` override that is honoured (a typo like 3000000 must not silently make a lobby wait 50 minutes). */
export const BUG_OVERRIDE_MAX_MS = 600_000;

/** Each spectator costs one send per state, so a room has a ceiling. A spectator already watching a room is never refused by it. */
export const BUG_MAX_SPECTATORS_PER_ROOM = 50;
/** The active-games list is newest first and at most this long. */
export const BUG_ACTIVE_GAMES_LIST_MAX = 100;

/**
 * The rule behind the two timing overrides (a test/dev convenience, never a production knob; the rule of fourPlayerConfig.ts `envMsOverride`, CHECKLIST.md section 7):
 * `env[name]` is honoured ONLY when NODE_ENV is not 'production', ONLY for a plain decimal whole number of milliseconds, and ONLY in 1..max. Anything else - unset, production,
 * " 3000", "3e3", "0x10", "-5", "0", "1.5", "", too large - gives `fallback`.
 *
 * NO NEW VARIABLE. Bughouse reads the 4-seat games' two EXISTING overrides, `FOUR_FILL_MS` and `FOUR_GRACE_MS` (the real-socket tests already start their dev server with them), so that
 * Bughouse adds nothing to any workflow, `.env.example` or deployment config: CHECKLIST.md section 7 says a test-only switch is set only by the test stack's own process, and the one
 * new switch Bughouse does add - the seed, in bughouseTestSwitches.ts - follows that rule to the letter. The PRODUCTION numbers stay separate constants (45 s, 30 s).
 */
function envMsOverride(env: Record<string, string | undefined>, name: string, fallback: number, max: number): number {
  const raw = env[name];
  if (env.NODE_ENV === 'production' || raw === undefined) return fallback;
  if (!/^\d+$/.test(raw)) return fallback;
  const ms = Number(raw);
  return ms >= 1 && ms <= max ? ms : fallback;
}

/** The fill wait: BUG_FILL_WAIT_MS (30 s), unless `FOUR_FILL_MS=<ms>` says otherwise (never in production). */
export function resolveBugFillWaitMs(env: Record<string, string | undefined> = process.env): number {
  return envMsOverride(env, 'FOUR_FILL_MS', BUG_FILL_WAIT_MS, BUG_OVERRIDE_MAX_MS);
}

/** The takeover grace: BUG_TAKEOVER_GRACE_MS (45 s), unless `FOUR_GRACE_MS=<ms>` says otherwise (never in production). It exists so the real-socket tests can watch a disconnect -> takeover -> retake without waiting 45 s. */
export function resolveBugGraceMs(env: Record<string, string | undefined> = process.env): number {
  return envMsOverride(env, 'FOUR_GRACE_MS', BUG_TAKEOVER_GRACE_MS, BUG_OVERRIDE_MAX_MS);
}

/** "3 min", "3 | 2", "1 day", "No time limit" - the label the lists and the queue screen show (the engine's own function, so the app and the server cannot differ). */
export function bugTimeControlLabel(initialMs: number, incrementMs: number): string {
  return bughouseControlLabel({ initialMs, incrementMs });
}
