/**
 * Multi-seat chess ONLINE (3, 5 and 6 Player Chess) - the Socket.IO surface of the `multi_*` protocol (commands #92, #97; the app's MULTISEAT_SPEC.md sections 16 and 20).
 *
 * `registerMultiSeatHandlers(io)` is the ONLY thing index.ts calls. It adds its OWN `connection` listener and shares no event, room or queue with any other family. It follows fourPlayerHandlers.ts
 * and uses its boundary with the network as it is (`listen`: any payload, any ack, nothing escapes; the seat is the SOCKET's; the JWT names the user, else a guest). The rules live in the classes:
 * MultiSeatRoomManager, SeatMatchmaker (humans only) and FriendRooms (a code, a friend for every other seat, bots in the empty seats when the host starts - as the 4-seat friend rooms do).
 * There is ONE of each for the three games: a lobby and a room know their variant, and the variant says how many seats there are (MULTI_SEATS).
 *
 * EXCLUSIVE with every other variant: the validators accept `threePlayer`, `fivePlayer` and `sixPlayer` and nothing else, and no other family accepts them. One account has one seat and one socket waits in one queue
 * across ALL families (accountSeats.ts).
 */
import { randomInt as cryptoRandomInt } from 'node:crypto';
import type { Server, Socket } from 'socket.io';
import { clientIpOf, resolveTrustedHops } from '../lib/clientIp.js';
import { ALREADY_IN_A_QUEUE, accountSeatsFor } from './accountSeats.js';
import { FOUR_BOT_ELO, FOUR_BOT_NAME } from './fourPlayerConfig.js';
import { FOUR_ROOM_MESSAGES, listen, userIdFromHandshake, usernameFromDatabase } from './fourPlayerHandlers.js';
import { SeatMatchmaker, shuffled } from './fourPlayerMatchmaking.js';
import { fourControlLabel } from './fourPlayerRoomWire.js';
import type { FourSeatSetup } from './fourPlayerRooms.js';
import { FriendRooms, type FriendRoomDeps, type FriendRoomMember } from './friendRooms.js';
import { MultiSeatRoomManager, type MultiRoomManagerOptions } from './multiSeatRooms.js';
import {
  MULTI_SEATS,
  validateMultiJoinQueue,
  validateMultiRoomCreate,
  validateMultiRoomJoin,
  validateMultiVariant,
  type MultiFriendRoomView,
  type MultiServerToClientEvents,
  type MultiTimeControl,
  type MultiVariant,
} from './multiSeatWire.js';

type MultiFriendRooms = FriendRooms<MultiTimeControl, MultiVariant, MultiFriendRoomView>;

export interface MultiHandlerDeps {
  /** A user's display name; default: the username from the database. A rejection falls back to "Player". */
  resolveName?: (userId: string) => Promise<string>;
  /** A socket's user id (null = guest); default: the JWT in `handshake.auth.token`. */
  userIdOf?: (socket: Socket) => string | null;
  /** Tests: the bot's randomness, an injected chooser, the grace. */
  roomOptions?: MultiRoomManagerOptions;
  /** Tests: the source of the seat shuffles (default crypto.randomInt in the lobby and in the friend rooms). */
  randomInt?: (maxExclusive: number) => number;
  /** Hops of trusted proxies in front of the server (the join limiter's client address). */
  trustedProxyHops?: number;
  friendRoomOptions?: Partial<Pick<FriendRoomDeps<MultiTimeControl, MultiVariant, MultiFriendRoomView>, 'timers' | 'randomInt' | 'ttlMs' | 'capacity' | 'limiter'>>;
}

