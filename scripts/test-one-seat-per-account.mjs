#!/usr/bin/env node
/**
 * Command #70: ONE ACCOUNT, ONE SEAT (src/game/accountSeats.ts), over REAL sockets: one in-process socket.io server with the three families registered
 * (2-player, 4-seat, Crazy Bughouse), every account connected TWICE with the SAME token (a phone and a browser).
 *
 *   1. 2-player queue: the second socket of a searching account is refused (in every family), the account is never matched against itself, and once it plays
 *      a game the other socket is told it is PLAYING (2-player, 4-seat and Bughouse queues alike); the room holds that userId once.
 *   2. Own challenge: the same account cannot accept its own challenge from another device; a pending challenge counts as a search; cancelling it frees the account.
 *   3. 4-seat queue: the second socket is refused while searching and after the game started; the 4-seat room holds that userId once.
 *   4. Bughouse queue: the same, the match holds that userId once (the bug reproduced on a phone + a browser).
 *   5. Friend rooms (4-seat and Bughouse): the second socket cannot join the account's own room or make another one; leaving frees the account.
 *   6. Guests (no token) keep the per-socket rule: two guest sockets still match each other.
 *   7. The 2-player Matchmaker never pairs two entries of one account (in-process: the last line behind the handler's refusal).
 *
 * The userIds are made up: no account is registered, so none is left behind (the one resigned game's save is refused by the database's foreign key and logged - nothing is written). Waits end on events; no wall-clock assertion.
 * The sentences are LITERALS (the app shows them as they are; its own test pins the same text).
 */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { Server as SocketIOServer } from 'socket.io';
import { io as connectClient } from 'socket.io-client';

// test-only secret for THIS process's tokens when the environment has none (CI sets its own; nothing here is a deployed secret)
process.env.JWT_SECRET ??= 'one-seat-per-account-test-secret';
const { signToken } = await import('../src/lib/jwt.ts');
const { registerSocketHandlers } = await import('../src/game/socketHandlers.ts');
const { registerFourPlayerHandlers } = await import('../src/game/fourPlayerHandlers.ts');
const { registerBughouseHandlers } = await import('../src/game/bughouseHandlers.ts');
const { Matchmaker } = await import('../src/game/matchmaking.ts');

const SEARCHING = 'This account is already searching or playing on another device.';
const PLAYING = 'This account is already playing a game on another device. Rejoin that game or finish it first.';
const OWN_CHALLENGE = "You can't join your own challenge.";

let passed = 0;
function check(condition, message) {
  assert.ok(condition, message);
  passed++;
  console.log(`  ok  ${message}`);
}

// a long fill wait: a lone human is never topped up with bots while a check runs (the games below start with four humans)
const LONG_FILL_MS = 600_000;
const httpServer = createServer();
const server = new SocketIOServer(httpServer, { cors: { origin: '*' } });
registerSocketHandlers(server);
const four = registerFourPlayerHandlers(server, { resolveName: async () => 'Player', matchmakerOptions: { fillWaitMs: LONG_FILL_MS } });
const bug = registerBughouseHandlers(server, { resolveName: async () => 'Player', matchmakerOptions: { fillWaitMs: LONG_FILL_MS } });
await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
const URL = `http://127.0.0.1:${httpServer.address().port}`;
const clients = [];
const FAIL_AFTER_MS = 15_000;

function connect(name, userId = null) {
  return new Promise((resolve, reject) => {
    const socket = connectClient(URL, { transports: ['websocket'], reconnection: false, ...(userId ? { auth: { token: signToken({ userId }) } } : {}) });
    const timer = setTimeout(() => reject(new Error(`${name}: connect timed out`)), FAIL_AFTER_MS);
    socket.inbox = [];
    socket.onAny((event) => socket.inbox.push(event));
    socket.on('connect', () => {
      clearTimeout(timer);
      clients.push(socket);
      resolve(socket);
    });
    socket.on('connect_error', reject);
  });
}
const ask = (socket, event, payload) =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${event}: no answer`)), FAIL_AFTER_MS);
    socket.emit(event, payload, (answer) => {
      clearTimeout(timer);
      resolve(answer);
    });
  });
const waitFor = (socket, event) =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${event}: never arrived`)), FAIL_AFTER_MS);
    socket.once(event, (payload) => {
      clearTimeout(timer);
      resolve(payload);
    });
  });
