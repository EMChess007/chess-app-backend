import type { CrazyhouseState, ReservePieceType } from './crazyhouse.js';
import type { PieceColor } from './RoomChessEngine.js';
import type { SpellChessState } from './spellChess.js';

export type { PieceColor };

/** Client-submitted Spell Chess cast — the minimal shape; the server recomputes `squares` (Freeze) itself
 * rather than trusting whatever the client sends, exactly like every other move input here. */
export type SpellCastInput = { type: 'freeze'; center: string } | { type: 'jump'; square: string };

/** The fuller, server-validated shape echoed back out on wire payloads — includes Freeze's `squares` (the
 * server's own getFreezeZoneSquares(center), never the client's) so a recipient can highlight the zone without
 * recomputing it. Mirrors the mobile app's SpellCast (src/types/chess.ts). */
export type SpellCastWire = { type: 'freeze'; center: string; squares: string[] } | { type: 'jump'; square: string };

export interface TimeControl {
  initialSeconds: number;
  incrementSeconds: number;
}

export type GameOverReason =
  | 'checkmate'
  | 'stalemate'
  | 'draw'
  | 'repetition'
  | 'timeout'
  | 'abandonment'
  | 'resignation'
  | 'kingOfTheHill'
  | 'threeCheck'
  | 'fogOfWar'
  | 'giveaway'
  | 'atomic'
  | 'duckChess'
  | 'spellChess'
  | 'horde'
  | 'racingKings';

// --- Client -> server payloads ---------------------------------------------

export interface JoinQueuePayload {
  timeControl: TimeControl;
  /** From Position -- a DIRECT CHALLENGE only (create_challenge). The queue and tournaments refuse any payload that carries it. */
  initialFen?: string;
  isChess960?: boolean;
  isKingOfTheHill?: boolean;
  isThreeCheck?: boolean;
  isSetupChess?: boolean;
  isFogOfWar?: boolean;
  /** Giveaway (Antichess) — see giveaway.ts. Mutually exclusive with every other variant. */
  isGiveaway?: boolean;
  /** Atomic chess — see atomic.ts. Mutually exclusive with every other variant. */
  isAtomic?: boolean;
  /** Duck Chess — see duckChess.ts. Mutually exclusive with every other variant. */
  isDuckChess?: boolean;
  /** Spell Chess — see spellChess.ts. Mutually exclusive with every other variant. */
  isSpellChess?: boolean;
  /** Horde -- see horde.ts. Mutually exclusive with every other variant. */
  isHorde?: boolean;
  /** Racing Kings -- see racingKings.ts. Mutually exclusive with every other variant. */
  isRacingKings?: boolean;
  /** Torpedo -- see torpedo.ts. Mutually exclusive with every other variant. */
  isTorpedo?: boolean;
  /** Knightmate -- see knightmate.ts. Mutually exclusive with every other variant. */
  isKnightmate?: boolean;
  /** Capablanca (10 x 8, Archbishop 'a' + Chancellor 'c') -- see capablancaRoom.ts and the generated capablanca/ engine. Mutually exclusive with every other variant. */
  isCapablanca?: boolean;
  /** Capablanca Random (CRC): Capablanca from one of 84000 mirrored start setups, chosen by the SERVER per game. Mutually exclusive with every other variant. */
  isCapablancaRandom?: boolean;
  /** Crazyhouse -- see crazyhouse.ts. Mutually exclusive with every other variant. */
  isCrazyhouse?: boolean;
  /** The client's own display label for `timeControl` (e.g. "10 min", "3 | 2") — carried through
   * to the saved game history row so online games show the same labels Local/Bot games do,
   * without duplicating the client's preset table server-side. Optional for backward
   * compatibility; falls back to a generic computed label if omitted. */
  timeControlLabel?: string;
  /** Accepted but not yet used for matching — see ROADMAP note in matchmaking.ts. */
  rating?: number;
}

