// GENERATED FILE - DO NOT EDIT BY HAND.
// Source: src/logic/capablanca/engine.ts in the EM-Chess app repo. Regenerate with `npm run sync:capablanca`; CI runs it with --check.
// The only difference from the source is that relative imports carry the '.js' suffix NodeNext requires.

/**
 * Capablanca C1a (command #75): the 10 x 8 rules engine of classic Capablanca chess. Spec: CAPABLANCA_SPEC.md (rules = Fairy-Stockfish's `capablanca` variant).
 *
 * Why it exists: chess.js is 8 x 8 only, so a 10 x 8 game needs its own move generator. This file is PURE TypeScript (no React, no React Native, no chess.js) because
 * step C5 copies it, unchanged, into the backend through a sync script (like logic/fourPlayer). Its only import is the 2-player board geometry (logic/boardGeometry.ts),
 * which C5 must copy too.
 *
 * Gotchas (read before changing anything):
 *   - A square is an INDEX 0..79 here: `rankIndex * 10 + file`, rank index 0 = rank 1 (White's back rank), file 0 = "a". Names ("a1".."j8") only at the API edge, through boardGeometry.
 *   - The board is an Int8Array of piece codes: 0 empty, 1..8 White (P N B R Q K A C), 9..16 Black (the same + 8).
 *   - Castling is written the generic (Chess960 / CRC) way, from the castling RIGHTS, which store the castling rook's FILE: the king always ends on file i (kingside) or
 *     c (queenside) and the rook on the square next to it, inside (h / d), wherever they started (Fairy-Stockfish castlingKingsideFile / castlingQueensideFile). Every square the king or the rook passes or lands on must be empty (except the
 *     castling king and rook themselves), the king must not be in check and no square from its start to its end may be attacked; the final position is then checked like
 *     any move (that also catches a rook that uncovered a check along the back rank, the CRC case). Classic Capablanca is the case king f, rooks a / j.
 *   - The en-passant square is stored after EVERY double step; Fairy-Stockfish keeps it only when a pawn of the side to move attacks it (Position::do_move, not a
 *     legality check). That changes the text of a FEN and the repetition key, never the legal moves: fen.ts writes and keys it the Fairy-Stockfish way.
 *   - C1b (command #76) added, in sibling files: CRC setups (crc.ts), the full FEN with Fairy-Stockfish's castling / en-passant text (fen.ts), SAN (san.ts) and
 *     the game results incl. 50-move rule, repetition and insufficient material (result.ts). Here C1b only added `rookFrom` / moveUci / resolveMove, because in a
 *     CRC position a castling move can share its from + to text with a king step.
 */
import { boardGeometry, parseSquare, squareName, type BoardGeometry } from '../boardGeometry.js';

export const CAPABLANCA_GEOMETRY: BoardGeometry = boardGeometry(10, 8);

/** The classic start position (Fairy-Stockfish `capablanca` startFen, CAPABLANCA_SPEC.md). */
export const CAPABLANCA_START = 'rnabqkbcnr/pppppppppp/10/10/10/10/PPPPPPPPPP/RNABQKBCNR w KQkq - 0 1';

const FILES = 10;
const RANKS = 8;
const SQUARES = FILES * RANKS;

export type CapablancaColor = 'w' | 'b';
/** p pawn, n knight, b bishop, r rook, q queen, k king, a archbishop (bishop + knight), c chancellor (rook + knight). */
export type CapablancaPieceType = 'p' | 'n' | 'b' | 'r' | 'q' | 'k' | 'a' | 'c';

const PIECE_LETTERS = 'pnbrqkac'; // code - 1 (White) / code - 9 (Black)
const PAWN = 1;
const KNIGHT = 2;
const BISHOP = 3;
const ROOK = 4;
const QUEEN = 5;
const KING = 6;
const ARCHBISHOP = 7;
const CHANCELLOR = 8;
const BLACK_OFFSET = 8;
/** Promotion choices, in the order the moves are generated: Q, R, B, N, A, C (Fairy-Stockfish `promotionPieceTypes` of `capablanca`). */
const PROMOTIONS = [QUEEN, ROOK, BISHOP, KNIGHT, ARCHBISHOP, CHANCELLOR] as const;

/** Capablanca and Capablanca Random: a castling king lands on file i (kingside) or c (queenside); the rook next to it, on h or d. */
const KINGSIDE_KING_FILE = 8;
const QUEENSIDE_KING_FILE = 2;

/** A position. Treat it as immutable: every function here returns a new one. */
export interface CapablancaPosition {
  /** 80 piece codes, see the header. Read it through pieceAt. */
  readonly board: Int8Array;
  readonly turn: CapablancaColor;
  /** Castling rook FILE per right, -1 when the right is gone: [White kingside, White queenside, Black kingside, Black queenside]. */
  readonly castling: readonly number[];
  /** The square a double-stepping pawn passed over (index), or -1. */
  readonly epSquare: number;
  readonly halfmoveClock: number;
  readonly fullmoveNumber: number;
}

export type CapablancaMoveKind = 'normal' | 'double' | 'enPassant' | 'castleKingside' | 'castleQueenside';