const refusedWith = (reply, sentence) => reply && reply.ok === false && reply.error === sentence;

const TC2 = { initialSeconds: 300, incrementSeconds: 0 };
const TC4 = { initialSeconds: 300, incrementSeconds: 0 };
const TCB = { initialMs: 180_000, incrementMs: 0 };

// the room managers' internals, read only to count: the most seats ONE live room gives `userId`
const maxSeatsPerRoom = (rooms, userId) => Math.max(0, ...[...rooms.values()].map((room) => room.seats.filter((s) => s.userId === userId).length));

console.log('\n=== 1. 2-player queue: two sockets, one token ===');
{
  const U = 'user-two-player';
  const [u1, u2, g] = [await connect('u1', U), await connect('u2', U), await connect('g')];
  check((await ask(u1, 'join_queue', { timeControl: TC2 })).ok === true, 'the first socket of the account queues');
  check(refusedWith(await ask(u2, 'join_queue', { timeControl: TC2 }), SEARCHING), 'the second socket of the SAME account is refused in the 2-player queue (it would have played itself)');
  check(refusedWith(await ask(u2, 'four_join_queue', { timeControl: TC4, variant: 'ffa' }), SEARCHING), '...and in the 4-seat queue');
  check(refusedWith(await ask(u2, 'bug_join_queue', { timeControl: TCB }), SEARCHING), '...and in the Bughouse queue');
  check(refusedWith(await ask(u2, 'create_challenge', { timeControl: TC2 }), SEARCHING), '...and it cannot make a challenge either');
  check(!u2.inbox.includes('match_found'), 'the second socket got no match');
  const f1 = waitFor(u1, 'match_found');
  const fg = waitFor(g, 'match_found');
  check((await ask(g, 'join_queue', { timeControl: TC2 })).ok === true, 'a guest queues for the same control');
  const [m1, mg] = await Promise.all([f1, fg]);
  check(m1.roomId === mg.roomId, 'the account is matched with the guest, not with itself');
  check(m1.opponent.userId === null && mg.opponent.userId === U, 'the 2-player room holds the account ONCE (its opponent is the guest)');
  check(refusedWith(await ask(u2, 'join_queue', { timeControl: TC2 }), PLAYING), 'while the game runs, the other socket is told the account is PLAYING (2-player queue)');
  check(refusedWith(await ask(u2, 'four_join_queue', { timeControl: TC4, variant: 'ffa' }), PLAYING), '...(4-seat queue)');
  check(refusedWith(await ask(u2, 'bug_join_queue', { timeControl: TCB }), PLAYING), '...(Bughouse queue)');
  check(!u2.inbox.includes('match_found'), 'the second socket never got a match');
  check((await ask(u1, 'resign', { roomId: m1.roomId })).ok === true, 'the account resigns its game');
  check((await ask(u2, 'join_queue', { timeControl: TC2 })).ok === true, 'a finished game frees the account: the other device may now search');
  for (const s of [u1, u2, g]) s.disconnect();
}

console.log('\n=== 2. Own challenge from another device ===');
{
  const V = 'user-challenge';
  const [v1, v2, g] = [await connect('v1', V), await connect('v2', V), await connect('g2')];
  const created = await ask(v1, 'create_challenge', { timeControl: TC2 });
  check(created.ok === true && typeof created.code === 'string', 'the account makes a challenge on one device');
  check(refusedWith(await ask(v2, 'join_challenge', { code: created.code }), OWN_CHALLENGE), 'its other device cannot accept it (same account = own challenge)');
  check(refusedWith(await ask(v2, 'join_queue', { timeControl: TC2 }), SEARCHING), 'a pending challenge counts as a search for the other device');
  check(refusedWith(await ask(v2, 'create_challenge', { timeControl: TC2 }), SEARCHING), '...and it cannot make a second challenge');
  check((await ask(v1, 'cancel_challenge', { code: created.code })).ok === true, 'the challenge is cancelled');
  check((await ask(v2, 'join_queue', { timeControl: TC2 })).ok === true, 'a cancelled challenge frees the account');
  check((await ask(v2, 'leave_queue', {})).ok === true, 'the other device leaves the queue');
  const again = await ask(v1, 'create_challenge', { timeControl: TC2 });
  const fv = waitFor(v1, 'match_found');
  const fg = waitFor(g, 'match_found');
  check((await ask(g, 'join_challenge', { code: again.code })).ok === true, 'someone else may accept the challenge');
  const [mv, mg] = await Promise.all([fv, fg]);
  check(mv.roomId === mg.roomId && !v2.inbox.includes('match_found'), 'the challenge game seats the account once');
  for (const s of [v1, v2, g]) s.disconnect();
}

