/**
 * 5 and 6 Player Chess ONLINE over REAL sockets (command #97): one in-process socket.io server on a free port with ALL the families registered, as index.ts does.
 *
 *   npm run test:multiseatFiveSixHandlers        (tsx; no other server, no database: the username lookup is stubbed)
 *
 * The twin of test-multiseat-handlers.mjs for what a number of seats could break: the queue of five and of six; a game that every player and a spectator see alike, with a drop, a rejoin and a resign sent
 * twice; friend rooms full of friends and with bots; the three games never mix with each other or with another family. Waits end on events; the user ids are made up, so no account is registered.
 */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { Server as SocketIOServer } from 'socket.io';
import { io as connectClient } from 'socket.io-client';

process.env.JWT_SECRET ??= 'multiseat-handler-test-secret'; // test-only, for this process's own tokens
const { signToken } = await import('../src/lib/jwt.ts');
const { registerSocketHandlers } = await import('../src/game/socketHandlers.ts');
const { registerFourPlayerHandlers } = await import('../src/game/fourPlayerHandlers.ts');
const { registerBughouseHandlers } = await import('../src/game/bughouseHandlers.ts');
const { registerMultiSeatHandlers } = await import('../src/game/multiSeatHandlers.ts');
const E = await import('../src/game/multiSeat/index.ts');

const NOT_FOUND = 'That code was not found or has expired.';
const IN_QUEUE = 'You are already in a queue.';
const TC = { initialSeconds: 600, incrementSeconds: 0 };
const range = (n) => Array.from({ length: n }, (_, i) => i);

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
const close = async (...sockets) => {
  const gone = sockets.map((s) => new Promise((resolve) => server.sockets.sockets.get(s.id)?.once('disconnect', resolve) ?? resolve()));
  sockets.forEach((s) => s.disconnect());
  await Promise.all(gone);
};

