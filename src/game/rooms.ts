import { randomUUID } from 'node:crypto';
import type { Server } from 'socket.io';
import { prisma } from '../lib/prisma.js';
import { generateChess960Position } from './chess960.js';
import { buildRedactedFen, getFogOfWarWinner, getVisibleSquares, redactMoveHistory } from './fogOfWar.js';
import { getAtomicKingWinner } from './atomic.js';
import { isThreefoldRepetition, repetitionKey, type RepetitionExtra } from './repetition.js';
import { hasNoDuckMoves, isLegalDuckPlacement } from './duckChess.js';
import {
  afterSpellChessMove,
  canCastFreeze,
  canCastJump,
  castFreeze,
  castJump,
  checkIsWaivedByFreeze,
  getFreezeZoneSquares,
  spellTurnContext,
  getSpellChessWinner,
  initialSpellChessState,
  type SpellChessState,
} from './spellChess.js';
import { HORDE_START_FEN, getHordeWinnerFromFen } from './horde.js';
import { RACING_KINGS_START_FEN, racingKingsOutcome } from './racingKings.js';
import { KNIGHTMATE_START_FEN, kmParseFen, kmTimeoutResult } from './knightmate.js';
import { CAPABLANCA_START_FEN, crcStartForNewGame } from './capablancaRoom.js';
import { RESERVE_PIECE_TYPES, type CrazyhouseState } from './crazyhouse.js';
import { describeGiveawayRejection, getGiveawayWinner, isLegalGiveawayMove } from './giveaway.js';
import { buildPgn } from './pgn.js';
import { wireFlagsFromRoom } from './variantFlags.js';
import { RoomChessEngine, START_FEN, type AppliedMove, type PieceColor } from './RoomChessEngine.js';
import type {
  ActiveGameSummary,
  Ack,
  ChatMessagePayload,
  DrawOfferedPayload,
  GameOverPayload,
  GameOverReason,
  MakeMovePayload,
  OpponentMovePayload,
  RejoinAck,
  RejoinGamePayload,
  SeatTakenOverPayload,
  RejoinStatePayload,
  SpectateStatePayload,
  SpectatorMovePayload,
  TimeControl,
} from './types.js';

/** How long a disconnected player has to reconnect before their opponent is awarded the win
 * on abandonment — independent of (and in addition to) the normal clock/timeout mechanism, so
 * a disconnect with minutes still on the clock doesn't force the opponent to wait that long. */
const ABANDONMENT_GRACE_MS = 45_000;

/** How long a finished room's RESULT stays available to `rejoin` (to someone holding one of its player tokens). A player whose connection
 * dropped while the game ended — by checkmate, flag, resignation, or the very abandonment their own absence caused — reconnects to a room
 * that no longer exists; without this they were told "game not found" and the client hung on "Reconnecting…" forever. Long enough for any
 * reconnect, short enough that nothing accumulates. */
export const FINISHED_RETENTION_MS = 5 * 60 * 1000;
const FINISHED_SWEEP_INTERVAL_MS = 60 * 1000;

/** The part of an ended room a late `rejoin` needs: its result, and the two tokens allowed to ask for it (so a roomId alone never reveals
 * anything). */
interface FinishedRoom {
  gameOver: GameOverPayload;
  tokens: readonly string[];
  finishedAt: number;
}

/** Minimum time a player must wait after a draw offer (whether accepted, declined, or still
 * unanswered) before sending another one — the simplest possible spam guard, per-player. */
const DRAW_OFFER_COOLDOWN_MS = 30_000;

const CHAT_MAX_LENGTH = 500;

interface PlayerSlot {
  socketId: string | null;
  userId: string | null;
  playerToken: string;
  disconnectedAt: number | null;
  abandonTimer: NodeJS.Timeout | null;
}

interface Room {
  id: string;
  engine: RoomChessEngine;
  initialFen: string;
  /** From Position room (see CreateRoomParams.fromPosition). */
  fromPosition: boolean;
  chess960: boolean;
  kingOfTheHill: boolean;
  threeCheck: boolean;
  setupChess: boolean;
  fogOfWar: boolean;
  giveaway: boolean;
  atomic: boolean;
  duckChess: boolean;
  /** Duck Chess only: where the duck stands now (null before White's first move) — see duckChess.ts. */
  duckSquare: string | null;
  spellChess: boolean;
  /** Horde -- see horde.ts. */
  horde: boolean;
  /** Racing Kings -- see racingKings.ts. */
  racingKings: boolean;
  /** Torpedo -- see torpedo.ts. */
  torpedo: boolean;
  /** Knightmate -- see knightmate.ts: royal knight + commoners, promotion to q/r/b/m. */
  knightmate: boolean;
  /** Capablanca (10 x 8) -- see capablancaRoom.ts: the engine is the generated capablanca/ copy; promotion also to 'a' / 'c'. */
  capablanca: boolean;
  /** Capablanca Random (CRC) -- like capablanca, from a start the server chose (crcStartForNewGame); `initialFen` holds it. */
  capablancaRandom: boolean;
  /** Crazyhouse -- see crazyhouse.ts. The reserves/promoted squares live INSIDE room.engine (it updates them on every move/drop);
   * this flag only says whether to expose them. */
  crazyhouse: boolean;
  /** Spell Chess only: charges/cooldowns/pending Freeze+Jump effects — see spellChess.ts. */
  spellState: SpellChessState;
  /** Threefold repetition, EVERY mode (repetition.ts): the position key of the starting position and after every move. The room keeps its
   * own list because nothing else can see repetitions - chess.js only counts the moves of the engine it lives in (Spell/Duck/Atomic
   * and Fog of War build or rebuild engines), and a list in the room also survives a player's rejoin. Fog of War keys the TRUE position. */
  repetitionKeys: string[];
  timeControl: TimeControl;
  /** Display label for `timeControl` (e.g. "10 min"), for the saved game-history row — see
   * JoinQueuePayload.timeControlLabel. */
  timeControlLabel: string;
  moves: AppliedMove[];
  whiteMs: number;
  blackMs: number;
  /** Server clock timestamp (Date.now()) of the last applied move, or room creation if none
   * yet — the sole source of truth for "how long has the mover been thinking", since the
   * client's own timing can't be trusted. */
  lastMoveAt: number;
  /** Fires when the side to move would hit 0 — rescheduled after every move. */
  clockTimer: NodeJS.Timeout | null;
  players: Record<PieceColor, PlayerSlot>;
  status: 'active' | 'finished';
  /** The color that currently has an outstanding, unanswered draw offer, if any — at most one
   * offer may be pending at a time (see offerDraw). */
  pendingDrawOfferBy: PieceColor | null;
  /** Server timestamp of each color's most recent draw offer, for the cooldown in offerDraw. */
  lastDrawOfferAt: Partial<Record<PieceColor, number>>;
  /** Sockets watching this game read-only (see spectate) — every active game is spectatable by
   * default, same as Lichess's own default. */
  spectators: Set<string>;
  /** Set only for a room created on behalf of TournamentManager (see tournaments.ts) — called
   * once, right after this room's own game_over notifications go out, so the tournament can
   * update points and pair up whoever's newly free. Kept as a plain optional callback rather than
   * importing TournamentManager here, so this module stays unaware tournaments exist at all. */
  onFinished?: (winner: PieceColor | null) => void;
}

