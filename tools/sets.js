// The Dungeon Blocks sets that the catalog knows about.
//
// code    The prefix on each STL file name, for example "MT1" in "MT1-012-NL-Path Angle.stl".
// name    The set name from the cover of its PDF.
// slug    The folder name for the set inside the library.
// scale   "standard" for regular Dungeon Blocks, "xl" for the XL sets.
// pdf     The path of the set's "All blocks" PDF, relative to the source folder, or null.
//         The library keeps a copy under the PDF's file name, without the folders.
export const SETS = [
  { code: 'UD', name: 'The Ultimate Dungeon', slug: 'ud-ultimate-dungeon', scale: 'standard', pdf: 'Ultimate Dungeon PDF.pdf' },
  { code: 'DE1', name: 'Dungeon Extension 1', slug: 'de1-dungeon-extension-1', scale: 'standard', pdf: 'ToBuild/DE1-PDF (HD).pdf' },
  { code: 'MT1', name: 'Medieval Town Part I', slug: 'mt1-medieval-town-1', scale: 'standard', pdf: 'MT1-PDF V2.pdf' },
  { code: 'MT2', name: 'Medieval Town II', slug: 'mt2-medieval-town-2', scale: 'standard', pdf: 'MT2 PDF.pdf' },
  { code: 'RR', name: 'Ramparts & Ruins', slug: 'rr-ramparts-and-ruins', scale: 'standard', pdf: 'RR-PDF V2.pdf' },
  { code: 'LC', name: 'The Lost Cave', slug: 'lc-lost-cave', scale: 'standard', pdf: 'Lost Cave-PDF.pdf' },
  { code: 'ET', name: 'The Egyptian Temple', slug: 'et-egyptian-temple', scale: 'standard', pdf: 'ET-PDF (HD).pdf' },
  { code: 'HG', name: 'The Haunted Graveyard', slug: 'hg-haunted-graveyard', scale: 'standard', pdf: 'ToBuild/HG-PDF.pdf' },
  { code: 'CS', name: 'Creepy Swamp', slug: 'cs-creepy-swamp', scale: 'standard', pdf: 'ToBuild/CS-PDF (HD).pdf' },
  { code: 'PS', name: 'Endless Pirate Ship', slug: 'ps-endless-pirate-ship', scale: 'standard', pdf: 'ToBuild/PS-PDF (HD).pdf' },
  { code: 'TS', name: 'The Toxic Sewer', slug: 'ts-toxic-sewer', scale: 'standard', pdf: 'ToBuild/TS-PDF.pdf' },
  { code: 'MH', name: 'Majestic Highlands', slug: 'mh-majestic-highlands', scale: 'xl', pdf: 'MH-PDF (HD).pdf' },
  { code: 'MN', name: 'Mythic Northlands', slug: 'mn-mythic-northlands', scale: 'xl', pdf: 'ToBuild/MN-PDF (HD).pdf' },
  { code: 'CD', name: 'Colossal Dungeon', slug: 'cd-colossal-dungeon', scale: 'xl', pdf: 'CD-PDF.pdf' },
  { code: 'MJ', name: 'Maxi Jungle', slug: 'mj-maxi-jungle', scale: 'xl', pdf: 'ToBuild/MJ-PDF.pdf' }
];

// Sets that hold other versions of the blocks in another set. They are not
// listed as sets of their own.
//
// of      The code of the set whose blocks these files replace.
// label   The short name of the version, shown next to the block.
//
// A file that is byte-identical to a file in the `of` set is dropped.
// A file that differs becomes an alternate version of the block with the same
// number in the `of` set.
export const ALTERNATE_SETS = [
  {
    code: 'HG2',
    of: 'HG',
    label: 'Non-denominational',
    name: 'The Haunted Graveyard (Non-Denominational Version)',
    slug: 'hg2-haunted-graveyard-non-denominational',
    scale: 'standard',
    pdf: 'ToBuild/HG2-PDF.pdf'
  }
];

// Grids, borders, keys and adaptors that are not part of one set.
export const BASICS = { code: 'BASE', name: 'Bases & Grids', slug: 'basics', scale: 'standard', pdf: null };

// Files whose names do not follow the "<SET>-<number>-<name>" pattern but belong to a set.
export const FILE_OVERRIDES = {
  'Torture Bed fixed.stl': { set: 'UD', number: '061', noLock: false, name: 'Torture Bed (fixed)' },
  'HG2-146 NL-Mausoleum Roof.stl': { set: 'HG2', number: '146', noLock: true, name: 'Mausoleum Roof' }
};

// The classic grid versions of XL blocks, made by the library build (see regrid.js).
// They are listed as alternates of their XL blocks, the same way as HG2.
// `of` is "XL" because they replace blocks in every XL set.
export const CLASSIC_GRID = {
  code: 'CLASSIC',
  of: 'XL',
  label: 'Classic grid',
  name: 'XL blocks converted for the classic grid',
  folder: 'stl-classic',
  suffix: ' (classic grid)'
};
