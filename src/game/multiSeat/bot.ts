// GENERATED FILE - DO NOT EDIT BY HAND.
// Source: src/logic/multiSeat/bot.ts in the EM-Chess app repo. Regenerate with `npm run sync:multiseat`; CI runs it with --check.
// The only difference from the source is that relative imports carry the '.js' suffix NodeNext requires.

/**
 * Multi-seat chess: the bot (command #90, MULTISEAT_SPEC.md section 15). PURE, generic in the number of seats, imports only this folder. Not part of index.ts: only the bot's runner needs it.
 *
 * THE SEARCH IS BEST-REPLY SEARCH (Schadd & Winands, 2011), not paranoid and not max^n. Between two moves of the bot only ONE opponent moves: the one whose move hurts the bot most, the
 * others pass. Why, for a free-for-all:
 *   - the two sides are "me" and "the strongest single reply", so plain alpha-beta works, and one look ahead costs one opponent ply instead of N - 1: the bot sees its own NEXT move at
 *     depth 3 where paranoid needs N + 1 plies (4 with three seats, 7 with six), so the same node budget looks further;
 *   - paranoid assumes that all opponents play together against the bot, which makes it timid, and max^n can hardly prune.
 * With one opponent left it IS ordinary alpha-beta.
 *
 * What a pass changes: positions in which a passing seat stands in check can occur. The engine's rules already allow for that (a living king is never captured), so nothing breaks; and
 * mate is judged as in the game, when the turn arrives: the FIRST opponent to move is out if it is mated; a later one is out only if the seats before it do not break the mate.
 * The root is exact: every root move is played by the engine itself (`playMove`), so a mate, a stalemate, a draw or the end of the game right after the bot's move is the engine's verdict.
 *
 * SCORES (centipawns, the bot's view): its own material and piece-square terms, minus OPPONENT_WEIGHT of what the active opponents have (an even trade helps the third player, so with two or
 * more opponents it is slightly bad; with one opponent the weight is 1), plus ELIMINATION for every opponent that goes out. Winning = MATE - ply, being mated = ply - MATE. A draw is worth
 * what an equal share of the material would be worth (`drawScore`), so a bot that is behind likes it and one that is ahead avoids it.
 *
 * STRENGTH = MULTI_SEAT_BOT_LEVELS, one row per ELO band of the app's bots: a maximum depth, a budget of NODES (a count, never a clock: CHECKLIST.md section 9), score noise and a chance of
 * a random move. Both come from the caller's seeded `rng`, so the same request gives the same move everywhere.
 *
 * The search is a generator that pauses where `step` tells it to; where it pauses never changes the result. It is not a stronger engine than it needs to be: no hash table, and repetitions and
 * the 50 rounds are judged at the root only.
 */
import { FILES, cellAt, fileOf, ownerOf, rankOf, type SeatCount } from './geometry.js';
import { legalMoves, playMove } from './game.js';
import { attackedOn, candidateMoves, castlingMoves, moveOnBoard, type Move } from './moves.js';
import { BISHOP, EMPTY, KING, KNIGHT, PAWN, QUEEN, ROOK, activeMask, castlingBitOf, pieceOf, seatOf, typeOf, type MultiSeatState } from './state.js';

/** Centipawns by piece type (empty, pawn, knight, bishop, rook, queen, king). */
export const PIECE_VALUES: readonly number[] = [0, 100, 300, 325, 500, 950, 0];
/** Winning is worth MATE - ply; a score beyond MATE_THRESHOLD is the end of the game for the bot, one way or the other. */
export const MATE = 100_000;
export const MATE_THRESHOLD = 99_000;
/** An opponent that goes out (less one per ply, so the sooner the better). More than any change of OPPONENT_WEIGHT can take away. */
export const ELIMINATION = 2000;
/** How much of the opponents' material counts against the bot while there are two or more of them. */
export const OPPONENT_WEIGHT = 0.7;
/** 1 / NOW_SHARE of what a root move gains at once is added to its score: a promotion or an elimination that would still be there next time is taken now, not put off for ever. */
const NOW_SHARE = 50;
/** A quiet search capture is skipped when even the taken piece and this margin cannot reach alpha. */
const DELTA_MARGIN = 200;
/** A bound on the length of a capture sequence; the node budget is the real limit. */
const MAX_QUIET_PLIES = 8;
/** The game is an endgame when the active seats have at most this much each, pawns not counted: the kings walk to the centre. */
const ENDGAME_MATERIAL_PER_SEAT = 1300;
const INF = 1_000_000;

