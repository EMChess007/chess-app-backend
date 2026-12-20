import type { Server, Socket } from 'socket.io';
import { prisma } from '../lib/prisma.js';
import { verifyToken } from '../lib/jwt.js';
import { clientIpOf, resolveTrustedHops } from '../lib/clientIp.js';
import { ALREADY_IN_A_QUEUE, accountSeatsFor } from './accountSeats.js';
import { ChallengeManager } from './challenges.js';
import { JOIN_LIMITER_SWEEP_MS, JOIN_REFUSED_MESSAGE, createJoinChallengeLimiter } from './joinChallengeLimiter.js';
import { Matchmaker } from './matchmaking.js';
import { RoomManager } from './rooms.js';
import { SetupChessPairingManager } from './setupChessPairing.js';
import { validateFromPositionFen } from './fromPosition.js';
import { TournamentManager, tournamentUnsupportedError } from './tournaments.js';
import { variantConflictError, variantWireFlagsFrom } from './variantFlags.js';
import type {
  Ack,
  CreateChallengePayload,
  CreateTournamentPayload,
  JoinChallengePayload,
  JoinQueuePayload,
  JoinTournamentPayload,
  MakeMovePayload,
  MatchFoundPayload,
  OfferDrawPayload,
  RejoinGamePayload,
  ResignPayload,
  RespondDrawPayload,
  SendChatPayload,
  SetupChessPieceWire,
  SubmitSetupChessPayload,
  TimeControl,
  TournamentIdPayload,
  TournamentLobbyState,
  TournamentStandingsPayload,
} from './types.js';

/** Optional: a logged-in user can pass their existing JWT via `socket.handshake.auth.token` to
 * be identified by userId (for future rating/history use); guests simply omit it and play
 * anonymously — auth was never made mandatory for gameplay elsewhere in this app either. */
function extractUserId(socket: Socket): string | null {
  const token = socket.handshake.auth?.token;
  if (typeof token !== 'string' || !token) return null;
  try {
    return verifyToken(token).userId;
  } catch {
    return null;
  }
}

export function isValidTimeControl(value: unknown): value is TimeControl {
  if (typeof value !== 'object' || value === null) return false;
  const tc = value as Record<string, unknown>;
  return (
    typeof tc.initialSeconds === 'number' &&
    Number.isFinite(tc.initialSeconds) &&
    tc.initialSeconds >= 0 &&
    // 14 days (the longest Daily preset): the clock timer is a setTimeout, and one above 2^31 - 1 ms fires AT ONCE (an unbounded value ended a game on its first move)
    tc.initialSeconds <= 14 * 86_400 &&
    typeof tc.incrementSeconds === 'number' &&
    Number.isFinite(tc.incrementSeconds) &&
    tc.incrementSeconds >= 0 &&
    // "No time limit" (initialSeconds 0) has no clock, so an increment would be meaningless — and it
    // would otherwise never pair with the client's own {0, 0} entries (matchmaking matches exactly).
    (tc.initialSeconds > 0 || tc.incrementSeconds === 0)
  );
}

interface PairableEntry {
  socketId: string;
  userId: string | null;
  timeControl: TimeControl;
  timeControlLabel?: string;
  isChess960: boolean;
  isKingOfTheHill: boolean;
  isThreeCheck: boolean;
  isSetupChess: boolean;
  isFogOfWar: boolean;
  isGiveaway: boolean;
  isAtomic: boolean;
  isDuckChess: boolean;
  isSpellChess: boolean;
  isHorde: boolean;
  isRacingKings: boolean;
  isTorpedo: boolean;
  isKnightmate: boolean;
  isCapablanca: boolean;
  isCapablancaRandom: boolean;
  isCrazyhouse: boolean;
  /** From Position (command #53): a challenge's validated start position. Never set on a queue entry. */
  initialFen?: string;
}

const VARIANT_FLAG_KEYS = ['isChess960', 'isKingOfTheHill', 'isThreeCheck', 'isSetupChess', 'isFogOfWar', 'isGiveaway', 'isAtomic', 'isDuckChess', 'isSpellChess', 'isHorde', 'isRacingKings', 'isTorpedo', 'isKnightmate', 'isCapablanca', 'isCapablancaRandom', 'isCrazyhouse'] as const;

const FROM_POSITION_CHALLENGE_ONLY = 'From Position games are only available through a direct challenge.';

