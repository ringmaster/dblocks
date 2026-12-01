// Measured dimensions of the Dungeon Blocks system, in millimetres.
// Source files are in "Dungeon Blocks STLs". The measurements were taken by slicing the meshes.
/** Width of one grid cell (a 1x1 block). */
export const CELL_SIZE = 35;

/**
 * The bottom of a block is a square plug, then a sloped skirt that widens to the full cell width.
 * Each entry is a height and the inset of the outline from the outer cell edge at that height.
 * Measured on "HG-001-NL-Ground 1.stl" (1x1) and "CD-001-NL-Ground.stl" (3x3). Both have the same profile.
 * The merged piece uses this profile for its one shared base, so it fits the XL grid like CD-001 does.
 */
export const BASE_PROFILE = [
  { z: 0, inset: 5.5 }, // bottom edge of the plug has a small chamfer
  { z: 1.4, inset: 4.56 }, // plug side, vertical
  { z: 4.5, inset: 4.56 }, // top of the plug, start of the skirt
  { z: 9.85, inset: 0 } // skirt reaches the full cell width
];

/** Inset of the plug side from the cell edge. Used to count cells from the plug width. */
export const PLUG_INSET = 4.56;

/**
 * Blocks are aligned on the height where the skirt is halfway out, at this inset.
 * The skirt is straight there, so the height is exact.
 * The rounded top of the skirt is not: its full-width height varies by about 0.1 mm between blocks.
 */
export const SKIRT_MID_INSET = PLUG_INSET / 2;

/** Height of SKIRT_MID_INSET on BASE_PROFILE: halfway up the skirt from z 4.5 to z 9.85. */
export const BASE_SKIRT_MID_Z = (4.5 + 9.85) / 2;

/**
 * Height of the cut and of the top of the generated base.
 * It is above the skirt, so the cut goes through the vertical part of each block.
 * Measured blocks reach full width by 10.1 mm (ground style).
 */
export const BASE_TOP_Z = 10.45;

/**
 * The base reaches this far above BASE_TOP_Z, into the blocks.
 * Without the overlap, rounding leaves a gap of about 1e-15 mm and the union keeps the base and the blocks as separate parts.
 */
export const BASE_BLOCK_OVERLAP = 0.3;

/**
 * The XL grid ("XL Grid Without Lock.stl") is a frame with one opening.
 * The opening has a vertical part and a chamfer at the top edge.
 */
export const GRID_HEIGHT = 13.75;

export const GRID_CHAMFER_START_Z = 11.75;

export const GRID_OPENING_INSET = 4.0; // inset of the opening from the outer edge, below the chamfer

export const GRID_CHAMFER_TOP_INSET = 2.0; // inset of the opening at the top surface
