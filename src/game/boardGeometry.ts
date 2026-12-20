// GENERATED FILE - DO NOT EDIT BY HAND.
// Source: src/logic/boardGeometry.ts in the EM-Chess app repo. Regenerate with `npm run sync:capablanca`; CI runs it with --check.
// The only difference from the source is that relative imports carry the '.js' suffix NodeNext requires.

/**
 * Capablanca C0 (command #74): the geometry of a 2-player board, `files` x `ranks`, so the board, its touches, its arrows and its labels stop assuming 8 x 8. The 4-seat boards have their own
 * (`geometryOf(state.rules)` in logic/fourPlayer); this is the 2-player twin and follows the same rule (AGENTS.md): in code that takes a geometry, a square name, a square parse and a
 * cell <-> square map go through THESE functions, never through a module-level 8 / 7 / SIZE.
 *
 *   - Files are letters from "a" (file 0, the left as White sees it), ranks are numbers from 1 (rank 1, White's back rank). 8 x 8 names are "a1".."h8"; 10 x 8 (Capablanca) names are "a1".."j8".
 *   - A DISPLAY cell is { row, col } as drawn: row 0 at the top of the screen, col 0 at the left (the cells of logic/boardGestures.ts). White's orientation draws the last rank at the top and file
 *     "a" at the left; Black's turns the board over (both axes), so "a1" is drawn at the top RIGHT.
 *   - Nothing here knows a variant, a piece or a rule: C0 only makes the board geometry-aware. Every caller still passes STANDARD_BOARD (the default), so nothing on screen changes.
 */
import type { Cell } from './boardGestures.js';

export interface BoardGeometry {
  /** Columns, "a".. (8 for chess, 10 for Capablanca). */
  readonly files: number;
  /** Rows, 1.. (8 for chess and Capablanca). */
  readonly ranks: number;
}

/** The side whose back rank is drawn at the bottom. */
export type BoardOrientation = 'w' | 'b';

/** The largest board a 2-player geometry may describe: 16 x 16 (a file is ONE letter, a rank at most two digits). */
export const MAX_BOARD_SIDE = 16;

/** Builds a geometry, refusing anything that is not a whole number of files and ranks between 1 and MAX_BOARD_SIDE (a square name could not be written for it). */
export function boardGeometry(files: number, ranks: number): BoardGeometry {
  for (const [name, value] of [['files', files], ['ranks', ranks]] as const) {
    if (!Number.isInteger(value) || value < 1 || value > MAX_BOARD_SIDE) throw new RangeError(`boardGeometry: ${name} must be a whole number from 1 to ${MAX_BOARD_SIDE}, got ${value}`);
  }
  return Object.freeze({ files, ranks });
}

/** The chess board, 8 x 8: the default of every 2-player board. One frozen object, so a `useMemo` that depends on it never recomputes for nothing. */
export const STANDARD_BOARD: BoardGeometry = boardGeometry(8, 8);

/** The letter of a file index (0 -> "a"). */
export function fileLetter(file: number): string {
  return String.fromCharCode(97 + file);
}

/** The square at file index `file` (0-based) and rank `rank` (1-based), or null when it is not on this board. */
export function squareName(geometry: BoardGeometry, file: number, rank: number): string | null {
  if (!Number.isInteger(file) || !Number.isInteger(rank) || file < 0 || file >= geometry.files || rank < 1 || rank > geometry.ranks) return null;
  return `${fileLetter(file)}${rank}`;
}

/** A square name back to its file index (0-based) and rank (1-based), or null when the name is malformed or the square is not on this board ("i1" is on 10 x 8, not on 8 x 8). */
export function parseSquare(geometry: BoardGeometry, square: string): { file: number; rank: number } | null {
  const match = /^([a-z])([1-9][0-9]?)$/.exec(square);
  if (match === null) return null;
  const file = match[1].charCodeAt(0) - 97;
  const rank = Number(match[2]);
  return squareName(geometry, file, rank) === null ? null : { file, rank };
}

/** The display cell a square is drawn in, for this orientation, or null when the square is not on this board. */
export function squareToCell(geometry: BoardGeometry, square: string, orientation: BoardOrientation): Cell | null {
  const parsed = parseSquare(geometry, square);
  if (parsed === null) return null;
  const row = geometry.ranks - parsed.rank; // White: the last rank at the top
  const col = parsed.file; // White: file "a" at the left
  return orientation === 'b' ? { row: geometry.ranks - 1 - row, col: geometry.files - 1 - col } : { row, col };
}

/** The square drawn in a display cell (the inverse of squareToCell), or null when the cell is outside the grid. */
export function cellToSquare(geometry: BoardGeometry, cell: Cell, orientation: BoardOrientation): string | null {
  const { row, col } = cell;
  if (!Number.isInteger(row) || !Number.isInteger(col) || row < 0 || row >= geometry.ranks || col < 0 || col >= geometry.files) return null;
  const r = orientation === 'b' ? geometry.ranks - 1 - row : row;
  const c = orientation === 'b' ? geometry.files - 1 - col : col;
  return squareName(geometry, c, geometry.ranks - r);
}

/** Every square as drawn: rows top to bottom, each row left to right. */
export function displayGrid(geometry: BoardGeometry, orientation: BoardOrientation): string[][] {
  return Array.from({ length: geometry.ranks }, (_, row) => Array.from({ length: geometry.files }, (_, col) => cellToSquare(geometry, { row, col }, orientation) as string));
}

/** Whether a square is a LIGHT square: "a1" is dark on every board, and colours alternate along files and ranks (so the colour belongs to the square, whatever the orientation). */
export function isLightSquare(geometry: BoardGeometry, square: string): boolean {
  const parsed = parseSquare(geometry, square);
  return parsed !== null && (parsed.file + parsed.rank) % 2 === 0;
}

/** The file letters as drawn, left to right ("a".."j" for White on 10 x 8, "j".."a" for Black). */
export function fileLabels(geometry: BoardGeometry, orientation: BoardOrientation): string[] {
  const letters = Array.from({ length: geometry.files }, (_, file) => fileLetter(file));
  return orientation === 'b' ? letters.reverse() : letters;
}

/** The rank numbers as drawn, top to bottom ("8".."1" for White, "1".."8" for Black). */
export function rankLabels(geometry: BoardGeometry, orientation: BoardOrientation): string[] {
  const numbers = Array.from({ length: geometry.ranks }, (_, i) => String(geometry.ranks - i));
  return orientation === 'b' ? numbers.reverse() : numbers;
}

/** The grid's size in px for a square of `squareSize` px: `files` squares wide, `ranks` squares tall. */
export function gridPixelSize(geometry: BoardGeometry, squareSize: number): { width: number; height: number } {
  return { width: geometry.files * squareSize, height: geometry.ranks * squareSize };
}