/** What a create_challenge payload says about From Position: no `initialFen` -> an ordinary challenge; otherwise the position must be a legal
 * start (the SAME rules as the app's validateEditorFen forPlay, fromPosition.ts) and the challenge may carry no variant flag. */
function fromPositionChallenge(payload: CreateChallengePayload): { ok: true; fen: string | undefined } | { ok: false; error: string } {
  if (payload?.initialFen === undefined || payload.initialFen === null) return { ok: true, fen: undefined };
  if (VARIANT_FLAG_KEYS.some((key) => Boolean(payload[key]))) return { ok: false, error: 'From Position cannot be combined with a variant.' };
  const checked = validateFromPositionFen(payload.initialFen);
  return checked.ok ? { ok: true, fen: checked.fen } : { ok: false, error: checked.error };
}

/** Giveaway, Atomic, Duck Chess, Spell Chess, Horde and Crazyhouse cannot be combined with any other variant (see game/giveaway.ts,
 * atomic.ts, duckChess.ts, spellChess.ts, horde.ts, crazyhouse.ts) — a client that sends one of them together with another flag is
 * misbehaving, so reject it instead of silently picking one. */
function conflictingVariantError(flags: { isChess960?: unknown; isKingOfTheHill?: unknown; isThreeCheck?: unknown; isSetupChess?: unknown; isFogOfWar?: unknown; isGiveaway?: unknown; isAtomic?: unknown; isDuckChess?: unknown; isSpellChess?: unknown; isHorde?: unknown; isRacingKings?: unknown; isTorpedo?: unknown; isKnightmate?: unknown; isCapablanca?: unknown; isCapablancaRandom?: unknown; isCrazyhouse?: unknown }): string | null {
  const all = [flags.isChess960, flags.isKingOfTheHill, flags.isThreeCheck, flags.isSetupChess, flags.isFogOfWar, flags.isGiveaway, flags.isAtomic, flags.isDuckChess, flags.isSpellChess, flags.isHorde, flags.isRacingKings, flags.isTorpedo, flags.isKnightmate, flags.isCapablanca, flags.isCapablancaRandom, flags.isCrazyhouse];
  if (!flags.isGiveaway && !flags.isAtomic && !flags.isDuckChess && !flags.isSpellChess && !flags.isHorde && !flags.isRacingKings && !flags.isTorpedo && !flags.isKnightmate && !flags.isCapablanca && !flags.isCapablancaRandom && !flags.isCrazyhouse) return null;
  if (all.filter(Boolean).length < 2) return null;
  return `${flags.isGiveaway ? 'Giveaway' : flags.isAtomic ? 'Atomic' : flags.isDuckChess ? 'Duck Chess' : flags.isSpellChess ? 'Spell Chess' : flags.isHorde ? 'Horde' : flags.isRacingKings ? 'Racing Kings' : flags.isTorpedo ? 'Torpedo' : flags.isKnightmate ? 'Knightmate' : flags.isCapablanca ? 'Capablanca' : flags.isCapablancaRandom ? 'Capablanca Random' : 'Crazyhouse'} cannot be combined with another variant.`;
}

function isValidSetupChessPieces(value: unknown): value is SetupChessPieceWire[] {
  return (
    Array.isArray(value) &&
    value.every(
      (p) =>
        typeof p === 'object' &&
        p !== null &&
        typeof (p as Record<string, unknown>).square === 'string' &&
        ['p', 'n', 'b', 'r', 'q', 'k'].includes((p as Record<string, unknown>).type as string)
    )
  );
}

