#!/usr/bin/env node
/**
 * End-to-end smoke test for the realtime multiplayer layer (matchmaking, game rooms, move
 * sync, disconnect/reconnect, clock timeout) — connects to an ALREADY RUNNING backend as two
 * plain socket.io-client "players" and exercises the real socket protocol, exactly as a mobile
 * client eventually would. No mocking: this is the actual server.
 *
 * Usage:
 *   npm run dev                          (in one terminal, from backend/)
 *   node scripts/test-multiplayer.mjs    (in another)
 *
 * BACKEND_URL env var overrides the default http://localhost:3000.
 */
import assert from 'node:assert/strict';
import { io } from 'socket.io-client';

const SERVER_URL = process.env.BACKEND_URL ?? 'http://localhost:3000';
let passedChecks = 0;

function check(condition, message) {
  assert.ok(condition, message);
  passedChecks++;
  console.log(`  ✓ ${message}`);
}

function connect(name) {
  return new Promise((resolve, reject) => {
    const socket = io(SERVER_URL, { transports: ['websocket'], reconnection: false });
    const timer = setTimeout(() => reject(new Error(`${name}: connect timed out`)), 5000);
    socket.on('connect', () => {
      clearTimeout(timer);
      console.log(`[${name}] connected (socket ${socket.id})`);
      resolve(socket);
    });
    socket.on('connect_error', (err) => {
      clearTimeout(timer);
      reject(new Error(`${name}: connect_error — ${err.message}`));
    });
  });
}

function emitAck(socket, event, payload) {
  return new Promise((resolve, reject) => {
    socket.timeout(5000).emit(event, payload, (err, response) => {
      if (err) {
        reject(new Error(`"${event}" ack never arrived (timeout)`));
        return;
      }
      resolve(response);
    });
  });
}

/**
 * Resolves with the next `event` on `socket` — and, because `socket.once` only sees events that arrive AFTER it is
 * called, THE LISTENER MUST BE ATTACHED BEFORE the emit that provokes the event.
 *
 * THE TRAP (it failed the nightly once in ~800 pairings, as 'timed out waiting for "match_found"'): the second
 * player's join_queue makes the server send the ack and match_found back to back. If both frames arrive in one network
 * read (a busy CI runner), the socket parses them in a single synchronous pass: the ack callback only QUEUES the
 * awaiting code, and match_found fires before it runs — with nobody listening yet. Writing
 * `await emitAck(join_queue); return waitFor(match_found)` is therefore a race; register the listener first.
 * (Not a server bug: the real app keeps a permanent match_found listener.)
 */
function waitFor(socket, event, timeoutMs = 8000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timed out waiting for "${event}"`)), timeoutMs);
    socket.once(event, (payload) => {
      clearTimeout(timer);
      resolve(payload);
    });
  });
}

async function testMatchmakingAndMoveSync() {
  console.log('\n=== 1. Matchmaking + move sync + server-side validation ===');
  const alice = await connect('Alice');
  const bob = await connect('Bob');

  const timeControl = { initialSeconds: 300, incrementSeconds: 0 };

  const [matchA, matchB] = await Promise.all([
    (async () => {
      const matchFound = waitFor(alice, 'match_found'); // BEFORE the emit — see waitFor's doc comment
      matchFound.catch(() => {}); // no unhandled rejection if the join fails first; the caller still sees it
      const ack = await emitAck(alice, 'join_queue', { timeControl, isChess960: false });
      check(ack.ok === true, 'Alice join_queue ack is ok');
      return matchFound;
    })(),
    (async () => {
      await new Promise((r) => setTimeout(r, 150)); // keeps the log order readable, not required for correctness
      const matchFound = waitFor(bob, 'match_found'); // BEFORE the emit — see waitFor's doc comment
      matchFound.catch(() => {}); // no unhandled rejection if the join fails first; the caller still sees it
      const ack = await emitAck(bob, 'join_queue', { timeControl, isChess960: false });
      check(ack.ok === true, 'Bob join_queue ack is ok');
      return matchFound;
    })(),
  ]);

  console.log(`[Alice] match_found: room=${matchA.roomId} color=${matchA.color}`);
  console.log(`[Bob]   match_found: room=${matchB.roomId} color=${matchB.color}`);

  check(matchA.roomId === matchB.roomId, 'both players were placed in the same room');
  check(matchA.color !== matchB.color, 'players were assigned different colors');
  check(
    matchA.fen === 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
    'starting position is the classical setup for a non-960 game'
  );
  check(matchA.whiteMs === 300_000 && matchA.blackMs === 300_000, 'both clocks start at the full 300s');

  const white = matchA.color === 'w' ? { socket: alice, match: matchA, name: 'Alice' } : { socket: bob, match: matchB, name: 'Bob' };
  const black = matchA.color === 'b' ? { socket: alice, match: matchA, name: 'Alice' } : { socket: bob, match: matchB, name: 'Bob' };
  const roomId = matchA.roomId;
  console.log(`White = ${white.name}, Black = ${black.name}`);

  // White plays e4, Black should receive it as opponent_move.
  const blackSeesE4 = waitFor(black.socket, 'opponent_move');
  const e4Ack = await emitAck(white.socket, 'make_move', { roomId, from: 'e2', to: 'e4' });
  check(e4Ack.ok === true, 'e2-e4 accepted by the server');
  const e4Seen = await blackSeesE4;
  check(e4Seen.san === 'e4', 'Black received opponent_move for e4');
  check(e4Seen.turn === 'b', "opponent_move reports it's now Black's turn");

  // Black plays e5, White should receive it.
  const whiteSeesE5 = waitFor(white.socket, 'opponent_move');
  const e5Ack = await emitAck(black.socket, 'make_move', { roomId, from: 'e7', to: 'e5' });
  check(e5Ack.ok === true, 'e7-e5 accepted by the server');
  const e5Seen = await whiteSeesE5;
  check(e5Seen.san === 'e5', 'White received opponent_move for e5');
  check(e5Seen.fen.startsWith('rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR'), 'synced FEN matches 1.e4 e5');

  // Knights out — a few more moves to prove sustained sync, not just the first exchange.
  const blackSeesNf3 = waitFor(black.socket, 'opponent_move');
  await emitAck(white.socket, 'make_move', { roomId, from: 'g1', to: 'f3' });
  check((await blackSeesNf3).san === 'Nf3', 'Black received opponent_move for Nf3');

  const whiteSeesNc6 = waitFor(white.socket, 'opponent_move');
  await emitAck(black.socket, 'make_move', { roomId, from: 'b8', to: 'c6' });
  check((await whiteSeesNc6).san === 'Nc6', 'White received opponent_move for Nc6');

  // Illegal move: pawn can't jump to e6 from e4.
  const illegalAck = await emitAck(white.socket, 'make_move', { roomId, from: 'e4', to: 'e6' });
  check(illegalAck.ok === false, 'illegal move (e4-e6) rejected by server-side chess.js validation');

  // Out-of-turn move: it's White's turn, Black tries to move anyway.
  const outOfTurnAck = await emitAck(black.socket, 'make_move', { roomId, from: 'g8', to: 'f6' });
  check(outOfTurnAck.ok === false, "move rejected when it isn't that player's turn");

  alice.disconnect();
  bob.disconnect();
}

async function testLeaveQueue() {
  console.log('\n=== 2. leave_queue actually empties the queue ===');
  const carol = await connect('Carol');
  const dave = await connect('Dave');
  const timeControl = { initialSeconds: 180, incrementSeconds: 2 };

  const joinAck = await emitAck(carol, 'join_queue', { timeControl, isChess960: false });
  check(joinAck.ok === true, 'Carol join_queue ack is ok');

  const leaveAck = await emitAck(carol, 'leave_queue', {});
  check(leaveAck.ok === true, 'Carol leave_queue ack is ok');

  // Dave joins with the same time control — if Carol were still queued, Dave would get an
  // immediate match_found. Since she left, he should just sit in the (now-empty) queue.
  let daveMatched = false;
  dave.once('match_found', () => {
    daveMatched = true;
  });
  await emitAck(dave, 'join_queue', { timeControl, isChess960: false });
  await new Promise((r) => setTimeout(r, 500));
  check(daveMatched === false, "Dave wasn't matched against a player who already left the queue");

  await emitAck(dave, 'leave_queue', {});
  carol.disconnect();
  dave.disconnect();
}

async function testDisconnectAndReconnect() {
  console.log('\n=== 3. Disconnect -> opponent notified -> rejoin resumes the seat ===');
  const eve = await connect('Eve');
  const frank = await connect('Frank');
  const timeControl = { initialSeconds: 300, incrementSeconds: 0 };

  const [matchE, matchF] = await Promise.all([
    (async () => {
      const matchFound = waitFor(eve, 'match_found'); // BEFORE the emit — see waitFor's doc comment
      matchFound.catch(() => {}); // no unhandled rejection if the join fails first; the caller still sees it
      await emitAck(eve, 'join_queue', { timeControl, isChess960: false });
      return matchFound;
    })(),
    (async () => {
      await new Promise((r) => setTimeout(r, 150));
      const matchFound = waitFor(frank, 'match_found'); // BEFORE the emit — see waitFor's doc comment
      matchFound.catch(() => {}); // no unhandled rejection if the join fails first; the caller still sees it
      await emitAck(frank, 'join_queue', { timeControl, isChess960: false });
      return matchFound;
    })(),
  ]);

  const roomId = matchE.roomId;
  const eveToken = matchE.playerToken;

  // Eve drops off the network mid-game.
  const frankSeesDisconnect = waitFor(frank, 'opponent_disconnected');
  eve.disconnect();
  const disconnectPayload = await frankSeesDisconnect;
  check(typeof disconnectPayload.graceSeconds === 'number', 'Frank was told how long the grace period is');
  console.log(`  (Frank informed opponent disconnected, ${disconnectPayload.graceSeconds}s grace period)`);

  // Eve reconnects with a brand new socket (as a real client reload would) and rejoins using
  // the playerToken she was given at match_found.
  const eveReconnected = await connect('Eve (reconnected)');
  const frankSeesReconnect = waitFor(frank, 'opponent_reconnected');
  const rejoinAck = await emitAck(eveReconnected, 'rejoin_game', { roomId, playerToken: eveToken });
  check(rejoinAck.ok === true, 'rejoin_game with the correct playerToken succeeds');
  check(rejoinAck.state.fen === matchE.fen, 'rejoined state has the (unchanged) current FEN');
  check(rejoinAck.state.color === matchE.color, 'rejoined state reports the same color Eve had');
  await frankSeesReconnect;
  console.log('  Frank correctly notified opponent_reconnected');

  // Wrong token should be refused.
  const badRejoinAck = await emitAck(frank, 'rejoin_game', { roomId, playerToken: 'not-a-real-token' });
  check(badRejoinAck.ok === false, 'rejoin_game with a bogus playerToken is rejected');

  eveReconnected.disconnect();
  frank.disconnect();
}

async function testClockTimeout() {
  console.log('\n=== 4. Server-side clock timeout ===');
  const gina = await connect('Gina');
  const hank = await connect('Hank');
  // A tiny time control so the test doesn't take long — the server has no idea this is a test,
  // it just runs the exact same timeout logic as a real 5-minute game would.
  const timeControl = { initialSeconds: 2, incrementSeconds: 0 };

  const [matchG] = await Promise.all([
    (async () => {
      const matchFound = waitFor(gina, 'match_found'); // BEFORE the emit — see waitFor's doc comment
      matchFound.catch(() => {}); // no unhandled rejection if the join fails first; the caller still sees it
      await emitAck(gina, 'join_queue', { timeControl, isChess960: false });
      return matchFound;
    })(),
    (async () => {
      await new Promise((r) => setTimeout(r, 150));
      const matchFound = waitFor(hank, 'match_found'); // BEFORE the emit — see waitFor's doc comment
      matchFound.catch(() => {}); // no unhandled rejection if the join fails first; the caller still sees it
      await emitAck(hank, 'join_queue', { timeControl, isChess960: false });
      return matchFound;
    })(),
  ]);

  const white = matchG.color === 'w' ? gina : hank;
  const black = matchG.color === 'w' ? hank : gina;
  console.log(`  White's 2s clock is now running; deliberately not moving...`);

  // Neither player moves — White's clock (the side to move first) should run out.
  const whiteGameOver = waitFor(white, 'game_over', 6000);
  const blackGameOver = waitFor(black, 'game_over', 6000);
  const [whiteResult, blackResult] = await Promise.all([whiteGameOver, blackGameOver]);

  check(whiteResult.reason === 'timeout', 'game_over reason is "timeout"');
  check(whiteResult.winner === 'b', 'Black is declared the winner when White times out');
  check(blackResult.reason === 'timeout' && blackResult.winner === 'b', 'both players received the same game_over outcome');

  gina.disconnect();
  hank.disconnect();
}

async function testChess960Matchmaking() {
  console.log('\n=== 5. Chess960 matchmaking (isolated queue + randomized start position) ===');
  const ivy = await connect('Ivy');
  const jack = await connect('Jack');
  const classicalControl = { initialSeconds: 180, incrementSeconds: 0 };

  // A classical-time-control player waiting should NOT be matched against a 960 player even
  // with an identical time control — the isChess960 flag must partition the queue.
  let ivyMatched = false;
  ivy.once('match_found', () => {
    ivyMatched = true;
  });
  await emitAck(ivy, 'join_queue', { timeControl: classicalControl, isChess960: false });

  const jackMatchPromise = waitFor(jack, 'match_found');
  const jackAck = await emitAck(jack, 'join_queue', { timeControl: classicalControl, isChess960: true });
  check(jackAck.ok === true, 'Jack (960) join_queue ack is ok');

  await new Promise((r) => setTimeout(r, 500));
  check(ivyMatched === false, 'a classical-queue player is not matched against a 960 player');

  // A second 960 player completes Jack's match.
  const kate = await connect('Kate');
  const ivyGivesUp = emitAck(ivy, 'leave_queue', {});
  const kateMatchPromise = waitFor(kate, 'match_found');
  await emitAck(kate, 'join_queue', { timeControl: classicalControl, isChess960: true });

  const [jackMatch, kateMatch] = await Promise.all([jackMatchPromise, kateMatchPromise]);
  await ivyGivesUp;

  check(jackMatch.roomId === kateMatch.roomId, 'the two 960 players were matched together');
  check(jackMatch.isChess960 === true, 'match_found correctly reports isChess960: true');
  check(
    jackMatch.fen !== 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
    'the 960 game starts from a randomized (non-classical) back rank'
  );
  const backRank = jackMatch.fen.split(' ')[0].split('/')[7];
  const pieceCounts = [...backRank].reduce((counts, ch) => ({ ...counts, [ch]: (counts[ch] ?? 0) + 1 }), {});
  check(
    backRank.length === 8 && pieceCounts.K === 1 && pieceCounts.R === 2 && pieceCounts.Q === 1 && pieceCounts.B === 2 && pieceCounts.N === 2,
    'the generated back rank has exactly K, 2R, Q, 2B, 2N'
  );
  console.log(`  960 starting back rank: ${backRank}`);

  ivy.disconnect();
  jack.disconnect();
  kate.disconnect();
}

async function testKingOfTheHillMatchmaking() {
  console.log('\n=== 6. King of the Hill matchmaking (isolated queue) ===');
  const leo = await connect('Leo', null);
  const mia = await connect('Mia', null);
  const classicalControl = { initialSeconds: 180, incrementSeconds: 0 };

  // A plain-classical player waiting should NOT be matched against a King of the Hill player
  // even with an identical time control — isKingOfTheHill must partition the queue exactly like
  // isChess960 already does (see testChess960Matchmaking).
  let leoMatched = false;
  leo.once('match_found', () => {
    leoMatched = true;
  });
  await emitAck(leo, 'join_queue', { timeControl: classicalControl, isChess960: false, isKingOfTheHill: false });

  const miaMatchPromise = waitFor(mia, 'match_found');
  const miaAck = await emitAck(mia, 'join_queue', { timeControl: classicalControl, isChess960: false, isKingOfTheHill: true });
  check(miaAck.ok === true, 'Mia (King of the Hill) join_queue ack is ok');

  await new Promise((r) => setTimeout(r, 500));
  check(leoMatched === false, 'a plain-classical player is not matched against a King of the Hill player');

  const noa = await connect('Noa', null);
  const leoGivesUp = emitAck(leo, 'leave_queue', {});
  const noaMatchPromise = waitFor(noa, 'match_found');
  await emitAck(noa, 'join_queue', { timeControl: classicalControl, isChess960: false, isKingOfTheHill: true });

  const [miaMatch, noaMatch] = await Promise.all([miaMatchPromise, noaMatchPromise]);
  await leoGivesUp;

  check(miaMatch.roomId === noaMatch.roomId, 'the two King of the Hill players were matched together');
  check(miaMatch.isKingOfTheHill === true, 'match_found correctly reports isKingOfTheHill: true');

  leo.disconnect();
  mia.disconnect();
  noa.disconnect();
}

