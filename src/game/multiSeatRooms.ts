/**
 * Multi-seat chess ONLINE (3, 5 and 6 Player Chess: a room's variant says how many seats it has) - the server's room manager (commands #92, #97; the app's MULTISEAT_SPEC.md sections 16, 20). It owns every live game of the family, is the SINGLE authority on the
 * position and the clocks, and speaks the `multi_*` protocol of `multiSeatWire.ts` (GENERATED from the app).
 *
 * THE 4 PLAYER PATTERN, ON ANOTHER ENGINE. The structure is that of fourPlayerRooms.ts (read its header first): one funnel (`commit`, the only place that changes `state`, `clocksMs` and `seq`), time
 * charged lazily from `turnStartedAt`, the seat taken from the SOCKET and never from the payload, a token that only its own seat ever sees, sends that cannot abort a commit, a result kept
 * for late rejoins. It is a class of its own and not a generic of `FourRoomManager` because that one is written against the 4-seat engine line by line (a status and points per seat, dead kings that
 * walk at random, a seat handed to a bot and back) and is pinned by its own suites; what IS generic is shared: the lobby (SeatMatchmaker), the friend rooms, the limits, the validators.
 *
 * WHO IS TO MOVE is the engine's answer: `playMove` / `removeSeat` return a settled state, so eliminated seats and stalemated ones (Q2) are already skipped and cost nobody time.
 *
 * LEAVING THE GAME. Resigning, a fallen flag and staying away all end in the engine's `removeSeat` (the pieces turn grey, Q3). A player who disconnects has the 4 Player grace (45 s, the clock runs
 * on) to come back; then the seat is out - actor `abandon`, for the engine a resignation - and no bot takes it over. Three limits of that rule:
 *   - a Daily control has no grace at all (as 2-player Daily): the clock of days decides;
 *   - while NOBODY is connected no seat is taken out: if that lasts FOUR_ALL_GONE_MS the game ends without a result ('abandoned'), and when somebody comes back first, every other player who is
 *     still away gets a new grace;
 *   - a player who is out may still rejoin, to watch.
 *
 * ONLY BOTS LEFT (command #97c, USER DECISION; MULTISEAT_SPEC.md section 10, Q9): the step that takes the last human seat out - resigned, out of time, away too long or mated - also ends the game, in
 * `commit`: result `onlyBots`, the active bots share first place. The bots used to play on, about two moves a second, for as long as somebody watched.
 *
 * RESIGN IS IDEMPOTENT: a client whose ack was lost sends it again after its reconnect. A seat that is out already is answered `ok` and nothing is published (the same for the sockets
 * of a game that this very resignation ended).
 *
 * NOT SAVED, like every 4-seat game (FOUR_PLAYER_ONLINE_SPEC.md C1): rooms live in memory, a restart ends them, nothing is written to the database and nothing is rated.
 */
import { randomUUID } from 'node:crypto';
import type { Server } from 'socket.io';
import {
  FOUR_ACTIVE_GAMES_LIST_MAX,
  FOUR_ALL_GONE_MS,
  FOUR_BOT_ELO,
  FOUR_CHAT_MIN_INTERVAL_MS,
  FOUR_FINISHED_RETENTION_MS,
  FOUR_FINISHED_SWEEP_INTERVAL_MS,
  FOUR_MAX_SPECTATORS_PER_ROOM,
  FOUR_MOVE_RATE_LIMIT,
  FOUR_NAME_MAX_LENGTH,
  fourBotThinkMs,
  resolveFourGraceMs,
} from './fourPlayerConfig.js';
import { fourControlLabel } from './fourPlayerRoomWire.js';
import type { FourSeatSetup } from './fourPlayerRooms.js';
import { normalizeFourChatText, validateFourId, validateFourTimeControl } from './fourPlayerWire.js';
import {
  chooseMultiSeatBotMove,
  endWithOnlyBots,
  findMove,
  isActive,
  legalMoves,
  moveText,
  playMove,
  removeSeat,
  serializePosition,
  startGame,
  type Move,
  type MultiSeatEvent,
  type MultiSeatState,
} from './multiSeat/index.js';
import { MULTI_DAILY_MIN_SECONDS, MULTI_SERVER_BOT_MAX_ELO } from './multiSeatConfig.js';
import {
  MULTI_SEATS,
  validateMultiMove,
  validateMultiVariant,
  type MultiAck,
  type MultiActiveGameSummary,
  type MultiActor,
  type MultiChatMessagePayload,
  type MultiGameOverPayload,
  type MultiLogEntry,
  type MultiRejoinAck,
  type MultiRoomState,
  type MultiSeatInfo,
  type MultiServerToClientEvents,
  type MultiStatePayload,
  type MultiTimeControl,
  type MultiVariant,
} from './multiSeatWire.js';