export interface MultiSeatBotLevel {
  /** The most plies of the full search: 1 = the bot's move, 2 = the best reply too, 3 = the bot's next move too ... captures are always followed to the end. */
  readonly depth: number;
  /** The most positions one move may cost, the capture search included. */
  readonly nodeBudget: number;
  /** Every root move is misjudged by up to this many centipawns: weak bots choose among close moves like a human. */
  readonly noiseCp: number;
  /** The chance of not thinking at all: any legal move. */
  readonly randomMoveChance: number;
}

/** A bot plays by the last row whose `minElo` it reaches (the app's bots: 400 .. 3000, logic/bots.ts). */
export const MULTI_SEAT_BOT_LEVELS: readonly { readonly minElo: number; readonly level: MultiSeatBotLevel }[] = [
  { minElo: 0, level: { depth: 1, nodeBudget: 1500, noiseCp: 300, randomMoveChance: 0.25 } },
  { minElo: 600, level: { depth: 1, nodeBudget: 2500, noiseCp: 200, randomMoveChance: 0.15 } },
  { minElo: 800, level: { depth: 1, nodeBudget: 4000, noiseCp: 120, randomMoveChance: 0.1 } },
  { minElo: 1000, level: { depth: 2, nodeBudget: 6000, noiseCp: 100, randomMoveChance: 0.06 } },
  { minElo: 1200, level: { depth: 2, nodeBudget: 8000, noiseCp: 60, randomMoveChance: 0.03 } },
  { minElo: 1400, level: { depth: 2, nodeBudget: 10_000, noiseCp: 40, randomMoveChance: 0.02 } },
  { minElo: 1600, level: { depth: 3, nodeBudget: 15_000, noiseCp: 25, randomMoveChance: 0 } },
  { minElo: 1800, level: { depth: 3, nodeBudget: 20_000, noiseCp: 15, randomMoveChance: 0 } },
  { minElo: 2000, level: { depth: 4, nodeBudget: 30_000, noiseCp: 0, randomMoveChance: 0 } },
  { minElo: 2400, level: { depth: 4, nodeBudget: 45_000, noiseCp: 0, randomMoveChance: 0 } },
  { minElo: 2600, level: { depth: 5, nodeBudget: 60_000, noiseCp: 0, randomMoveChance: 0 } },
  { minElo: 2800, level: { depth: 6, nodeBudget: 80_000, noiseCp: 0, randomMoveChance: 0 } },
];

export function multiSeatBotLevel(elo: number): MultiSeatBotLevel {
  let chosen = MULTI_SEAT_BOT_LEVELS[0].level;
  for (const row of MULTI_SEAT_BOT_LEVELS) if (elo >= row.minElo) chosen = row.level;
  return chosen;
}

/** A small seeded random source (mulberry32), 0 <= x < 1. */
export function multiSeatBotRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// --- The board of the search: one mutable position, moves made and taken back ------------------------------------------------------------------------------------
// (exported for multiSeatBot.test.ts, which compares it with the engine)

export interface Board {
  readonly seats: SeatCount;
  readonly cells: number[];
  castling: number;
  ep: number;
  /** Bit per seat still in the game. */
  mask: number;
  /** Where each active seat's king stands. */
  readonly kings: number[];
}

export function boardOf(state: MultiSeatState): Board {
  const kings = Array.from({ length: state.seats }, (_, seat) => state.cells.indexOf(pieceOf(seat, KING)));
  return { seats: state.seats, cells: state.cells.slice(), castling: state.castling, ep: state.ep, mask: activeMask(state), kings };
}

export interface Undo {
  readonly piece: number;
  readonly taken: number;
  readonly castling: number;
  readonly ep: number;
}

