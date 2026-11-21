#!/usr/bin/env node
/**
 * End-to-end smoke test for the tournament layer (create/join/start, round-robin pairing
 * progression, points, standings) — same style and same "connect to an already-running backend
 * as real socket.io-client players" approach as test-multiplayer.mjs. No mocking.
 *
 * Usage:
 *   npm run dev                       (in one terminal, from backend/)
 *   node scripts/test-tournament.mjs  (in another)
 *
 * BACKEND_URL env var overrides the default http://localhost:3000.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { io } from 'socket.io-client';
import { createUserTracker, resolveDatabaseUrl } from './lib/test-user-cleanup.mjs';

const SERVER_URL = process.env.BACKEND_URL ?? 'http://localhost:3000';
let passedChecks = 0;

// Every account this run registers is recorded and deleted in main()'s `finally` (see scripts/lib/test-user-cleanup.mjs): only those ids, only on a local database.
const databaseUrl = resolveDatabaseUrl();
const users = createUserTracker({
  databaseUrl,
  // The URL that passed the "is it local?" check is the one used, so the guard and the connection can never disagree.
  getPrisma: async () => new (await import('@prisma/client')).PrismaClient({ datasources: { db: { url: databaseUrl } } }),
});

function check(condition, message) {
  assert.ok(condition, message);
  passedChecks++;
  console.log(`  ✓ ${message}`);
}

async function registerUser(username) {
  const res = await fetch(`${SERVER_URL}/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: `${username}.${randomUUID().slice(0, 8)}@test.local`, username, password: 'testpassword123' }),
  });
  if (!res.ok) throw new Error(`register ${username} failed: ${res.status} ${await res.text()}`);
  const data = await res.json();
  return users.track({ userId: data.user.id, username: data.user.username, token: data.token });
}

function connect(name, token) {
  return new Promise((resolve, reject) => {
    const socket = io(SERVER_URL, { transports: ['websocket'], reconnection: false, auth: token ? { token } : {} });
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

function waitFor(socket, event, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timed out waiting for "${event}"`)), timeoutMs);
    socket.once(event, (payload) => {
      clearTimeout(timer);
      resolve(payload);
    });
  });
}

async function testGuestsAreRejected() {
  console.log('\n=== 1. Guests cannot create or join a tournament ===');
  const guest = await connect('Guest', null);
  const createAck = await emitAck(guest, 'create_tournament', {
    name: 'Guest Cup',
    timeControl: { initialSeconds: 180, incrementSeconds: 0 },
    isChess960: false,
  });
  check(createAck.ok === false, 'create_tournament rejected for a guest (no auth token)');
  const joinAck = await emitAck(guest, 'join_tournament', { code: 'ABCDEF' });
  check(joinAck.ok === false, 'join_tournament rejected for a guest (no auth token)');
  guest.disconnect();
}

async function testMinimumPlayersToStart() {
  console.log('\n=== 2. Starting requires at least 3 players, and only the creator may start ===');
  const alice = await registerUser(`alice_${randomUUID().slice(0, 6)}`);
  const bob = await registerUser(`bob_${randomUUID().slice(0, 6)}`);
  const aliceSocket = await connect('Alice', alice.token);
  const bobSocket = await connect('Bob', bob.token);

  const createAck = await emitAck(aliceSocket, 'create_tournament', {
    name: 'Two Player Cup',
    timeControl: { initialSeconds: 180, incrementSeconds: 0 },
    isChess960: false,
  });
  check(createAck.ok === true, "Alice's create_tournament ack is ok");

  const joinAck = await emitAck(bobSocket, 'join_tournament', { code: createAck.code });
  check(joinAck.ok === true, 'Bob joins with the code');
  check(joinAck.tournament.participants.length === 2, 'lobby reports 2 participants');

  const bobStartAck = await emitAck(bobSocket, 'start_tournament', { tournamentId: createAck.tournamentId });
  check(bobStartAck.ok === false, 'a non-creator cannot start the tournament');

  const tooFewAck = await emitAck(aliceSocket, 'start_tournament', { tournamentId: createAck.tournamentId });
  check(tooFewAck.ok === false, 'the creator cannot start with only 2 participants');

  aliceSocket.disconnect();
  bobSocket.disconnect();
}

async function testFullRoundRobinProgression() {
  console.log('\n=== 3. Full 3-player round robin: pairing progression, points, standings ===');
  const alice = await registerUser(`alice_${randomUUID().slice(0, 6)}`);
  const bob = await registerUser(`bob_${randomUUID().slice(0, 6)}`);
  const carol = await registerUser(`carol_${randomUUID().slice(0, 6)}`);
  const aliceSocket = await connect('Alice', alice.token);
  const bobSocket = await connect('Bob', bob.token);
  const carolSocket = await connect('Carol', carol.token);
  const socketByName = { Alice: aliceSocket, Bob: bobSocket, Carol: carolSocket };
  const nameByUserId = { [alice.userId]: 'Alice', [bob.userId]: 'Bob', [carol.userId]: 'Carol' };

  const createAck = await emitAck(aliceSocket, 'create_tournament', {
    name: 'Round Robin Cup',
    timeControl: { initialSeconds: 300, incrementSeconds: 0 },
    isChess960: false,
  });
  check(createAck.ok === true, "Alice's create_tournament ack is ok");
  const tournamentId = createAck.tournamentId;

  const bobJoin = emitAck(bobSocket, 'join_tournament', { code: createAck.code });
  const bobSeesLobby = waitFor(bobSocket, 'tournament_lobby_update');
  await Promise.all([bobJoin, bobSeesLobby]);

  const carolJoin = await emitAck(carolSocket, 'join_tournament', { code: createAck.code });
  check(carolJoin.ok === true, 'Carol joins with the code');
  check(carolJoin.tournament.participants.length === 3, 'lobby reports 3 participants once Carol joins');

  // start_tournament: with 3 players (Alice, Bob, Carol), the round-robin schedule is exactly the
  // 3 pairs [A-B, A-C, B-C]. Only one pair per player can run at once, so starting should launch
  // exactly ONE of the three pairs immediately (whichever the pairing algorithm reaches first
  // with both sides free) and leave the third player waiting.
  const readyEvents = [];
  const captureReady = (who) => (payload) => readyEvents.push({ who, payload });
  aliceSocket.on('tournament_match_ready', captureReady('Alice'));
  bobSocket.on('tournament_match_ready', captureReady('Bob'));
  carolSocket.on('tournament_match_ready', captureReady('Carol'));

  const startAck = await emitAck(aliceSocket, 'start_tournament', { tournamentId });
  check(startAck.ok === true, 'the creator starts the tournament successfully');
  await new Promise((r) => setTimeout(r, 300));

  check(readyEvents.length === 2, 'exactly 2 of the 3 players received tournament_match_ready (one pair started)');
  const readyNames = readyEvents.map((e) => e.who).sort();
  const waitingName = ['Alice', 'Bob', 'Carol'].find((n) => !readyNames.includes(n));
  console.log(`  First pair started: ${readyNames.join(' vs ')} — ${waitingName} is waiting`);

  const roomId = readyEvents[0].payload.roomId;
  check(readyEvents.every((e) => e.payload.roomId === roomId), 'both notified players share the same roomId');

  // Play out every match by resigning (fastest deterministic way to finish a room's game) until
  // the whole round robin completes, tracking who "won" each pair as we go. The first entry in
  // the currently-ready pair always resigns — arbitrary but deterministic, and every game ends
  // decisively (never a draw), which is all the points assertions below need.
  const finishedPairs = [];
  while (finishedPairs.length < 3) {
    // The server emits the NEXT pair's tournament_match_ready synchronously right after the
    // previous match's game_over — by the time this loop even gets here it may well have already
    // arrived (queued in readyEvents ahead of us), so this only needs to poll briefly, not
    // unconditionally sleep first.
    const deadline = Date.now() + 3000;
    while (readyEvents.length < 2 && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 50));
    }
    check(readyEvents.length === 2, `exactly one pair is ready before match #${finishedPairs.length + 1}`);
    // Consume exactly this pair's two notifications (not a blanket reset) — any later pair's
    // events that happened to already have arrived stay queued for the next loop iteration.
    const [resignerReady, otherReady] = readyEvents.splice(0, 2);
    const resignerSocket = socketByName[resignerReady.who];
    const otherSocket = socketByName[otherReady.who];

    const resignerGameOver = waitFor(resignerSocket, 'game_over');
    const otherGameOver = waitFor(otherSocket, 'game_over');
    await emitAck(resignerSocket, 'resign', { roomId: resignerReady.payload.roomId });
    const [resignerResult] = await Promise.all([resignerGameOver, otherGameOver]);
    check(resignerResult.reason === 'resignation', `${resignerReady.who} vs ${otherReady.who}: game ended by resignation`);
    finishedPairs.push({ loser: resignerReady.who, winner: otherReady.who });
    console.log(`  Match finished: ${resignerReady.who} resigned to ${otherReady.who}`);
  }

  check(finishedPairs.length === 3, 'all 3 round-robin pairs were played to completion');

  // Every unique pair among Alice/Bob/Carol must have played exactly once.
  const playedPairs = new Set(finishedPairs.map((f) => [f.loser, f.winner].sort().join('-')));
  check(playedPairs.size === 3, 'each pair of players faced each other exactly once (true round robin)');

  const winsCount = { Alice: 0, Bob: 0, Carol: 0 };
  for (const f of finishedPairs) winsCount[f.winner] += 1;

  const finalStandings = await emitAck(aliceSocket, 'get_tournament_standings', { tournamentId });
  check(finalStandings.ok === true, 'get_tournament_standings ack is ok');
  check(finalStandings.standings.status === 'finished', 'tournament status is "finished" after all pairs played');

  const expectedPointsByName = { Alice: winsCount.Alice, Bob: winsCount.Bob, Carol: winsCount.Carol };
  for (const row of finalStandings.standings.standings) {
    const name = nameByUserId[row.userId];
    check(row.points === expectedPointsByName[name], `${name}'s final points (${row.points}) match resignation outcomes`);
    check(row.played === 2, `${name} played exactly 2 matches (round robin of 3)`);
  }
  const sortedDesc = [...finalStandings.standings.standings].every(
    (row, i, arr) => i === 0 || arr[i - 1].points >= row.points
  );
  check(sortedDesc, 'standings are sorted by points, descending');

  aliceSocket.disconnect();
  bobSocket.disconnect();
  carolSocket.disconnect();
}

async function testKingOfTheHillFlagThreadsThrough() {
  console.log('\n=== 4. King of the Hill flag propagates: create -> lobby -> match ===');
  const dan = await registerUser(`dan_${randomUUID().slice(0, 6)}`);
  const eva = await registerUser(`eva_${randomUUID().slice(0, 6)}`);
  const fay = await registerUser(`fay_${randomUUID().slice(0, 6)}`);
  const danSocket = await connect('Dan', dan.token);
  const evaSocket = await connect('Eva', eva.token);
  const faySocket = await connect('Fay', fay.token);

  const createAck = await emitAck(danSocket, 'create_tournament', {
    name: 'Hilltop Cup',
    timeControl: { initialSeconds: 180, incrementSeconds: 0 },
    isChess960: false,
    isKingOfTheHill: true,
  });
  check(createAck.ok === true, "Dan's create_tournament ack is ok");

  const evaJoinAck = await emitAck(evaSocket, 'join_tournament', { code: createAck.code });
  check(evaJoinAck.ok === true, 'Eva joins with the code');
  check(evaJoinAck.tournament.isKingOfTheHill === true, "the lobby state Eva receives reports isKingOfTheHill: true");

  const readyPromise = Promise.race([waitFor(danSocket, 'tournament_match_ready'), waitFor(evaSocket, 'tournament_match_ready'), waitFor(faySocket, 'tournament_match_ready')]);
  await emitAck(faySocket, 'join_tournament', { code: createAck.code });
  const startAck = await emitAck(danSocket, 'start_tournament', { tournamentId: createAck.tournamentId });
  check(startAck.ok === true, 'the tournament starts successfully');

  const readyPayload = await readyPromise;
  check(readyPayload.isKingOfTheHill === true, 'the first tournament_match_ready payload also reports isKingOfTheHill: true');

  danSocket.disconnect();
  evaSocket.disconnect();
  faySocket.disconnect();
}

async function testThreeCheckFlagThreadsThrough() {
  console.log('\n=== 5. Three-Check flag propagates: create -> lobby -> match ===');
  const gus = await registerUser(`gus_${randomUUID().slice(0, 6)}`);
  const hana = await registerUser(`hana_${randomUUID().slice(0, 6)}`);
  const ivo = await registerUser(`ivo_${randomUUID().slice(0, 6)}`);
  const gusSocket = await connect('Gus', gus.token);
  const hanaSocket = await connect('Hana', hana.token);
  const ivoSocket = await connect('Ivo', ivo.token);

  const createAck = await emitAck(gusSocket, 'create_tournament', {
    name: 'Triple Check Cup',
    timeControl: { initialSeconds: 180, incrementSeconds: 0 },
    isChess960: false,
    isThreeCheck: true,
  });
  check(createAck.ok === true, "Gus's create_tournament ack is ok");

  const hanaJoinAck = await emitAck(hanaSocket, 'join_tournament', { code: createAck.code });
  check(hanaJoinAck.ok === true, 'Hana joins with the code');
  check(hanaJoinAck.tournament.isThreeCheck === true, 'the lobby state Hana receives reports isThreeCheck: true');

  const readyPromise = Promise.race([
    waitFor(gusSocket, 'tournament_match_ready'),
    waitFor(hanaSocket, 'tournament_match_ready'),
    waitFor(ivoSocket, 'tournament_match_ready'),
  ]);
  await emitAck(ivoSocket, 'join_tournament', { code: createAck.code });
  const startAck = await emitAck(gusSocket, 'start_tournament', { tournamentId: createAck.tournamentId });
  check(startAck.ok === true, 'the tournament starts successfully');

  const readyPayload = await readyPromise;
  check(readyPayload.isThreeCheck === true, 'the first tournament_match_ready payload also reports isThreeCheck: true');

  gusSocket.disconnect();
  hanaSocket.disconnect();
  ivoSocket.disconnect();
}

async function testTorpedoFlagThreadsThrough() {
  console.log('\n=== 6. Torpedo flag propagates: create -> lobby -> match, and cannot be combined ===');
  const tess = await registerUser(`tess_${randomUUID().slice(0, 6)}`);
  const uma = await registerUser(`uma_${randomUUID().slice(0, 6)}`);
  const vic = await registerUser(`vic_${randomUUID().slice(0, 6)}`);
  const tessSocket = await connect('Tess', tess.token);
  const umaSocket = await connect('Uma', uma.token);
  const vicSocket = await connect('Vic', vic.token);

  const timeControl = { initialSeconds: 180, incrementSeconds: 0 };
  const mixed = await emitAck(tessSocket, 'create_tournament', { name: 'Mixed Cup', timeControl, isChess960: true, isTorpedo: true });
  check(mixed.ok === false && /cannot be combined/i.test(mixed.error), 'Torpedo + Chess960 is refused on create_tournament');

  const createAck = await emitAck(tessSocket, 'create_tournament', { name: 'Torpedo Cup', timeControl, isTorpedo: true });
  check(createAck.ok === true, "Tess's create_tournament ack is ok");

  const umaJoinAck = await emitAck(umaSocket, 'join_tournament', { code: createAck.code });
  check(umaJoinAck.ok === true, 'Uma joins with the code');
  check(umaJoinAck.tournament.isTorpedo === true, 'the lobby state Uma receives reports isTorpedo: true');

  const readyPromise = Promise.race([
    waitFor(tessSocket, 'tournament_match_ready'),
    waitFor(umaSocket, 'tournament_match_ready'),
    waitFor(vicSocket, 'tournament_match_ready'),
  ]);
  await emitAck(vicSocket, 'join_tournament', { code: createAck.code });
  const startAck = await emitAck(tessSocket, 'start_tournament', { tournamentId: createAck.tournamentId });
  check(startAck.ok === true, 'the tournament starts successfully');

  const readyPayload = await readyPromise;
  check(readyPayload.isTorpedo === true && readyPayload.isRacingKings === false, 'the first tournament_match_ready payload also reports isTorpedo: true');

  tessSocket.disconnect();
  umaSocket.disconnect();
  vicSocket.disconnect();
}

async function testKnightmateFlagThreadsThrough() {
  console.log('\n=== 7. Knightmate flag propagates: create -> lobby -> match, and cannot be combined ===');
  const kit = await registerUser(`kit_${randomUUID().slice(0, 6)}`);
  const lea = await registerUser(`lea_${randomUUID().slice(0, 6)}`);
  const max = await registerUser(`max_${randomUUID().slice(0, 6)}`);
  const kitSocket = await connect('Kit', kit.token);
  const leaSocket = await connect('Lea', lea.token);
  const maxSocket = await connect('Max', max.token);

  const timeControl = { initialSeconds: 180, incrementSeconds: 0 };
  const mixed = await emitAck(kitSocket, 'create_tournament', { name: 'Mixed Cup 2', timeControl, isChess960: true, isKnightmate: true });
  check(mixed.ok === false && /cannot be combined/i.test(mixed.error), 'Knightmate + Chess960 is refused on create_tournament');

  const createAck = await emitAck(kitSocket, 'create_tournament', { name: 'Knightmate Cup', timeControl, isKnightmate: true });
  check(createAck.ok === true, "Kit's create_tournament ack is ok");

  const leaJoinAck = await emitAck(leaSocket, 'join_tournament', { code: createAck.code });
  check(leaJoinAck.ok === true, 'Lea joins with the code');
  check(leaJoinAck.tournament.isKnightmate === true, 'the lobby state Lea receives reports isKnightmate: true');

  const readyPromise = Promise.race([
    waitFor(kitSocket, 'tournament_match_ready'),
    waitFor(leaSocket, 'tournament_match_ready'),
    waitFor(maxSocket, 'tournament_match_ready'),
  ]);
  await emitAck(maxSocket, 'join_tournament', { code: createAck.code });
  const startAck = await emitAck(kitSocket, 'start_tournament', { tournamentId: createAck.tournamentId });
  check(startAck.ok === true, 'the tournament starts successfully');

  const readyPayload = await readyPromise;
  check(readyPayload.isKnightmate === true && readyPayload.isTorpedo === false, 'the first tournament_match_ready payload also reports isKnightmate: true');
  check(readyPayload.fen === 'rmbqkbmr/pppppppp/8/8/8/8/PPPPPPPP/RMBQKBMR w KQkq - 0 1', 'and the match starts from the Knightmate position');

  kitSocket.disconnect();
  leaSocket.disconnect();
  maxSocket.disconnect();
}

// --- Command #65: a tournament for EVERY 2-player variant (From Position and Setup Chess excepted) ----------------------------------
const ALL_VARIANT_KEYS = ['isChess960', 'isKingOfTheHill', 'isThreeCheck', 'isSetupChess', 'isFogOfWar', 'isGiveaway', 'isAtomic', 'isDuckChess', 'isSpellChess', 'isHorde', 'isRacingKings', 'isTorpedo', 'isKnightmate', 'isCrazyhouse'];
const PLAIN_PLIES = [{ from: 'e2', to: 'e4' }, { from: 'e7', to: 'e5' }];
// One entry per variant a tournament accepts. `plies` alternate White, Black, ... and are legal in that variant's own rules; the
// literal start FENs are the ones a normal online room of that variant starts from (no start FEN = random / redacted start).
const VARIANT_TOURNAMENT_CASES = [
  { key: 'isFogOfWar', label: 'Fog of War', plies: PLAIN_PLIES },
  { key: 'isGiveaway', label: 'Giveaway', plies: PLAIN_PLIES },
  { key: 'isAtomic', label: 'Atomic', plies: PLAIN_PLIES },
  { key: 'isDuckChess', label: 'Duck Chess', plies: [{ from: 'e2', to: 'e4', duckTo: 'a3' }, { from: 'e7', to: 'e5', duckTo: 'a6' }] },
  { key: 'isSpellChess', label: 'Spell Chess', plies: PLAIN_PLIES },
  { key: 'isHorde', label: 'Horde', startFen: 'rnbqkbnr/pppppppp/8/1PP2PP1/PPPPPPPP/PPPPPPPP/PPPPPPPP/PPPPPPPP w kq - 0 1', plies: [{ from: 'c5', to: 'c6' }, { from: 'e7', to: 'e5' }] },
  { key: 'isRacingKings', label: 'Racing Kings', startFen: '8/8/8/8/8/8/krbnNBRK/qrbnNBRQ w - - 0 1', plies: [{ from: 'e2', to: 'f4' }, { from: 'd2', to: 'c4' }] },
  { key: 'isTorpedo', label: 'Torpedo', plies: PLAIN_PLIES },
  { key: 'isKnightmate', label: 'Knightmate', startFen: 'rmbqkbmr/pppppppp/8/8/8/8/PPPPPPPP/RMBQKBMR w KQkq - 0 1', plies: PLAIN_PLIES },
  { key: 'isCrazyhouse', label: 'Crazyhouse', plies: [{ from: 'e2', to: 'e4' }, { from: 'd7', to: 'd5' }, { from: 'e4', to: 'd5' }] },
];

let sharedTrio = null;
/** Three accounts for the whole variant section (register is rate limited per address, so they are made once and reused with fresh sockets). */
async function variantTrio() {
  if (!sharedTrio) {
    const tag = randomUUID().slice(0, 6);
    sharedTrio = [await registerUser(`vta_${tag}`), await registerUser(`vtb_${tag}`), await registerUser(`vtc_${tag}`)];
  }
  return sharedTrio;
}

