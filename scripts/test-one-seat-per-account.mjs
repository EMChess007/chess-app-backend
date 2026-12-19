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

// (command #70b) The app gives a seat up on a DECISION with each family's resign (app src/logic/leaveSeat.ts): the 2-player "‹ Menu" out of a live game emits `resign`
// and disconnects once the server ANSWERED (bounded, LEAVE_RESIGN_WAIT_MS 3000), so this section does exactly that. (The first version emitted and disconnected at
// once: this section found the game never ended - the socket.io server dispatches an event on the next tick and drops it once the socket's disconnect is read.)
// 4-seat and Bughouse give a seat up with their Resign. A disconnect alone is NOT a decision: the seat is kept (the same account is still refused elsewhere) and the
// rejoin with its token still works.
const leaveThenDisconnect = (socket, event, roomId) =>
  new Promise((resolve) => {
    const done = () => {
      socket.disconnect();
      resolve();
    };
    const timer = setTimeout(done, 3000);
    socket.emit(event, { roomId }, () => {
      clearTimeout(timer);
      done();
    });
  });
const settle = async (test) => {
  for (let i = 0; i < 100 && !test(); i++) await new Promise((r) => setTimeout(r, 20));
};
const startFour = async (account) => {
  const guests = await Promise.all([0, 1, 2].map((i) => connect(`lg${i}`)));
  const found = [account, ...guests].map((p) => waitFor(p, 'four_match_found'));
  assert.ok((await ask(account, 'four_join_queue', { timeControl: TC4, variant: 'ffa' })).ok);
  for (const p of guests) assert.ok((await ask(p, 'four_join_queue', { timeControl: TC4, variant: 'ffa' })).ok);
  return { match: (await Promise.all(found))[0], guests };
};
const startBug = async (account) => {
  const guests = await Promise.all([0, 1, 2].map((i) => connect(`lb${i}`)));
  const found = [account, ...guests].map((p) => waitFor(p, 'bug_match_found'));
  assert.ok((await ask(account, 'bug_join_queue', { timeControl: TCB })).ok);
  for (const p of guests) assert.ok((await ask(p, 'bug_join_queue', { timeControl: TCB })).ok);
  return { match: (await Promise.all(found))[0], guests };
};

