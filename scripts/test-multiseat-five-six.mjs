/**
 * 5 and 6 Player Chess ONLINE (command #97): the room manager and the lobby of test-multiseat.mjs with five and with six seats. Both are the SAME classes as for 3 Player Chess: the variant says how many
 * seats there are. Every scenario below runs once per game, on the rules a number of seats could break.
 *
 *   npm run test:multiseatFiveSix        (tsx; no server, no database; a stub io + Node fake timers; the app checked out at ../)
 *
 * Guarded: a room has exactly the seats of its variant; the turn goes round all of them and past whoever is stalemated or out; mate, flag, resignation and staying away take a seat out and the places
 * are the reverse order; the active players share first place in a draw; a resign sent twice counts once; a rejoin and a spectator get the server's position; bots fill any number of seats, clamped to the
 * ceiling; one lobby holds the three games apart and starts each at its own number. No timer outlives its game. Every number that a rule fixes is a literal.
 */
import assert from 'node:assert/strict';
import { mock } from 'node:test';
import { eventsOf, mulberry32, startFakeTimers, stubIo } from './fourplayer-test-kit.mjs';
import { onlyBotsLeft } from './multiseat-only-bots.mjs';
import { findMove as appFindMove, playMove as appPlayMove, removeSeat as appRemoveSeat, startGame as appStartGame } from '../../src/logic/multiSeat/game.ts';
import { parsePosition as appParsePosition, serializePosition as appSerializePosition } from '../../src/logic/multiSeat/state.ts';
import * as E from '../src/game/multiSeat/index.ts';
import { SeatMatchmaker } from '../src/game/fourPlayerMatchmaking.ts';
import { MULTI_SERVER_BOT_MAX_ELO } from '../src/game/multiSeatConfig.ts';
import { MultiSeatRoomManager } from '../src/game/multiSeatRooms.ts';
import { MULTI_SEATS, validateMultiVariant } from '../src/game/multiSeatWire.ts';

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

const { liveTimeouts } = startFakeTimers();
const tick = (ms) => mock.timers.tick(ms);
const TC = { initialSeconds: 600, incrementSeconds: 0 };
const range = (n) => Array.from({ length: n }, (_, i) => i);
const GAMES = [
  { variant: 'fivePlayer', seats: 5 },
  { variant: 'sixPlayer', seats: 6 },
];

