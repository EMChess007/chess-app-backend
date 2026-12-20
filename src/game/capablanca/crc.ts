// GENERATED FILE - DO NOT EDIT BY HAND.
// Source: src/logic/capablanca/crc.ts in the EM-Chess app repo. Regenerate with `npm run sync:capablanca`; CI runs it with --check.
// The only difference from the source is that relative imports carry the '.js' suffix NodeNext requires.

/**
 * Capablanca C1b (command #76): Capablanca Random Chess (CRC) start positions. Spec: CAPABLANCA_SPEC.md section 2, "Capablanca Random Chess".
 *
 * PURE TypeScript (copied into the backend in C5, like engine.ts). A setup is White's back rank as 10 uppercase letters, file a first ("RNABQKBCNR" = classic).
 *
 * Rules implemented = ONLY the verified minimum (sources and PROVEN / UNPROVEN marks in the spec):
 *   - the back rank holds K, Q, A, C and two each of R, N, B; Black mirrors White (same files);
 *   - the two bishops stand on squares of different colours;
 *   - the king stands between the two rooks.
 * NOT implemented (no primary source could be read in this session, so they stay UNPROVEN): queen and archbishop on different colours, "no unprotected pawn",
 * Scharnagl's position numbering. They would only REMOVE setups; adding them later changes the count and the index scheme below.
 *
 * Count: 5 x 5 bishop pairs x C(8, 3) = 56 rook-king-rook triples x 5! / 2! = 60 arrangements of Q, A, C, N, N = 84000 valid setups.
 * Index scheme (ours, not Scharnagl's): index = ((light * 5 + dark) * 56 + triple) * 60 + rest, where
 *   light = which light square holds a bishop (files b, d, f, h, j in order), dark = which dark square (a, c, e, g, i),
 *   triple = the rank of the rook-king-rook squares among the 56 three-square subsets of the 8 free files (lexicographic, left to right),
 *   rest = the rank of the Q / A / C / N / N order on the 5 remaining files among the 60 distinct orders (lexicographic in the letters A < C < N < Q).
 * setupFromIndex and indexOfSetup are inverse bijections between 0..83999 and the valid setups, so a uniform index gives a uniform setup.
 */

export const CRC_SETUP_COUNT = 84000;

const LIGHT_FILES = [1, 3, 5, 7, 9] as const; // b1 d1 f1 h1 j1 (a1 is dark: file + rank even)
const DARK_FILES = [0, 2, 4, 6, 8] as const;

/** The 56 three-element subsets of 0..7, lexicographic. */
const TRIPLES: readonly (readonly [number, number, number])[] = (() => {
  const out: [number, number, number][] = [];
  for (let a = 0; a < 8; a++) for (let b = a + 1; b < 8; b++) for (let c = b + 1; c < 8; c++) out.push([a, b, c]);
  return out;
})();

/** The 60 distinct orders of the letters A C N N Q, lexicographic. */
const RESTS: readonly string[] = (() => {
  const out: string[] = [];
  const walk = (prefix: string, left: string): void => {
    if (left === '') {
      out.push(prefix);
      return;
    }
    const seen = new Set<string>();
    for (let i = 0; i < left.length; i++) {
      const ch = left[i];
      if (seen.has(ch)) continue;
      seen.add(ch);
      walk(prefix + ch, left.slice(0, i) + left.slice(i + 1));
    }
  };
  walk('', 'ACNNQ');
  return out;
})();

/** The setup (White's back rank, file a first) with this index, 0..83999. Throws on anything else. */
export function crcSetupFromIndex(index: number): string {
  if (!Number.isInteger(index) || index < 0 || index >= CRC_SETUP_COUNT) throw new RangeError(`crc: setup index must be a whole number 0..${CRC_SETUP_COUNT - 1}, got ${index}`);
  const rest = index % 60;
  let n = (index - rest) / 60;
  const triple = n % 56;
  n = (n - triple) / 56;
  const dark = n % 5;
  const light = (n - dark) / 5;
  const rank: string[] = new Array<string>(10).fill('');
  rank[LIGHT_FILES[light]] = 'B';
  rank[DARK_FILES[dark]] = 'B';
  let free = rank.map((p, f) => (p === '' ? f : -1)).filter((f) => f >= 0);
  const [r1, k, r2] = TRIPLES[triple];
  rank[free[r1]] = 'R';
  rank[free[k]] = 'K';
  rank[free[r2]] = 'R';
  free = rank.map((p, f) => (p === '' ? f : -1)).filter((f) => f >= 0);
  RESTS[rest].split('').forEach((letter, i) => {
    rank[free[i]] = letter;
  });
  return rank.join('');
}

/** Why a setup is not a valid CRC back rank (see the header), or null when it is. Uppercase White letters only, file a first. */
export function crcSetupProblem(setup: string): string | null {
  if (typeof setup !== 'string' || !/^[KQACRNB]{10}$/.test(setup)) return 'a setup is 10 uppercase letters from K Q A C R N B';
  if (setup.split('').sort().join('') !== 'ABBCKNNQRR') return 'a setup holds exactly K, Q, A, C and two each of R, N, B';
  const bishops = [setup.indexOf('B'), setup.lastIndexOf('B')];
  if (bishops[0] % 2 === bishops[1] % 2) return 'the bishops must stand on squares of different colours';
  const king = setup.indexOf('K');
  if (!(setup.indexOf('R') < king && king < setup.lastIndexOf('R'))) return 'the king must stand between the two rooks';
  return null;
}

