// GENERATED FILE - DO NOT EDIT BY HAND.
// Source: src/logic/multiSeat/moves.ts in the EM-Chess app repo. Regenerate with `npm run sync:multiseat`; CI runs it with --check.
// The only difference from the source is that relative imports carry the '.js' suffix NodeNext requires.

/**
 * Multi-seat chess: how pieces move, attack and castle, and which moves are legal (MULTISEAT_SPEC.md sections 3 and 5). Whose turn it is, elimination and
 * the end of the game are in game.ts. PURE, generic in the number of seats.
 *
 * Gotchas (read before changing anything):
 *   - Only ACTIVE seats attack. A grey piece blocks and can be captured, nothing else.
 *   - A LIVING king is never a capture target (spec Q8), even when it stands attacked and it is the attacker's turn. A grey king is an ordinary target (Q3).
 *   - The branches of a diagonal through the centre share their first cells. `lines` remembers where a branch leaves the previous one, so a shared cell is
 *     offered once. Every cell is reached by one route only (multiSeatGeometry.test.ts), so from + to names the chosen branch: no extra mark is needed.
 *   - A pawn's direction depends on whose half it stands in: `forward` at home, `back` in every other half.
 *   - A pawn attacks "backwards" through the centre too, so its attackers are looked up in a table made by inverting its captures, never recomputed.
 */

import { FILES, cellAt, cellName, geometryForSeats, ownerOf, parseCell, rankOf, type Ray, type SeatCount } from './geometry.js';
import { BISHOP, EMPTY, KING, KNIGHT, PAWN, PIECE_LETTERS, QUEEN, ROOK, activeMask, kingHomeFile, pieceOf, seatOf, typeOf, type MultiSeatState } from './state.js';

export type MoveKind = 'plain' | 'doubleStep' | 'enPassant' | 'castle';

export interface Move {
  readonly from: number;
  readonly to: number;
  /** The piece type a pawn becomes, 0 when it does not promote. */
  readonly promotion: number;
  /** The captured piece (0 = none). En passant: the pawn, which does not stand on `to`. */
  readonly captured: number;
  readonly kind: MoveKind;
}

export const PROMOTIONS: readonly number[] = [QUEEN, ROOK, BISHOP, KNIGHT];

interface Line {
  readonly cells: readonly number[];
  /** cells[0 .. fresh - 1] are shared with the previous line (a branch of the same diagonal) and were already offered by it. */
  readonly fresh: number;
}

interface Tables {
  readonly straight: readonly (readonly Line[])[];
  readonly diagonal: readonly (readonly Line[])[];
  readonly knights: readonly (readonly number[])[];
  readonly kings: readonly (readonly number[])[];
  /** pawnStep[seat][cell]: the cell in front of this seat's pawn, -1 at the end of its way. */
  readonly pawnStep: readonly (readonly number[])[];
  readonly pawnCaptures: readonly (readonly (readonly number[])[])[];
  /** pawnAttackers[seat][cell]: where a pawn of this seat must stand to capture on `cell`. */
  readonly pawnAttackers: readonly (readonly (readonly number[])[])[];
}

function linesOf(rays: readonly Ray[]): Line[] {
  return rays.map((ray, i) => {
    const previous = i > 0 && rays[i - 1].direction === ray.direction ? rays[i - 1].cells : [];
    let fresh = 0;
    while (fresh < ray.cells.length && previous[fresh] === ray.cells[fresh]) fresh++;
    return { cells: ray.cells, fresh };
  });
}

function buildTables(seats: SeatCount): Tables {
  const g = geometryForSeats(seats);
  const everySeat = Array.from({ length: seats }, (_, seat) => seat);
  const pawnCaptures = everySeat.map((seat) =>
    g.neighbours.map((near, cell) => (ownerOf(cell) === seat ? [...near.forwardLeft, ...near.forwardRight] : [...near.backLeft, ...near.backRight])),
  );
  return {
    straight: g.orthogonalRays.map(linesOf),
    diagonal: g.diagonalRays.map(linesOf),
    knights: g.knights,
    kings: g.kings,
    pawnStep: everySeat.map((seat) => g.neighbours.map((near, cell) => (ownerOf(cell) === seat ? near.forward : near.back)[0] ?? -1)),
    pawnCaptures,
    pawnAttackers: pawnCaptures.map((captures) => {
      const attackers: number[][] = captures.map(() => []);
      captures.forEach((targets, from) => targets.forEach((to) => attackers[to].push(from)));
      return attackers;
    }),
  };
}