export interface CapablancaMove {
  readonly from: string;
  /** For castling: the KING's destination (f1 -> i1 / c1 in the classic setup). */
  readonly to: string;
  readonly promotion?: CapablancaPieceType;
  readonly kind: CapablancaMoveKind;
  /**
   * from + to + promotion letter, e.g. "e7e8a", "f1i1" (the move format of Fairy-Stockfish's UCI for classic `capablanca`). In a CRC position a castling move can
   * have the SAME text as a king step (king h1, rook j1: castling and the step h1 -> i1 are both "h1i1"): use `moveUci(move, 'caparandom')` (king takes rook,
   * "h1j1", as Fairy-Stockfish writes castling in `caparandom`) or pass the move OBJECT to applyMove.
   */
  readonly uci: string;
  /** Castling only: the castling rook's start square. */
  readonly rookFrom?: string;
}

export type CapablancaStatus = { readonly kind: 'ongoing' } | { readonly kind: 'checkmate'; readonly winner: CapablancaColor } | { readonly kind: 'stalemate' };

// ---------------------------------------------------------------------------------------------------------------------------------------------------------------------
// Precomputed geometry
// ---------------------------------------------------------------------------------------------------------------------------------------------------------------------

const fileOf = (sq: number): number => sq % FILES;
const rankOf = (sq: number): number => (sq - (sq % FILES)) / FILES;

function jumps(deltas: readonly (readonly [number, number])[]): number[][] {
  const out: number[][] = [];
  for (let sq = 0; sq < SQUARES; sq++) {
    const list: number[] = [];
    for (const [df, dr] of deltas) {
      const f = fileOf(sq) + df;
      const r = rankOf(sq) + dr;
      if (f >= 0 && f < FILES && r >= 0 && r < RANKS) list.push(r * FILES + f);
    }
    out.push(list);
  }
  return out;
}

const KNIGHT_JUMPS = jumps([[1, 2], [2, 1], [2, -1], [1, -2], [-1, -2], [-2, -1], [-2, 1], [-1, 2]]);
const KING_STEPS = jumps([[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]]);
const ORTHOGONAL: readonly (readonly [number, number])[] = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const DIAGONAL: readonly (readonly [number, number])[] = [[1, 1], [-1, 1], [1, -1], [-1, -1]];

/** RAYS[direction][square] = the squares in that direction, nearest first. */
function rays(directions: readonly (readonly [number, number])[]): number[][][] {
  return directions.map(([df, dr]) => {
    const perSquare: number[][] = [];
    for (let sq = 0; sq < SQUARES; sq++) {
      const ray: number[] = [];
      let f = fileOf(sq) + df;
      let r = rankOf(sq) + dr;
      while (f >= 0 && f < FILES && r >= 0 && r < RANKS) {
        ray.push(r * FILES + f);
        f += df;
        r += dr;
      }
      perSquare.push(ray);
    }
    return perSquare;
  });
}

const ORTHOGONAL_RAYS = rays(ORTHOGONAL);
const DIAGONAL_RAYS = rays(DIAGONAL);

const typeOf = (code: number): number => (code > BLACK_OFFSET ? code - BLACK_OFFSET : code);
/** 0 White, 1 Black (code must be non-zero). */
const sideOf = (code: number): number => (code > BLACK_OFFSET ? 1 : 0);
const leapsLikeKnight = (t: number): boolean => t === KNIGHT || t === ARCHBISHOP || t === CHANCELLOR;
const slidesOrthogonally = (t: number): boolean => t === ROOK || t === QUEEN || t === CHANCELLOR;
const slidesDiagonally = (t: number): boolean => t === BISHOP || t === QUEEN || t === ARCHBISHOP;

/**
 * ALIGNED[a * 80 + b] = 1 when b lies on the same rank, file or diagonal as a (a !== b). Command #79b: a move whose piece leaves a square NOT aligned with its own
 * king cannot uncover a check (only a slider along a rank, file or diagonal can be uncovered), so `legalInternal` skips its make / attacked / unmake test.
 */
const ALIGNED = new Uint8Array(SQUARES * SQUARES);
for (let a = 0; a < SQUARES; a++) {
  for (let b = 0; b < SQUARES; b++) {
    const df = fileOf(b) - fileOf(a);
    const dr = rankOf(b) - rankOf(a);
    if (a !== b && (df === 0 || dr === 0 || Math.abs(df) === Math.abs(dr))) ALIGNED[a * SQUARES + b] = 1;
  }
}

/**
 * Whether `square` is attacked by a piece of `by` (0 White, 1 Black) on this board. Hot path (every legality test of the bot's search): indexed loops, no
 * iterator or closure per call (command #79b: Hermes on a phone has no JIT, and an iterator per loop costs there).
 */
