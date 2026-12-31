/**
 * "Only bots left" (command #97c, USER DECISION 2026-12-31; the app's MULTISEAT_SPEC.md section 10, Q9): the same scenarios for 3, 5 and 6 seats, run by test-multiseat.mjs and
 * test-multiseat-five-six.mjs on their own room manager (fake timers, a stub io). When no HUMAN seat is active any more the game ends at that very step and the active bots share first place.
 *
 * `kit`: { seats, start(options) -> the script's game, check, same, tick, clean, liveTimeouts, eventsOf, legalMoves, moveText }.
 */
export function onlyBotsLeft({ seats, start, check, same, tick, clean, liveTimeouts, eventsOf, legalMoves, moveText }) {
  const all = Array.from({ length: seats }, (_, seat) => seat);
  const without = (gone) => all.filter((seat) => !gone.includes(seat));
  console.log(`\n=== ${seats} Player Chess: only bots left ===`);

  // The humans resign one by one: the game goes on until the last one leaves, and ends there although a bot is thinking.
  {
    const humans = seats === 3 ? [0] : all.slice(0, seats - 2);
    const bots = without(humans);
    const last = humans.at(-1);
    const g = start({ bots });
    g.mgr.spectate('W', { roomId: g.id });
    for (const seat of humans.slice(0, -1)) {
      g.resign(seat);
      check(g.mgr.rooms.has(g.id) && g.over().length === 0 && g.last().events.length === 1, `seat ${seat} resigned, another human plays on: the game goes on`);
    }
    g.play(moveText(legalMoves(g.room.state)[0]));
    tick(450);
    same([g.last().actor, g.last().move.seat, g.over().length, g.room.state.turn], ['bot', bots[0], 0, bots[1]], 'with one human left the bots still play; the next one is thinking');
    same(g.resign(last), { ok: true }, 'the last human resigns out of turn');
    const over = g.over()[0];
    same([over.reason, over.winners, over.places], ['onlyBots', bots, all.map((seat) => (bots.includes(seat) ? 1 : seats - seat))], 'the game ends at once: the bots share first place, the humans are the reverse order');
    same([g.last().actor, g.last().events.map((e) => e.kind), g.last().position === over.position], ['resign', ['eliminated', 'gameOver'], true], '...in the same step that took the last human out');
    same([...g.sockets.filter((_, seat) => humans.includes(seat)), 'W'].map((socket) => g.over(socket).length), [...humans, 'W'].map(() => 1), 'every player and the spectator are told once');
    same([liveTimeouts.size, g.mgr.rooms.has(g.id), g.mgr.listActiveGames(), g.mgr.hasLiveSeatFor(`U${last}`), g.mgr.isSeated(`S${last}`)], [0, false, [], false, false], 'no clock and no bot is left running, the room is gone and its players are free');
    const sent = eventsOf(g.io, 'multi_state').length;
    tick(120_000);
    same([eventsOf(g.io, 'multi_state').length, g.over().length], [sent, 1], 'two minutes later no bot has moved');
    same([g.resign(last), g.back(last).gameOver], [{ ok: true }, over], 'a late resign is ok and a late rejoin gets the result');
    clean();
  }

  // Mate, on the mated human's turn: the bot of seat 0 gives it, the bot of seat 1 moves in between.
  {
    const bots = without([2]);
    const pieces = `${all.map((seat) => `${seat}K:${seat}${seat === 2 ? 'a1' : 'e1'}`).join(' ')} 0R:2h2 0R:2g3`;
    const wanted = ['2g3-2g1', '1e1-1d1'];
    const g = start({ bots, pieces, chooseBotMove: (state) => legalMoves(state).find((move) => moveText(move) === wanted[state.turn]) });
    tick(450);
    same([g.last('S2').move.text, g.over('S2').length], ['2g3-2g1', 0], 'a bot gives mate: the human is not out before their turn');
    tick(450);
    const over = g.over('S2')[0];
    same([g.last('S2').events.map((e) => e.kind), g.out(), over.reason, over.winners, over.places[2]], [['move', 'eliminated', 'gameOver'], '2 checkmate', 'onlyBots', bots, seats], 'the last human is mated: the game ends in that step');
    check(liveTimeouts.size === 0, '...with no timer left');
    clean();
  }

  // The last human's flag falls; the same when they stay away.
  {
    const t = start({ bots: without([0]), tc: { initialSeconds: 60, incrementSeconds: 0 } });
    tick(59_999);
    check(t.over().length === 0, 'a second before the flag falls the game is on');
    tick(1);
    same([t.last().actor, t.out(), t.over()[0].reason, t.over()[0].winners, liveTimeouts.size], ['clock', '0 timeout', 'onlyBots', without([0]), 0], 'the last human runs out of time: the game ends');
    if (seats > 3) {
      const a = start({ bots: without([0, 1]) });
      a.resign(0);
      a.drop(1);
      tick(44_999);
      check(a.over().length === 0 && a.mgr.rooms.has(a.id), 'one human is out and watches, the other is away: their seat waits 45 s');
      tick(1);
      same([a.last().actor, a.over()[0].reason, a.over()[0].winners], ['abandon', 'onlyBots', without([0, 1])], 'the last human stayed away: the game ends');
    }
    clean();
  }

  // One bot left is the ordinary win, and without bots nothing changes.
  {
    const humans = all.slice(0, -1);
    const g = start({ bots: [seats - 1] });
    humans.forEach((seat) => g.resign(seat));
    same([g.over()[0].reason, g.over()[0].winners, g.over().length], ['lastStanding', [seats - 1], 1], 'a single bot left has won, as the last one standing');
    clean();
  }
}