export interface CreateRoomParams {
  white: { socketId: string; userId: string | null };
  black: { socketId: string; userId: string | null };
  timeControl: TimeControl;
  timeControlLabel?: string;
  chess960: boolean;
  kingOfTheHill: boolean;
  threeCheck: boolean;
  setupChess: boolean;
  fogOfWar: boolean;
  giveaway: boolean;
  atomic: boolean;
  duckChess: boolean;
  spellChess: boolean;
  /** Horde -- see horde.ts: the room starts from HORDE_START_FEN (36 White pawns, no White king). */
  horde: boolean;
  /** Racing Kings -- see racingKings.ts: the room starts from RACING_KINGS_START_FEN; a checking move is illegal. */
  racingKings: boolean;
  /** Torpedo -- see torpedo.ts: the ordinary start position; a pawn may step one or two squares from any rank. */
  torpedo: boolean;
  /** Knightmate -- see knightmate.ts: the room starts from KNIGHTMATE_START_FEN; the royal knight is 'k', the commoner 'm' (SAN "K" / "M", promotion "=M"). */
  knightmate: boolean;
  /** Capablanca -- see capablancaRoom.ts: the room starts from CAPABLANCA_START (10 x 8). Optional: every pre-Capablanca caller is a non-Capablanca game. */
  capablanca?: boolean;
  /** Capablanca Random -- the SERVER picks the start (crcStartForNewGame) unless `initialFen` is given (tests). Optional, like capablanca. */
  capablancaRandom?: boolean;
  /** Crazyhouse -- see crazyhouse.ts: an ordinary start position; a turn is a move OR a drop from the capturer's reserve. */
  crazyhouse: boolean;
  /** Required when `setupChess` is true — the merged, already-validated starting position built by
   * both players' armies. Every other variant's production caller omits it and still self-generates
   * its own starting position (classical, or a random Chess960 back rank) as before; the regression
   * scripts (e.g. scripts/test-giveaway.mjs) pass one to start a room from a hand-built position. */
  initialFen?: string;
  /** From Position (command #53): `initialFen` is a challenger-chosen, already validated start (fromPosition.ts). Ordinary chess, unrated; only
   * marks the room so the wire payloads can say so. Never set together with `setupChess` or any variant flag. */
  fromPosition?: boolean;
  /** See Room.onFinished. */
  onFinished?: (winner: PieceColor | null) => void;
}

function defaultTimeControlLabel(tc: TimeControl): string {
  if (tc.initialSeconds <= 0) return 'No time limit';
  const minutes = Math.round(tc.initialSeconds / 60);
  return tc.incrementSeconds > 0 ? `${minutes} | ${tc.incrementSeconds}` : `${minutes} min`;
}

export interface CreateRoomResult {
  roomId: string;
  whitePlayerToken: string;
  blackPlayerToken: string;
  fen: string;
  whiteMs: number;
  blackMs: number;
  /** Fog of War only — each color's own redacted view of the starting position, for the very
   * first `match_found` payload: even the classical starting position isn't fully visible to
   * either side under this variant's visibility rule (nothing on the back rank is reachable yet),
   * so `fen` above (the true position) is never what either client should actually be shown.
   * Undefined outside Fog of War. */
  whiteView?: { fen: string; visibleSquares: string[] };
  blackView?: { fen: string; visibleSquares: string[] };
}

/** "No time limit": a live game with no clock at all (initialSeconds <= 0). Not Daily/correspondence —
 * the abandonment grace below still applies, so both players must stay connected. */
export function isUnlimitedTimeControl(timeControl: TimeControl): boolean {
  return timeControl.initialSeconds <= 0;
}

/** A DAILY control: a clock of one day or more (the app's Daily presets are 1, 2, 3, 5, 7 and 14 days). Such a game is never forfeited for a disconnect. */
export const DAILY_MIN_SECONDS = 86_400;
export function isDailyTimeControl(timeControl: TimeControl): boolean {
  return timeControl.initialSeconds >= DAILY_MIN_SECONDS;
}

function initialClockMs(timeControl: TimeControl): number {
  // A non-positive initialSeconds means "no clock" (matches the mobile app's "No time limit"
  // time control) — represented as a very large remaining time rather than 0, and the timeout
  // timer is never scheduled for it (see scheduleTimeout), so it's effectively never checked.
  return timeControl.initialSeconds > 0 ? timeControl.initialSeconds * 1000 : Number.MAX_SAFE_INTEGER;
}

/** The `[Variant]` tag a finished room's PGN carries (undefined for the standard/Chess960-style modes, which replay as ordinary chess). */
export function variantPgnTag(
  room: Pick<Room, 'giveaway' | 'atomic' | 'duckChess' | 'spellChess' | 'horde' | 'racingKings' | 'torpedo' | 'knightmate' | 'crazyhouse'> & Partial<Pick<Room, 'capablanca' | 'capablancaRandom'>>,
): string | undefined {
  if (room.capablanca) return 'Capablanca';
  if (room.capablancaRandom) return 'Caparandom'; // Fairy-Stockfish's / pychess's name of Capablanca Random Chess
  return room.giveaway ? 'Antichess' : room.atomic ? 'Atomic' : room.duckChess ? 'Duck' : room.spellChess ? 'Spell' : room.horde ? 'Horde' : room.racingKings ? 'Racing Kings' : room.torpedo ? 'Torpedo' : room.knightmate ? 'Knightmate' : room.crazyhouse ? 'Crazyhouse' : undefined;
}

/**
 * Owns every active game room: authoritative board state (via RoomChessEngine), server-side
 * clocks, and connection tracking. One instance per process, constructed with the Socket.IO
 * server it should push events through.
 */
export class RoomManager {
  private rooms = new Map<string, Room>();
  private socketToRoom = new Map<string, { roomId: string; color: PieceColor }>();
  private socketToSpectatingRoom = new Map<string, string>();

  /** Results of rooms that have just ended, keyed by room id, kept for FINISHED_RETENTION_MS so a player who was offline when the game
   * ended gets the result from `rejoin` instead of "game not found" (see FinishedRoom). */
  private finishedRooms = new Map<string, FinishedRoom>();

  constructor(private io: Server) {
    // Without a sweep a long-running process would keep every finished game's tiny record until a late rejoin happened to look at it.
    // unref()'d so it never keeps the process alive on its own (same approach as ChallengeManager's sweep).
    setInterval(() => this.sweepFinishedRooms(), FINISHED_SWEEP_INTERVAL_MS).unref();
  }

  /** Drops finished-room records older than FINISHED_RETENTION_MS; returns how many were removed. Public so tests can drive the clock. */
  sweepFinishedRooms(now: number = Date.now()): number {
    let removed = 0;
    for (const [roomId, finished] of this.finishedRooms) {
      if (now - finished.finishedAt > FINISHED_RETENTION_MS) {
        this.finishedRooms.delete(roomId);
        removed++;
      }
    }
    return removed;
  }