for (const [variant, seats] of [['fivePlayer', 5], ['sixPlayer', 6]]) {
  const all = range(seats);
  const join = (socket) => ask(socket, 'multi_join_queue', { variant, timeControl: TC });

  console.log(`\n=== ${seats} Player Chess: the queue and a game ===`);
  {
    const names = all.map((i) => `${variant}-${i}`);
    const players = await Promise.all(names.map(connect));
    for (const p of players.slice(0, -1)) assert.deepEqual(await join(p), { ok: true });
    same([await got(players[0], 'multi_queue_update', (u) => u.queued === seats - 1), multi.matchmaker.size(), multi.rooms.rooms.size], [{ queued: seats - 1, needed: seats }, seats - 1, 0], `${seats - 1} waiting players are told "${seats - 1} of ${seats}" and no game begins`);
    await join(players.at(-1));
    const found = await Promise.all(players.map((p) => got(p, 'multi_match_found')));
    const { roomId } = found[0];
    same([new Set(found.map((f) => f.roomId)).size, found.map((f) => f.seat).sort(), found[0].variant, found[0].clocksMs.length], [1, all, variant, seats], 'the last one starts it: one room, a seat for everybody');
    same(found[0].seats.map((s) => s.name).sort(), names.map((name) => `name-of-${name}`), 'the seats carry the usernames');
    const bySeat = found.map((f, i) => ({ seat: f.seat, socket: players[i], token: f.playerToken, user: names[i] })).sort((a, b) => a.seat - b.seat);
    const watcher = await connect();
    same((await ask(watcher, 'multi_list_active_games', {})).games.map((g) => [g.roomId, g.variant, g.seats.length]), [[roomId, variant, seats]], 'the game is listed for spectators');
    check((await ask(watcher, 'multi_spectate_game', { roomId })).state.position === found[0].position, '...and can be watched');

    let state = E.startGame(seats);
    for (let ply = 1; ply <= 2 * seats; ply++) {
      const legal = E.legalMoves(state);
      const move = legal[(ply * 7) % legal.length];
      assert.deepEqual(await ask(bySeat[state.turn].socket, 'multi_make_move', { roomId, move: E.moveText(move) }), { ok: true, seq: ply });
      state = E.playMove(state, move).state;
      const seen = await Promise.all([...players, watcher].map((s) => got(s, 'multi_state', (m) => m.seq === ply)));
      for (const s of seen) assert.deepEqual([s, s.position], [seen[0], E.serializePosition(state)]);
      if (ply > 1) continue;
      // command #97d (see test-multiseat-handlers.mjs): the next player missed the first move, reads the room on the same connection and plays on
      const read = await ask(bySeat[1].socket, 'multi_rejoin', { roomId, playerToken: bySeat[1].token });
      same([read.ok, read.state.seat, read.state.seq, read.state.position], [true, 1, 1, E.serializePosition(state)], 'a seated player reads the room on the same connection and finds the first move');
    }
    check(true, `two rounds: ${seats} players and the spectator hold the identical snapshot at every seq`);

    const away = bySeat[seats - 1];
    await close(away.socket);
    const update = await got(bySeat[0].socket, 'multi_seat_update', (u) => !u.seats[seats - 1].connected);
    check(update.seats.length === seats && update.seats[seats - 1].graceMsLeft > 0, 'a dropped player is shown as away, with the time left');
    const again = await connect(away.user);
    const rejoined = await ask(again, 'multi_rejoin', { roomId, playerToken: away.token });
    same([rejoined.ok, rejoined.state.seat, rejoined.state.seq, rejoined.state.position], [true, seats - 1, 2 * seats, E.serializePosition(state)], 'the rejoin answers with the seat and the position');
    same([await ask(again, 'multi_resign', { roomId }), await ask(again, 'multi_resign', { roomId })], [{ ok: true }, { ok: true }], 'a resign sent twice is ok twice');
    for (let seat = seats - 2; seat > 0; seat--) await ask(bySeat[seat].socket, 'multi_resign', { roomId });
    const over = await got(watcher, 'multi_game_over');
    same([over.reason, over.winners, over.places], ['lastStanding', [0], all.map((seat) => seat + 1)], '...and counted once: the game ends when one player is left, with the places of all');
    same((await ask(again, 'multi_rejoin', { roomId, playerToken: away.token })).finished, true, 'a rejoin after the end gets the result');
    await close(...players.filter((p) => p.connected), again, watcher);
  }

  console.log(`\n=== ${seats} Player Chess: friend rooms ===`);
  {
    const [host, ...friends] = await Promise.all(range(seats + 1).map((i) => connect(`${variant}-friend-${i}`)));
    const tooMany = friends.pop();
    const create = () => ask(host, 'multi_room_create', { variant, timeControl: TC });
    const { room } = await create();
    same([room.variant, room.maxMembers, room.members.length, room.youAre], [variant, seats, 1, 'host'], `the host opens a room of ${seats}`);
    same((await ask(host, 'multi_room_start', {})).error, 'Wait for a friend to join first.', 'a host alone cannot start');
    for (const friend of friends) assert.ok((await ask(friend, 'multi_room_join', { code: room.code })).ok);
    same((await got(host, 'multi_room_update', (r) => r.members.length === seats)).maxMembers, seats, `${seats - 1} friends enter with the code`);
    same((await ask(tooMany, 'multi_room_join', { code: room.code })).error, NOT_FOUND, '...and one more finds no room');
    same(await ask(host, 'multi_room_start', {}), { ok: true, outcome: 'started' }, 'the host starts');
    const found = await Promise.all([host, ...friends].map((s) => got(s, 'multi_match_found')));
    same([new Set(found.map((f) => f.roomId)).size, found.map((f) => f.seat).sort(), found[0].seats.filter((s) => s.kind === 'bot').length], [1, all, 0], 'one game, a seat for each, no bot');
    for (const s of friends) await ask(s, 'multi_resign', { roomId: found[0].roomId });
    await got(host, 'multi_game_over');

    [host, ...friends].forEach((s) => (s.inbox.length = 0));
    const [friend] = friends;
    const second = (await create()).room;
    await ask(friend, 'multi_room_join', { code: second.code });
    await ask(host, 'multi_room_start', {});
    const [a, b] = await Promise.all([host, friend].map((s) => got(s, 'multi_match_found')));
    const bots = a.seats.filter((s) => s.kind === 'bot');
    same(bots.map((s) => [s.name, s.elo, s.connected]), range(seats - 2).map(() => ['Bot (Amateur)', 1200, true]), `two friends: ${seats - 2} bots of 1200 take the empty seats`);
    // one round: the two humans play their first legal move, the bots answer by themselves
    let state = E.startGame(seats);
    for (let ply = 1; ply <= seats; ply++) {
      if (state.turn === a.seat || state.turn === b.seat) await ask(state.turn === a.seat ? host : friend, 'multi_make_move', { roomId: a.roomId, move: E.moveText(E.legalMoves(state)[0]) });
      const said = await got(host, 'multi_state', (m) => m.seq === ply);
      const move = E.findMove(state, said.move.text);
      assert.ok(move, `${said.move.text} is legal`);
      state = E.playMove(state, move).state;
      assert.equal(said.position, E.serializePosition(state));
    }
    same(host.inbox.filter((m) => m.event === 'multi_state' && m.payload.actor === 'bot').length, seats - 2, 'a whole round: every bot has played one legal move by itself');
    await ask(host, 'multi_resign', { roomId: a.roomId });
    check(multi.rooms.rooms.has(a.roomId), 'one of the two humans resigns: the game goes on');
    await ask(friend, 'multi_resign', { roomId: a.roomId });
    const over = await got(host, 'multi_game_over');
    same([over.reason, over.winners, multi.rooms.rooms.has(a.roomId)], ['onlyBots', bots.map((s) => s.seat), false], 'the other one resigns too: only bots are left, the game is over at once and they share first place');
    await close(host, ...friends, tooMany);
  }
}

