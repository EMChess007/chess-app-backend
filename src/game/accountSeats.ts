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

export class AccountSeats {
  private probes = new Map<string, AccountProbe>();

  /** Registers (or replaces) the probe of one family, e.g. 'twoPlayer', 'four', 'bughouse'. */
  register(family: string, probe: AccountProbe): void {
    this.probes.set(family, probe);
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