export function make(b: Board, move: Move): Undo {
  const piece = b.cells[move.from];
  const undo: Undo = { piece, taken: b.cells[move.to], castling: b.castling, ep: b.ep };
  moveOnBoard(b.cells, move);
  b.castling &= ~castlingBitOf(move.from) & ~castlingBitOf(move.to);
  if (typeOf(piece) === KING) {
    b.kings[seatOf(piece)] = move.to;
    b.castling &= ~(3 << (seatOf(piece) * 2));
  }
  b.ep = move.kind === 'doubleStep' ? move.from + FILES : -1;
  return undo;
}

export function unmake(b: Board, move: Move, undo: Undo): void {
  b.cells[move.from] = undo.piece;
  b.cells[move.to] = undo.taken;
  if (move.kind === 'enPassant') b.cells[move.to + FILES] = move.captured;
  if (move.kind === 'castle') {
    const passed = (move.from + move.to) / 2;
    b.cells[cellAt(ownerOf(move.from), move.to < move.from ? 0 : FILES - 1, 0)] = b.cells[passed];
    b.cells[passed] = EMPTY;
  }
  if (typeOf(undo.piece) === KING) b.kings[seatOf(undo.piece)] = move.from;
  b.castling = undo.castling;
  b.ep = undo.ep;
}

const inCheck = (b: Board, seat: number): boolean => attackedOn(b.seats, b.cells, b.mask, b.kings[seat], seat);

/** Every move of the seat; the ones that leave its king attacked are found when they are made. */
export const movesOf = (b: Board, seat: number): Move[] => {
  const moves = candidateMoves(b, seat, b.mask);
  return (b.castling >> (seat * 2)) & 3 ? moves.concat(castlingMoves(b, seat, b.mask)) : moves;
};

/** Only asked of a seat in check (castling is then no way out). */
function canAnswerCheck(b: Board, seat: number): boolean {
  return candidateMoves(b, seat, b.mask).some((move) => {
    const undo = make(b, move);
    const legal = !inCheck(b, seat);
    unmake(b, move, undo);
    return legal;
  });
}

// --- Evaluation ----------------------------------------------------------------------------------------------------------------------------------------------------

/** 0 at the corners a1 / h1 of a half, 6 on the cells d4 / e4 around the centre point: the same in every half. */
const centrality = (cell: number): number => rankOf(cell) + 3 - Math.min(Math.abs(fileOf(cell) - 3), Math.abs(fileOf(cell) - 4));

/** A pawn's worth of having walked: by the steps it has made from its rank 2 (0 .. 5; the sixth promotes). */
const PAWN_STEPS: readonly number[] = [0, 5, 12, 25, 50, 90];

/** The piece-square term of a piece of `seat`: the same for every seat, turned with its half. */
export function cellBonus(seat: number, type: number, cell: number, endgame: boolean): number {
  const home = ownerOf(cell) === seat;
  const rank = rankOf(cell);
  const c = centrality(cell);
  switch (type) {
    case PAWN: {
      const steps = home ? rank - 1 : 6 - rank;
      return PAWN_STEPS[steps] + (home && rank >= 2 && c >= rank + 2 ? 8 : 0);
    }
    case KNIGHT:
      return c * 6 - 15;
    case BISHOP:
      return c * 3 - 8;
    case ROOK:
      return !home && rank === 1 ? 15 : 0;
    case QUEEN:
      return c;
    case KING:
      if (endgame) return c * 5 - 15;
      // At home behind its pawns, best in the corner it castles to; a king that walks out meets everybody.
      return home ? (rank === 0 ? (fileOf(cell) === 6 || fileOf(cell) <= 2 ? 25 : 0) : -20 * rank) : -80;
    default:
      return 0;
  }
}

/** Value + middlegame bonus of every piece but the king, by [in its own half][type][cell of the half]. */
const TERMS = new Int16Array(2 * 8 * 32);
for (let home = 0; home < 2; home++) {
  for (const type of [PAWN, KNIGHT, BISHOP, ROOK, QUEEN]) {
    for (let cell = 0; cell < 32; cell++) {
      // (a pawn is never on its own rank 1, nor on another half's: it has promoted there)
      const impossible = type === PAWN && rankOf(cell) === 0;
      TERMS[home * 256 + type * 32 + cell] = PIECE_VALUES[type] + (impossible ? 0 : cellBonus(home ? 0 : 1, type, cell, false));
    }
  }
}