async function testKingOfTheHillWin() {
  console.log('\n=== 7. King of the Hill win detection (reaching d4 wins outright) ===');
  const oscar = await connect('Oscar', null);
  const petra = await connect('Petra', null);
  const timeControl = { initialSeconds: 300, incrementSeconds: 0 };

  const [matchO, matchP] = await Promise.all([
    (async () => {
      const matchFound = waitFor(oscar, 'match_found'); // BEFORE the emit — see waitFor's doc comment
      matchFound.catch(() => {}); // no unhandled rejection if the join fails first; the caller still sees it
      await emitAck(oscar, 'join_queue', { timeControl, isChess960: false, isKingOfTheHill: true });
      return matchFound;
    })(),
    (async () => {
      await new Promise((r) => setTimeout(r, 150));
      const matchFound = waitFor(petra, 'match_found'); // BEFORE the emit — see waitFor's doc comment
      matchFound.catch(() => {}); // no unhandled rejection if the join fails first; the caller still sees it
      await emitAck(petra, 'join_queue', { timeControl, isChess960: false, isKingOfTheHill: true });
      return matchFound;
    })(),
  ]);
  check(matchO.isKingOfTheHill === true, 'match_found reports isKingOfTheHill: true for both players');

  const white = matchO.color === 'w' ? { socket: oscar, name: 'Oscar' } : { socket: petra, name: 'Petra' };
  const black = matchO.color === 'b' ? { socket: oscar, name: 'Oscar' } : { socket: petra, name: 'Petra' };
  const roomId = matchO.roomId;
  console.log(`  White = ${white.name}, Black = ${black.name} — marching White's king to d4...`);

  // A verified-legal move sequence (see chess.js dry run) that walks White's king straight to d4
  // without ever passing through check, castling, or a repeated position — Black just shuffles a
  // knight harmlessly out of the way. White's own final move (Kd4) should end the game immediately
  // via King of the Hill, before Black ever gets to move again.
  const whiteMoves = [
    { from: 'e2', to: 'e3' },
    { from: 'e1', to: 'e2' },
    { from: 'e2', to: 'd3' },
    { from: 'd3', to: 'd4' },
  ];
  const blackMoves = [
    { from: 'g8', to: 'f6' },
    { from: 'f6', to: 'g8' },
    { from: 'g8', to: 'f6' },
  ];

  const whiteGameOver = waitFor(white.socket, 'game_over');
  const blackGameOver = waitFor(black.socket, 'game_over');

  for (let i = 0; i < whiteMoves.length; i++) {
    const wAck = await emitAck(white.socket, 'make_move', { roomId, ...whiteMoves[i] });
    check(wAck.ok === true, `White's move ${i + 1} (${whiteMoves[i].from}-${whiteMoves[i].to}) accepted`);
    if (i === whiteMoves.length - 1) break; // the last move ends the game — Black never replies
    const bAck = await emitAck(black.socket, 'make_move', { roomId, ...blackMoves[i] });
    check(bAck.ok === true, `Black's move ${i + 1} (${blackMoves[i].from}-${blackMoves[i].to}) accepted`);
  }

  const [whiteResult, blackResult] = await Promise.all([whiteGameOver, blackGameOver]);
  check(whiteResult.reason === 'kingOfTheHill', 'game_over reason is "kingOfTheHill"');
  check(whiteResult.winner === 'w', 'White (who reached d4) is declared the winner');
  check(blackResult.reason === 'kingOfTheHill' && blackResult.winner === 'w', 'both players received the same game_over outcome');

  oscar.disconnect();
  petra.disconnect();
}

async function testThreeCheckMatchmaking() {
  console.log('\n=== 8. Three-Check matchmaking (isolated queue) ===');
  const quinn = await connect('Quinn');
  const rex = await connect('Rex');
  const classicalControl = { initialSeconds: 180, incrementSeconds: 0 };

  // Same partitioning as King of the Hill (see testKingOfTheHillMatchmaking) — isThreeCheck must
  // keep this queue separate from a plain-classical wait, even with an identical time control.
  let quinnMatched = false;
  quinn.once('match_found', () => {
    quinnMatched = true;
  });
  await emitAck(quinn, 'join_queue', { timeControl: classicalControl, isChess960: false, isThreeCheck: false });

  const rexMatchPromise = waitFor(rex, 'match_found');
  const rexAck = await emitAck(rex, 'join_queue', { timeControl: classicalControl, isChess960: false, isThreeCheck: true });
  check(rexAck.ok === true, 'Rex (Three-Check) join_queue ack is ok');

  await new Promise((r) => setTimeout(r, 500));
  check(quinnMatched === false, 'a plain-classical player is not matched against a Three-Check player');

  const sara = await connect('Sara');
  const quinnGivesUp = emitAck(quinn, 'leave_queue', {});
  const saraMatchPromise = waitFor(sara, 'match_found');
  await emitAck(sara, 'join_queue', { timeControl: classicalControl, isChess960: false, isThreeCheck: true });

  const [rexMatch, saraMatch] = await Promise.all([rexMatchPromise, saraMatchPromise]);
  await quinnGivesUp;

  check(rexMatch.roomId === saraMatch.roomId, 'the two Three-Check players were matched together');
  check(rexMatch.isThreeCheck === true, 'match_found correctly reports isThreeCheck: true');

  quinn.disconnect();
  rex.disconnect();
  sara.disconnect();
}

async function testThreeCheckWin() {
  console.log('\n=== 9. Three-Check win detection (delivering the 3rd check wins outright) ===');
  const tara = await connect('Tara');
  const uri = await connect('Uri');
  const timeControl = { initialSeconds: 300, incrementSeconds: 0 };

  const [matchT, matchU] = await Promise.all([
    (async () => {
      const matchFound = waitFor(tara, 'match_found'); // BEFORE the emit — see waitFor's doc comment
      matchFound.catch(() => {}); // no unhandled rejection if the join fails first; the caller still sees it
      await emitAck(tara, 'join_queue', { timeControl, isChess960: false, isThreeCheck: true });
      return matchFound;
    })(),
    (async () => {
      await new Promise((r) => setTimeout(r, 150));
      const matchFound = waitFor(uri, 'match_found'); // BEFORE the emit — see waitFor's doc comment
      matchFound.catch(() => {}); // no unhandled rejection if the join fails first; the caller still sees it
      await emitAck(uri, 'join_queue', { timeControl, isChess960: false, isThreeCheck: true });
      return matchFound;
    })(),
  ]);
  check(matchT.isThreeCheck === true, 'match_found reports isThreeCheck: true for both players');

  const white = matchT.color === 'w' ? { socket: tara, name: 'Tara' } : { socket: uri, name: 'Uri' };
  const black = matchT.color === 'b' ? { socket: tara, name: 'Tara' } : { socket: uri, name: 'Uri' };
  const roomId = matchT.roomId;
  console.log(`  White = ${white.name}, Black = ${black.name} — delivering 3 checks with White's knight...`);

  // A verified-legal move sequence (see chess.js dry run) where White's knight checks Black's
  // king three separate times (capturing on c7 twice along the way, then forking from e6) —
  // White's own final move (Ne6+) should end the game immediately via Three-Check, before Black
  // ever gets to move again.
  const whiteMoves = [
    { from: 'b1', to: 'a3' },
    { from: 'a3', to: 'b5' },
    { from: 'b5', to: 'c7' }, // check 1
    { from: 'g1', to: 'f3' },
    { from: 'f3', to: 'd4' },
    { from: 'd4', to: 'b5' },
    { from: 'b5', to: 'c7' }, // check 2
    { from: 'c7', to: 'e6' }, // check 3 — ends the game
  ];
  const blackMoves = [
    { from: 'a7', to: 'a6' },
    { from: 'h7', to: 'h6' },
    { from: 'd8', to: 'c7' },
    { from: 'a6', to: 'a5' },
    { from: 'h6', to: 'h5' },
    { from: 'b7', to: 'b6' },
    { from: 'e8', to: 'd8' },
  ];

  const whiteGameOver = waitFor(white.socket, 'game_over');
  const blackGameOver = waitFor(black.socket, 'game_over');

  for (let i = 0; i < whiteMoves.length; i++) {
    const wAck = await emitAck(white.socket, 'make_move', { roomId, ...whiteMoves[i] });
    check(wAck.ok === true, `White's move ${i + 1} (${whiteMoves[i].from}-${whiteMoves[i].to}) accepted`);
    if (i === whiteMoves.length - 1) break; // the last move ends the game — Black never replies
    const bAck = await emitAck(black.socket, 'make_move', { roomId, ...blackMoves[i] });
    check(bAck.ok === true, `Black's move ${i + 1} (${blackMoves[i].from}-${blackMoves[i].to}) accepted`);
  }

  const [whiteResult, blackResult] = await Promise.all([whiteGameOver, blackGameOver]);
  check(whiteResult.reason === 'threeCheck', 'game_over reason is "threeCheck"');
  check(whiteResult.winner === 'w', 'White (who delivered the 3rd check) is declared the winner');
  check(blackResult.reason === 'threeCheck' && blackResult.winner === 'w', 'both players received the same game_over outcome');

  tara.disconnect();
  uri.disconnect();
}

async function testSetupChessBlindPairing() {
  console.log('\n=== 10. Setup Chess: blind pairing, both armies submitted, merged position playable ===');
  const vera = await connect('Vera');
  const wade = await connect('Wade');
  const timeControl = { initialSeconds: 300, incrementSeconds: 0 };

  // Paired instantly (isSetupChess partitions the queue exactly like every other variant flag),
  // but — unlike every other variant — NOT via match_found: no room exists yet, since there's no
  // starting position until both armies are in.
  const veraPairedPromise = waitFor(vera, 'setup_chess_paired');
  const wadePairedPromise = waitFor(wade, 'setup_chess_paired');
  await emitAck(vera, 'join_queue', { timeControl, isChess960: false, isSetupChess: true });
  await new Promise((r) => setTimeout(r, 150));
  await emitAck(wade, 'join_queue', { timeControl, isChess960: false, isSetupChess: true });
  const [veraPaired, wadePaired] = await Promise.all([veraPairedPromise, wadePairedPromise]);

  check(veraPaired.pairingId === wadePaired.pairingId, 'both players share the same pairingId');
  check(veraPaired.color !== wadePaired.color, 'the two players were assigned opposite colors');

  const white = veraPaired.color === 'w' ? { socket: vera, name: 'Vera' } : { socket: wade, name: 'Wade' };
  const black = veraPaired.color === 'b' ? { socket: vera, name: 'Vera' } : { socket: wade, name: 'Wade' };
  const pairingId = veraPaired.pairingId;
  console.log(`  White = ${white.name}, Black = ${black.name} — both submitting a King + Rook army...`);

  // A minimal, deliberately cheap, obviously-valid army for both sides (well under the 39-point
  // budget) — just enough to confirm the merge/validation/room-creation pipeline works end to
  // end, not a test of every possible army shape.
  const whiteArmySubmitted = emitAck(white.socket, 'submit_setup_chess', {
    pairingId,
    pieces: [
      { square: 'e1', type: 'k' },
      { square: 'a1', type: 'r' },
    ],
  });
  const whiteAck = await whiteArmySubmitted;
  check(whiteAck.ok === true, "White's army submission is accepted (still waiting on Black)");

  const whiteMatchFound = waitFor(white.socket, 'match_found');
  const blackMatchFound = waitFor(black.socket, 'match_found');
  const blackAck = await emitAck(black.socket, 'submit_setup_chess', {
    pairingId,
    pieces: [
      { square: 'e8', type: 'k' },
      { square: 'a8', type: 'r' },
    ],
  });
  check(blackAck.ok === true, "Black's army submission is accepted");

  const [whiteMatch, blackMatch] = await Promise.all([whiteMatchFound, blackMatchFound]);
  check(whiteMatch.roomId === blackMatch.roomId, 'both players land in the same room once both armies are in');
  check(whiteMatch.isSetupChess === true, 'match_found reports isSetupChess: true');
  check(
    whiteMatch.fen === 'r3k3/8/8/8/8/8/8/R3K3 w Qq - 0 1',
    'the merged FEN matches the two submitted armies exactly (empty middle ranks, White to move, queenside castling rights for both since each king+rook sit on their classical corner)'
  );

  // Confirm the merged position is a genuinely normal, playable game from here on — no special
  // Setup Chess logic exists past this point, it's 100% ordinary chess.js rules.
  const blackSeesE2 = waitFor(black.socket, 'opponent_move');
  const moveAck = await emitAck(white.socket, 'make_move', { roomId: whiteMatch.roomId, from: 'e1', to: 'e2' });
  check(moveAck.ok === true, "White's Ke1-e2 is accepted as an ordinary legal move from the merged position");
  check((await blackSeesE2).san === 'Ke2', 'Black received the move normally, like any other online game');

  vera.disconnect();
  wade.disconnect();
}

async function testSetupChessInvalidMergeAsksBothToRedo() {
  console.log('\n=== 11. Setup Chess: a merge that leaves a king in check asks both players to rebuild ===');
  const xena = await connect('Xena');
  const yuri = await connect('Yuri');
  const timeControl = { initialSeconds: 300, incrementSeconds: 0 };

  const xenaPairedPromise = waitFor(xena, 'setup_chess_paired');
  const yuriPairedPromise = waitFor(yuri, 'setup_chess_paired');
  await emitAck(xena, 'join_queue', { timeControl, isChess960: false, isSetupChess: true });
  await new Promise((r) => setTimeout(r, 150));
  await emitAck(yuri, 'join_queue', { timeControl, isChess960: false, isSetupChess: true });
  const [xenaPaired, yuriPaired] = await Promise.all([xenaPairedPromise, yuriPairedPromise]);

  const white = xenaPaired.color === 'w' ? xena : yuri;
  const black = xenaPaired.color === 'b' ? xena : yuri;
  const pairingId = xenaPaired.pairingId;

  // White's queen on e1 has an entirely open e-file straight to Black's king on e8 (the king went
  // on a1 instead, so the queen has the e-file to itself) — Black would already be in check
  // before ever getting a move, which a real game could never reach.
  const whiteInvalid = waitFor(white, 'setup_chess_invalid');
  const blackInvalid = waitFor(black, 'setup_chess_invalid');
  await emitAck(white, 'submit_setup_chess', {
    pairingId,
    pieces: [
      { square: 'a1', type: 'k' },
      { square: 'e1', type: 'q' },
    ],
  });
  await emitAck(black, 'submit_setup_chess', { pairingId, pieces: [{ square: 'e8', type: 'k' }] });

  await Promise.all([whiteInvalid, blackInvalid]);
  check(true, 'both players are told to rebuild when the merged position is illegal');

  // The pairing survives — both can resubmit and reach a normal match_found.
  const whiteMatchFound = waitFor(white, 'match_found');
  const blackMatchFound = waitFor(black, 'match_found');
  await emitAck(white, 'submit_setup_chess', { pairingId, pieces: [{ square: 'e1', type: 'k' }] });
  await emitAck(black, 'submit_setup_chess', { pairingId, pieces: [{ square: 'e8', type: 'k' }] });
  const [whiteMatch] = await Promise.all([whiteMatchFound, blackMatchFound]);
  check(whiteMatch.fen === '4k3/8/8/8/8/8/8/4K3 w - - 0 1', 'the pairing still works after a redo — resubmitted armies merge correctly');

  xena.disconnect();
  yuri.disconnect();
}

async function testFogOfWarMatchmaking() {
  console.log('\n=== 12. Fog of War matchmaking (isolated queue) ===');
  const zane = await connect('Zane');
  const amy = await connect('Amy');
  const classicalControl = { initialSeconds: 180, incrementSeconds: 0 };

  // Same partitioning as every other variant flag (see testKingOfTheHillMatchmaking) —
  // isFogOfWar must keep this queue separate from a plain-classical wait.
  let zaneMatched = false;
  zane.once('match_found', () => {
    zaneMatched = true;
  });
  await emitAck(zane, 'join_queue', { timeControl: classicalControl, isChess960: false, isFogOfWar: false });

  const amyMatchPromise = waitFor(amy, 'match_found');
  const amyAck = await emitAck(amy, 'join_queue', { timeControl: classicalControl, isChess960: false, isFogOfWar: true });
  check(amyAck.ok === true, 'Amy (Fog of War) join_queue ack is ok');

  await new Promise((r) => setTimeout(r, 500));
  check(zaneMatched === false, 'a plain-classical player is not matched against a Fog of War player');

  const bran = await connect('Bran');
  const zaneGivesUp = emitAck(zane, 'leave_queue', {});
  const branMatchPromise = waitFor(bran, 'match_found');
  await emitAck(bran, 'join_queue', { timeControl: classicalControl, isChess960: false, isFogOfWar: true });

  const [amyMatch, branMatch] = await Promise.all([amyMatchPromise, branMatchPromise]);
  await zaneGivesUp;

  check(amyMatch.roomId === branMatch.roomId, 'the two Fog of War players were matched together');
  check(amyMatch.isFogOfWar === true, 'match_found correctly reports isFogOfWar: true');

  zane.disconnect();
  amy.disconnect();
  bran.disconnect();
}