  createRoom(params: CreateRoomParams): CreateRoomResult {
    const id = randomUUID();
    const capablanca = params.capablanca === true;
    const capablancaRandom = params.capablancaRandom === true;
    const initialFen =
      params.initialFen ??
      (capablancaRandom ? crcStartForNewGame().fen : capablanca ? CAPABLANCA_START_FEN : params.knightmate ? KNIGHTMATE_START_FEN : params.racingKings ? RACING_KINGS_START_FEN : params.horde ? HORDE_START_FEN : params.chess960 ? generateChess960Position() : START_FEN);
    const engine = new RoomChessEngine(initialFen, {
      chess960: params.chess960,
      initialFen,
      giveaway: params.giveaway,
      atomic: params.atomic,
      duckChess: params.duckChess,
      spellChess: params.spellChess,
      horde: params.horde,
      racingKings: params.racingKings,
      torpedo: params.torpedo,
      knightmate: params.knightmate,
      capablanca,
      capablancaRandom,
      crazyhouse: params.crazyhouse,
    });
    const ms = initialClockMs(params.timeControl);
    const whitePlayerToken = randomUUID();
    const blackPlayerToken = randomUUID();

    const room: Room = {
      id,
      engine,
      initialFen,
      fromPosition: params.fromPosition === true,
      chess960: params.chess960,
      kingOfTheHill: params.kingOfTheHill,
      threeCheck: params.threeCheck,
      setupChess: params.setupChess,
      fogOfWar: params.fogOfWar,
      giveaway: params.giveaway,
      atomic: params.atomic,
      duckChess: params.duckChess,
      duckSquare: null,
      spellChess: params.spellChess,
      horde: params.horde,
      racingKings: params.racingKings,
      torpedo: params.torpedo,
      knightmate: params.knightmate,
      capablanca,
      capablancaRandom,
      crazyhouse: params.crazyhouse,
      spellState: initialSpellChessState(),
      repetitionKeys: [],
      timeControl: params.timeControl,
      timeControlLabel: params.timeControlLabel ?? defaultTimeControlLabel(params.timeControl),
      moves: [],
      whiteMs: ms,
      blackMs: ms,
      lastMoveAt: Date.now(),
      clockTimer: null,
      players: {
        w: { socketId: params.white.socketId, userId: params.white.userId, playerToken: whitePlayerToken, disconnectedAt: null, abandonTimer: null },
        b: { socketId: params.black.socketId, userId: params.black.userId, playerToken: blackPlayerToken, disconnectedAt: null, abandonTimer: null },
      },
      status: 'active',
      pendingDrawOfferBy: null,
      lastDrawOfferAt: {},
      spectators: new Set(),
      onFinished: params.onFinished,
    };

    room.repetitionKeys.push(repetitionKey(initialFen, repetitionExtraOf(room)));
    this.rooms.set(id, room);
    this.socketToRoom.set(params.white.socketId, { roomId: id, color: 'w' });
    this.socketToRoom.set(params.black.socketId, { roomId: id, color: 'b' });

    this.scheduleTimeout(room);
    const result: CreateRoomResult = { roomId: id, whitePlayerToken, blackPlayerToken, fen: initialFen, whiteMs: ms, blackMs: ms };
    if (params.fogOfWar) {
      result.whiteView = { fen: buildRedactedFen(engine, 'w'), visibleSquares: [...getVisibleSquares(engine, 'w')] };
      result.blackView = { fen: buildRedactedFen(engine, 'b'), visibleSquares: [...getVisibleSquares(engine, 'b')] };
    }
    return result;
  }