const seatSums = new Int32Array(8);

/** Fills `seatSums` with what every active seat has; returns the number of active opponents of `me`. */
function sumUp(b: Board, me: number): number {
  const { cells, mask, seats } = b;
  seatSums.fill(0);
  let pieces = 0;
  for (let cell = 0; cell < cells.length; cell++) {
    const piece = cells[cell];
    if (piece === EMPTY) continue;
    const seat = piece >> 3;
    const type = piece & 7;
    if (type === KING || (mask & (1 << seat)) === 0) continue;
    if (type !== PAWN) pieces += PIECE_VALUES[type];
    seatSums[seat] += TERMS[(cell >> 5 === seat ? 256 : 0) + type * 32 + (cell & 31)];
  }
  let active = 0;
  for (let seat = 0; seat < seats; seat++) if (mask & (1 << seat)) active++;
  const endgame = pieces <= ENDGAME_MATERIAL_PER_SEAT * active;
  for (let seat = 0; seat < seats; seat++) if (mask & (1 << seat)) seatSums[seat] += cellBonus(seat, KING, b.kings[seat], endgame);
  return active - (mask & (1 << me) ? 1 : 0);
}

const weightFor = (opponents: number): number => (opponents > 1 ? OPPONENT_WEIGHT : 1);

function materialScore(b: Board, me: number): number {
  const opponents = sumUp(b, me);
  let others = 0;
  for (let seat = 0; seat < b.seats; seat++) if (seat !== me) others += seatSums[seat];
  return Math.round(seatSums[me] - weightFor(opponents) * others);
}

/** What the position would be worth to anybody if all active seats had the same: the value of a shared first place. */
function equalShare(b: Board, me: number): number {
  const opponents = sumUp(b, me);
  let total = 0;
  for (let seat = 0; seat < b.seats; seat++) total += seatSums[seat];
  return Math.round((total / (opponents + 1)) * (1 - weightFor(opponents) * opponents));
}

/** The static score of a position for a seat that is still in the game (centipawns; compare two positions, the number alone means nothing with three seats). */
export const evaluate = (state: MultiSeatState, seat: number): number => materialScore(boardOf(state), seat);

// --- Search --------------------------------------------------------------------------------------------------------------------------------------------------------

interface Context {
  b: Board;
  readonly me: number;
  /** The opponents in the order they move after the bot. */
  readonly order: readonly number[];
  readonly budget: number;
  nodes: number;
  /** ELIMINATION points for the opponents that went out on the way to the current position. */
  bonus: number;
  stopped: boolean;
  /** `step` pauses the search at this node, unless `keepGoing` grants another `sliceNodes`. */
  sliceEnd: number;
  sliceNodes: number;
  keepGoing: (() => boolean) | null;
  /** Two quiet moves per ply that refuted a position. */
  readonly killers: number[][];
}

/** Counts a position; true when the budget is spent and the search must unwind. */
function spent(ctx: Context): boolean {
  if (ctx.stopped) return true;
  if (ctx.nodes >= ctx.budget) {
    ctx.stopped = true;
    return true;
  }
  ctx.nodes++;
  return false;
}

function mustPause(ctx: Context): boolean {
  if (ctx.nodes < ctx.sliceEnd) return false;
  if (ctx.keepGoing !== null && ctx.keepGoing()) {
    ctx.sliceEnd = ctx.nodes + ctx.sliceNodes;
    return false;
  }
  return true;
}

const scoreNow = (ctx: Context): number => materialScore(ctx.b, ctx.me) + ctx.bonus;
const drawScore = (ctx: Context): number => equalShare(ctx.b, ctx.me) + ctx.bonus;
const winScore = (ply: number): number => MATE - ply;

/** One number per move, for the killers: 6 seats have 192 cells, so `to` and `promotion` need 11 bits (exported for multiSeatBotFiveSix.test.ts). */
export const moveKey = (move: Move): number => move.from * 2048 + move.to * 8 + move.promotion;

