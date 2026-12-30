/**
 * 4 Player Chess ONLINE - the matchmaker (workstream W4; design in FOUR_PLAYER_ONLINE_SPEC.md §7).
 *
 * A SEPARATE class from the 2-player `Matchmaker` (which is untouched): that one pairs two sockets, this one forms a lobby of up to four
 * humans per time control and tops it up with bots. It owns the queue and the fill timer and nothing else - it neither knows sockets nor the
 * room manager: starting a game and notifying a queued socket are INJECTED (`startGame`, `notify`), which is what lets the tests drive the
 * whole thing with fake timers and no network.
 *
 * THE RULES (decisions A1-A5, and the six details confirmed on the spec):
 *  - One lobby per time control AND VARIANT (`initialSeconds|incrementSeconds|ffa` / `...|giveaway`); lobbies never mix - a 4 Player Chess player and a
 *    4 Player Giveaway player can never be matched - and a socket is in at most ONE lobby.
 *  - The 4th human to arrive starts the game at once (the first four, FIFO).
 *  - With >= FOUR_MIN_HUMANS (2) queued, a fill timer of FOUR_FILL_WAIT_MS (30 s) starts - from the moment the lobby FIRST holds two
 *    humans, not from each player's own join, so a player who waited alone is not penalised and a late second player does not trigger an
 *    instant one-human-plus-bots start. At expiry every queued human (2 or 3) plus bots to make four play.
 *  - Dropping below two cancels the timer; reaching two again restarts it from zero. A lone human waits indefinitely.
 *  - Every change is pushed to the whole lobby as `four_queue_update { queued, fillInMs }` (`fillInMs` null while there is no timer).
 *  - Seats are assigned by a uniform random shuffle (crypto RNG): Red moves first, so the order is a fairness matter.
 *  - Time controls outside the live range ("No time limit", Daily, ...) are refused (the shared validator).
 *
 * If starting a game throws, the humans are put BACK at the front of their lobby (and the timer is re-evaluated) instead of vanishing from
 * the queue with no game: a bug must never silently eat a lobby.
 *
 * ANY NUMBER OF SEATS (command #92). The lobby is `SeatMatchmaker`, told how many seats a game has, which variants exist and from how many humans the bots may fill the rest (null = never:
 * only a full table of humans starts). `FourPlayerMatchmaker` is that class with the rules above; 3, 5 and 6 Player Chess are the same class with as many seats and no fill (multiSeatHandlers.ts).
 */
import { randomInt as cryptoRandomInt } from 'node:crypto';
import { FOUR_BOT_ELO, FOUR_BOT_NAME, FOUR_MIN_HUMANS, resolveFourFillWaitMs } from './fourPlayerConfig.js';
import type { FourSeatSetup, FourSeatSetups } from './fourPlayerRooms.js';
import { validateFourTimeControl, validateFourVariant, type FourAck, type FourQueueUpdatePayload, type FourTimeControl, type FourValidation, type FourVariant } from './fourPlayerWire.js';

/** What makes a family's lobby its own. */
export interface SeatLobbyRules<V extends string> {
  /** Seats per game; this many humans start at once. A function when the family's games differ (3, 5 and 6 Player Chess). */
  seats: number | ((variant: V) => number);
  /** With this many humans waiting the fill timer runs and bots take the empty seats when it ends; null = bots never fill a queue. */
  minHumansToFill: number | null;
  validateVariant(value: unknown): FourValidation<V>;
}

export interface SeatQueueEntry<V extends string> {
  socketId: string;
  userId: string | null;
  /** Shown to the other players: a username, "Guest"... (resolved by the caller). */
  name: string;
  timeControl: FourTimeControl;
  timeControlLabel?: string;
  /** The game queued for; omitted when joining = 4 Player Chess. */
  variant?: V;
  joinedAt: number;
}
export type FourQueueEntry = SeatQueueEntry<FourVariant>;

export interface SeatMatchmakerDeps<V extends string, S extends readonly FourSeatSetup[]> {
  /** Starts a game with the seats already shuffled. May throw: the humans are then put back in their lobby. */
  startGame(seats: S, timeControl: FourTimeControl, timeControlLabel: string | undefined, variant: V): void;
  /** Sends a queued socket its lobby's state. Must not throw (the matchmaker does not guard it). */
  notify(socketId: string, update: FourQueueUpdatePayload, variant: V): void;
  /** The fill wait in ms; default resolveFourFillWaitMs() (30 s, or the dev/test override). */
  fillWaitMs?: number;
  /** A uniform integer in [0, maxExclusive); default crypto.randomInt. Injected so a test can enumerate every shuffle. */
  randomInt?: (maxExclusive: number) => number;
}
export type FourMatchmakerDeps = SeatMatchmakerDeps<FourVariant, FourSeatSetups>;

