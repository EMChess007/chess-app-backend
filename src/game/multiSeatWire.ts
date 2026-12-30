// GENERATED FILE - DO NOT EDIT BY HAND.
// Source: src/logic/multiSeatWire.ts in the EM-Chess app repo. Regenerate with `npm run sync:multiseat`; CI runs it with --check.
// The only difference from the source is that relative imports carry the '.js' suffix NodeNext requires.

/**
 * Multi-seat chess ONLINE - the wire contract of the `multi_*` Socket.IO protocol (command #92, MULTISEAT_SPEC.md section 16): every event, payload and ack, and the validators both
 * sides use. The twin of fourPlayerWire.ts; the server is backend/src/game/multiSeat{Rooms,Handlers}.ts.
 *
 * ONE SOURCE OF TRUTH, COPIED BY A GENERATOR: `backend/src/game/multiSeatWire.ts` is GENERATED from this file by `npm run sync:multiseat` in the backend. So this file may import only the
 * mirrored engine (`./multiSeat/...`, listed in multiSeat/MIRRORED_TO_BACKEND.json) and the two 4 Player wire files, which `sync:fourplayer` already mirrors: the time controls, the ids,
 * the chat rule and the friend-room codes are the SAME rules, not copies of them.
 *
 * THE UNIT OF SYNC IS A SNAPSHOT: the position string (multiSeat/state.ts, `serializePosition`), the clocks and `seq`. A client adopts it and never replays moves. The position says whose turn it
 * is and who is out (so whose pieces are grey, and why); the result comes with `multi_game_over`. A move travels as the engine's move text ("0d2-0d4", "1b2-1b1=Q") and enters through `findMove`.
 *
 * WHAT IS NOT AS IN 4 PLAYER: the queue starts only with a human in every seat (bots play in friend rooms only), and a player who stays away is OUT (actor `abandon`, grey pieces); no bot
 * takes the seat over.
 *
 * EXCLUSIVE WITH EVERY OTHER VARIANT: `threePlayer`, `fivePlayer` and `sixPlayer` are room / queue / friend-room variants of THIS family only, and exclusive with each other. None is a
 * `FourVariant` or a 2-player flag, and this family accepts no other id.
 */
import { validateFourId, validateFourTimeControl, type FourAck, type FourTimeControl, type FourValidation } from './fourPlayerWire.js';
import { FOUR_ROOM_NOT_FOUND_MESSAGE, normalizeFourRoomCode, type FourRoomClosedPayload } from './fourPlayerRoomWire.js';
import type { MultiSeatEvent } from './multiSeat/game.js';
import type { SeatCount } from './multiSeat/geometry.js';
import { parseMoveText } from './multiSeat/moves.js';
import type { ResultReason } from './multiSeat/state.js';

/** The games of this family: 3, 5 (command #97) and 6 Player Chess. A room has exactly one, fixed when it is created; the number of seats follows from it and is never sent by a client. */
export type MultiVariant = 'threePlayer' | 'fivePlayer' | 'sixPlayer';
export const MULTI_VARIANTS: readonly MultiVariant[] = ['threePlayer', 'fivePlayer', 'sixPlayer'];
export const MULTI_SEATS: Readonly<Record<MultiVariant, SeatCount>> = { threePlayer: 3, fivePlayer: 5, sixPlayer: 6 };
export const isMultiVariant = (value: unknown): value is MultiVariant => (MULTI_VARIANTS as readonly unknown[]).includes(value);

export type MultiAck<T extends object = object> = FourAck<T>;
export type MultiTimeControl = FourTimeControl;

/** Who caused a `multi_state`: `clock` = a flag fell, `resign` = the player resigned, `abandon` = the player stayed away longer than the grace. */
export type MultiActor = 'human' | 'bot' | 'clock' | 'resign' | 'abandon';

/**
 * Why a game ended: the engine's reasons (`onlyBots` = no human seat is active any more, the active bots share first place), plus `abandoned` = nobody was connected for the whole grace (no result: no
 * winners, no places).
 */
export type MultiReason = ResultReason | 'abandoned';

export interface MultiSeatInfo {
  /** 0 = Red, 1 = Blue, 2 = Yellow, 3 = Green, 4 = Purple, 5 = Cyan (as many as the game has): clockwise, Red moves first. */
  seat: number;
  kind: 'human' | 'bot';
  /** A username, "Guest" or the bot's name. Never a user id. */
  name: string;
  /** Bots only. */
  elo?: number;
  /** A bot is always connected. */
  connected: boolean;
  /** A player who is away: how long until the seat is out. Absent when the control is Daily (nobody is out for being away). */
  graceMsLeft?: number;
}

/** A played move: the engine's move text. The move list of a room is these, in order. */
export interface MultiLogEntry {
  seat: number;
  text: string;
}