/** Is the captured piece worth something: a grey one is only an obstacle. */
const capturesActive = (b: Board, move: Move): boolean => move.captured !== EMPTY && (b.mask & (1 << seatOf(move.captured))) !== 0;

/** Sorts in place, best first; equal keys keep the order of the generator. `keyFor` is asked once per move. */
function sortMoves(moves: Move[], keyFor: (move: Move) => number): Move[] {
  const keys = moves.map(keyFor);
  for (let i = 1; i < moves.length; i++) {
    const move = moves[i];
    const key = keys[i];
    let j = i - 1;
    while (j >= 0 && keys[j] < key) {
      keys[j + 1] = keys[j];
      moves[j + 1] = moves[j];
      j--;
    }
    keys[j + 1] = key;
    moves[j + 1] = move;
  }
  return moves;
}

/** Captures first (the most valuable piece by the least valuable), then promotions, the killers, the rest. An opponent's capture of another opponent's piece comes last: it helps the bot. */
function orderMoves(ctx: Context, moves: Move[], ply: number): Move[] {
  const { b, me } = ctx;
  const killers = ctx.killers[ply];
  return sortMoves(moves, (move) => {
    const mover = b.cells[move.from];
    if (capturesActive(b, move)) {
      if (seatOf(mover) !== me && seatOf(move.captured) !== me) return -1;
      return 10_000 + PIECE_VALUES[typeOf(move.captured)] * 10 - typeOf(mover) + PIECE_VALUES[move.promotion];
    }
    if (move.promotion) return 9000 + PIECE_VALUES[move.promotion];
    if (killers !== undefined && (killers[0] === moveKey(move) || killers[1] === moveKey(move))) return 8000;
    return 0;
  });
}

function rememberKiller(ctx: Context, move: Move, ply: number): void {
  if (move.captured !== EMPTY || move.promotion) return;
  const killers = (ctx.killers[ply] ??= [-1, -1]);
  const key = moveKey(move);
  if (killers[0] !== key) {
    killers[1] = killers[0];
    killers[0] = key;
  }
}

const opponentsLeft = (ctx: Context): boolean => (ctx.b.mask & ~(1 << ctx.me)) !== 0;
const oneOpponentLeft = (ctx: Context): boolean => {
  const others = ctx.b.mask & ~(1 << ctx.me);
  return (others & (others - 1)) === 0;
};

/** The seat's turn has come and it is mated: grey from here on. The caller keeps the mask and the bonus to put them back. */
function eliminate(ctx: Context, seat: number, ply: number): void {
  ctx.b.mask &= ~(1 << seat);
  ctx.bonus += ELIMINATION - ply;
}

/** The bot to move, captures only (every move when it is in check). */
function* quietMax(ctx: Context, alpha: number, beta: number, ply: number, quiet: number): Generator<void, number, void> {
  if (spent(ctx)) return 0;
  if (mustPause(ctx)) {
    yield;
    if (ctx.stopped) return 0;
  }
  const { b, me } = ctx;
  if (quiet >= MAX_QUIET_PLIES) return scoreNow(ctx);
  const checked = inCheck(b, me);
  let best = -INF;
  let moves = candidateMoves(b, me, b.mask);
  if (!checked) {
    best = scoreNow(ctx);
    if (best >= beta) return best;
    if (best > alpha) alpha = best;
    const stand = best;
    moves = moves.filter((move) => move.promotion === QUEEN || (move.promotion === 0 && capturesActive(b, move) && stand + PIECE_VALUES[typeOf(move.captured)] + DELTA_MARGIN > alpha));
  }
  let legal = 0;
  for (const move of orderMoves(ctx, moves, ply)) {
    const undo = make(b, move);
    if (inCheck(b, me)) {
      unmake(b, move, undo);
      continue;
    }
    legal++;
    const score = yield* quietMin(ctx, alpha, beta, ply + 1, quiet + 1);
    unmake(b, move, undo);
    if (ctx.stopped) return 0;
    if (score > best) best = score;
    if (score > alpha) alpha = score;
    if (alpha >= beta) break;
  }
  return checked && legal === 0 ? -winScore(ply) : best;
}