export interface MakeMovePayload {
  roomId: string;
  from: string;
  to: string;
  /** 'k' is only ever legal in Giveaway (a pawn may promote to a king there); 'm' (the Commoner) only in Knightmate; 'a' (Archbishop) and 'c' (Chancellor) only in
   * Capablanca / Capablanca Random. In those two, `from` + `to` + promotion is the move's UCI text; castling is king from + king to (f1 -> i1) or king from + rook square. */
  promotion?: 'n' | 'b' | 'r' | 'q' | 'k' | 'm' | 'a' | 'c';
  /** Duck Chess only — where the duck goes as the second half of the turn. Required with every move that does not
   * capture a king; the whole turn is refused if it is missing or not a legal placement. */
  duckTo?: string;
  /** Spell Chess only — the spell (if any) cast immediately before this move, see spellChess.ts. At most one per
   * turn; omitted on a turn that casts nothing. */
  spell?: SpellCastInput;
  /** Crazyhouse only -- a DROP: place this reserve piece on `to` (`from` is ignored; clients send the same square). Validated
   * against the room's own reserve and the drop-legality rules (crazyhouse.ts), exactly like a move; refused outside Crazyhouse. */
  drop?: ReservePieceType;
}

export interface RejoinGamePayload {
  roomId: string;
  playerToken: string;
}

/** `seat_taken_over`, sent to the OLD socket of a seat the same account just rejoined from another tab / device (command #68; the app's
 * `src/logic/seatTakeover.ts` holds the same shape). */
export interface SeatTakenOverPayload {
  roomId: string;
}

export interface ResignPayload {
  roomId: string;
}

export interface OfferDrawPayload {
  roomId: string;
}

export interface RespondDrawPayload {
  roomId: string;
  accept: boolean;
}

export interface SendChatPayload {
  roomId: string;
  text: string;
}

// --- Server -> client payloads ----------------------------------------------

export interface MatchFoundPayload {
  roomId: string;
  /** From Position room (a direct challenge from a chosen start): `fen` is that start position; the game is unrated. Absent otherwise. */
  isFromPosition?: boolean;
  color: PieceColor;
  playerToken: string;
  opponent: { userId: string | null };
  timeControl: TimeControl;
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
  fen: string;
  whiteMs: number;
  blackMs: number;
  /** Fog of War only — this recipient's own current visibility (square names). Even the
   * classical starting position isn't fully visible to either side under this variant's
   * visibility rule, so this is populated from the very first `match_found`, same as every later
   * `opponent_move`/`rejoin_game` state. Omitted outside Fog of War. */
  visibleSquares?: string[];
}

export interface OpponentMovePayload {
  /** Omitted together (along with `san`) when this move happened outside the Fog of War
   * recipient's own visibility — they still get the new (redacted) `fen`/`turn`/clocks/
   * `visibleSquares`, just not what specifically happened. Always present outside Fog of War. */
  from?: string;
  to?: string;
  promotion?: 'n' | 'b' | 'r' | 'q' | 'k' | 'm' | 'a' | 'c';
  san?: string;
  /** Duck Chess only — the square the duck was just placed on (absent after a king capture) and where it stands now. */
  duck?: string;
  duckSquare?: string | null;
  /** Spell Chess only — the spell (if any) cast immediately before this move, and the full resulting state
   * (charges/cooldowns/pending effects) — see spellChess.ts. */
  spell?: SpellCastWire;
  spellState?: SpellChessState;
  /** Crazyhouse only -- set when the move was a DROP (from === to === the square), and the full state afterwards (reserves +
   * promoted squares), authoritative from the server like duckSquare. */
  drop?: ReservePieceType;
  crazyhouse?: CrazyhouseState;
  fen: string;
  turn: PieceColor;
  whiteMs: number;
  blackMs: number;
  /** Fog of War only — see MatchFoundPayload.visibleSquares. */
  visibleSquares?: string[];
}

export interface GameOverPayload {
  reason: GameOverReason;
  winner: PieceColor | null;
}

export interface DrawOfferedPayload {
  by: PieceColor;
}

export interface ChatMessagePayload {
  from: PieceColor;
  text: string;
  sentAt: number;
}