// --- Client -> server ---------------------------------------------------------------------------------------------------------------------------------------

export interface MultiJoinQueuePayload {
  variant: MultiVariant;
  timeControl: MultiTimeControl;
  timeControlLabel?: string;
}
export interface MultiMakeMovePayload {
  roomId: string;
  /** The engine's move text. */
  move: string;
}
export interface MultiRoomIdPayload {
  roomId: string;
}
export interface MultiRejoinPayload {
  roomId: string;
  playerToken: string;
}
export interface MultiSendChatPayload {
  roomId: string;
  text: string;
}
export interface MultiFriendRoomCreatePayload {
  variant: MultiVariant;
  timeControl: MultiTimeControl;
}
export interface MultiFriendRoomJoinPayload {
  code: string;
}

// --- Server -> client ---------------------------------------------------------------------------------------------------------------------------------------

export interface MultiQueueUpdatePayload {
  /** Humans waiting for this game and time control. */
  queued: number;
  /** Humans it takes to start. */
  needed: number;
}

/** Everything a client needs to (re)build a game it plays or watches. */
export interface MultiRoomState {
  roomId: string;
  variant: MultiVariant;
  seats: MultiSeatInfo[];
  timeControl: MultiTimeControl;
  timeControlLabel: string;
  /** 0 at the start, exactly 1 more with every `multi_state`: ignore an old one, rejoin on a gap. */
  seq: number;
  position: string;
  /** Per seat, whole milliseconds, as of now. All 0 with "No time limit". */
  clocksMs: number[];
  log: MultiLogEntry[];
}
export interface MultiMatchFoundPayload extends MultiRoomState {
  /** THIS recipient's seat and token. */
  seat: number;
  playerToken: string;
}
export interface MultiRejoinState extends MultiRoomState {
  seat: number;
}

/** After every change of the game, to every seat and spectator. */
export interface MultiStatePayload {
  roomId: string;
  seq: number;
  actor: MultiActor;
  /** Null when no move was played (a flag, a resignation, a player who stayed away). */
  move: MultiLogEntry | null;
  /** What happened, in order, for the move list and the sounds; the position is the authority. */
  events: readonly MultiSeatEvent[];
  position: string;
  clocksMs: number[];
}
export interface MultiSeatUpdatePayload {
  roomId: string;
  seats: MultiSeatInfo[];
}
export interface MultiGameOverPayload {
  roomId: string;
  reason: MultiReason;
  /** First place: one seat after a win, every seat still active after a draw (Q5), none after `abandoned`. */
  winners: number[];
  /** places[seat], 1 = first; empty after `abandoned`. */
  places: number[];
  position: string;
}
export interface MultiChatMessagePayload {
  fromSeat: number;
  name: string;
  text: string;
  sentAt: number;
}
export interface MultiActiveGameSummary {
  roomId: string;
  variant: MultiVariant;
  timeControlLabel: string;
  seats: { name: string; kind: 'human' | 'bot' }[];
}

/** A rejoin to a game that has ended (within the server's retention) answers with its result. */
export type MultiRejoinAck = MultiAck<{ state: MultiRejoinState }> | { ok: true; finished: true; gameOver: MultiGameOverPayload };

/** The friend room as ONE member sees it: names and numbers only. The host first, then the friends as they came. */
export interface MultiFriendRoomView {
  code: string;
  variant: MultiVariant;
  timeControl: MultiTimeControl;
  timeControlLabel: string;
  youAre: 'host' | 'friend';
  hostName: string;
  members: string[];
  /** The seats of the game: bots fill the empty ones when the host starts. */
  maxMembers: number;
  phase: 'open';
  expiresInMs: number;
}
export type MultiFriendRoomAck = MultiAck<{ room: MultiFriendRoomView }>;

// --- Event names --------------------------------------------------------------------------------------------------------------------------------------------

export interface MultiClientToServerEvents {
  multi_join_queue: (payload: MultiJoinQueuePayload, ack: (res: MultiAck) => void) => void;
  multi_leave_queue: (payload: object, ack: (res: MultiAck) => void) => void;
  multi_make_move: (payload: MultiMakeMovePayload, ack: (res: MultiAck<{ seq: number }>) => void) => void;
  /** Idempotent: a seat that is out already is answered `ok` too, so a client may send it again after a reconnect. */
  multi_resign: (payload: MultiRoomIdPayload, ack: (res: MultiAck) => void) => void;
  multi_rejoin: (payload: MultiRejoinPayload, ack: (res: MultiRejoinAck) => void) => void;
  multi_send_chat: (payload: MultiSendChatPayload, ack: (res: MultiAck) => void) => void;
  multi_list_active_games: (payload: object, ack: (res: MultiAck<{ games: MultiActiveGameSummary[] }>) => void) => void;
  multi_spectate_game: (payload: MultiRoomIdPayload, ack: (res: MultiAck<{ state: MultiRoomState }>) => void) => void;
  multi_stop_spectating: (payload: object, ack: (res: MultiAck) => void) => void;
  multi_room_create: (payload: MultiFriendRoomCreatePayload, ack: (res: MultiFriendRoomAck) => void) => void;
  multi_room_join: (payload: MultiFriendRoomJoinPayload, ack: (res: MultiFriendRoomAck) => void) => void;
  multi_room_leave: (payload: object, ack: (res: MultiAck) => void) => void;
  multi_room_start: (payload: object, ack: (res: MultiAck<{ outcome: 'started' }>) => void) => void;
}