export function registerMultiSeatHandlers(
  io: Server,
  deps: MultiHandlerDeps = {}
): { rooms: MultiSeatRoomManager; matchmaker: SeatMatchmaker<MultiVariant>; friendRooms: MultiFriendRooms } {
  const rooms = new MultiSeatRoomManager(io, deps.roomOptions);
  const userIdOf = deps.userIdOf ?? userIdFromHandshake;
  const resolveName = deps.resolveName ?? usernameFromDatabase;
  const trustedProxyHops = deps.trustedProxyHops ?? resolveTrustedHops();
  const randomInt = deps.randomInt ?? cryptoRandomInt;

  const send = <K extends keyof MultiServerToClientEvents>(socketId: string, event: K, payload: Parameters<MultiServerToClientEvents[K]>[0]): void => {
    try {
      io.to(socketId).emit(event, payload);
    } catch (err) {
      console.error(`[multiSocket] failed to send ${event} to ${socketId}:`, err);
    }
  };
  const startGame = (seats: readonly FourSeatSetup[], timeControl: MultiTimeControl, timeControlLabel: string | undefined, variant: MultiVariant, from: 'queue' | 'friends'): void => {
    const { roomId } = rooms.createRoom({ variant, seats, timeControl, timeControlLabel });
    console.log(`[multiSocket] match_found room=${roomId} variant=${variant} from=${from} bots=${seats.filter((s) => s.kind === 'bot').length} ${timeControl.initialSeconds}+${timeControl.incrementSeconds}`);
  };

  const matchmaker = new SeatMatchmaker<MultiVariant>(
    { seats: (variant) => MULTI_SEATS[variant], minHumansToFill: null, validateVariant: validateMultiVariant },
    {
      randomInt,
      startGame: (seats, timeControl, label, variant) => startGame(seats, timeControl, label, variant, 'queue'),
      notify: (socketId, { queued }, variant) => send(socketId, 'multi_queue_update', { queued, needed: MULTI_SEATS[variant] }),
    }
  );

  const friendRooms: MultiFriendRooms = new FriendRooms<MultiTimeControl, MultiVariant, MultiFriendRoomView>({
    maxMembers: (variant) => MULTI_SEATS[variant],
    messages: FOUR_ROOM_MESSAGES,
    ...deps.friendRoomOptions,
    labelOf: fourControlLabel,
    makeView: (room, youAre, expiresInMs) => ({
      code: room.code,
      variant: room.extra,
      timeControl: room.timeControl,
      timeControlLabel: room.label,
      youAre,
      hostName: room.host.name,
      members: [room.host.name, ...room.friends.map((f) => f.name)],
      maxMembers: MULTI_SEATS[room.extra],
      phase: 'open',
      expiresInMs,
    }),
    notifyRoom: (socketId, view) => send(socketId, 'multi_room_update', view),
    notifyClosed: (socketId, reason) => send(socketId, 'multi_room_closed', { reason }),
    startWithBots: (members, timeControl, label, variant) => {
      const humans: FourSeatSetup[] = members.map((m) => ({ kind: 'human', socketId: m.socketId, name: m.name, userId: m.userId }));
      const bots: FourSeatSetup[] = Array.from({ length: MULTI_SEATS[variant] - humans.length }, () => ({ kind: 'bot', socketId: null, name: FOUR_BOT_NAME, elo: FOUR_BOT_ELO }));
      startGame(shuffled([...humans, ...bots], randomInt), timeControl, label, variant, 'friends');
    },
    isBusy: (socketId) => rooms.isSeated(socketId) || matchmaker.isQueued(socketId),
  });
  setInterval(() => friendRooms.sweep(), 5 * 60 * 1000).unref();

  const accountSeats = accountSeatsFor(io);
  accountSeats.register('multi', (accountId, callerSocketId) =>
    rooms.hasLiveSeatFor(accountId) ? 'playing' : matchmaker.holdsAccount(accountId, callerSocketId) || friendRooms.holdsAccount(accountId, callerSocketId) ? 'searching' : null
  );
  accountSeats.registerQueue('multi', (socketId) => matchmaker.isQueued(socketId));

  io.on('connection', (socket) => {
    const userId = userIdOf(socket);
    const nameOf = async (): Promise<string> => {
      if (!userId) return 'Guest';
      try {
        return await resolveName(userId);
      } catch (err) {
        console.error('[multiSocket] username lookup failed, using "Player":', err);
        return 'Player';
      }
    };
    const callerOf = async (): Promise<FriendRoomMember & { ip: string }> => ({
      socketId: socket.id,
      userId,
      name: await nameOf(),
      ip: clientIpOf({ peer: socket.handshake?.address ?? '', forwardedFor: socket.handshake?.headers?.['x-forwarded-for'] }, trustedProxyHops),
    });
    const refuse = (error: string): { ok: false; error: string } => ({ ok: false, error });
    /** This account already searches or plays from ANOTHER socket, in any family. Null for a guest. */
    const accountRefusal = (): { ok: false; error: string } | null => {
      const busy = accountSeats.refusalFor(userId, socket.id);
      return busy ? refuse(busy.error) : null;
    };

    // --- the queue: as many humans as the game has seats, of one game and time control, start at once ---
    listen(socket, 'multi_join_queue', async (payload, reply) => {
      const parsed = validateMultiJoinQueue(payload);
      if (!parsed.ok) return reply(parsed);
      const refusal = (): { ok: false; error: string } | null => {
        if (rooms.isSeated(socket.id)) return refuse('You are already in a game.');
        if (matchmaker.isQueued(socket.id) || accountSeats.queuedInAnotherFamily('multi', socket.id)) return refuse(ALREADY_IN_A_QUEUE);
        if (friendRooms.viewFor(socket.id) !== null) return refuse('Leave your friend room first, or start from it.');
        return accountRefusal();
      };
      const early = refusal();
      if (early) return reply(early);
      const name = await nameOf();
      if (!socket.connected) return; // it left while its username was being looked up: never queue a dead socket
      const late = refusal(); // ...and something else may have happened to this socket meanwhile
      if (late) return reply(late);
      reply(matchmaker.join({ socketId: socket.id, userId, name, ...parsed.value }));
    });
    listen(socket, 'multi_leave_queue', (_payload, reply) => {
      matchmaker.leave(socket.id);
      reply({ ok: true });
    });

    // --- friend rooms ---
    listen(socket, 'multi_room_create', async (payload, reply) => {
      const parsed = validateMultiRoomCreate(payload);
      if (!parsed.ok) return reply(parsed);
      const caller = await callerOf();
      if (!socket.connected) return;
      const created = accountRefusal() ?? friendRooms.create(caller, parsed.value.timeControl, parsed.value.variant);
      reply(created.ok ? created : refuse(created.error));
    });
    listen(socket, 'multi_room_join', async (payload, reply) => {
      const parsed = validateMultiRoomJoin(payload); // a malformed code goes through the limiter like a wrong one
      const caller = await callerOf();
      if (!socket.connected) return;
      const joined = accountRefusal() ?? friendRooms.join(caller, parsed.ok ? parsed.value.code : null);
      reply(joined.ok ? joined : refuse(joined.error));
    });
    listen(socket, 'multi_room_leave', (_payload, reply) => {
      const left = friendRooms.leave(socket.id);
      reply(left.ok ? left : refuse(left.error));
    });
    listen(socket, 'multi_room_start', (_payload, reply) => {
      const started = friendRooms.start(socket.id, 'bots');
      reply(started.ok ? { ok: true, outcome: 'started' } : refuse(started.error));
    });

    // --- the game ---
    listen(socket, 'multi_make_move', (payload, reply) => reply(rooms.makeMove(socket.id, payload)));
    listen(socket, 'multi_resign', (payload, reply) => reply(rooms.resign(socket.id, payload)));
    listen(socket, 'multi_rejoin', (payload, reply) => {
      const ack = rooms.rejoin(socket.id, payload);
      // Back in a game: it waits for no other. (A seated socket left in the lobby would make every start of that lobby fail.)
      if (rooms.isSeated(socket.id)) matchmaker.leave(socket.id);
      reply(ack);
    });
    listen(socket, 'multi_send_chat', (payload, reply) => reply(rooms.sendChat(socket.id, payload)));
    listen(socket, 'multi_list_active_games', (_payload, reply) => reply({ ok: true, games: rooms.listActiveGames() }));
    listen(socket, 'multi_spectate_game', (payload, reply) => reply(rooms.spectate(socket.id, payload)));
    listen(socket, 'multi_stop_spectating', (_payload, reply) => {
      rooms.stopSpectating(socket.id);
      reply({ ok: true });
    });

    socket.on('disconnect', () => {
      for (const leave of [() => friendRooms.disconnect(socket.id), () => matchmaker.leave(socket.id), () => rooms.handleDisconnect(socket.id)]) {
        try {
          leave();
        } catch (err) {
          console.error('[multiSocket] a disconnect step failed:', err);
        }
      }
    });
  });

  return { rooms, matchmaker, friendRooms };
}
