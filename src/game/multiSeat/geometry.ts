// GENERATED FILE - DO NOT EDIT BY HAND.
// Source: src/logic/multiSeat/geometry.ts in the EM-Chess app repo. Regenerate with `npm run sync:multiseat`; CI runs it with --check.
// The only difference from the source is that relative imports carry the '.js' suffix NodeNext requires.

/**
 * Multi-seat chess on FUSED HALF-BOARDS: the board geometry, for 3 seats first and 5 / 6 with the same code. Spec: MULTISEAT_SPEC.md (sections 2-4).
 * PURE TypeScript, no imports (a later step mirrors this folder into the backend). It knows cells, lines and shapes; it knows no pieces and no rules.
 *
 * The board: every seat owns half a chessboard, files a-h (its own left to right) x ranks 1-4 (its own back rank to the seam). The N halves are bent
 * around one centre point, so rank 4 of a seat touches BOTH neighbours: files a-d touch the seat on its left, files e-h the seat on its right.
 * Seats are numbered clockwise as seen on the screen, and the next seat clockwise is the one on your LEFT.
 *
 * Gotchas (read before changing anything):
 *   - A cell is an INDEX: seat * 32 + rankIndex * 8 + fileIndex. Names ("0a1" .. "2h4") exist only at the API edge.
 *   - A direction is relative to the seat that OWNS the cell, not to the seat that moves. Crossing a seam therefore turns the heading by 180 degrees
 *     ("forward" becomes "back", "left" becomes "right"), exactly as it does between the two halves of an ordinary board.
 *   - The 2 * N cells d4 / e4 all meet at the centre point. Only a DIAGONAL can go through that point, and it BRANCHES there: it goes on in every other
 *     seat's half on the same colour. So one direction can have several rays, and they share the cells before the centre: a move generator must
 *     remove duplicate targets.
 *   - Two centre cells of DIFFERENT colour that only touch at the centre point (0d4 and 2e4 with 3 seats) are NOT neighbours in any direction.
 *   - With 2 seats the construction is the ordinary 8 x 8 board. No game uses that; the tests do, as an independent proof of the seam rules.
 */

/** 3, 5 and 6 are the games; 2 is the ordinary chessboard, kept as a self-check. */
export type SeatCount = 2 | 3 | 5 | 6;

export const FILES = 8;
export const RANKS = 4;
export const CELLS_PER_SEAT = 32;

export const ORTHOGONALS = ['forward', 'right', 'back', 'left'] as const;
export const DIAGONALS = ['forwardRight', 'backRight', 'backLeft', 'forwardLeft'] as const;
export type Orthogonal = (typeof ORTHOGONALS)[number];
export type Diagonal = (typeof DIAGONALS)[number];
export type Direction = Orthogonal | Diagonal;

/** One line away from a cell, nearest cell first, without the cell itself. A direction that branches at the centre has one ray per branch. */
export interface Ray {
  readonly direction: Direction;
  readonly cells: readonly number[];
}

/** Unit space: the centre of the board is (0, 0), the board's corners are at distance 1, y grows DOWN (as on a screen), seat 0 sits at the bottom. */
export interface Point {
  readonly x: number;
  readonly y: number;
}

/** The corners of a cell as its owner sees them: back-left, back-right, front-right, front-left. */
export type Quad = readonly [Point, Point, Point, Point];

export interface MultiSeatGeometry {
  readonly seats: SeatCount;
  readonly cellCount: number;
  /** neighbours[cell][direction]: the cells one step away. Orthogonal: 0 or 1. Diagonal: 0 or 1, but seats - 1 through the centre point. */
  readonly neighbours: readonly Readonly<Record<Direction, readonly number[]>>[];
  readonly orthogonalRays: readonly (readonly Ray[])[];
  readonly diagonalRays: readonly (readonly Ray[])[];
  /** Knight targets of every cell, ascending. */
  readonly knights: readonly (readonly number[])[];
  /** King targets of every cell (all neighbours), ascending. */
  readonly kings: readonly (readonly number[])[];
  readonly polygons: readonly Quad[];
  /** The board's edge: a regular polygon with 2 * seats corners. */
  readonly outline: readonly Point[];
}

/** A heading in the frame of the cell's owner: dx = +1 towards the h-file, dy = +1 towards rank 4. */
interface Heading {
  readonly dx: number;
  readonly dy: number;
}

