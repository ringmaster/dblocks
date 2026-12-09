# How the Dungeon Blocks catalog works

This file holds the details behind the [README](README.md).

## How the catalog is made

`tools/build-library.js` does the following:

1. It lists every STL in the source folder and gets its size, triangle count and hash. A file with the same name and size as one in `tools/stored/measurements.json` takes the stored values without being read.
2. It keeps one copy of byte-identical files. When two different files share a name, the newest keeps the name and the older one is labeled "older version".
3. It gives each file a path in its set folder, and either copies the file there (`--copy`) or writes the path and the source file to `files.json`. The set comes from the file name prefix, such as `MT1-012-NL-Path Angle.stl`. Files without a known prefix go to `basics`.
   The source folder is read with all its subfolders, so sets unzipped into `ToBuild/<code>/` are included.
4. It finds each set's PDF by its file name anywhere in the source folder, and lists one picture per model from it (see below).
5. It matches pictures to models by set and number.
6. It finds the classic grid result of each XL block (see below), and writes `catalog.json`. Only the models in the source folder are listed.

Then it does the slow work, and writes `catalog.json` again after each step that changes it:

1. It converts the XL blocks that have no stored or cached classic grid result.
2. On macOS, it finds the pictures in PDFs that have no stored picture positions.
3. With `--copy`, it cuts every picture and converts every XL block that has no file yet, so a static server can serve the library.
4. It reads each file whose stored measurement was used without a matching modified time. When a file differs, it measures it again and updates the catalog.

Without `--copy`, the `npm start` and `npm run dev` servers make each missing picture and classic grid block when the page asks for it (`tools/on-demand.js`).
The build lists them in `.cache/on-demand.json`, and the server makes only the files listed there.
All the pictures on one page are cut together. Each job runs in a worker thread, and requests from the page go before the idle work of making the rest.
A HEAD request makes the file without sending it; the page sends one for each classic grid block in the queue.

The Swift tool needs macOS. The rest of the tooling needs Node 22.12 or later.

### Pictures from the PDFs

Each page of a set PDF shows a grid of models, with a caption under each model.
In most set PDFs, each page is one JPEG image.
In some, such as Maxi Jungle, a page is drawn from a background JPEG and one JPEG per model with a grayscale mask for its transparency, and the captions are text.

- `tools/extract-pdf-thumbs.swift` reads the captions with macOS Vision text recognition and crops the picture next to each caption.
- With `--positions`, it also saves where it found each picture, as fractions of the page size, and the SHA-256 of each page's JPEG image.
- `npm run stored-data` runs it on every set PDF and saves the result in `tools/stored/pictures/<set>.json`, with the SHA-256 of the PDF.
- For a page without one JPEG image, `npm run stored-data` also saves the page's layers: each image it draws, where, and its mask. `tools/pdf-reader.js` reads them from the page's drawing commands. It cannot read pages whose objects are in an object stream, or pages that draw rotated images or forms; those pages keep needing text recognition.
- The library build hashes each set PDF. When the hash matches the stored file, `tools/pdf-pictures.js` copies each page's JPEG out of the PDF, decodes it with jpeg-js, and crops the pictures. For a page with layers, it draws the layers on white, without the text, and crops that. This works on any system and needs no text recognition.
- When the hash does not match, the build runs the Swift tool on macOS, or draws footprint boxes elsewhere.

The stored files hold only positions and captions, no picture data.
`tools/stored/measurements.json` holds only sizes, hashes and conversion results, no model data and no folder names.
The pictures cut in Node match the Swift ones, but can be a few pixels larger, because the page JPEG has more pixels than the page the Swift tool renders.
Pictures cut from layers can differ from the Swift ones by one pixel in size and slightly in color, because Node scales each layer by taking the nearest pixel.

