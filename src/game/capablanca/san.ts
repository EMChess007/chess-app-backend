// GENERATED FILE - DO NOT EDIT BY HAND.
// Source: src/logic/capablanca/san.ts in the EM-Chess app repo. Regenerate with `npm run sync:capablanca`; CI runs it with --check.
// The only difference from the source is that relative imports carry the '.js' suffix NodeNext requires.

/**
 * Capablanca C1b (command #76): Standard Algebraic Notation for the 10 x 8 game, written exactly as Fairy-Stockfish's SAN::move_to_san (src/apiutil.h at the
 * commit in CAPABLANCA_SPEC.md) and read back for PGN import. PURE TypeScript (copied into the backend in C5).
 *
 * Writing (Fairy-Stockfish, NOTATION_SAN):
 *   - castling "O-O" (king side = the rook's side, also in CRC) / "O-O-O";
 *   - otherwise the piece letter (K Q R B N A C; none for a pawn), the disambiguation, "x" for a capture (en passant included), the destination square, "=X" for
 *     a promotion (=Q =R =B =N =A =C);
 *   - disambiguation: a pawn capture always gets its file; any other move looks at the OTHER pieces of the same type that have a legal move to the same square:
 *     none -> nothing; none of them on the mover's file -> its file; else none on its rank -> its rank; else the full square;
 *   - "+" when the move gives check and the opponent then has a legal move, "#" when it has none (mate).
 * Reading (sanToMove) accepts that text and also: "0-0" / "0-0-0", a missing "=" before the promotion letter, trailing "!" / "?", "e.p.", a superfluous
 * disambiguation, a missing or extra "+" / "#". It returns null for no legal move or for text that names more than one.
 */
import { applyMove, gameStatus, isInCheck, legalMoves, pieceAt, type CapablancaMove, type CapablancaPosition } from './engine.js';

const typeLetter = (pos: CapablancaPosition, square: string): string => (pieceAt(pos, square) ?? '').toUpperCase();
const isCastle = (m: CapablancaMove): boolean => m.kind === 'castleKingside' || m.kind === 'castleQueenside';
const isCapture = (pos: CapablancaPosition, m: CapablancaMove): boolean => m.kind === 'enPassant' || (!isCastle(m) && pieceAt(pos, m.to) !== null);

/** The SAN of a LEGAL move of `pos` (a move object from legalMoves). */
export function moveToSan(pos: CapablancaPosition, move: CapablancaMove): string {
  const all = legalMoves(pos);
  const after = applyMove(pos, move);
  const suffix = isInCheck(after) ? (gameStatus(after).kind === 'checkmate' ? '#' : '+') : '';
  if (isCastle(move)) return (move.kind === 'castleKingside' ? 'O-O' : 'O-O-O') + suffix;
  const type = typeLetter(pos, move.from);
  let san = type === 'P' ? '' : type;
  if (type === 'P') {
    if (isCapture(pos, move)) san += move.from[0];
  } else {
    const others = all.filter(
      (m) => !isCastle(m) && m.from !== move.from && m.to === move.to && m.promotion === move.promotion && typeLetter(pos, m.from) === type,
    );
    if (others.length > 0) {
      if (!others.some((m) => m.from[0] === move.from[0])) san += move.from[0];
      else if (!others.some((m) => m.from.slice(1) === move.from.slice(1))) san += move.from.slice(1);
      else san += move.from;
    }
  }
  if (isCapture(pos, move)) san += 'x';
  san += move.to;
  if (move.promotion !== undefined) san += '=' + move.promotion.toUpperCase();
  return san + suffix;
}

const SAN_PATTERN = /^([KQRBNAC])?([a-j])?([1-8])?(x)?([a-j][1-8])(?:=?([QRBNACqrbnac]))?$/;

/** The legal move of `pos` that `san` names, or null (no such move, or more than one). See the header for the forms accepted. */
export function sanToMove(pos: CapablancaPosition, san: string): CapablancaMove | null {
  const text = san
    .trim()
    .replace(/(e\.p\.)$/, '')
    .replace(/[+#!?]+$/, '')
    .trim();
  const moves = legalMoves(pos);
  const castle = text.replace(/0/g, 'O');
  if (castle === 'O-O' || castle === 'O-O-O') {
    const kind = castle === 'O-O' ? 'castleKingside' : 'castleQueenside';
    return moves.find((m) => m.kind === kind) ?? null;
  }
  const match = SAN_PATTERN.exec(text);
  if (match === null) return null;
  const [, piece = 'P', fromFile, fromRank, capture, to, promotion] = match;
  const candidates = moves.filter((m) => {
    if (isCastle(m) || m.to !== to || typeLetter(pos, m.from) !== piece) return false;
    if (fromFile !== undefined && m.from[0] !== fromFile) return false;
    if (fromRank !== undefined && m.from.slice(1) !== fromRank) return false;
    if (capture !== undefined && !isCapture(pos, m)) return false;
    return (m.promotion ?? '') === (promotion ?? '').toLowerCase();
  });
  return candidates.length === 1 ? candidates[0] : null;
}
