// GENERATED FILE - DO NOT EDIT BY HAND.
// Source: src/logic/multiSeat/state.ts in the EM-Chess app repo. Regenerate with `npm run sync:multiseat`; CI runs it with --check.
// The only difference from the source is that relative imports carry the '.js' suffix NodeNext requires.

/**
 * Multi-seat chess on fused half-boards: the game state, the start position and the position string. Spec: MULTISEAT_SPEC.md. Generic in the number of
 * seats. PURE TypeScript: this folder will be mirrored unchanged into the backend, so it imports nothing outside itself (multiSeatRules.test.ts pins it).
 *
 * Gotchas (read before changing anything):
 *   - GREY IS NOT STORED ON THE PIECE. A piece is grey when its owner is in `out`; eliminating a seat therefore greys all its pieces at once.
 *   - A state is IMMUTABLE and plain JSON (no Map, no class), so it can be saved, sent and compared as it is.
 *   - `ep` lives until the next MOVE is played. A stalemated seat's pass and an elimination are not moves, so they leave it standing (as our 4 Player does).
 *   - The position string is like a FEN: it holds the position, not the repetition history (`seen`) and not the result.
 *   - With 2 seats the board is the ordinary chessboard, and there seat 1's king stands on ITS d1 (= e8). No game uses 2 seats; the tests do, to compare
 *     this engine with chess.js. Every real game (3, 5, 6 seats) has the queen on d1 and the king on e1 in every half (spec Q4).
 */

import { CELLS_PER_SEAT, FILES, RANKS, cellAt, cellName, fileOf, ownerOf, parseCell, rankOf, type SeatCount } from './geometry.js';

export const EMPTY = 0;
export const PAWN = 1;
export const KNIGHT = 2;
export const BISHOP = 3;
export const ROOK = 4;
export const QUEEN = 5;
export const KING = 6;

/** A piece is seat * 8 + type; 0 is an empty cell. */
export const pieceOf = (seat: number, type: number): number => seat * 8 + type;
export const seatOf = (piece: number): number => piece >> 3;
export const typeOf = (piece: number): number => piece & 7;

/** Indexed by type. */
export const PIECE_LETTERS = '.PNBRQK';

export type EliminationReason = 'checkmate' | 'resignation' | 'timeout';

export interface Elimination {
  readonly seat: number;
  readonly reason: EliminationReason;
}

/**
 * `lastStanding` is the only win; every other reason is a draw between the seats still active. `onlyBots` (online, command #97c) is not a rule of the board: the engine does not know who plays a
 * seat, so the server says it (game.ts `endWithOnlyBots`).
 */
export type ResultReason = 'lastStanding' | 'repetition' | 'fiftyRounds' | 'kingsOnly' | 'stalemate' | 'allStalemated' | 'onlyBots';

export interface MultiSeatResult {
  readonly reason: ResultReason;
  /** The seats in first place: one after a win, every active seat after a draw. */
  readonly winners: readonly number[];
  /** places[seat], 1 = first. The last eliminated is ranked best among the eliminated. */
  readonly places: readonly number[];
}

export interface MultiSeatState {
  readonly seats: SeatCount;
  /** Piece per cell index (geometry.ts), 0 = empty. */
  readonly cells: readonly number[];
  readonly turn: number;
  /** The eliminated seats, first eliminated first. */
  readonly out: readonly Elimination[];
  /** Two bits per seat: 1 << (seat * 2) = may castle with the a-rook, 2 << (seat * 2) = with the h-rook. */
  readonly castling: number;
  /** The cell a pawn has just skipped with a double step, or -1. The pawn itself stands on `ep + FILES`. */
  readonly ep: number;
  /** Turns (passes too) since the last pawn move, capture or elimination. */
  readonly quiet: number;
  /** How often each position has occurred since `quiet` was last 0 (nothing older can come back). */
  readonly seen: Readonly<Record<string, number>>;
  readonly result: MultiSeatResult | null;
}

/** The file of this seat's king at the start (see the 2-seat gotcha in the header). */
export const kingHomeFile = (seats: SeatCount, seat: number): number => (seats === 2 && seat === 1 ? 3 : 4);

export const isActive = (state: MultiSeatState, seat: number): boolean => !state.out.some((gone) => gone.seat === seat);

export const activeSeats = (state: MultiSeatState): number[] => Array.from({ length: state.seats }, (_, seat) => seat).filter((seat) => isActive(state, seat));