function attacked(board: Int8Array, square: number, by: number): boolean {
  const off = by * BLACK_OFFSET;
  const knightSquares = KNIGHT_JUMPS[square];
  for (let i = 0; i < knightSquares.length; i++) {
    const p = board[knightSquares[i]];
    if (p !== 0 && sideOf(p) === by && leapsLikeKnight(typeOf(p))) return true;
  }
  const kingSquares = KING_STEPS[square];
  for (let i = 0; i < kingSquares.length; i++) if (board[kingSquares[i]] === KING + off) return true;
  // A White pawn attacks from one rank BELOW the square, a Black pawn from one rank above.
  const pawnRank = rankOf(square) + (by === 0 ? -1 : 1);
  if (pawnRank >= 0 && pawnRank < RANKS) {
    const f = fileOf(square);
    if (f > 0 && board[pawnRank * FILES + f - 1] === PAWN + off) return true;
    if (f < FILES - 1 && board[pawnRank * FILES + f + 1] === PAWN + off) return true;
  }
  for (let d = 0; d < 4; d++) {
    const ray = ORTHOGONAL_RAYS[d][square];
    for (let i = 0; i < ray.length; i++) {
      const p = board[ray[i]];
      if (p === 0) continue;
      if (sideOf(p) === by && slidesOrthogonally(typeOf(p))) return true;
      break;
    }
  }
  for (let d = 0; d < 4; d++) {
    const ray = DIAGONAL_RAYS[d][square];
    for (let i = 0; i < ray.length; i++) {
      const p = board[ray[i]];
      if (p === 0) continue;
      if (sideOf(p) === by && slidesDiagonally(typeOf(p))) return true;
      break;
    }
  }
  return false;
}

// ---------------------------------------------------------------------------------------------------------------------------------------------------------------------
// The mutable working state (make / unmake), used by move generation and perft
// ---------------------------------------------------------------------------------------------------------------------------------------------------------------------

/** Internal move: from | to << 7 | promotionType << 14 | flag << 18. */
const FLAG_NORMAL = 0;
const FLAG_DOUBLE = 1;
const FLAG_EP = 2;
const FLAG_CASTLE_K = 3;
const FLAG_CASTLE_Q = 4;
const encode = (from: number, to: number, promotion: number, flag: number): number => from | (to << 7) | (promotion << 14) | (flag << 18);
const moveFrom = (m: number): number => m & 127;
const moveTo = (m: number): number => (m >> 7) & 127;
const movePromotion = (m: number): number => (m >> 14) & 15;
const moveFlag = (m: number): number => (m >> 18) & 7;

interface Work {
  board: Int8Array;
  side: number;
  castling: number[];
  ep: number;
  halfmove: number;
  fullmove: number;
  kings: number[];
  /**
   * Command #79b: a pool of undo records, one per make depth (make / unmake are strictly last-in first-out: perft, legality tests, the bot's search), so a make
   * allocates nothing once the pool is as deep as the search. `depth` = how many makes are not yet unmade.
   */
  undos: Undo[];
  depth: number;
}

/** What unmake restores. The castling rights are four numbers (not a copied array): no allocation per make. */
interface Undo {
  captured: number;
  capturedOn: number;
  castling0: number;
  castling1: number;
  castling2: number;
  castling3: number;
  ep: number;
  halfmove: number;
  kingFrom: number;
}

function toWork(pos: CapablancaPosition): Work {
  const board = new Int8Array(pos.board);
  const kings = [-1, -1];
  for (let sq = 0; sq < SQUARES; sq++) {
    if (board[sq] === KING) kings[0] = sq;
    else if (board[sq] === KING + BLACK_OFFSET) kings[1] = sq;
  }
  return {
    board,
    side: pos.turn === 'w' ? 0 : 1,
    castling: [...pos.castling],
    ep: pos.epSquare,
    halfmove: pos.halfmoveClock,
    fullmove: pos.fullmoveNumber,
    kings,
    undos: [],
    depth: 0,
  };
}

/** The castling rook file of right `i` as it was before the move `undo` belongs to. */
function undoCastling(undo: Undo, i: number): number {
  return i === 0 ? undo.castling0 : i === 1 ? undo.castling1 : i === 2 ? undo.castling2 : undo.castling3;
}

function fromWork(w: Work): CapablancaPosition {
  return Object.freeze({
    board: new Int8Array(w.board),
    turn: w.side === 0 ? 'w' : 'b',
    castling: Object.freeze([...w.castling]),
    epSquare: w.ep,
    halfmoveClock: w.halfmove,
    fullmoveNumber: w.fullmove,
  } as CapablancaPosition);
}

/** The castling rook square of right `i` (0 WK, 1 WQ, 2 BK, 3 BQ), or -1. */
function castlingRookSquare(castling: readonly number[], i: number): number {
  return castling[i] < 0 ? -1 : (i < 2 ? 0 : RANKS - 1) * FILES + castling[i];
}

