/**
 * Capablanca / Capablanca Random (CRC) on the server (CAPABLANCA_SPEC.md, step C5): the room-side wrapper around the GENERATED engine in ./capablanca/ (copied from the
 * app's src/logic/capablanca by `npm run sync:capablanca`; never edit that copy). chess.js is 8 x 8 only, so a Capablanca room never touches it: RoomChessEngine's
 * `capablanca` option hands every query (turn, move, status, FEN) to a CapablancaGame.
 *
 * Wire format of a move: `from` + `to` + optional promotion ('q' 'r' 'b' 'n' 'a' 'c') is the move's UCI text, exactly what the app's engine writes. Castling is the
 * king's move: king from + king destination (classic f1 -> i1 / c1), or king from + the castling ROOK's square (the CRC form, needed where a castle shares its
 * from + to with a king step) - both resolved by the engine's own findMove. An omitted promotion on a promoting move is a queen (as in Knightmate).
 *
 * The game keeps EVERY position since the start, because the result (capablancaGameResult) needs them for threefold repetition; the room's generic 8 x 8 repetition
 * keys are not used for this variant (rooms.ts asks result() instead).
 *
 * CRC: the SERVER picks the start position. `crcStartForNewGame` draws a 32-bit seed from node:crypto and maps it with the shared crcSetupFromSeed (uniform over the
 * 84000 setups, the same mapping as the app's), so both players and every spectator receive the same start FEN; Black's army mirrors White's by construction.
 */
import { randomInt } from 'node:crypto';
import {
  CAPABLANCA_START,
  applyMove,
  capablancaFen,
  capablancaGameResult,
  crcSetupFromSeed,
  findMove,
  isInCheck,
  moveToSan,
  parseCapablancaFen,
  type CapablancaPosition,
  type CapablancaResult,
  type CapablancaVariant,
} from './capablanca/index.js';

/** The classic start as the room sends it: CAPABLANCA_START written back through capablancaFen (Fairy-Stockfish text), exactly the app's capablancaStartFen('capablanca'). */
export const CAPABLANCA_START_FEN: string = capablancaFen(parseCapablancaFen(CAPABLANCA_START), 'capablanca');

/** The promotion letters a Capablanca pawn may choose (Fairy-Stockfish `capablanca`): queen, rook, bishop, knight, archbishop, chancellor. */
export const CAPABLANCA_PROMOTIONS: readonly string[] = ['q', 'r', 'b', 'n', 'a', 'c'];

/** A fresh CRC start for one game: the seed the server drew, the setup index and its start FEN (Fairy-Stockfish text). */
export function crcStartForNewGame(seed: number = randomInt(0, 2 ** 32)): { seed: number; index: number; fen: string } {
  const { index, fen } = crcSetupFromSeed(seed);
  return { seed, index, fen };
}

export interface CapablancaAppliedMove {
  from: string;
  /** The king's destination for a castle, whichever form the client sent. */
  to: string;
  promotion?: 'q' | 'r' | 'b' | 'n' | 'a' | 'c';
  san: string;
}

/** One Capablanca / CRC game: its start position, every later position, and the moves between them. */
export class CapablancaGame {
  private readonly history: CapablancaPosition[];
  private readonly variant: CapablancaVariant;

  constructor(fen: string = CAPABLANCA_START_FEN, random = false) {
    this.history = [parseCapablancaFen(fen)];
    this.variant = random ? 'caparandom' : 'capablanca';
  }

  private get current(): CapablancaPosition {
    return this.history[this.history.length - 1];
  }

  turn(): 'w' | 'b' {
    return this.current.turn;
  }

  /** Plays a legal move (see the header for the wire format); null for anything illegal - the position is then unchanged. */
  move(from: string, to: string, promotion?: string): CapablancaAppliedMove | null {
    if (typeof from !== 'string' || typeof to !== 'string') return null;
    if (promotion !== undefined && !CAPABLANCA_PROMOTIONS.includes(promotion)) return null;
    const pos = this.current;
    const found = findMove(pos, `${from}${to}${promotion ?? ''}`) ?? (promotion === undefined ? findMove(pos, `${from}${to}q`) : null);
    if (!found) return null;
    const san = moveToSan(pos, found);
    this.history.push(applyMove(pos, found));
    return { from: found.from, to: found.to, ...(found.promotion ? { promotion: found.promotion as CapablancaAppliedMove['promotion'] } : {}), san };
  }

  /** The game result over the whole history (insufficient material, mate / stalemate, 50 moves, threefold - Fairy-Stockfish's order). */
  result(): CapablancaResult {
    return capablancaGameResult(this.history);
  }

  inCheck(): boolean {
    return isInCheck(this.current);
  }

  /** The current position as FEN, written the Fairy-Stockfish way for this variant (CRC castling letters in `caparandom`). */
  fen(): string {
    return capablancaFen(this.current, this.variant);
  }
}