/** What a bot decision needs: a position, a strength and a random stream give a move (or null). Injectable for tests. */
export type MultiBotChooser = (state: MultiSeatState, elo: number, rng: () => number) => Move | null;

export interface MultiRoomManagerOptions {
  botRng?: () => number;
  chooseBotMove?: MultiBotChooser;
  /** How long a disconnected player keeps the seat; default `resolveFourGraceMs()` (45 s). */
  graceMs?: number;
}

export interface CreateMultiRoomParams {
  variant: MultiVariant;
  /** Seat 0, 1, 2 ... in this order (the lobby and the friend room have shuffled them). */
  seats: readonly FourSeatSetup[];
  timeControl: MultiTimeControl;
  timeControlLabel?: string;
}

interface SeatRuntime {
  kind: 'human' | 'bot';
  name: string;
  elo?: number;
  /** One account, one seat (accountSeats.ts); null for a guest or a bot. Never sent. */
  userId: string | null;
  playerToken: string | null;
  /** The human's live connection; null for a bot and for a player who is away. */
  socketId: string | null;
  /** The countdown to the seat being out, and when it ends (`Date.now()` time). Both null, or neither. */
  graceTimer: ReturnType<typeof setTimeout> | null;
  graceEndsAt: number | null;
  lastChatAt: number | null;
  /** Timestamps of this seat's recent move calls (rate limit). */
  moveCalls: number[];
}

interface Room {
  id: string;
  variant: MultiVariant;
  status: 'active' | 'finished';
  state: MultiSeatState;
  /** What each seat had left at `turnStartedAt`. */
  clocksMs: number[];
  /** `Date.now()` when the seat on move began its turn. Reset by every commit. */
  turnStartedAt: number;
  seq: number;
  seats: SeatRuntime[];
  log: MultiLogEntry[];
  spectators: Set<string>;
  timeControl: MultiTimeControl;
  timeControlLabel: string;
  clockTimer: ReturnType<typeof setTimeout> | null;
  botTimer: ReturnType<typeof setTimeout> | null;
  /** Running while no human has a live socket (never in a Daily game). */
  allGoneTimer: ReturnType<typeof setTimeout> | null;
}

interface FinishedRoom {
  gameOver: MultiGameOverPayload;
  tokens: ReadonlySet<string>;
  /** The connections that were seated when it ended: their late resign is answered `ok`. */
  sockets: ReadonlySet<string>;
  finishedAt: number;
}

interface CommitStep {
  actor: MultiActor;
  state: MultiSeatState;
  clocksMs: number[];
  events: readonly MultiSeatEvent[];
  move: MultiLogEntry | null;
}

const NO_GAME = 'No active game found for this connection.';
const NOT_FOUND = 'The game was not found or has already ended.';

export class MultiSeatRoomManager {
  private rooms = new Map<string, Room>();
  private finishedRooms = new Map<string, FinishedRoom>();
  private socketToSeat = new Map<string, { roomId: string; seat: number }>();
  private socketToSpectating = new Map<string, string>();
  private readonly botRng: () => number;
  private readonly chooseBot: MultiBotChooser;
  private readonly graceMs: number;

  constructor(private io: Server, options: MultiRoomManagerOptions = {}) {
    this.botRng = options.botRng ?? Math.random;
    this.chooseBot = options.chooseBotMove ?? ((state, elo, rng) => chooseMultiSeatBotMove(state, elo, rng)?.move ?? null);
    this.graceMs = options.graceMs ?? resolveFourGraceMs();
    setInterval(() => this.sweepFinishedRooms(), FOUR_FINISHED_SWEEP_INTERVAL_MS).unref();
  }

  // --- Creation ---------------------------------------------------------------------------------------------------------------------------------------------

