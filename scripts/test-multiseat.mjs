/**
 * 3 Player Chess ONLINE (command #92): the generated engine copy, the room manager (src/game/multiSeatRooms.ts) and the lobby of three (SeatMatchmaker with 3 seats and no bot fill).
 *
 *   npm run test:multiseat        (tsx; no server, no database; a stub io + Node fake timers; the app checked out at ../)
 *
 * The socket surface, friend rooms and the other families are test-multiseat-handlers.mjs. What is guarded here: the mirror is what the generator makes and `--check` catches every kind of drift;
 * a move enters only through the engine; eliminated and stalemated seats are skipped (Q2); mate, flag, resignation and staying away take a seat out (grey, Q3) and the last one standing wins;
 * the active players share first place in a draw (Q5); a resign sent twice counts once; every snapshot a client gets - also after a rejoin or as a spectator - is the server's position; no timer
 * outlives its game. Every number that a rule fixes is a literal. Positions are the ones of the app's multiSeatRules.test.ts.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { mock } from 'node:test';
import { eventsOf, mulberry32, startFakeTimers, stubIo } from './fourplayer-test-kit.mjs';
import { onlyBotsLeft } from './multiseat-only-bots.mjs';
import * as sync from './sync-multiseat.mjs';
import * as fourSync from './sync-fourplayer.mjs';
import { findMove as appFindMove, playMove as appPlayMove, removeSeat as appRemoveSeat, startGame as appStartGame } from '../../src/logic/multiSeat/game.ts';
import { parsePosition as appParsePosition, serializePosition as appSerializePosition } from '../../src/logic/multiSeat/state.ts';
import * as E from '../src/game/multiSeat/index.ts';
import { SeatMatchmaker } from '../src/game/fourPlayerMatchmaking.ts';
import { MULTI_SERVER_BOT_MAX_ELO } from '../src/game/multiSeatConfig.ts';
import { MultiSeatRoomManager } from '../src/game/multiSeatRooms.ts';
import { validateMultiVariant } from '../src/game/multiSeatWire.ts';

/** The APP's engine, from its own source (module by module: tsx reads the app as CommonJS, whose `export *` barrel has no static names). */
const App = { findMove: appFindMove, playMove: appPlayMove, removeSeat: appRemoveSeat, startGame: appStartGame, parsePosition: appParsePosition, serializePosition: appSerializePosition };

let passed = 0;
function check(condition, message) {
  assert.ok(condition, message);
  passed++;
  console.log(`  ok  ${message}`);
}
function same(actual, expected, message) {
  assert.deepEqual(actual, expected, message);
  passed++;
  console.log(`  ok  ${message}`);
}