interface Lobby<V extends string> {
  key: string;
  timeControl: FourTimeControl;
  variant: V;
  entries: SeatQueueEntry<V>[];
  timer: ReturnType<typeof setTimeout> | null;
  timerStartedAt: number;
}

const keyOf = (tc: FourTimeControl, variant: string): string => `${tc.initialSeconds}|${tc.incrementSeconds}|${variant}`;

/** Fisher-Yates with an injectable uniform integer source: every permutation is reachable and, with a uniform source, equally likely. */
export function shuffled<T>(items: readonly T[], randomInt: (maxExclusive: number) => number): T[] {
  const out = items.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

export class SeatMatchmaker<V extends string, S extends readonly FourSeatSetup[] = FourSeatSetup[]> {
  private lobbies = new Map<string, Lobby<V>>();
  private socketToKey = new Map<string, string>();
  private readonly fillWaitMs: number;
  private readonly randomInt: (maxExclusive: number) => number;

  constructor(
    private rules: SeatLobbyRules<V>,
    private deps: SeatMatchmakerDeps<V, S>
  ) {
    this.fillWaitMs = deps.fillWaitMs ?? resolveFourFillWaitMs();
    this.randomInt = deps.randomInt ?? ((n) => cryptoRandomInt(n));
  }

  /** Queues a human. One entry per socket across ALL lobbies; the time control must be inside the live range. */
  join(entry: Omit<SeatQueueEntry<V>, 'joinedAt'>): FourAck {
    const timeControl = validateFourTimeControl(entry.timeControl);
    if (!timeControl.ok) return timeControl;
    // EQUIVALENT-MUTANT NOTE (W4 socket-level set, "the variant is not validated"): over a real socket the handler's shared validator refuses an unknown variant BEFORE
    // the matchmaker is reached, so this is a second line of defence for direct callers; it is pinned in-process (test-fourplayer-giveaway.mjs section 5 joins the matchmaker directly) and killed there.
    const variant = this.rules.validateVariant(entry.variant);
    if (!variant.ok) return variant;
    if (this.socketToKey.has(entry.socketId)) return { ok: false, error: 'You are already in a queue.' };

    const key = keyOf(timeControl.value, variant.value);
    let lobby = this.lobbies.get(key);
    if (!lobby) {
      lobby = { key, timeControl: timeControl.value, variant: variant.value, entries: [], timer: null, timerStartedAt: 0 };
      this.lobbies.set(key, lobby);
    }
    // EQUIVALENT-MUTANT NOTE (W2 set, "entries forget their variant"): the entry's own `variant` is informational - the lobby (keyed by it) is what `start` and `restore` read,
    // so storing the normalised value on the entry changes nothing observable today; it is kept so a queue entry always says what it queued for.
    lobby.entries.push({ ...entry, timeControl: timeControl.value, variant: variant.value, joinedAt: Date.now() });
    this.socketToKey.set(entry.socketId, key);

    if (lobby.entries.length >= this.seatsOf(lobby)) this.start(lobby);
    else {
      this.rearmTimer(lobby);
      this.notifyLobby(lobby);
    }
    return { ok: true };
  }

  /** Removes a socket from its lobby (a no-op if it is not queued). Safe to call on every disconnect. */
  leave(socketId: string): boolean {
    const key = this.socketToKey.get(socketId);
    if (key === undefined) return false;
    this.socketToKey.delete(socketId);
    const lobby = this.lobbies.get(key);
    if (!lobby) return true;
    lobby.entries = lobby.entries.filter((e) => e.socketId !== socketId);
    this.rearmTimer(lobby);
    if (lobby.entries.length === 0) this.lobbies.delete(key);
    else this.notifyLobby(lobby);
    return true;
  }

  isQueued(socketId: string): boolean {
    return this.socketToKey.has(socketId);
  }

  /** Whether the account waits in some lobby from a socket OTHER than `exceptSocketId` (one account, one seat: accountSeats.ts). */
  holdsAccount(userId: string, exceptSocketId: string): boolean {
    for (const lobby of this.lobbies.values()) {
      if (lobby.entries.some((e) => e.userId === userId && e.socketId !== exceptSocketId)) return true;
    }
    return false;
  }

  /** Total humans waiting, over every lobby. */
  size(): number {
    return this.socketToKey.size;
  }

  /** Humans waiting in the lobby for this time control and variant. */
  lobbySize(timeControl: FourTimeControl, variant: V): number {
    return this.lobbies.get(keyOf(timeControl, variant))?.entries.length ?? 0;
  }

  private seatsOf({ variant }: Lobby<V>): number {
    const { seats } = this.rules;
    return typeof seats === 'function' ? seats(variant) : seats;
  }

  /** Whether the lobby holds enough humans for the bots to fill the rest (never, in a family whose queue takes humans only). */
  private mayFill(lobby: Lobby<V>): boolean {
    return this.rules.minHumansToFill !== null && lobby.entries.length >= this.rules.minHumansToFill;
  }

  /** The fill timer exists exactly while the lobby holds at least `minHumansToFill` humans: started the moment it first does (and not restarted by
   * the next join), cancelled the moment it stops. */
  private rearmTimer(lobby: Lobby<V>): void {
    if (this.mayFill(lobby)) {
      if (!lobby.timer) {
        lobby.timerStartedAt = Date.now();
        lobby.timer = setTimeout(() => this.onFillTimer(lobby), this.fillWaitMs);
      }
    } else if (lobby.timer) {
      clearTimeout(lobby.timer);
      lobby.timer = null;
    }
  }

  /**
   * The fill timer fired. EQUIVALENT-MUTANT NOTES (W4 mutation set): both halves of the guard are second lines of defence - `rearmTimer` clears this
   * timer whenever the lobby changes or drops below two, and a replaced lobby's timer is cleared with it - so the callback only ever sees its own,
   * still-qualifying lobby; removing either half changes nothing observable.
   */
  private onFillTimer(lobby: Lobby<V>): void {
    lobby.timer = null;
    if (this.lobbies.get(lobby.key) !== lobby || !this.mayFill(lobby)) return;
    this.start(lobby);
  }

  private fillInMs(lobby: Lobby<V>): number | null {
    return lobby.timer ? Math.max(0, this.fillWaitMs - (Date.now() - lobby.timerStartedAt)) : null;
  }

  private notifyLobby(lobby: Lobby<V>): void {
    const update: FourQueueUpdatePayload = { queued: lobby.entries.length, fillInMs: this.fillInMs(lobby) };
    for (const entry of lobby.entries) this.deps.notify(entry.socketId, update, lobby.variant);
  }

  /** Takes every queued human of the lobby (at most one per seat), adds bots up to the number of seats, shuffles, and starts the game. */
  private start(lobby: Lobby<V>): void {
    if (lobby.timer) clearTimeout(lobby.timer);
    lobby.timer = null;
    const seatCount = this.seatsOf(lobby);
    const entries = lobby.entries.splice(0, seatCount);
    for (const e of entries) this.socketToKey.delete(e.socketId);
    if (lobby.entries.length === 0) this.lobbies.delete(lobby.key);

    // (a guest's seat carries no userId at all; a signed-in one carries it for hasLiveSeatFor - one account, one seat)
    const humans: FourSeatSetup[] = entries.map((e) => ({ kind: 'human', socketId: e.socketId, name: e.name, ...(e.userId ? { userId: e.userId } : {}) }));
    const bots: FourSeatSetup[] = Array.from({ length: seatCount - entries.length }, () => ({ kind: 'bot', socketId: null, name: FOUR_BOT_NAME, elo: FOUR_BOT_ELO, botReason: 'fill' }));
    const seats = shuffled([...humans, ...bots], this.randomInt) as readonly FourSeatSetup[] as S; // (exactly `seatCount` of them: S is that tuple)
    try {
      this.deps.startGame(seats, lobby.timeControl, entries[0]?.timeControlLabel, lobby.variant);
    } catch (err) {
      console.error(`[fourMatchmaker] starting a game for lobby ${lobby.key} failed; the ${entries.length} humans stay queued:`, err);
      this.restore(lobby, entries);
    }
  }

  /** Puts humans back at the FRONT of their lobby (a failed start) and re-evaluates the timer.
   * EQUIVALENT-MUTANT NOTE (W4 set, "restored humans go to the back of the queue"): `unshift` vs `push` is unobservable today - a start takes every
   * entry it will ever take, `restore` runs synchronously right after it, and nothing can join in between - so the lobby is empty and the order is
   * moot. `unshift` is kept because it is the right behaviour the moment a start can be asynchronous. */
  private restore(lobby: Lobby<V>, entries: SeatQueueEntry<V>[]): void {
    let target = this.lobbies.get(lobby.key);
    if (!target) {
      target = lobby;
      this.lobbies.set(lobby.key, target);
    }
    target.entries.unshift(...entries);
    for (const e of entries) this.socketToKey.set(e.socketId, lobby.key);
    this.rearmTimer(target);
    this.notifyLobby(target);
  }
}

/** The 4-seat family's lobby: four seats, bots fill from FOUR_MIN_HUMANS on, a join that names no variant is 4 Player Chess. */
export class FourPlayerMatchmaker extends SeatMatchmaker<FourVariant, FourSeatSetups> {
  constructor(deps: FourMatchmakerDeps) {
    super({ seats: 4, minHumansToFill: FOUR_MIN_HUMANS, validateVariant: validateFourVariant }, deps);
  }

  override lobbySize(timeControl: FourTimeControl, variant: FourVariant = 'ffa'): number {
    return super.lobbySize(timeControl, variant);
  }
}