/** The index (0..83999) of a valid setup; throws on an invalid one. Inverse of crcSetupFromIndex. */
export function crcIndexOfSetup(setup: string): number {
  const problem = crcSetupProblem(setup);
  if (problem !== null) throw new Error(`crc: invalid setup "${setup}": ${problem}`);
  const bishops = [setup.indexOf('B'), setup.lastIndexOf('B')];
  const lightFile = bishops.find((f) => f % 2 === 1) as number;
  const darkFile = bishops.find((f) => f % 2 === 0) as number;
  const light = (lightFile - 1) / 2;
  const dark = darkFile / 2;
  const free = [...setup].map((p, f) => (p === 'B' ? -1 : f)).filter((f) => f >= 0);
  const rkr = free.map((f, i) => ('RK'.includes(setup[f]) ? i : -1)).filter((i) => i >= 0);
  const triple = TRIPLES.findIndex((t) => t[0] === rkr[0] && t[1] === rkr[1] && t[2] === rkr[2]);
  const rest = RESTS.indexOf([...setup].filter((p) => 'ACNQ'.includes(p)).join(''));
  return ((light * 5 + dark) * 56 + triple) * 60 + rest;
}

/** The castling field Fairy-Stockfish writes for a CRC start (`caparandom` = chess960 mode: the rooks' FILE letters, kingside first), e.g. "JAja" for the classic setup. */
function crcCastlingField(setup: string): string {
  const left = String.fromCharCode(97 + setup.indexOf('R'));
  const right = String.fromCharCode(97 + setup.lastIndexOf('R'));
  return right.toUpperCase() + left.toUpperCase() + right + left;
}

/** The start FEN of a valid setup, as Fairy-Stockfish writes it for `caparandom`. Throws on an invalid setup. */
export function crcStartFen(setup: string): string {
  const problem = crcSetupProblem(setup);
  if (problem !== null) throw new Error(`crc: invalid setup "${setup}": ${problem}`);
  return `${setup.toLowerCase()}/pppppppppp/10/10/10/10/PPPPPPPPPP/${setup} w ${crcCastlingField(setup)} - 0 1`;
}

/**
 * Whether `fen` is exactly a CRC start position: a valid setup on rank 1, the same mirrored on rank 8, full pawn ranks, empty middle, White to move, all four
 * castling rights (written as rook files, or K / Q / k / q, which name the same rooks here), no en-passant square, counters 0 1.
 */
export function isCrcStartFen(fen: string): boolean {
  const fields = fen.trim().split(/\s+/);
  if (fields.length !== 6) return false;
  const [placement, turn, castling, ep, half, full] = fields;
  const rows = placement.split('/');
  if (rows.length !== 8) return false;
  const setup = rows[7];
  if (crcSetupProblem(setup) !== null || rows[0] !== setup.toLowerCase()) return false;
  if (rows[1] !== 'pppppppppp' || rows[6] !== 'PPPPPPPPPP' || rows.slice(2, 6).some((r) => r !== '10')) return false;
  if (turn !== 'w' || ep !== '-' || half !== '0' || full !== '1') return false;
  return castling === crcCastlingField(setup) || castling === 'KQkq';
}

/**
 * xorshift32 (G. Marsaglia, "Xorshift RNGs", Journal of Statistical Software 8(14), 2003; shifts 13, 17, 5). Integer-only (Math.imul is not needed: shifts and
 * xor on uint32), so every JavaScript engine on every device gives the same sequence. The state is never 0.
 */
function xorshift32(state: number): number {
  let x = state >>> 0;
  x ^= x << 13;
  x >>>= 0;
  x ^= x >>> 17;
  x ^= x << 5;
  return x >>> 0;
}

/** 2^32 - (2^32 mod 84000): the largest multiple of the count that fits in 32 bits; draws at or above it are thrown away, so `draw % count` has no bias. */
const UNBIASED_LIMIT = 4294967296 - (4294967296 % CRC_SETUP_COUNT);

/**
 * The setup index chosen by a 32-bit seed (a whole number 0..4294967295): the same seed gives the same index on every device. Draws xorshift32 from the seed (a
 * seed whose start state would be 0 starts from 1) and rejects draws >= UNBIASED_LIMIT, so for a uniformly random seed every one of the 84000 setups is equally
 * likely (up to the one 32-bit state xorshift32 never produces).
 */
export function crcIndexFromSeed(seed: number): number {
  if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) throw new RangeError(`crc: the seed must be a whole number 0..4294967295, got ${seed}`);
  let state = (seed ^ 0x9e3779b9) >>> 0;
  if (state === 0) state = 1;
  for (;;) {
    state = xorshift32(state);
    if (state < UNBIASED_LIMIT) return state % CRC_SETUP_COUNT;
  }
}

/** The setup chosen by a seed (crcIndexFromSeed), with its index and start FEN. */
export function crcSetupFromSeed(seed: number): { readonly index: number; readonly setup: string; readonly fen: string } {
  const index = crcIndexFromSeed(seed);
  const setup = crcSetupFromIndex(index);
  return { index, setup, fen: crcStartFen(setup) };
}
