/**
 * Multi-seat chess ONLINE (3, 5 and 6 Player Chess) - what differs from the 4-seat family's tunables. Everything else (chat interval, move rate limit, retention, spectator and list limits, the 45 s
 * grace with its guarded FOUR_GRACE_MS test override, bot pace, strength and name) is fourPlayerConfig.ts itself, so the two families cannot drift apart (user rule: the 4 Player pattern).
 */

/**
 * The hard ceiling on a server bot's ELO. A decision runs synchronously on the event loop that serves every game. Measured on this engine (three seeded 60-ply bot games per level): 1200 -> at most
 * 42 ms, 1500 -> 59 ms, 1700 (the first level that looks 3 plies deep) -> 116 ms, 2400 -> 298 ms. Friend-room bots are FOUR_BOT_ELO (1200); a test asserts the clamp and that it stays below depth 3.
 *
 * With 5 and 6 seats (command #97; compiled code, three seeded games per level on a 4-core cloud VM; mean / p99 / longest single decision): 5 seats 1200 -> 17 / 51 / 69 ms, 1500 -> 18 / 61 / 71 ms,
 * 1700 -> 78 / 130 / 158 ms; 6 seats 1200 -> 23 / 72 / 103 ms, 1500 -> 23 / 71 / 76 ms, 1700 -> 89 / 149 / 197 ms. The readings just over 100 ms were noise: every position decided three times costs
 * at most 83 ms by its own best time, at 1200 and at 1500. So 1500 stays the ceiling under the limit of 100 ms per decision, with little to spare at 6 seats, and 1700 is over it. The production server's
 * CPU was not measured.
 */
export const MULTI_SERVER_BOT_MAX_ELO = 1500;

/** From this initial time on (one day) a control is Daily: nobody is out for being away, the clock of days decides (as in a 2-player Daily game, rooms.ts). */
export const MULTI_DAILY_MIN_SECONDS = 86_400;