/** Bit `seat` is set for every active seat. */
export const activeMask = (state: MultiSeatState): number => state.out.reduce((mask, gone) => mask & ~(1 << gone.seat), (1 << state.seats) - 1);

/** The next active seat clockwise after `seat`. */
export function nextActiveSeat(state: MultiSeatState, seat: number): number {
  for (let by = 1; by < state.seats; by++) {
    const next = (seat + by) % state.seats;
    if (isActive(state, next)) return next;
  }
  return seat;
}

/** The start position, before anybody has looked at it (`startGame` in game.ts opens a game on it). */
export function startPosition(seats: SeatCount): MultiSeatState {
  const cells = new Array<number>(seats * CELLS_PER_SEAT).fill(EMPTY);
  for (let seat = 0; seat < seats; seat++) {
    const king = kingHomeFile(seats, seat);
    const back = [ROOK, KNIGHT, BISHOP, QUEEN, QUEEN, BISHOP, KNIGHT, ROOK];
    back[king] = KING;
    back.forEach((type, file) => {
      cells[cellAt(seat, file, 0)] = pieceOf(seat, type);
      cells[cellAt(seat, file, 1)] = pieceOf(seat, PAWN);
    });
  }
  return { seats, cells, turn: 0, out: [], castling: (1 << (seats * 2)) - 1, ep: -1, quiet: 0, seen: {}, result: null };
}

// ---------------------------------------------------------------------------------------------------------------------------------------------------
// The position string: "<placement> <turn> <castling> <ep> <eliminated> <quiet>".
//   placement   the halves of seat 0, 1, .. separated by "|"; in a half the ranks 4, 3, 2, 1 separated by "/"; in a rank, files a to h: a piece is its
//               owner's seat and its letter ("0K"), a number is that many empty cells, separated by ",".
//   castling    the rooks that may still castle, by corner: "0a0h1a1h2a2h", or "-".
//   ep          the skipped cell ("1d3") or "-".
//   eliminated  in order, seat and cause (m = checkmate, r = resignation, t = timeout): "2m0r", or "-".
//   quiet       turns since the last pawn move, capture or elimination.

const REASON_LETTERS: Readonly<Record<EliminationReason, string>> = { checkmate: 'm', resignation: 'r', timeout: 't' };
const REASON_BY_LETTER: Readonly<Record<string, EliminationReason>> = { m: 'checkmate', r: 'resignation', t: 'timeout' };

function placementOf(state: MultiSeatState): string {
  const halves: string[] = [];
  for (let seat = 0; seat < state.seats; seat++) {
    const ranks: string[] = [];
    for (let rank = RANKS - 1; rank >= 0; rank--) {
      const tokens: string[] = [];
      let gap = 0;
      for (let file = 0; file < FILES; file++) {
        const piece = state.cells[cellAt(seat, file, rank)];
        if (piece === EMPTY) {
          gap++;
          continue;
        }
        if (gap > 0) tokens.push(String(gap));
        gap = 0;
        tokens.push(`${seatOf(piece)}${PIECE_LETTERS[typeOf(piece)]}`);
      }
      if (gap > 0) tokens.push(String(gap));
      ranks.push(tokens.join(','));
    }
    halves.push(ranks.join('/'));
  }
  return halves.join('|');
}

function castlingText(state: MultiSeatState): string {
  let text = '';
  for (let seat = 0; seat < state.seats; seat++) {
    if (state.castling & (1 << (seat * 2))) text += `${seat}a`;
    if (state.castling & (2 << (seat * 2))) text += `${seat}h`;
  }
  return text || '-';
}

export function serializePosition(state: MultiSeatState): string {
  const out = state.out.map((gone) => `${gone.seat}${REASON_LETTERS[gone.reason]}`).join('') || '-';
  return [placementOf(state), state.turn, castlingText(state), state.ep < 0 ? '-' : cellName(state.ep), out, state.quiet].join(' ');
}

/**
 * What makes two positions "the same" for the threefold repetition: the cells (grey pieces included), the seat to move, the active seats, the castling
 * rights, and the en passant cell only when the seat to move can really capture there (`epUsable`).
 */
export const repetitionKey = (state: MultiSeatState, epUsable: boolean): string =>
  [placementOf(state), state.turn, activeMask(state), state.castling, epUsable ? state.ep : -1].join(' ');

