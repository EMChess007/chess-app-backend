// GENERATED FILE - DO NOT EDIT BY HAND.
// Source: src/logic/capablanca/fen.ts in the EM-Chess app repo. Regenerate with `npm run sync:capablanca`; CI runs it with --check.
// The only difference from the source is that relative imports carry the '.js' suffix NodeNext requires.

/**
 * Capablanca C1b (command #76): the full FEN of a 10 x 8 position, written and read the way Fairy-Stockfish does it, plus the repetition key. Spec:
 * CAPABLANCA_SPEC.md section 5. PURE TypeScript (copied into the backend in C5).
 *
 * Fairy-Stockfish's choices that this file copies (src/position.cpp at the commit in the spec):
 *   - Castling field (Position::fen): classic `capablanca` writes K Q k q; `caparandom` (chess960 = true) ALWAYS writes the castling rook's FILE letter (Shredder
 *     style: "JAja" for the classic setup), kingside before queenside, White before Black. Reading accepts both forms in both variants (Position::set); K / Q
 *     name the OUTERMOST rook on that side of the king.
 *   - En-passant field: written only when a pawn of the side to move attacks the square (Position::do_move sets it then, without a legality check). When READ, the
 *     square is kept only if (a) a pawn of the side to move attacks it, (b) the enemy pawn that double-stepped stands in front of it, (c) the square and the one
 *     behind it (the pawn's start) are empty (Position::set); otherwise it is dropped. The engine keeps the square after every double step; that never changes
 *     the legal moves, only this text and the repetition key, so both go through `fsfEpSquare`.
 */
import { pieceAt, positionFromString, positionToString, type CapablancaPosition, type CapablancaVariant } from './engine.js';

const FILE_LETTERS = 'abcdefghij';
const name = (file: number, rankIndex: number): string => FILE_LETTERS[file] + String(rankIndex + 1);

/** The en-passant square Fairy-Stockfish would keep for this position (see the header), as a square name, or null. */
export function fsfEpSquare(pos: CapablancaPosition): string | null {
  if (pos.epSquare < 0) return null;
  const file = pos.epSquare % 10;
  const rank = (pos.epSquare - file) / 10;
  const white = pos.turn === 'w';
  const ourPawn = white ? 'P' : 'p';
  const theirPawn = white ? 'p' : 'P';
  const toward = white ? 1 : -1; // the side to move's pawn direction
  // (a) a pawn of the side to move attacks the square: it stands one rank behind it (from the mover's view), on a neighbouring file.
  const attackerRank = rank - toward;
  const attacks = [file - 1, file + 1].some((f) => f >= 0 && f < 10 && attackerRank >= 0 && attackerRank < 8 && pieceAt(pos, name(f, attackerRank)) === ourPawn);
  if (!attacks) return null;
  // (b) the double-stepped pawn stands in front of the square (one rank further from the mover).
  if (pieceAt(pos, name(file, rank - toward)) !== theirPawn) return null;
  // (c) the square and the square behind it (where the pawn started) are empty.
  if (pieceAt(pos, name(file, rank)) !== null || pieceAt(pos, name(file, rank + toward)) !== null) return null;
  return name(file, rank);
}

/** The castling field in the form `variant` writes it (see the header). */
function castlingField(pos: CapablancaPosition, variant: CapablancaVariant): string {
  let out = '';
  pos.castling.forEach((rookFile, i) => {
    if (rookFile < 0) return;
    const kingside = i % 2 === 0;
    const letter = variant === 'caparandom' ? FILE_LETTERS[rookFile] : kingside ? 'k' : 'q';
    out += i < 2 ? letter.toUpperCase() : letter;
  });
  return out === '' ? '-' : out;
}

/** The full FEN of a position, exactly as Fairy-Stockfish writes it for `variant` (castling and en-passant fields: see the header). */
export function capablancaFen(pos: CapablancaPosition, variant: CapablancaVariant): string {
  const [placement, turn, , , half, full] = positionToString(pos).split(' ');
  return `${placement} ${turn} ${castlingField(pos, variant)} ${fsfEpSquare(pos) ?? '-'} ${half} ${full}`;
}

/**
 * Reads a FEN of either variant (castling as K Q k q or as rook file letters; missing trailing fields default to "w - - 0 1"). Throws on an invalid FEN (see
 * positionFromString). An en-passant square Fairy-Stockfish would drop is dropped (header), so parse -> write -> parse is stable.
 */
export function parseCapablancaFen(fen: string): CapablancaPosition {
  const pos = positionFromString(fen);
  if (pos.epSquare < 0 || fsfEpSquare(pos) !== null) return pos;
  return Object.freeze({ ...pos, epSquare: -1 });
}

/**
 * The repetition key: placement, side to move, castling rights (as rook files, so the same in both variants) and the en-passant square Fairy-Stockfish keeps.
 * Two positions with the same key are "the same position" for the threefold rule, as Fairy-Stockfish's Zobrist key (pieces, side, castling rights, ep squares).
 */
export function capablancaPositionKey(pos: CapablancaPosition): string {
  const [placement, turn] = positionToString(pos).split(' ');
  return `${placement} ${turn} ${castlingField(pos, 'caparandom')} ${fsfEpSquare(pos) ?? '-'}`;
}