function make(w: Work, m: number): Undo {
  const from = moveFrom(m);
  const to = moveTo(m);
  const flag = moveFlag(m);
  const us = w.side;
  const off = us * BLACK_OFFSET;
  let undo = w.undos[w.depth];
  if (undo === undefined) {
    undo = { captured: 0, capturedOn: -1, castling0: -1, castling1: -1, castling2: -1, castling3: -1, ep: -1, halfmove: 0, kingFrom: -1 };
    w.undos.push(undo);
  }
  w.depth++;
  undo.captured = 0;
  undo.capturedOn = -1;
  undo.castling0 = w.castling[0];
  undo.castling1 = w.castling[1];
  undo.castling2 = w.castling[2];
  undo.castling3 = w.castling[3];
  undo.ep = w.ep;
  undo.halfmove = w.halfmove;
  undo.kingFrom = w.kings[us];
  const piece = w.board[from];
  w.ep = -1;
  if (flag === FLAG_CASTLE_K || flag === FLAG_CASTLE_Q) {
    const right = us * 2 + (flag === FLAG_CASTLE_K ? 0 : 1);
    const rookFrom = castlingRookSquare(w.castling, right);
    const rookTo = flag === FLAG_CASTLE_K ? to - 1 : to + 1;
    w.board[from] = 0;
    w.board[rookFrom] = 0;
    w.board[to] = KING + off;
    w.board[rookTo] = ROOK + off;
    w.kings[us] = to;
    w.halfmove++;
  } else {
    const capturedOn = flag === FLAG_EP ? to + (us === 0 ? -FILES : FILES) : to;
    const captured = w.board[capturedOn];
    if (captured !== 0) {
      undo.captured = captured;
      undo.capturedOn = capturedOn;
      w.board[capturedOn] = 0;
    }
    w.board[from] = 0;
    const promotion = movePromotion(m);
    w.board[to] = promotion !== 0 ? promotion + off : piece;
    if (piece === KING + off) w.kings[us] = to;
    if (flag === FLAG_DOUBLE) w.ep = (from + to) / 2;
    w.halfmove = typeOf(piece) === PAWN || captured !== 0 ? 0 : w.halfmove + 1;
  }
  if (piece === KING + off) {
    w.castling[us * 2] = -1;
    w.castling[us * 2 + 1] = -1;
  }
  for (let i = 0; i < 4; i++) {
    const rookSquare = castlingRookSquare(w.castling, i);
    if (rookSquare >= 0 && (rookSquare === from || rookSquare === to)) w.castling[i] = -1;
  }
  if (us === 1) w.fullmove++;
  w.side = 1 - us;
  return undo;
}

function unmake(w: Work, m: number, undo: Undo): void {
  const from = moveFrom(m);
  const to = moveTo(m);
  const flag = moveFlag(m);
  const us = 1 - w.side;
  const off = us * BLACK_OFFSET;
  w.side = us;
  if (us === 1) w.fullmove--;
  if (flag === FLAG_CASTLE_K || flag === FLAG_CASTLE_Q) {
    const right = us * 2 + (flag === FLAG_CASTLE_K ? 0 : 1);
    const rookFile = undoCastling(undo, right);
    const rookFrom = rookFile < 0 ? -1 : (right < 2 ? 0 : RANKS - 1) * FILES + rookFile;
    const rookTo = flag === FLAG_CASTLE_K ? to - 1 : to + 1;
    w.board[to] = 0;
    w.board[rookTo] = 0;
    w.board[rookFrom] = ROOK + off;
    w.board[from] = KING + off;
  } else {
    const moved = w.board[to];
    w.board[to] = 0;
    w.board[from] = movePromotion(m) !== 0 ? PAWN + off : moved;
    if (undo.captured !== 0) w.board[undo.capturedOn] = undo.captured;
  }
  w.kings[us] = undo.kingFrom;
  w.castling[0] = undo.castling0;
  w.castling[1] = undo.castling1;
  w.castling[2] = undo.castling2;
  w.castling[3] = undo.castling3;
  w.ep = undo.ep;
  w.halfmove = undo.halfmove;
  w.depth--;
}

function pushPawnMove(out: number[], from: number, to: number, flag: number, lastRank: boolean): void {
  if (lastRank) for (const p of PROMOTIONS) out.push(encode(from, to, p, flag));
  else out.push(encode(from, to, 0, flag));
}

/** Pseudo-legal moves (castling already fully checked except the final position). */
function pseudoMoves(w: Work, out: number[]): void {
  const { board } = w;
  const us = w.side;
  const them = 1 - us;
  for (let from = 0; from < SQUARES; from++) {
    const p = board[from];
    if (p === 0 || sideOf(p) !== us) continue;
    const t = typeOf(p);
    if (t === PAWN) {
      const step = us === 0 ? FILES : -FILES;
      const rank = rankOf(from);
      const promoRank = us === 0 ? RANKS - 2 : 1; // a pawn on this rank promotes when it moves
      const startRank = us === 0 ? 1 : RANKS - 2;
      const one = from + step;
      if (board[one] === 0) {
        pushPawnMove(out, from, one, FLAG_NORMAL, rank === promoRank);
        if (rank === startRank && board[one + step] === 0) out.push(encode(from, one + step, 0, FLAG_DOUBLE));
      }
      const f = fileOf(from);
      // The captures toward the a-file, then toward the j-file (the order perft and the bot's move order were proven with).
      if (f > 0) pawnCapture(w, out, from, one - 1, them, rank === promoRank);
      if (f < FILES - 1) pawnCapture(w, out, from, one + 1, them, rank === promoRank);
      continue;
    }
    if (leapsLikeKnight(t)) {
      const jumpsFrom = KNIGHT_JUMPS[from];
      for (let i = 0; i < jumpsFrom.length; i++) {
        const to = jumpsFrom[i];
        const q = board[to];
        if (q === 0 || sideOf(q) === them) out.push(encode(from, to, 0, FLAG_NORMAL));
      }
    }
    if (slidesOrthogonally(t)) slide(board, from, ORTHOGONAL_RAYS, them, out);
    if (slidesDiagonally(t)) slide(board, from, DIAGONAL_RAYS, them, out);
    if (t === KING) {
      const steps = KING_STEPS[from];
      for (let i = 0; i < steps.length; i++) {
        const to = steps[i];
        const q = board[to];
        if (q === 0 || sideOf(q) === them) out.push(encode(from, to, 0, FLAG_NORMAL));
      }
      castlingMoves(w, from, out);
    }
  }
}