export interface MultiServerToClientEvents {
  multi_queue_update: (payload: MultiQueueUpdatePayload) => void;
  multi_match_found: (payload: MultiMatchFoundPayload) => void;
  multi_state: (payload: MultiStatePayload) => void;
  multi_seat_update: (payload: MultiSeatUpdatePayload) => void;
  multi_game_over: (payload: MultiGameOverPayload) => void;
  multi_chat_message: (payload: MultiChatMessagePayload) => void;
  /** To the OLD socket of a seat that was just rejoined from another tab or device. */
  multi_seat_taken_over: (payload: MultiRoomIdPayload) => void;
  multi_room_update: (payload: MultiFriendRoomView) => void;
  multi_room_closed: (payload: FourRoomClosedPayload) => void;
}

export const MULTI_CLIENT_EVENT_NAMES = [
  'multi_join_queue',
  'multi_leave_queue',
  'multi_make_move',
  'multi_resign',
  'multi_rejoin',
  'multi_send_chat',
  'multi_list_active_games',
  'multi_spectate_game',
  'multi_stop_spectating',
  'multi_room_create',
  'multi_room_join',
  'multi_room_leave',
  'multi_room_start',
] as const satisfies readonly (keyof MultiClientToServerEvents)[];

export const MULTI_SERVER_EVENT_NAMES = [
  'multi_queue_update',
  'multi_match_found',
  'multi_state',
  'multi_seat_update',
  'multi_game_over',
  'multi_chat_message',
  'multi_seat_taken_over',
  'multi_room_update',
  'multi_room_closed',
] as const satisfies readonly (keyof MultiServerToClientEvents)[];

// --- Validation (pure) --------------------------------------------------------------------------------------------------------------------------------------

const fail = (error: string): { ok: false; error: string } => ({ ok: false, error });
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** The game must be NAMED: nothing, a 4 Player variant, a 2-player one or anything else is refused, never played as some default. */
export function validateMultiVariant(value: unknown): FourValidation<MultiVariant> {
  return isMultiVariant(value) ? { ok: true, value } : fail('Unknown game mode.');
}

/** A friend room is opened with a game and one control of the app's shared list. */
export function validateMultiRoomCreate(value: unknown): FourValidation<MultiFriendRoomCreatePayload> {
  if (!isRecord(value)) return fail('Invalid request.');
  const variant = validateMultiVariant(value.variant);
  if (!variant.ok) return variant;
  const timeControl = validateFourTimeControl(value.timeControl);
  if (!timeControl.ok) return timeControl;
  return { ok: true, value: { variant: variant.value, timeControl: timeControl.value } };
}

export function validateMultiJoinQueue(value: unknown): FourValidation<MultiJoinQueuePayload> {
  const game = validateMultiRoomCreate(value);
  if (!game.ok) return game;
  const label = (value as Record<string, unknown>).timeControlLabel;
  if (label !== undefined && (typeof label !== 'string' || label.length > 40)) return fail('Invalid time control label.');
  return { ok: true, value: { ...game.value, ...(label === undefined ? {} : { timeControlLabel: label }) } };
}

/** A join with anything but a well-formed code is a failed guess like a wrong code: the one message. */
export function validateMultiRoomJoin(value: unknown): FourValidation<MultiFriendRoomJoinPayload> {
  const code = isRecord(value) ? normalizeFourRoomCode(value.code) : null;
  return code === null ? fail(FOUR_ROOM_NOT_FOUND_MESSAGE) : { ok: true, value: { code } };
}

/** Shape only (a move text on a board of some family member); whether the move is legal is the engine's answer. */
export function validateMultiMove(value: unknown): FourValidation<MultiMakeMovePayload> {
  if (!isRecord(value)) return fail('Invalid move.');
  const roomId = validateFourId(value.roomId, 'room');
  if (!roomId.ok) return roomId;
  const { move } = value;
  if (typeof move !== 'string' || !Object.values(MULTI_SEATS).some((seats) => parseMoveText(move, seats) !== null)) return fail('Invalid move.');
  return { ok: true, value: { roomId: roomId.value, move } };
}