console.log('\n=== 3. 4-seat queue ===');
{
  const W = 'user-four';
  const [w1, w2] = [await connect('w1', W), await connect('w2', W)];
  const guests = await Promise.all([0, 1, 2].map((i) => connect(`fg${i}`)));
  check((await ask(w1, 'four_join_queue', { timeControl: TC4, variant: 'ffa' })).ok === true, 'the first socket of the account queues for 4 Player');
  check(refusedWith(await ask(w2, 'four_join_queue', { timeControl: TC4, variant: 'ffa' }), SEARCHING), 'the second socket of the SAME account is refused (it would have taken a second seat)');
  check(refusedWith(await ask(w2, 'join_queue', { timeControl: TC2 }), SEARCHING), '...and in the 2-player queue');
  check(refusedWith(await ask(w2, 'bug_join_queue', { timeControl: TCB }), SEARCHING), '...and in the Bughouse queue');
  const found = [w1, ...guests].map((p) => waitFor(p, 'four_match_found'));
  for (const p of guests) assert.ok((await ask(p, 'four_join_queue', { timeControl: TC4, variant: 'ffa' })).ok);
  const matches = await Promise.all(found);
  check(matches.every((m) => m.roomId === matches[0].roomId), 'the account and three guests start one 4-seat game');
  check(maxSeatsPerRoom(four.rooms['rooms'], W) === 1, 'the 4-seat room holds the account ONCE');
  check(!w2.inbox.includes('four_match_found'), 'the second socket got no seat');
  check(refusedWith(await ask(w2, 'four_join_queue', { timeControl: TC4, variant: 'ffa' }), PLAYING), 'while it plays, the other socket is told the account is PLAYING');
  check(refusedWith(await ask(w2, 'join_queue', { timeControl: TC2 }), PLAYING), '...also in the 2-player queue');
  for (const s of [w1, w2, ...guests]) s.disconnect();
}

console.log('\n=== 4. Crazy Bughouse queue (the bug found on a phone + a browser) ===');
{
  const X = 'user-bughouse';
  const [x1, x2] = [await connect('x1', X), await connect('x2', X)];
  const guests = await Promise.all([0, 1, 2].map((i) => connect(`bg${i}`)));
  check((await ask(x1, 'bug_join_queue', { timeControl: TCB })).ok === true, 'the first socket of the account queues for Crazy Bughouse');
  check(refusedWith(await ask(x2, 'bug_join_queue', { timeControl: TCB }), SEARCHING), 'the second socket of the SAME account is refused');
  check(refusedWith(await ask(x2, 'four_join_queue', { timeControl: TC4, variant: 'ffa' }), SEARCHING), '...and in the 4-seat queue');
  check(bug.matchmaker.size() === 1, 'one human waits in the Bughouse queue, not two');
  const found = [x1, ...guests].map((p) => waitFor(p, 'bug_match_found'));
  for (const p of guests) assert.ok((await ask(p, 'bug_join_queue', { timeControl: TCB })).ok);
  const matches = await Promise.all(found);
  check(matches.every((m) => m.roomId === matches[0].roomId), 'the account and three guests start one match');
  check(maxSeatsPerRoom(bug.rooms['rooms'], X) === 1, 'the Bughouse match holds the account ONCE');
  check(!x2.inbox.includes('bug_match_found'), 'the second socket got no seat');
  check(refusedWith(await ask(x2, 'bug_join_queue', { timeControl: TCB }), PLAYING), 'while it plays, the other socket is told the account is PLAYING');
  for (const s of [x1, x2, ...guests]) s.disconnect();
}