function pawnCapture(w: Work, out: number[], from: number, target: number, them: number, promotes: boolean): void {
  const q = w.board[target];
  if (q !== 0 && sideOf(q) === them) pushPawnMove(out, from, target, FLAG_NORMAL, promotes);
  else if (target === w.ep) out.push(encode(from, target, 0, FLAG_EP));
}

function slide(board: Int8Array, from: number, dirRays: number[][][], them: number, out: number[]): void {
  for (let d = 0; d < dirRays.length; d++) {
    const ray = dirRays[d][from];
    for (let i = 0; i < ray.length; i++) {
      const to = ray[i];
      const q = board[to];
      if (q === 0) {
        out.push(encode(from, to, 0, FLAG_NORMAL));
        continue;
      }
      if (sideOf(q) === them) out.push(encode(from, to, 0, FLAG_NORMAL));
      break;
    }
  }
}

function castlingMoves(w: Work, kingFrom: number, out: number[]): void {
  const us = w.side;
  const them = 1 - us;
  const backRank = us === 0 ? 0 : RANKS - 1;
  if (rankOf(kingFrom) !== backRank) return;
  let checked = false; // whether "the king is not in check" was already verified
  for (const wing of [0, 1]) {
    const rookSquare = castlingRookSquare(w.castling, us * 2 + wing);
    if (rookSquare < 0 || w.board[rookSquare] !== ROOK + us * BLACK_OFFSET) continue;
    const kingTo = backRank * FILES + (wing === 0 ? KINGSIDE_KING_FILE : QUEENSIDE_KING_FILE);
    const rookTo = wing === 0 ? kingTo - 1 : kingTo + 1;
    if (!pathClear(w.board, kingFrom, kingTo, kingFrom, rookSquare) || !pathClear(w.board, rookSquare, rookTo, kingFrom, rookSquare)) continue;
    if (!checked) {
      if (attacked(w.board, kingFrom, them)) return;
      checked = true;
    }
    const step = kingTo > kingFrom ? 1 : -1;
    let safe = true;
    for (let s = kingFrom; s !== kingTo; ) {
      s += step;
      if (attacked(w.board, s, them)) {
        safe = false;
        break;
      }
    }
    if (safe) out.push(encode(kingFrom, kingTo, 0, wing === 0 ? FLAG_CASTLE_K : FLAG_CASTLE_Q));
  }
}

/** Every square from `a` to `b` (both included, same rank) is empty or holds the castling king / rook. */
function pathClear(board: Int8Array, a: number, b: number, king: number, rook: number): boolean {
  const lo = Math.min(a, b);
  const hi = Math.max(a, b);
  for (let s = lo; s <= hi; s++) if (board[s] !== 0 && s !== king && s !== rook) return false;
  return true;
}

function legalInternal(w: Work): number[] {
  const pseudo: number[] = [];
  pseudoMoves(w, pseudo);
  const us = w.side;
  const king = w.kings[us];
  const legal: number[] = [];
  // Command #79b: when the king is NOT in check, a move that is not a king move, not en passant and leaves a square not aligned with the king cannot expose the
  // king (nothing else changes which lines reach it), so it is legal without the make / attacked / unmake test. Same list, same order (perft pins it).
  const shortcut = king >= 0 && !attacked(w.board, king, 1 - us);
  const alignedRow = king * SQUARES;
  for (let i = 0; i < pseudo.length; i++) {
    const m = pseudo[i];
    if (shortcut) {
      const from = moveFrom(m);
      if (from !== king && ALIGNED[alignedRow + from] === 0 && moveFlag(m) !== FLAG_EP) {
        legal.push(m);
        continue;
      }
    }
    const undo = make(w, m);
    if (!attacked(w.board, w.kings[us], 1 - us)) legal.push(m);
    unmake(w, m, undo);
  }
  return legal;
}

function perftInternal(w: Work, depth: number): number {
  const moves = legalInternal(w);
  if (depth === 1) return moves.length;
  let nodes = 0;
  for (const m of moves) {
    const undo = make(w, m);
    nodes += perftInternal(w, depth - 1);
    unmake(w, m, undo);
  }
  return nodes;
}

// ---------------------------------------------------------------------------------------------------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------------------------------------------------------------------------------------------------

const sq = (index: number): string => squareName(CAPABLANCA_GEOMETRY, fileOf(index), rankOf(index) + 1) as string;

function indexOf(square: string): number {
  const parsed = parseSquare(CAPABLANCA_GEOMETRY, square);
  if (parsed === null) throw new Error(`capablanca: "${square}" is not a square of the 10 x 8 board`);
  return (parsed.rank - 1) * FILES + parsed.file;
}

