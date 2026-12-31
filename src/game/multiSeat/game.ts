// GENERATED FILE - DO NOT EDIT BY HAND.
// Source: src/logic/multiSeat/game.ts in the EM-Chess app repo. Regenerate with `npm run sync:multiseat`; CI runs it with --check.
// The only difference from the source is that relative imports carry the '.js' suffix NodeNext requires.

/**
 * Multi-seat chess: turns, elimination and the end of the game (MULTISEAT_SPEC.md sections 5-7). PURE, generic in the number of seats.
 *
 * THE KEY IDEA (as in our 4 Player, fourPlayer/elimination.ts): mate and stalemate are looked at only when that seat's TURN ARRIVES. After every move
 * `settle` walks from seat to seat until it finds one that can move or the game is over:
 *   - in check without a legal move: checkmated, eliminated on the spot, its turn is used up;
 *   - not in check without a legal move: the turn is passed (with 2 seats left: a draw);
 *   - otherwise it is that seat's turn.
 * So between a mating move and the mated seat's turn the others can still dissolve the mate, and an elimination (whose pieces turn grey) can lift checks
 * on the seats after it. Every state that `startGame`, `gameFrom`, `playMove` and `removeSeat` return is settled: the seat to move has a legal move, or
 * `result` is set.
 */

import { FILES, type SeatCount } from './geometry.js';
import { isInCheck, legalMovesOf, moveOnBoard, moveText, parseMoveText, type Move } from './moves.js';
import {
  EMPTY,
  KING,
  PAWN,
  activeSeats,
  castlingBitOf,
  isActive,
  nextActiveSeat,
  repetitionKey,
  seatOf,
  startPosition,
  typeOf,
  type EliminationReason,
  type MultiSeatResult,
  type MultiSeatState,
  type ResultReason,
} from './state.js';

export type MultiSeatEvent =
  | { readonly kind: 'move'; readonly seat: number; readonly move: Move }
  /** A stalemated seat's turn was skipped. */
  | { readonly kind: 'passed'; readonly seat: number }
  | { readonly kind: 'eliminated'; readonly seat: number; readonly reason: EliminationReason }
  | { readonly kind: 'gameOver'; readonly result: MultiSeatResult };

export interface Applied {
  readonly state: MultiSeatState;
  /** What happened, in order. */
  readonly events: readonly MultiSeatEvent[];
}

const REPETITIONS_FOR_DRAW = 3;
const QUIET_ROUNDS_FOR_DRAW = 50;

/** Ends the game: every seat still active is first, then the eliminated, the last one out ranked best. */
function finish(state: MultiSeatState, reason: ResultReason, events: MultiSeatEvent[]): MultiSeatState {
  const places = new Array<number>(state.seats).fill(1);
  state.out.forEach((gone, i) => (places[gone.seat] = state.seats - i));
  const result: MultiSeatResult = { reason, winners: activeSeats(state), places };
  events.push({ kind: 'gameOver', result });
  return { ...state, result };
}

/** The seat is out: its pieces are grey from now on, its castling rights are gone, and the counters of the draw rules start again. */
function eliminate(state: MultiSeatState, seat: number, reason: EliminationReason, events: MultiSeatEvent[]): MultiSeatState {
  events.push({ kind: 'eliminated', seat, reason });
  return { ...state, out: [...state.out, { seat, reason }], castling: state.castling & ~(3 << (seat * 2)), quiet: 0, seen: {} };
}

/** Every active seat has nothing but its king. A king and a minor piece is NOT dead: other pieces and grey obstacles can help a mate. */
const onlyKingsLeft = (state: MultiSeatState): boolean => state.cells.every((piece) => piece === EMPTY || typeOf(piece) === KING || !isActive(state, seatOf(piece)));