console.log('\n=== 1. The mirror ===');
{
  same(sync.check(), [], 'the committed copy is exactly what `npm run sync:multiseat` generates from the app');
  same(
    [...sync.generate().keys()],
    ['multiSeat/geometry.ts', 'multiSeat/state.ts', 'multiSeat/moves.ts', 'multiSeat/game.ts', 'multiSeat/bot.ts', 'multiSeatWire.ts', 'multiSeat/index.ts'],
    'it is the engine, the bot, the wire contract and a barrel'
  );
  for (const [rel, content] of sync.generate()) {
    if (rel === 'multiSeat/index.ts') continue;
    const source = sync.toLf(fs.readFileSync(path.join(sync.DEFAULT_SOURCE_ROOT, rel), 'utf8'));
    const body = content.split('\n').slice(4).join('\n');
    assert.ok(content.startsWith('// GENERATED FILE - DO NOT EDIT BY HAND.\n'), `${rel} has the banner`);
    assert.equal(body.replace(/(from '\.[^']*)\.js'/g, "$1'"), source, `${rel}: banner + source + .js, nothing else`);
  }
  check(true, 'each file is its source plus the banner and the .js suffixes, nothing else (re-derived without the generator)');

  // Drift, on a throw-away copy of both sides
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'multiseat-sync-'));
  try {
    const sourceRoot = path.join(dir, 'src');
    const outRoot = path.join(dir, 'out');
    for (const rel of [...sync.readManifest(sync.DEFAULT_SOURCE_ROOT), sync.MANIFEST_PATH, 'fourPlayer/MIRRORED_TO_BACKEND.json']) {
      fs.mkdirSync(path.dirname(path.join(sourceRoot, rel)), { recursive: true });
      fs.copyFileSync(path.join(sync.DEFAULT_SOURCE_ROOT, rel), path.join(sourceRoot, rel));
    }
    const lines = { log: [], error: [] };
    const run = (...argv) => sync.run({ argv, sourceRoot, outRoot, log: (m) => lines.log.push(m), error: (m) => lines.error.push(m) });
    const kinds = () => sync.check({ sourceRoot, outRoot }).map((p) => `${p.kind} ${p.file}`);
    check(run('--check') === 1 && kinds().every((k) => k.startsWith('missing ')) && !fs.existsSync(outRoot), '--check on nothing: exit 1, everything missing, nothing written');
    check(run() === 0 && run('--check') === 0, 'sync writes it, then --check is clean');
    const state = path.join(outRoot, 'multiSeat/state.ts');
    const good = fs.readFileSync(state, 'utf8');
    fs.writeFileSync(state, good.split('\n').join('\r\n'));
    check(run('--check') === 0, 'a CRLF checkout is not drift');
    fs.writeFileSync(state, good.replace('export const KING = 6;', 'export const KING = 7;'));
    fs.writeFileSync(path.join(outRoot, 'multiSeat/extra.ts'), '// by hand\n');
    fs.rmSync(path.join(outRoot, 'multiSeatWire.ts'));
    same(kinds().sort(), ['different multiSeat/state.ts', 'missing multiSeatWire.ts', 'stale multiSeat/extra.ts'], 'a hand edit, a stray file and a missing one are each named');
    check(run('--check') === 1 && lines.error.some((l) => l.includes('npm run sync:multiseat')), '...with exit 1 and the command that repairs it');
    check(run() === 0 && run('--check') === 0 && !fs.existsSync(path.join(outRoot, 'multiSeat/extra.ts')), 'sync repairs all three');
    const wire = path.join(sourceRoot, 'multiSeatWire.ts');
    fs.writeFileSync(wire, `import { x } from './multiSeatClock';\n${fs.readFileSync(wire, 'utf8')}`);
    check(run() === 2 && lines.error.at(-1).includes('multiSeatClock') && lines.error.at(-1).includes(sync.MANIFEST_PATH), 'an import of a client-only file stops the generator (exit 2) and is named');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  const four = new Set(fourSync.readManifest(fourSync.DEFAULT_SOURCE_ROOT));
  check(sync.readManifest(sync.DEFAULT_SOURCE_ROOT).every((rel) => !four.has(rel)), 'no file is owned by two generators');
}

const { liveTimeouts } = startFakeTimers();
const tick = (ms) => mock.timers.tick(ms);

const START =
  '8/8/0P,0P,0P,0P,0P,0P,0P,0P/0R,0N,0B,0Q,0K,0B,0N,0R|8/8/1P,1P,1P,1P,1P,1P,1P,1P/1R,1N,1B,1Q,1K,1B,1N,1R|8/8/2P,2P,2P,2P,2P,2P,2P,2P/2R,2N,2B,2Q,2K,2B,2N,2R 0 0a0h1a1h2a2h - - 0';
const TC = { initialSeconds: 600, incrementSeconds: 0 };
const KINGS = '0K:0e1 1K:1e1 2K:2e1';
/** Seat 0 mates seat 2 with 2g3-2g1. */
const MATE = '0K:0e1 1K:1e1 2K:2a1 0R:2h2 0R:2g3';
/** Seat 2 has no move and is not in check. */
const STUCK = '0K:0e1 1K:1e1 2K:2a1 0Q:2b3';

/** "0K:0e1 1R:2e4": owner + letter : cell, through the position string. */
function position(pieces, { turn = 0, castling = '-', ep = '-', out = '-', quiet = 0 } = {}) {
  const at = new Map(pieces.split(' ').map((one) => [one.split(':')[1], one.split(':')[0]]));
  const half = (seat) => [4, 3, 2, 1].map((rank) => [...'abcdefgh'].map((file) => at.get(`${seat}${file}${rank}`) ?? '.').join(',').replace(/\.(,\.)*/g, (gap) => String((gap.length + 1) / 2))).join('/');
  const parsed = E.parsePosition([[0, 1, 2].map(half).join('|'), turn, castling, ep, out, quiet].join(' '));
  assert.ok(parsed, `impossible position: ${pieces}`);
  return E.gameFrom(parsed).state;
}