console.log('\n=== Exclusive ===');
{
  const GAMES = ['threePlayer', 'fivePlayer', 'sixPlayer'];
  const [a, b] = [await connect('alone'), await connect()];
  for (const variant of GAMES) {
    assert.equal((await ask(b, 'four_join_queue', { variant, timeControl: TC })).error, 'Unknown game mode.', variant);
    assert.equal((await ask(a, 'four_room_create', { variant, timeControl: TC })).error, 'Unknown game mode.', variant);
  }
  check(true, 'the 4-seat queue and its friend rooms know none of the three games');
  for (const variant of ['ffa', 'giveaway', 'chaturaji', 'bughouse', 'classic', 'fourPlayer', 'FIVEPLAYER', 'sixPlayer ', 5, 6, ['fivePlayer'], { variant: 'sixPlayer' }]) {
    assert.deepEqual(await ask(b, 'multi_join_queue', { variant, timeControl: TC }), { ok: false, error: 'Unknown game mode.' }, String(variant));
  }
  check(true, 'nothing else is one of them');
  const waiting = await Promise.all(range(6).map((i) => connect(`mixed-${i}`)));
  for (const [i, socket] of waiting.entries()) assert.ok((await ask(socket, 'multi_join_queue', { variant: GAMES[i % 3], timeControl: TC })).ok);
  same([multi.matchmaker.size(), multi.rooms.rooms.size], [6, 0], 'six people who wait for three different games of one control start none');
  same((await ask(waiting[0], 'multi_join_queue', { variant: 'sixPlayer', timeControl: TC })).error, IN_QUEUE, 'one socket waits for one of the three games only');
  const { room } = await ask(a, 'multi_room_create', { variant: 'sixPlayer', timeControl: TC });
  const c = await connect('other');
  check(!(await ask(c, 'four_room_join', { code: room.code })).ok && !(await ask(c, 'bug_room_join', { code: room.code })).ok, 'a code of this family opens no room of another');
  same([(await ask(c, 'multi_room_join', { code: room.code })).room.variant, (await ask(a, 'multi_room_create', { variant: 'fivePlayer', timeControl: TC })).ok], ['sixPlayer', false], 'the code opens the game it was made for, and its host has no second room');
  await close(a, b, c, ...waiting);
  check(multi.matchmaker.size() === 0, 'everybody gone: nobody waits');
}

clients.forEach((s) => s.disconnect());
await new Promise((resolve) => server.close(resolve));
console.log(`\nAll ${passed} checks passed.`);
process.exit(0);
