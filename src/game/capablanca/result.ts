// GENERATED FILE - DO NOT EDIT BY HAND.
// Source: src/logic/capablanca/result.ts in the EM-Chess app repo. Regenerate with `npm run sync:capablanca`; CI runs it with --check.
// The only difference from the source is that relative imports carry the '.js' suffix NodeNext requires.

/**
 * Capablanca C1b (command #76): how a Capablanca / CRC game ends. Spec: CAPABLANCA_SPEC.md section 7. PURE TypeScript (copied into the backend in C5).
 *
 * Exactly Fairy-Stockfish's decisions for `capablanca` / `caparandom` (commit in the spec), in the order of its game-result function (ffishjs.cpp Board::result
 * with claim_draw, the one Fairy-Stockfish's JavaScript build exposes):
 *   1. insufficient material: a draw when BOTH sides have insufficient material (has_insufficient_material, src/apiutil.h; see capablancaInsufficientMaterial);
 *   2. no legal move: checkmate (the side that moved wins) or stalemate (a draw: chess base, stalemateValue = VALUE_DRAW);
 *   3. 50-move rule: a draw when the half-move clock is >= 100 (Position::is_optional_game_end: rule50 > 2 * 50 - 1; a mate on the 100th half-move is step 2);
 *   4. threefold repetition: a draw when the current position occurred twice before (nFoldRule = 3; "the same position" = capablancaPositionKey: pieces, side to
 *      move, castling rights, the en-passant square Fairy-Stockfish keeps).
 * The app ends the game on 3 and 4 automatically, as it does for its other variants (a "claim" UI is not part of C1b).
 */
import { gameStatus, pieceAt, type CapablancaColor, type CapablancaPosition } from './engine.js';
import { capablancaPositionKey } from './fen.js';

export type CapablancaResult =
  | { readonly kind: 'ongoing' }
  | { readonly kind: 'checkmate'; readonly winner: CapablancaColor }
  | { readonly kind: 'stalemate' }
  | { readonly kind: 'insufficientMaterial' }
  | { readonly kind: 'fiftyMoves' }
  | { readonly kind: 'threefold' };

const FILE_LETTERS = 'abcdefghij';

/**
 * Whether `color` can never mate, as Fairy-Stockfish's has_insufficient_material decides it for capablanca (src/apiutil.h; no hand pieces, no mobility regions,
 * stalemate = draw). Worked out for this variant:
 *   - any pawn, rook, queen, archbishop or chancellor of `color` -> sufficient (A and C mate alone; a pawn can promote to them);
 *   - `color` has bishops: insufficient only if every bishop on the board (BOTH colours') stands on squares of one colour and no piece other than kings and
 *     bishops is on the board (of either colour);
 *   - `color` has knights (and no bishops): insufficient only if that is a single knight and the only non-king piece on the board;
 *   - a bare king -> insufficient.
 */
export function capablancaInsufficientMaterial(pos: CapablancaPosition, color: CapablancaColor): boolean {
  const own: string[] = [];
  const bishopShades = new Set<number>();
  let nonKing = 0;
  let unbound = 0; // pieces other than kings and bishops, both colours
  for (let rank = 0; rank < 8; rank++) {
    for (let file = 0; file < 10; file++) {
      const letter = pieceAt(pos, FILE_LETTERS[file] + String(rank + 1));
      if (letter === null) continue;
      const type = letter.toLowerCase();
      const isOwn = (letter === letter.toUpperCase()) === (color === 'w');
      if (type === 'k') continue;
      nonKing++;
      if (type === 'b') bishopShades.add((file + rank) % 2);
      else unbound++;
      if (isOwn) own.push(type);
    }
  }
  if (own.some((t) => 'prqac'.includes(t))) return false;
  if (own.includes('b') && (bishopShades.size > 1 || unbound > 0)) return false;
  if (own.includes('n') && nonKing >= 2) return false;
  return true;
}

/**
 * The result of a game, given EVERY position from its start to now (`history[history.length - 1]` is the current one; the start position included, so the
 * repetition count is right). Order and rules: see the header.
 */
export function capablancaGameResult(history: readonly CapablancaPosition[]): CapablancaResult {
  if (history.length === 0) throw new Error('capablanca: a game result needs at least the current position');
  const current = history[history.length - 1];
  if (capablancaInsufficientMaterial(current, 'w') && capablancaInsufficientMaterial(current, 'b')) return { kind: 'insufficientMaterial' };
  const status = gameStatus(current);
  if (status.kind !== 'ongoing') return status;
  if (current.halfmoveClock >= 100) return { kind: 'fiftyMoves' };
  const key = capablancaPositionKey(current);
  let seen = 0;
  for (const pos of history) if (capablancaPositionKey(pos) === key) seen++;
  if (seen >= 3) return { kind: 'threefold' };
  return { kind: 'ongoing' };
}