const games = [];
/** Three humans S0..S2 (or bots, by seat). `sockets[seat]` is the seat's current connection. */
function newGame({ tc = TC, bots = [], elo, pieces, setup, ...options } = {}) {
  const io = stubIo();
  const mgr = new MultiSeatRoomManager(io, { botRng: mulberry32(7), graceMs: 45_000, ...options });
  const seats = [0, 1, 2].map((i) => (bots.includes(i) ? { kind: 'bot', socketId: null, name: 'Bot', ...(elo ? { elo } : {}) } : { kind: 'human', socketId: `S${i}`, name: `P${i}`, userId: `U${i}` }));
  const { roomId: id, tokens } = mgr.createRoom({ variant: 'threePlayer', seats, timeControl: tc });
  const room = mgr.rooms.get(id);
  if (pieces) room.state = position(pieces, setup); // white-box: test set-up only
  const g = { io, mgr, id, tokens, room, sockets: ['S0', 'S1', 'S2'] };
  let rejoins = 0;
  g.mv = (seat, move) => mgr.makeMove(g.sockets[seat], { roomId: id, move });
  g.play = (...moves) => moves.forEach((move) => assert.deepEqual(g.mv(room.state.turn, move).ok, true, `${move} is accepted`));
  g.resign = (seat) => mgr.resign(g.sockets[seat], { roomId: id });
  g.drop = (seat) => mgr.handleDisconnect(g.sockets[seat]);
  g.back = (seat) => {
    const socket = `S${seat}.${++rejoins}`;
    const ack = mgr.rejoin(socket, { roomId: id, playerToken: tokens[seat] });
    if (ack.ok) g.sockets[seat] = socket;
    return ack;
  };
  g.states = (socket = 'S0') => eventsOf(io, 'multi_state', socket).map((e) => e.payload);
  g.last = (socket) => g.states(socket).at(-1);
  g.over = (socket = 'S0') => eventsOf(io, 'multi_game_over', socket).map((e) => e.payload);
  g.out = () => room.state.out.map((gone) => `${gone.seat} ${gone.reason}`).join(', ');
  games.push(g);
  return g;
}
/** Ends what a scenario left running: fake timers are global. */
function clean() {
  for (const g of games.splice(0)) if (g.mgr.rooms.has(g.id)) g.mgr.finish(g.room, { roomId: g.id, reason: 'abandoned', winners: [], places: [], position: '' });
  assert.equal(liveTimeouts.size, 0, 'no timer outlives its game');
}

console.log('\n=== 2. A new game ===');
{
  const g = newGame();
  const found = eventsOf(g.io, 'multi_match_found');
  same(found.map((e) => [e.id, e.payload.seat, e.payload.seq, e.payload.position]), [['S0', 0, 0, START], ['S1', 1, 0, START], ['S2', 2, 0, START]], 'three humans each get their own seat and the start position (queen d1, king e1, Red to move)');
  same([found[0].payload.variant, found[0].payload.clocksMs, found[0].payload.timeControlLabel, found[0].payload.log], ['threePlayer', [600_000, 600_000, 600_000], '10 min', []], '...with the variant id, three clocks, the label and an empty move list');
  check(new Set(g.tokens).size === 3 && found.every((e) => e.payload.playerToken === g.tokens[e.payload.seat]), '...and their own token');
  check(found.every((e) => !JSON.stringify(e.payload).includes('U0') && g.tokens.filter((t) => JSON.stringify(e.payload).includes(t)).length === 1), 'no user id and nobody else\'s token is ever in a payload');
  const human = (i) => ({ kind: 'human', socketId: `X${i}`, name: 'x' });
  const make = (params) => () => new MultiSeatRoomManager(stubIo()).createRoom({ variant: 'threePlayer', seats: [human(0), human(1), human(2)], timeControl: TC, ...params });
  assert.throws(make({ seats: [human(0), human(1)] }), /exactly 3 seats/);
  assert.throws(make({ seats: [human(0), human(1), human(2), human(3)] }), /exactly 3 seats/);
  assert.throws(make({ seats: [human(0), human(0), human(2)] }), /its own socket/);
  assert.throws(make({ variant: 'ffa' }), /Unknown game mode/);
  assert.throws(make({ timeControl: { initialSeconds: 59, incrementSeconds: 0 } }), /minutes/);
  check(true, 'two or four seats, one socket twice, another variant and a control outside the list make no room');
  clean();
}