function toPublicMove(m: number, castling: readonly number[], side: number): CapablancaMove {
  const flag = moveFlag(m);
  const promotion = movePromotion(m);
  const kind: CapablancaMoveKind = (['normal', 'double', 'enPassant', 'castleKingside', 'castleQueenside'] as const)[flag];
  const from = sq(moveFrom(m));
  const to = sq(moveTo(m));
  if (flag === FLAG_CASTLE_K || flag === FLAG_CASTLE_Q) {
    const rookFrom = sq(castlingRookSquare(castling, side * 2 + (flag === FLAG_CASTLE_K ? 0 : 1)));
    return { from, to, kind, uci: from + to, rookFrom };
  }
  const letter = promotion !== 0 ? (PIECE_LETTERS[promotion - 1] as CapablancaPieceType) : undefined;
  return letter !== undefined ? { from, to, promotion: letter, kind, uci: from + to + letter } : { from, to, kind, uci: from + to };
}

/**
 * Which legal move a request names. A move OBJECT matches by uci AND kind (so a CRC castling move is never mistaken for a king step with the same text). A TEXT
 * matches, in this order: a non-castling move with that uci; a castling move with that uci (king from + king to, the classic form); a castling move written king
 * takes rook (king from + rook square, Fairy-Stockfish's `caparandom` form). Returns the index into `publicMoves`, or -1.
 */
function resolveMove(publicMoves: readonly CapablancaMove[], move: CapablancaMove | string): number {
  if (typeof move !== 'string') return publicMoves.findIndex((m) => m.uci === move.uci && m.kind === move.kind);
  const isCastle = (m: CapablancaMove): boolean => m.rookFrom !== undefined;
  const plain = publicMoves.findIndex((m) => !isCastle(m) && m.uci === move);
  if (plain >= 0) return plain;
  const classic = publicMoves.findIndex((m) => isCastle(m) && m.uci === move);
  if (classic >= 0) return classic;
  return publicMoves.findIndex((m) => isCastle(m) && m.from + m.rookFrom === move);
}

/** Variants that share this engine: classic Capablanca and Capablanca Random Chess (CRC; Fairy-Stockfish `caparandom` = `capablanca` + chess960). */
export type CapablancaVariant = 'capablanca' | 'caparandom';

/** The move as Fairy-Stockfish's UCI writes it in `variant`: castling is king from + king to in `capablanca`, king from + ROOK square in `caparandom`. */
export function moveUci(move: CapablancaMove, variant: CapablancaVariant): string {
  return variant === 'caparandom' && move.rookFrom !== undefined ? move.from + move.rookFrom : move.uci;
}

/** The piece on a square as a FEN letter (uppercase White), or null. */
export function pieceAt(pos: CapablancaPosition, square: string): string | null {
  const code = pos.board[indexOf(square)];
  if (code === 0) return null;
  const letter = PIECE_LETTERS[typeOf(code) - 1];
  return sideOf(code) === 0 ? letter.toUpperCase() : letter;
}

/** Every legal move of the side to move. */
export function legalMoves(pos: CapablancaPosition): CapablancaMove[] {
  const w = toWork(pos);
  return legalInternal(w).map((m) => toPublicMove(m, w.castling, w.side));
}

/**
 * The legal move written as `uci` ("e2e4", "f1i1", "b7b8c"; castling also king takes rook, "h1j1"), or null when there is none. When a king step and a CRC
 * castling move share the text, the text means the king step; castling is then reached by its king-takes-rook form (resolveMove).
 */
export function findMove(pos: CapablancaPosition, uci: string): CapablancaMove | null {
  const moves = legalMoves(pos);
  const i = resolveMove(moves, uci);
  return i >= 0 ? moves[i] : null;
}

/** The position after a LEGAL move (given as a move of legalMoves or its text, see findMove). Throws on an illegal move. */
export function applyMove(pos: CapablancaPosition, move: CapablancaMove | string): CapablancaPosition {
  const w = toWork(pos);
  const internal = legalInternal(w);
  const i = resolveMove(
    internal.map((m) => toPublicMove(m, w.castling, w.side)),
    move,
  );
  if (i < 0) throw new Error(`capablanca: illegal move "${typeof move === 'string' ? move : move.uci}"`);
  make(w, internal[i]);
  return fromWork(w);
}

/** Whether the side to move is in check. */
export function isInCheck(pos: CapablancaPosition): boolean {
  const w = toWork(pos);
  return w.kings[w.side] >= 0 && attacked(w.board, w.kings[w.side], 1 - w.side);
}

/** Checkmate (the side NOT to move wins), stalemate (a draw, as in Fairy-Stockfish) or ongoing. Draw rules other than stalemate are C1b. */
export function gameStatus(pos: CapablancaPosition): CapablancaStatus {
  if (legalMoves(pos).length > 0) return { kind: 'ongoing' };
  return isInCheck(pos) ? { kind: 'checkmate', winner: pos.turn === 'w' ? 'b' : 'w' } : { kind: 'stalemate' };
}

/** Leaf nodes of the legal move tree to `depth` plies (perft). Depth 0 is 1. */
export function perft(pos: CapablancaPosition, depth: number): number {
  if (!Number.isInteger(depth) || depth < 0) throw new RangeError(`capablanca perft: depth must be a whole number >= 0, got ${depth}`);
  return depth === 0 ? 1 : perftInternal(toWork(pos), depth);
}

/**
 * Perft split by first move ("divide"), keyed by uci: the tool for finding where two move generators disagree. A castling move whose uci equals a king step's
 * (CRC only) is keyed king takes rook ("h1j1"), so no two moves share a key.
 */