const games = [];
/** "0K:0e1 1R:2e4": owner + letter : cell, on a board of `seats` halves. */
function position(seats, pieces, { turn = 0, out = '-', quiet = 0 } = {}) {
  const at = new Map(pieces.split(' ').map((one) => [one.split(':')[1], one.split(':')[0]]));
  const half = (seat) => [4, 3, 2, 1].map((rank) => [...'abcdefgh'].map((file) => at.get(`${seat}${file}${rank}`) ?? '.').join(',').replace(/\.(,\.)*/g, (gap) => String((gap.length + 1) / 2))).join('/');
  const parsed = E.parsePosition([range(seats).map(half).join('|'), turn, '-', '-', out, quiet].join(' '));
  assert.ok(parsed, `impossible position: ${pieces}`);
  return E.gameFrom(parsed).state;
}
/** Humans S0, S1, .. (or bots, by seat). `sockets[seat]` is the seat's current connection. */
function newGame({ variant, seats }, { tc = TC, bots = [], elo, pieces, setup, ...options } = {}) {
  const io = stubIo();
  const mgr = new MultiSeatRoomManager(io, { botRng: mulberry32(7), graceMs: 45_000, ...options });
  const table = range(seats).map((i) => (bots.includes(i) ? { kind: 'bot', socketId: null, name: 'Bot', ...(elo ? { elo } : {}) } : { kind: 'human', socketId: `S${i}`, name: `P${i}`, userId: `U${i}` }));
  const { roomId: id, tokens } = mgr.createRoom({ variant, seats: table, timeControl: tc });
  const room = mgr.rooms.get(id);
  if (pieces) room.state = position(seats, pieces, setup); // white-box: test set-up only
  const g = { io, mgr, id, tokens, room, sockets: range(seats).map((i) => `S${i}`) };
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

same(MULTI_SEATS, { threePlayer: 3, fivePlayer: 5, sixPlayer: 6 }, 'the variant says how many seats a game has');

for (const game of GAMES) {
  const { variant, seats } = game;
  const all = range(seats);
  const lastSeat = seats - 1;
  const KINGS = all.map((seat) => `${seat}K:${seat}e1`).join(' ');
  /** Everybody's king at home, but seat 2's is in its corner. */
  const CORNERED = all.map((seat) => `${seat}K:${seat}${seat === 2 ? 'a1' : 'e1'}`).join(' ');

  console.log(`\n=== ${seats} Player Chess: a new game ===`);
  {
    const g = newGame(game);
    const found = eventsOf(g.io, 'multi_match_found');
    const start = App.serializePosition(App.startGame(seats));
    same(found.map((e) => [e.id, e.payload.seat, e.payload.seq, e.payload.position]), all.map((i) => [`S${i}`, i, 0, start]), `${seats} humans each get their own seat and the app engine's start position`);
    same([found[0].payload.variant, found[0].payload.clocksMs, found[0].payload.seats.length], [variant, all.map(() => 600_000), seats], '...with the variant id and a clock for everybody');
    check(new Set(g.tokens).size === seats && found.every((e) => g.tokens.filter((t) => JSON.stringify(e.payload).includes(t)).length === 1 && e.payload.playerToken === g.tokens[e.payload.seat]), '...and their own token, nobody else\'s');
    const human = (i) => ({ kind: 'human', socketId: `X${i}`, name: 'x' });
    for (const wrong of [2, 3, 4, 5, 6, 7].filter((n) => n !== seats)) {
      assert.throws(() => new MultiSeatRoomManager(stubIo()).createRoom({ variant, seats: range(wrong).map(human), timeControl: TC }), new RegExp(`exactly ${seats} seats`), `${wrong} seats`);
    }
    check(true, 'any other number of seats makes no room, those of the two other games included');
    clean();
  }

  console.log(`\n=== ${seats} Player Chess: turns, a skipped seat, a mate ===`);
  {
    const g = newGame(game, { tc: { initialSeconds: 600, incrementSeconds: 5 } });
    let replay = App.startGame(seats);
    for (const seat of all) {
      const text = `${seat}e2-${seat}e4`;
      same([g.room.state.turn, g.mv((seat + 1) % seats, `${(seat + 1) % seats}e2-${(seat + 1) % seats}e4`).error], [seat, 'Not your turn.'], `seat ${seat} is to move and the next one is not`);
      tick(2000);
      g.play(text);
      replay = App.playMove(replay, App.findMove(replay, text)).state;
      for (const socket of g.sockets) assert.deepEqual([g.last(socket).seq, g.last(socket).position], [seat + 1, App.serializePosition(replay)]);
    }
    same([g.room.state.turn, g.last().clocksMs], [0, all.map(() => 603_000)], 'one round: everybody saw the same positions, paid 2 s, got 5 s, and it is Red\'s turn again');
    same(g.mv(0, `${seats}e2-${seats}e4`).ok, false, 'a cell of a seat that is not there is refused');

    const s = newGame(game, { pieces: `${CORNERED} 0Q:2b3`, setup: { turn: 1 } });
    tick(3000);
    s.play('1e1-1d1');
    same([s.last().events.map((e) => `${e.kind} ${e.seat}`), s.room.state.turn, s.out()], [['move 1', 'passed 2'], 3, ''], 'a stalemated seat is skipped and stays in the game');
    same(s.last().clocksMs[2], 600_000, '...and the skipped turn costs it no time');
    for (let seat = 3; seat < seats; seat++) s.play(`${seat}e1-${seat}d1`);
    s.play('2b3-2b4', '1d1-1e1');
    same([s.room.state.turn, s.mv(2, '2a1-2a2').ok], [2, true], '...and it plays again when a move exists');

    const m = newGame(game, { pieces: `${CORNERED} 0R:2h2 0R:2g3 2P:0a3` });
    m.play('2g3-2g1');
    check(m.out() === '', 'a mating move takes nobody out before that turn arrives');
    m.play('1e1-1d1');
    same([m.out(), m.room.state.turn, m.last().events.map((e) => e.kind)], ['2 checkmate', 3, ['move', 'eliminated']], 'the mated seat is out when its turn arrives, and the next one is on move');
    check(m.last().position.split(' ')[4] === '2m' && m.last().position.includes('2P'), '...its pieces stay on the board, grey');
    same(m.mv(2, '2a1-2a2'), { ok: false, error: 'You are out of this game.' }, '...and it cannot move');
    for (let seat = 3; seat < seats; seat++) m.play(`${seat}e1-${seat}d1`);
    m.play('0e1-0d1', '1d1-1e1');
    same(m.room.state.turn, 3, 'the next round goes past it');
    clean();
  }

  console.log(`\n=== ${seats} Player Chess: resigning, time, staying away ===`);
  {
    const g = newGame(game);
    same([g.resign(lastSeat), g.room.state.turn, g.out()], [{ ok: true }, 0, `${lastSeat} resignation`], 'a player may resign out of turn; Red is still on move');
    const { seq } = g.room;
    g.drop(lastSeat);
    same([g.resign(lastSeat), g.back(lastSeat).ok, g.resign(lastSeat), g.room.seq, g.over().length].slice(1), [true, { ok: true }, seq, 0], 'the same resign again, also after a reconnect: ok, nothing is published and nobody else goes out');
    for (let seat = lastSeat - 1; seat > 0; seat--) g.resign(seat);
    same([g.over()[0].reason, g.over()[0].winners, g.over()[0].places, g.over().length], ['lastStanding', [0], all.map((seat) => seat + 1), 1], 'everybody else resigns, the last seat first: one winner, the places are the reverse order, one end');
    same([g.resign(1), g.over().length, g.mgr.rooms.has(g.id)], [{ ok: true }, 1, false], '...and a resign that arrives late is still ok');

    const t = newGame(game, { tc: { initialSeconds: 60, incrementSeconds: 0 } });
    tick(59_999);
    check(t.out() === '', 'at 59.999 s nobody is out');
    tick(1);
    same([t.last().actor, t.out(), t.room.state.turn, t.last().clocksMs], ['clock', '0 timeout', 1, all.map((seat) => (seat === 0 ? 0 : 60_000))], 'at 60 s seat 0 is out on time and seat 1 is on move with a full clock');
    for (let flags = 0; flags < seats - 2; flags++) tick(60_000);
    same([t.over()[0].winners, t.over()[0].places], [[lastSeat], all.map((seat) => seats - seat)], 'the flags fall one after the other: the last seat wins');

    const a = newGame(game);
    a.play('0e2-0e4');
    a.drop(3);
    const seen = () => eventsOf(a.io, 'multi_seat_update', 'S0').at(-1).payload.seats;
    same([seen().length, seen()[3].connected, seen()[3].graceMsLeft], [seats, false, 45_000], 'the others see who is away and for how long the seat waits');
    tick(44_999);
    check(a.back(3).ok && a.out() === '', 'back within 45 s: nothing happened');
    a.drop(3);
    tick(45_000);
    same([a.last().actor, a.out(), a.room.state.turn], ['abandon', '3 resignation', 1], '45 s away: the seat is out, no bot takes it, the game goes on');
    all.forEach((seat) => a.drop(seat));
    tick(45_000);
    same([a.mgr.rooms.has(a.id), a.back(0).gameOver.reason], [false, 'abandoned'], 'nobody there for 45 s: the game ends with no result, which a late rejoin is told');
    clean();
  }

  console.log(`\n=== ${seats} Player Chess: draws, every active player shares first place ===`);
  {
    const kings = newGame(game, { pieces: `${KINGS} 1P:0e2 2N:2a3`, setup: { out: '2r' } });
    kings.play('0e1-0e2');
    const { reason, winners, places } = kings.over()[0];
    same([reason, winners, places], ['kingsOnly', all.filter((seat) => seat !== 2), all.map((seat) => (seat === 2 ? seats : 1))], `only kings left: ${seats - 1} share first place, the one who was out is last`);

    const r = newGame(game, { pieces: `${KINGS} 0R:0a1` });
    for (let round = 0; round < 4; round++) {
      for (const seat of all) {
        tick(1000); // (the rate limit counts moves per second)
        const [from, to] = seat === 0 ? ['a1', 'a2'] : ['e1', 'd1'];
        r.play(round % 2 === 0 ? `${seat}${from}-${seat}${to}` : `${seat}${to}-${seat}${from}`);
      }
    }
    same([r.over()[0].reason, r.over()[0].winners, r.over()[0].places], ['repetition', all, all.map(() => 1)], `threefold repetition: ${seats} first places`);
    clean();
  }

  console.log(`\n=== ${seats} Player Chess: rejoining, watching, the chat ===`);
  {
    const g = newGame(game, { tc: { initialSeconds: 600, incrementSeconds: 2 } });
    const moves = all.map((seat) => `${seat}e2-${seat}e4`);
    g.play(moves[0]);
    g.drop(lastSeat);
    g.play(...moves.slice(1, -1));
    tick(7000);
    const { state } = g.back(lastSeat);
    let replay = App.startGame(seats);
    for (const { text } of state.log) replay = App.playMove(replay, App.findMove(replay, text)).state;
    same([state.seat, state.variant, state.seq, state.log.map((one) => one.text), state.position], [lastSeat, variant, seats - 1, moves.slice(0, -1), App.serializePosition(replay)], 'the last seat comes back on its own turn: the whole move list and the server\'s position');
    same(state.clocksMs, all.map((seat) => (seat === lastSeat ? 593_000 : 602_000)), '...with the clocks as of now');
    g.play(moves.at(-1));
    same(g.mgr.listActiveGames(), [{ roomId: g.id, variant, timeControlLabel: '10 | 2', seats: all.map((i) => ({ name: `P${i}`, kind: 'human' })) }], 'the game is listed with its variant and every name');
    const watched = g.mgr.spectate('W', { roomId: g.id }).state;
    same([watched.position, watched.seats.length, 'seat' in watched, 'playerToken' in watched], [E.serializePosition(g.room.state), seats, false, false], 'a spectator gets the running game, no seat and no token');
    g.play('0d2-0d4');
    same(g.last('W'), g.last('S1'), '...then every state the players get');
    same([g.mgr.makeMove('W', { roomId: g.id, move: '1d2-1d4' }).ok, g.mgr.resign('W', { roomId: g.id }).ok], [false, false], '...and can neither move nor resign');
    g.mgr.sendChat(g.sockets[lastSeat], { roomId: g.id, text: 'hello' });
    same(eventsOf(g.io, 'multi_chat_message').map((e) => [e.id, e.payload.fromSeat]), [...all.slice(0, -1).map((i) => [`S${i}`, lastSeat]), ['W', lastSeat]], 'the last seat chats: everybody else and the spectator read it');
    clean();
  }

  console.log(`\n=== ${seats} Player Chess: bots in the other seats (friend rooms) ===`);
  {
    const humans = [0, 2];
    const g = newGame(game, { bots: all.filter((seat) => !humans.includes(seat)) });
    const rng = mulberry32(seats);
    let guard = 0;
    while (g.mgr.rooms.has(g.id) && guard++ < 400) {
      const { turn } = g.room.state;
      if (humans.includes(turn) && g.room.seq < 90) {
        const legal = E.legalMoves(g.room.state);
        tick(200);
        g.play(E.moveText(legal[Math.floor(rng() * legal.length)]));
      } else if (g.room.seq >= 90 && humans.some((seat) => E.isActive(g.room.state, seat))) g.resign(humans.find((seat) => E.isActive(g.room.state, seat)));
      else tick(450);
    }
    // (humans resign from seq 90 on; until then a mate may end it earlier, in every case with nobody but bots left)
    const botSeats = all.filter((seat) => !humans.includes(seat));
    same([g.over()[0].reason, g.over()[0].winners, g.mgr.rooms.has(g.id)], ['onlyBots', botSeats.filter((seat) => E.isActive(g.room.state, seat)), false], 'both humans are out: the game is over at that step');
    let replay = App.startGame(seats);
    const byBots = new Set();
    for (const s of g.states()) {
      if (s.actor === 'bot') byBots.add(s.move.seat);
      if (s.move) replay = App.playMove(replay, App.findMove(replay, s.move.text)).state;
      else replay = App.removeSeat(replay, s.events[0].seat, s.actor === 'clock' ? 'timeout' : 'resignation').state;
      assert.equal(s.position, App.serializePosition(replay), `seq ${s.seq}`);
    }
    same([...byBots].sort(), all.filter((seat) => !humans.includes(seat)), `${seats - 2} bots answer by themselves; every published position is the app engine's`);
    check(g.states().length === g.room.seq && g.room.seq > 90, '...with no seq missing, up to the resignation that ended it');

    const asked = [];
    const strong = newGame(game, { bots: [0], elo: 3000, chooseBotMove: (state, elo) => (asked.push(elo), E.legalMoves(state)[0]) });
    tick(450);
    const { depth, nodeBudget } = E.multiSeatBotLevel(1500);
    same([asked, MULTI_SERVER_BOT_MAX_ELO, depth, nodeBudget, strong.room.seq], [[1500], 1500, 2, 10_000, 1], 'a server bot is clamped to 1500: two plies and 10 000 positions at most, whatever the number of seats');
    clean();
  }
}

for (const game of GAMES) onlyBotsLeft({ seats: game.seats, start: (options) => newGame(game, options), check, same, tick, clean, liveTimeouts, eventsOf, legalMoves: E.legalMoves, moveText: E.moveText });

console.log('\n=== One lobby for the three games ===');
{
  const starts = [];
  const notes = [];
  const lobby = new SeatMatchmaker(
    { seats: (variant) => MULTI_SEATS[variant], minHumansToFill: null, validateVariant: validateMultiVariant },
    { startGame: (seats, timeControl, label, variant) => starts.push([variant, seats.map((s) => `${s.kind} ${s.name}`).sort()]), notify: (id, update, variant) => notes.push([id, update.queued, variant]), randomInt: () => 0 }
  );
  const join = (id, variant) => lobby.join({ socketId: id, userId: null, name: id, timeControl: TC, variant });
  for (const variant of ['threePlayer', 'fivePlayer', 'sixPlayer']) for (const n of [1, 2]) assert.ok(join(`${variant}${n}`, variant).ok);
  same([starts.length, notes.at(-1)], [0, ['sixPlayer2', 2, 'sixPlayer']], 'two players wait for each game of the same control: six people, and no game begins');
  join('fivePlayer3', 'fivePlayer');
  join('fivePlayer4', 'fivePlayer');
  join('sixPlayer3', 'sixPlayer');
  tick(3_600_000);
  same([starts.length, liveTimeouts.size, lobby.lobbySize(TC, 'fivePlayer'), lobby.lobbySize(TC, 'sixPlayer')], [0, 0, 4, 3], 'four of five wait as long as it takes: no bot fills a queue');
  join('fivePlayer5', 'fivePlayer');
  same(starts, [['fivePlayer', [1, 2, 3, 4, 5].map((n) => `human fivePlayer${n}`)]], 'the fifth starts 5 Player Chess with those five');
  join('threePlayer3', 'threePlayer');
  same(starts.at(-1), ['threePlayer', [1, 2, 3].map((n) => `human threePlayer${n}`)], 'the third starts 3 Player Chess');
  for (const n of [4, 5]) join(`sixPlayer${n}`, 'sixPlayer');
  same(starts.length, 2, 'five are not enough for six');
  join('sixPlayer6', 'sixPlayer');
  same([starts.at(-1), lobby.size()], [['sixPlayer', [1, 2, 3, 4, 5, 6].map((n) => `human sixPlayer${n}`)], 0], 'the sixth starts 6 Player Chess, and nobody is left waiting');
}

mock.timers.reset();
console.log(`\nAll ${passed} checks passed.`);
process.exit(0);
