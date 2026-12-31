/**
 * 3 Player Chess ONLINE over REAL sockets (command #92): one in-process socket.io server on a free port with ALL the families registered (2-player, 4-seat, Bughouse, multi-seat), as index.ts does.
 *
 *   npm run test:multiseatHandlers        (tsx; no other server, no database: the username lookup is stubbed; the app checked out at ../ for its time-control list)
 *
 * Guarded: the queue of three humans for every control of the app's list; a whole game played by three clients that hold the same snapshot at every seq, with a drop, a rejoin and a resign sent
 * twice; friend rooms (three friends; two friends and a bot; every refusal); the variant is exclusive with every other one, in both directions; one account - one seat and one socket - one queue
 * across the families; hostile payloads. The rules themselves are test-multiseat.mjs (fake timers). Waits end on events; the user ids are made up, so no account is registered or left behind.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createServer } from 'node:http';
import { Server as SocketIOServer } from 'socket.io';
import { io as connectClient } from 'socket.io-client';
import { TIME_CONTROLS } from '../../src/logic/timeControls.ts';

process.env.JWT_SECRET ??= 'multiseat-handler-test-secret'; // test-only, for this process's own tokens
const { signToken } = await import('../src/lib/jwt.ts');
const { registerSocketHandlers } = await import('../src/game/socketHandlers.ts');
const { registerFourPlayerHandlers } = await import('../src/game/fourPlayerHandlers.ts');
const { registerBughouseHandlers } = await import('../src/game/bughouseHandlers.ts');
const { registerMultiSeatHandlers } = await import('../src/game/multiSeatHandlers.ts');
const E = await import('../src/game/multiSeat/index.ts');
const { MULTI_CLIENT_EVENT_NAMES } = await import('../src/game/multiSeatWire.ts');

const SEARCHING = 'This account is already searching or playing on another device.';
const PLAYING = 'This account is already playing a game on another device. Rejoin that game or finish it first.';
const IN_QUEUE = 'You are already in a queue.';
const NOT_FOUND = 'That code was not found or has expired.';
const TC = { initialSeconds: 600, incrementSeconds: 0 };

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
const unhandled = [];
process.on('unhandledRejection', (reason) => unhandled.push(reason));

const httpServer = createServer();
const server = new SocketIOServer(httpServer, { cors: { origin: '*' } });
const resolveName = async (userId) => `name-of-${userId}`;
const LONG_FILL_MS = 600_000;
registerSocketHandlers(server);
registerFourPlayerHandlers(server, { resolveName, matchmakerOptions: { fillWaitMs: LONG_FILL_MS } });
registerBughouseHandlers(server, { resolveName, matchmakerOptions: { fillWaitMs: LONG_FILL_MS } });
const multi = registerMultiSeatHandlers(server, { resolveName });
await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
const URL_ = `http://127.0.0.1:${httpServer.address().port}`;
const FAIL_AFTER_MS = 15_000; // only turns a hang into a failure
const clients = [];

function connect(userId = null) {
  return new Promise((resolve, reject) => {
    const socket = connectClient(URL_, { transports: ['websocket'], reconnection: false, ...(userId ? { auth: { token: signToken({ userId }) } } : {}) });
    socket.inbox = [];
    socket.waiting = new Set();
    socket.onAny((event, payload) => {
      socket.inbox.push({ event, payload });
      for (const look of [...socket.waiting]) look();
    });
    socket.on('connect', () => (clients.push(socket), resolve(socket)));
    socket.on('connect_error', reject);
  });
}
/** The first message of this kind that fits, already received or still to come. */
function got(socket, event, fits = () => true) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => (socket.waiting.delete(look), reject(new Error(`no ${event} came`))), FAIL_AFTER_MS);
    function look() {
      const found = socket.inbox.find((m) => m.event === event && fits(m.payload));
      if (!found) return;
      clearTimeout(timer);
      socket.waiting.delete(look);
      resolve(found.payload);
    }
    socket.waiting.add(look);
    look();
  });
}
const ask = (socket, event, ...args) =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${event}: no answer`)), FAIL_AFTER_MS);
    socket.emit(event, ...args, (answer) => (clearTimeout(timer), resolve(answer)));
  });
const count = (socket, event) => socket.inbox.filter((m) => m.event === event).length;
const guests = (n) => Promise.all(Array.from({ length: n }, () => connect()));
const close = async (...sockets) => {
  const gone = sockets.map((s) => new Promise((resolve) => server.sockets.sockets.get(s.id)?.once('disconnect', resolve) ?? resolve()));
  sockets.forEach((s) => s.disconnect());
  await Promise.all(gone);
};
const join = (socket, timeControl = TC, more = {}) => ask(socket, 'multi_join_queue', { variant: 'threePlayer', timeControl, ...more });

console.log('\n=== 1. The queue: every time control of the app, three humans ===');
{
  const players = await guests(3);
  for (const { initialSeconds, incrementSeconds, label } of TIME_CONTROLS) {
    const timeControl = { initialSeconds, incrementSeconds };
    players.forEach((p) => (p.inbox.length = 0));
    for (const p of players) assert.deepEqual(await join(p, timeControl, { timeControlLabel: label }), { ok: true }, label);
    const found = await Promise.all(players.map((p) => got(p, 'multi_match_found')));
    assert.deepEqual(new Set(found.map((f) => f.roomId)).size, 1);
    assert.deepEqual(found.map((f) => f.seat).sort(), [0, 1, 2]);
    assert.deepEqual([found[0].timeControl, found[0].timeControlLabel, found[0].clocksMs], [timeControl, label, [0, 1, 2].map(() => initialSeconds * 1000)]);
    assert.ok(found[0].seats.every((s) => s.kind === 'human' && s.name === 'Guest'));
    const { roomId } = found[0];
    for (const p of players.slice(0, 2)) assert.deepEqual(await ask(p, 'multi_resign', { roomId }), { ok: true });
    await Promise.all(players.map((p) => got(p, 'multi_game_over')));
  }
  check(TIME_CONTROLS.length === 21, 'all 21 controls: three guests, one room, three different seats, that control, its label and its clocks');
  players.forEach((p) => (p.inbox.length = 0));
  await join(players[0]);
  await join(players[1]);
  same([await got(players[0], 'multi_queue_update', (u) => u.queued === 2), multi.matchmaker.size()], [{ queued: 2, needed: 3 }, 2], 'two waiting players are told "2 of 3"');
  same(await join(players[0]), { ok: false, error: IN_QUEUE }, 'nobody queues twice');
  await ask(players[0], 'multi_leave_queue', {});
  await close(players[1]);
  check(multi.matchmaker.size() === 0, 'leaving and disconnecting both empty the queue');
  await close(players[0], players[2]);
}

console.log('\n=== 2. A game over real sockets ===');
{
  const players = await Promise.all(['ann', 'bob', 'cat'].map(connect));
  for (const p of players) await join(p);
  const found = await Promise.all(players.map((p) => got(p, 'multi_match_found')));
  const { roomId } = found[0];
  same(found[0].seats.map((s) => s.name).sort(), ['name-of-ann', 'name-of-bob', 'name-of-cat'], 'the seats carry the usernames');
  const bySeat = found.map((f, i) => ({ seat: f.seat, socket: players[i], token: f.playerToken })).sort((a, b) => a.seat - b.seat);
  const watcher = await connect();
  same((await ask(watcher, 'multi_list_active_games', {})).games.map((g) => [g.roomId, g.variant]), [[roomId, 'threePlayer']], 'the game is listed for spectators');
  check((await ask(watcher, 'multi_spectate_game', { roomId })).state.position === found[0].position, '...and can be watched');

  let state = E.startGame(3);
  for (let ply = 1; ply <= 12; ply++) {
    const legal = E.legalMoves(state);
    const move = legal[(ply * 7) % legal.length];
    const { seat, socket } = bySeat[state.turn];
    assert.equal(seat, state.turn);
    assert.deepEqual(await ask(socket, 'multi_make_move', { roomId, move: E.moveText(move) }), { ok: true, seq: ply });
    state = E.playMove(state, move).state;
    const seen = await Promise.all([...players, watcher].map((s) => got(s, 'multi_state', (m) => m.seq === ply)));
    for (const s of seen) assert.deepEqual([s, s.position], [seen[0], E.serializePosition(state)]);
    if (ply > 1) continue;
    // command #97d: an app whose game screen was still opening missed Red's first move, and it is its own turn: it reads the room on the SAME connection, keeps the seat and plays on (ply 2 is its move)
    const read = await ask(bySeat[1].socket, 'multi_rejoin', { roomId, playerToken: bySeat[1].token });
    same([read.ok, read.state.seat, read.state.seq, read.state.log, read.state.position], [true, 1, 1, [{ seat: 0, text: E.moveText(move) }], E.serializePosition(state)], 'a seated player reads the room and finds the first move');
    check(read.state.seats[1].connected && count(bySeat[1].socket, 'multi_seat_taken_over') === 0, '...on the same connection, which keeps the seat');
  }
  check(true, '12 moves: the three players and the spectator hold the identical snapshot at every seq');

  const away = bySeat[1];
  await close(away.socket);
  const update = await got(bySeat[0].socket, 'multi_seat_update', (u) => !u.seats[1].connected);
  check(update.seats[1].graceMsLeft > 0, 'a dropped player is shown as away, with the time left');
  const again = await connect(players.indexOf(away.socket) === 0 ? 'ann' : players.indexOf(away.socket) === 1 ? 'bob' : 'cat');
  const rejoined = await ask(again, 'multi_rejoin', { roomId, playerToken: away.token });
  same([rejoined.ok, rejoined.state.seat, rejoined.state.seq, rejoined.state.log.length, rejoined.state.position], [true, 1, 12, 12, E.serializePosition(state)], 'the rejoin answers with the seat, the move list and the position');
  same([await ask(again, 'multi_resign', { roomId }), await ask(again, 'multi_resign', { roomId })], [{ ok: true }, { ok: true }], 'a resign sent twice is ok twice');
  await got(bySeat[0].socket, 'multi_state', (m) => m.actor === 'resign');
  await ask(bySeat[2].socket, 'multi_resign', { roomId });
  const over = await got(watcher, 'multi_game_over');
  same([over.reason, over.winners, over.places], ['lastStanding', [0], [1, 3, 2]], '...and counted once: the second player to resign ends the game');
  same(bySeat[0].socket.inbox.filter((m) => m.event === 'multi_state' && m.payload.actor === 'resign').map((m) => m.payload.seq), [13, 14], '...with one state for each');
  same((await ask(again, 'multi_rejoin', { roomId, playerToken: away.token })).finished, true, 'a rejoin after the end gets the result');
  await close(...players.filter((p) => p.connected), again, watcher);
}

console.log('\n=== 3. Friend rooms ===');
{
  const [host, friend, third, fourth, guest] = await Promise.all(['host', 'friend', 'third', 'fourth', null].map(connect));
  const create = (socket, payload = { variant: 'threePlayer', timeControl: TC }) => ask(socket, 'multi_room_create', payload);
  same((await create(guest)).error, 'Sign in to play with friends.', 'a guest cannot open a room');
  const { room } = await create(host);
  check(/^[A-HJ-NP-Z2-9]{6}$/.test(room.code), 'the host gets a 6-character code');
  same([room.variant, room.youAre, room.members, room.maxMembers, room.timeControlLabel], ['threePlayer', 'host', ['name-of-host'], 3, '10 min'], '...for 3 Player Chess, three seats');
  same((await ask(host, 'multi_room_start', {})).error, 'Wait for a friend to join first.', 'a host alone cannot start');
  same((await ask(friend, 'multi_room_join', { code: 'ZZZZZZ' })).error, NOT_FOUND, 'a wrong code is refused');
  check((await ask(friend, 'multi_room_join', { code: ` ${room.code.toLowerCase()} ` })).ok, 'a friend enters with the code, in any case');
  same((await got(host, 'multi_room_update')).members, ['name-of-host', 'name-of-friend'], '...and the host sees it');
  same((await ask(friend, 'multi_room_start', {})).error, 'Only the host can start the game.', 'only the host starts');
  same((await join(friend)).error, 'Leave your friend room first, or start from it.', 'a member does not queue as well');
  check((await ask(third, 'multi_room_join', { code: room.code })).ok, 'the third seat is taken');
  same((await ask(fourth, 'multi_room_join', { code: room.code })).error, NOT_FOUND, 'a fourth player finds no room');
  same(await ask(host, 'multi_room_start', {}), { ok: true, outcome: 'started' }, 'the host starts');
  const found = await Promise.all([host, friend, third].map((s) => got(s, 'multi_match_found')));
  same([new Set(found.map((f) => f.roomId)).size, found.map((f) => f.seat).sort(), found[0].seats.filter((s) => s.kind === 'bot').length], [1, [0, 1, 2], 0], 'three friends: one game, three seats, no bot');
  same((await ask(fourth, 'multi_room_join', { code: room.code })).error, NOT_FOUND, 'the code is used up');
  for (const s of [host, friend]) await ask(s, 'multi_resign', { roomId: found[0].roomId });
  await got(host, 'multi_game_over');

  [host, friend].forEach((s) => (s.inbox.length = 0));
  const second = (await create(host)).room;
  await ask(friend, 'multi_room_join', { code: second.code });
  await ask(host, 'multi_room_start', {});
  const [a, b] = await Promise.all([host, friend].map((s) => got(s, 'multi_match_found')));
  same(a.seats.filter((s) => s.kind === 'bot').map((s) => [s.name, s.elo, s.connected]), [['Bot (Amateur)', 1200, true]], 'two friends: a bot takes the empty seat, the same one as in the 4 Player friend rooms');
  // the humans play their first legal move until the bot has moved
  let state = E.startGame(3);
  for (let ply = 1; state.turn === a.seat || state.turn === b.seat; ply++) {
    const move = E.legalMoves(state)[0];
    await ask(state.turn === a.seat ? host : friend, 'multi_make_move', { roomId: a.roomId, move: E.moveText(move) });
    state = E.playMove(state, move).state;
  }
  const bot = await got(host, 'multi_state', (m) => m.actor === 'bot');
  check(E.findMove(state, bot.move.text) !== null, '...and it plays a legal move by itself');
  for (const s of [host, friend]) await ask(s, 'multi_resign', { roomId: a.roomId });
  same((await got(host, 'multi_game_over')).winners, [bot.move.seat], 'when both friends have resigned the bot is the last one standing');

  const last = (await create(host)).room;
  await ask(friend, 'multi_room_join', { code: last.code });
  await close(host);
  same(await got(friend, 'multi_room_closed'), { reason: 'hostLeft' }, 'the host leaving closes the room');
  await close(friend, third, fourth, guest);
}

console.log('\n=== 4. Exclusive with every other variant and family ===');
{
  const [a, b, a2] = [await connect('acc'), await connect(), await connect('acc')];
  const OTHERS = [undefined, null, '', 'ffa', 'giveaway', 'chaturaji', 'bughouse', 'chess960', 'classic', 'capablanca', 'THREEPLAYER', 'threePlayer ', 3, {}, ['threePlayer']];
  for (const variant of OTHERS) {
    assert.deepEqual(await ask(b, 'multi_join_queue', { variant, timeControl: TC }), { ok: false, error: 'Unknown game mode.' }, String(variant));
    assert.deepEqual(await ask(a, 'multi_room_create', { variant, timeControl: TC }), { ok: false, error: 'Unknown game mode.' }, String(variant));
  }
  check(true, `the queue and the friend rooms take threePlayer and nothing else (${OTHERS.length} others, none included)`);
  same((await ask(b, 'four_join_queue', { variant: 'threePlayer', timeControl: TC })).error, 'Unknown game mode.', 'the 4-seat queue does not know threePlayer');
  same((await ask(a, 'four_room_create', { variant: 'threePlayer', timeControl: TC })).error, 'Unknown game mode.', '...nor do its friend rooms');
  const { room } = await ask(a, 'multi_room_create', { variant: 'threePlayer', timeControl: TC });
  const c = await connect('other');
  check(!(await ask(c, 'four_room_join', { code: room.code })).ok && !(await ask(c, 'bug_room_join', { code: room.code })).ok, 'a code of this family opens no room of another');
  same((await ask(a2, 'four_join_queue', { variant: 'ffa', timeControl: TC })).error, SEARCHING, 'the account\'s other device is refused by the 4-seat queue while it holds a friend room here');
  await ask(a, 'multi_room_leave', {});

  await join(a);
  for (const [event, payload] of [
    ['four_join_queue', { variant: 'ffa', timeControl: TC }],
    ['bug_join_queue', { timeControl: { initialMs: 180_000, incrementMs: 0 } }],
    ['join_queue', { timeControl: TC }],
  ]) {
    assert.equal((await ask(a, event, payload)).error, IN_QUEUE, event);
    assert.equal((await ask(a2, event, payload)).error, SEARCHING, event);
  }
  check(true, 'who waits here waits in no other queue (4-seat, Bughouse, 2-player), from this socket or from another device');
  same((await join(a2)).error, SEARCHING, 'one account does not fill two seats');
  await ask(a, 'multi_leave_queue', {});
  await ask(b, 'four_join_queue', { variant: 'ffa', timeControl: TC });
  same((await join(b)).error, IN_QUEUE, '...and the other way round');
  await ask(b, 'four_leave_queue', {});

  const [d, e] = await guests(2);
  for (const s of [a, d, e]) await join(s);
  const { roomId, playerToken } = await got(a, 'multi_match_found');
  same([(await join(a2)).error, (await ask(a2, 'four_join_queue', { variant: 'ffa', timeControl: TC })).error], [PLAYING, PLAYING], 'an account in a game here is playing, for every family');
  same((await join(a)).error, 'You are already in a game.', 'a seated socket does not queue');
  await join(b);
  check((await ask(b, 'multi_rejoin', { roomId, playerToken })).ok && !multi.matchmaker.isQueued(b.id), 'a waiting socket that takes a seat back leaves the queue');
  await got(a, 'multi_seat_taken_over');

  // --- 5. hostile input, on the live game ---
  const before = multi.rooms.rooms.get(roomId);
  const fingerprint = () => JSON.stringify([before.seq, E.serializePosition(before.state)]);
  const was = fingerprint();
  const junk = [undefined, null, 0, 'x', [], {}, { roomId }, { roomId, move: 5 }, { roomId, move: '0e2-0e9' }, { roomId, move: 'x'.repeat(100_000) }, { roomId: 'y'.repeat(1000), move: '0e2-0e4' }, { roomId: {}, playerToken: [] }, { code: {} }, { variant: 'threePlayer', timeControl: { initialSeconds: 7, incrementSeconds: 1e9 } }, { variant: 'threePlayer', timeControl: TC, timeControlLabel: 'L'.repeat(41) }];
  const stranger = await connect('stranger');
  let answers = 0;
  for (const event of MULTI_CLIENT_EVENT_NAMES) {
    for (const payload of junk) {
      const answer = await ask(stranger, event, payload);
      assert.equal(typeof answer.ok, 'boolean', event);
      assert.ok(answer.ok || !/went wrong/.test(answer.error), `${event} ${JSON.stringify(payload)?.slice(0, 60)} is refused by a rule, not by a crash`);
      answers++;
    }
    stranger.emit(event); // no payload, no ack
    stranger.emit(event, { roomId }, 'not an ack');
  }
  await ask(stranger, 'multi_list_active_games', {}); // (answered after everything above)
  check(answers === MULTI_CLIENT_EVENT_NAMES.length * junk.length && fingerprint() === was && unhandled.length === 0, `${answers} junk payloads over all 13 events: each refused in words, the game untouched, no unhandled rejection`);
  check(count(stranger, 'multi_state') === 0, 'a stranger received nothing of the game');
  await close(a, b, a2, c, d, e, stranger);
}

console.log('\n=== 6. The wiring ===');
{
  const read = (p) => fs.readFileSync(new URL(p, import.meta.url), 'utf8').split('\r\n').join('\n');
  const handlers = read('../src/game/multiSeatHandlers.ts');
  const listens = (handlers.match(/listen\(socket, '(multi_[a-z_]+)'/g) ?? []).map((l) => l.slice(16, -1));
  same(listens.sort(), [...MULTI_CLIENT_EVENT_NAMES].sort(), 'the handlers listen to exactly the 13 events of the contract');
  same((handlers.match(/socket\.on\(/g) ?? []).length, 1, 'socket.on is used for disconnect only: nothing goes round the safe wrapper');
  check(/\nregisterMultiSeatHandlers\(io\);\n/.test(read('../src/index.ts')), 'index.ts registers the family, with no test dependency');
  check(!/multi_|multiSeat|threePlayer/i.test(read('../src/game/socketHandlers.ts') + read('../src/game/variantFlags.ts') + read('../src/game/types.ts')), 'the 2-player code does not know the variant');
  const rooms = read('../src/game/multiSeatRooms.ts');
  const assigned = (rooms.match(/room\.(state|clocksMs|turnStartedAt) = |room\.seq\+\+/g) ?? []).length;
  same([assigned, /prisma/.test(rooms)], [4, false], 'one funnel: state, clocks, turn start and seq are assigned once each (commit); nothing is written to the database');
}

clients.forEach((s) => s.disconnect());
await new Promise((resolve) => server.close(resolve));
console.log(`\nAll ${passed} checks passed.`);
process.exit(0);