const cache = new Map<number, Tables>();

function tablesFor(seats: SeatCount): Tables {
  let tables = cache.get(seats);
  if (!tables) {
    tables = buildTables(seats);
    cache.set(seats, tables);
  }
  return tables;
}

/** Is `cell` attacked by any seat of `mask` other than `seat`? (Also the bot's: bot.ts asks it about boards that are no game states.) */
export function attackedOn(seats: SeatCount, cells: readonly number[], mask: number, cell: number, seat: number): boolean {
  const tables = tablesFor(seats);
  const hostile = mask & ~(1 << seat);
  const isHostile = (piece: number): boolean => piece !== EMPTY && (hostile & (1 << seatOf(piece))) !== 0;

  for (const from of tables.knights[cell]) if (typeOf(cells[from]) === KNIGHT && isHostile(cells[from])) return true;
  for (const from of tables.kings[cell]) if (typeOf(cells[from]) === KING && isHostile(cells[from])) return true;
  for (let other = 0; other < seats; other++) {
    if ((hostile & (1 << other)) === 0) continue;
    for (const from of tables.pawnAttackers[other][cell]) if (cells[from] === pieceOf(other, PAWN)) return true;
  }
  const seen = (lines: readonly Line[], slider: number): boolean => {
    for (const line of lines) {
      for (const at of line.cells) {
        const piece = cells[at];
        if (piece === EMPTY) continue;
        if (isHostile(piece) && (typeOf(piece) === slider || typeOf(piece) === QUEEN)) return true;
        break;
      }
    }
    return false;
  };
  return seen(tables.straight[cell], ROOK) || seen(tables.diagonal[cell], BISHOP);
}

/** Is this cell attacked by an active opponent of `seat`? */
export const isAttacked = (state: MultiSeatState, cell: number, seat: number): boolean => attackedOn(state.seats, state.cells, activeMask(state), cell, seat);

/** Is this seat's king attacked by any active opponent? */
export const isInCheck = (state: MultiSeatState, seat: number): boolean => isAttacked(state, state.cells.indexOf(pieceOf(seat, KING)), seat);

/** Plays the move on a board (in place). The rook of a castling move goes to the cell the king passed. */
export function moveOnBoard(cells: number[], move: Move): void {
  const piece = cells[move.from];
  cells[move.from] = EMPTY;
  cells[move.to] = move.promotion ? pieceOf(seatOf(piece), move.promotion) : piece;
  if (move.kind === 'enPassant') cells[move.to + FILES] = EMPTY;
  if (move.kind === 'castle') {
    const corner = cellAt(ownerOf(move.from), move.to < move.from ? 0 : FILES - 1, 0);
    cells[(move.from + move.to) / 2] = cells[corner];
    cells[corner] = EMPTY;
  }
}

/** What the move generator reads of a position: the bot's search hands it a board of its own. */
export type MoveBoard = Pick<MultiSeatState, 'seats' | 'cells' | 'ep' | 'castling'>;