  /** Starts a game and tells every human their seat, token and the start (`multi_match_found`, seq 0). Internal: throws on a programming error, callers have validated what users sent. */
  createRoom(params: CreateMultiRoomParams): { roomId: string; tokens: (string | null)[] } {
    const variant = validateMultiVariant(params.variant);
    if (!variant.ok) throw new Error(`createRoom: ${variant.error}`);
    const timeControl = validateFourTimeControl(params.timeControl);
    if (!timeControl.ok) throw new Error(`createRoom: ${timeControl.error}`);
    const seatCount = MULTI_SEATS[variant.value];
    if (params.seats.length !== seatCount) throw new Error(`createRoom: exactly ${seatCount} seats are required`);
    const humanSockets = params.seats.filter((s) => s.kind === 'human').map((s) => s.socketId);
    if (humanSockets.length === 0) throw new Error('createRoom: at least one human seat is required');
    if (humanSockets.some((id) => !id) || new Set(humanSockets).size !== humanSockets.length) throw new Error('createRoom: every human seat needs its own socket');
    if (humanSockets.some((id) => this.socketToSeat.has(id as string))) throw new Error('createRoom: a socket is already seated in another game');
    for (const socketId of humanSockets) this.stopSpectating(socketId as string);

    const { initialSeconds } = timeControl.value;
    const room: Room = {
      id: randomUUID(),
      variant: variant.value,
      status: 'active',
      state: startGame(seatCount),
      clocksMs: new Array<number>(seatCount).fill(initialSeconds * 1000),
      turnStartedAt: Date.now(),
      seq: 0,
      seats: params.seats.map((setup): SeatRuntime => {
        const human = setup.kind === 'human';
        return {
          kind: setup.kind,
          name: String(setup.name).slice(0, FOUR_NAME_MAX_LENGTH),
          ...(human ? {} : { elo: setup.elo ?? FOUR_BOT_ELO }),
          userId: human ? (setup.userId ?? null) : null,
          playerToken: human ? randomUUID() : null,
          socketId: human ? setup.socketId : null,
          graceTimer: null,
          graceEndsAt: null,
          lastChatAt: null,
          moveCalls: [],
        };
      }),
      log: [],
      spectators: new Set(),
      timeControl: timeControl.value,
      timeControlLabel: params.timeControlLabel ?? fourControlLabel(timeControl.value),
      clockTimer: null,
      botTimer: null,
      allGoneTimer: null,
    };
    this.rooms.set(room.id, room);
    const start = { ...this.roomState(room), clocksMs: room.clocksMs.slice() }; // the full clocks for everybody: not a millisecond has been charged yet
    room.seats.forEach((runtime, seat) => {
      if (runtime.socketId === null) return;
      this.socketToSeat.set(runtime.socketId, { roomId: room.id, seat });
      this.emit(runtime.socketId, 'multi_match_found', { ...start, seat, playerToken: runtime.playerToken as string });
    });
    this.armClockTimer(room);
    this.scheduleBot(room);
    return { roomId: room.id, tokens: room.seats.map((s) => s.playerToken) };
  }

  // --- The funnel -------------------------------------------------------------------------------------------------------------------------------------------

  /** THE ONLY MUTATOR of `state`, `clocksMs`, `turnStartedAt` and `seq` after creation: installs the step, publishes one `multi_state`, then ends the game or arms the timers of the next turn. */
  private commit(room: Room, step: CommitStep): void {
    // The bots do not play on by themselves (see the header). An engine result comes first: one bot left has won.
    const ending = room.seats.some((s, seat) => s.kind === 'human' && isActive(step.state, seat)) ? null : endWithOnlyBots(step.state);
    room.state = ending?.state ?? step.state;
    room.clocksMs = step.clocksMs;
    room.turnStartedAt = Date.now();
    room.seq++;
    if (step.move) room.log.push(step.move);
    const payload: MultiStatePayload = {
      roomId: room.id,
      seq: room.seq,
      actor: step.actor,
      move: step.move,
      events: ending ? [...step.events, ...ending.events] : step.events,
      position: serializePosition(room.state),
      clocksMs: room.clocksMs.slice(), // as they stand at the start of the new turn
    };
    this.broadcast(room, 'multi_state', payload);
    const { result } = room.state;
    if (result) this.finish(room, { roomId: room.id, reason: result.reason, winners: [...result.winners], places: [...result.places], position: payload.position });
    else {
      this.armClockTimer(room);
      this.scheduleBot(room);
    }
  }