export function perftDivide(pos: CapablancaPosition, depth: number): Record<string, number> {
  if (!Number.isInteger(depth) || depth < 1) throw new RangeError(`capablanca perftDivide: depth must be a whole number >= 1, got ${depth}`);
  const w = toWork(pos);
  const internal = legalInternal(w);
  const publicMoves = internal.map((m) => toPublicMove(m, w.castling, w.side));
  const plain = new Set(publicMoves.filter((m) => m.rookFrom === undefined).map((m) => m.uci));
  const out: Record<string, number> = {};
  internal.forEach((m, i) => {
    const pm = publicMoves[i];
    const key = pm.rookFrom !== undefined && plain.has(pm.uci) ? pm.from + pm.rookFrom : pm.uci;
    const undo = make(w, m);
    out[key] = depth === 1 ? 1 : perftInternal(w, depth - 1);
    unmake(w, m, undo);
  });
  return out;
}

// ---------------------------------------------------------------------------------------------------------------------------------------------------------------------
// Minimal position text (FEN-like) for tests. The full FEN (C1b) will build on this.
// ---------------------------------------------------------------------------------------------------------------------------------------------------------------------

/**
 * Reads "placement turn castling ep halfmove fullmove" (the last four optional). Placement: ranks 8 -> 1 separated by "/", digits = empty squares (10 allowed),
 * letters pnbrqkac. Castling: "-", K / Q / k / q (the OUTERMOST rook on that side of the king), or a rook's file letter A-J / a-j (CRC / Shredder style).
 * Throws on anything else, on a missing or extra king, on a pawn on the first or last rank and on a castling right without its king and rook on the back rank.
 */
export function positionFromString(text: string): CapablancaPosition {
  const fields = text.trim().split(/\s+/);
  const [placement, turn = 'w', castlingText = '-', epText = '-', halfText = '0', fullText = '1'] = fields;
  if (fields.length > 6) throw new Error('capablanca: too many fields in the position text');
  const rows = placement.split('/');
  if (rows.length !== RANKS) throw new Error(`capablanca: the placement needs ${RANKS} ranks, got ${rows.length}`);
  const board = new Int8Array(SQUARES);
  rows.forEach((row, i) => {
    const rank = RANKS - 1 - i;
    let file = 0;
    for (const token of row.match(/\d+|[a-zA-Z]/g) ?? []) {
      if (/^\d+$/.test(token)) {
        file += Number(token);
        continue;
      }
      const index = PIECE_LETTERS.indexOf(token.toLowerCase());
      if (index < 0) throw new Error(`capablanca: unknown piece "${token}"`);
      if (file >= FILES) throw new Error(`capablanca: rank ${rank + 1} is longer than ${FILES} squares`);
      board[rank * FILES + file] = index + 1 + (token === token.toLowerCase() ? BLACK_OFFSET : 0);
      file++;
    }
    if (file !== FILES || row.replace(/\d+|[a-zA-Z]/g, '') !== '') throw new Error(`capablanca: rank ${rank + 1} must describe exactly ${FILES} squares`);
  });
  const kings = [0, 0];
  for (let s = 0; s < SQUARES; s++) {
    const p = board[s];
    if (p === 0) continue;
    if (typeOf(p) === KING) kings[sideOf(p)]++;
    if (typeOf(p) === PAWN && (rankOf(s) === 0 || rankOf(s) === RANKS - 1)) throw new Error(`capablanca: a pawn on ${sq(s)}`);
  }
  if (kings[0] !== 1 || kings[1] !== 1) throw new Error('capablanca: each side needs exactly one king');
  if (turn !== 'w' && turn !== 'b') throw new Error(`capablanca: the side to move must be w or b, got "${turn}"`);

  const castling = [-1, -1, -1, -1];
  if (castlingText !== '-') {
    for (const ch of castlingText) {
      const side = ch === ch.toUpperCase() ? 0 : 1;
      const backRank = side === 0 ? 0 : RANKS - 1;
      const kingCode = KING + side * BLACK_OFFSET;
      const rookCode = ROOK + side * BLACK_OFFSET;
      let kingFile = -1;
      for (let f = 0; f < FILES; f++) if (board[backRank * FILES + f] === kingCode) kingFile = f;
      if (kingFile < 0) throw new Error(`capablanca: castling right "${ch}" without the king on its back rank`);
      const lower = ch.toLowerCase();
      let rookFile = -1;
      if (lower === 'k') {
        for (let f = FILES - 1; f > kingFile && rookFile < 0; f--) if (board[backRank * FILES + f] === rookCode) rookFile = f;
      } else if (lower === 'q') {
        for (let f = 0; f < kingFile && rookFile < 0; f++) if (board[backRank * FILES + f] === rookCode) rookFile = f;
      } else if (lower >= 'a' && lower <= 'j') {
        rookFile = lower.charCodeAt(0) - 97;
        if (board[backRank * FILES + rookFile] !== rookCode || rookFile === kingFile) rookFile = -1;
      } else {
        throw new Error(`capablanca: unknown castling letter "${ch}"`);
      }
      if (rookFile < 0) throw new Error(`capablanca: castling right "${ch}" without its rook`);
      castling[side * 2 + (rookFile > kingFile ? 0 : 1)] = rookFile;
    }
  }
  let epSquare = -1;
  if (epText !== '-') {
    epSquare = indexOf(epText);
    if (rankOf(epSquare) !== (turn === 'w' ? RANKS - 3 : 2)) throw new Error(`capablanca: "${epText}" cannot be an en-passant square with ${turn} to move`);
  }
  const halfmoveClock = Number(halfText);
  const fullmoveNumber = Number(fullText);
  if (!Number.isInteger(halfmoveClock) || halfmoveClock < 0 || !Number.isInteger(fullmoveNumber) || fullmoveNumber < 1) throw new Error('capablanca: bad move counters');
  return Object.freeze({ board, turn, castling: Object.freeze(castling), epSquare, halfmoveClock, fullmoveNumber } as CapablancaPosition);
}