const HEADINGS: Readonly<Record<Direction, Heading>> = {
  forward: { dx: 0, dy: 1 },
  right: { dx: 1, dy: 0 },
  back: { dx: 0, dy: -1 },
  left: { dx: -1, dy: 0 },
  forwardRight: { dx: 1, dy: 1 },
  backRight: { dx: 1, dy: -1 },
  backLeft: { dx: -1, dy: -1 },
  forwardLeft: { dx: -1, dy: 1 },
};

const FILE_LETTERS = 'abcdefgh';
const FILE_D = 3;
const FILE_E = 4;
const RANK_4 = 3;

export const cellAt = (seat: number, file: number, rank: number): number => seat * CELLS_PER_SEAT + rank * FILES + file;
export const ownerOf = (cell: number): number => Math.floor(cell / CELLS_PER_SEAT);
export const fileOf = (cell: number): number => cell % FILES;
export const rankOf = (cell: number): number => Math.floor((cell % CELLS_PER_SEAT) / FILES);
/** a1 is dark in every half, and cells that share an edge always differ in colour. */
export const isDark = (cell: number): boolean => (fileOf(cell) + rankOf(cell)) % 2 === 0;
/** d4 / e4 of any seat: the cells that meet at the centre point. */
export const isCentreCell = (cell: number): boolean => rankOf(cell) === RANK_4 && (fileOf(cell) === FILE_D || fileOf(cell) === FILE_E);

/** "0a1": the owner's seat number, then the file and the rank as the owner counts them. */
export const cellName = (cell: number): string => `${ownerOf(cell)}${FILE_LETTERS[fileOf(cell)]}${rankOf(cell) + 1}`;

/** The cell with this name, or -1 when the board with `seats` seats has none. */
export function parseCell(name: string, seats: SeatCount): number {
  const match = /^(\d)([a-h])([1-4])$/.exec(name);
  if (!match || Number(match[1]) >= seats) return -1;
  return cellAt(Number(match[1]), FILE_LETTERS.indexOf(match[2]), Number(match[3]) - 1);
}

/** The same cell seen `by` seats further clockwise: the board's rotational symmetry. */
export const rotateCell = (cell: number, by: number, seats: SeatCount): number => (cell + by * CELLS_PER_SEAT) % (seats * CELLS_PER_SEAT);

interface Step {
  readonly cell: number;
  readonly heading: Heading;
}

/** One step from `cell`: where it can land, and the heading there. More than one landing only for a diagonal through the centre point. */
function stepFrom(seats: SeatCount, cell: number, heading: Heading): Step[] {
  const { dx, dy } = heading;
  const seat = ownerOf(cell);
  const file = fileOf(cell);
  const toFile = file + dx;
  const toRank = rankOf(cell) + dy;
  if (toFile < 0 || toFile >= FILES || toRank < 0) return [];
  if (toRank < RANKS) return [{ cell: cellAt(seat, toFile, toRank), heading }];

  // Over the seam: the other half is upside down, so the heading turns by 180 degrees.
  const turned: Heading = { dx: dx === 0 ? 0 : -dx, dy: -dy };
  const throughCentre = (file === FILE_D && dx === 1) || (file === FILE_E && dx === -1);
  if (throughCentre) {
    const branches: Step[] = [];
    for (let by = 1; by < seats; by++) branches.push({ cell: rotateCell(cell, by, seats), heading: turned });
    return branches;
  }
  const neighbour = (seat + (file <= FILE_D ? 1 : seats - 1)) % seats;
  return [{ cell: cellAt(neighbour, FILES - 1 - toFile, RANK_4), heading: turned }];
}

/** Every path from `cell` along `heading` to the edge of the board. */
function pathsFrom(seats: SeatCount, cell: number, heading: Heading): number[][] {
  const steps = stepFrom(seats, cell, heading);
  if (steps.length === 0) return [[]];
  return steps.flatMap((step) => pathsFrom(seats, step.cell, step.heading).map((rest) => [step.cell, ...rest]));
}

function raysFrom(seats: SeatCount, cell: number, directions: readonly Direction[]): Ray[] {
  return directions.flatMap((direction) =>
    pathsFrom(seats, cell, HEADINGS[direction])
      .filter((cells) => cells.length > 0)
      .map((cells) => ({ direction, cells })),
  );
}

/** `count` steps straight on; orthogonal lines never branch, so there is at most one end. */
function straight(seats: SeatCount, from: Step, count: number): Step | null {
  let at: Step | null = from;
  for (let i = 0; i < count && at; i++) at = stepFrom(seats, at.cell, at.heading)[0] ?? null;
  return at;
}