async function testFogOfWarRedactionAndWin() {
  console.log('\n=== 13. Fog of War: redacted starting position, hidden moves, king-safety bypass, king-capture win ===');
  const cleo = await connect('Cleo');
  const dirk = await connect('Dirk');
  const timeControl = { initialSeconds: 300, incrementSeconds: 0 };

  const [matchC, matchD] = await Promise.all([
    (async () => {
      const matchFound = waitFor(cleo, 'match_found'); // BEFORE the emit — see waitFor's doc comment
      matchFound.catch(() => {}); // no unhandled rejection if the join fails first; the caller still sees it
      await emitAck(cleo, 'join_queue', { timeControl, isChess960: false, isFogOfWar: true });
      return matchFound;
    })(),
    (async () => {
      await new Promise((r) => setTimeout(r, 150));
      const matchFound = waitFor(dirk, 'match_found'); // BEFORE the emit — see waitFor's doc comment
      matchFound.catch(() => {}); // no unhandled rejection if the join fails first; the caller still sees it
      await emitAck(dirk, 'join_queue', { timeControl, isChess960: false, isFogOfWar: true });
      return matchFound;
    })(),
  ]);
  check(matchC.isFogOfWar === true, 'match_found reports isFogOfWar: true for both players');

  const white = matchC.color === 'w' ? { socket: cleo, name: 'Cleo' } : { socket: dirk, name: 'Dirk' };
  const black = matchC.color === 'b' ? { socket: cleo, name: 'Cleo' } : { socket: dirk, name: 'Dirk' };
  const whiteMatch = matchC.color === 'w' ? matchC : matchD;
  const blackMatch = matchC.color === 'b' ? matchC : matchD;
  const roomId = matchC.roomId;
  console.log(`  White = ${white.name}, Black = ${black.name}`);

  // Even the classical starting position isn't fully visible to either side under Fog of War's
  // visibility rule — neither side's pieces can reach anywhere on the opponent's two ranks yet
  // (verified by hand against a plain chess.js + the same pseudo-legal-reach logic as
  // fogOfWar.ts, see this session's own exploration before writing this test).
  check(whiteMatch.fen === '8/8/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1', "White's own starting view shows only White's own two ranks");
  check(blackMatch.fen === 'rnbqkbnr/pppppppp/8/8/8/8/8/8 w KQkq - 0 1', "Black's own starting view shows only Black's own two ranks");
  check(Array.isArray(whiteMatch.visibleSquares) && whiteMatch.visibleSquares.length > 0, 'match_found carries visibleSquares');

  // A verified-legal (as pseudo-legal, see this session's own chess.js exploration) sequence:
  // White pins their own knight (Nc3) to their own king with Black's bishop (Bb4) once the
  // d-pawn clears d2 — then moves the pinned knight away anyway (Nc3-d5), which ordinary chess
  // would reject outright (it leaves White's own king in check) but Fog of War must accept
  // (rule: no king-safety restriction at all). Black then captures the exposed king directly
  // (Bxe1) — Fog of War's only win condition.
  const plies = [
    { mover: white, from: 'e2', to: 'e4', expectedSan: 'e4', revealedToOpponent: false },
    { mover: black, from: 'e7', to: 'e5', expectedSan: 'e5', revealedToOpponent: true },
    { mover: white, from: 'b1', to: 'c3', expectedSan: 'Nc3', revealedToOpponent: false },
    { mover: black, from: 'f8', to: 'b4', expectedSan: 'Bb4', revealedToOpponent: true },
    { mover: white, from: 'd2', to: 'd4', expectedSan: 'd4', revealedToOpponent: true },
    { mover: black, from: 'd7', to: 'd6', expectedSan: 'd6', revealedToOpponent: false },
    // White's own king is in genuine check-safety danger here (Bb4 pins Nc3 to Ke1 with d2 now
    // empty) — moving the knight away is illegal in ordinary chess, accepted here.
    { mover: white, from: 'c3', to: 'd5', expectedSan: 'Nd5', revealedToOpponent: true },
  ];

  for (const ply of plies) {
    const opponent = ply.mover === white ? black : white;
    const opponentSeesMove = waitFor(opponent.socket, 'opponent_move');
    const ack = await emitAck(ply.mover.socket, 'make_move', { roomId, from: ply.from, to: ply.to });
    check(ack.ok === true, `${ply.mover.name}'s move ${ply.from}-${ply.to} (${ply.expectedSan}) accepted`);
    const seen = await opponentSeesMove;
    if (ply.revealedToOpponent) {
      check(seen.san === ply.expectedSan, `${opponent.name} is shown ${ply.expectedSan} (it was within their own visibility)`);
    } else {
      check(seen.san === undefined && seen.from === undefined, `${opponent.name} is NOT shown ${ply.expectedSan} (outside their own visibility)`);
      check(typeof seen.fen === 'string' && Array.isArray(seen.visibleSquares), `${opponent.name} still gets an updated (redacted) fen + visibleSquares`);
    }
  }

  // Black's bishop on b4 now has a clear diagonal straight to White's exposed king on e1 — the
  // direct king capture that ends a Fog of War game, instead of any checkmate/stalemate concept.
  const whiteGameOver = waitFor(white.socket, 'game_over');
  const blackGameOver = waitFor(black.socket, 'game_over');
  const captureAck = await emitAck(black.socket, 'make_move', { roomId, from: 'b4', to: 'e1' });
  check(captureAck.ok === true, "Black's king-capturing Bxe1 is accepted as an ordinary move");

  const [whiteResult, blackResult] = await Promise.all([whiteGameOver, blackGameOver]);
  check(whiteResult.reason === 'fogOfWar', 'game_over reason is "fogOfWar"');
  check(whiteResult.winner === 'b', 'Black (who captured the king) is declared the winner');
  check(blackResult.reason === 'fogOfWar' && blackResult.winner === 'b', 'both players received the same game_over outcome');

  cleo.disconnect();
  dirk.disconnect();
}

/**
 * Fog of War castling has NO check conditions (chess.com: "the king can castle while in check, and can castle through, or into check").
 * Found by nightly #18 / backend issue #12 (game 171, ply 42): the server refused a castle the client had offered, because a piece
 * the player could not see attacked the king — a rules bug and an information leak (the refusal says "a hidden piece attacks you").
 * Two scripted real-socket games, each ending in a castle the ordinary rule forbids while the attacker is hidden from the castler:
 *  - THROUGH check: a hidden black bishop on a6 attacks f1 (the king's transit square) -> O-O.
 *  - OUT OF check: a hidden black bishop on b4 gives check on e1 -> O-O-O. (This is game 171's shape.)
 */
async function testFogOfWarCastlingInCheck() {
  console.log('\n=== 13b. Fog of War: castling through / out of a check from a hidden piece is accepted ===');
  const timeControl = { initialSeconds: 300, incrementSeconds: 0 };
  const squareOf = (fen, square) => {
    const rows = fen.split(' ')[0].split('/');
    const row = rows[8 - Number(square[1])];
    let file = 0;
    for (const c of row) {
      if (/[1-8]/.test(c)) file += Number(c);
      else if (file++ === 'abcdefgh'.indexOf(square[0])) return c;
    }
    return null;
  };

  async function scenario(label, plies, castle) {
    const names = [`${label}A`, `${label}B`];
    const a = await connect(names[0]);
    const b = await connect(names[1]);
    const [matchA, matchB] = await Promise.all([
      (async () => {
        const matchFound = waitFor(a, 'match_found'); // BEFORE the emit — see waitFor's doc comment
        matchFound.catch(() => {});
        await emitAck(a, 'join_queue', { timeControl, isChess960: false, isFogOfWar: true });
        return matchFound;
      })(),
      (async () => {
        await new Promise((r) => setTimeout(r, 150));
        const matchFound = waitFor(b, 'match_found'); // BEFORE the emit — see waitFor's doc comment
        matchFound.catch(() => {});
        await emitAck(b, 'join_queue', { timeControl, isChess960: false, isFogOfWar: true });
        return matchFound;
      })(),
    ]);
    const white = matchA.color === 'w' ? a : b;
    const black = matchA.color === 'w' ? b : a;
    const roomId = matchA.roomId;
    let whiteFen = (matchA.color === 'w' ? matchA : matchB).fen;
    for (const [i, [from, to]] of plies.entries()) {
      const mover = i % 2 === 0 ? white : black;
      const opponent = i % 2 === 0 ? black : white;
      const seen = waitFor(opponent, 'opponent_move');
      const ack = await emitAck(mover, 'make_move', { roomId, from, to });
      check(ack.ok === true, `${label}: ply ${i + 1} ${from}-${to} accepted`);
      const payload = await seen;
      if (mover === white) whiteFen = ack.fen;
      else whiteFen = payload.fen;
    }
    // The premise: the attacker really is hidden from White (its own redacted view has no black piece on that square).
    check(squareOf(whiteFen, castle.attackerSquare) === null, `${label}: White's own view does not show the black bishop on ${castle.attackerSquare}`);
    const seenByBlack = waitFor(black, 'opponent_move');
    const ack = await emitAck(white, 'make_move', { roomId, from: castle.from, to: castle.to });
    check(ack.ok === true, `${label}: ${castle.from}-${castle.to} is ACCEPTED although a hidden bishop attacks ${castle.attacks} (was: "Invalid move.")`);
    check(ack.san === castle.san, `${label}: the move is ${castle.san}`);
    check(ack.fen.split(' ')[0].split('/')[7] === castle.rank1, `${label}: king and rook landed (rank 1 is ${castle.rank1})`);
    const told = await seenByBlack;
    check(typeof told.fen === 'string', `${label}: the opponent still receives an updated fen`);
    const next = await emitAck(black, 'make_move', { roomId, from: 'h7', to: 'h6' });
    check(next.ok === true, `${label}: and the game goes on (Black's next move is accepted)`);
    a.disconnect();
    b.disconnect();
  }

  await scenario(
    'Through-check',
    [['e2', 'e4'], ['b7', 'b6'], ['g1', 'f3'], ['c8', 'a6'], ['g2', 'g3'], ['g8', 'f6'], ['f1', 'g2'], ['b8', 'c6']],
    { from: 'e1', to: 'g1', san: 'O-O', rank1: 'RNBQ1RK1', attackerSquare: 'a6', attacks: 'f1' }
  );
  await scenario(
    'Out-of-check',
    [['d2', 'd4'], ['e7', 'e6'], ['c1', 'f4'], ['f8', 'b4'], ['b1', 'a3'], ['g8', 'f6'], ['d1', 'd3'], ['d7', 'd6']],
    { from: 'e1', to: 'c1', san: 'O-O-O', rank1: '2KR1BNR', attackerSquare: 'b4', attacks: 'e1' }
  );
}

/**
 * Fog of War never tells a player about a check (chess.com). chess.js writes '+' into the SAN it computes on the TRUE board, which used to
 * reach the victim as "Bb5+". Real sockets: 1.e4 d6 2.Bb5+ - the bishop's destination is visible to Black (its b-pawn could have pushed there),
 * so Black is shown the move, and must be shown "Bb5", not "Bb5+". The mover's ack says "Bb5" too, a live rejoin is the same, and a spectator
 * (who sees the whole board) gets the real "Bb5+". Nothing addressed to either player may carry a '+' or '#' notation or a trueSan field.
 */