/** Writes a position in the format positionFromString reads (K / Q / k / q for the outermost rooks, file letters otherwise). */
export function positionToString(pos: CapablancaPosition): string {
  const rows: string[] = [];
  for (let rank = RANKS - 1; rank >= 0; rank--) {
    let row = '';
    let empty = 0;
    for (let file = 0; file < FILES; file++) {
      const code = pos.board[rank * FILES + file];
      if (code === 0) {
        empty++;
        continue;
      }
      if (empty > 0) row += String(empty);
      empty = 0;
      const letter = PIECE_LETTERS[typeOf(code) - 1];
      row += sideOf(code) === 0 ? letter.toUpperCase() : letter;
    }
    if (empty > 0) row += String(empty);
    rows.push(row);
  }
  let castling = '';
  for (let i = 0; i < 4; i++) {
    const rookFile = pos.castling[i];
    if (rookFile < 0) continue;
    const side = i < 2 ? 0 : 1;
    const backRank = side === 0 ? 0 : RANKS - 1;
    const rookCode = ROOK + side * BLACK_OFFSET;
    const kingside = i % 2 === 0;
    let outermost = true;
    for (let f = kingside ? rookFile + 1 : 0; f < (kingside ? FILES : rookFile); f++) if (pos.board[backRank * FILES + f] === rookCode) outermost = false;
    const letter = outermost ? (kingside ? 'k' : 'q') : String.fromCharCode(97 + rookFile);
    castling += side === 0 ? letter.toUpperCase() : letter;
  }
  const ep = pos.epSquare >= 0 ? sq(pos.epSquare) : '-';
  return `${rows.join('/')} ${pos.turn} ${castling === '' ? '-' : castling} ${ep} ${pos.halfmoveClock} ${pos.fullmoveNumber}`;
}

/** The classic start position. */
export function capablancaStartPosition(): CapablancaPosition {
  return positionFromString(CAPABLANCA_START);
}

// ---------------------------------------------------------------------------------------------------------------------------------------------------------------------
// Search kernel (C4, command #79): the mutable make / unmake state, for the bot's search ONLY (logic/capablancaBot.ts)
// ---------------------------------------------------------------------------------------------------------------------------------------------------------------------

/**
 * A mutable position for a search: legal moves as internal integers, make / unmake in place. Why: the public API (legalMoves + applyMove) copies the board and
 * regenerates the legal moves on every applyMove, several times slower per node. Nothing here adds or changes a rule: it is the same make / unmake / legal-move
 * code perft is proven with. Board codes: 0 empty, 1..8 White P N B R Q K A C, 9..16 Black. A move integer: from | to << 7 | promotion type << 14 | flag << 18.
 * Never hand a kernel move to anything but the same kernel; turn it into a public move with `toPublic` (taken BEFORE make, it needs the castling rights).
 */
export interface CapablancaSearchBoard {
  readonly board: Int8Array;
  /** 0 White, 1 Black to move. */
  side(): number;
  halfmoveClock(): number;
  /** Castling rook files [WK, WQ, BK, BQ], -1 = gone; the en-passant square (index) or -1. For the search's position hash. */
  castling(): readonly number[];
  epSquare(): number;
  legal(): number[];
  inCheck(): boolean;
  /** Plays a LEGAL kernel move; returns the token unmake needs. */
  make(move: number): unknown;
  unmake(move: number, token: unknown): void;
  toPublic(move: number): CapablancaMove;
}

/** Fields of a kernel move integer (see CapablancaSearchBoard). */
export const kernelMoveFrom = moveFrom;
export const kernelMoveTo = moveTo;
export const kernelMovePromotion = movePromotion;
/** True for an en-passant capture (the captured pawn is NOT on the destination square). */
export const kernelMoveIsEnPassant = (m: number): boolean => moveFlag(m) === FLAG_EP;
/** True for castling (the destination square holds no captured piece). */
export const kernelMoveIsCastle = (m: number): boolean => moveFlag(m) === FLAG_CASTLE_K || moveFlag(m) === FLAG_CASTLE_Q;

export function capablancaSearchBoard(pos: CapablancaPosition): CapablancaSearchBoard {
  const w = toWork(pos);
  return {
    board: w.board,
    side: () => w.side,
    halfmoveClock: () => w.halfmove,
    castling: () => w.castling,
    epSquare: () => w.ep,
    legal: () => legalInternal(w),
    inCheck: () => w.kings[w.side] >= 0 && attacked(w.board, w.kings[w.side], 1 - w.side),
    make: (m) => make(w, m),
    unmake: (m, token) => unmake(w, m, token as Undo),
    toPublic: (m) => toPublicMove(m, w.castling, w.side),
  };
}