  /** Validates and applies a move submitted by `socketId` — the single point where a client's
   * claim about a move becomes real game state. Rejects anything chess.js (or the Chess960
   * castling logic) doesn't accept, and anything from a socket that isn't actually the side to
   * move in that room. */
  applyMove(
    socketId: string,
    payload: MakeMovePayload
  ): Ack<{
    fen: string;
    san: string;
    turn: PieceColor;
    whiteMs: number;
    blackMs: number;
    visibleSquares?: string[];
    duckSquare?: string | null;
    spellState?: SpellChessState;
    crazyhouse?: CrazyhouseState;
  }> {
    const location = this.socketToRoom.get(socketId);
    if (!location || location.roomId !== payload.roomId) {
      return { ok: false, error: 'No active game found for this connection.' };
    }
    const room = this.rooms.get(location.roomId);
    if (!room || room.status !== 'active') {
      return { ok: false, error: 'The game is no longer active.' };
    }

    const mover = location.color;
    if (room.engine.getTurn() !== mover) {
      return { ok: false, error: "It's not your turn." };
    }

    const opponentColor: PieceColor = mover === 'w' ? 'b' : 'w';
    // Fog of War only — needed BEFORE the move is applied, to later decide (together with the
    // post-move visibility) whether the opponent actually witnessed it — see
    // redactMoveHistory's own pre/post-visibility-union rationale (mobile app's fogOfWar.ts).
    const opponentVisibleBefore = room.fogOfWar ? getVisibleSquares(room.engine, opponentColor) : null;

    // Giveaway: the server is the authority on mandatory capture — a move that is not in the legal
    // Giveaway set (any non-capturing move while a capture exists, castling, a wrong promotion piece...)
    // is rejected here BEFORE it can touch the position; chess.js's own move() would also refuse
    // king captures and king promotion, so Giveaway applies through movePseudoLegal like Fog of War.
    if (room.giveaway && !isLegalGiveawayMove(room.engine, payload.from, payload.to, payload.promotion)) {
      return { ok: false, error: describeGiveawayRejection(room.engine) };
    }

    // Crazyhouse: a DROP rides in the same make_move as a move (`drop` set, `to` = the square). Anything that is not one of the
    // five reserve piece types, outside Crazyhouse, or without a target square is refused here before it touches the room; whether
    // the reserve actually holds that piece and the square is legal is decided by RoomChessEngine.drop (the authority).
    // EQUIVALENT-MUTANT NOTE (Crazyhouse mutation set, "a drop of a junk piece type is accepted"): the RESERVE_PIECE_TYPES test is defence in depth - legalDropSquares
    // already answers [] for a piece type the reserve has no slot for, so RoomChessEngine.drop refuses it anyway. The `!room.crazyhouse` term is NOT redundant (test-crazyhouse.mjs).
    if (payload.drop !== undefined && (!room.crazyhouse || !RESERVE_PIECE_TYPES.includes(payload.drop) || typeof payload.to !== 'string')) {
      return { ok: false, error: 'Invalid move.' };
    }

    // A king promotion only exists in Giveaway; chess.js would refuse it for the other variants too, but
    // rejecting it explicitly keeps the wire type's 'k' from ever reaching move().
    if (!room.giveaway && payload.promotion === 'k') {
      return { ok: false, error: 'Invalid move.' };
    }
    // The Commoner promotion ('m') exists only in Knightmate, and a Knightmate pawn never promotes to a knight (there are no
    // ordinary knights): refuse both here so neither reaches an engine that does not know the piece.
    if (payload.promotion === 'm' ? !room.knightmate : room.knightmate && payload.promotion === 'n') {
      return { ok: false, error: 'Invalid move.' };
    }
    // The Archbishop / Chancellor promotions ('a' / 'c') exist only in Capablanca / Capablanca Random (whose engine checks every other detail).
    if ((payload.promotion === 'a' || payload.promotion === 'c') && !room.capablanca && !room.capablancaRandom) {
      return { ok: false, error: 'Invalid move.' };
    }

    // Duck Chess: a TURN is a regular move AND the duck's new square, applied as one unit. The move is tried on a
    // scratch engine first so a bad (or missing) duck destination refuses the WHOLE turn without touching the
    // room; a move that captures a king needs no placement (the game is over).
    let duckTurn: { engine: RoomChessEngine; result: AppliedMove; duckTo: string | null } | null = null;
    if (room.duckChess) {
      const scratch = new RoomChessEngine(room.engine.getFen(), { duckChess: true, duckSquare: room.duckSquare });
      const probe = scratch.movePseudoLegal(payload.from, payload.to, payload.promotion);
      if (!probe) return { ok: false, error: 'Invalid move.' };
      let duckTo: string | null = null;
      if (probe.captured !== 'k') {
        duckTo = typeof payload.duckTo === 'string' ? payload.duckTo : null;
        if (!duckTo || !isLegalDuckPlacement(scratch.getFen(), room.duckSquare, duckTo)) {
          return { ok: false, error: 'Place the duck on an empty square other than the one it is on.' };
        }
      }
      duckTurn = { engine: scratch, result: duckTo ? { ...probe, duck: duckTo } : probe, duckTo };
    }

    // Spell Chess: a TURN is an OPTIONAL cast (at most one, before the move) then the move, applied as one unit.
    // The cast is validated against the room's own SpellChessState first (an illegal cast refuses the whole turn
    // before touching the room), then the move is tried on a scratch engine built with the resulting
    // frozenSquares/jumpSquare/freezeEscapeActive — the same two-part-turn shape Duck Chess uses above, just
    // with "cast is optional, move is mandatory" instead of duck's "move is mandatory, placement is mandatory
    // unless it was a king capture".
    let spellTurn: { engine: RoomChessEngine; result: AppliedMove; state: SpellChessState } | null = null;
    if (room.spellChess) {
      const cast = payload.spell;
      let stateAfterCast = room.spellState;
      let appliedCast: { type: 'freeze'; center: string; squares: string[] } | { type: 'jump'; square: string } | null = null;
      if (cast && cast.type === 'freeze') {
        if (typeof cast.center !== 'string' || !canCastFreeze(room.spellState, mover)) {
          return { ok: false, error: 'Freeze is not available right now.' };
        }
        stateAfterCast = castFreeze(room.spellState, mover, cast.center);
        appliedCast = { type: 'freeze', center: cast.center, squares: getFreezeZoneSquares(cast.center) };
      } else if (cast && cast.type === 'jump') {
        if (typeof cast.square !== 'string' || !canCastJump(room.spellState, mover) || !room.engine.getPieceAt(cast.square)) {
          return { ok: false, error: 'Jump is not available right now.' };
        }
        stateAfterCast = castJump(room.spellState, mover, cast.square);
        appliedCast = { type: 'jump', square: cast.square };
      } else if (cast) {
        return { ok: false, error: 'Invalid spell cast.' };
      }

      // Through spellTurnContext, which reads the frozen squares from the state BEFORE this cast (a frozen mover who
      // casts their own Freeze must stay frozen) and the check-waiver from the zone cast now — see its doc comment.
      const { frozenSquares, jumpSquare, freezeZone } = spellTurnContext(room.spellState, mover, appliedCast);
      const freezeEscapeActive = freezeZone ? checkIsWaivedByFreeze(room.engine, mover, freezeZone) : false;
      const scratch = new RoomChessEngine(room.engine.getFen(), { spellChess: true, frozenSquares, jumpSquare, freezeEscapeActive });
      const probe = scratch.move(payload.from, payload.to, payload.promotion as 'n' | 'b' | 'r' | 'q' | undefined);
      if (!probe) return { ok: false, error: 'Invalid move.' };
      spellTurn = {
        engine: scratch,
        result: appliedCast ? { ...probe, spell: appliedCast } : probe,
        state: afterSpellChessMove(stateAfterCast, mover),
      };
    }

    const result = duckTurn
      ? duckTurn.result
      : spellTurn
        ? spellTurn.result
        : room.crazyhouse && payload.drop !== undefined
          ? room.engine.drop(payload.drop, payload.to)
          : room.fogOfWar || room.giveaway
            ? room.engine.movePseudoLegal(payload.from, payload.to, payload.promotion)
            : room.engine.move(payload.from, payload.to, payload.promotion as Exclude<typeof payload.promotion, 'k'>);
    if (!result) {
      return { ok: false, error: 'Invalid move.' };
    }
    if (duckTurn) {
      room.engine = duckTurn.engine;
      if (duckTurn.duckTo) {
        room.engine.setDuckSquare(duckTurn.duckTo);
        room.duckSquare = duckTurn.duckTo;
      }
    }
    if (spellTurn) {
      room.engine = spellTurn.engine;
      room.spellState = spellTurn.state;
    }

    const now = Date.now();
    // An unlimited game's "clock" is a constant sentinel (initialClockMs) that must never tick or gain an
    // increment — the clients hide it, and a decremented sentinel would only invite precision drift.
    if (!isUnlimitedTimeControl(room.timeControl)) {
      const elapsed = now - room.lastMoveAt;
      const incrementMs = room.timeControl.incrementSeconds * 1000;
      if (mover === 'w') {
        room.whiteMs = Math.max(0, room.whiteMs - elapsed) + incrementMs;
      } else {
        room.blackMs = Math.max(0, room.blackMs - elapsed) + incrementMs;
      }
    }
    room.lastMoveAt = now;
    room.moves.push(result);
    // The position this move produced (the duck / spell state / pockets are already updated above). Fog of War: the TRUE position.
    room.repetitionKeys.push(repetitionKey(room.engine.getFen(), repetitionExtraOf(room)));
    const repeated = isThreefoldRepetition(room.repetitionKeys);

    const newTurn = room.engine.getTurn();
    const opponentSlot = room.players[opponentColor];
    let moverVisibleSquares: string[] | undefined;

    if (room.fogOfWar) {
      const opponentVisibleAfter = getVisibleSquares(room.engine, opponentColor);
      const revealedToOpponent = opponentVisibleBefore!.has(result.to) || opponentVisibleAfter.has(result.to);
      const opponentPayload: OpponentMovePayload = {
        ...(revealedToOpponent ? { from: result.from, to: result.to, promotion: result.promotion, san: result.san } : {}),
        fen: buildRedactedFen(room.engine, opponentColor),
        turn: newTurn,
        whiteMs: room.whiteMs,
        blackMs: room.blackMs,
        visibleSquares: [...opponentVisibleAfter],
      };
      if (opponentSlot.socketId) {
        this.io.to(opponentSlot.socketId).emit('opponent_move', opponentPayload);
      }
      // Spectators always see the full true position (see fogOfWar.ts's design notes) — never
      // redacted, regardless of either player's own visibility.
      const spectatorPayload: SpectatorMovePayload = {
        from: result.from,
        to: result.to,
        promotion: result.promotion,
        // Spectators see the whole board, so they get the real notation (with '+'/'#'); players never do - see fogOfWarNotation.ts.
        san: result.trueSan ?? result.san,
        fen: room.engine.getFen(),
        turn: newTurn,
        whiteMs: room.whiteMs,
        blackMs: room.blackMs,
        mover,
      };
      this.broadcastToSpectators(room, 'spectator_move', spectatorPayload);
      moverVisibleSquares = [...getVisibleSquares(room.engine, mover)];
    } else {
      const movePayload: OpponentMovePayload = {
        from: result.from,
        to: result.to,
        promotion: result.promotion,
        san: result.san,
        ...(room.duckChess ? { duck: result.duck, duckSquare: room.duckSquare } : {}),
        ...(room.spellChess ? { spell: result.spell, spellState: room.spellState } : {}),
        ...(room.crazyhouse ? { drop: result.drop, crazyhouse: result.crazyhouse } : {}),
        fen: room.engine.getFen(),
        turn: newTurn,
        whiteMs: room.whiteMs,
        blackMs: room.blackMs,
      };
      if (opponentSlot.socketId) {
        this.io.to(opponentSlot.socketId).emit('opponent_move', movePayload);
      }
      const spectatorPayload: SpectatorMovePayload = { ...movePayload, mover };
      this.broadcastToSpectators(room, 'spectator_move', spectatorPayload);
    }

    if (room.fogOfWar) {
      // Fog of War's ONLY win condition — no checkmate/stalemate/draw concept at all (see
      // ChessBoard's own fogOfWar doc comment), so room.engine.isGameOver() is never consulted
      // here: moves went through movePseudoLegal above, which can perfectly well reach a
      // position chess.js would call checkmate/stalemate without anyone's king actually being
      // captured, and that must NOT end the game.
      const winner = getFogOfWarWinner(result, mover);
      if (winner) {
        this.endGame(room, 'fogOfWar', winner);
      } else if (repeated) {
        this.endGame(room, 'repetition', null);
      } else {
        this.scheduleTimeout(room);
      }
    } else if (room.giveaway) {
      // Giveaway has no checkmate/stalemate/draw either — whoever is now to move with no legal move WINS
      // (see giveaway.ts). Kings are ordinary capturable pieces, so there is no king-capture win; a
      // game can only otherwise end by clock, resignation, abandonment or an agreed draw.
      const winner = getGiveawayWinner(room.engine);
      if (winner) {
        this.endGame(room, 'giveaway', winner);
      } else if (repeated) {
        this.endGame(room, 'repetition', null);
      } else {
        this.scheduleTimeout(room);
      }
    } else if (room.duckChess) {
      // Duck Chess: no checkmate/stalemate/draw-by-check — capturing the king is the only decisive result (the move
      // that did so carried no duck); a side to move with no regular move at all (blockaded by the duck and its own
      // pieces) is a draw.
      if (result.captured === 'k') {
        this.endGame(room, 'duckChess', mover);
      } else if (repeated) {
        this.endGame(room, 'repetition', null);
      } else if (hasNoDuckMoves(room.engine)) {
        this.endGame(room, 'draw', null);
      } else {
        this.scheduleTimeout(room);
      }
    } else if (room.atomic) {
      // Atomic: a blown-up king ends the game on the spot (reason 'atomic'); otherwise the usual
      // checkmate / stalemate / draw — all judged by atomic.ts (adjacent kings are never in check, ...) — plus
      // the threefold-repetition draw (checked before them, like every mode, so its reason is 'repetition').
      const kingWinner = getAtomicKingWinner(room.engine.getAtomicPosition());
      if (kingWinner) {
        this.endGame(room, 'atomic', kingWinner);
      } else if (repeated) {
        this.endGame(room, 'repetition', null);
      } else if (room.engine.isGameOver()) {
        const status = room.engine.getStatus();
        const reason: GameOverReason = status === 'checkmate' ? 'checkmate' : status === 'stalemate' ? 'stalemate' : 'draw';
        this.endGame(room, reason, status === 'checkmate' ? mover : null);
      } else {
        this.scheduleTimeout(room);
      }
    } else if (room.spellChess) {
      // Spell Chess: checkmate/stalemate/draw all still apply exactly as normal (judged by chess.js via
      // getStatus()/isGameOver()), PLUS capturing the enemy king outright via a Jump-augmented move ends the
      // game immediately — checked FIRST so isGameOver()/getStatus() are never consulted on the resulting
      // kingless position (both would otherwise misreport it, e.g. as a stalemate draw, exactly like LocalGameScreen's
      // identical chessStatus short-circuit on the mobile app).
      const spellWinner = getSpellChessWinner(result, mover);
      if (spellWinner) {
        this.endGame(room, 'spellChess', spellWinner);
      } else if (repeated) {
        this.endGame(room, 'repetition', null);
      } else if (room.engine.isGameOver()) {
        const status = room.engine.getStatus();
        const reason: GameOverReason = status === 'checkmate' ? 'checkmate' : status === 'stalemate' ? 'stalemate' : 'draw';
        this.endGame(room, reason, status === 'checkmate' ? mover : null);
      } else {
        this.scheduleTimeout(room);
      }
    } else if (room.racingKings) {
      // Racing Kings: a king on the 8th rank decides the game (racingKingsOutcome: a win, or a DRAW when both kings made it),
      // checked FIRST -- chess.js knows nothing of the goal. A null winner on 'racingKings' is the both-kings draw. Everything
      // else (stalemate, fifty-move, insufficient material, repetition) comes from the racing-kings-aware engine.
      const goal = racingKingsOutcome(room.engine);
      if (goal) {
        this.endGame(room, 'racingKings', goal === 'draw' ? null : goal);
      } else if (repeated) {
        this.endGame(room, 'repetition', null);
      } else if (room.engine.isGameOver()) {
        const status = room.engine.getStatus();
        this.endGame(room, status === 'stalemate' ? 'stalemate' : 'draw', null);
      } else {
        this.scheduleTimeout(room);
      }
    } else if (room.capablanca || room.capablancaRandom) {
      // Capablanca / CRC: the generated engine judges the whole game (capablancaGameResult: insufficient material, mate / stalemate, 50 moves, threefold
      // over EVERY position since the start - Fairy-Stockfish's order). The room's generic repetition keys are 8 x 8 and are not consulted here.
      const result = room.engine.getCapablancaResult();
      if (!result || result.kind === 'ongoing') {
        this.scheduleTimeout(room);
      } else if (result.kind === 'checkmate') {
        this.endGame(room, 'checkmate', result.winner);
      } else {
        this.endGame(room, result.kind === 'stalemate' ? 'stalemate' : result.kind === 'threefold' ? 'repetition' : 'draw', null);
      }
    } else if (room.horde) {
      // Horde: Black wins the instant White has no pieces left -- checked FIRST, because chess.js reports that position as
      // STALEMATE (a draw): White to move, no moves, no check. Everything else is chess.js's own judgement via the horde-aware
      // getStatus()/isGameOver(): White wins by checkmating Black's king, stalemate is a draw, and insufficient material never
      // ends a Horde game.
      const hordeWinner = getHordeWinnerFromFen(room.engine.getFen());
      if (hordeWinner) {
        this.endGame(room, 'horde', hordeWinner);
      } else if (repeated) {
        this.endGame(room, 'repetition', null);
      } else if (room.engine.isGameOver()) {
        const status = room.engine.getStatus();
        const reason: GameOverReason = status === 'checkmate' ? 'checkmate' : status === 'stalemate' ? 'stalemate' : 'draw';
        this.endGame(room, reason, status === 'checkmate' ? mover : null);
      } else {
        this.scheduleTimeout(room);
      }
    } else {
      // Checked before the normal chess.js-driven end-of-game logic — reaching the center wins
      // outright regardless of the rest of the position (check/material/etc. don't matter), and
      // chess.js has no idea this rule exists at all, so it can never surface via getStatus()/
      // isGameOver() on its own.
      const kingOfTheHillWinner = room.kingOfTheHill ? room.engine.getKingOfTheHillWinner() : null;
      // Same "checked before the normal chess.js end-of-game logic" reasoning as King of the Hill
      // above — three-checks wins outright regardless of the rest of the position, and chess.js
      // has no idea this rule exists either.
      const threeCheckWinner = room.threeCheck ? room.engine.getThreeCheckWinner() : null;
      if (kingOfTheHillWinner) {
        this.endGame(room, 'kingOfTheHill', kingOfTheHillWinner);
      } else if (threeCheckWinner) {
        this.endGame(room, 'threeCheck', threeCheckWinner);
      } else if (repeated) {
        this.endGame(room, 'repetition', null);
      } else if (room.engine.isGameOver()) {
        const status = room.engine.getStatus();
        const reason: GameOverReason = status === 'checkmate' ? 'checkmate' : status === 'stalemate' ? 'stalemate' : 'draw';
        const winner: PieceColor | null = status === 'checkmate' ? mover : null;
        this.endGame(room, reason, winner);
      } else {
        this.scheduleTimeout(room);
      }
    }

    const moverFen = room.fogOfWar ? buildRedactedFen(room.engine, mover) : room.engine.getFen();
    return {
      ok: true,
      fen: moverFen,
      san: result.san,
      turn: newTurn,
      whiteMs: room.whiteMs,
      blackMs: room.blackMs,
      visibleSquares: moverVisibleSquares,
      duckSquare: room.duckChess ? room.duckSquare : undefined,
      spellState: room.spellChess ? room.spellState : undefined,
      crazyhouse: room.crazyhouse ? room.engine.getCrazyhouseState() : undefined,
    };
  }