export interface RejoinStatePayload {
  fen: string;
  /** From Position rooms only: the position the game STARTED from (`fen` is the live one). Spectators replay from it. Absent otherwise. */
  initialFen?: string;
  isFromPosition?: boolean;
  turn: PieceColor;
  color: PieceColor;
  timeControl: TimeControl;
  isChess960: boolean;
  isKingOfTheHill: boolean;
  isThreeCheck: boolean;
  isSetupChess: boolean;
  isFogOfWar: boolean;
  isGiveaway: boolean;
  isAtomic: boolean;
  isDuckChess: boolean;
  /** Duck Chess only — where the duck stands now. */
  duckSquare?: string | null;
  isSpellChess: boolean;
  isHorde: boolean;
  isRacingKings: boolean;
  isTorpedo: boolean;
  isKnightmate: boolean;
  isCapablanca: boolean;
  isCapablancaRandom: boolean;
  isCrazyhouse: boolean;
  /** Spell Chess only — charges/cooldowns/pending effects right now. */
  spellState?: SpellChessState;
  /** Crazyhouse only -- reserves and promoted squares right now. */
  crazyhouse?: CrazyhouseState;
  whiteMs: number;
  blackMs: number;
  /** Each entry's fields are all omitted together for a Fog of War move this viewer never
   * witnessed (see redactMoveHistory) — always fully populated outside Fog of War. */
  moves: { from?: string; to?: string; promotion?: string; san?: string; duck?: string; spell?: SpellCastWire; drop?: ReservePieceType }[];
  /** Fog of War only — see MatchFoundPayload.visibleSquares; recomputed fresh for whoever's
   * rejoining/spectating. */
  visibleSquares?: string[];
  opponentConnected: boolean;
}

/** Same live game state a rejoining player gets (see RejoinStatePayload), minus the two fields
 * that only make sense for an actual seated player (which color is "theirs", whether their
 * opponent is connected) — a spectator has neither. */
export type SpectateStatePayload = Omit<RejoinStatePayload, 'color' | 'opponentConnected'>;

/** What `rejoin_game` answers when the room has already ENDED (within FINISHED_RETENTION_MS, rooms.ts) and the caller holds one of its
 * two player tokens: the result, so a player who was offline when the game ended learns it instead of just being told the game "was
 * not found". Nothing is attached to the socket — it is not seated in a finished game.
 *
 * DELIBERATELY `ok: false`: clients already in the wild (released app builds) only know `ok` / `error` / `state` and do
 * `if (ack.ok) { ack.state.fen … }`. Answering a finished game with `ok: true` and no `state` would make them throw inside the socket
 * callback — a crash — where today they merely stay on "Reconnecting…". As a refusal they behave exactly as before, and a client that
 * knows about this field checks `finished` first. */
export interface RejoinFinishedAck {
  ok: false;
  error: string;
  finished: true;
  gameOver: GameOverPayload;
}

/** The ack to `rejoin_game`: the live state of a game still in progress, a refusal, or the (refused, but informative) result of a game
 * that just ended. */
export type RejoinAck = Ack<{ state: RejoinStatePayload }> | RejoinFinishedAck;

export interface SpectatorMovePayload extends OpponentMovePayload {
  /** Which side actually made this move — a spectator, unlike a player, has no fixed "opponent"
   * color to infer it from. */
  mover: PieceColor;
}

/** A live game in the Spectate list. Every 2-player variant flag rides along (command #83: the list names the variant, Capablanca / CRC included);
 * the fields are additive, so an older client that reads only `isChess960` is unaffected. */
export interface ActiveGameSummary extends TournamentVariantWire {
  roomId: string;
  timeControlLabel: string;
  whiteUsername: string;
  blackUsername: string;
}

export interface CreateChallengePayload {
  timeControl: TimeControl;
  /** From Position (command #53): the starting position the challenger picked (Board Editor / pasted FEN). Validated server-side
   * (fromPosition.ts); ordinary chess from there, so no other variant flag may accompany it. Unrated. */
  initialFen?: string;
  isChess960?: boolean;
  isKingOfTheHill?: boolean;
  isThreeCheck?: boolean;
  isSetupChess?: boolean;
  isFogOfWar?: boolean;
  isGiveaway?: boolean;
  isAtomic?: boolean;
  isDuckChess?: boolean;
  isSpellChess?: boolean;
  /** Horde -- see horde.ts. Mutually exclusive with every other variant. */
  isHorde?: boolean;
  isRacingKings?: boolean;
  isTorpedo?: boolean;
  isKnightmate?: boolean;
  /** Capablanca (10 x 8, Archbishop 'a' + Chancellor 'c') -- see capablancaRoom.ts and the generated capablanca/ engine. Mutually exclusive with every other variant. */
  isCapablanca?: boolean;
  /** Capablanca Random (CRC): Capablanca from one of 84000 mirrored start setups, chosen by the SERVER per game. Mutually exclusive with every other variant. */
  isCapablancaRandom?: boolean;
  /** Crazyhouse -- see crazyhouse.ts. Mutually exclusive with every other variant. */
  isCrazyhouse?: boolean;
  timeControlLabel?: string;
}