Without `--copy`, the `npm start` and `npm run dev` servers look up each library path in `files.json` and serve the file from the STL folder (`tools/library-files.js`).
They serve a source file only when the map lists it and it is inside the STL folder.
Every other path, such as a picture, comes from the library folder.

### Filters

- **Set**: from the file name prefix. Set names and PDF file names are in `tools/sets.js`.
- **Purpose**: from words in the model name and the PDF section title. The word lists are `PURPOSES` in `tools/catalog-lib.js`.
- **Height**: from the measured STL height. The limits are `HEIGHTS` in `tools/catalog-lib.js`.
- **Footprint**: the measured width and depth in 35 mm grid squares. An XL block is 3x3.
- **Scale**: XL for the Colossal Dungeon and Majestic Highlands sets, and for basics with "XL" in the name.
- **Lock slot**: "NL" in a file name marks a block without a slot for the locking key.

### Alternate versions

Some sets come in a second version, such as the non-denominational Haunted Graveyard (HG2).
These are listed in `ALTERNATE_SETS` in `tools/sets.js`, not as sets of their own.

- An HG2 file that is byte-identical to its HG file is dropped.
- An HG2 file that differs is stored in the block's `alternates` list in `catalog.json`.
- On the page, the "The Haunted Graveyard version" filter shows the HG2 version of every block that has one.
- The viewer has a Standard and Non-denominational switch for each block, and the queue holds whichever version you add.

### Classic grid versions of XL blocks

An XL block has one large, shallow base plug that fits the XL grid.
`tools/regrid.js` cuts a channel for each classic grid bar into the underside of the block, so the block also fits the classic grid.

- The channel is the bar profile of `Grid 3X3`, with 0.4 mm of clearance on each side. The block rests on the bar tops 6.5 mm above the grid's bottom, the same as a classic ground tile.
- Each bar crossing is cut with a flat ceiling, so it prints as a short bridge.
- All other material stays, so the block still fits the XL grid and nothing new needs supports.
- The cells come from the base outline 11.5 mm above the block's bottom. When that outline is not whole squares, such as on a block with a broken edge or bulging texture, the cells come from the plug 3 mm above the bottom. The plug is 9.13 mm smaller than the squares it fills, and its centre is the centre of the grid.

A block is skipped, and the build prints the reason, when any of these is true:

- Neither the base outline (within 0.5 mm) nor the plug (within 1 mm) is a whole number of 35 mm squares.
- The cut removes more than half the block.
- The result overlaps the classic grid.
- The result has a part that starts in mid-air below the bar tops, where the original block has none.
- The result does not rest on the bar tops, such as a column that would drop into a cell.

The build converts several blocks at once, each in its own worker thread (`tools/regrid-pool.js`).
A block is converted again only when its source file changes or `METHOD_VERSION` in `tools/regrid.js` goes up.
The converted blocks are alternates with the code `CLASSIC`, so the page shows them with the same filter and viewer switch as HG2.

### Making grids in the browser

The "Make a grid" button opens a dialog that runs `src/scad/Grid.scad` with OpenSCAD in the browser, shows the result in 3D and offers the STL.