  rejoin(socketId: string, payload: RejoinGamePayload): RejoinAck {
    const room = this.rooms.get(payload.roomId);
    if (!room || room.status !== 'active') {
      // A game that ended while the caller was offline: tell them how it ended (only if they hold one of its tokens, and only while the
      // record is still fresh). The socket is deliberately NOT seated or registered anywhere — there is nothing left to take part in.
      const finished = this.finishedRooms.get(payload.roomId);
      if (finished && finished.tokens.includes(payload.playerToken) && Date.now() - finished.finishedAt <= FINISHED_RETENTION_MS) {
        // ok:false on purpose (see RejoinFinishedAck): a client from before this existed must never see ok:true without a `state`.
        return { ok: false, error: 'The game has already ended.', finished: true, gameOver: finished.gameOver };
      }
      return { ok: false, error: 'The game was not found or has already ended.' };
    }

    let color: PieceColor | null = null;
    if (room.players.w.playerToken === payload.playerToken) color = 'w';
    else if (room.players.b.playerToken === payload.playerToken) color = 'b';
    if (!color) {
      return { ok: false, error: 'Invalid playerToken.' };
    }

    const slot = room.players[color];
    if (slot.abandonTimer) {
      clearTimeout(slot.abandonTimer);
      slot.abandonTimer = null;
    }
    // The same account rejoined from another tab / device (command #68): the OLD socket loses the seat. It is told so (the app leaves the game
    // with a message instead of showing a game it no longer owns) and unmapped, so it can neither act for the seat nor, by disconnecting
    // later, start the abandonment countdown on the new connection's seat.
    const previousSocketId = slot.socketId;
    if (previousSocketId && previousSocketId !== socketId) {
      this.socketToRoom.delete(previousSocketId);
      this.io.to(previousSocketId).emit('seat_taken_over', { roomId: room.id } satisfies SeatTakenOverPayload);
    }
    slot.socketId = socketId;
    slot.disconnectedAt = null;
    this.socketToRoom.set(socketId, { roomId: room.id, color });

    const opponentColor: PieceColor = color === 'w' ? 'b' : 'w';
    const opponentSlot = room.players[opponentColor];
    if (opponentSlot.socketId) {
      this.io.to(opponentSlot.socketId).emit('opponent_reconnected', {});
    }

    return {
      ok: true,
      state: {
        fen: room.fogOfWar ? buildRedactedFen(room.engine, color) : room.engine.getFen(),
        ...(room.fromPosition ? { initialFen: room.initialFen, isFromPosition: true } : {}),
        // CRC: the start was the server's choice, so a rejoining player / spectator replays the move list from it (no isFromPosition: it is not that mode).
        ...(room.capablancaRandom ? { initialFen: room.initialFen } : {}),
        turn: room.engine.getTurn(),
        color,
        timeControl: room.timeControl,
        isChess960: room.chess960,
        isKingOfTheHill: room.kingOfTheHill,
        isThreeCheck: room.threeCheck,
        isSetupChess: room.setupChess,
        isFogOfWar: room.fogOfWar,
        isGiveaway: room.giveaway,
        isAtomic: room.atomic,
        isDuckChess: room.duckChess,
        duckSquare: room.duckChess ? room.duckSquare : undefined,
        isSpellChess: room.spellChess,
        isHorde: room.horde,
        isRacingKings: room.racingKings,
        isTorpedo: room.torpedo,
        isKnightmate: room.knightmate,
        isCapablanca: room.capablanca,
        isCapablancaRandom: room.capablancaRandom,
        isCrazyhouse: room.crazyhouse,
        spellState: room.spellChess ? room.spellState : undefined,
        crazyhouse: room.crazyhouse ? room.engine.getCrazyhouseState() : undefined,
        whiteMs: room.whiteMs,
        blackMs: room.blackMs,
        moves: room.fogOfWar ? redactedMovesFor(room, color) : room.moves,
        visibleSquares: room.fogOfWar ? [...getVisibleSquares(room.engine, color)] : undefined,
        opponentConnected: opponentSlot.socketId !== null,
      },
    };
  }