async function playVariantTournament(variantCase) {
  console.log(`\n=== Tournament: ${variantCase.label} (create, join, play legal moves, result recorded) ===`);
  const [creator, second, third] = await variantTrio();
  const sockets = [await connect('P1', creator.token), await connect('P2', second.token), await connect('P3', third.token)];
  const userNameById = { [creator.userId]: 'P1', [second.userId]: 'P2', [third.userId]: 'P3' };
  const ready = [];
  sockets.forEach((socket, index) => socket.on('tournament_match_ready', (payload) => ready.push({ who: index, payload })));

  const timeControl = { initialSeconds: 300, incrementSeconds: 0 };
  const createAck = await emitAck(sockets[0], 'create_tournament', { name: `${variantCase.label} Cup`, timeControl, [variantCase.key]: true });
  check(createAck.ok === true, `${variantCase.label}: create_tournament is accepted`);
  const joinAck = await emitAck(sockets[1], 'join_tournament', { code: createAck.code });
  check(joinAck.ok === true && joinAck.tournament[variantCase.key] === true, `${variantCase.label}: the lobby state reports ${variantCase.key}: true`);
  check(ALL_VARIANT_KEYS.filter((k) => k !== variantCase.key).every((k) => joinAck.tournament[k] === false), `${variantCase.label}: the lobby state reports every other variant flag false`);
  await emitAck(sockets[2], 'join_tournament', { code: createAck.code });
  const startAck = await emitAck(sockets[0], 'start_tournament', { tournamentId: createAck.tournamentId });
  check(startAck.ok === true, `${variantCase.label}: the tournament starts with 3 players`);

  const deadline = Date.now() + 5000;
  while (ready.length < 2 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 25));
  check(ready.length === 2 && ready[0].payload.roomId === ready[1].payload.roomId, `${variantCase.label}: one pair got the same tournament_match_ready room`);
  check(ready.every((e) => e.payload[variantCase.key] === true), `${variantCase.label}: tournament_match_ready carries ${variantCase.key}: true`);
  check(ready.every((e) => ALL_VARIANT_KEYS.filter((k) => k !== variantCase.key).every((k) => e.payload[k] === false)), `${variantCase.label}: tournament_match_ready carries every other flag false`);
  if (variantCase.startFen) check(ready.every((e) => e.payload.fen === variantCase.startFen), `${variantCase.label}: the match starts from the variant's own position`);

  const white = ready.find((e) => e.payload.color === 'w');
  const black = ready.find((e) => e.payload.color === 'b');
  const roomId = white.payload.roomId;
  for (let i = 0; i < variantCase.plies.length; i++) {
    const mover = i % 2 === 0 ? white : black;
    const ack = await emitAck(sockets[mover.who], 'make_move', { roomId, ...variantCase.plies[i] });
    check(ack.ok === true, `${variantCase.label}: ply ${i + 1} (${variantCase.plies[i].from}-${variantCase.plies[i].to}) is accepted${ack.ok ? '' : ` (${ack.error})`}`);
  }

  const blackUserId = white.payload.opponent.userId;
  const gameOvers = [waitFor(sockets[white.who], 'game_over'), waitFor(sockets[black.who], 'game_over')];
  await emitAck(sockets[white.who], 'resign', { roomId });
  const [whiteResult] = await Promise.all(gameOvers);
  check(whiteResult.reason === 'resignation', `${variantCase.label}: the game ends by resignation`);

  let blackRow = null;
  const standingsDeadline = Date.now() + 5000;
  while (Date.now() < standingsDeadline) {
    const res = await emitAck(sockets[0], 'get_tournament_standings', { tournamentId: createAck.tournamentId });
    blackRow = res.standings.standings.find((r) => r.userId === blackUserId);
    if (blackRow && blackRow.played === 1) break;
    await new Promise((r) => setTimeout(r, 50));
  }
  check(blackRow && blackRow.points === 1 && blackRow.played === 1, `${variantCase.label}: the result is recorded - ${userNameById[blackUserId]} (Black, the resigner's opponent) has 1 point after 1 game`);
  sockets.forEach((s) => s.disconnect());
}