console.log('\n=== 3. Moves ===');
{
  const g = newGame({ tc: { initialSeconds: 600, incrementSeconds: 5 } });
  same(g.mv(1, '1e2-1e4'), { ok: false, error: 'Not your turn.' }, 'a move out of turn is refused');
  same(g.mv(0, '0e2-0e5'), { ok: false, error: 'Invalid move.' }, 'a cell that does not exist is refused');
  same(g.mv(0, '0e2-0d3'), { ok: false, error: 'Illegal move.' }, 'an illegal move is refused');
  same(g.mv(0, '1e2-1e4'), { ok: false, error: 'Illegal move.' }, '...also a move of somebody else\'s pawn');
  same(g.mgr.makeMove('S1', { roomId: 'another', move: '0e2-0e4' }), { ok: false, error: 'No active game found for this connection.' }, '...and a move for a room the socket is not seated in');
  check(g.states().length === 0 && E.serializePosition(g.room.state) === START, 'none of them changed or published anything');
  tick(2000);
  same(g.mv(0, '0e2-0e4'), { ok: true, seq: 1 }, 'a legal move is accepted');
  const expected = App.playMove(App.startGame(3), App.findMove(App.startGame(3), '0e2-0e4'));
  for (const socket of ['S0', 'S1', 'S2']) {
    const s = g.last(socket);
    assert.deepEqual([s.seq, s.actor, s.move, s.position, s.clocksMs], [1, 'human', { seat: 0, text: '0e2-0e4' }, App.serializePosition(expected.state), [603_000, 600_000, 600_000]]);
    assert.deepEqual(s.events, expected.events);
  }
  check(true, 'all three get the same snapshot: the position of the APP\'s engine, the move, seq 1, 2 s off and 5 s on the mover\'s clock only');
  const fast = newGame({ pieces: `${KINGS} 0R:0a1` });
  for (let i = 0; i < 10; i++) fast.mv(0, '0a1-0b2');
  same(fast.mv(0, '0a1-0a2'), { ok: false, error: 'Too many moves - slow down.' }, 'the eleventh attempt within a second is refused');
  tick(1000);
  check(fast.mv(0, '0a1-0a2').ok, '...and a second later a move is welcome again');
  clean();
}

console.log('\n=== 4. Turns skipped, mate, stalemate ===');
{
  const g = newGame({ pieces: `${MATE} 2P:0a3` });
  g.play('2g3-2g1');
  check(g.out() === '' && g.room.state.turn === 1, 'a mating move takes nobody out yet: the mate is judged when that turn arrives');
  g.play('1e1-1f1');
  same([g.out(), g.room.state.turn, g.last().events.map((e) => e.kind)], ['2 checkmate', 0, ['move', 'eliminated']], 'seat 2\'s turn arrives: checkmated, out, and seat 0 is on move at once');
  check(g.last().position.split(' ')[4] === '2m' && g.last().position.includes('2P'), '...its pieces stay on the board and the position says seat 2 is out (grey)');
  same(g.mv(2, '2a1-2a2'), { ok: false, error: 'You are out of this game.' }, 'an eliminated player cannot move');
  g.play('0e1-0f1');
  check(g.room.state.turn === 1, 'then the turn goes 0 -> 1');
  g.play('1f1-1e1');
  check(g.room.state.turn === 0, '...1 -> 0: the eliminated seat is skipped from now on');

  const s = newGame({ pieces: STUCK, setup: { turn: 1 } });
  tick(3000);
  s.play('1e1-1f1');
  same([s.last().events.map((e) => `${e.kind} ${e.seat}`), s.room.state.turn, s.out()], [['move 1', 'passed 2'], 0, ''], 'a stalemated seat is skipped and stays in the game (three active)');
  same(s.last().clocksMs, [600_000, 597_000, 600_000], '...and the skipped turn costs it no time');
  s.play('2b3-2b4', '1f1-1e1');
  same([s.room.state.turn, s.mv(2, '2a1-2a2').ok], [2, true], '...and it plays again when a move exists');

  const two = newGame({ pieces: STUCK, setup: { turn: 1 } });
  two.resign(1);
  same(two.over(), [{ roomId: two.id, reason: 'stalemate', winners: [0, 2], places: [1, 3, 1], position: two.last().position }], 'a stalemate with two left ends the game: they share first place, the resigned player is third');

  const won = newGame({ pieces: `${MATE} 1N:1a3`, setup: { out: '1r' } });
  won.play('2g3-2g1');
  same([won.over('S1')[0].reason, won.over('S1')[0].winners, won.over('S1')[0].places], ['lastStanding', [0], [1, 3, 2]], 'mate of the second last: one winner, then the last one out, then the first (told to the player who was out too)');
  check(!won.mgr.rooms.has(won.id) && !won.mgr.isSeated('S0'), '...and the room is gone, its sockets are free');
  clean();
}