  /** Resolves `socketId` to its active room + seat color, or null if it isn't currently seated
   * in a still-active game — the shared guard every action below (resign, draw, chat) needs. */
  private locateActiveRoom(socketId: string): { room: Room; color: PieceColor } | null {
    const location = this.socketToRoom.get(socketId);
    if (!location) return null;
    const room = this.rooms.get(location.roomId);
    if (!room || room.status !== 'active') return null;
    return { room, color: location.color };
  }

  resign(socketId: string, roomId: string): Ack {
    const located = this.locateActiveRoom(socketId);
    if (!located || located.room.id !== roomId) {
      return { ok: false, error: 'No active game found for this connection.' };
    }
    const { room, color } = located;
    const winner: PieceColor = color === 'w' ? 'b' : 'w';
    this.endGame(room, 'resignation', winner);
    return { ok: true };
  }

  /** Sends a draw offer to the opponent. Guards against spam with a simple per-player cooldown
   * and by only ever allowing one outstanding offer in a room at a time. */
  offerDraw(socketId: string, roomId: string): Ack {
    const located = this.locateActiveRoom(socketId);
    if (!located || located.room.id !== roomId) {
      return { ok: false, error: 'No active game found for this connection.' };
    }
    const { room, color } = located;

    if (room.pendingDrawOfferBy) {
      return { ok: false, error: 'A draw offer is already pending.' };
    }
    const lastOfferAt = room.lastDrawOfferAt[color];
    if (lastOfferAt !== undefined && Date.now() - lastOfferAt < DRAW_OFFER_COOLDOWN_MS) {
      const waitSeconds = Math.ceil((DRAW_OFFER_COOLDOWN_MS - (Date.now() - lastOfferAt)) / 1000);
      return { ok: false, error: `Please wait ${waitSeconds}s before offering another draw.` };
    }

    room.pendingDrawOfferBy = color;
    room.lastDrawOfferAt[color] = Date.now();

    const opponentColor: PieceColor = color === 'w' ? 'b' : 'w';
    const opponentSlot = room.players[opponentColor];
    if (opponentSlot.socketId) {
      const payload: DrawOfferedPayload = { by: color };
      this.io.to(opponentSlot.socketId).emit('draw_offered', payload);
    }
    return { ok: true };
  }