console.log('\n=== 8. Leaving as a decision frees the account at once; a disconnect keeps the seat for the rejoin (command #70b) ===');
{
  // 2-player, a decision: resign then disconnect at once (the app's handleExit)
  const L = 'user-leave-two';
  const [l1, g] = [await connect('l1', L), await connect('lg')];
  const fl = waitFor(l1, 'match_found');
  const fg = waitFor(g, 'match_found');
  assert.ok((await ask(l1, 'join_queue', { timeControl: TC2 })).ok && (await ask(g, 'join_queue', { timeControl: TC2 })).ok);
  const [ml] = await Promise.all([fl, fg]);
  const over = waitFor(g, 'game_over');
  await leaveThenDisconnect(l1, 'resign', ml.roomId);
  const ended = await over;
  check(ended && ended.reason === 'resignation', `2-player: the resign of the left game ends it (the opponent is told game_over: ${ended?.reason})`);
  const l2 = await connect('l2', L);
  check((await ask(l2, 'join_queue', { timeControl: TC2 })).ok === true, '2-player: leaving as a decision frees the account AT ONCE - the same account queues again');
  check((await ask(l2, 'leave_queue', {})).ok === true, '2-player: (the new search is cancelled)');

  // 2-player, a disconnect: the seat is kept, the account still refused, the rejoin works
  const D = 'user-drop-two';
  const [d1, h] = [await connect('d1', D), await connect('dh')];
  const fd = waitFor(d1, 'match_found');
  const fh = waitFor(h, 'match_found');
  assert.ok((await ask(d1, 'join_queue', { timeControl: TC2 })).ok && (await ask(h, 'join_queue', { timeControl: TC2 })).ok);
  const [md] = await Promise.all([fd, fh]);
  d1.disconnect();
  const d2 = await connect('d2', D);
  await settle(() => true);
  check(refusedWith(await ask(d2, 'join_queue', { timeControl: TC2 }), PLAYING), '2-player: a disconnect is NOT a decision - the account is still refused (PLAYING)');
  const back = await ask(d2, 'rejoin_game', { roomId: md.roomId, playerToken: md.playerToken });
  check(back && back.ok === true, `2-player: ...and the rejoin with its token still works (${back?.error ?? 'ok'})`);
  check((await ask(d2, 'resign', { roomId: md.roomId })).ok === true && (await ask(d2, 'join_queue', { timeControl: TC2 })).ok === true, '2-player: resigning after the rejoin frees it');
  assert.ok((await ask(d2, 'leave_queue', {})).ok);
  for (const s of [g, l2, h, d2]) s.disconnect();

  // 4-seat, a decision: four_resign (a resigned seat has nothing left to play), then disconnect
  const F = 'user-leave-four';
  const f1 = await connect('f1', F);
  const { match: mf, guests: fGuests } = await startFour(f1);
  const fr = await ask(f1, 'four_resign', { roomId: mf.roomId });
  check(fr.ok === true, '4-seat: the account resigns its seat');
  f1.disconnect();
  const f2 = await connect('f2', F);
  check((await ask(f2, 'four_join_queue', { timeControl: TC4, variant: 'ffa' })).ok === true, '4-seat: giving the seat up frees the account AT ONCE (the others play on) - it queues again');
  assert.ok((await ask(f2, 'four_leave_queue', {})).ok);
  check((await ask(f2, 'join_queue', { timeControl: TC2 })).ok === true, '4-seat: ...also for a 2-player game');
  assert.ok((await ask(f2, 'leave_queue', {})).ok);

  // 4-seat, a disconnect: the seat is kept, the rejoin works
  const E = 'user-drop-four';
  const e1 = await connect('e1', E);
  const { match: me, guests: eGuests } = await startFour(e1);
  e1.disconnect();
  const e2 = await connect('e2', E);
  check(refusedWith(await ask(e2, 'four_join_queue', { timeControl: TC4, variant: 'ffa' }), PLAYING), '4-seat: a disconnect keeps the seat - the account is still refused (PLAYING)');
  const fourBack = await ask(e2, 'four_rejoin', { roomId: me.roomId, playerToken: me.playerToken });
  check(fourBack && fourBack.ok === true && fourBack.state?.seat === me.seat, `4-seat: ...and four_rejoin with its token gives the seat back (${fourBack?.error ?? 'ok'})`);
  for (const s of [f2, e2, ...fGuests, ...eGuests]) s.disconnect();

  // Bughouse, a decision: bug_resign ends the match, then disconnect
  const B = 'user-leave-bug';
  const b1 = await connect('b1', B);
  const { match: mb, guests: bGuests } = await startBug(b1);
  const br = await ask(b1, 'bug_resign', { roomId: mb.roomId });
  check(br && br.ok === true, `Bughouse: the account resigns (${br?.error ?? 'ok'})`);
  b1.disconnect();
  const b2 = await connect('b2', B);
  check((await ask(b2, 'bug_join_queue', { timeControl: TCB })).ok === true, 'Bughouse: resigning frees the account AT ONCE - it queues again');
  assert.ok((await ask(b2, 'bug_leave_queue', {})).ok);

  // Bughouse, a disconnect: the seat is kept, the rejoin works
  const C = 'user-drop-bug';
  const c1 = await connect('c1', C);
  const { match: mc, guests: cGuests } = await startBug(c1);
  c1.disconnect();
  const c2 = await connect('c2', C);
  check(refusedWith(await ask(c2, 'bug_join_queue', { timeControl: TCB }), PLAYING), 'Bughouse: a disconnect keeps the seat - the account is still refused (PLAYING)');
  const bugBack = await ask(c2, 'bug_rejoin', { roomId: mc.roomId, playerToken: mc.playerToken });
  check(bugBack && bugBack.ok === true, `Bughouse: ...and bug_rejoin with its token gives the seat back (${bugBack?.error ?? 'ok'})`);
  for (const s of [b2, c2, ...bGuests, ...cGuests]) s.disconnect();
}