export function registerSocketHandlers(io: Server): void {
  const matchmaker = new Matchmaker();
  const rooms = new RoomManager(io);
  const challenges = new ChallengeManager();
  // Failed `join_challenge` attempts are limited per socket, per user and per client address (joinChallengeLimiter.ts); the address is derived without trusting a header a
  // client can write (lib/clientIp.ts). The sweeper is unref'd so it never keeps the process alive.
  const joinLimiter = createJoinChallengeLimiter();
  const trustedProxyHops = resolveTrustedHops();
  setInterval(() => joinLimiter.sweep(), JOIN_LIMITER_SWEEP_MS).unref();
  const tournaments = new TournamentManager(io, rooms);
  const setupChessPairings = new SetupChessPairingManager(io, rooms);
  // One account, one seat (command #70, accountSeats.ts): the 2-player family's answer - a queue entry or a pending challenge on ANOTHER socket is a search,
  // a running game (a tournament game included) or a Setup Chess pairing still placing armies is a seat.
  const accountSeats = accountSeatsFor(io);
  accountSeats.register('twoPlayer', (accountId, callerSocketId) =>
    rooms.hasLiveSeatFor(accountId) || setupChessPairings.hasLiveSeatFor(accountId)
      ? 'playing'
      : matchmaker.holdsAccount(accountId, callerSocketId) || challenges.holdsAccount(accountId, callerSocketId)
        ? 'searching'
        : null
  );
  accountSeats.registerQueue('twoPlayer', (socketId) => matchmaker.isQueued(socketId));

  /** Creates a room for two already-paired entries (from the anonymous queue or a challenge code
   * alike) and pushes `match_found` to both — the one piece of logic join_queue's pairing and
   * join_challenge's pairing both need identically. */
  function pairAndCreateRoom(a: PairableEntry, b: PairableEntry): void {
    // Coin flip for colors, per "random or alternating" — a simple 50/50 is enough for now.
    const aIsWhite = Math.random() < 0.5;
    const whiteEntry = aIsWhite ? a : b;
    const blackEntry = aIsWhite ? b : a;

    const created = rooms.createRoom({
      white: { socketId: whiteEntry.socketId, userId: whiteEntry.userId },
      black: { socketId: blackEntry.socketId, userId: blackEntry.userId },
      timeControl: a.timeControl,
      timeControlLabel: a.timeControlLabel ?? b.timeControlLabel,
      chess960: a.isChess960,
      kingOfTheHill: a.isKingOfTheHill,
      threeCheck: a.isThreeCheck,
      setupChess: false, // Setup Chess never reaches this path — see the isSetupChess branches below
      // From Position: only the challenge creator's entry (`a`) can carry a start position - the queue never does.
      initialFen: a.initialFen,
      fromPosition: a.initialFen !== undefined,
      fogOfWar: a.isFogOfWar,
      giveaway: a.isGiveaway,
      atomic: a.isAtomic,
      duckChess: a.isDuckChess,
      spellChess: a.isSpellChess,
      horde: a.isHorde,
      racingKings: a.isRacingKings,
      torpedo: a.isTorpedo,
      knightmate: a.isKnightmate,
      capablanca: a.isCapablanca,
      capablancaRandom: a.isCapablancaRandom,
      crazyhouse: a.isCrazyhouse,
    });

    const basePayload = {
      roomId: created.roomId,
      ...(a.initialFen !== undefined ? { isFromPosition: true } : {}),
      timeControl: a.timeControl,
      isChess960: a.isChess960,
      isKingOfTheHill: a.isKingOfTheHill,
      isThreeCheck: a.isThreeCheck,
      isSetupChess: false,
      isFogOfWar: a.isFogOfWar,
      isGiveaway: a.isGiveaway,
      isAtomic: a.isAtomic,
      isDuckChess: a.isDuckChess,
      isSpellChess: a.isSpellChess,
      isHorde: a.isHorde,
      isRacingKings: a.isRacingKings,
      isTorpedo: a.isTorpedo,
      isKnightmate: a.isKnightmate,
      isCapablanca: a.isCapablanca,
      isCapablancaRandom: a.isCapablancaRandom,
      isCrazyhouse: a.isCrazyhouse,
      whiteMs: created.whiteMs,
      blackMs: created.blackMs,
    };
    // Fog of War: each color gets its OWN redacted view of the starting position (see
    // RoomManager.createRoom's whiteView/blackView) instead of the one shared `created.fen` —
    // even the classical start isn't fully visible to either side under this variant's rule.
    const whitePayload: MatchFoundPayload = {
      ...basePayload,
      fen: created.whiteView?.fen ?? created.fen,
      visibleSquares: created.whiteView?.visibleSquares,
      color: 'w',
      playerToken: created.whitePlayerToken,
      opponent: { userId: blackEntry.userId },
    };
    const blackPayload: MatchFoundPayload = {
      ...basePayload,
      fen: created.blackView?.fen ?? created.fen,
      visibleSquares: created.blackView?.visibleSquares,
      color: 'b',
      playerToken: created.blackPlayerToken,
      opponent: { userId: whiteEntry.userId },
    };

    io.to(whiteEntry.socketId).emit('match_found', whitePayload);
    io.to(blackEntry.socketId).emit('match_found', blackPayload);
    console.log(`[socket] match_found room=${created.roomId} white=${whiteEntry.socketId} black=${blackEntry.socketId}`);
  }

  io.on('connection', (socket) => {
    const userId = extractUserId(socket);
    console.log(`[socket] connected ${socket.id}${userId ? ` (user ${userId})` : ' (guest)'} — queue size ${matchmaker.size()}`);

    socket.on('join_queue', (payload: JoinQueuePayload, ack?: (res: Ack) => void) => {
      if (!isValidTimeControl(payload?.timeControl)) {
        ack?.({ ok: false, error: 'Invalid time control.' });
        return;
      }
      if (payload?.initialFen !== undefined && payload.initialFen !== null) {
        ack?.({ ok: false, error: FROM_POSITION_CHALLENGE_ONLY });
        return;
      }
      const conflict = conflictingVariantError(payload);
      if (conflict) {
        ack?.({ ok: false, error: conflict });
        return;
      }

      const busy = accountSeats.refusalFor(userId, socket.id);
      if (busy) {
        ack?.({ ok: false, error: busy.error });
        return;
      }
      // One queue entry per socket across the families (command #70c, accountSeats.ts `queuedInAnotherFamily`).
      if (accountSeats.queuedInAnotherFamily('twoPlayer', socket.id)) {
        ack?.({ ok: false, error: ALREADY_IN_A_QUEUE });
        return;
      }

      const entry = {
        socketId: socket.id,
        userId,
        timeControl: payload.timeControl,
        timeControlLabel: typeof payload.timeControlLabel === 'string' ? payload.timeControlLabel : undefined,
        isChess960: Boolean(payload.isChess960),
        isKingOfTheHill: Boolean(payload.isKingOfTheHill),
        isThreeCheck: Boolean(payload.isThreeCheck),
        isSetupChess: Boolean(payload.isSetupChess),
        isFogOfWar: Boolean(payload.isFogOfWar),
        isGiveaway: Boolean(payload.isGiveaway),
        isAtomic: Boolean(payload.isAtomic),
        isDuckChess: Boolean(payload.isDuckChess),
        isSpellChess: Boolean(payload.isSpellChess),
        isHorde: Boolean(payload.isHorde),
        isRacingKings: Boolean(payload.isRacingKings),
        isTorpedo: Boolean(payload.isTorpedo),
        isKnightmate: Boolean(payload.isKnightmate),
        isCapablanca: Boolean(payload.isCapablanca),
        isCapablancaRandom: Boolean(payload.isCapablancaRandom),
        isCrazyhouse: Boolean(payload.isCrazyhouse),
        rating: typeof payload.rating === 'number' ? payload.rating : undefined,
        queuedAt: Date.now(),
      };

      const opponent = matchmaker.join(entry);
      ack?.({ ok: true });
      if (!opponent) return;
      // Setup Chess has no starting position at all until both players submit a blind army — see
      // SetupChessPairingManager's own doc comment for why this can't just be pairAndCreateRoom.
      if (entry.isSetupChess) {
        setupChessPairings.pair(entry, opponent);
      } else {
        pairAndCreateRoom(entry, opponent);
      }
    });

    socket.on('leave_queue', (_payload: unknown, ack?: (res: Ack) => void) => {
      matchmaker.leave(socket.id);
      ack?.({ ok: true });
    });

    socket.on('create_challenge', (payload: CreateChallengePayload, ack?: (res: Ack<{ code: string }>) => void) => {
      if (!isValidTimeControl(payload?.timeControl)) {
        ack?.({ ok: false, error: 'Invalid time control.' });
        return;
      }
      const conflict = conflictingVariantError(payload);
      if (conflict) {
        ack?.({ ok: false, error: conflict });
        return;
      }
      const fromPosition = fromPositionChallenge(payload);
      if (!fromPosition.ok) {
        ack?.({ ok: false, error: fromPosition.error });
        return;
      }
      const busy = accountSeats.refusalFor(userId, socket.id);
      if (busy) {
        ack?.({ ok: false, error: busy.error });
        return;
      }
      const challenge = challenges.create({
        initialFen: fromPosition.fen,
        creatorSocketId: socket.id,
        creatorUserId: userId,
        timeControl: payload.timeControl,
        timeControlLabel: typeof payload.timeControlLabel === 'string' ? payload.timeControlLabel : undefined,
        isChess960: Boolean(payload.isChess960),
        isKingOfTheHill: Boolean(payload.isKingOfTheHill),
        isThreeCheck: Boolean(payload.isThreeCheck),
        isSetupChess: Boolean(payload.isSetupChess),
        isFogOfWar: Boolean(payload.isFogOfWar),
        isGiveaway: Boolean(payload.isGiveaway),
        isAtomic: Boolean(payload.isAtomic),
        isDuckChess: Boolean(payload.isDuckChess),
        isSpellChess: Boolean(payload.isSpellChess),
        isHorde: Boolean(payload.isHorde),
        isRacingKings: Boolean(payload.isRacingKings),
        isTorpedo: Boolean(payload.isTorpedo),
        isKnightmate: Boolean(payload.isKnightmate),
        isCapablanca: Boolean(payload.isCapablanca),
        isCapablancaRandom: Boolean(payload.isCapablancaRandom),
        isCrazyhouse: Boolean(payload.isCrazyhouse),
      });
      ack?.({ ok: true, code: challenge.code });
    });

    socket.on('cancel_challenge', (payload: JoinChallengePayload, ack?: (res: Ack) => void) => {
      const challenge = challenges.find(payload?.code);
      if (!challenge || challenge.creatorSocketId !== socket.id) {
        ack?.({ ok: false, error: 'Challenge not found.' });
        return;
      }
      challenges.remove(payload.code);
      ack?.({ ok: true });
    });

    socket.on('join_challenge', (payload: JoinChallengePayload, ack?: (res: Ack) => void) => {
      const attemptKeys = {
        socket: socket.id,
        user: userId,
        ip: clientIpOf({ peer: socket.handshake?.address ?? '', forwardedFor: socket.handshake?.headers?.['x-forwarded-for'] }, trustedProxyHops),
      };
      // A blocked scope refuses WITHOUT looking at the code, with the same message as a wrong code (the answer must not tell which it was).
      if (!joinLimiter.check(attemptKeys).allowed) {
        ack?.({ ok: false, error: JOIN_REFUSED_MESSAGE });
        return;
      }
      const code = typeof payload?.code === 'string' ? payload.code.trim().toUpperCase() : '';
      const challenge = challenges.find(code);
      if (!challenge) {
        joinLimiter.recordFailure(attemptKeys); // a wrong, expired or malformed guess counts; a successful join below counts for nothing and resets nothing
        ack?.({ ok: false, error: JOIN_REFUSED_MESSAGE });
        return;
      }
      // Own challenge = the same socket OR the same account from another device (command #70: one account, one seat).
      if (challenge.creatorSocketId === socket.id || (userId !== null && challenge.creatorUserId === userId)) {
        ack?.({ ok: false, error: "You can't join your own challenge." });
        return;
      }
      const busy = accountSeats.refusalFor(userId, socket.id);
      if (busy) {
        ack?.({ ok: false, error: busy.error });
        return;
      }
      challenges.remove(code);
      ack?.({ ok: true });

      const creatorEntry = {
        socketId: challenge.creatorSocketId,
        userId: challenge.creatorUserId,
        timeControl: challenge.timeControl,
        timeControlLabel: challenge.timeControlLabel,
        isChess960: challenge.isChess960,
        isKingOfTheHill: challenge.isKingOfTheHill,
        isThreeCheck: challenge.isThreeCheck,
        isSetupChess: challenge.isSetupChess,
        isFogOfWar: challenge.isFogOfWar,
        isGiveaway: challenge.isGiveaway,
        isAtomic: challenge.isAtomic,
        isDuckChess: challenge.isDuckChess,
        isSpellChess: challenge.isSpellChess,
        isHorde: challenge.isHorde,
        isRacingKings: challenge.isRacingKings,
        isTorpedo: challenge.isTorpedo,
        isKnightmate: challenge.isKnightmate,
        isCapablanca: challenge.isCapablanca,
        isCapablancaRandom: challenge.isCapablancaRandom,
        isCrazyhouse: challenge.isCrazyhouse,
        initialFen: challenge.initialFen,
      };
      // EQUIVALENT-MUTANT NOTE (Spell Chess mutation set, "the challenge joiner entry forgets the variant"): pairAndCreateRoom reads every variant flag from the
      // FIRST entry only (the challenge creator's, `a`); the joiner's flags are carried for symmetry only and cannot change a room.
      const joinerEntry = {
        socketId: socket.id,
        userId,
        timeControl: challenge.timeControl,
        timeControlLabel: challenge.timeControlLabel,
        isChess960: challenge.isChess960,
        isKingOfTheHill: challenge.isKingOfTheHill,
        isThreeCheck: challenge.isThreeCheck,
        isSetupChess: challenge.isSetupChess,
        isFogOfWar: challenge.isFogOfWar,
        isGiveaway: challenge.isGiveaway,
        isAtomic: challenge.isAtomic,
        isDuckChess: challenge.isDuckChess,
        isSpellChess: challenge.isSpellChess,
        isHorde: challenge.isHorde,
        isRacingKings: challenge.isRacingKings,
        isTorpedo: challenge.isTorpedo,
        isKnightmate: challenge.isKnightmate,
        isCapablanca: challenge.isCapablanca,
        isCapablancaRandom: challenge.isCapablancaRandom,
        isCrazyhouse: challenge.isCrazyhouse,
      };
      // Same "no room until both blind armies are in" branch as join_queue above.
      if (challenge.isSetupChess) {
        setupChessPairings.pair(creatorEntry, joinerEntry);
      } else {
        pairAndCreateRoom(creatorEntry, joinerEntry);
      }
    });

    socket.on('list_active_games', async (_payload: unknown, ack?: (res: Ack<{ games: Awaited<ReturnType<typeof rooms.listActiveGames>> }>) => void) => {
      // Unlike an Express route handler, socket.io never awaits/catches a listener's own promise
      // — a rejection here (e.g. a transient DB hiccup during the username lookup) would otherwise
      // be a genuinely unhandled rejection, which can crash the whole process (killing every
      // other active game too), not just fail this one request.
      try {
        const games = await rooms.listActiveGames();
        ack?.({ ok: true, games });
      } catch (err) {
        console.error('[socket] list_active_games failed:', err);
        ack?.({ ok: false, error: 'Could not load active games.' });
      }
    });

    socket.on('spectate_game', (payload: { roomId: string }, ack?: (res: Ack) => void) => {
      const result = rooms.spectate(socket.id, payload?.roomId);
      ack?.(result);
    });

    socket.on('stop_spectating', (_payload: unknown, ack?: (res: Ack) => void) => {
      rooms.stopSpectating(socket.id);
      ack?.({ ok: true });
    });

    socket.on('submit_setup_chess', (payload: SubmitSetupChessPayload, ack?: (res: Ack) => void) => {
      const pairingId = typeof payload?.pairingId === 'string' ? payload.pairingId : '';
      if (!pairingId || !isValidSetupChessPieces(payload?.pieces)) {
        ack?.({ ok: false, error: 'Invalid setup.' });
        return;
      }
      ack?.(setupChessPairings.submitSetup(socket.id, pairingId, payload.pieces));
    });

    socket.on('make_move', (payload: MakeMovePayload, ack?: (res: Ack) => void) => {
      const result = rooms.applyMove(socket.id, payload);
      ack?.(result);
    });

    socket.on('rejoin_game', (payload: RejoinGamePayload, ack?: (res: Ack) => void) => {
      const result = rooms.rejoin(socket.id, payload);
      ack?.(result);
    });

    socket.on('resign', (payload: ResignPayload, ack?: (res: Ack) => void) => {
      ack?.(rooms.resign(socket.id, payload?.roomId));
    });

    socket.on('offer_draw', (payload: OfferDrawPayload, ack?: (res: Ack) => void) => {
      ack?.(rooms.offerDraw(socket.id, payload?.roomId));
    });

    socket.on('respond_draw', (payload: RespondDrawPayload, ack?: (res: Ack) => void) => {
      ack?.(rooms.respondToDraw(socket.id, payload?.roomId, Boolean(payload?.accept)));
    });

    socket.on('send_chat', (payload: SendChatPayload, ack?: (res: Ack) => void) => {
      ack?.(rooms.sendChatMessage(socket.id, payload?.roomId, typeof payload?.text === 'string' ? payload.text : ''));
    });

    socket.on('create_tournament', async (payload: CreateTournamentPayload, ack?: (res: Ack<{ code: string; tournamentId: string }>) => void) => {
      // First, whoever asks: a tournament never starts from a custom position (From Position is a direct challenge only).
      if (payload?.initialFen !== undefined && payload.initialFen !== null) {
        ack?.({ ok: false, error: FROM_POSITION_CHALLENGE_ONLY });
        return;
      }
      if (!userId) {
        ack?.({ ok: false, error: 'You need to be logged in to create a tournament.' });
        return;
      }
      if (!isValidTimeControl(payload?.timeControl)) {
        ack?.({ ok: false, error: 'Invalid time control.' });
        return;
      }
      const name = typeof payload?.name === 'string' ? payload.name.trim().slice(0, 60) : '';
      if (!name) {
        ack?.({ ok: false, error: 'Please enter a tournament name.' });
        return;
      }
      // The same flag record a normal online game of that variant uses (variantFlags.ts); every exclusive variant refuses any other flag.
      const variant = variantWireFlagsFrom(payload);
      const conflict = variantConflictError(variant) ?? tournamentUnsupportedError(variant);
      if (conflict) {
        ack?.({ ok: false, error: conflict });
        return;
      }
      try {
        const user = await prisma.user.findUnique({ where: { id: userId }, select: { username: true } });
        if (!user) {
          ack?.({ ok: false, error: 'Your account could not be found.' });
          return;
        }
        const tournament = await tournaments.create({
          name,
          creatorSocketId: socket.id,
          creatorUserId: userId,
          creatorUsername: user.username,
          timeControl: payload.timeControl,
          timeControlLabel: typeof payload.timeControlLabel === 'string' ? payload.timeControlLabel : undefined,
          variant,
        });
        ack?.({ ok: true, code: tournament.code, tournamentId: tournament.id });
      } catch (err) {
        console.error('[socket] create_tournament failed:', err);
        ack?.({ ok: false, error: 'Could not create the tournament.' });
      }
    });

    socket.on('join_tournament', async (payload: JoinTournamentPayload, ack?: (res: Ack<{ tournament: TournamentLobbyState }>) => void) => {
      if (!userId) {
        ack?.({ ok: false, error: 'You need to be logged in to join a tournament.' });
        return;
      }
      const code = typeof payload?.code === 'string' ? payload.code.trim() : '';
      if (!code) {
        ack?.({ ok: false, error: 'Please enter a code.' });
        return;
      }
      try {
        const user = await prisma.user.findUnique({ where: { id: userId }, select: { username: true } });
        if (!user) {
          ack?.({ ok: false, error: 'Your account could not be found.' });
          return;
        }
        ack?.(await tournaments.join(code, socket.id, userId, user.username));
      } catch (err) {
        console.error('[socket] join_tournament failed:', err);
        ack?.({ ok: false, error: 'Could not join the tournament.' });
      }
    });

    // A resumed tournament game's new socket re-registers as the participant (tournaments.reattach; command #68).
    socket.on('rejoin_tournament', (payload: TournamentIdPayload, ack?: (res: Ack<{ standings: TournamentStandingsPayload }>) => void) => {
      if (!userId) {
        ack?.({ ok: false, error: 'You need to be logged in.' });
        return;
      }
      ack?.(tournaments.reattach(payload?.tournamentId, socket.id, userId));
    });

    socket.on('leave_tournament', (payload: TournamentIdPayload, ack?: (res: Ack) => void) => {
      tournaments.leaveLobby(payload?.tournamentId, socket.id);
      ack?.({ ok: true });
    });

    socket.on('start_tournament', (payload: TournamentIdPayload, ack?: (res: Ack) => void) => {
      ack?.(tournaments.start(payload?.tournamentId, socket.id));
    });

    socket.on('get_tournament_standings', (payload: TournamentIdPayload, ack?: (res: Ack<{ standings: TournamentStandingsPayload }>) => void) => {
      if (!userId) {
        ack?.({ ok: false, error: 'You need to be logged in.' });
        return;
      }
      const standings = tournaments.getStandingsPayloadFor(payload?.tournamentId, userId);
      if (!standings) {
        ack?.({ ok: false, error: 'Tournament not found.' });
        return;
      }
      ack?.({ ok: true, standings });
    });

    socket.on('disconnect', () => {
      matchmaker.leave(socket.id);
      challenges.removeByCreator(socket.id);
      rooms.handleDisconnect(socket.id);
      tournaments.handleDisconnect(socket.id);
      setupChessPairings.handleDisconnect(socket.id);
      console.log(`[socket] disconnected ${socket.id}`);
    });
  });
}