async function testFogOfWarNoCheckNotification() {
  console.log('\n=== 13c. Fog of War: a check is never announced in the notation a player receives ===');
  const timeControl = { initialSeconds: 300, incrementSeconds: 0 };
  const a = await connect('NoCheckA');
  const b = await connect('NoCheckB');
  const watcher = await connect('NoCheckWatcher');
  const [matchA, matchB] = await Promise.all([
    (async () => {
      const matchFound = waitFor(a, 'match_found'); // BEFORE the emit - see waitFor's doc comment
      matchFound.catch(() => {});
      await emitAck(a, 'join_queue', { timeControl, isChess960: false, isFogOfWar: true });
      return matchFound;
    })(),
    (async () => {
      await new Promise((r) => setTimeout(r, 150));
      const matchFound = waitFor(b, 'match_found'); // BEFORE the emit - see waitFor's doc comment
      matchFound.catch(() => {});
      await emitAck(b, 'join_queue', { timeControl, isChess960: false, isFogOfWar: true });
      return matchFound;
    })(),
  ]);
  const white = matchA.color === 'w' ? a : b;
  const black = matchA.color === 'w' ? b : a;
  const roomId = matchA.roomId;
  const whiteToken = (matchA.color === 'w' ? matchA : matchB).playerToken;
  const spectate = await emitAck(watcher, 'spectate_game', { roomId });
  check(spectate.ok === true, 'a spectator joins the Fog of War game');

  const received = []; // every notation addressed to a player
  for (const socket of [white, black]) socket.on('opponent_move', (p) => received.push(p));
  const spectated = [];
  watcher.on('spectator_move', (p) => spectated.push(p));

  const plies = [['e2', 'e4'], ['d7', 'd6']];
  for (const [i, [from, to]] of plies.entries()) {
    const mover = i % 2 === 0 ? white : black;
    const opponent = i % 2 === 0 ? black : white;
    const seen = waitFor(opponent, 'opponent_move');
    const ack = await emitAck(mover, 'make_move', { roomId, from, to });
    check(ack.ok === true, `ply ${i + 1} ${from}-${to} accepted`);
    await seen;
  }
  const seenByBlack = waitFor(black, 'opponent_move');
  const ack = await emitAck(white, 'make_move', { roomId, from: 'f1', to: 'b5' });
  check(ack.ok === true, '2.Bb5 (a check on e8 along the open diagonal) is accepted');
  check(ack.san === 'Bb5', `the mover's ack says "Bb5", not "Bb5+" (got "${ack.san}")`);
  const told = await seenByBlack;
  check(told.san === 'Bb5' && told.to === 'b5', `Black is shown the move as "Bb5" - not "Bb5+" (got "${told.san}")`);
  await new Promise((r) => setTimeout(r, 200));
  check(spectated.at(-1).san === 'Bb5+', `the spectator receives the real "Bb5+" (got "${spectated.at(-1).san}")`);
  const watcher2 = await connect('NoCheckWatcher2');
  const late = await emitAck(watcher2, 'spectate_game', { roomId });
  check(late.state.moves.at(-1).san === 'Bb5+', 'a spectator who joins later sees "Bb5+" in the history');

  const leaks = (value) => JSON.stringify(value, (k, v) => (k === 'san' || k === 'trueSan' ? (k === 'trueSan' || /[+#]$/.test(String(v)) ? '__LEAK__' : v) : v)).includes('__LEAK__');
  check(!leaks(received) && !leaks(ack) && !leaks(told), 'nothing addressed to a player contains a "+"/"#" notation or a trueSan field');

  // a live rejoin of the player who is not the mover shows the redacted history, still without the marker
  black.disconnect();
  await new Promise((r) => setTimeout(r, 200));
  const black2 = await connect('NoCheckB2');
  const blackToken = (matchA.color === 'w' ? matchB : matchA).playerToken;
  const rejoin = await emitAck(black2, 'rejoin_game', { roomId, playerToken: blackToken });
  check(rejoin.ok === true, 'Black rejoins the live game');
  check(!leaks(rejoin) && rejoin.state.moves.at(-1).san === 'Bb5', `Black's rejoin history says "Bb5" with no marker anywhere (got "${rejoin.state.moves.at(-1).san}")`);
  void whiteToken;

  a.disconnect();
  b.disconnect();
  black2.disconnect();
  watcher.disconnect();
  watcher2.disconnect();
}

/**
 * Threefold repetition over real sockets (repetition.ts): Nf3 Nf6 Ng1 Ng8 three times is an automatic draw, reason 'repetition', no winner,
 * announced to BOTH players on the 8th ply - in Classic (with a reconnect between the second and third occurrence: the position list lives in
 * the room), in Fog of War (the TRUE position is counted; a player's own fog view repeating proves nothing) and in Crazyhouse (pockets are part
 * of a position, here both empty).
 */
async function testThreefoldRepetition() {
  console.log('\n=== 13d. Threefold repetition: an automatic draw in every mode ===');
  const timeControl = { initialSeconds: 300, incrementSeconds: 0 };
  const shuffle = [['g1', 'f3'], ['g8', 'f6'], ['f3', 'g1'], ['f6', 'g8']];

  async function game(label, flags, { reconnectAtPly } = {}) {
    let a = await connect(`Rep${label}A`);
    let b = await connect(`Rep${label}B`);
    const [matchA, matchB] = await Promise.all([
      (async () => {
        const matchFound = waitFor(a, 'match_found'); // BEFORE the emit - see waitFor's doc comment
        matchFound.catch(() => {});
        await emitAck(a, 'join_queue', { timeControl, ...flags });
        return matchFound;
      })(),
      (async () => {
        await new Promise((r) => setTimeout(r, 150));
        const matchFound = waitFor(b, 'match_found');
        matchFound.catch(() => {});
        await emitAck(b, 'join_queue', { timeControl, ...flags });
        return matchFound;
      })(),
    ]);
    const roomId = matchA.roomId;
    const seat = { w: matchA.color === 'w' ? { socket: a, token: matchA.playerToken } : { socket: b, token: matchB.playerToken }, b: matchA.color === 'b' ? { socket: a, token: matchA.playerToken } : { socket: b, token: matchB.playerToken } };
    const overs = [];
    const listen = (socket) => socket.on('game_over', (p) => overs.push(p));
    listen(seat.w.socket);
    listen(seat.b.socket);

    for (let ply = 0; ply < 8; ply++) {
      if (reconnectAtPly === ply) {
        // both players drop and come back with the tokens they were given: the room still counts the earlier occurrences
        for (const color of ['w', 'b']) {
          seat[color].socket.disconnect();
          const fresh = await connect(`Rep${label}${color}2`);
          const back = await emitAck(fresh, 'rejoin_game', { roomId, playerToken: seat[color].token });
          check(back.ok === true, `${label}: ${color === 'w' ? 'White' : 'Black'} rejoins at ply ${ply}`);
          seat[color].socket = fresh;
          listen(fresh);
        }
      }
      const turn = ply % 2 === 0 ? 'w' : 'b';
      const [from, to] = shuffle[ply % 4];
      const ack = await emitAck(seat[turn].socket, 'make_move', { roomId, from, to });
      check(ack.ok === true, `${label}: ply ${ply + 1} ${from}${to} accepted`);
      await new Promise((r) => setTimeout(r, 80));
      if (ply < 7) check(overs.length === 0, `${label}: no draw after ply ${ply + 1}`);
    }
    await new Promise((r) => setTimeout(r, 300));
    check(overs.length === 2 && overs.every((o) => o.reason === 'repetition' && o.winner === null), `${label}: both players are told: draw by 'repetition', no winner`);
    for (const color of ['w', 'b']) seat[color].socket.disconnect();
    a = b = null;
  }

  await game('Classic', {}, { reconnectAtPly: 6 });
  await game('Fog', { isFogOfWar: true });
  await game('Crazyhouse', { isCrazyhouse: true });
}

async function testGiveawayMatchmakingAndMandatoryCapture() {
  console.log('\n=== Giveaway: matchmaking, server-side mandatory capture, flag isolation ===');
  const timeControl = { initialSeconds: 300, incrementSeconds: 0 };

  // A Giveaway seeker must NOT be paired with a classic one (exact variant match only).
  const giveawaySeeker = await connect('Gia');
  const classicSeeker = await connect('Clay');
  check((await emitAck(giveawaySeeker, 'join_queue', { timeControl, isGiveaway: true })).ok === true, 'Gia queues for Giveaway');
  check((await emitAck(classicSeeker, 'join_queue', { timeControl })).ok === true, 'Clay queues for a classic game');
  await new Promise((r) => setTimeout(r, 400));
  let wronglyPaired = false;
  giveawaySeeker.once('match_found', () => (wronglyPaired = true));
  classicSeeker.once('match_found', () => (wronglyPaired = true));
  await new Promise((r) => setTimeout(r, 400));
  check(!wronglyPaired, 'a Giveaway seeker and a classic seeker are never paired with each other');
  await emitAck(giveawaySeeker, 'leave_queue', {});
  await emitAck(classicSeeker, 'leave_queue', {});
  giveawaySeeker.disconnect();
  classicSeeker.disconnect();

  // Giveaway cannot be combined with another variant — rejected, not silently resolved.
  const confused = await connect('Confused');
  const conflict = await emitAck(confused, 'join_queue', { timeControl, isGiveaway: true, isFogOfWar: true });
  check(conflict.ok === false && /cannot be combined/i.test(conflict.error), 'Giveaway + another variant flag is rejected on join_queue');
  const conflictChallenge = await emitAck(confused, 'create_challenge', { timeControl, isGiveaway: true, isChess960: true });
  check(conflictChallenge.ok === false, 'Giveaway + another variant flag is rejected on create_challenge too');
  confused.disconnect();

  const alice = await connect('Gwen');
  const bob = await connect('Gus');
  const [matchA, matchB] = await Promise.all([
    (async () => {
      const matchFound = waitFor(alice, 'match_found'); // BEFORE the emit — see waitFor's doc comment
      matchFound.catch(() => {}); // no unhandled rejection if the join fails first; the caller still sees it
      await emitAck(alice, 'join_queue', { timeControl, isGiveaway: true });
      return matchFound;
    })(),
    (async () => {
      await new Promise((r) => setTimeout(r, 150));
      const matchFound = waitFor(bob, 'match_found'); // BEFORE the emit — see waitFor's doc comment
      matchFound.catch(() => {}); // no unhandled rejection if the join fails first; the caller still sees it
      await emitAck(bob, 'join_queue', { timeControl, isGiveaway: true });
      return matchFound;
    })(),
  ]);
  check(matchA.roomId === matchB.roomId, 'two Giveaway seekers are paired');
  check(matchA.isGiveaway === true && matchB.isGiveaway === true, 'match_found tells both clients isGiveaway: true');
  check(matchA.isFogOfWar === false && matchA.isChess960 === false, 'and none of the other variant flags');

  const white = matchA.color === 'w' ? { socket: alice, name: 'Gwen' } : { socket: bob, name: 'Gus' };
  const black = matchA.color === 'b' ? { socket: alice, name: 'Gwen' } : { socket: bob, name: 'Gus' };
  const roomId = matchA.roomId;

  const move = async (who, from, to, promotion) => emitAck(who.socket, 'make_move', { roomId, from, to, promotion });
  check((await move(white, 'e2', 'e4')).ok === true, '1.e4 accepted (no capture exists yet)');
  check((await move(black, 'd7', 'd5')).ok === true, '1...d5 accepted');

  // Now exd5 is available, so every other move is illegal — the server must refuse it.
  const refused = await move(white, 'g1', 'f3');
  check(refused.ok === false && /capture is mandatory/i.test(refused.error), '2.Nf3 is REJECTED by the server while exd5 is available (mandatory capture)');
  check((await move(white, 'a2', 'a3')).ok === false, '2.a3 is rejected too');
  const blackSeesCapture = waitFor(black.socket, 'opponent_move');
  check((await move(white, 'e4', 'd5')).ok === true, '2.exd5 (the mandatory capture) is accepted');
  const seen = await blackSeesCapture;
  check(seen.san === 'exd5', 'Black receives exd5');

  // It is now Black's turn with Qxd5 / Nf6... mandatory: Qxd5 is the only capture.
  check((await move(black, 'g8', 'f6')).ok === false, "Black's non-capturing 2...Nf6 is rejected (Qxd5 is mandatory)");
  check((await move(black, 'd8', 'd5')).ok === true, '2...Qxd5 accepted');

  const whiteGameOver = waitFor(white.socket, 'game_over');
  const blackGameOver = waitFor(black.socket, 'game_over');
  check((await emitAck(white.socket, 'resign', { roomId })).ok === true, 'resignation still works in Giveaway');
  const [wr, br] = await Promise.all([whiteGameOver, blackGameOver]);
  check(wr.reason === 'resignation' && br.reason === 'resignation' && wr.winner === 'b', 'game_over reports the resignation (White resigned, so Black wins)');
  alice.disconnect();
  bob.disconnect();
}

async function testAtomicOnline() {
  console.log('\n=== Atomic: matchmaking, flag isolation, an exploded king ends the game ===');
  const timeControl = { initialSeconds: 300, incrementSeconds: 0 };

  const atomicSeeker = await connect('Ada');
  const classicSeeker = await connect('Cal');
  check((await emitAck(atomicSeeker, 'join_queue', { timeControl, isAtomic: true })).ok === true, 'Ada queues for Atomic');
  check((await emitAck(classicSeeker, 'join_queue', { timeControl })).ok === true, 'Cal queues for a classic game');
  let wronglyPaired = false;
  atomicSeeker.once('match_found', () => (wronglyPaired = true));
  classicSeeker.once('match_found', () => (wronglyPaired = true));
  await new Promise((r) => setTimeout(r, 600));
  check(!wronglyPaired, 'an Atomic seeker and a classic seeker are never paired with each other');
  await emitAck(atomicSeeker, 'leave_queue', {});
  await emitAck(classicSeeker, 'leave_queue', {});
  atomicSeeker.disconnect();
  classicSeeker.disconnect();

  const confused = await connect('Confused2');
  const conflict = await emitAck(confused, 'join_queue', { timeControl, isAtomic: true, isGiveaway: true });
  check(conflict.ok === false && /cannot be combined/i.test(conflict.error), 'Atomic + Giveaway is rejected on join_queue');
  check((await emitAck(confused, 'create_challenge', { timeControl, isAtomic: true, isFogOfWar: true })).ok === false, 'Atomic + another variant flag is rejected on create_challenge too');
  confused.disconnect();

  const alice = await connect('Atlas');
  const bob = await connect('Atom');
  const [matchA, matchB] = await Promise.all([
    (async () => {
      const matchFound = waitFor(alice, 'match_found'); // BEFORE the emit — see waitFor's doc comment
      matchFound.catch(() => {}); // no unhandled rejection if the join fails first; the caller still sees it
      await emitAck(alice, 'join_queue', { timeControl, isAtomic: true });
      return matchFound;
    })(),
    (async () => {
      await new Promise((r) => setTimeout(r, 150));
      const matchFound = waitFor(bob, 'match_found'); // BEFORE the emit — see waitFor's doc comment
      matchFound.catch(() => {}); // no unhandled rejection if the join fails first; the caller still sees it
      await emitAck(bob, 'join_queue', { timeControl, isAtomic: true });
      return matchFound;
    })(),
  ]);
  check(matchA.roomId === matchB.roomId, 'two Atomic seekers are paired');
  check(matchA.isAtomic === true && matchB.isAtomic === true && matchA.isGiveaway === false, 'match_found tells both clients isAtomic: true (and not Giveaway)');

  const white = matchA.color === 'w' ? { socket: alice } : { socket: bob };
  const black = matchA.color === 'b' ? { socket: alice } : { socket: bob };
  const roomId = matchA.roomId;
  const move = (who, from, to, promotion) => emitAck(who.socket, 'make_move', { roomId, from, to, promotion });

  check((await move(white, 'e2', 'e4')).ok === true, '1.e4 accepted');
  check((await move(black, 'e7', 'e5')).ok === true, '1...e5 accepted');
  check((await move(white, 'f1', 'c4')).ok === true, '2.Bc4 accepted');
  check((await move(black, 'b8', 'c6')).ok === true, '2...Nc6 accepted');
  check((await move(white, 'e1', 'f1')).ok === true, 'a king step is an ordinary legal move');
  check((await move(black, 'a7', 'a6')).ok === true, '...a6');
  check((await move(white, 'f1', 'e1')).ok === true, '...Ke1 back');
  check((await move(black, 'a6', 'a5')).ok === true, '...a5');

  const whiteOver = waitFor(white.socket, 'game_over');
  const blackOver = waitFor(black.socket, 'game_over');
  const bxf7 = await move(white, 'c4', 'f7');
  check(bxf7.ok === true && bxf7.san === 'Bxf7#', '3.Bxf7 explodes the black king on e8 and is written Bxf7#');
  const [wr, br] = await Promise.all([whiteOver, blackOver]);
  check(wr.reason === 'atomic' && wr.winner === 'w', 'game_over reason is atomic and White wins');
  check(br.reason === 'atomic' && br.winner === 'w', 'both players received the same outcome');
  alice.disconnect();
  bob.disconnect();
}

async function testDuckChessOnline() {
  console.log('\n=== Duck Chess: matchmaking, a turn is a move + the duck, a king capture ends the game ===');
  const timeControl = { initialSeconds: 300, incrementSeconds: 0 };

  const duckSeeker = await connect('Dora');
  const classicSeeker = await connect('Cyd');
  check((await emitAck(duckSeeker, 'join_queue', { timeControl, isDuckChess: true })).ok === true, 'Dora queues for Duck Chess');
  check((await emitAck(classicSeeker, 'join_queue', { timeControl })).ok === true, 'Cyd queues for a classic game');
  let wronglyPaired = false;
  duckSeeker.once('match_found', () => (wronglyPaired = true));
  classicSeeker.once('match_found', () => (wronglyPaired = true));
  await new Promise((r) => setTimeout(r, 600));
  check(!wronglyPaired, 'a Duck Chess seeker and a classic seeker are never paired with each other');
  await emitAck(duckSeeker, 'leave_queue', {});
  await emitAck(classicSeeker, 'leave_queue', {});
  duckSeeker.disconnect();
  classicSeeker.disconnect();

  const confused = await connect('Confused3');
  const conflict = await emitAck(confused, 'join_queue', { timeControl, isDuckChess: true, isAtomic: true });
  check(conflict.ok === false && /cannot be combined/i.test(conflict.error), 'Duck Chess + another variant is rejected on join_queue');
  check((await emitAck(confused, 'create_challenge', { timeControl, isDuckChess: true, isGiveaway: true })).ok === false, '...and on create_challenge');
  confused.disconnect();

  const alice = await connect('Duckie');
  const bob = await connect('Quack');
  const [matchA, matchB] = await Promise.all([
    (async () => {
      const matchFound = waitFor(alice, 'match_found'); // BEFORE the emit — see waitFor's doc comment
      matchFound.catch(() => {}); // no unhandled rejection if the join fails first; the caller still sees it
      await emitAck(alice, 'join_queue', { timeControl, isDuckChess: true });
      return matchFound;
    })(),
    (async () => {
      await new Promise((r) => setTimeout(r, 150));
      const matchFound = waitFor(bob, 'match_found'); // BEFORE the emit — see waitFor's doc comment
      matchFound.catch(() => {}); // no unhandled rejection if the join fails first; the caller still sees it
      await emitAck(bob, 'join_queue', { timeControl, isDuckChess: true });
      return matchFound;
    })(),
  ]);
  check(matchA.roomId === matchB.roomId, 'two Duck Chess seekers are paired');
  check(matchA.isDuckChess === true && matchB.isDuckChess === true && matchA.isAtomic === false, 'match_found tells both clients isDuckChess: true');

  const white = matchA.color === 'w' ? { socket: alice } : { socket: bob };
  const black = matchA.color === 'b' ? { socket: alice } : { socket: bob };
  const roomId = matchA.roomId;
  const turn = (who, from, to, duckTo) => emitAck(who.socket, 'make_move', { roomId, from, to, duckTo });

  const noDuck = await turn(white, 'e2', 'e4');
  check(noDuck.ok === false && /duck/i.test(noDuck.error), 'a move with no duck destination is refused');
  check((await turn(white, 'e2', 'e4', 'e4')).ok === false, 'a duck on an occupied square is refused');
  const blackSees = waitFor(black.socket, 'opponent_move');
  const first = await turn(white, 'e2', 'e4', 'a6');
  check(first.ok === true && first.duckSquare === 'a6', '1.e4 with the duck placed on a6 is accepted as one turn');
  const seen = await blackSees;
  check(seen.san === 'e4' && seen.duck === 'a6' && seen.duckSquare === 'a6', 'Black receives the move and the duck together');
  check((await turn(black, 'a7', 'a6', 'a5')).ok === false, 'Black cannot push a7-a6: the duck is on a6');
  check((await turn(black, 'f7', 'f5', 'a6')).ok === false, 'the duck may not stay where it is');
  check((await turn(black, 'f7', 'f5', 'a5')).ok === true, '1...f5 (duck to a5)');
  check((await turn(white, 'd1', 'h5', 'a4')).ok === true, '2.Qh5 (duck to a4) — the queen now looks down the h5-e8 diagonal');
  check((await turn(black, 'h7', 'h6', 'a3')).ok === true, '2...h6 (duck to a3) — Black ignores the attack, there is no check');

  const whiteOver = waitFor(white.socket, 'game_over');
  const blackOver = waitFor(black.socket, 'game_over');
  const win = await turn(white, 'h5', 'e8');
  check(win.ok === true && win.san === 'Qxe8', '3.Qxe8 captures the king and needs no duck');
  const [wr, br] = await Promise.all([whiteOver, blackOver]);
  check(wr.reason === 'duckChess' && wr.winner === 'w' && br.reason === 'duckChess' && br.winner === 'w', 'both players get game_over {reason: duckChess, winner: white}');
  alice.disconnect();
  bob.disconnect();
}

async function testRacingKingsOnline() {
  console.log('\n=== Racing Kings: matchmaking, the start position, a checking move is refused, rejoin, resignation ===');
  const timeControl = { initialSeconds: 300, incrementSeconds: 0 };
  const RK_FEN = '8/8/8/8/8/8/krbnNBRK/qrbnNBRQ w - - 0 1';

  const rkSeeker = await connect('Rita');
  const classicSeeker = await connect('Clive');
  check((await emitAck(rkSeeker, 'join_queue', { timeControl, isRacingKings: true })).ok === true, 'Rita queues for Racing Kings');
  check((await emitAck(classicSeeker, 'join_queue', { timeControl })).ok === true, 'Clive queues for a classic game');
  let wronglyPaired = false;
  rkSeeker.once('match_found', () => (wronglyPaired = true));
  classicSeeker.once('match_found', () => (wronglyPaired = true));
  await new Promise((r) => setTimeout(r, 600));
  check(!wronglyPaired, 'a Racing Kings seeker and a classic seeker are never paired with each other');
  await emitAck(rkSeeker, 'leave_queue', {});
  await emitAck(classicSeeker, 'leave_queue', {});
  rkSeeker.disconnect();
  classicSeeker.disconnect();

  const confused = await connect('Confused5');
  const conflict = await emitAck(confused, 'join_queue', { timeControl, isRacingKings: true, isHorde: true });
  check(conflict.ok === false && /cannot be combined/i.test(conflict.error), 'Racing Kings + another variant is rejected on join_queue');
  check((await emitAck(confused, 'create_challenge', { timeControl, isRacingKings: true, isAtomic: true })).ok === false, '...and on create_challenge');
  confused.disconnect();

  const alice = await connect('Rhea');
  const bob = await connect('Rory');
  const [matchA, matchB] = await Promise.all([
    (async () => {
      const matchFound = waitFor(alice, 'match_found'); // BEFORE the emit — see waitFor's doc comment
      matchFound.catch(() => {});
      await emitAck(alice, 'join_queue', { timeControl, isRacingKings: true });
      return matchFound;
    })(),
    (async () => {
      await new Promise((r) => setTimeout(r, 150));
      const matchFound = waitFor(bob, 'match_found'); // BEFORE the emit
      matchFound.catch(() => {});
      await emitAck(bob, 'join_queue', { timeControl, isRacingKings: true });
      return matchFound;
    })(),
  ]);
  check(matchA.roomId === matchB.roomId, 'two Racing Kings seekers are paired');
  check(matchA.isRacingKings === true && matchB.isRacingKings === true && matchA.isHorde === false, 'match_found tells both clients isRacingKings: true');
  check(matchA.fen === RK_FEN && matchB.fen === RK_FEN, 'both start from the standard Racing Kings position');

  const white = matchA.color === 'w' ? { socket: alice } : { socket: bob };
  const black = matchA.color === 'b' ? { socket: alice } : { socket: bob };
  const roomId = matchA.roomId;
  const turn = (who, from, to) => emitAck(who.socket, 'make_move', { roomId, from, to });

  check((await turn(white, 'e2', 'c1')).ok === false, 'Nxc1 is refused: it would give check to the king on a2');
  const blackSees = waitFor(black.socket, 'opponent_move');
  const first = await turn(white, 'e2', 'g3');
  check(first.ok === true && first.san === 'Ng3', '1.Ng3 is accepted');
  const seen = await blackSees;
  check(seen.san === 'Ng3' && seen.fen === '8/8/8/8/8/6N1/krbn1BRK/qrbnNBRQ b - - 1 1', 'Black receives the move and the exact resulting position');

  // A spectator and a rejoin must both be told it is a Racing Kings game.
  const watcher = await connect('RKWatcher');
  const spectate = await emitAck(watcher, 'spectate_game', { roomId });
  check(spectate.ok === true && spectate.state.isRacingKings === true, 'a spectator is told it is a Racing Kings game');
  watcher.disconnect();
  const blackMatch = matchA.color === 'b' ? matchA : matchB;
  const whiteSeesDrop = waitFor(white.socket, 'opponent_disconnected');
  black.socket.disconnect();
  await whiteSeesDrop;
  const back = await connect('RKBlack (reconnected)');
  const rejoin = await emitAck(back, 'rejoin_game', { roomId, playerToken: blackMatch.playerToken });
  check(rejoin.ok === true && rejoin.state.isRacingKings === true, 'a rejoin answer says it is a Racing Kings game');
  black.socket = back;

  const whiteOver = waitFor(white.socket, 'game_over');
  const blackOver = waitFor(black.socket, 'game_over');
  const resign = await emitAck(black.socket, 'resign', { roomId });
  check(resign.ok === true, 'Black resigns');
  const [wr, br] = await Promise.all([whiteOver, blackOver]);
  check(wr.reason === 'resignation' && wr.winner === 'w' && br.reason === 'resignation', 'both players get game_over {resignation, winner: white}');
  alice.disconnect();
  bob.disconnect();
}

/**
 * From Position online (command #53): a DIRECT CHALLENGE starts a game from the challenger's FEN; the queue and tournaments refuse a FEN.
 * Black is to move in the start position (after 1.f3 e5 2.g4 White has weakened the king): Black's first move is the mate Qh4#.
 */
async function testFromPositionOnline() {
  console.log('\n=== From Position: a challenge from a Black-to-move FEN (moves, result, rejoin keeps the FEN); the queue and tournaments refuse it ===');
  const timeControl = { initialSeconds: 300, incrementSeconds: 0 };
  const MATE_FEN = 'rnbqkbnr/pppp1ppp/8/4p3/6P1/5P2/PPPPP2P/RNBQKBNR b KQkq - 0 2';
  const QUIET_FEN = '4k3/pppp4/8/8/8/8/4PPPP/4K3 b - - 0 7';

  const refuser = await connect('FPRefuser');
  const queued = await emitAck(refuser, 'join_queue', { timeControl, initialFen: MATE_FEN });
  check(queued.ok === false && /direct challenge/i.test(queued.error), 'join_queue refuses a From Position payload (not in Quick Match)');
  const tournament = await emitAck(refuser, 'create_tournament', { name: 'FP cup', timeControl, initialFen: MATE_FEN });
  check(tournament.ok === false && /direct challenge/i.test(tournament.error), 'create_tournament refuses a From Position payload (not in tournaments)');
  const withVariant = await emitAck(refuser, 'create_challenge', { timeControl, initialFen: MATE_FEN, isAtomic: true });
  check(withVariant.ok === false && /variant/i.test(withVariant.error), 'a From Position challenge cannot carry a variant flag');
  for (const [name, bad] of [
    ['garbage', 'not a fen'],
    ['a missing king', '8/8/8/8/8/8/8/4K3 w - - 0 1'],
    ['the side not to move in check', '4k3/8/8/8/8/8/4q3/4K2R b K - 0 1'],
    ['a castling right without the rook', '4k3/8/8/8/8/8/8/4K3 w K - 0 1'],
    ['an en passant square with no pawn', '4k3/8/8/8/8/8/8/4K3 w - e6 0 1'],
    ['an already checkmated position', '7k/6Q1/6K1/8/8/8/8/8 b - - 0 1'],
    ['an already stalemated position', '7k/5Q2/8/6K1/8/8/8/8 b - - 0 1'],
    ['bare kings (a draw)', '4k3/8/8/8/8/8/8/4K3 w - - 0 1'],
    ['a non-string', 42],
  ]) {
    const refused = await emitAck(refuser, 'create_challenge', { timeControl, initialFen: bad });
    check(refused.ok === false && typeof refused.error === 'string' && refused.error.length > 0, `create_challenge refuses ${name} with a message (${refused.error})`);
  }
  refuser.disconnect();

  const startGame = async (hostName, guestName, fen) => {
    const host = await connect(hostName);
    const guest = await connect(guestName);
    const created = await emitAck(host, 'create_challenge', { timeControl, initialFen: fen });
    check(created.ok === true && typeof created.code === 'string', `${hostName} creates a From Position challenge`);
    const hostMatch = waitFor(host, 'match_found'); // BEFORE the emit that provokes it -- see waitFor's doc comment
    hostMatch.catch(() => {});
    const guestMatch = waitFor(guest, 'match_found');
    guestMatch.catch(() => {});
    check((await emitAck(guest, 'join_challenge', { code: created.code })).ok === true, `${guestName} joins by code`);
    const [hm, gm] = await Promise.all([hostMatch, guestMatch]);
    return { host, guest, hm, gm };
  };

  // Game 1: the mate. Black moves first.
  {
    const { host, guest, hm, gm } = await startGame('FPHost', 'FPGuest', MATE_FEN);
    check(hm.roomId === gm.roomId && hm.fen === MATE_FEN && gm.fen === MATE_FEN, 'both players start from the challenger\'s FEN');
    check(hm.isFromPosition === true && gm.isFromPosition === true && hm.isChess960 === false && hm.isSetupChess === false, 'match_found says isFromPosition and no variant');
    const black = hm.color === 'b' ? { socket: host } : { socket: guest };
    const white = hm.color === 'b' ? { socket: guest } : { socket: host };
    const roomId = hm.roomId;
    check((await emitAck(white.socket, 'make_move', { roomId, from: 'e2', to: 'e4' })).ok === false, 'White cannot move first: it is Black to move');
    const whiteOver = waitFor(white.socket, 'game_over');
    const blackOver = waitFor(black.socket, 'game_over');
    const mate = await emitAck(black.socket, 'make_move', { roomId, from: 'd8', to: 'h4' });
    check(mate.ok === true && mate.san === 'Qh4#', 'Black plays Qh4#');
    const [wo, bo] = await Promise.all([whiteOver, blackOver]);
    check(wo.reason === 'checkmate' && wo.winner === 'b' && bo.winner === 'b', 'both get game_over {checkmate, winner: black}');
    host.disconnect();
    guest.disconnect();
  }

  // Game 2: a quiet position; rejoin and spectate keep the start FEN.
  {
    const { host, guest, hm, gm } = await startGame('FPHost2', 'FPGuest2', QUIET_FEN);
    check(hm.fen === QUIET_FEN && gm.fen === QUIET_FEN, 'a position with a different shape also starts exactly as sent');
    const blackMatch = hm.color === 'b' ? hm : gm;
    const black = hm.color === 'b' ? { socket: host } : { socket: guest };
    const white = hm.color === 'b' ? { socket: guest } : { socket: host };
    const roomId = hm.roomId;
    const whiteSees = waitFor(white.socket, 'opponent_move');
    const first = await emitAck(black.socket, 'make_move', { roomId, from: 'a7', to: 'a5' });
    check(first.ok === true && first.san === 'a5', 'Black plays a5 first');
    await whiteSees;
    const second = await emitAck(white.socket, 'make_move', { roomId, from: 'e2', to: 'e4' });
    check(second.ok === true, 'White answers e4');

    const watcher = await connect('FPWatcher');
    const spectate = await emitAck(watcher, 'spectate_game', { roomId });
    check(spectate.ok === true && spectate.state.initialFen === QUIET_FEN && spectate.state.isFromPosition === true, 'a spectator is told the start FEN and that it is From Position');
    check(spectate.state.moves.length === 2 && spectate.state.turn === 'b', 'the spectator sees both moves and Black to move');
    watcher.disconnect();

    const whiteSeesDrop = waitFor(white.socket, 'opponent_disconnected');
    black.socket.disconnect();
    await whiteSeesDrop;
    const back = await connect('FPBlack (reconnected)');
    const rejoin = await emitAck(back, 'rejoin_game', { roomId, playerToken: blackMatch.playerToken });
    check(rejoin.ok === true && rejoin.state.initialFen === QUIET_FEN && rejoin.state.isFromPosition === true, 'rejoin keeps the start FEN and the From Position flag');
    check(rejoin.state.moves.length === 2 && rejoin.state.turn === 'b' && rejoin.state.color === 'b', 'rejoin returns the moves so far and Black to move');

    const whiteOver = waitFor(white.socket, 'game_over');
    check((await emitAck(back, 'resign', { roomId })).ok === true, 'Black resigns after the rejoin');
    const wr = await whiteOver;
    check(wr.reason === 'resignation' && wr.winner === 'w', 'White gets game_over {resignation, winner: white}');
    host.disconnect();
    guest.disconnect();
    back.disconnect();
  }
}

async function testTorpedoOnline() {
  console.log('\n=== Torpedo: matchmaking, challenge, a pawn steps two squares from any rank, en passant after it, rejoin, resignation ===');
  const timeControl = { initialSeconds: 300, incrementSeconds: 0 };
  const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

  const torpedoSeeker = await connect('Tora');
  const classicSeeker = await connect('Clea');
  check((await emitAck(torpedoSeeker, 'join_queue', { timeControl, isTorpedo: true })).ok === true, 'Tora queues for Torpedo');
  check((await emitAck(classicSeeker, 'join_queue', { timeControl })).ok === true, 'Clea queues for a classic game');
  let wronglyPaired = false;
  torpedoSeeker.once('match_found', () => (wronglyPaired = true));
  classicSeeker.once('match_found', () => (wronglyPaired = true));
  await new Promise((r) => setTimeout(r, 600));
  check(!wronglyPaired, 'a Torpedo seeker and a classic seeker are never paired with each other');
  await emitAck(torpedoSeeker, 'leave_queue', {});
  await emitAck(classicSeeker, 'leave_queue', {});
  torpedoSeeker.disconnect();
  classicSeeker.disconnect();

  const confused = await connect('Confused6');
  const conflict = await emitAck(confused, 'join_queue', { timeControl, isTorpedo: true, isRacingKings: true });
  check(conflict.ok === false && /cannot be combined/i.test(conflict.error), 'Torpedo + another variant is rejected on join_queue');
  check((await emitAck(confused, 'create_challenge', { timeControl, isTorpedo: true, isChess960: true })).ok === false, '...and on create_challenge');
  confused.disconnect();

  // A challenge carries the variant to the joiner.
  const host = await connect('Torhost');
  const guest = await connect('Torguest');
  const created = await emitAck(host, 'create_challenge', { timeControl, isTorpedo: true });
  check(created.ok === true && typeof created.code === 'string', 'a Torpedo challenge is created');
  const hostMatch = waitFor(host, 'match_found'); // BEFORE the emit that provokes it -- see waitFor's doc comment
  hostMatch.catch(() => {});
  const guestMatch = waitFor(guest, 'match_found');
  guestMatch.catch(() => {});
  check((await emitAck(guest, 'join_challenge', { code: created.code })).ok === true, 'the guest joins by code');
  const [hm, gm] = await Promise.all([hostMatch, guestMatch]);
  check(hm.isTorpedo === true && gm.isTorpedo === true, 'both sides of a challenge are told isTorpedo: true');
  host.disconnect();
  guest.disconnect();

  const alice = await connect('Torin');
  const bob = await connect('Torben');
  const [matchA, matchB] = await Promise.all([
    (async () => {
      const matchFound = waitFor(alice, 'match_found'); // BEFORE the emit -- see waitFor's doc comment
      matchFound.catch(() => {});
      await emitAck(alice, 'join_queue', { timeControl, isTorpedo: true });
      return matchFound;
    })(),
    (async () => {
      await new Promise((r) => setTimeout(r, 150));
      const matchFound = waitFor(bob, 'match_found'); // BEFORE the emit
      matchFound.catch(() => {});
      await emitAck(bob, 'join_queue', { timeControl, isTorpedo: true });
      return matchFound;
    })(),
  ]);
  check(matchA.roomId === matchB.roomId, 'two Torpedo seekers are paired');
  check(matchA.isTorpedo === true && matchB.isTorpedo === true && matchA.isRacingKings === false && matchA.isHorde === false, 'match_found tells both clients isTorpedo: true');
  check(matchA.fen === START_FEN && matchB.fen === START_FEN, 'both start from the ordinary chess position');

  const white = matchA.color === 'w' ? { socket: alice } : { socket: bob };
  const black = matchA.color === 'b' ? { socket: alice } : { socket: bob };
  const roomId = matchA.roomId;
  const turn = (who, from, to) => emitAck(who.socket, 'make_move', { roomId, from, to });

  check((await turn(white, 'd2', 'd3')).ok === true, '1.d3 (an ordinary one-square step)');
  check((await turn(black, 'd7', 'd5')).ok === true, '1...d5 (the ordinary double step from the home rank)');
  check((await turn(white, 'd3', 'd5')).ok === false, '2.d3-d5 is refused: a pawn never jumps, and d5 is occupied');
  check((await turn(white, 'a2', 'a3')).ok === true, '2.a3');
  check((await turn(black, 'e7', 'e5')).ok === true, '2...e5');
  check((await turn(white, 'h2', 'h3')).ok === true, '3.h3');

  // THE TORPEDO RULE: Black's pawn on e5 steps to e3 -- two squares from the FIFTH rank.
  const whiteSees = waitFor(white.socket, 'opponent_move');
  const torpedoStep = await turn(black, 'e5', 'e3');
  check(torpedoStep.ok === true, '3...e3: a pawn that is not on its home rank steps two squares');
  const seen = await whiteSees;
  check(seen.fen === 'rnbqkbnr/ppp2ppp/8/3p4/8/P2Pp2P/1PP1PPP1/RNBQKBNR w KQkq e4 0 4', 'White receives the exact position, with the en passant square e4 on the FOURTH rank');

  // En passant works after the torpedo step: d3 takes the pawn on e3 as if it had stopped on e4.
  const blackSees = waitFor(black.socket, 'opponent_move');
  const enPassant = await turn(white, 'd3', 'e4');
  check(enPassant.ok === true && enPassant.san === 'dxe4', '4.dxe4 en passant is accepted');
  const seenEp = await blackSees;
  check(seenEp.fen === 'rnbqkbnr/ppp2ppp/8/3p4/4P3/P6P/1PP1PPP1/RNBQKBNR b KQkq - 0 4', 'Black receives the position with the torpedo pawn gone from e3');

  // A spectator and a rejoin must both be told it is a Torpedo game.
  const watcher = await connect('TorpedoWatcher');
  const spectate = await emitAck(watcher, 'spectate_game', { roomId });
  check(spectate.ok === true && spectate.state.isTorpedo === true, 'a spectator is told it is a Torpedo game');
  watcher.disconnect();
  const blackMatch = matchA.color === 'b' ? matchA : matchB;
  const whiteSeesDrop = waitFor(white.socket, 'opponent_disconnected');
  black.socket.disconnect();
  await whiteSeesDrop;
  const back = await connect('TorpedoBlack (reconnected)');
  const rejoin = await emitAck(back, 'rejoin_game', { roomId, playerToken: blackMatch.playerToken });
  check(rejoin.ok === true && rejoin.state.isTorpedo === true, 'a rejoin answer says it is a Torpedo game');
  black.socket = back;

  const whiteOver = waitFor(white.socket, 'game_over');
  const blackOver = waitFor(black.socket, 'game_over');
  const resign = await emitAck(black.socket, 'resign', { roomId });
  check(resign.ok === true, 'Black resigns');
  const [wr, br] = await Promise.all([whiteOver, blackOver]);
  check(wr.reason === 'resignation' && wr.winner === 'w' && br.reason === 'resignation', 'both players get game_over {resignation, winner: white}');
  alice.disconnect();
  bob.disconnect();
}

async function testKnightmateOnline() {
  console.log('\n=== Knightmate: matchmaking, challenge, royal knight + commoner notation, promotion on the wire (q/r/b/m, never n), rejoin, resignation ===');
  const timeControl = { initialSeconds: 300, incrementSeconds: 0 };
  const KNIGHTMATE_FEN = 'rmbqkbmr/pppppppp/8/8/8/8/PPPPPPPP/RMBQKBMR w KQkq - 0 1';

  const kmSeeker = await connect('Kima');
  const classicSeeker = await connect('Clea7');
  check((await emitAck(kmSeeker, 'join_queue', { timeControl, isKnightmate: true })).ok === true, 'Kima queues for Knightmate');
  check((await emitAck(classicSeeker, 'join_queue', { timeControl })).ok === true, 'Clea7 queues for a classic game');
  let wronglyPaired = false;
  kmSeeker.once('match_found', () => (wronglyPaired = true));
  classicSeeker.once('match_found', () => (wronglyPaired = true));
  await new Promise((r) => setTimeout(r, 600));
  check(!wronglyPaired, 'a Knightmate seeker and a classic seeker are never paired with each other');
  await emitAck(kmSeeker, 'leave_queue', {});
  await emitAck(classicSeeker, 'leave_queue', {});
  kmSeeker.disconnect();
  classicSeeker.disconnect();

  const confused = await connect('Confused7');
  const conflict = await emitAck(confused, 'join_queue', { timeControl, isKnightmate: true, isTorpedo: true });
  check(conflict.ok === false && /cannot be combined/i.test(conflict.error), 'Knightmate + another variant is rejected on join_queue');
  check((await emitAck(confused, 'create_challenge', { timeControl, isKnightmate: true, isChess960: true })).ok === false, '...and on create_challenge');
  confused.disconnect();

  // A challenge carries the variant to the joiner.
  const host = await connect('Kmhost');
  const guest = await connect('Kmguest');
  const created = await emitAck(host, 'create_challenge', { timeControl, isKnightmate: true });
  check(created.ok === true && typeof created.code === 'string', 'a Knightmate challenge is created');
  const hostMatch = waitFor(host, 'match_found'); // BEFORE the emit that provokes it -- see waitFor's doc comment
  hostMatch.catch(() => {});
  const guestMatch = waitFor(guest, 'match_found');
  guestMatch.catch(() => {});
  check((await emitAck(guest, 'join_challenge', { code: created.code })).ok === true, 'the guest joins by code');
  const [hm, gm] = await Promise.all([hostMatch, guestMatch]);
  check(hm.isKnightmate === true && gm.isKnightmate === true && hm.fen === KNIGHTMATE_FEN, 'both sides of a challenge are told isKnightmate: true, with the Knightmate position');
  host.disconnect();
  guest.disconnect();

  const alice = await connect('Kimon');
  const bob = await connect('Kimberly');
  const [matchA, matchB] = await Promise.all([
    (async () => {
      const matchFound = waitFor(alice, 'match_found'); // BEFORE the emit -- see waitFor's doc comment
      matchFound.catch(() => {});
      await emitAck(alice, 'join_queue', { timeControl, isKnightmate: true });
      return matchFound;
    })(),
    (async () => {
      await new Promise((r) => setTimeout(r, 150));
      const matchFound = waitFor(bob, 'match_found'); // BEFORE the emit
      matchFound.catch(() => {});
      await emitAck(bob, 'join_queue', { timeControl, isKnightmate: true });
      return matchFound;
    })(),
  ]);
  check(matchA.roomId === matchB.roomId, 'two Knightmate seekers are paired');
  check(matchA.isKnightmate === true && matchB.isKnightmate === true && matchA.isTorpedo === false && matchA.isRacingKings === false && matchA.isHorde === false, 'match_found tells both clients isKnightmate: true');
  check(matchA.fen === KNIGHTMATE_FEN && matchB.fen === KNIGHTMATE_FEN, 'both start from the Knightmate position');

  const white = matchA.color === 'w' ? { socket: alice } : { socket: bob };
  const black = matchA.color === 'b' ? { socket: alice } : { socket: bob };
  const roomId = matchA.roomId;
  const turn = (who, from, to, promotion) => emitAck(who.socket, 'make_move', { roomId, from, to, ...(promotion ? { promotion } : {}) });

  check((await turn(black, 'e8', 'f6')).ok === false, 'Black cannot move out of turn');
  check((await turn(white, 'e1', 'e2')).ok === false, 'the royal knight cannot step like a king (e1-e2 is refused)');
  const kf3 = await turn(white, 'e1', 'f3');
  check(kf3.ok === true && kf3.san === 'Kf3', '1.Kf3: the royal knight moves like a knight and is written K');
  check((await turn(black, 'e8', 'f6')).san === 'Kf6', '1...Kf6');
  check((await turn(white, 'a2', 'a4')).ok === true, '2.a4');
  check((await turn(black, 'b7', 'b5')).ok === true, '2...b5');
  check((await turn(white, 'a4', 'b5')).san === 'axb5', '3.axb5');
  check((await turn(black, 'a7', 'a6')).ok === true, '3...a6');
  check((await turn(white, 'b5', 'a6')).san === 'bxa6', '4.bxa6');
  check((await turn(black, 'h7', 'h6')).ok === true, '4...h6');
  check((await turn(white, 'a6', 'a7')).san === 'a7', '5.a7');
  check((await turn(black, 'h6', 'h5')).ok === true, '5...h5');
  const blackSeesPromotion = waitFor(black.socket, 'opponent_move'); // BEFORE the move that provokes it

  // PROMOTION ON THE WIRE: queen / rook / bishop / commoner exist, a knight (or a king) does not.
  check((await turn(white, 'a7', 'b8', 'n')).ok === false, '6.axb8=N is refused: there are no ordinary knights in Knightmate');
  check((await turn(white, 'a7', 'b8', 'k')).ok === false, '6.axb8=K is refused');
  const promoted = await turn(white, 'a7', 'b8', 'm');
  check(promoted.ok === true && promoted.san === 'axb8=M', '6.axb8=M: promotion to a COMMONER is accepted and written "=M"');
  const seenPromotion = await blackSeesPromotion;
  check(seenPromotion.promotion === 'm' && seenPromotion.san === 'axb8=M' && seenPromotion.fen.startsWith('rMbq1bmr/'), 'Black receives opponent_move {promotion: "m", san: "axb8=M"} and the FEN with the white commoner "M"');

  // A spectator and a rejoin must both be told it is a Knightmate game.
  const watcher = await connect('KnightmateWatcher');
  const spectate = await emitAck(watcher, 'spectate_game', { roomId });
  check(spectate.ok === true && spectate.state.isKnightmate === true, 'a spectator is told it is a Knightmate game');
  check(spectate.state.moves.at(-1).promotion === 'm' && spectate.state.moves.at(-1).san === 'axb8=M', 'the spectator history carries promotion "m" and "axb8=M"');
  watcher.disconnect();
  const blackMatch = matchA.color === 'b' ? matchA : matchB;
  const whiteSeesDrop = waitFor(white.socket, 'opponent_disconnected');
  black.socket.disconnect();
  await whiteSeesDrop;
  const back = await connect('KnightmateBlack (reconnected)');
  const rejoin = await emitAck(back, 'rejoin_game', { roomId, playerToken: blackMatch.playerToken });
  check(rejoin.ok === true && rejoin.state.isKnightmate === true, 'a rejoin answer says it is a Knightmate game');
  black.socket = back;

  const whiteOver = waitFor(white.socket, 'game_over');
  const blackOver = waitFor(black.socket, 'game_over');
  const resign = await emitAck(black.socket, 'resign', { roomId });
  check(resign.ok === true, 'Black resigns');
  const [wr, br] = await Promise.all([whiteOver, blackOver]);
  check(wr.reason === 'resignation' && wr.winner === 'w' && br.reason === 'resignation', 'both players get game_over {resignation, winner: white}');
  alice.disconnect();
  bob.disconnect();
}

async function testCapablancaOnline() {
  console.log('\n=== Capablanca / Capablanca Random: own queues, conflicts, a challenge, a game to mate on the 10 x 8 board, the CRC start shared by players + spectator ===');
  const timeControl = { initialSeconds: 300, incrementSeconds: 0 };
  const CAPABLANCA_FEN = 'rnabqkbcnr/pppppppppp/10/10/10/10/PPPPPPPPPP/RNABQKBCNR w KQkq - 0 1';
  const pair = async (nameA, nameB, flags) => {
    const a = await connect(nameA);
    const b = await connect(nameB);
    const [ma, mb] = await Promise.all([
      (async () => {
        const found = waitFor(a, 'match_found'); // BEFORE the emit -- see waitFor's doc comment
        found.catch(() => {});
        await emitAck(a, 'join_queue', { timeControl, ...flags });
        return found;
      })(),
      (async () => {
        await new Promise((r) => setTimeout(r, 150));
        const found = waitFor(b, 'match_found');
        found.catch(() => {});
        await emitAck(b, 'join_queue', { timeControl, ...flags });
        return found;
      })(),
    ]);
    return { a, b, ma, mb };
  };

  // Capablanca, Capablanca Random and classic are three different queues.
  const capaSeeker = await connect('Capa1');
  const crcSeeker = await connect('Crc1');
  const classicSeeker = await connect('Clea8');
  check((await emitAck(capaSeeker, 'join_queue', { timeControl, isCapablanca: true })).ok === true, 'Capa1 queues for Capablanca');
  check((await emitAck(crcSeeker, 'join_queue', { timeControl, isCapablancaRandom: true })).ok === true, 'Crc1 queues for Capablanca Random');
  check((await emitAck(classicSeeker, 'join_queue', { timeControl })).ok === true, 'Clea8 queues for a classic game');
  let wronglyPaired = false;
  for (const s of [capaSeeker, crcSeeker, classicSeeker]) s.once('match_found', () => (wronglyPaired = true));
  await new Promise((r) => setTimeout(r, 600));
  check(!wronglyPaired, 'Capablanca, Capablanca Random and classic seekers are never paired with each other');
  for (const s of [capaSeeker, crcSeeker, classicSeeker]) {
    await emitAck(s, 'leave_queue', {});
    s.disconnect();
  }

  const confused = await connect('Confused8');
  const conflict = await emitAck(confused, 'join_queue', { timeControl, isCapablanca: true, isCapablancaRandom: true });
  check(conflict.ok === false && /cannot be combined/i.test(conflict.error), 'Capablanca + Capablanca Random is rejected on join_queue');
  check((await emitAck(confused, 'join_queue', { timeControl, isCapablancaRandom: true, isChess960: true })).ok === false, 'Capablanca Random + Chess960 is rejected');
  check((await emitAck(confused, 'create_challenge', { timeControl, isCapablanca: true, isKnightmate: true })).ok === false, '...and on create_challenge');
  confused.disconnect();

  // A challenge carries the variant to the joiner.
  const host = await connect('Capahost');
  const guest = await connect('Capaguest');
  const created = await emitAck(host, 'create_challenge', { timeControl, isCapablanca: true });
  check(created.ok === true, 'a Capablanca challenge is created');
  const hostMatch = waitFor(host, 'match_found');
  hostMatch.catch(() => {});
  const guestMatch = waitFor(guest, 'match_found');
  guestMatch.catch(() => {});
  check((await emitAck(guest, 'join_challenge', { code: created.code })).ok === true, 'the guest joins by code');
  const [hm, gm] = await Promise.all([hostMatch, guestMatch]);
  check(hm.isCapablanca === true && gm.isCapablanca === true && hm.isCapablancaRandom === false && hm.fen === CAPABLANCA_FEN && gm.fen === CAPABLANCA_FEN, 'both sides of a challenge are told isCapablanca: true, with the 10 x 8 position');
  host.disconnect();
  guest.disconnect();

  // A whole Capablanca game to checkmate through the queue: 1.Ab3 f6 2.Axg8 Cf7 3.Axh7#.
  const game = await pair('Capablanca', 'Capablanco', { isCapablanca: true });
  check(game.ma.roomId === game.mb.roomId && game.ma.isCapablanca === true && game.mb.isCapablanca === true && game.ma.fen === CAPABLANCA_FEN, 'two Capablanca seekers are paired, from the 10 x 8 position');
  const white = game.ma.color === 'w' ? game.a : game.b;
  const black = game.ma.color === 'w' ? game.b : game.a;
  const turn = (socket, from, to, promotion) => emitAck(socket, 'make_move', { roomId: game.ma.roomId, from, to, ...(promotion ? { promotion } : {}) });
  check((await turn(white, 'c1', 'c2')).ok === false, 'an illegal move (the archbishop cannot step straight) is refused');
  check((await turn(white, 'c1', 'b3')).san === 'Ab3', '1.Ab3: the archbishop jumps like a knight');
  check((await turn(black, 'f7', 'f6')).ok === true, '1...f6');
  check((await turn(white, 'b3', 'g8')).san === 'Axg8', '2.Axg8: and slides like a bishop');
  check((await turn(black, 'h8', 'f7')).san === 'Cf7', '2...Cf7: the chancellor jumps like a knight');
  const whiteOver = waitFor(white, 'game_over');
  const blackOver = waitFor(black, 'game_over');
  check((await turn(white, 'g8', 'h7')).san === 'Axh7#', '3.Axh7#');
  const [wo, bo] = await Promise.all([whiteOver, blackOver]);
  check(wo.reason === 'checkmate' && wo.winner === 'w' && bo.winner === 'w', 'both players get game_over {checkmate, winner: white}');
  game.a.disconnect();
  game.b.disconnect();

  // Capablanca Random: the server picks the start; both players and a spectator get the same one, and the rejoin replays from it.
  const crc = await pair('Crcalice', 'Crcbob', { isCapablancaRandom: true });
  check(crc.ma.isCapablancaRandom === true && crc.mb.isCapablancaRandom === true && crc.ma.isCapablanca === false, 'match_found tells both clients isCapablancaRandom: true');
  const ranks = crc.ma.fen.split(' ')[0].split('/');
  check(crc.ma.fen === crc.mb.fen && ranks.length === 8 && ranks[1] === 'pppppppppp' && ranks[0] === ranks[7].toLowerCase(), 'both players get the SAME server-chosen CRC start, Black mirroring White');
  const watcher = await connect('CrcWatcher');
  const spectate = await emitAck(watcher, 'spectate_game', { roomId: crc.ma.roomId });
  check(spectate.ok === true && spectate.state.isCapablancaRandom === true && spectate.state.fen === crc.ma.fen && spectate.state.initialFen === crc.ma.fen, 'a spectator gets the same start FEN');
  watcher.disconnect();
  const crcWhite = crc.ma.color === 'w' ? crc.a : crc.b;
  check((await emitAck(crcWhite, 'make_move', { roomId: crc.ma.roomId, from: 'a2', to: 'a3' })).ok === true, 'White plays a pawn move');
  const crcBlackMatch = crc.ma.color === 'b' ? crc.ma : crc.mb;
  const crcBlackSocket = crc.ma.color === 'b' ? crc.a : crc.b;
  const whiteSeesDrop = waitFor(crcWhite, 'opponent_disconnected');
  crcBlackSocket.disconnect();
  await whiteSeesDrop;
  const back = await connect('CrcBlack (reconnected)');
  const rejoin = await emitAck(back, 'rejoin_game', { roomId: crc.ma.roomId, playerToken: crcBlackMatch.playerToken });
  check(rejoin.ok === true && rejoin.state.isCapablancaRandom === true && rejoin.state.initialFen === crc.ma.fen && rejoin.state.moves.length === 1, 'a rejoin gets the CRC start and the move list');
  const resignOver = waitFor(crcWhite, 'game_over');
  check((await emitAck(back, 'resign', { roomId: crc.ma.roomId })).ok === true, 'Black resigns');
  const ro = await resignOver;
  check(ro.reason === 'resignation' && ro.winner === 'w', 'White gets game_over {resignation, winner: white}');
  crcWhite.disconnect();
  back.disconnect();
}

async function testHordeOnline() {
  console.log('\n=== Horde: matchmaking, the 36-pawn start, a few turns, resignation ===');
  const timeControl = { initialSeconds: 300, incrementSeconds: 0 };
  const HORDE_FEN = 'rnbqkbnr/pppppppp/8/1PP2PP1/PPPPPPPP/PPPPPPPP/PPPPPPPP/PPPPPPPP w kq - 0 1';

  const hordeSeeker = await connect('Hilda');
  const classicSeeker = await connect('Cyril');
  check((await emitAck(hordeSeeker, 'join_queue', { timeControl, isHorde: true })).ok === true, 'Hilda queues for Horde');
  check((await emitAck(classicSeeker, 'join_queue', { timeControl })).ok === true, 'Cyril queues for a classic game');
  let wronglyPaired = false;
  hordeSeeker.once('match_found', () => (wronglyPaired = true));
  classicSeeker.once('match_found', () => (wronglyPaired = true));
  await new Promise((r) => setTimeout(r, 600));
  check(!wronglyPaired, 'a Horde seeker and a classic seeker are never paired with each other');
  await emitAck(hordeSeeker, 'leave_queue', {});
  await emitAck(classicSeeker, 'leave_queue', {});
  hordeSeeker.disconnect();
  classicSeeker.disconnect();

  const confused = await connect('Confused4');
  const conflict = await emitAck(confused, 'join_queue', { timeControl, isHorde: true, isDuckChess: true });
  check(conflict.ok === false && /cannot be combined/i.test(conflict.error), 'Horde + another variant is rejected on join_queue');
  check((await emitAck(confused, 'create_challenge', { timeControl, isHorde: true, isSpellChess: true })).ok === false, '...and on create_challenge');
  confused.disconnect();

  const alice = await connect('Hera');
  const bob = await connect('Horace');
  const [matchA, matchB] = await Promise.all([
    (async () => {
      const matchFound = waitFor(alice, 'match_found'); // BEFORE the emit — see waitFor's doc comment
      matchFound.catch(() => {});
      await emitAck(alice, 'join_queue', { timeControl, isHorde: true });
      return matchFound;
    })(),
    (async () => {
      await new Promise((r) => setTimeout(r, 150));
      const matchFound = waitFor(bob, 'match_found'); // BEFORE the emit
      matchFound.catch(() => {});
      await emitAck(bob, 'join_queue', { timeControl, isHorde: true });
      return matchFound;
    })(),
  ]);
  check(matchA.roomId === matchB.roomId, 'two Horde seekers are paired');
  check(matchA.isHorde === true && matchB.isHorde === true && matchA.isDuckChess === false && matchA.isAtomic === false, 'match_found tells both clients isHorde: true');
  check(matchA.fen === HORDE_FEN && matchB.fen === HORDE_FEN, 'both start from the standard Horde position (36 White pawns, no White king)');

  const white = matchA.color === 'w' ? { socket: alice } : { socket: bob };
  const black = matchA.color === 'b' ? { socket: alice } : { socket: bob };
  const roomId = matchA.roomId;
  const turn = (who, from, to) => emitAck(who.socket, 'make_move', { roomId, from, to });

  check((await turn(white, 'e4', 'e6')).ok === false, 'e4-e6 is refused: a double step needs rank 1 or 2');
  check((await turn(white, 'a1', 'a3')).ok === false, 'a1-a3 is refused: the pawn on a2 is in the way');
  const blackSees = waitFor(black.socket, 'opponent_move');
  const first = await turn(white, 'a4', 'a5');
  check(first.ok === true && first.san === 'a5', '1.a5 is accepted');
  const seen = await blackSees;
  check(seen.san === 'a5' && seen.fen === 'rnbqkbnr/pppppppp/8/PPP2PP1/1PPPPPPP/PPPPPPPP/PPPPPPPP/PPPPPPPP b kq - 0 1', 'Black receives the move and the exact resulting position');
  check((await turn(black, 'a7', 'a6')).ok === true, '1...a6');
  check((await turn(white, 'd4', 'd5')).ok === true, '2.d5');

  // A spectator and a rejoin must both be told it is a Horde game (a client that misses the flag would build a normal-chess engine and refuse the double step).
  const watcher = await connect('HWatcher');
  const spectate = await emitAck(watcher, 'spectate_game', { roomId });
  check(spectate.ok === true && spectate.state.isHorde === true, 'a spectator is told it is a Horde game');
  watcher.disconnect();
  const blackMatch = matchA.color === 'b' ? matchA : matchB;
  const whiteSeesDrop = waitFor(white.socket, 'opponent_disconnected');
  black.socket.disconnect();
  await whiteSeesDrop;
  const back = await connect('HBlack (reconnected)');
  const rejoin = await emitAck(back, 'rejoin_game', { roomId, playerToken: blackMatch.playerToken });
  check(rejoin.ok === true && rejoin.state.isHorde === true, 'a rejoin answer says it is a Horde game');
  black.socket = back;

  const whiteOver = waitFor(white.socket, 'game_over');
  const blackOver = waitFor(black.socket, 'game_over');
  const resign = await emitAck(black.socket, 'resign', { roomId });
  check(resign.ok === true, 'Black resigns');
  const [wr, br] = await Promise.all([whiteOver, blackOver]);
  check(wr.reason === 'resignation' && wr.winner === 'w' && br.reason === 'resignation', 'both players get game_over {resignation, winner: white}');
  alice.disconnect();
  bob.disconnect();
}

async function testSpellChessOnline() {
  console.log('\n=== Spell Chess: matchmaking, a turn is an optional cast + a move, Freeze/Jump rules, cooldown, rejoin restores the spell state ===');
  const timeControl = { initialSeconds: 300, incrementSeconds: 0 };

  // Isolation: a Spell Chess seeker is never paired with a classic seeker, and Spell Chess cannot be combined with another variant.
  const spellSeeker = await connect('Spela');
  const classicSeeker = await connect('Cass');
  check((await emitAck(spellSeeker, 'join_queue', { timeControl, isSpellChess: true })).ok === true, 'Spela queues for Spell Chess');
  check((await emitAck(classicSeeker, 'join_queue', { timeControl })).ok === true, 'Cass queues for a classic game');
  let wronglyPaired = false;
  spellSeeker.once('match_found', () => (wronglyPaired = true));
  classicSeeker.once('match_found', () => (wronglyPaired = true));
  await new Promise((r) => setTimeout(r, 600));
  check(!wronglyPaired, 'a Spell Chess seeker and a classic seeker are never paired with each other');
  await emitAck(spellSeeker, 'leave_queue', {});
  await emitAck(classicSeeker, 'leave_queue', {});
  spellSeeker.disconnect();
  classicSeeker.disconnect();

  const confused = await connect('Confused4');
  const conflict = await emitAck(confused, 'join_queue', { timeControl, isSpellChess: true, isDuckChess: true });
  check(conflict.ok === false && /cannot be combined/i.test(conflict.error), 'Spell Chess + another variant is rejected on join_queue');
  check((await emitAck(confused, 'create_challenge', { timeControl, isSpellChess: true, isGiveaway: true })).ok === false, '...and on create_challenge');
  confused.disconnect();

  // A challenge carries the variant to the joiner.
  const host = await connect('Hosty');
  const guest = await connect('Guesty');
  const created = await emitAck(host, 'create_challenge', { timeControl, isSpellChess: true });
  check(created.ok === true && typeof created.code === 'string', 'a Spell Chess challenge is created');
  const hostMatch = waitFor(host, 'match_found'); // BEFORE the emit that provokes it — see waitFor's doc comment
  hostMatch.catch(() => {});
  const guestMatch = waitFor(guest, 'match_found');
  guestMatch.catch(() => {});
  check((await emitAck(guest, 'join_challenge', { code: created.code })).ok === true, 'the guest joins by code');
  const [hm, gm] = await Promise.all([hostMatch, guestMatch]);
  check(hm.isSpellChess === true && gm.isSpellChess === true, 'both sides of a challenge are told isSpellChess: true');
  host.disconnect();
  guest.disconnect();

  // The real game.
  const alice = await connect('Spellbound');
  const bob = await connect('Wizard');
  const [matchA, matchB] = await Promise.all([
    (async () => {
      const matchFound = waitFor(alice, 'match_found'); // BEFORE the emit — see waitFor's doc comment
      matchFound.catch(() => {});
      await emitAck(alice, 'join_queue', { timeControl, isSpellChess: true });
      return matchFound;
    })(),
    (async () => {
      await new Promise((r) => setTimeout(r, 150));
      const matchFound = waitFor(bob, 'match_found'); // BEFORE the emit — see waitFor's doc comment
      matchFound.catch(() => {});
      await emitAck(bob, 'join_queue', { timeControl, isSpellChess: true });
      return matchFound;
    })(),
  ]);
  check(matchA.roomId === matchB.roomId, 'two Spell Chess seekers are paired');
  check(matchA.isSpellChess === true && matchB.isSpellChess === true && matchA.isDuckChess === false, 'match_found tells both clients isSpellChess: true');

  const white = matchA.color === 'w' ? { socket: alice, match: matchA } : { socket: bob, match: matchB };
  const black = matchA.color === 'b' ? { socket: alice, match: matchA } : { socket: bob, match: matchB };
  const roomId = matchA.roomId;
  const turn = (who, from, to, spell) => emitAck(who.socket, 'make_move', { roomId, from, to, ...(spell ? { spell } : {}) });

  // Bad casts refuse the WHOLE turn (the move is not played).
  const bogus = await turn(white, 'e2', 'e4', { type: 'bogus' });
  check(bogus.ok === false && bogus.error === 'Invalid spell cast.', 'an unknown spell type is refused');
  const jumpEmpty = await turn(white, 'e2', 'e4', { type: 'jump', square: 'e5' });
  check(jumpEmpty.ok === false && /Jump is not available/.test(jumpEmpty.error), 'Jump on an EMPTY square is refused');
  const noCenter = await turn(white, 'e2', 'e4', { type: 'freeze' });
  check(noCenter.ok === false && /Freeze is not available/.test(noCenter.error), 'Freeze with no center is refused');

  // 1.e4 casting Freeze on e7: the 3x3 zone d6-f8 holds Black's d7 e7 f7 pawns, queen, king and bishop.
  const blackSees = waitFor(black.socket, 'opponent_move');
  const first = await turn(white, 'e2', 'e4', { type: 'freeze', center: 'e7' });
  check(first.ok === true && first.spellState && first.spellState.w.charges.freeze === 4, '1.e4 with a Freeze on e7 is accepted and spends one charge (5 -> 4)');
  const seen = await blackSees;
  check(seen.spell && seen.spell.type === 'freeze' && seen.spell.center === 'e7' && seen.spell.squares.includes('d8') && seen.spell.squares.includes('f6'), 'Black receives the move WITH the cast and its 3x3 zone');
  check(seen.spellState && seen.spellState.w.charges.freeze === 4, '...and the whole spell state (charges, cooldowns, pending effects)');

  const frozenPawn = await turn(black, 'e7', 'e5');
  check(frozenPawn.ok === false && frozenPawn.error === 'Invalid move.', 'Black cannot move the frozen e7 pawn');
  check((await turn(black, 'd7', 'd5')).ok === false, '...nor the frozen d7 pawn');
  check((await turn(black, 'f8', 'c5')).ok === false, '...nor the frozen f8 bishop');
  check((await turn(black, 'a7', 'a6')).ok === true, '...but a piece outside the zone moves: 1...a6');

  // The freeze lasted one reply: after Black has moved, the same pawn is free again.
  check((await turn(white, 'g1', 'f3')).ok === true, '2.Nf3');
  check((await turn(black, 'e7', 'e5')).ok === true, '2...e5: the Freeze expired after the one reply it covered');

  // Cooldown: a spell cannot be recast until three of the caster's own turns have passed.
  const recast = await turn(white, 'b1', 'c3', { type: 'freeze', center: 'a7' });
  check(recast.ok === false && /Freeze is not available/.test(recast.error), 'Freeze is on cooldown right after the cast');

  // Jump is a different spell with its own charges and cooldown: casting it spends one of its 2 charges.
  const jumped = await turn(white, 'b1', 'c3', { type: 'jump', square: 'e5' });
  check(jumped.ok === true && jumped.spellState.w.charges.jump === 1 && jumped.spellState.w.charges.freeze === 4, '3.Nc3 with a Jump on e5 spends a Jump charge (2 -> 1) and leaves Freeze alone');

  // Rejoin: Black drops, comes back with the token, and gets the spell state and the casts in the move list.
  const whiteSeesDrop = waitFor(white.socket, 'opponent_disconnected');
  black.socket.disconnect();
  await whiteSeesDrop;
  const back = await connect('Wizard (reconnected)');
  const rejoin = await emitAck(back, 'rejoin_game', { roomId, playerToken: black.match.playerToken });
  check(rejoin.ok === true, 'rejoin_game with the right token succeeds in a Spell Chess room');
  check(rejoin.state.spellState && rejoin.state.spellState.w.charges.jump === 1 && rejoin.state.spellState.w.charges.freeze === 4, 'the rejoin answer restores the spell state (White: Freeze 4, Jump 1)');
  check(
    Array.isArray(rejoin.state.moves) && rejoin.state.moves[0].spell && rejoin.state.moves[0].spell.type === 'freeze' && rejoin.state.moves[4].spell && rejoin.state.moves[4].spell.type === 'jump',
    'the rebuilt move list carries both casts (ply 1 Freeze, ply 5 Jump)'
  );
  black.socket = back;
  check((await turn(black, 'b8', 'c6')).ok === true, 'Black plays on after the rejoin: 3...Nc6');

  // Jump is on cooldown now (three of White's own turns), whatever else is true - the same refusal Freeze had above.
  const jumpAgain = await turn(white, 'f1', 'c4', { type: 'jump', square: 'e5' });
  check(jumpAgain.ok === false && /Jump is not available/.test(jumpAgain.error), 'Jump is on cooldown right after the cast (a second Jump is refused)');

  // A spectator joining mid-game gets the spell state and the casts too.
  const watcher = await connect('Watcher');
  const spectate = await emitAck(watcher, 'spectate_game', { roomId });
  check(spectate.ok === true && spectate.state.isSpellChess === true, 'a spectator is told it is a Spell Chess game');
  check(
    spectate.state.spellState && spectate.state.spellState.w.charges.jump === 1 && spectate.state.moves[0].spell && spectate.state.moves[0].spell.type === 'freeze',
    "...with the spell state (White: Jump 1) and the casts in the move list"
  );
  watcher.disconnect();

  // The king-capture ending (a Jump over a blocker) is covered in-process by test-spell.mjs; over a socket it needs a long forced line, so the
  // game here ends by resignation.
  const whiteOver = waitFor(white.socket, 'game_over');
  const blackOver = waitFor(black.socket, 'game_over');
  await emitAck(black.socket, 'resign', { roomId });
  const [wr, br] = await Promise.all([whiteOver, blackOver]);
  check(wr.reason === 'resignation' && wr.winner === 'w' && br.reason === 'resignation', 'the game ends normally (resignation) and both sides are told');
  alice.disconnect();
  bob.disconnect();
  back.disconnect();

  // The Spell-only ending, over real sockets: a Jump over a blocker captures the KING outright (reason "spellChess"). 1.e4 a6 2.Qh5 a5 3.Qxe8 with a Jump on f7:
  // the queen's h5-e8 diagonal is blocked ONLY by the f7 pawn, and the king on e8 is the first piece beyond it.
  const p1 = await connect('Jumpy');
  const p2 = await connect('Capy');
  const [m1, m2] = await Promise.all([
    (async () => {
      const matchFound = waitFor(p1, 'match_found'); // BEFORE the emit — see waitFor's doc comment
      matchFound.catch(() => {});
      await emitAck(p1, 'join_queue', { timeControl, isSpellChess: true });
      return matchFound;
    })(),
    (async () => {
      await new Promise((r) => setTimeout(r, 150));
      const matchFound = waitFor(p2, 'match_found');
      matchFound.catch(() => {});
      await emitAck(p2, 'join_queue', { timeControl, isSpellChess: true });
      return matchFound;
    })(),
  ]);
  const w2 = m1.color === 'w' ? { socket: p1 } : { socket: p2 };
  const b2 = m1.color === 'b' ? { socket: p1 } : { socket: p2 };
  const room2 = m1.roomId;
  const play = (who, from, to, spell) => emitAck(who.socket, 'make_move', { roomId: room2, from, to, ...(spell ? { spell } : {}) });
  check((await play(w2, 'e2', 'e4')).ok === true && (await play(b2, 'a7', 'a6')).ok === true, '1.e4 a6');
  check((await play(w2, 'd1', 'h5')).ok === true && (await play(b2, 'a6', 'a5')).ok === true, '2.Qh5 a5 (no check: the f7 pawn still blocks the diagonal)');
  const noJump = await play(w2, 'h5', 'e8');
  check(noJump.ok === false && noJump.error === 'Invalid move.', 'Qxe8 WITHOUT a Jump is refused: the king is not reachable through f7');
  const wrongJump = await play(w2, 'h5', 'e8', { type: 'jump', square: 'e7' });
  check(wrongJump.ok === false && wrongJump.error === 'Invalid move.', '...and a Jump on e7 (not between the queen and the king) does not help');
  const over1 = waitFor(w2.socket, 'game_over');
  const over2 = waitFor(b2.socket, 'game_over');
  const kill = await play(w2, 'h5', 'e8', { type: 'jump', square: 'f7' });
  check(kill.ok === true && kill.san.startsWith('Qxe8'), '3.Qxe8 with a Jump over f7 captures the king');
  const [o1, o2] = await Promise.all([over1, over2]);
  check(o1.reason === 'spellChess' && o1.winner === 'w' && o2.reason === 'spellChess' && o2.winner === 'w', 'both players get game_over {reason: spellChess, winner: white}');
  p1.disconnect();
  p2.disconnect();
}

async function testCrazyhouseOnline() {
  console.log('\n=== Crazyhouse: matchmaking, a capture, a drop over the wire, an illegal drop, resignation ===');
  const timeControl = { initialSeconds: 300, incrementSeconds: 0 };

  const czSeeker = await connect('Czara');
  const classicSeeker = await connect('Cyrus');
  check((await emitAck(czSeeker, 'join_queue', { timeControl, isCrazyhouse: true })).ok === true, 'Czara queues for Crazyhouse');
  check((await emitAck(classicSeeker, 'join_queue', { timeControl })).ok === true, 'Cyrus queues for a classic game');
  let wronglyPaired = false;
  czSeeker.once('match_found', () => (wronglyPaired = true));
  classicSeeker.once('match_found', () => (wronglyPaired = true));
  await new Promise((r) => setTimeout(r, 600));
  check(!wronglyPaired, 'a Crazyhouse seeker and a classic seeker are never paired with each other');
  await emitAck(czSeeker, 'leave_queue', {});
  await emitAck(classicSeeker, 'leave_queue', {});
  czSeeker.disconnect();
  classicSeeker.disconnect();

  const confused = await connect('Confused5');
  const conflict = await emitAck(confused, 'join_queue', { timeControl, isCrazyhouse: true, isHorde: true });
  check(conflict.ok === false && /cannot be combined/i.test(conflict.error), 'Crazyhouse + another variant is rejected on join_queue');
  check((await emitAck(confused, 'create_challenge', { timeControl, isCrazyhouse: true, isAtomic: true })).ok === false, '...and on create_challenge');
  confused.disconnect();

  const alice = await connect('Zoe');
  const bob = await connect('Zed');
  const [matchA, matchB] = await Promise.all([
    (async () => {
      const matchFound = waitFor(alice, 'match_found'); // BEFORE the emit — see waitFor's doc comment
      matchFound.catch(() => {});
      await emitAck(alice, 'join_queue', { timeControl, isCrazyhouse: true });
      return matchFound;
    })(),
    (async () => {
      await new Promise((r) => setTimeout(r, 150));
      const matchFound = waitFor(bob, 'match_found'); // BEFORE the emit
      matchFound.catch(() => {});
      await emitAck(bob, 'join_queue', { timeControl, isCrazyhouse: true });
      return matchFound;
    })(),
  ]);
  check(matchA.roomId === matchB.roomId, 'two Crazyhouse seekers are paired');
  check(matchA.isCrazyhouse === true && matchB.isCrazyhouse === true && matchA.isHorde === false && matchA.isAtomic === false, 'match_found tells both clients isCrazyhouse: true');
  check(matchA.fen === 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1', 'both start from the ordinary position');

  const white = matchA.color === 'w' ? { socket: alice } : { socket: bob };
  const black = matchA.color === 'b' ? { socket: alice } : { socket: bob };
  const roomId = matchA.roomId;
  const turn = (who, from, to) => emitAck(who.socket, 'make_move', { roomId, from, to });
  const drop = (who, piece, square) => emitAck(who.socket, 'make_move', { roomId, from: square, to: square, drop: piece });

  check((await turn(white, 'e2', 'e4')).ok === true && (await turn(black, 'd7', 'd5')).ok === true, '1.e4 d5');
  const blackSeesCapture = waitFor(black.socket, 'opponent_move');
  check((await turn(white, 'e4', 'd5')).ok === true, '2.exd5');
  const capture = await blackSeesCapture;
  check(capture.crazyhouse && capture.crazyhouse.reserve.w.p === 1, 'Black is told the new state: White now holds a pawn in reserve');
  check((await turn(black, 'g8', 'f6')).ok === true, '2...Nf6');

  check((await drop(white, 'n', 'e5')).ok === false, 'dropping a knight is refused: White only holds a pawn');
  check((await drop(white, 'p', 'e1')).ok === false, 'dropping a pawn on rank 1 is refused');
  const blackSeesDrop = waitFor(black.socket, 'opponent_move');
  const dropped = await drop(white, 'p', 'e5');
  check(dropped.ok === true && dropped.san === 'P@e5' && dropped.crazyhouse && dropped.crazyhouse.reserve.w.p === 0, '3.P@e5 is accepted and acked with the new state');
  const seenDrop = await blackSeesDrop;
  check(seenDrop.drop === 'p' && seenDrop.san === 'P@e5' && seenDrop.to === 'e5', 'Black receives the drop (drop: p, P@e5)');
  check(seenDrop.fen.split(' ')[0].split('/')[3] === '3PP3' && seenDrop.crazyhouse.reserve.w.p === 0, '...with the dropped pawn on the board and the reserve one smaller');

  const whiteOver = waitFor(white.socket, 'game_over');
  const blackOver = waitFor(black.socket, 'game_over');
  check((await emitAck(black.socket, 'resign', { roomId })).ok === true, 'Black resigns');
  const [wr, br] = await Promise.all([whiteOver, blackOver]);
  check(wr.reason === 'resignation' && wr.winner === 'w' && br.reason === 'resignation', 'both players get game_over {resignation, winner: white}');
  alice.disconnect();
  bob.disconnect();
}

async function testNoTimeLimitOnline() {
  console.log('\n=== No time limit: live-only game with no clock ===');
  const unlimited = { initialSeconds: 0, incrementSeconds: 0 };

  const bad = await connect('Bad-tc');
  check((await emitAck(bad, 'join_queue', { timeControl: { initialSeconds: 0, incrementSeconds: 5 } })).ok === false, 'an unlimited control with an increment is rejected on join_queue');
  check((await emitAck(bad, 'join_queue', { timeControl: { initialSeconds: null, incrementSeconds: 0 } })).ok === false, '...as is a non-numeric time (Infinity serialises to null)');
  bad.disconnect();

  const timedSeeker = await connect('Timed');
  const unlimitedSeeker = await connect('Free');
  await emitAck(timedSeeker, 'join_queue', { timeControl: { initialSeconds: 300, incrementSeconds: 0 } });
  await emitAck(unlimitedSeeker, 'join_queue', { timeControl: unlimited });
  let wronglyPaired = false;
  timedSeeker.once('match_found', () => (wronglyPaired = true));
  unlimitedSeeker.once('match_found', () => (wronglyPaired = true));
  await new Promise((r) => setTimeout(r, 600));
  check(!wronglyPaired, 'a timed seeker and a no-time-limit seeker are never paired');
  await emitAck(timedSeeker, 'leave_queue', {});
  await emitAck(unlimitedSeeker, 'leave_queue', {});
  timedSeeker.disconnect();
  unlimitedSeeker.disconnect();

  const alice = await connect('Nora');
  const bob = await connect('Nico');
  const [matchA, matchB] = await Promise.all([
    (async () => {
      const matchFound = waitFor(alice, 'match_found'); // BEFORE the emit — see waitFor's doc comment
      matchFound.catch(() => {}); // no unhandled rejection if the join fails first; the caller still sees it
      await emitAck(alice, 'join_queue', { timeControl: unlimited });
      return matchFound;
    })(),
    (async () => {
      await new Promise((r) => setTimeout(r, 150));
      const matchFound = waitFor(bob, 'match_found'); // BEFORE the emit — see waitFor's doc comment
      matchFound.catch(() => {}); // no unhandled rejection if the join fails first; the caller still sees it
      await emitAck(bob, 'join_queue', { timeControl: unlimited });
      return matchFound;
    })(),
  ]);
  check(matchA.roomId === matchB.roomId, 'two no-time-limit seekers are paired');
  check(matchA.timeControl.initialSeconds === 0, 'match_found carries timeControl.initialSeconds 0 (how the clients know to hide the clock)');
  const white = matchA.color === 'w' ? { socket: alice, match: matchA } : { socket: bob, match: matchB };
  const black = matchA.color === 'w' ? { socket: bob, match: matchB } : { socket: alice, match: matchA };
  const sentinel = white.match.whiteMs;
  check(sentinel === Number.MAX_SAFE_INTEGER && white.match.blackMs === sentinel, 'both clocks start at the constant "no clock" value');

  const seen = waitFor(black.socket, 'opponent_move');
  const first = await emitAck(white.socket, 'make_move', { roomId: white.match.roomId, from: 'e2', to: 'e4' });
  check(first.ok === true && first.whiteMs === sentinel && first.blackMs === sentinel, "White's move is accepted with the clocks untouched");
  const relayed = await seen;
  check(relayed.whiteMs === sentinel && relayed.blackMs === sentinel, "Black is told the move with the clocks untouched");
  await new Promise((r) => setTimeout(r, 1300));
  const reply = await emitAck(black.socket, 'make_move', { roomId: white.match.roomId, from: 'e7', to: 'e5' });
  check(reply.ok === true && reply.whiteMs === sentinel && reply.blackMs === sentinel, 'after 1.3 s of thinking the clocks are still untouched (nothing ticks)');
  alice.disconnect();
  bob.disconnect();
}

/** Blocks THIS process's event loop for `ms` — stands in for a busy CI runner that cannot read its socket for a while. */
function stallEventLoop(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

async function testPairingSurvivesABusyClient() {
  console.log('\n=== Pairing: match_found is not lost when the client is busy (regression: the nightly fuzz flake) ===');
  // A time control nothing else in this suite uses, so these two can only ever pair with each other.
  const timeControl = { initialSeconds: 777, incrementSeconds: 0 };

  // THE OLD, RACY PATTERN — informational only (not asserted: whether the two frames really coalesce is up to the OS).
  // The second joiner's join_queue gets its ack and match_found back to back; with the client stalled both sit in the
  // socket and are parsed in one synchronous pass, so match_found fires before the awaiting code attaches a listener.
  {
    const early = await connect('Racy-A');
    const late = await connect('Racy-B');
    await emitAck(early, 'join_queue', { timeControl });
    const ackPromise = emitAck(late, 'join_queue', { timeControl });
    stallEventLoop(150);
    await ackPromise;
    const outcome = await waitFor(late, 'match_found', 1500).then(() => 'received', () => 'LOST');
    console.log(`  (control) ack-then-listen under a 150 ms stall: match_found ${outcome}`);
    early.disconnect();
    late.disconnect();
  }

  // THE FIX — listener first. This must always work, stalled or not.
  const first = await connect('Stall-A');
  const second = await connect('Stall-B');
  const firstMatch = waitFor(first, 'match_found');
  firstMatch.catch(() => {});
  check((await emitAck(first, 'join_queue', { timeControl })).ok === true, 'the first player joins the queue');

  const secondMatch = waitFor(second, 'match_found'); // BEFORE the emit
  secondMatch.catch(() => {});
  const secondAck = emitAck(second, 'join_queue', { timeControl });
  stallEventLoop(150); // the ack and match_found for the second player now pile up in its socket
  check((await secondAck).ok === true, 'the second player joins and is paired while its event loop was blocked for 150 ms');
  const [matchFirst, matchSecond] = await Promise.all([firstMatch, secondMatch]);
  check(matchFirst.roomId === matchSecond.roomId, 'BOTH players still received match_found, for the same room');
  first.disconnect();
  second.disconnect();
}

// A player whose connection drops while the game ENDS used to reconnect to "game not found" and hang on "Reconnecting..." for ever.
// The server now keeps the result for a few minutes and hands it to anyone holding one of the room's player tokens (real sockets, the
// real rejoin_game handler — scripts/test-rejoin-finished.mjs covers every end reason and the retention window against RoomManager).
async function testRejoinAfterGameEnded() {
  console.log('\n=== Rejoin after the game ended: the result, not "game not found" ===');
  const gina = await connect('Gina');
  const hugo = await connect('Hugo');
  const timeControl = { initialSeconds: 300, incrementSeconds: 0 };
  const [matchG, matchH] = await Promise.all([
    (async () => {
      const matchFound = waitFor(gina, 'match_found'); // BEFORE the emit — see waitFor's doc comment
      matchFound.catch(() => {});
      await emitAck(gina, 'join_queue', { timeControl, isChess960: false });
      return matchFound;
    })(),
    (async () => {
      await new Promise((r) => setTimeout(r, 150));
      const matchFound = waitFor(hugo, 'match_found');
      matchFound.catch(() => {});
      await emitAck(hugo, 'join_queue', { timeControl, isChess960: false });
      return matchFound;
    })(),
  ]);
  const roomId = matchG.roomId;

  // Gina drops off the network; while she is away Hugo resigns, so the game ends without her.
  const hugoSeesDisconnect = waitFor(hugo, 'opponent_disconnected');
  gina.disconnect();
  await hugoSeesDisconnect;
  const hugoGameOver = waitFor(hugo, 'game_over');
  check((await emitAck(hugo, 'resign', { roomId })).ok === true, 'Hugo resigns while Gina is offline');
  const live = await hugoGameOver;
  check(live.reason === 'resignation' && live.winner === matchG.color, "the live game_over says Gina (the offline player) won by resignation");

  // Gina comes back on a brand new socket with the token she was given at match_found.
  const ginaBack = await connect('Gina (reconnected)');
  const late = await emitAck(ginaBack, 'rejoin_game', { roomId, playerToken: matchG.playerToken });
  check(late.ok === false && late.finished === true, 'rejoin_game after the game ended is a refusal that carries finished: true (not a bare "game not found")');
  check(late.error === 'The game has already ended.', '...whose error text an older client would log: "The game has already ended."');
  check(late.gameOver.reason === live.reason && late.gameOver.winner === live.winner, "...and carries the same result the opponent was sent live");
  check(late.state === undefined, '...with no live state to resume');

  const hugoLate = await emitAck(hugo, 'rejoin_game', { roomId, playerToken: matchH.playerToken });
  check(hugoLate.ok === false && hugoLate.finished === true, "the opponent's own token gets the result too");

  // A bare roomId must not reveal anything, and a finished room cannot be played in.
  const bogus = await emitAck(ginaBack, 'rejoin_game', { roomId, playerToken: 'not-a-real-token' });
  check(bogus.ok === false && bogus.finished === undefined, 'a bogus token is refused for a finished room and learns nothing');
  const move = await emitAck(ginaBack, 'make_move', { roomId, from: 'e2', to: 'e4' });
  check(move.ok === false, 'the late-rejoined socket is not seated: make_move is refused');

  ginaBack.disconnect();
  hugo.disconnect();
}

async function main() {
  console.log(`Connecting to ${SERVER_URL} ...`);
  await testMatchmakingAndMoveSync();
  await testLeaveQueue();
  await testDisconnectAndReconnect();
  await testClockTimeout();
  await testChess960Matchmaking();
  await testKingOfTheHillMatchmaking();
  await testKingOfTheHillWin();
  await testThreeCheckMatchmaking();
  await testThreeCheckWin();
  await testSetupChessBlindPairing();
  await testSetupChessInvalidMergeAsksBothToRedo();
  await testFogOfWarMatchmaking();
  await testFogOfWarRedactionAndWin();
  await testFogOfWarCastlingInCheck();
  await testFogOfWarNoCheckNotification();
  await testThreefoldRepetition();
  await testGiveawayMatchmakingAndMandatoryCapture();
  await testAtomicOnline();
  await testDuckChessOnline();
  await testSpellChessOnline();
  await testHordeOnline();
  await testRacingKingsOnline();
  await testTorpedoOnline();
  await testKnightmateOnline();
  await testCapablancaOnline();
  await testFromPositionOnline();
  await testCrazyhouseOnline();
  await testNoTimeLimitOnline();
  await testRejoinAfterGameEnded();
  await testPairingSurvivesABusyClient();

  console.log(`\nAll good — ${passedChecks} checks passed.`);
  process.exit(0);
}

main().catch((err) => {
  console.error('\nTEST FAILED:', err.message);
  console.error(err.stack);
  process.exit(1);
});