async function testEveryVariantHasATournament() {
  for (const variantCase of VARIANT_TOURNAMENT_CASES) await playVariantTournament(variantCase);
}

async function testImpossibleTournamentsAreRefused() {
  console.log('\n=== Tournament creation refuses From Position, Setup Chess and combined variants ===');
  const [creator] = await variantTrio();
  const socket = await connect('Creator', creator.token);
  const timeControl = { initialSeconds: 300, incrementSeconds: 0 };
  const create = (extra) => emitAck(socket, 'create_tournament', { name: 'Refused Cup', timeControl, ...extra });

  const fromPosition = await create({ initialFen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1' });
  check(fromPosition.ok === false && /From Position/i.test(fromPosition.error), 'From Position (initialFen) is refused: challenge only');
  const setupChess = await create({ isSetupChess: true });
  check(setupChess.ok === false && /Setup Chess/i.test(setupChess.error), 'Setup Chess is refused with its own message');
  const combos = [
    { isAtomic: true, isHorde: true },
    { isCrazyhouse: true, isKingOfTheHill: true },
    { isDuckChess: true, isChess960: true },
    { isFogOfWar: true, isThreeCheck: true },
    { isGiveaway: true, isSpellChess: true },
    { isRacingKings: true, isTorpedo: true },
  ];
  for (const flags of combos) {
    const res = await create(flags);
    check(res.ok === false && /cannot be combined/i.test(res.error), `${Object.keys(flags).join(' + ')} is refused as a combined variant`);
  }
  const classicCombo = await create({ isChess960: true, isKingOfTheHill: true });
  check(classicCombo.ok === true, 'Chess960 + King of the Hill (the classic combinations) is still accepted');
  socket.disconnect();
}

/**
 * Command #68 (app TODO "Rejoin ... two known limits", tournament half): an app restart in the middle of a tournament game resumes the GAME
 * with a brand-new socket (rejoin_game), but participant tracking is keyed by socket.id - so the new socket also sends rejoin_tournament and
 * from then on the standings pushes reach IT (without it they went to the dead socket's id). Guests, non-participants and unknown ids are refused.
 */
async function testResumedGameReregistersAsParticipant() {
  console.log('\n=== Tournament: a resumed game after a restart re-registers its new socket (rejoin_tournament), standings pushes reach it ===');
  // No new accounts: this run already registers 20, exactly the default auth limit per 15 minutes (src/lib/authRateLimit.ts; this script
  // must not name its test override - CHECKLIST.md section 7 - and the CI server does not set one). The variant trio plays, and any earlier
  // account (not in this tournament) is the outsider - taken from the cleanup tracker, so it is one that is deleted at the end.
  const trio = await variantTrio();
  const outsider = users.trackedUsers.find((u) => !trio.includes(u));
  check(!!outsider, 'resume: an earlier tracked account is reused as the outsider (no extra registration)');
  check(users.trackedUsers.length <= 20, `resume: the run stays within the default auth limit of 20 registrations, all tracked for cleanup (${users.trackedUsers.length})`);
  const sockets = [await connect('R1', trio[0].token), await connect('R2', trio[1].token), await connect('R3', trio[2].token)];
  const ready = [];
  sockets.forEach((socket, index) => socket.on('tournament_match_ready', (payload) => ready.push({ who: index, payload })));
  const createAck = await emitAck(sockets[0], 'create_tournament', { name: 'Resume Cup', timeControl: { initialSeconds: 300, incrementSeconds: 0 } });
  await emitAck(sockets[1], 'join_tournament', { code: createAck.code });
  await emitAck(sockets[2], 'join_tournament', { code: createAck.code });
  check((await emitAck(sockets[0], 'start_tournament', { tournamentId: createAck.tournamentId })).ok === true, 'resume: the tournament starts');
  const deadline = Date.now() + 5000;
  while (ready.length < 2 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 25));
  const white = ready.find((e) => e.payload.color === 'w');
  const black = ready.find((e) => e.payload.color === 'b');
  check(!!white && !!black, 'resume: one pair is playing');
  const roomId = white.payload.roomId;

  // the app is killed and restarted: White's socket goes away, a new one with the same account token resumes the game
  sockets[white.who].disconnect();
  await new Promise((r) => setTimeout(r, 200));
  const restarted = await connect('R-restarted', trio[white.who].token);
  const re = await emitAck(restarted, 'rejoin_game', { roomId, playerToken: white.payload.playerToken });
  check(re.ok === true && re.state.color === 'w', 'resume: the new socket rejoins the tournament game');

  // refused cases first: a guest, an outsider, an unknown id
  const guest = await connect('R-guest');
  check((await emitAck(guest, 'rejoin_tournament', { tournamentId: createAck.tournamentId })).ok === false, 'resume: a guest cannot re-register');
  const stranger = await connect('R-outsider', outsider.token);
  check((await emitAck(stranger, 'rejoin_tournament', { tournamentId: createAck.tournamentId })).ok === false, 'resume: an account that is not a participant cannot register through rejoin_tournament');
  check((await emitAck(restarted, 'rejoin_tournament', { tournamentId: 'no-such-tournament' })).ok === false, 'resume: an unknown tournament id is refused');

  const reattach = await emitAck(restarted, 'rejoin_tournament', { tournamentId: createAck.tournamentId });
  check(reattach.ok === true && reattach.standings?.yourNextMatch?.roomId === roomId, "resume: rejoin_tournament re-registers the new socket and answers with the caller's standings (the active match)");

  const pushed = waitFor(restarted, 'tournament_standings_update');
  const strangerHeard = [];
  stranger.on('tournament_standings_update', (p) => strangerHeard.push(p));
  await emitAck(sockets[black.who], 'resign', { roomId });
  const update = await pushed;
  const whiteRow = update.standings.find((r) => r.userId === trio[white.who].userId);
  check(whiteRow?.points === 1 && whiteRow.played === 1, 'resume: the standings push after the game reaches the NEW socket (White won by resignation: 1 point)');
  check(strangerHeard.length === 0, 'resume: the refused outsider hears no standings');
  [restarted, guest, stranger, ...sockets].forEach((s) => s.disconnect());
}

async function run() {
  console.log(`Connecting to ${SERVER_URL} ...`);
  await testGuestsAreRejected();
  await testMinimumPlayersToStart();
  await testFullRoundRobinProgression();
  await testKingOfTheHillFlagThreadsThrough();
  await testThreeCheckFlagThreadsThrough();
  await testTorpedoFlagThreadsThrough();
  await testKnightmateFlagThreadsThrough();
  await testEveryVariantHasATournament();
  await testImpossibleTournamentsAreRefused();
  await testResumedGameReregistersAsParticipant(); // last: it reuses the accounts registered above
}

async function main() {
  let failure = null;
  try {
    await run();
  } catch (err) {
    failure = err;
  } finally {
    // On success AND on failure: the accounts this run registered must not outlive it.
    const cleaned = await users.cleanup();
    if (!failure && !cleaned.skipped && cleaned.remaining > 0) failure = new Error(`cleanup left ${cleaned.remaining} test account(s) behind`);
  }
  if (failure) {
    console.error('\nTEST FAILED:', failure.message);
    console.error(failure.stack);
    process.exit(1);
  }
  console.log(`\nAll good — ${passedChecks} checks passed.`);
  process.exit(0);
}

main();