/** Finds the seat that really moves next, starting with `state.turn` (see the header). */
function settle(state: MultiSeatState, events: MultiSeatEvent[]): MultiSeatState {
  let next = state;
  let passes = 0;
  for (;;) {
    const active = activeSeats(next).length;
    if (active === 1) return finish(next, 'lastStanding', events);
    if (onlyKingsLeft(next)) return finish(next, 'kingsOnly', events);

    const seat = next.turn;
    const moves = legalMovesOf(next, seat);
    if (moves.length === 0) {
      if (isInCheck(next, seat)) {
        next = eliminate(next, seat, 'checkmate', events);
        next = { ...next, turn: nextActiveSeat(next, seat) };
        passes = 0;
        continue;
      }
      if (active === 2) return finish(next, 'stalemate', events);
    }

    const key = repetitionKey(next, moves.some((move) => move.kind === 'enPassant'));
    const times = (next.seen[key] ?? 0) + 1;
    next = { ...next, seen: { ...next.seen, [key]: times } };
    if (times >= REPETITIONS_FOR_DRAW) return finish(next, 'repetition', events);
    if (next.quiet >= QUIET_ROUNDS_FOR_DRAW * active) return finish(next, 'fiftyRounds', events);
    if (moves.length > 0) return next;

    events.push({ kind: 'passed', seat });
    passes++;
    if (passes === active) return finish(next, 'allStalemated', events);
    next = { ...next, turn: nextActiveSeat(next, seat), quiet: next.quiet + 1 };
  }
}

/** A new game: seat 0 moves first. */
export const startGame = (seats: SeatCount): MultiSeatState => settle(startPosition(seats), []);

/** Opens a game on a position (`parsePosition`): its history starts here, and mate, stalemate and draws are judged at once. */
export function gameFrom(position: MultiSeatState): Applied {
  const events: MultiSeatEvent[] = [];
  return { state: settle({ ...position, seen: {}, result: null }, events), events };
}

/** The legal moves of the seat to move; none when the game is over. */
export const legalMoves = (state: MultiSeatState): Move[] => (state.result ? [] : legalMovesOf(state, state.turn));

/** The legal move with this text (moves.ts, `moveText`), or null. This is the only way a move from outside (wire, storage) should enter the engine. */
export function findMove(state: MultiSeatState, text: string): Move | null {
  if (!parseMoveText(text, state.seats)) return null;
  return legalMoves(state).find((move) => moveText(move) === text) ?? null;
}

/** Plays a move that `legalMoves` / `findMove` returned for this very state. It is not checked again: a bot plays thousands. */
export function playMove(state: MultiSeatState, move: Move): Applied {
  if (state.result) return { state, events: [] };
  const seat = state.turn;
  const cells = state.cells.slice();
  const mover = typeOf(cells[move.from]);
  moveOnBoard(cells, move);
  let castling = state.castling & ~castlingBitOf(move.from) & ~castlingBitOf(move.to);
  if (mover === KING) castling &= ~(3 << (seat * 2));
  const irreversible = mover === PAWN || move.captured !== EMPTY;
  const events: MultiSeatEvent[] = [{ kind: 'move', seat, move }];
  const moved: MultiSeatState = {
    ...state,
    cells,
    castling,
    turn: nextActiveSeat(state, seat),
    ep: move.kind === 'doubleStep' ? move.from + FILES : -1,
    quiet: irreversible ? 0 : state.quiet + 1,
    seen: irreversible ? {} : state.seen,
  };
  return { state: settle(moved, events), events };
}

/** A seat resigns or runs out of time, at any moment, also out of turn. Nothing happens for a seat that is out already or after the game. */
export function removeSeat(state: MultiSeatState, seat: number, reason: 'resignation' | 'timeout'): Applied {
  if (state.result || seat < 0 || seat >= state.seats || !isActive(state, seat)) return { state, events: [] };
  const events: MultiSeatEvent[] = [];
  const left = eliminate(state, seat, reason, events);
  return { state: settle(seat === state.turn ? { ...left, turn: nextActiveSeat(left, seat) } : left, events), events };
}

/** Nobody but bots is left (MULTISEAT_SPEC.md section 10, Q9): the game ends as it stands, the seats still active share first place. Nothing happens after the game. */
export function endWithOnlyBots(state: MultiSeatState): Applied {
  const events: MultiSeatEvent[] = [];
  return { state: state.result ? state : finish(state, 'onlyBots', events), events };
}

/** The number of move sequences of this length (passes are not moves; a finished game has none). For tests and for comparing two copies of the engine. */
export function perft(state: MultiSeatState, depth: number): number {
  if (depth === 0) return 1;
  const moves = legalMoves(state);
  if (depth === 1) return moves.length;
  return moves.reduce((sum, move) => sum + perft(playMove(state, move).state, depth - 1), 0);
}