console.log('\n=== 5. Resigning ===');
{
  const g = newGame();
  tick(4000);
  same(g.resign(2), { ok: true }, 'a player may resign out of turn');
  same([g.last().actor, g.last().move, g.out(), g.room.state.turn, g.last().clocksMs], ['resign', null, '2 resignation', 0, [596_000, 600_000, 600_000]], '...the game goes on, seat 0 is still on move and has paid for its time');
  const seq = g.room.seq;
  same([g.resign(2), g.room.seq, g.states().length], [{ ok: true }, seq, seq], 'the same resign again: ok, and nothing is published');
  g.drop(2);
  same([g.back(2).ok, g.resign(2), g.room.seq], [true, { ok: true }, seq], '...also when it is sent again after a reconnect');
  check(g.over().length === 0, '...and it never takes anybody else out');
  check(g.mgr.hasLiveSeatFor('U0') && !g.mgr.hasLiveSeatFor('U2'), 'the account that is out may look for a new game; the others may not');
  g.resign(0);
  same([g.over()[0].winners, g.over()[0].places], [[1], [2, 1, 3]], 'the next resignation ends the game: seat 1 wins');
  same([g.resign(0), g.over().length], [{ ok: true }, 1], 'that resign again, after the end: ok, and the game ends once');
  same(g.mgr.resign('stranger', { roomId: g.id }), { ok: false, error: 'No active game found for this connection.' }, 'a stranger gets no ok');
  clean();
}

console.log('\n=== 6. Time ===');
{
  const g = newGame({ tc: { initialSeconds: 60, incrementSeconds: 0 } });
  tick(59_999);
  check(g.out() === '', 'at 59.999 s nobody is out');
  tick(1);
  same([g.last().actor, g.out(), g.room.state.turn, g.last().clocksMs], ['clock', '0 timeout', 1, [0, 60_000, 60_000]], 'at 60 s seat 0 is out on time and seat 1 is on move with a full clock');
  tick(20_000);
  g.play('1e2-1e4');
  same(g.last().clocksMs, [0, 40_000, 60_000], 'only the seat on move pays');
  tick(60_000);
  same([g.out(), g.over()[0].winners, g.over()[0].places], ['0 timeout, 2 timeout', [1], [3, 1, 2]], 'the second flag leaves one player: the winner');

  // The timer is late (a busy event loop): the clock decides, not the order of arrival
  const late = newGame({ tc: { initialSeconds: 60, incrementSeconds: 0 } });
  clearTimeout(late.room.clockTimer);
  tick(60_500);
  same([late.mv(0, '0e2-0e4'), late.out()], [{ ok: false, error: 'Your time ran out.' }, '0 timeout'], 'a move that arrives after the time is void');
  clearTimeout(late.room.clockTimer);
  tick(60_500);
  same([late.resign(1), late.out()], [{ ok: true }, '0 timeout, 1 timeout'], '...and so is a resignation: the flag fell first');

  const free = newGame({ tc: { initialSeconds: 0, incrementSeconds: 0 } });
  tick(100_000_000);
  free.play('0e2-0e4');
  same([free.out(), free.last().clocksMs, free.room.clockTimer], ['', [0, 0, 0], null], '"No time limit": no clock runs and nobody flags');
  clean();
}