/** The opponents to move: they take something of the bot's, promote, or leave it. */
function* quietMin(ctx: Context, alpha: number, beta: number, ply: number, quiet: number): Generator<void, number, void> {
  if (spent(ctx)) return 0;
  if (mustPause(ctx)) {
    yield;
    if (ctx.stopped) return 0;
  }
  const { b, me } = ctx;
  let best = scoreNow(ctx);
  if (best <= alpha || quiet >= MAX_QUIET_PLIES) return best;
  if (best < beta) beta = best;
  const stand = best;
  const moves: Move[] = [];
  for (const seat of ctx.order) {
    if ((b.mask & (1 << seat)) === 0) continue;
    for (const move of candidateMoves(b, seat, b.mask)) {
      if (move.promotion === QUEEN) moves.push(move);
      else if (move.promotion === 0 && move.captured !== EMPTY && seatOf(move.captured) === me && stand - PIECE_VALUES[typeOf(move.captured)] - DELTA_MARGIN < beta) moves.push(move);
    }
  }
  for (const move of orderMoves(ctx, moves, ply)) {
    const seat = seatOf(b.cells[move.from]);
    const undo = make(b, move);
    if (inCheck(b, seat)) {
      unmake(b, move, undo);
      continue;
    }
    const score = yield* quietMax(ctx, alpha, beta, ply + 1, quiet + 1);
    unmake(b, move, undo);
    if (ctx.stopped) return 0;
    if (score < best) best = score;
    if (score < beta) beta = score;
    if (alpha >= beta) break;
  }
  return best;
}

/** The bot to move. */
function* maxNode(ctx: Context, depth: number, alpha: number, beta: number, ply: number): Generator<void, number, void> {
  const { b, me } = ctx;
  const checked = inCheck(b, me);
  const plies = checked ? depth + 1 : depth;
  if (plies <= 0) return yield* quietMax(ctx, alpha, beta, ply, 0);
  if (spent(ctx)) return 0;
  if (mustPause(ctx)) {
    yield;
    if (ctx.stopped) return 0;
  }
  let best = -INF;
  let legal = 0;
  for (const move of orderMoves(ctx, movesOf(b, me), ply)) {
    const undo = make(b, move);
    if (inCheck(b, me)) {
      unmake(b, move, undo);
      continue;
    }
    legal++;
    const score = yield* minNode(ctx, plies - 1, alpha, beta, ply + 1);
    unmake(b, move, undo);
    if (ctx.stopped) return 0;
    if (score > best) best = score;
    if (score > alpha) alpha = score;
    if (alpha >= beta) {
      rememberKiller(ctx, move, ply);
      break;
    }
  }
  if (legal > 0) return best;
  if (checked) return -winScore(ply);
  // Stalemate: a draw with one opponent left, a skipped turn with more.
  return oneOpponentLeft(ctx) ? drawScore(ctx) : yield* minNode(ctx, plies - 1, alpha, beta, ply + 1);
}