  /** "No time limit" is initialSeconds 0: nothing ticks and nobody flags. */
  private hasClock(room: Room): boolean {
    return room.timeControl.initialSeconds > 0;
  }

  /** The clocks as of now: the seat on move has paid for its turn so far. Whole milliseconds (`Date.now()`). Assigns nothing. */
  private charged(room: Room): number[] {
    if (!this.hasClock(room) || room.state.result) return room.clocksMs.slice();
    const elapsed = Math.max(0, Date.now() - room.turnStartedAt);
    return room.clocksMs.map((ms, seat) => (seat === room.state.turn ? Math.max(0, ms - elapsed) : ms));
  }

  /** If the seat on move has no time left it is out: published at once (actor 'clock'). Returns whether that happened. Every input asks this first, so a late move never counts. */
  private flagIfOutOfTime(room: Room): boolean {
    if (!this.hasClock(room)) return false;
    const clocksMs = this.charged(room);
    const seat = room.state.turn;
    if (clocksMs[seat] > 0) return false;
    this.commit(room, { actor: 'clock', ...removeSeat(room.state, seat, 'timeout'), clocksMs, move: null });
    return true;
  }

  private armClockTimer(room: Room): void {
    if (room.clockTimer) clearTimeout(room.clockTimer);
    room.clockTimer = null;
    if (!this.hasClock(room)) return;
    room.clockTimer = setTimeout(() => {
      room.clockTimer = null;
      if (room.status === 'active' && !this.flagIfOutOfTime(room)) this.armClockTimer(room); // (a timer may wake a hair early: then the rest is waited for)
    }, Math.max(1, Math.ceil(this.charged(room)[room.state.turn])));
  }

  // --- Bots (friend rooms only) -----------------------------------------------------------------------------------------------------------------------------

  /** Arms the ONE pending bot move of a room when a bot is on move. Called after every commit. */
  private scheduleBot(room: Room): void {
    if (room.botTimer) clearTimeout(room.botTimer);
    room.botTimer = null;
    if (room.seats[room.state.turn].kind !== 'bot') return;
    const armedFor = room.seq;
    room.botTimer = setTimeout(() => this.playBotTurn(room, armedFor), fourBotThinkMs(room.timeControl.initialSeconds));
  }

  /** The bot plays through the same funnel as anyone. Nothing about it is trusted: a chooser that throws or answers an illegal move must not stall the room or kill the process. */
  private playBotTurn(room: Room, armedFor: number): void {
    room.botTimer = null;
    if (room.status !== 'active' || room.seq !== armedFor || this.flagIfOutOfTime(room)) return;
    const seat = room.state.turn;
    const legal = legalMoves(room.state); // never empty: the engine hands the turn only to a seat that can move
    let move: Move | undefined;
    try {
      const chosen = this.chooseBot(room.state, Math.min(room.seats[seat].elo ?? FOUR_BOT_ELO, MULTI_SERVER_BOT_MAX_ELO), this.botRng);
      move = chosen ? legal.find((m) => moveText(m) === moveText(chosen)) : undefined;
      if (!move) console.error(`[multiRooms] the bot of seat ${seat} in room ${room.id} returned no legal move; playing the first one`);
    } catch (err) {
      console.error(`[multiRooms] the bot of seat ${seat} in room ${room.id} failed; playing the first legal move:`, err);
    }
    this.play(room, move ?? legal[0], 'bot');
  }

  // --- Moves, resignation, staying away ---------------------------------------------------------------------------------------------------------------------

  /** Plays a legal move of the seat on move: it pays for its time and gets its increment. */
  private play(room: Room, move: Move, actor: 'human' | 'bot'): void {
    const seat = room.state.turn;
    const clocksMs = this.charged(room);
    if (this.hasClock(room)) clocksMs[seat] += room.timeControl.incrementSeconds * 1000;
    this.commit(room, { actor, ...playMove(room.state, move), clocksMs, move: { seat, text: moveText(move) } });
  }