console.log('\n=== 7. Staying away ===');
{
  const g = newGame();
  g.play('0e2-0e4');
  g.drop(2);
  const seen = () => eventsOf(g.io, 'multi_seat_update', 'S0').at(-1).payload.seats[2];
  same([seen().connected, seen().graceMsLeft], [false, 45_000], 'the others see that a player is away and how long the seat waits');
  tick(44_999);
  same([g.back(2).ok, g.out(), seen().connected, 'graceMsLeft' in seen()], [true, '', true, false], 'back within 45 s: nothing happened');
  tick(60_000);
  check(g.out() === '', '...and the old countdown is dead');
  g.drop(2);
  tick(45_000);
  same([g.last().actor, g.out(), g.room.state.turn], ['abandon', '2 resignation', 1], '45 s away: the seat is out, its pieces are grey, no bot takes over, the game goes on');
  same([g.back(2).ok, g.mv(2, '2e2-2e4').ok, g.last().seq === g.room.seq], [true, false, true], 'the player may come back, but only to watch');
  g.drop(1);
  tick(45_000);
  same([g.over()[0].reason, g.over()[0].winners, g.over()[0].places], ['lastStanding', [0], [1, 2, 3]], 'a second one stays away: the last player standing wins');

  const empty = newGame();
  empty.drop(0);
  tick(10_000);
  empty.drop(1);
  empty.drop(2);
  tick(44_999);
  same([empty.out(), empty.mgr.rooms.has(empty.id)], ['', true], 'while nobody is there no seat is taken out');
  tick(1);
  const result = empty.back(1);
  same([result.finished, result.gameOver.reason, result.gameOver.winners, result.gameOver.places], [true, 'abandoned', [], []], 'nobody for 45 s: the game ends with no result, which a late rejoin is told');

  const half = newGame();
  half.drop(0);
  tick(20_000);
  half.drop(1);
  half.drop(2);
  tick(40_000); // seat 0's 45 s ended while nobody was connected
  half.back(1);
  const waiting = eventsOf(half.io, 'multi_seat_update', half.sockets[1]).at(-1).payload.seats;
  same([half.out(), waiting[0].graceMsLeft, waiting[2].graceMsLeft], ['', 45_000, 5000], 'somebody comes back first: whoever\'s grace had run out unseen gets a new one');
  tick(5000);
  same(half.out(), '2 resignation', '...the others keep theirs');

  const daily = newGame({ tc: { initialSeconds: 86_400, incrementSeconds: 0 } });
  [0, 1, 2].forEach(daily.drop);
  tick(80_000_000);
  same([daily.out(), daily.back(0).ok, 'graceMsLeft' in eventsOf(daily.io, 'multi_seat_update', daily.sockets[0]).at(-1).payload.seats[1]], ['', true, false], 'a Daily game waits for its players: only the clock of days takes a seat out');
  tick(6_400_000);
  same(daily.out(), '0 timeout', '...and it does');
  clean();
}

console.log('\n=== 8. Draws: the active players share first place (Q5) ===');
{
  const round = ['0a1-0a2', '1e1-1f1', '2e1-2f1', '0a2-0a1', '1f1-1e1', '2f1-2e1'];
  const g = newGame({ pieces: `${KINGS} 0R:0a1` });
  for (const move of [...round, ...round]) {
    tick(1000); // (the rate limit counts moves per second)
    g.play(move);
  }
  same([g.over()[0].reason, g.over()[0].winners, g.over()[0].places], ['repetition', [0, 1, 2], [1, 1, 1]], 'threefold repetition: three first places');
  const fifty = newGame({ pieces: `${KINGS} 0R:0a1`, setup: { quiet: 99, out: '1r' } });
  fifty.play('0a1-0a2');
  same([fifty.over()[0].reason, fifty.over()[0].winners, fifty.over()[0].places], ['fiftyRounds', [0, 2], [1, 3, 1]], '50 rounds with two active: they share the first place, the eliminated player is third');
  const kings = newGame({ pieces: `${KINGS} 1P:0e2 2N:2a3`, setup: { out: '2r' } });
  kings.play('0e1-0e2');
  same([kings.over()[0].reason, kings.over()[0].winners], ['kingsOnly', [0, 1]], 'only kings left: the same');
  clean();
}

console.log('\n=== 9. Rejoining ===');
{
  const g = newGame({ tc: { initialSeconds: 600, incrementSeconds: 2 } });
  g.play('0e2-0e4', '1d2-1d4', '2g1-2f3');
  g.drop(1);
  g.play('0d2-0d3');
  tick(7000);
  const { state } = g.back(1);
  same([state.seat, state.seq, state.variant, state.timeControl], [1, 4, 'threePlayer', { initialSeconds: 600, incrementSeconds: 2 }], 'the snapshot names the seat, the seq, the variant and the control');
  same(state.log, [{ seat: 0, text: '0e2-0e4' }, { seat: 1, text: '1d2-1d4' }, { seat: 2, text: '2g1-2f3' }, { seat: 0, text: '0d2-0d3' }], '...the whole move list, with the moves played meanwhile');
  let replay = App.startGame(3);
  for (const { text } of state.log) replay = App.playMove(replay, App.findMove(replay, text)).state;
  check(state.position === App.serializePosition(replay) && App.parsePosition(state.position) !== null, '...a position the app\'s engine reads, equal to the replayed list');
  same(state.clocksMs, [604_000, 595_000, 602_000], '...and the clocks as of now: the seat on move has already used 7 s');
  check(!JSON.stringify(state).includes(g.tokens[0]) && g.mv(1, '1e2-1e4').ok, 'no token in it; the player plays on');
  const old = g.sockets[1];
  g.back(1);
  same([eventsOf(g.io, 'multi_seat_taken_over', old).length, g.mgr.isSeated(old)], [1, false], 'a second device takes the seat over and the first is told');
  g.mgr.handleDisconnect(old);
  check(g.room.seats[1].socketId === g.sockets[1], '...and the first one\'s late disconnect changes nothing');
  same(
    [{ roomId: g.id, playerToken: 'guess' }, { roomId: 'nowhere', playerToken: g.tokens[0] }, { roomId: g.id }, null, 7].map((payload) => g.mgr.rejoin('X', payload).error),
    ['Invalid playerToken.', 'The game was not found or has already ended.', 'Invalid request.', 'Invalid request.', 'Invalid request.'],
    'a wrong token, an unknown room and junk are refused'
  );
  g.resign(0);
  g.resign(1);
  const ended = g.mgr.rejoin('late', { roomId: g.id, playerToken: g.tokens[0] });
  same([ended.finished, ended.gameOver.reason, ended.gameOver.winners], [true, 'lastStanding', [2]], 'after the end a rejoin answers with the result');
  check(!g.mgr.rejoin('late', { roomId: g.id, playerToken: 'guess' }).ok, '...but only to a player of that game');
  tick(5 * 60_000 + 60_000);
  check(!g.mgr.rejoin('late', { roomId: g.id, playerToken: g.tokens[0] }).ok && g.mgr.finishedRooms.size === 0, '...for five minutes');
  clean();
}

