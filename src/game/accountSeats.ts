import type { Server } from 'socket.io';

/**
 * ONE ACCOUNT, ONE SEAT (command #70). Every matchmaker deduped by SOCKET (`socketToKey`, `q.socketId !== entry.socketId`), so one signed-in account could queue from a
 * phone and a browser at once and be seated twice - against itself in a 2-player game, as two of the four seats in Crazy Bughouse or a 4-seat game. This is the ONE shared
 * rule, not three copies: each family (2-player, 4-seat, Bughouse) registers a probe that answers "does this account already hold something here?", and every way in
 * (the three queues, a challenge, a friend room) asks `refusalFor` before it adds the caller anywhere.
 *
 * - A probe ignores what the CALLING socket itself holds in a queue / a pending challenge / a friend room: within one socket the families' own per-socket rules still decide
 *   (and their own messages stay as they are). A live seat counts whichever socket holds it: an account that sits in a live game is not matched again, from any device.
 * - Guests (userId null) are never refused here: they keep the per-socket rule.
 * - The registry belongs to ONE socket.io server (a WeakMap keyed by it), so a test process that starts several servers never mixes their probes.
 */

/** What an account already holds somewhere else: a queue entry / pending challenge / friend room ('searching'), or a seat in a game that is still being played ('playing'). */
export type AccountHolding = 'searching' | 'playing';

/** Answers for ONE family; must not count a queue entry / challenge / friend room held by `callerSocketId` itself (see the module comment). */
export type AccountProbe = (userId: string, callerSocketId: string) => AccountHolding | null;

/** The sentences the app shows as they are (the existing error line of the matchmaking, challenge and room screens). Pinned as literals in scripts/test-one-seat-per-account.mjs. */
export const ACCOUNT_BUSY_SEARCHING = 'This account is already searching or playing on another device.';
export const ACCOUNT_BUSY_PLAYING = 'This account is already playing a game on another device. Rejoin that game or finish it first.';

export interface AccountRefusal {
  holding: AccountHolding;
  error: string;
}

/** The sentence for a socket that already waits in ANOTHER family's queue: the families' own "already queued" sentence (4-seat and Bughouse use it word for word). */
export const ALREADY_IN_A_QUEUE = 'You are already in a queue.';

export class AccountSeats {
  private probes = new Map<string, AccountProbe>();
  private queues = new Map<string, (socketId: string) => boolean>();

  /** Registers (or replaces) the probe of one family, e.g. 'twoPlayer', 'four', 'bughouse'. */
  register(family: string, probe: AccountProbe): void {
    this.probes.set(family, probe);
  }

  /**
   * ONE QUEUE ENTRY PER SOCKET ACROSS THE FAMILIES (command #70c). The account probes above ignore what the calling socket itself holds, so ONE socket (the app's singleton
   * connection) could wait in the 2-player queue and in the 4-seat or Bughouse lobby at once and be matched twice. Each family registers "is this socket in my queue?";
   * a queue join asks `queuedInAnotherFamily` first and is REFUSED with ALREADY_IN_A_QUEUE - the rule the 4-seat and Bughouse lobbies already apply within their own
   * family (the app's queue screens show the refusal on their error line and always leave their queue when closed, so the app never needs the other behaviour).
   * Applies to guests too: it is a per-socket rule.
   */
  registerQueue(family: string, isQueued: (socketId: string) => boolean): void {
    this.queues.set(family, isQueued);
  }

  /** Whether `socketId` waits in the queue of a family other than `family`. */
  queuedInAnotherFamily(family: string, socketId: string): boolean {
    for (const [other, isQueued] of this.queues) if (other !== family && isQueued(socketId)) return true;
    return false;
  }

  /** What the account holds elsewhere; 'playing' wins over 'searching' (the app then offers the rejoin). */
  holdingOf(userId: string, callerSocketId: string): AccountHolding | null {
    let found: AccountHolding | null = null;
    for (const probe of this.probes.values()) {
      const holding = probe(userId, callerSocketId);
      if (holding === 'playing') return 'playing';
      if (holding === 'searching') found = 'searching';
    }
    return found;
  }

  /** The refusal for a signed-in caller that already holds a seat or a search elsewhere; null for a guest or a free account. */
  refusalFor(userId: string | null, callerSocketId: string): AccountRefusal | null {
    if (userId === null) return null;
    const holding = this.holdingOf(userId, callerSocketId);
    if (holding === null) return null;
    return { holding, error: holding === 'playing' ? ACCOUNT_BUSY_PLAYING : ACCOUNT_BUSY_SEARCHING };
  }
}

const registries = new WeakMap<Server, AccountSeats>();

/** The registry of one socket.io server (created on first use). */
export function accountSeatsFor(io: Server): AccountSeats {
  let registry = registries.get(io);
  if (!registry) {
    registry = new AccountSeats();
    registries.set(io, registry);
  }
  return registry;
}