  /** The opponent's response to a pending draw offer — accepting ends the game as a draw;
   * declining just clears the pending flag so a new offer can be made later (subject to the
   * same cooldown as any other offer). */
  respondToDraw(socketId: string, roomId: string, accept: boolean): Ack {
    const located = this.locateActiveRoom(socketId);
    if (!located || located.room.id !== roomId) {
      return { ok: false, error: 'No active game found for this connection.' };
    }
    const { room, color } = located;

    if (!room.pendingDrawOfferBy || room.pendingDrawOfferBy === color) {
      return { ok: false, error: 'There is no draw offer waiting for your response.' };
    }
    const offeredBy = room.pendingDrawOfferBy;
    room.pendingDrawOfferBy = null;

    if (accept) {
      this.endGame(room, 'draw', null);
      return { ok: true };
    }

    const offererSlot = room.players[offeredBy];
    if (offererSlot.socketId) {
      this.io.to(offererSlot.socketId).emit('draw_declined', {});
    }
    return { ok: true };
  }

  /** Relays a chat message to the opponent — no history is kept server-side (nothing to persist
   * or moderate beyond a length cap), it's a pure live relay for the lifetime of the room. */
  sendChatMessage(socketId: string, roomId: string, text: string): Ack {
    const located = this.locateActiveRoom(socketId);
    if (!located || located.room.id !== roomId) {
      return { ok: false, error: 'No active game found for this connection.' };
    }
    const { room, color } = located;

    const trimmed = text.trim().slice(0, CHAT_MAX_LENGTH);
    if (!trimmed) {
      return { ok: false, error: 'Message is empty.' };
    }

    const opponentColor: PieceColor = color === 'w' ? 'b' : 'w';
    const opponentSlot = room.players[opponentColor];
    if (opponentSlot.socketId) {
      const payload: ChatMessagePayload = { from: color, text: trimmed, sentAt: Date.now() };
      this.io.to(opponentSlot.socketId).emit('chat_message', payload);
    }
    return { ok: true };
  }