const ascending = (cells: Iterable<number>): number[] => [...new Set(cells)].sort((a, b) => a - b);

/** The L: two steps straight and one to the side, OR one step straight and two to the side. Around the centre the two can end on different cells. */
function knightTargets(seats: SeatCount, cell: number): number[] {
  const targets: number[] = [];
  for (const direction of ORTHOGONALS) {
    for (const first of [1, 2]) {
      const corner = straight(seats, { cell, heading: HEADINGS[direction] }, first);
      if (!corner) continue;
      const { dx, dy } = corner.heading;
      for (const heading of [{ dx: dy, dy: dx }, { dx: -dy, dy: -dx }]) {
        const end = straight(seats, { cell: corner.cell, heading }, 3 - first);
        if (end) targets.push(end.cell);
      }
    }
  }
  return ascending(targets);
}

const mix = (a: Point, b: Point, t: number): Point => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });

/** The point at this distance from the centre, `angle` radians clockwise (on the screen) from straight down. */
const polar = (radius: number, angle: number): Point => ({ x: -radius * Math.sin(angle), y: radius * Math.cos(angle) });

/**
 * The board is a regular polygon with 2 * seats corners. A seat's back edge is every second side; its half is two 4 x 4 quadrilaterals (files a-d and
 * e-h), each with one corner of the polygon, the middles of the two sides next to it, and the centre. Straight lines between evenly spaced points of
 * opposite edges cut a convex quadrilateral into 16 convex cells.
 */
function quadOf(seats: SeatCount, cell: number): Quad {
  const facing = (ownerOf(cell) * 2 * Math.PI) / seats;
  const half = Math.PI / (2 * seats);
  const apothem = Math.cos(half);
  const centre: Point = { x: 0, y: 0 };
  const middle = polar(apothem, facing);
  const leftHalf = fileOf(cell) <= FILE_D;
  const side = leftHalf ? 1 : -1;
  const corner = polar(1, facing + side * half);
  const seamEnd = polar(apothem, facing + side * 2 * half);
  // u runs from the owner's left to right inside this 4 x 4 block, v from the back edge to the seam.
  const [backLeft, backRight, frontRight, frontLeft] = leftHalf ? [corner, middle, centre, seamEnd] : [middle, corner, seamEnd, centre];
  const at = (u: number, v: number): Point => mix(mix(backLeft, backRight, u / 4), mix(frontLeft, frontRight, u / 4), v / 4);
  const u = fileOf(cell) % 4;
  const v = rankOf(cell);
  return [at(u, v), at(u + 1, v), at(u + 1, v + 1), at(u, v + 1)];
}

function build(seats: SeatCount): MultiSeatGeometry {
  const cells = Array.from({ length: seats * CELLS_PER_SEAT }, (_, cell) => cell);
  const neighbours = cells.map((cell) => {
    const near = (direction: Direction): number[] => stepFrom(seats, cell, HEADINGS[direction]).map((step) => step.cell);
    return {
      forward: near('forward'),
      right: near('right'),
      back: near('back'),
      left: near('left'),
      forwardRight: near('forwardRight'),
      backRight: near('backRight'),
      backLeft: near('backLeft'),
      forwardLeft: near('forwardLeft'),
    };
  });
  return {
    seats,
    cellCount: cells.length,
    neighbours,
    orthogonalRays: cells.map((cell) => raysFrom(seats, cell, ORTHOGONALS)),
    diagonalRays: cells.map((cell) => raysFrom(seats, cell, DIAGONALS)),
    knights: cells.map((cell) => knightTargets(seats, cell)),
    kings: neighbours.map((near) => ascending(Object.values(near).flat())),
    polygons: cells.map((cell) => quadOf(seats, cell)),
    outline: Array.from({ length: 2 * seats }, (_, i) => polar(1, ((2 * i + 1) * Math.PI) / (2 * seats))),
  };
}

const cache = new Map<number, MultiSeatGeometry>();

/** The board for this many seats, built once. Throws on a number of seats the spec does not define. */
export function geometryForSeats(seats: SeatCount): MultiSeatGeometry {
  if (seats !== 2 && seats !== 3 && seats !== 5 && seats !== 6) throw new Error(`No fused half-board geometry for ${String(seats)} seats`);
  let geometry = cache.get(seats);
  if (!geometry) {
    geometry = build(seats);
    cache.set(seats, geometry);
  }
  return geometry;
}