console.log('\n=== 10. Spectators and chat ===');
{
  const g = newGame();
  g.play('0e2-0e4');
  same(g.mgr.listActiveGames(), [{ roomId: g.id, variant: 'threePlayer', timeControlLabel: '10 min', seats: [0, 1, 2].map((i) => ({ name: `P${i}`, kind: 'human' })) }], 'the game is listed with names and kinds only');
  const { state } = g.mgr.spectate('W', { roomId: g.id });
  same([state.seq, state.log.length, state.position, 'seat' in state, 'playerToken' in state], [1, 1, E.serializePosition(g.room.state), false, false], 'a spectator gets the running game, no seat and no token');
  g.play('1e2-1e4');
  same(g.last('W'), g.last('S0'), '...then every state the players get');
  same([g.mgr.makeMove('W', { roomId: g.id, move: '2e2-2e4' }).ok, g.mgr.resign('W', { roomId: g.id }).ok, g.mgr.sendChat('W', { roomId: g.id, text: 'hi' }).ok, g.mgr.spectate('S0', { roomId: g.id }).ok], [false, false, false, false], 'a spectator cannot move, resign or chat; a player cannot spectate');
  same(g.mgr.sendChat('S1', { roomId: g.id, text: '  hello  ' }), { ok: true }, 'a player chats');
  same(eventsOf(g.io, 'multi_chat_message').map((e) => [e.id, e.payload.fromSeat, e.payload.name, e.payload.text]), [['S0', 1, 'P1', 'hello'], ['S2', 1, 'P1', 'hello'], ['W', 1, 'P1', 'hello']], '...to the other two and the spectators, not to the sender');
  check(!g.mgr.sendChat('S1', { roomId: g.id, text: 'again' }).ok, '...once a second');
  g.mgr.stopSpectating('W');
  g.play('2e2-2e4');
  check(g.states('W').length === 1, 'who stops watching gets nothing more');
  g.mgr.spectate('W', { roomId: g.id });
  g.io.failing.add('S0');
  const realError = console.error;
  console.error = () => {};
  g.resign(1);
  g.resign(2);
  console.error = realError;
  same([g.over('W').length, g.over('S1').length, g.mgr.rooms.size], [1, 1, 0], 'a send that throws stops nobody else\'s, and the game ends as it should');
  clean();
}