  /** Every active game, most-recent-first — for the "spectate a game" browse list. Usernames are
   * resolved fresh from the DB each call (rooms only track userId day-to-day) rather than cached,
   * since this is called on-demand (opening the browse screen), not a hot path. */
  async listActiveGames(): Promise<ActiveGameSummary[]> {
    const rooms = [...this.rooms.values()].filter((r) => r.status === 'active');
    const userIds = [...new Set(rooms.flatMap((r) => [r.players.w.userId, r.players.b.userId].filter((id): id is string => id !== null)))];
    const users = userIds.length > 0 ? await prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, username: true } }) : [];
    const usernameById = new Map(users.map((u) => [u.id, u.username]));
    const nameFor = (userId: string | null) => (userId ? (usernameById.get(userId) ?? 'Player') : 'Guest');

    return rooms.map((r) => ({
      roomId: r.id,
      timeControlLabel: r.timeControlLabel,
      ...wireFlagsFromRoom(r),
      whiteUsername: nameFor(r.players.w.userId),
      blackUsername: nameFor(r.players.b.userId),
    }));
  }

  /** Joins `socketId` as a read-only spectator of `roomId` — never touches player slots, and
   * `applyMove`'s own "who's the side to move" check means a spectator's socket could never make
   * a move even if it tried (it isn't seated as either color). */
  spectate(socketId: string, roomId: string): Ack<{ state: SpectateStatePayload }> {
    const room = this.rooms.get(roomId);
    if (!room || room.status !== 'active') {
      return { ok: false, error: 'This game is no longer active.' };
    }
    // A socket switching straight from spectating room A to room B without an intervening
    // stop_spectating (the client always does call it on unmount, but this guards against any
    // path that doesn't) would otherwise leave it registered in room A's spectators forever.
    this.stopSpectating(socketId);
    room.spectators.add(socketId);
    this.socketToSpectatingRoom.set(socketId, roomId);

    return {
      ok: true,
      state: {
        // Spectators always see the full true position, never redacted — see fogOfWar.ts's
        // design notes ("they're not cheating anyone since they're not competing").
        fen: room.engine.getFen(),
        ...(room.fromPosition ? { initialFen: room.initialFen, isFromPosition: true } : {}),
        // CRC: the start was the server's choice, so a rejoining player / spectator replays the move list from it (no isFromPosition: it is not that mode).
        ...(room.capablancaRandom ? { initialFen: room.initialFen } : {}),
        turn: room.engine.getTurn(),
        timeControl: room.timeControl,
        isChess960: room.chess960,
        isKingOfTheHill: room.kingOfTheHill,
        isThreeCheck: room.threeCheck,
        isSetupChess: room.setupChess,
        isFogOfWar: room.fogOfWar,
        isGiveaway: room.giveaway,
        isAtomic: room.atomic,
        isDuckChess: room.duckChess,
        duckSquare: room.duckChess ? room.duckSquare : undefined,
        isSpellChess: room.spellChess,
        isHorde: room.horde,
        isRacingKings: room.racingKings,
        isTorpedo: room.torpedo,
        isKnightmate: room.knightmate,
        isCapablanca: room.capablanca,
        isCapablancaRandom: room.capablancaRandom,
        isCrazyhouse: room.crazyhouse,
        spellState: room.spellChess ? room.spellState : undefined,
        crazyhouse: room.crazyhouse ? room.engine.getCrazyhouseState() : undefined,
        whiteMs: room.whiteMs,
        blackMs: room.blackMs,
        moves: withTrueNotation(room.moves),
      },
    };
  }

  stopSpectating(socketId: string): void {
    const roomId = this.socketToSpectatingRoom.get(socketId);
    if (!roomId) return;
    this.socketToSpectatingRoom.delete(socketId);
    this.rooms.get(roomId)?.spectators.delete(socketId);
  }

  private broadcastToSpectators<T>(room: Room, event: string, payload: T): void {
    for (const spectatorSocketId of room.spectators) {
      this.io.to(spectatorSocketId).emit(event, payload);
    }
  }

  /** Whether the account plays a game that is still running (connected or within its abandonment window): one account, one seat (accountSeats.ts).
   * A tournament game is a room here too, so it counts. */
  hasLiveSeatFor(userId: string): boolean {
    for (const room of this.rooms.values()) {
      if (room.status === 'active' && (room.players.w.userId === userId || room.players.b.userId === userId)) return true;
    }
    return false;
  }

  /** Called from the io-level 'disconnect' handler for every socket, regardless of whether it
   * was actually in a room — a no-op if it wasn't. */
  handleDisconnect(socketId: string): void {
    this.stopSpectating(socketId);

    const location = this.socketToRoom.get(socketId);
    if (!location) return;
    this.socketToRoom.delete(socketId);

    const room = this.rooms.get(location.roomId);
    if (!room || room.status !== 'active') return;

    const slot = room.players[location.color];
    if (slot.socketId !== socketId) return; // a newer connection already replaced this one

    slot.socketId = null;
    slot.disconnectedAt = Date.now();

    // A DAILY game (command #35) has no abandonment forfeit: a player who closes the app for a night is not beaten for it - the clock of days decides. The room stays in memory until
    // the clock, a resignation or a result ends it (14 days at most); it does NOT survive a server restart (persistence is the unbuilt part, TESTING.md "Daily games").
    if (isDailyTimeControl(room.timeControl)) return;

    const opponentColor: PieceColor = location.color === 'w' ? 'b' : 'w';
    const opponentSlot = room.players[opponentColor];
    if (opponentSlot.socketId) {
      this.io.to(opponentSlot.socketId).emit('opponent_disconnected', { graceSeconds: ABANDONMENT_GRACE_MS / 1000 });
    }

    slot.abandonTimer = setTimeout(() => {
      if (room.status !== 'active') return;
      this.endGame(room, 'abandonment', opponentColor);
    }, ABANDONMENT_GRACE_MS);
  }

  private scheduleTimeout(room: Room): void {
    if (room.clockTimer) {
      clearTimeout(room.clockTimer);
      room.clockTimer = null;
    }
    if (isUnlimitedTimeControl(room.timeControl)) return; // nothing to schedule

    const turn = room.engine.getTurn();
    const remaining = turn === 'w' ? room.whiteMs : room.blackMs;
    room.clockTimer = setTimeout(() => {
      if (room.status !== 'active' || room.engine.getTurn() !== turn) return;
      const winner: PieceColor = turn === 'w' ? 'b' : 'w';
      // Knightmate: a flag that falls against an opponent holding ONLY its royal knight is a DRAW (it could never have mated);
      // kmTimeoutResult is the shared rule the app applies to its own clock (knightmateGame.knightmateTimeoutOutcome).
      if (room.knightmate && kmTimeoutResult(kmParseFen(room.engine.getFen()), turn) === 'draw') {
        this.endGame(room, 'timeout', null);
        return;
      }
      this.endGame(room, 'timeout', winner);
    }, Math.max(0, remaining));
  }

  private endGame(room: Room, reason: GameOverReason, winner: PieceColor | null): void {
    room.status = 'finished';
    const gameOverPayload: GameOverPayload = { reason, winner };
    // Remembered for a late rejoin (see FINISHED_RETENTION_MS). Deliberately the FIRST thing after the status flips: once the room is
    // 'finished' a rejoin can no longer reach it, so if anything below threw (an emit to a dying socket, a spectator broadcast) the
    // player would be back to "game not found" with no record to find.
    this.finishedRooms.set(room.id, {
      gameOver: gameOverPayload,
      tokens: [room.players.w.playerToken, room.players.b.playerToken],
      finishedAt: Date.now(),
    });
    if (room.clockTimer) clearTimeout(room.clockTimer);

    for (const color of ['w', 'b'] as const) {
      const slot = room.players[color];
      if (slot.abandonTimer) clearTimeout(slot.abandonTimer);
      if (slot.socketId) {
        const payload: GameOverPayload = { reason, winner };
        this.io.to(slot.socketId).emit('game_over', payload);
        this.socketToRoom.delete(slot.socketId);
      }
    }

    this.broadcastToSpectators(room, 'game_over', gameOverPayload);
    for (const spectatorSocketId of room.spectators) {
      this.socketToSpectatingRoom.delete(spectatorSocketId);
    }

    // Fire-and-forget: persistence is a best-effort side effect and must never delay or risk
    // the game_over broadcast above, which already happened by this point.
    this.persistGameResult(room, winner).catch((err) => {
      console.error(`[rooms] failed to save online game history for room ${room.id}:`, err);
    });

    room.onFinished?.(winner);
    this.rooms.delete(room.id);
  }

  /** Saves one Game row per logged-in player (guests, who have no userId, are skipped — there's
   * no account to attach history to) so every online game — whatever it ended by — shows up in
   * both players' history the same way a Local/Bot game does. Uses the exact same Game model,
   * just with opponentType 'online' plus the two online-only fields (opponentUsername, color). */
  private async persistGameResult(room: Room, winner: PieceColor | null): Promise<void> {
    const userIds = (['w', 'b'] as const)
      .map((c) => room.players[c].userId)
      .filter((id): id is string => id !== null);
    if (userIds.length === 0) return; // both players were guests — nothing to save

    const result = winner === 'w' ? '1-0' : winner === 'b' ? '0-1' : '1/2-1/2';
    const pgn = buildPgn(room.initialFen, withTrueNotation(room.moves), result, variantPgnTag(room));

    const users = await prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, username: true } });
    const usernameById = new Map(users.map((u) => [u.id, u.username]));

    const rows = (['w', 'b'] as const)
      .map((color) => {
        const userId = room.players[color].userId;
        if (!userId) return null;
        const opponentColor: PieceColor = color === 'w' ? 'b' : 'w';
        const opponentUserId = room.players[opponentColor].userId;
        return {
          userId,
          opponentType: 'online' as const,
          opponentUsername: opponentUserId ? (usernameById.get(opponentUserId) ?? null) : null,
          color,
          result,
          pgn,
          timeControl: room.timeControlLabel,
          isChess960: room.chess960,
        };
      })
      .filter((row): row is NonNullable<typeof row> => row !== null);

    await prisma.$transaction(rows.map((data) => prisma.game.create({ data })));
  }
}

/** The variant state a position carries besides the board (repetition.ts): Three-Check's counters, Crazyhouse's pockets and promoted
 * pieces, the duck's square, Spell Chess's whole state. Undefined for the plain modes. Mirrors the app's historyRepetitionKeys. */
function repetitionExtraOf(room: Room): RepetitionExtra | undefined {
  if (!room.threeCheck && !room.crazyhouse && !room.duckChess && !room.spellChess) return undefined;
  return {
    ...(room.threeCheck ? { checks: room.engine.getCheckCounts() } : {}),
    ...(room.crazyhouse ? { crazyhouse: room.engine.getCrazyhouseState() } : {}),
    ...(room.duckChess ? { duck: room.duckSquare } : {}),
    ...(room.spellChess ? { spell: room.spellState } : {}),
  };
}

/** `moves` with each Fog of War move's real notation ('+'/'#') put back - for spectators, who see the whole board, and the finished
 * game's PGN. A live PLAYER payload must never use this (see fogOfWarNotation.ts). */
function withTrueNotation(moves: AppliedMove[]): AppliedMove[] {
  return moves.map((m) => {
    if (m.trueSan === undefined) return m;
    const { trueSan, ...rest } = m;
    return { ...rest, san: trueSan };
  });
}

/** Fog of War only — `room.moves` redacted for a rejoining player's own point of view (see
 * redactMoveHistory). Each entry's fields are all omitted together for a move this viewer never
 * witnessed; always fully populated for one they did. */
function redactedMovesFor(room: Room, viewer: PieceColor): RejoinStatePayload['moves'] {
  return redactMoveHistory(room.initialFen, room.moves, viewer).map((entry) =>
    entry.revealed ? { from: entry.from, to: entry.to, san: entry.san } : {}
  );
}