/** The opponents to move: whoever of them has the best move against the bot makes it. */
function* minNode(ctx: Context, depth: number, alpha: number, beta: number, ply: number): Generator<void, number, void> {
  const { b } = ctx;
  const { mask } = b;
  const { bonus } = ctx;
  const restore = (): void => {
    b.mask = mask;
    ctx.bonus = bonus;
  };

  // Who is mated: at once if nobody moves before it, else only if the mate still stands after the move of a seat before it.
  const mated: number[] = [];
  let somebodyBefore = false;
  for (const seat of ctx.order) {
    if ((b.mask & (1 << seat)) === 0) continue;
    if (!inCheck(b, seat) || canAnswerCheck(b, seat)) somebodyBefore = true;
    else if (somebodyBefore) mated.push(seat);
    else eliminate(ctx, seat, ply);
  }
  if (!opponentsLeft(ctx)) {
    restore();
    return winScore(ply);
  }
  if (depth <= 0) {
    const score = yield* quietMin(ctx, alpha, beta, ply, 0);
    restore();
    return score;
  }
  if (spent(ctx)) return 0;
  if (mustPause(ctx)) {
    yield;
    if (ctx.stopped) return 0;
  }

  const moves: Move[] = [];
  for (const seat of ctx.order) if (b.mask & (1 << seat) && !mated.includes(seat)) for (const move of movesOf(b, seat)) moves.push(move);
  const maskHere = b.mask;
  const bonusHere = ctx.bonus;
  let best = INF;
  let legal = 0;
  for (const move of orderMoves(ctx, moves, ply)) {
    const seat = seatOf(b.cells[move.from]);
    const undo = make(b, move);
    if (inCheck(b, seat)) {
      unmake(b, move, undo);
      continue;
    }
    legal++;
    for (const other of mated) if (inCheck(b, other) && !canAnswerCheck(b, other)) eliminate(ctx, other, ply + 1);
    const score = yield* maxNode(ctx, depth - 1, alpha, beta, ply + 1);
    b.mask = maskHere;
    ctx.bonus = bonusHere;
    unmake(b, move, undo);
    if (ctx.stopped) return 0;
    if (score < best) best = score;
    if (score < beta) beta = score;
    if (alpha >= beta) {
      rememberKiller(ctx, move, ply);
      break;
    }
  }
  if (legal === 0) {
    // Everybody else passed, so the mated are out now; with one opponent left and nobody mated it is stalemate: a draw.
    for (const seat of mated) eliminate(ctx, seat, ply);
    if (!opponentsLeft(ctx)) best = winScore(ply);
    else if (mated.length === 0 && oneOpponentLeft(ctx)) best = drawScore(ctx);
    else best = yield* maxNode(ctx, depth - 1, alpha, beta, ply + 1);
  }
  restore();
  return best;
}

// --- The root ------------------------------------------------------------------------------------------------------------------------------------------------------

export interface MultiSeatBotResult {
  readonly move: Move;
  /** The move's score for the bot (centipawns; beyond MATE_THRESHOLD = the bot wins or is mated). NaN for a move played without thinking. */
  readonly score: number;
  /** The deepest iteration that was finished; 0 = none. */
  readonly depth: number;
  readonly nodes: number;
}

export interface MultiSeatBotSearch {
  /** Searches about `nodes` more positions; with `keepGoing` it asks every `nodes` positions whether to go on. True once the search is finished. */
  step(nodes: number, keepGoing?: () => boolean): boolean;
  /** Ends the search now: `result()` is the best move so far. */
  stop(): void;
  readonly nodes: number;
  /** `stop()` ended it, not one of its own limits. */
  readonly cutShort: boolean;
  /** Final once `step` returned true or after `stop`. Null only when the seat to move has no move (the game is over). */
  result(): MultiSeatBotResult | null;
}

interface RootMove {
  readonly move: Move;
  /** The position after it, as the engine left it; made when the search first gets there. */
  after: MultiSeatState | null;
}

/** Has the position after a root move occurred before in this game? Then the opponents can make it a draw: it is scored as one. */
const repeats = (before: MultiSeatState, after: MultiSeatState): boolean => Object.keys(after.seen).some((key) => after.seen[key] > 1 && after.seen[key] > (before.seen[key] ?? 0));