console.log('\n=== 11. A bot in a seat (friend rooms) ===');
{
  const g = newGame({ bots: [1, 2], tc: { initialSeconds: 600, incrementSeconds: 0 } });
  g.play('0e2-0e4');
  tick(449);
  check(g.room.seq === 1, 'the bot thinks for the pace of the 4 Player bots...');
  tick(1);
  same([g.room.seq, g.last().actor, g.last().move.seat], [2, 'bot', 1], '...450 ms, then plays');
  tick(450);
  same([g.last().move.seat, g.room.state.turn], [2, 0], '...and so does the next one');

  // A whole game against two bots, every published position compared with the APP's engine replaying the moves
  // (the game ends when the one human is out, command #97c: with this seed the human's random moves last for 120 steps, until a mate)
  const rng = mulberry32(13);
  let guard = 0;
  while (g.mgr.rooms.has(g.id) && guard++ < 400) {
    if (g.room.state.turn === 0) {
      const legal = E.legalMoves(g.room.state);
      tick(200);
      if (g.room.seq > 240) g.resign(0);
      else g.play(E.moveText(legal[Math.floor(rng() * legal.length)]));
    } else tick(450);
    if (g.room.state.out.some((gone) => gone.seat === 0)) g.mgr.rooms.has(g.id) && tick(450);
  }
  let replay = App.startGame(3);
  let compared = 0;
  for (const s of g.states()) {
    if (s.move) replay = App.playMove(replay, App.findMove(replay, s.move.text)).state;
    else replay = App.removeSeat(replay, s.events[0].seat, s.actor === 'clock' ? 'timeout' : 'resignation').state;
    assert.equal(s.position, App.serializePosition(replay), `seq ${s.seq}`);
    compared++;
  }
  check(compared === g.room.seq && compared > 30, 'a long game with two bots: every published position is the app engine\'s, with no seq missing');

  const seen = [];
  const strong = newGame({ bots: [0], elo: 3000, chooseBotMove: (state, elo) => (seen.push(elo), E.legalMoves(state)[0]) });
  tick(450);
  same([seen, MULTI_SERVER_BOT_MAX_ELO, E.multiSeatBotLevel(1500).depth], [[1500], 1500, 2], 'a server bot is clamped to 1500 (two plies deep: the event loop serves every game)');
  check(strong.room.seq === 1, '...and it played');

  const realError = console.error;
  const errors = [];
  console.error = (...args) => errors.push(args);
  const faults = [() => null, () => { throw new Error('boom'); }, () => ({ from: 0, to: 95, kind: 'plain', captured: 0, promotion: 0 })];
  for (const chooseBotMove of faults) {
    const broken = newGame({ bots: [0], chooseBotMove });
    tick(450);
    assert.equal(broken.room.seq, 1);
  }
  console.error = realError;
  check(errors.length === 3, 'a bot that answers nothing, throws or cheats: the first legal move is played and the fault is logged');
  clean();
}

onlyBotsLeft({ seats: 3, start: newGame, check, same, tick, clean, liveTimeouts, eventsOf, legalMoves: E.legalMoves, moveText: E.moveText });

console.log('\n=== 12. The lobby of three ===');
{
  const starts = [];
  const notes = [];
  let fail = false;
  const lobby = new SeatMatchmaker(
    { seats: 3, minHumansToFill: null, validateVariant: validateMultiVariant },
    {
      startGame: (seats, timeControl, label, variant) => {
        if (fail) throw new Error('no');
        starts.push({ seats, timeControl, label, variant });
      },
      notify: (id, update) => notes.push([id, update.queued, update.fillInMs]),
      randomInt: () => 0,
    }
  );
  const join = (id, timeControl = TC, variant = 'threePlayer') => lobby.join({ socketId: id, userId: null, name: id, timeControl, variant });
  join('A');
  join('B');
  same(notes, [['A', 1, null], ['A', 2, null], ['B', 2, null]], 'one, then two humans wait and are told how many they are');
  tick(3_600_000);
  same([starts.length, liveTimeouts.size], [0, 0], 'two humans wait as long as it takes: no bot fills a queue');
  join('C', { initialSeconds: 300, incrementSeconds: 0 });
  same([starts.length, lobby.lobbySize(TC, 'threePlayer')], [0, 2], 'a player of another time control does not complete the table');
  same([join('D', TC, 'ffa'), lobby.join({ socketId: 'D', userId: null, name: 'D', timeControl: TC })], [{ ok: false, error: 'Unknown game mode.' }, { ok: false, error: 'Unknown game mode.' }], 'another variant, or none, is refused');
  join('D');
  same([starts.length, starts[0].seats.map((s) => `${s.kind} ${s.name}`).sort(), starts[0].variant], [1, ['human A', 'human B', 'human D'], 'threePlayer'], 'the third human starts the game at once: three humans, no bot');
  check(starts[0].seats[0].name !== 'A', '...in shuffled seats');
  same([lobby.size(), lobby.isQueued('C')], [1, true], '...and only the other lobby is left');
  join('E');
  lobby.leave('E');
  same([join('E').ok, lobby.lobbySize(TC, 'threePlayer')], [true, 1], 'who leaves can join again, and counts once');
  fail = true;
  join('F');
  const realError = console.error;
  console.error = () => {};
  join('G');
  console.error = realError;
  same([starts.length, lobby.lobbySize(TC, 'threePlayer')], [1, 3], 'a start that fails loses nobody');
}

mock.timers.reset();
console.log(`\nAll ${passed} checks passed.`);
process.exit(0);