// (command #70c) ONE socket - the app's singleton connection - may wait in ONE queue across the families: the account probes ignore what the caller itself holds,
// so before #70c one socket could sit in the 2-player queue AND the 4-seat / Bughouse lobby. The join is refused with the families' own "already queued" sentence.
console.log('\n=== 9. One socket, one queue across ALL families (command #70c) ===');
{
  const Q = 'user-one-socket';
  const q = await connect('q', Q);
  check((await ask(q, 'join_queue', { timeControl: TC2 })).ok === true, 'the socket waits in the 2-player queue');
  check(refusedWith(await ask(q, 'four_join_queue', { timeControl: TC4, variant: 'ffa' }), 'You are already in a queue.'), 'the SAME socket is refused in the 4-seat queue');
  check(refusedWith(await ask(q, 'bug_join_queue', { timeControl: TCB }), 'You are already in a queue.'), '...and in the Bughouse queue');
  check(four.matchmaker.size() === 0 && bug.matchmaker.size() === 0, 'neither lobby holds the socket');
  assert.ok((await ask(q, 'leave_queue', {})).ok);
  check((await ask(q, 'four_join_queue', { timeControl: TC4, variant: 'ffa' })).ok === true, 'leaving the 2-player queue frees it: the socket waits in the 4-seat lobby');
  check(refusedWith(await ask(q, 'join_queue', { timeControl: TC2 }), 'You are already in a queue.'), 'now the 2-player queue refuses the same socket');
  check(refusedWith(await ask(q, 'bug_join_queue', { timeControl: TCB }), 'You are already in a queue.'), '...and so does the Bughouse queue');
  assert.ok((await ask(q, 'four_leave_queue', {})).ok);
  check((await ask(q, 'bug_join_queue', { timeControl: TCB })).ok === true, 'the socket waits in the Bughouse lobby');
  check(refusedWith(await ask(q, 'join_queue', { timeControl: TC2 }), 'You are already in a queue.'), 'the 2-player queue refuses it');
  check(refusedWith(await ask(q, 'four_join_queue', { timeControl: TC4, variant: 'ffa' }), 'You are already in a queue.'), '...and so does the 4-seat queue');
  assert.ok((await ask(q, 'bug_leave_queue', {})).ok);
  const guest = await connect('qg');
  check((await ask(guest, 'join_queue', { timeControl: TC2 })).ok === true, 'a guest socket queues (2-player)');
  check(refusedWith(await ask(guest, 'four_join_queue', { timeControl: TC4, variant: 'ffa' }), 'You are already in a queue.'), 'the per-socket rule holds for a guest too');
  assert.ok((await ask(guest, 'leave_queue', {})).ok);
  for (const s of [q, guest]) s.disconnect();
}

// (command #70c) A RESUMED 2-player game (a new socket after a restart) is seated on the server only once its `rejoin_game` is answered: a resign sent before that is
// refused, so the app's "Resign and leave" waits for the rejoin's answer (app src/logic/leaveSeat.ts `leaveAfterRejoin`). This proves both halves over real sockets.
console.log('\n=== 10. A resumed game: resign before the rejoin is refused, after its answer it ends the game (command #70c) ===');
{
  const R = 'user-resume-leave';
  const [r1, rg] = [await connect('r1', R), await connect('rg')];
  const fr = waitFor(r1, 'match_found');
  const fg = waitFor(rg, 'match_found');
  assert.ok((await ask(r1, 'join_queue', { timeControl: TC2 })).ok && (await ask(rg, 'join_queue', { timeControl: TC2 })).ok);
  const [mr] = await Promise.all([fr, fg]);
  r1.disconnect();
  const r2 = await connect('r2', R);
  const early = await ask(r2, 'resign', { roomId: mr.roomId });
  check(early && early.ok === false, `a resign from the new socket BEFORE its rejoin is refused (${early?.error})`);
  const over = waitFor(rg, 'game_over');
  const back = await ask(r2, 'rejoin_game', { roomId: mr.roomId, playerToken: mr.playerToken });
  check(back && back.ok === true, 'the rejoin is answered');
  check((await ask(r2, 'resign', { roomId: mr.roomId })).ok === true, 'the resign sent AFTER the rejoin answer is accepted');
  check((await over)?.reason === 'resignation', 'the opponent is told the game ended by resignation');
  check((await ask(r2, 'join_queue', { timeControl: TC2 })).ok === true, 'the account is free at once');
  assert.ok((await ask(r2, 'leave_queue', {})).ok);
  for (const s of [r2, rg]) s.disconnect();
}

for (const socket of clients) socket.disconnect();
server.close();
httpServer.close();
console.log(`\nAll ${passed} one-seat-per-account checks passed.`);
process.exit(0);