/** Starts the search for the seat to move. `rng` is asked only by the levels that make mistakes. */
export function startMultiSeatBotSearch(state: MultiSeatState, elo: number, rng: () => number, level: MultiSeatBotLevel = multiSeatBotLevel(elo)): MultiSeatBotSearch {
  const me = state.turn;
  const root = legalMoves(state);
  const standing = root.length > 0 ? evaluate(state, me) : 0;
  const ctx: Context = {
    b: boardOf(state),
    me,
    order: Array.from({ length: state.seats - 1 }, (_, i) => (me + 1 + i) % state.seats),
    budget: level.nodeBudget,
    nodes: 0,
    bonus: 0,
    stopped: false,
    sliceEnd: 0,
    sliceNodes: 1,
    keepGoing: null,
    killers: [],
  };
  let finished = root.length === 0;
  let cutShort = false;
  let chosen: MultiSeatBotResult | null = null;
  let completed: { move: RootMove; score: number }[] = [];
  let completedDepth = 0;
  /** The best root move of the unfinished iteration, once it beats the finished one. */
  let better: { move: RootMove; score: number } | null = null;

  if (root.length === 1) {
    chosen = { move: root[0], score: 0, depth: 0, nodes: 0 };
    finished = true;
  } else if (root.length > 1 && level.randomMoveChance > 0 && rng() < level.randomMoveChance) {
    // Even a beginner takes a queen, never a lesser piece, when a pawn promotes.
    const plain = root.filter((move) => move.promotion === 0 || move.promotion === QUEEN);
    chosen = { move: plain[Math.floor(rng() * plain.length)], score: Number.NaN, depth: 0, nodes: 0 };
    finished = true;
  }

  function* scoreRoot(rootMove: RootMove, depth: number, floor: number): Generator<void, number, void> {
    const after = (rootMove.after ??= playMove(state, rootMove.move).state);
    ctx.b = boardOf(after);
    ctx.bonus = (after.out.length - state.out.length) * (ELIMINATION - 1);
    if (after.result) return after.result.reason === 'lastStanding' ? winScore(1) : drawScore(ctx);
    if (repeats(state, after)) return drawScore(ctx);
    const gained = Math.round((scoreNow(ctx) - standing) / NOW_SHARE);
    // The turn is back already when everybody else had to pass or went out of the way.
    const score = after.turn === me ? yield* maxNode(ctx, depth - 1, floor - gained, INF, 1) : yield* minNode(ctx, depth - 1, floor - gained, INF, 1);
    return Math.abs(score) > MATE_THRESHOLD ? score : score + gained;
  }

  function* iterate(): Generator<void, void, void> {
    let order: RootMove[] = orderMoves(ctx, root.slice(), 0).map((move) => ({ move, after: null }));
    for (let depth = 1; depth <= level.depth; depth++) {
      const scores: { move: RootMove; score: number }[] = [];
      let alpha = -INF;
      better = null;
      for (const move of order) {
        // A level with noise needs the true score of every move the noise could still lift above the best one.
        const score = yield* scoreRoot(move, depth, alpha === -INF ? -INF : alpha - level.noiseCp);
        if (ctx.stopped) return;
        scores.push({ move, score });
        if (score > alpha) {
          alpha = score;
          if (completed.length === 0 || scores.length === 1 || score > completed[0].score) better = { move, score };
        }
      }
      completed = scores.sort((a, b) => b.score - a.score);
      completedDepth = depth;
      better = null;
      order = completed.map((entry) => entry.move);
      if (Math.abs(completed[0].score) > MATE_THRESHOLD) return;
    }
  }
  const search = finished ? null : iterate();

  function decide(): MultiSeatBotResult {
    const deeper = better as { move: RootMove; score: number } | null;
    let pick = deeper && (completed.length === 0 || deeper.score > completed[0].score) ? deeper : completed[0];
    if (!pick) return { move: root[0], score: 0, depth: 0, nodes: ctx.nodes }; // stopped before the first root move was judged
    if (level.noiseCp > 0 && pick.score < MATE_THRESHOLD) {
      let highest = -INF;
      for (const entry of completed) {
        const misjudged = entry.score + rng() * level.noiseCp;
        if (misjudged > highest) {
          highest = misjudged;
          pick = entry;
        }
      }
    }
    return { move: pick.move.move, score: pick.score, depth: completedDepth, nodes: ctx.nodes };
  }

  return {
    step(nodes, keepGoing) {
      if (finished || search === null) return true;
      ctx.sliceNodes = Math.max(1, nodes);
      ctx.sliceEnd = ctx.nodes + ctx.sliceNodes;
      ctx.keepGoing = keepGoing ?? null;
      const { done } = search.next();
      ctx.keepGoing = null;
      if (done) {
        finished = true;
        chosen = decide();
      }
      return finished;
    },
    stop() {
      if (finished) return;
      ctx.stopped = true;
      finished = true;
      cutShort = true;
      chosen = decide();
    },
    get nodes() {
      return ctx.nodes;
    },
    get cutShort() {
      return cutShort;
    },
    result: () => chosen,
  };
}

/** The whole search at once. Null when the game is over. */
export function chooseMultiSeatBotMove(state: MultiSeatState, elo: number, rng: () => number, level?: MultiSeatBotLevel): MultiSeatBotResult | null {
  const search = startMultiSeatBotSearch(state, elo, rng, level);
  while (!search.step(1_000_000));
  return search.result();
}