  makeMove(socketId: string, payload: unknown): MultiAck<{ seq: number }> {
    const parsed = validateMultiMove(payload);
    if (!parsed.ok) return parsed;
    const located = this.locate(socketId, parsed.value.roomId);
    if (!located) return { ok: false, error: NO_GAME };
    const { room, seat } = located;
    if (this.rateLimited(room.seats[seat])) return { ok: false, error: 'Too many moves - slow down.' };
    if (!isActive(room.state, seat)) return { ok: false, error: 'You are out of this game.' };
    if (room.state.turn !== seat) return { ok: false, error: 'Not your turn.' };
    const move = findMove(room.state, parsed.value.move);
    if (!move) return { ok: false, error: 'Illegal move.' };
    if (this.flagIfOutOfTime(room)) return { ok: false, error: 'Your time ran out.' };
    this.play(room, move, 'human');
    return { ok: true, seq: room.seq };
  }

  /** Off turn too. Sent twice it is `ok` twice and published once (see the header). */
  resign(socketId: string, payload: unknown): MultiAck {
    const roomId = this.roomIdOf(payload);
    const located = roomId ? this.locate(socketId, roomId) : null;
    if (!located) return roomId && this.finishedRooms.get(roomId)?.sockets.has(socketId) ? { ok: true } : { ok: false, error: NO_GAME };
    this.leaveGame(located.room, located.seat, 'resign');
    return { ok: true };
  }

  /** The seat goes out by its player's doing. The seat on move is charged first and may flag, which may already have taken this seat or ended the game. */
  private leaveGame(room: Room, seat: number, actor: 'resign' | 'abandon'): void {
    if (!isActive(room.state, seat)) return;
    this.flagIfOutOfTime(room);
    if (room.status !== 'active' || !isActive(room.state, seat)) return;
    this.commit(room, { actor, ...removeSeat(room.state, seat, 'resignation'), clocksMs: this.charged(room), move: null });
  }

  private rateLimited(seat: SeatRuntime): boolean {
    const now = Date.now();
    seat.moveCalls = seat.moveCalls.filter((t) => now - t < FOUR_MOVE_RATE_LIMIT.windowMs);
    if (seat.moveCalls.length >= FOUR_MOVE_RATE_LIMIT.max) return true;
    seat.moveCalls.push(now);
    return false;
  }

  // --- End of game ------------------------------------------------------------------------------------------------------------------------------------------

  /** Ends a game for any reason. The result is recorded FIRST, then every timer of the room is cleared (one left behind would keep the room alive), then everybody is told and released. */
  private finish(room: Room, gameOver: MultiGameOverPayload): void {
    room.status = 'finished';
    this.finishedRooms.set(room.id, {
      gameOver,
      tokens: new Set(room.seats.flatMap((s) => s.playerToken ?? [])),
      sockets: new Set(room.seats.flatMap((s) => s.socketId ?? [])),
      finishedAt: Date.now(),
    });
    for (const timer of [room.clockTimer, room.botTimer, room.allGoneTimer]) if (timer) clearTimeout(timer);
    room.clockTimer = room.botTimer = room.allGoneTimer = null;
    for (const seat of room.seats) this.clearGrace(seat);
    this.broadcast(room, 'multi_game_over', gameOver);
    for (const seat of room.seats) if (seat.socketId) this.socketToSeat.delete(seat.socketId);
    for (const spectator of room.spectators) this.socketToSpectating.delete(spectator);
    this.rooms.delete(room.id);
  }

  /** Drops results older than the retention; returns how many. Public so that tests can drive the clock. */
  sweepFinishedRooms(now: number = Date.now()): number {
    let removed = 0;
    for (const [roomId, finished] of this.finishedRooms) {
      if (now - finished.finishedAt <= FOUR_FINISHED_RETENTION_MS) continue;
      this.finishedRooms.delete(roomId);
      removed++;
    }
    return removed;
  }

  // --- Connections ------------------------------------------------------------------------------------------------------------------------------------------

  /** Whether being away has a limit in this game (see the header: not in a Daily one). */
  private hasGrace(room: Room): boolean {
    return room.timeControl.initialSeconds < MULTI_DAILY_MIN_SECONDS;
  }

  private anyHumanConnected(room: Room): boolean {
    return room.seats.some((s) => s.socketId !== null);
  }

  private clearGrace(runtime: SeatRuntime): void {
    if (runtime.graceTimer) clearTimeout(runtime.graceTimer);
    runtime.graceTimer = null;
    runtime.graceEndsAt = null;
  }

