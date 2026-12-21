#!/usr/bin/env node
/**
 * Capablanca / Capablanca Random server-side regression suite (CAPABLANCA_SPEC.md, step C5) -- no running server needed. Run with tsx:
 *   npx tsx scripts/test-capablanca.mjs      (or: npm run test:capablanca)
 *
 *  1. THE MIRROR: src/game/capablanca/ (+ boardGeometry.ts / boardGestures.ts) is exactly what `npm run sync:capablanca` generates from the app source, and no
 *     generated file carries a GPL marker (K13: the backend is "All rights reserved"; the engine is our own code).
 *  2. PARITY with the mobile app: seeded random games of both variants are replayed through the SERVER engine (RoomChessEngine { capablanca }) and the app's own
 *     engine; every ply must agree on the legal-move count, the FEN, the SAN and the status.
 *  3. THE ROOM (RoomManager, stub socket server): a full game to checkmate, castling three squares each way (f1 -> i1 / c1), promotion to an Archbishop / a
 *     Chancellor ('a' / 'c' refused outside Capablanca), an illegal move refused, threefold repetition, insufficient material, rejoin mid-game, the flag, the PGN tag.
 *  4. CRC: the SERVER picks the start (crcStartForNewGame = the app's crcSetupFromSeed), both players, a spectator and a rejoin get the same start FEN, Black's
 *     army mirrors White's, and different games get different setups.
 * Queues, challenges and variant conflicts over real sockets are in test-multiplayer.mjs.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { check as syncCheck, generate as syncGenerate, DEFAULT_OUT_ROOT } from './sync-capablanca.mjs';
import { check as fourPlayerCheck } from './sync-fourplayer.mjs';
import { RoomChessEngine } from '../src/game/RoomChessEngine.ts';
import { RoomManager, variantPgnTag } from '../src/game/rooms.ts';
import { CAPABLANCA_START_FEN, crcStartForNewGame } from '../src/game/capablancaRoom.ts';
import { isCrcStartFen } from '../src/game/capablanca/index.ts';
import { applyMove as appApply, gameStatus as appStatus, legalMoves as appLegal, moveUci as appMoveUci } from '../../src/logic/capablanca/engine.ts';
import { capablancaFen as appFen, parseCapablancaFen as appParse } from '../../src/logic/capablanca/fen.ts';
import { moveToSan as appSan } from '../../src/logic/capablanca/san.ts';
import { capablancaGameResult as appResult } from '../../src/logic/capablanca/result.ts';
import { crcSetupFromSeed as appCrcFromSeed } from '../../src/logic/capablanca/crc.ts';

let passed = 0;
function check(condition, message) {
  assert.ok(condition, message);
  passed++;
  console.log(`  ✓ ${message}`);
}
function checkEqual(actual, expected, message) {
  assert.deepEqual(actual, expected, message);
  passed++;
  console.log(`  ✓ ${message}`);
}
function seeded(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// --- 1. The mirror --------------------------------------------------------------------------------------
console.log('\n=== 1. The generated engine is in sync with the app source and carries no GPL code ===');
{
  checkEqual(syncCheck(), [], 'npm run sync:capablanca -- --check finds nothing to do');
  const generated = syncGenerate();
  checkEqual([...generated.keys()].sort(), ['boardGeometry.ts', 'boardGestures.ts', 'capablanca/crc.ts', 'capablanca/engine.ts', 'capablanca/fen.ts', 'capablanca/index.ts', 'capablanca/result.ts', 'capablanca/san.ts'], 'exactly these 8 files are generated');
  const gpl = [...generated.keys()].filter((rel) => /\bGPL\b|General Public License|SPDX-License-Identifier/i.test(readFileSync(path.join(DEFAULT_OUT_ROOT, rel), 'utf8')));
  checkEqual(gpl, [], 'no generated file carries a GPL / licence marker (K13)');
  // The 4 Player generator claims every top-level file with the generated banner; the two root files here name sync:capablanca, so it must leave them alone.
  checkEqual(fourPlayerCheck().filter((p) => p.file === 'boardGeometry.ts' || p.file === 'boardGestures.ts'), [], 'sync:fourplayer -- --check does not claim the Capablanca root files as its own stale files');
}

// --- 2. Parity with the app ---------------------------------------------------------------------------
console.log('\n=== 2. Seeded random games: the server engine and the app engine agree on every ply ===');
{
  const play = (variant, startFen, seed, plies) => {
    const random = seeded(seed);
    const server = new RoomChessEngine(startFen, variant === 'caparandom' ? { capablancaRandom: true } : { capablanca: true });
    let pos = appParse(startFen);
    const history = [pos];
    for (let ply = 0; ply < plies; ply++) {
      const moves = appLegal(pos);
      if (moves.length === 0) break;
      const move = moves[Math.floor(random() * moves.length)];
      // On the wire a CRC castle is sent king -> ROOK square (appMoveUci's caparandom form; a king -> destination text can mean a king step there).
      const to = variant === 'caparandom' && move.rookFrom !== undefined ? move.rookFrom : move.to;
      const applied = server.move(move.from, to, move.promotion);
      assert.ok(applied, `${variant} seed ${seed} ply ${ply}: the server refused ${appMoveUci(move, variant)}`);
      assert.equal(applied.san, appSan(pos, move), `${variant} seed ${seed} ply ${ply}: SAN`);
      pos = appApply(pos, move);
      history.push(pos);
      assert.equal(server.getFen(), appFen(pos, variant), `${variant} seed ${seed} ply ${ply}: FEN`);
      const result = appResult(history);
      assert.deepEqual(server.getCapablancaResult(), result, `${variant} seed ${seed} ply ${ply}: result`);
      if (result.kind !== 'ongoing') break;
    }
    return history.length - 1;
  };
  let plies = 0;
  for (let seed = 1; seed <= 12; seed++) plies += play('capablanca', CAPABLANCA_START_FEN, seed, 120);
  for (let seed = 1; seed <= 12; seed++) plies += play('caparandom', appCrcFromSeed(seed * 7919).fen, 1000 + seed, 120);
  check(plies > 1000, `24 seeded games (${plies} plies, castling in both forms included) agree move for move: SAN, FEN, result`);
  checkEqual(appStatus(appParse(CAPABLANCA_START_FEN)), { kind: 'ongoing' }, 'the shared start position is ongoing');
}

// --- 3. The room --------------------------------------------------------------------------------------
console.log('\n=== 3. RoomManager: a game to mate, castling, promotion A / C, illegal moves, draws, rejoin, flag ===');
const sent = [];
const stubIo = { to: (target) => ({ emit: (event, payload) => sent.push({ target, event, payload }) }) };
const rooms = new RoomManager(stubIo);
const NO_VARIANT = { chess960: false, kingOfTheHill: false, threeCheck: false, setupChess: false, fogOfWar: false, giveaway: false, atomic: false, duckChess: false, spellChess: false, horde: false, racingKings: false, torpedo: false, knightmate: false, crazyhouse: false };
const open = (tag, extra = {}) =>
  rooms.createRoom({ white: { socketId: `${tag}-w`, userId: null }, black: { socketId: `${tag}-b`, userId: null }, timeControl: { initialSeconds: 300, incrementSeconds: 0 }, ...NO_VARIANT, capablanca: true, ...extra });
const play = (id, tag, color, from, to, promotion) => rooms.applyMove(`${tag}-${color}`, { roomId: id, from, to, ...(promotion ? { promotion } : {}) });
const playLine = (room, tag, line) => line.map(([from, to, promotion], i) => play(room.roomId, tag, i % 2 === 0 ? 'w' : 'b', from, to, promotion));
const lastEvent = (target, event) => sent.filter((s) => s.target === target && s.event === event).at(-1)?.payload;
{
  const mate = open('mate');
  check(mate.fen === CAPABLANCA_START_FEN && mate.fen.startsWith('rnabqkbcnr/pppppppppp/10/'), 'a Capablanca room starts from the 10 x 8 classic array');
  const results = playLine(mate, 'mate', [['c1', 'b3'], ['f7', 'f6'], ['b3', 'g8'], ['h8', 'f7'], ['g8', 'h7']]);
  check(results.every((r) => r.ok), 'a whole game is played on the server: 1.Ab3 f6 2.Axg8 Cf7 3.Axh7#');
  checkEqual(results.map((r) => r.san), ['Ab3', 'f6', 'Axg8', 'Cf7', 'Axh7#'],'the wire notation: A = Archbishop, C = Chancellor, # = mate');
  checkEqual(lastEvent('mate-b', 'game_over'), { reason: 'checkmate', winner: 'w' }, 'the game ends: checkmate, White wins');
  check(play(mate.roomId, 'mate', 'b', 'a7', 'a6').ok === false, 'no move after the end');

  const castle = open('castle');
  const pre = playLine(castle, 'castle', [['i1', 'j3'], ['a7', 'a6'], ['h2', 'h3'], ['a6', 'a5'], ['g1', 'h2'], ['b7', 'b6'], ['h1', 'g3'], ['b6', 'b5']]);
  check(pre.every((r) => r.ok), 'White clears f1..j1 (knight, bishop, chancellor out)');
  check(play(castle.roomId, 'castle', 'w', 'f1', 'h1').ok === false, 'the king cannot castle two squares (h1): an illegal move is refused');
  check(play(castle.roomId, 'castle', 'b', 'a5', 'a4').ok === false, 'Black cannot move on White\u2019s turn');
  const oo = play(castle.roomId, 'castle', 'w', 'f1', 'i1');
  check(oo.ok && oo.san === 'O-O', 'king f1 -> i1 (three squares) is O-O');
  check(oo.fen.split(' ')[0].endsWith('/RNABQ2RK1'), 'the rook lands on h1, next to the king on i1');
  const qside = open('qside');
  const q = playLine(qside, 'qside', [['b1', 'a3'], ['j7', 'j6'], ['c2', 'c3'], ['j6', 'j5'], ['d1', 'c2'], ['i7', 'i6'], ['d2', 'd3'], ['i6', 'i5'], ['e1', 'd2'], ['h7', 'h6'], ['c1', 'b3'], ['h6', 'h5']]);
  check(q.every((r) => r.ok), 'White clears b1..e1 (knight, archbishop, bishop, queen out)');
  const ooo = play(qside.roomId, 'qside', 'w', 'f1', 'c1');
  check(ooo.ok && ooo.san === 'O-O-O' && ooo.fen.split(' ')[0].endsWith('/2KR2BCNR'), 'king f1 -> c1 (three squares) is O-O-O, the rook on d1');

  const promoFen = '4k5/P8P/10/10/10/10/10/4K5 w - - 0 1';
  const promo = open('promo', { initialFen: promoFen });
  const toA = play(promo.roomId, 'promo', 'w', 'a7', 'a8', 'a');
  check(toA.ok && toA.san === 'a8=A', 'promotion to an ARCHBISHOP ("a") is accepted: a8=A');
  check(lastEvent('promo-b', 'opponent_move').promotion === 'a', 'Black is told promotion "a"');
  check(play(promo.roomId, 'promo', 'b', 'e8', 'd7').ok, '...Black replies');
  const toC = play(promo.roomId, 'promo', 'w', 'j7', 'j8', 'c');
  check(toC.ok && toC.san.startsWith('j8=C'), 'promotion to a CHANCELLOR ("c") is accepted: j8=C');
  check(toC.fen.startsWith('A8C/'), 'the FEN carries the new pieces as "A" and "C"');
  const junk = open('junk', { initialFen: promoFen });
  check(play(junk.roomId, 'junk', 'w', 'a7', 'a8', 'k').ok === false && play(junk.roomId, 'junk', 'w', 'a7', 'a8', 'm').ok === false, 'promotion to a king / commoner is refused');
  const classic = rooms.createRoom({ white: { socketId: 'cl-w', userId: null }, black: { socketId: 'cl-b', userId: null }, timeControl: { initialSeconds: 300, incrementSeconds: 0 }, ...NO_VARIANT });
  check(rooms.applyMove('cl-w', { roomId: classic.roomId, from: 'e2', to: 'e4', promotion: 'a' }).ok === false, 'promotion "a" is refused in an ordinary room');
  check(rooms.applyMove('cl-w', { roomId: classic.roomId, from: 'e2', to: 'e4', promotion: 'c' }).ok === false, 'promotion "c" too');
  check(play(junk.roomId, 'junk', 'w', 'i1', 'i9').ok === false && play(junk.roomId, 'junk', 'w', 'k1', 'k2').ok === false, 'squares off the 10 x 8 board are refused');

  const rep = open('rep');
  const shuffle = [['b1', 'c3'], ['b8', 'c6'], ['c3', 'b1'], ['c6', 'b8']];
  const reps = playLine(rep, 'rep', [...shuffle, ...shuffle]);
  check(reps.every((r) => r.ok), 'knights shuffle out and back twice');
  checkEqual(lastEvent('rep-w', 'game_over'), { reason: 'repetition', winner: null }, 'the start position a third time: a draw by REPETITION');

  const bare = open('bare', { initialFen: '4k5/10/10/10/10/10/10/3NK5 w - - 0 1' });
  check(play(bare.roomId, 'bare', 'w', 'e1', 'f1').ok, 'king + knight vs king: a move');
  checkEqual(lastEvent('bare-b', 'game_over'), { reason: 'draw', winner: null }, 'insufficient material ends the game as a draw');

  const mid = open('mid');
  playLine(mid, 'mid', [['e2', 'e4'], ['e7', 'e5'], ['h1', 'i3']]);
  const rejoin = rooms.rejoin('mid-b2', { roomId: mid.roomId, playerToken: mid.blackPlayerToken });
  check(rejoin.ok && rejoin.state.isCapablanca === true && rejoin.state.isCapablancaRandom === false, 'a rejoin mid-game is told isCapablanca');
  check(rejoin.ok && rejoin.state.turn === 'b' && rejoin.state.moves.map((m) => m.san).join(' ') === 'e4 e5 Ci3', 'the rejoin carries the whole history (e4 e5 Ci3) and the side to move');
  check(rejoin.ok && rejoin.state.fen === lastEvent('mid-b', 'opponent_move').fen, '...and the live FEN');
  check(rooms.applyMove('mid-b2', { roomId: mid.roomId, from: 'd7', to: 'd5' }).ok, 'the rejoined socket plays on');
  check(variantPgnTag({ ...NO_VARIANT, capablanca: true }) === 'Capablanca' && variantPgnTag({ ...NO_VARIANT, capablancaRandom: true }) === 'Caparandom', 'the saved PGN is tagged Capablanca / Caparandom');

  // The flag on the real room clock (one second each): the wait ends on the game_over event, never on a fixed time.
  const gameOver = async (target) => {
    for (let i = 0; i < 100; i++) {
      const found = sent.find((s) => s.target === target && s.event === 'game_over');
      if (found) return found.payload;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    return null;
  };
  open('flag', { timeControl: { initialSeconds: 1, incrementSeconds: 0 } });
  checkEqual(await gameOver('flag-b'), { reason: 'timeout', winner: 'b' }, 'White\u2019s flag falls: Black wins on time');
}

// --- 4. CRC -----------------------------------------------------------------------------------------
console.log('\n=== 4. Capablanca Random: the server picks the start; everyone sees the same one ===');
{
  for (const seed of [0, 1, 74400, 123456789, 4294967295]) assert.equal(crcStartForNewGame(seed).fen, appCrcFromSeed(seed).fen, `seed ${seed}`);
  check(true, 'crcStartForNewGame(seed) = the app\u2019s crcSetupFromSeed(seed) (5 seeds incl. 0, 2^32 - 1 and a rejected first draw)');
  const crc = open('crc', { capablanca: false, capablancaRandom: true });
  check(isCrcStartFen(crc.fen), 'a CRC room starts from a CRC start position');
  const [placement] = crc.fen.split(' ');
  const ranks = placement.split('/');
  check(ranks[0] === ranks[7].toLowerCase() && ranks[1] === 'pppppppppp' && ranks[6] === 'PPPPPPPPPP', 'Black\u2019s army mirrors White\u2019s');
  const spectate = rooms.spectate('crc-watch', crc.roomId);
  check(spectate.ok && spectate.state.fen === crc.fen && spectate.state.initialFen === crc.fen && spectate.state.isCapablancaRandom === true, 'a spectator gets the same start FEN (and initialFen to replay from)');
  const first = crc.fen;
  const legal = appLegal(appParse(first))[0];
  check(play(crc.roomId, 'crc', 'w', legal.from, legal.to, legal.promotion).ok, 'White plays a legal move from the server\u2019s start');
  const re = rooms.rejoin('crc-w2', { roomId: crc.roomId, playerToken: crc.whitePlayerToken });
  check(re.ok && re.state.initialFen === first && re.state.moves.length === 1 && re.state.isCapablancaRandom === true, 'a rejoin gets the start FEN and the move list');
  const starts = new Set();
  for (let i = 0; i < 8; i++) starts.add(open(`crc${i}`, { capablanca: false, capablancaRandom: true }).fen);
  // A repeat among 8 draws from 84000 setups is possible; ALL 8 equal (a fixed seed) is not (p ~ 1e-34).
  check(starts.size >= 2, '8 new CRC rooms do not all get the same setup (the server draws a fresh seed per game)');
  check(new RoomChessEngine(undefined, { capablanca: true }).getFen() === CAPABLANCA_START_FEN, 'the engine defaults to the classic start');

  // --- 5. The Spectate list names the variant (command #83) ------------------------------------------
  console.log('\n=== 5. The live-games list carries every variant flag (Capablanca / CRC named in the Spectate list) ===');
  // Guests only (userId null): no account is registered, so nothing to clean up and no database read (listActiveGames looks up usernames only for signed-in seats).
  const capa = open('list-capa');
  const classic = rooms.createRoom({ white: { socketId: 'list-cl-w', userId: null }, black: { socketId: 'list-cl-b', userId: null }, timeControl: { initialSeconds: 300, incrementSeconds: 0 }, ...NO_VARIANT });
  const listed = await rooms.listActiveGames();
  const byId = new Map(listed.map((g) => [g.roomId, g]));
  const capaRow = byId.get(capa.roomId);
  const crcRow = byId.get(crc.roomId);
  const classicRow = byId.get(classic.roomId);
  check(capaRow?.isCapablanca === true && capaRow?.isCapablancaRandom === false, 'a Capablanca game is listed with isCapablanca true, isCapablancaRandom false');
  check(crcRow?.isCapablancaRandom === true && crcRow?.isCapablanca === false, 'a CRC game is listed with isCapablancaRandom true, isCapablanca false');
  check(classicRow !== undefined && Object.entries(classicRow).every(([k, v]) => !k.startsWith('is') || v === false), 'a Classic game is listed with every variant flag false');
  // The wire keys, as LITERALS (a test that read them from variantFlags.ts could not catch a key dropped there): every 2-player variant, all booleans.
  const WIRE_KEYS = ['isChess960', 'isKingOfTheHill', 'isThreeCheck', 'isSetupChess', 'isFogOfWar', 'isGiveaway', 'isAtomic', 'isDuckChess', 'isSpellChess', 'isHorde', 'isRacingKings', 'isTorpedo', 'isKnightmate', 'isCapablanca', 'isCapablancaRandom', 'isCrazyhouse'];
  checkEqual(Object.keys(capaRow ?? {}).filter((k) => k.startsWith('is')).sort(), [...WIRE_KEYS].sort(), 'each row carries exactly the 16 variant wire keys');
  check(listed.every((g) => WIRE_KEYS.every((k) => typeof g[k] === 'boolean')), 'every flag of every row is a boolean');
  // Old clients read only these fields: they keep their names and types (no breaking change).
  check(['roomId', 'timeControlLabel', 'whiteUsername', 'blackUsername'].every((k) => typeof capaRow?.[k] === 'string') && typeof capaRow?.isChess960 === 'boolean', 'the fields an older client reads are unchanged (roomId, timeControlLabel, isChess960, usernames)');
  check(capaRow?.whiteUsername === 'Guest' && capaRow?.blackUsername === 'Guest', 'guest seats are still named "Guest"');
}

console.log(`\nAll ${passed} Capablanca server checks passed.`);
process.exit(0);