export interface JoinChallengePayload {
  code: string;
}

// --- Setup Chess (blind, simultaneous army-building before the room is created) --------------

export interface SetupChessPieceWire {
  square: string;
  type: 'p' | 'n' | 'b' | 'r' | 'q' | 'k';
}

/** Sent to both players the instant they're paired for a Setup Chess game (queue or challenge)
 * — replaces `match_found` for this one variant, since the room itself can't exist yet (there's
 * no starting position until both armies are submitted and merged). `color` is this player's own
 * assigned color, decided once at pairing time so their builder knows which two ranks are theirs. */
export interface SetupChessPairedPayload {
  pairingId: string;
  color: PieceColor;
  opponent: { userId: string | null };
  timeControl: TimeControl;
}

export interface SubmitSetupChessPayload {
  pairingId: string;
  pieces: SetupChessPieceWire[];
}

// --- Tournaments -------------------------------------------------------------

export type TournamentStatus = 'lobby' | 'active' | 'finished';

/** Every 2-player variant flag, as the wire carries it (the same keys as JoinQueuePayload; see variantFlags.ts). */
export interface TournamentVariantWire {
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
}

export interface CreateTournamentPayload extends Partial<TournamentVariantWire> {
  name: string;
  timeControl: TimeControl;
  /** Never accepted: a tournament cannot start from a custom position (create_tournament refuses a payload that carries it). */
  initialFen?: string;
  timeControlLabel?: string;
}

export interface JoinTournamentPayload {
  code: string;
}

export interface TournamentIdPayload {
  tournamentId: string;
}

export interface TournamentParticipantSummary {
  userId: string;
  username: string;
}

export interface TournamentLobbyState extends TournamentVariantWire {
  id: string;
  code: string;
  name: string;
  timeControl: TimeControl;
  status: TournamentStatus;
  creatorUserId: string;
  participants: TournamentParticipantSummary[];
}

export interface TournamentStandingRow {
  userId: string;
  username: string;
  points: number;
  played: number;
}

/** Pushed to one specific player's own socket (see TournamentManager.broadcastStandings) — unlike
 * TournamentStandingRow, this can safely carry that player's own playerToken/color/roomId because
 * it's never broadcast to anyone else. `status` is the match's status ('pending' until an
 * opponent is also free, 'active' once a room exists), and roomId/playerToken/color are only
 * populated once it's 'active'. */
export interface TournamentNextMatch extends TournamentVariantWire {
  status: 'pending' | 'active';
  opponentUsername: string;
  timeControl: TimeControl;
  roomId: string | null;
  playerToken: string | null;
  color: PieceColor | null;
  /** The room's state at creation time — only correct for entering a match that just became
   * active, not a fully-current resync after navigating away mid-game (see Match's own comment
   * in tournaments.ts). Null until status is 'active'. */
  fen: string | null;
  whiteMs: number | null;
  blackMs: number | null;
  /** Fog of War only: this player's own visible squares at the start (`fen` is their redacted view). */
  visibleSquares?: string[];
}

/** Carries the tournament's own variant flags too (every standings push), so the Standings screen can name the variant without the lobby state. */
export interface TournamentStandingsPayload extends TournamentVariantWire {
  standings: TournamentStandingRow[];
  status: TournamentStatus;
  yourNextMatch: TournamentNextMatch | null;
}

/** Same shape as MatchFoundPayload (see below) — a tournament match is an ordinary game room in
 * every respect once it starts, so the client reuses the exact same "enter the game" flow. */
export interface TournamentMatchReadyPayload extends TournamentVariantWire {
  roomId: string;
  color: PieceColor;
  playerToken: string;
  opponent: { userId: string; username: string };
  timeControl: TimeControl;
  fen: string;
  whiteMs: number;
  blackMs: number;
  /** Fog of War only: this recipient's own visible squares (the fen is their redacted view). */
  visibleSquares?: string[];
}

// Generic acknowledgement shape used by every request/response-style client event
// (join_queue, leave_queue, make_move, rejoin_game) — success payload varies, failure is uniform.
export type Ack<T extends object = object> = ({ ok: true } & T) | { ok: false; error: string };