  /** Starts the grace of every player who is away, still in the game and not counted down already. */
  private startGraces(room: Room): void {
    if (!this.hasGrace(room)) return;
    room.seats.forEach((runtime, seat) => {
      if (runtime.kind !== 'human' || runtime.socketId !== null || runtime.graceTimer || !isActive(room.state, seat)) return;
      runtime.graceEndsAt = Date.now() + this.graceMs;
      runtime.graceTimer = setTimeout(() => {
        this.clearGrace(runtime);
        if (this.anyHumanConnected(room)) this.leaveGame(room, seat, 'abandon'); // nobody there: the all-gone countdown decides, or `rejoin` starts a new grace
      }, this.graceMs);
    });
  }

  /** `multi_rejoin`: a player re-attaches with the token, on a fresh socket or a second device (the older connection is told). A game that has ended answers with its result. */
  rejoin(socketId: string, payload: unknown): MultiRejoinAck {
    const roomId = this.roomIdOf(payload);
    const token = validateFourId((payload as { playerToken?: unknown } | null)?.playerToken, 'token');
    if (!roomId || !token.ok) return { ok: false, error: 'Invalid request.' };
    const room = this.rooms.get(roomId);
    if (!room) {
      const finished = this.finishedRooms.get(roomId);
      if (finished?.tokens.has(token.value) && Date.now() - finished.finishedAt <= FOUR_FINISHED_RETENTION_MS) return { ok: true, finished: true, gameOver: finished.gameOver };
      return { ok: false, error: NOT_FOUND };
    }
    const seat = room.seats.findIndex((s) => s.playerToken === token.value);
    if (seat < 0) return { ok: false, error: 'Invalid playerToken.' };
    const current = this.socketToSeat.get(socketId);
    if (current && !(current.roomId === room.id && current.seat === seat)) return { ok: false, error: 'This connection is already in another game.' };
    this.stopSpectating(socketId);

    const runtime = room.seats[seat];
    if (runtime.socketId && runtime.socketId !== socketId) {
      this.socketToSeat.delete(runtime.socketId);
      this.emit(runtime.socketId, 'multi_seat_taken_over', { roomId: room.id });
    }
    runtime.socketId = socketId;
    this.socketToSeat.set(socketId, { roomId: room.id, seat });
    this.clearGrace(runtime);
    if (room.allGoneTimer) clearTimeout(room.allGoneTimer);
    room.allGoneTimer = null;
    this.startGraces(room); // for whoever's grace ran out while nobody was here
    this.broadcastSeats(room);
    return { ok: true, state: { ...this.roomState(room), seat } };
  }

  /** A socket went away. A seat that a newer connection has taken is not affected (`rejoin` removed the old socket from `socketToSeat`). */
  handleDisconnect(socketId: string): void {
    this.stopSpectating(socketId);
    const located = this.socketToSeat.get(socketId);
    if (!located) return;
    this.socketToSeat.delete(socketId);
    const room = this.rooms.get(located.roomId);
    if (!room) return;
    room.seats[located.seat].socketId = null;
    this.startGraces(room);
    this.broadcastSeats(room);
    if (this.hasGrace(room) && !this.anyHumanConnected(room) && !room.allGoneTimer) {
      room.allGoneTimer = setTimeout(() => this.finish(room, { roomId: room.id, reason: 'abandoned', winners: [], places: [], position: serializePosition(room.state) }), FOUR_ALL_GONE_MS);
    }
  }

  /** Whether the socket is SEATED in a game (not a spectator): it cannot queue for another one. */
  isSeated(socketId: string): boolean {
    return this.socketToSeat.has(socketId);
  }

  /** Whether the account still has something to play here: a seat that is not out, connected or not (one account, one seat). */
  hasLiveSeatFor(userId: string): boolean {
    return [...this.rooms.values()].some((room) => room.seats.some((s, seat) => s.userId === userId && isActive(room.state, seat)));
  }

  // --- Spectating and chat ----------------------------------------------------------------------------------------------------------------------------------

  /** Newest first. Names and kinds only. */
  listActiveGames(): MultiActiveGameSummary[] {
    return [...this.rooms.values()]
      .reverse()
      .slice(0, FOUR_ACTIVE_GAMES_LIST_MAX)
      .map((room) => ({ roomId: room.id, variant: room.variant, timeControlLabel: room.timeControlLabel, seats: room.seats.map((s) => ({ name: s.name, kind: s.kind })) }));
  }