console.log('\n=== 5. Friend rooms (4-seat and Bughouse) ===');
{
  const Y = 'user-four-room';
  const [y1, y2] = [await connect('y1', Y), await connect('y2', Y)];
  const created = await ask(y1, 'four_room_create', { variant: 'ffa', timeControl: TC4 });
  check(created.ok === true, 'the account opens a 4-seat friend room');
  check(refusedWith(await ask(y2, 'four_room_join', { code: created.room.code }), SEARCHING), 'its other device cannot join its own room');
  check(refusedWith(await ask(y2, 'four_room_create', { variant: 'ffa', timeControl: TC4 }), SEARCHING), '...nor open a second one');
  check(refusedWith(await ask(y2, 'bug_room_create', { timeControl: TCB }), SEARCHING), '...nor a Bughouse room');
  check(refusedWith(await ask(y2, 'join_queue', { timeControl: TC2 }), SEARCHING), '...nor search in the 2-player queue');
  check((await ask(y1, 'four_room_leave', {})).ok === true, 'the room is closed by its host');
  check((await ask(y2, 'four_room_create', { variant: 'ffa', timeControl: TC4 })).ok === true, 'leaving frees the account: the other device opens a room');
  for (const s of [y1, y2]) s.disconnect();

  const Z = 'user-bug-room';
  const [z1, z2] = [await connect('z1', Z), await connect('z2', Z)];
  const room = await ask(z1, 'bug_room_create', { timeControl: TCB });
  check(room.ok === true, 'the account opens a Bughouse friend room');
  check(refusedWith(await ask(z2, 'bug_room_join', { code: room.room.code }), SEARCHING), 'its other device cannot join its own room (it would be its own partner)');
  check(refusedWith(await ask(z2, 'four_room_create', { variant: 'ffa', timeControl: TC4 }), SEARCHING), '...nor open a 4-seat room');
  check(refusedWith(await ask(z2, 'bug_join_queue', { timeControl: TCB }), SEARCHING), '...nor search in the Bughouse queue');
  for (const s of [z1, z2]) s.disconnect();
}

console.log('\n=== 6. Guests keep the per-socket rule ===');
{
  const [a, b] = [await connect('ga'), await connect('gb')];
  const fa = waitFor(a, 'match_found');
  const fb = waitFor(b, 'match_found');
  check((await ask(a, 'join_queue', { timeControl: TC2 })).ok === true && (await ask(b, 'join_queue', { timeControl: TC2 })).ok === true, 'two guest sockets both queue');
  const [ma, mb] = await Promise.all([fa, fb]);
  check(ma.roomId === mb.roomId, 'two guests still match each other');
  for (const s of [a, b]) s.disconnect();
}

console.log('\n=== 7. The 2-player Matchmaker never pairs one account with itself ===');
{
  const mm = new Matchmaker();
  const base = { timeControl: TC2, isChess960: false, isKingOfTheHill: false, isThreeCheck: false, isSetupChess: false, isFogOfWar: false, isGiveaway: false, isAtomic: false, isDuckChess: false, isSpellChess: false, isHorde: false, isRacingKings: false, isTorpedo: false, isKnightmate: false, isCrazyhouse: false, queuedAt: 0 };
  check(mm.join({ ...base, socketId: 's1', userId: 'same' }) === null, 'the first entry waits');
  check(mm.join({ ...base, socketId: 's2', userId: 'same' }) === null && mm.size() === 2, 'a second entry of the SAME account is not paired with the first');
  check(mm.holdsAccount('same', 's1') === true && mm.holdsAccount('same', 'elsewhere') === true, 'holdsAccount sees the account from another socket');
  const solo = new Matchmaker();
  solo.join({ ...base, socketId: 'only', userId: 'one' });
  check(solo.holdsAccount('one', 'only') === false, "holdsAccount ignores the caller's own socket");
  check(mm.join({ ...base, socketId: 's3', userId: null })?.socketId === 's1', 'a guest is paired with the first waiting entry');
}

for (const socket of clients) socket.disconnect();
server.close();
httpServer.close();
console.log(`\nAll ${passed} one-seat-per-account checks passed.`);
process.exit(0);