/** Every move of `seat` that follows the pieces' ways, whether or not it leaves its own king attacked. Castling is apart (`castlingMoves`). */
export function candidateMoves(state: MoveBoard, seat: number, mask: number): Move[] {
  const { seats, cells } = state;
  const tables = tablesFor(seats);
  const moves: Move[] = [];
  const capturable = (piece: number): boolean => piece !== EMPTY && seatOf(piece) !== seat && !(typeOf(piece) === KING && mask & (1 << seatOf(piece)));
  const offer = (from: number, to: number): void => {
    if (cells[to] === EMPTY || capturable(cells[to])) moves.push({ from, to, promotion: 0, captured: cells[to], kind: 'plain' });
  };
  const slide = (from: number, lines: readonly Line[]): void => {
    for (const line of lines) {
      for (let i = 0; i < line.cells.length; i++) {
        if (i >= line.fresh) offer(from, line.cells[i]);
        if (cells[line.cells[i]] !== EMPTY) break;
      }
    }
  };
  const offerPawn = (from: number, to: number): void => {
    // A pawn never comes back to its own rank 1, so any rank 1 it reaches is another half's: promotion.
    if (rankOf(to) !== 0) moves.push({ from, to, promotion: 0, captured: cells[to], kind: 'plain' });
    else for (const promotion of PROMOTIONS) moves.push({ from, to, promotion, captured: cells[to], kind: 'plain' });
  };

  for (let from = 0; from < cells.length; from++) {
    const piece = cells[from];
    if (piece === EMPTY || seatOf(piece) !== seat) continue;
    switch (typeOf(piece)) {
      case PAWN: {
        const one = tables.pawnStep[seat][from];
        if (one >= 0 && cells[one] === EMPTY) {
          offerPawn(from, one);
          const two = tables.pawnStep[seat][one];
          if (ownerOf(from) === seat && rankOf(from) === 1 && cells[two] === EMPTY) moves.push({ from, to: two, promotion: 0, captured: EMPTY, kind: 'doubleStep' });
        }
        for (const to of tables.pawnCaptures[seat][from]) {
          if (capturable(cells[to])) offerPawn(from, to);
          // The pawn that stepped must be somebody else's: after a round of passes its own seat can be the next to move.
          else if (to === state.ep && ownerOf(to) !== seat) moves.push({ from, to, promotion: 0, captured: cells[to + FILES], kind: 'enPassant' });
        }
        break;
      }
      case KNIGHT:
        for (const to of tables.knights[from]) offer(from, to);
        break;
      case BISHOP:
        slide(from, tables.diagonal[from]);
        break;
      case ROOK:
        slide(from, tables.straight[from]);
        break;
      case QUEEN:
        slide(from, tables.straight[from]);
        slide(from, tables.diagonal[from]);
        break;
      default:
        for (const to of tables.kings[from]) offer(from, to);
    }
  }
  return moves;
}

/** Castling: the right is still there (so king and rook never moved), nothing stands between them, and the king is not attacked on its way. */
export function castlingMoves(state: MoveBoard, seat: number, mask: number): Move[] {
  const moves: Move[] = [];
  const king = cellAt(seat, kingHomeFile(state.seats, seat), 0);
  for (const step of [-1, 1]) {
    if ((state.castling & ((step < 0 ? 1 : 2) << (seat * 2))) === 0) continue;
    const corner = cellAt(seat, step < 0 ? 0 : FILES - 1, 0);
    let free = true;
    for (let cell = king + step; cell !== corner; cell += step) if (state.cells[cell] !== EMPTY) free = false;
    if (!free || [king, king + step, king + 2 * step].some((cell) => attackedOn(state.seats, state.cells, mask, cell, seat))) continue;
    moves.push({ from: king, to: king + 2 * step, promotion: 0, captured: EMPTY, kind: 'castle' });
  }
  return moves;
}

/** The legal moves of `seat` as if it were its turn: its own king may not be left attacked by ANY active opponent. Other kings do not matter. */
export function legalMovesOf(state: MultiSeatState, seat: number): Move[] {
  const mask = activeMask(state);
  const king = state.cells.indexOf(pieceOf(seat, KING));
  const legal = candidateMoves(state, seat, mask).filter((move) => {
    const after = state.cells.slice();
    moveOnBoard(after, move);
    return !attackedOn(state.seats, after, mask, move.from === king ? move.to : king, seat);
  });
  return [...legal, ...castlingMoves(state, seat, mask)];
}

/**
 * The move as text: "0d2-0d4", with the new piece when a pawn promotes: "1b2-1b1=Q". Castling is the king's move ("0e1-0g1"). The branch a bishop, queen
 * or pawn takes at the centre is the seat number of the target cell ("0b2-1c3" or "0b2-2c3"); no two legal moves have the same text.
 */
export const moveText = (move: Move): string => `${cellName(move.from)}-${cellName(move.to)}${move.promotion ? `=${PIECE_LETTERS[move.promotion]}` : ''}`;

export interface MoveRequest {
  readonly from: number;
  readonly to: number;
  readonly promotion: number;
}

/** Reads a move string without asking whether the move is legal; null when it is not a move of a board with this many seats. */
export function parseMoveText(text: string, seats: SeatCount): MoveRequest | null {
  const match = /^(\d[a-h][1-4])-(\d[a-h][1-4])(?:=([QRBN]))?$/.exec(text);
  if (!match) return null;
  const from = parseCell(match[1], seats);
  const to = parseCell(match[2], seats);
  if (from < 0 || to < 0) return null;
  return { from, to, promotion: match[3] ? PIECE_LETTERS.indexOf(match[3]) : 0 };
}