  spectate(socketId: string, payload: unknown): MultiAck<{ state: MultiRoomState }> {
    const room = this.rooms.get(this.roomIdOf(payload) ?? '');
    if (!room) return { ok: false, error: NOT_FOUND };
    if (this.socketToSeat.has(socketId)) return { ok: false, error: 'You are playing in a game - you cannot also spectate.' };
    if (!room.spectators.has(socketId) && room.spectators.size >= FOUR_MAX_SPECTATORS_PER_ROOM) return { ok: false, error: 'This game has too many spectators.' };
    this.stopSpectating(socketId);
    room.spectators.add(socketId);
    this.socketToSpectating.set(socketId, room.id);
    return { ok: true, state: this.roomState(room) };
  }

  stopSpectating(socketId: string): void {
    const roomId = this.socketToSpectating.get(socketId);
    if (!roomId) return;
    this.socketToSpectating.delete(socketId);
    this.rooms.get(roomId)?.spectators.delete(socketId);
  }

  /** From a seat to the other players and the spectators (who own no seat and cannot send). Nothing is stored. */
  sendChat(socketId: string, payload: unknown): MultiAck {
    const roomId = this.roomIdOf(payload);
    const located = roomId ? this.locate(socketId, roomId) : null;
    if (!located) return { ok: false, error: NO_GAME };
    const text = normalizeFourChatText((payload as { text?: unknown }).text);
    if (!text.ok) return text;
    const { room, seat } = located;
    const runtime = room.seats[seat];
    const now = Date.now();
    if (runtime.lastChatAt !== null && now - runtime.lastChatAt < FOUR_CHAT_MIN_INTERVAL_MS) return { ok: false, error: 'You are sending messages too fast.' };
    runtime.lastChatAt = now;
    const message: MultiChatMessagePayload = { fromSeat: seat, name: runtime.name, text: text.value, sentAt: now };
    this.broadcast(room, 'multi_chat_message', message, socketId);
    return { ok: true };
  }

  // --- Helpers ----------------------------------------------------------------------------------------------------------------------------------------------

  private roomIdOf(payload: unknown): string | null {
    const roomId = validateFourId((payload as { roomId?: unknown } | null)?.roomId, 'room');
    return roomId.ok ? roomId.value : null;
  }

  /** The live room and the seat of a socket, but only if it really sits in the room that the request names. */
  private locate(socketId: string, roomId: string): { room: Room; seat: number } | null {
    const seated = this.socketToSeat.get(socketId);
    const room = seated?.roomId === roomId ? this.rooms.get(roomId) : undefined;
    return seated && room ? { room, seat: seated.seat } : null;
  }

  private seatInfos(room: Room): MultiSeatInfo[] {
    return room.seats.map((s, seat) => ({
      seat,
      kind: s.kind,
      name: s.name,
      ...(s.elo === undefined ? {} : { elo: s.elo }),
      connected: s.kind === 'bot' || s.socketId !== null,
      ...(s.graceEndsAt === null || !isActive(room.state, seat) ? {} : { graceMsLeft: Math.max(0, s.graceEndsAt - Date.now()) }),
    }));
  }

  private roomState(room: Room): MultiRoomState {
    return {
      roomId: room.id,
      variant: room.variant,
      seats: this.seatInfos(room),
      timeControl: room.timeControl,
      timeControlLabel: room.timeControlLabel,
      seq: room.seq,
      position: serializePosition(room.state),
      clocksMs: this.charged(room),
      log: room.log.slice(),
    };
  }

  private broadcastSeats(room: Room): void {
    this.broadcast(room, 'multi_seat_update', { roomId: room.id, seats: this.seatInfos(room) });
  }

  /** To every connected player and every spectator, except one socket when it is named. */
  private broadcast<K extends keyof MultiServerToClientEvents>(room: Room, event: K, payload: Parameters<MultiServerToClientEvents[K]>[0], exceptSocketId?: string): void {
    for (const socketId of [...room.seats.flatMap((s) => s.socketId ?? []), ...room.spectators]) if (socketId !== exceptSocketId) this.emit(socketId, event, payload);
  }

  /** The only place an event leaves the manager: a send that fails is logged and must not abort the commit that made it. */
  private emit<K extends keyof MultiServerToClientEvents>(socketId: string, event: K, payload: Parameters<MultiServerToClientEvents[K]>[0]): void {
    try {
      this.io.to(socketId).emit(event, payload);
    } catch (err) {
      console.error(`[multiRooms] failed to send ${event} to ${socketId}:`, err);
    }
  }
}