/** The half of `seat` as cells written by the placement text, or false when the text is not one half. */
function readHalf(text: string, seat: number, seats: number, cells: number[]): boolean {
  const ranks = text.split('/');
  if (ranks.length !== RANKS) return false;
  for (let i = 0; i < RANKS; i++) {
    let file = 0;
    for (const token of ranks[i].split(',')) {
      const piece = /^(\d)([PNBRQK])$/.exec(token);
      if (piece) {
        if (Number(piece[1]) >= seats || file >= FILES) return false;
        cells[cellAt(seat, file, RANKS - 1 - i)] = pieceOf(Number(piece[1]), PIECE_LETTERS.indexOf(piece[2]));
        file++;
      } else if (/^[1-8]$/.test(token)) file += Number(token);
      else return false;
    }
    if (file !== FILES) return false;
  }
  return true;
}

/** Could this position stand on a board? Kings, pawns, rights and the en passant cell must fit the pieces. */
function isConsistent(state: MultiSeatState): boolean {
  if (state.turn >= state.seats || !isActive(state, state.turn)) return false;
  for (let seat = 0; seat < state.seats; seat++) {
    const kings = state.cells.filter((piece) => piece === pieceOf(seat, KING)).length;
    if (isActive(state, seat) ? kings !== 1 : kings > 1) return false;
    const rights = (state.castling >> (seat * 2)) & 3;
    if (rights === 0) continue;
    if (!isActive(state, seat) || state.cells[cellAt(seat, kingHomeFile(state.seats, seat), 0)] !== pieceOf(seat, KING)) return false;
    if (rights & 1 && state.cells[cellAt(seat, 0, 0)] !== pieceOf(seat, ROOK)) return false;
    if (rights & 2 && state.cells[cellAt(seat, FILES - 1, 0)] !== pieceOf(seat, ROOK)) return false;
  }
  if (state.cells.some((piece, cell) => typeOf(piece) === PAWN && rankOf(cell) === 0)) return false;
  if (state.ep < 0) return true;
  const behind = state.cells[state.ep - FILES];
  return rankOf(state.ep) === 2 && state.cells[state.ep] === EMPTY && behind === EMPTY && state.cells[state.ep + FILES] === pieceOf(ownerOf(state.ep), PAWN);
}

/**
 * Reads a position string; null when it is malformed, impossible, or not written the way `serializePosition` writes it (so a string has one spelling and
 * the round trip is exact). The result has no history and nobody has looked at it yet: `gameFrom` (game.ts) turns it into a playable game.
 */
export function parsePosition(text: string): MultiSeatState | null {
  const fields = text.split(' ');
  if (fields.length !== 6) return null;
  const [placement, turn, castling, ep, out, quiet] = fields;
  const halves = placement.split('|');
  const seats = halves.length as SeatCount;
  if (seats !== 2 && seats !== 3 && seats !== 5 && seats !== 6) return null;
  const cells = new Array<number>(seats * CELLS_PER_SEAT).fill(EMPTY);
  if (!halves.every((half, seat) => readHalf(half, seat, seats, cells))) return null;
  if (!/^\d$/.test(turn) || !/^\d{1,6}$/.test(quiet) || !/^(-|(\d[ah])+)$/.test(castling) || !/^(-|(\d[mrt])+)$/.test(out)) return null;

  let rights = 0;
  for (const [, seat, side] of castling.matchAll(/(\d)([ah])/g)) rights |= (side === 'a' ? 1 : 2) << (Number(seat) * 2);
  const gone = [...out.matchAll(/(\d)([mrt])/g)].map(([, seat, letter]) => ({ seat: Number(seat), reason: REASON_BY_LETTER[letter] }));
  if (new Set(gone.map((one) => one.seat)).size !== gone.length || gone.some((one) => one.seat >= seats)) return null;

  const state: MultiSeatState = {
    seats,
    cells,
    turn: Number(turn),
    out: gone,
    castling: rights,
    ep: parseCell(ep, seats),
    quiet: Number(quiet),
    seen: {},
    result: null,
  };
  return isConsistent(state) && serializePosition(state) === text ? state : null;
}

/** The castling right that belongs to a corner cell and ends when a piece leaves or reaches it; 0 for any other cell. */
export function castlingBitOf(cell: number): number {
  if (rankOf(cell) !== 0) return 0;
  const file = fileOf(cell);
  if (file === 0) return 1 << (ownerOf(cell) * 2);
  return file === FILES - 1 ? 2 << (ownerOf(cell) * 2) : 0;
}