- The fields come from the script's parameters in the OpenSCAD Customizer format, such as `Width = 4;//[1:20]` or `Magnets = false;` (see `src/lib/scad.js`). Values outside the range are moved inside it. Parameters after `/* [Hidden] */` get no field. Parameters after another `/* [Name] */` line show in a closed section with that name. A generator can hide a section with `showWhen` (see `src/lib/generators.js`).
- Text that the script prints with `echo("...")` is shown under the fields. `Grid.scad` uses this to say how to fit the magnet balls.
- With magnets on, `Grid.scad` puts a pocket for a free-spinning 3 mm magnet ball in each outer corner and wherever an inner bar meets the outer frame. Magnets are on by default. Each ball is pushed down a hole in the bar top after printing and held by a lip, so the print needs no pause. The ball size, clearance and lip squeeze are in the "Magnet holes" section. With magnets on, the message box also links to a pusher tool (`MagnetPusher.scad`), made with the grid's ball size.
- `src/lib/generators.js` lists the scripts, with their labels and download names. To add another script, put it in `src/scad/` and add an entry.
- OpenSCAD comes from `openscad-wasm` and runs in a Web Worker (`src/lib/openscad.worker.js`). The worker is 13 MB and loads the first time someone opens the dialog. `openscad-wasm` is GPL-2.0 (see [License](README.md#license)).

### Merging blocks in the browser

The "Merge blocks" button opens a dialog that joins standard 1x1 blocks into one piece to print.

1. Choose a block in the list, then click squares on the grid to place it. Press R to turn the selected block, or Delete to remove it.
   The list has two sources: "Queue" shows the 1x1 blocks in the download queue, once each, and "All" shows every 1x1 block.
   The dialog opens on "Queue" when the queue holds a block that can be merged. A queued alternate, such as an HG2 block, is listed and merged as that version.
   Search and the set filter narrow either list.
2. Choose the base: a 1x1 plug under each square, for the classic grid, or one plug under the whole piece, for the XL grid.
3. Click "Build the piece". The dialog shows the piece in 3D and offers the STL.

An empty square gets no base, so a separate 1x1 block can stand in it on the classic grid. Blocks that touch only at a corner, or not at all, become separate parts, and the dialog says so.

For the classic base, "Make a matching grid" opens the grid maker with the piece's size. For the XL base with every square filled, the dialog makes a matching XL grid. With empty squares, the XL base follows the outline of the placed blocks and no XL grid is offered, because nothing would hold a block in an empty square.

How the merge works (`src/lib/mergeGeometry.js`, run by `src/lib/merge.worker.js` with manifold-3d):

- `src/lib/blockProfile.js` finds each block's plug centre and the height of the middle of its sloped skirt. Wall blocks start the skirt 6.75 mm higher than ground blocks, so this height is what lines them up.
- Each block is moved so its skirt matches the shared base, cut 10.45 mm above the base bottom, turned, and moved to its square.
- With the XL base, the plug and skirt follow the outline of the occupied squares: the union of the shrunk 1x1, 2x1, 1x2 and 2x2 rectangles inside it. This works because the skirt inset is less than half a square.
- The new base has the measured plug-and-skirt profile in `src/lib/blockDimensions.js`. It reaches 0.3 mm into the blocks so the union joins them, and zero-volume slivers are removed afterward.
- A merged 3x3 with the XL base matches the base of `CD-001-NL-Ground` within 0.1 mm. With the classic base, each square has the plug of a single block.

The grid pictures are top views drawn from each STL with three.js (`src/lib/topView.js`), the copy that Online 3D Viewer already loads.
The layout and base choice are kept in localStorage.
Only blocks with a 1x1 footprint and standard scale are listed; a block whose bottom has no plug is refused with a message.

### Models without a picture

The PDFs have no pictures for level grids and basics, and OCR missed UD-006, UD-051, RR-149, RR-165, DE1-057 and MN-019.
The HG2 PDF prints 035, 036 and 037 under Tomb 4, 5 and 6, and the PS picture of Level Grid 2X3 reads as 932. Those pictures are matched by their exact caption instead.
These models show a drawn box with their footprint instead.

## Tests

`npm test` runs Vitest on the catalog tools, the classic grid conversion, the OpenSCAD parameter reader and Grid.scad, the deploy script, the search and filter logic, the download queue, the zip download, and the block merge.
The merge tests use synthetic blocks made with manifold-3d, so they do not need the library.
The zip tests mock `fetch`, the save dialog and the download link; each test file states the mocked contract.
The setup tests cover the settings checks, the setup API with its security checks, and the library build runner with a fake child process.
The library build tests cover the stored measurements and their check, the classic grid plan, the picture cutting from a synthetic PDF, and the on-demand maker with fake workers.
