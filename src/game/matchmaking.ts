import type { TimeControl } from './types.js';

export interface QueueEntry {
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
  /**
   * Accepted from the client but deliberately unused for pairing right now — matchmaking is
   * "compatible time control + same Chess960 flag" only, per this task's scope. Kept on the
   * entry so a future rating-aware matching pass (e.g. widening an ELO window the longer
   * someone waits) doesn't need any client-facing changes, just logic here.
   */
  rating?: number;
  queuedAt: number;
}

/** In-memory matchmaking queue — one instance per process. Pairing is exact-match only:
 * same isChess960/isKingOfTheHill/isThreeCheck/isSetupChess/isFogOfWar/isGiveaway/isAtomic/isDuckChess/isSpellChess/isHorde/isRacingKings/isTorpedo/isKnightmate/isCrazyhouse
 * flags, and identical time control (initial + increment). */
export class Matchmaker {
  private queue: QueueEntry[] = [];

  /** Adds `entry` to the queue and looks for a compatible waiting opponent. Returns that
   * opponent (already removed from the queue) if one was found, otherwise null (entry is now
   * waiting). */
  join(entry: QueueEntry): QueueEntry | null {
    const matchIndex = this.queue.findIndex(
      (q) =>
        q.socketId !== entry.socketId &&
        // one account, one seat (accountSeats.ts): the handler already refuses a second entry of a signed-in account, this is the last line against playing oneself
        !(entry.userId !== null && q.userId === entry.userId) &&
        q.isChess960 === entry.isChess960 &&
        q.isKingOfTheHill === entry.isKingOfTheHill &&
        q.isThreeCheck === entry.isThreeCheck &&
        q.isSetupChess === entry.isSetupChess &&
        q.isFogOfWar === entry.isFogOfWar &&
        q.isGiveaway === entry.isGiveaway &&
        q.isAtomic === entry.isAtomic &&
        q.isDuckChess === entry.isDuckChess &&
        q.isSpellChess === entry.isSpellChess &&
        q.isHorde === entry.isHorde &&
        q.isRacingKings === entry.isRacingKings &&
        q.isTorpedo === entry.isTorpedo &&
        q.isKnightmate === entry.isKnightmate &&
        q.isCapablanca === entry.isCapablanca &&
        q.isCapablancaRandom === entry.isCapablancaRandom &&
        q.isCrazyhouse === entry.isCrazyhouse &&
        q.timeControl.initialSeconds === entry.timeControl.initialSeconds &&
        q.timeControl.incrementSeconds === entry.timeControl.incrementSeconds
    );

    if (matchIndex === -1) {
      this.queue.push(entry);
      return null;
    }

    const [opponent] = this.queue.splice(matchIndex, 1);
    return opponent;
  }

  /** Removes `socketId` from the queue, if present. Safe to call unconditionally (e.g. on
   * every disconnect) — returns whether it actually removed anything. */
  leave(socketId: string): boolean {
    const before = this.queue.length;
    this.queue = this.queue.filter((q) => q.socketId !== socketId);
    return this.queue.length < before;
  }

  /** Whether `socketId` waits in this queue (one queue entry per socket across the families: accountSeats.ts `queuedInAnotherFamily`). */
  isQueued(socketId: string): boolean {
    return this.queue.some((q) => q.socketId === socketId);
  }

  /** Whether the account waits in the queue from a socket OTHER than `exceptSocketId` (one account, one seat: accountSeats.ts). */
  holdsAccount(userId: string, exceptSocketId: string): boolean {
    return this.queue.some((q) => q.userId === userId && q.socketId !== exceptSocketId);
  }

  size(): number {
    return this.queue.length;
  }
}
