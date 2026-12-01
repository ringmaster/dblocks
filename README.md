# Dungeon Blocks catalog

A searchable catalog of Dungeon Blocks STL files with a 3D viewer and a zip download queue.
It also makes grids and merges 1x1 blocks into one piece to print.

This repository holds no models. You need your own Dungeon Blocks STL files and PDFs.

The page is a Svelte 5 app built with Vite.
The 3D viewer is Online 3D Viewer.
The zip is built in the browser with client-zip.

## Run it on your computer

It runs on Windows, macOS and Linux.

### What you need first

- **Node.js 22.12 or later**, which includes npm. Use the LTS version.
- **Git**, to clone the repo. Without Git, use "Code > Download ZIP" on the repo page and unzip it.
- **On macOS only, Swift** for the block pictures. It comes with the Xcode command line tools.

Install them with these commands, or with the installers from https://nodejs.org and https://git-scm.com.

| System | Command |
|--------|---------|
| Windows (PowerShell) | `winget install OpenJS.NodeJS.LTS`, then `winget install Git.Git` |
| macOS | `xcode-select --install` for Git and Swift, then the Node.js installer from https://nodejs.org |
| Linux | Git from your package manager. Your distribution's Node.js can be too old; use https://nodejs.org/en/download instead. |

Open a new terminal after you install, then check the versions with `node --version` and `git --version`.
`npm start` stops with a message when Node.js is older than 22.12.

The pictures of the blocks are cut from the set PDFs with macOS text recognition.
On Windows and Linux, or without the PDFs, each block shows a drawn box with its footprint instead.
Everything else works the same.

### Steps

1. Clone the repo: `git clone <repo url>`
2. In the cloned directory, run `npm install`.
3. Run `npm start`.
4. Open http://127.0.0.1:8080 in a browser.
5. Set the folders in the form that appears, and click "Save and build the library".
   On Windows, you can paste a folder path from Explorer's "Copy as path".

The server checks the folders, writes them to `dblocks.config.json`, and builds the library.
The page shows the build progress, then the catalog.
The first build reads every STL and converts the XL blocks, so it takes a while.

The STL folder can have any subfolders, and the catalog only reads it.
The library holds copies of the STL files and PDFs, so it needs about as much disk space as the STL folder, plus the converted XL blocks.

Each later `npm start` updates the library in the background and handles only new or changed files.
Run `npm start -- --skip-library` to serve without checking for new files.
To change the folders, click "Settings" in the catalog.

### Settings

`dblocks.config.json` is not in git. The setup form writes `stlFolder` and `libraryFolder`.
You can also write the file by hand; `dblocks.config.example.json` shows the format.
A relative folder is relative to the project folder.

| Setting | Default | Meaning |
|---------|---------|---------|
| `stlFolder` | none | The folder with your downloaded STL files and PDFs |
| `libraryFolder` | `library` | Where the library is built and served from |
| `host` | `127.0.0.1` | The address to serve on. Use `0.0.0.0` to open the catalog from other devices on your network. |
| `port` | `8080` | The port to serve on |
| `deployFolder` | none | The site folder that `npm run deploy` copies the page to |

The form only accepts changes from the computer that runs the catalog, even when `host` is `0.0.0.0`.
It refuses a library folder that holds other files, or one inside the STL folder, because the build writes into it.

## The library folder

| Path | Contents |
|------|----------|
| `catalog.json` | Every model with its set, size, purposes, tags and picture |
| `sets/<set>/stl/` | The set's STL files |
| `sets/<set>/images/` | One picture per model, cut from the set's PDF, and `thumbs.json` |
| `sets/<set>/<PDF>` | A copy of the set's "All blocks" PDF |
| `sets/<set>/stl-classic/` | XL blocks converted for the classic grid |
| `sets/basics/stl/` | Grids, borders, keys and adaptors |
| `sets/hg2-haunted-graveyard-non-denominational/` | The HG2 alternate versions, with their pictures and PDF |
| `.cache/measurements.json` | STL sizes and hashes, so a rebuild skips unchanged files |
| `.cache/classic-grid.json` | Classic grid conversion results, so a rebuild skips unchanged XL blocks |

## Other commands

Rebuild the library without serving it. `--source` and `--library` default to the config file.

```sh
npm run library -- [--source <STL folder>] [--library <library folder>]
```

- Add `--dry-run` to write the catalog and pictures without copying STL or PDF files or converting XL blocks.
- Add `--pictures` to extract every set's PDF pictures again.

Work on the page with live reload. The dev server reads the library from `libraryFolder`:

```sh
npm run dev
```

Host the catalog on a static web server, such as Caddy, with the library in a `library/` folder next to the page:

```sh
npm run deploy
```

This runs the tests, builds the page, and copies it to `deployFolder` as `catalog.html` with its `assets/` folder.
It changes nothing else in that folder.

## How the catalog is made

`tools/build-library.js` does the following:

1. It reads every STL in the source folder and measures its size and triangle count.
2. It keeps one copy of byte-identical files. When two different files share a name, the newest keeps the name and the older one is labeled "older version".
3. It copies each file into its set folder. The set comes from the file name prefix, such as `MT1-012-NL-Path Angle.stl`. Files without a known prefix go to `basics`.
   The source folder is read with all its subfolders, so sets unzipped into `ToBuild/<code>/` are included.
4. It finds each set's PDF by its file name anywhere in the source folder, and runs `tools/extract-pdf-thumbs.swift` on it. That tool reads the captions with macOS Vision text recognition and crops the picture next to each caption.
5. It matches pictures to models by set and number.
6. It converts each XL block for the classic grid (see below), and writes `catalog.json`.

The Swift tool needs macOS. The rest of the tooling needs Node 22.12 or later.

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
- OpenSCAD comes from `openscad-wasm` and runs in a Web Worker (`src/lib/openscad.worker.js`). The worker is 13 MB and loads the first time someone opens the dialog. `openscad-wasm` is GPL-2.0 (see [License](#license)).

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

## License

Copyright (C) 2026 Owen Winkler

This program is free software: you can redistribute it and change it under the terms of the [GNU General Public License](LICENSE), version 2 or (at your option) any later version.
It comes with no warranty. See [LICENSE](LICENSE) for the full terms.

This repository holds no model files, and no code from the libraries below.
`npm install` downloads the libraries, each under its own license.
The page that `npm start` builds includes them, so a copy of a built page must follow their licenses too.

| Library | What it does here | License |
|---------|-------------------|---------|
| [Svelte](https://github.com/sveltejs/svelte) | The page framework | [MIT](https://github.com/sveltejs/svelte/blob/main/LICENSE.md) |
| [Online 3D Viewer](https://github.com/kovacsv/Online3DViewer) | The 3D viewer | [MIT](https://github.com/kovacsv/Online3DViewer/blob/master/LICENSE.md) |
| [three.js](https://github.com/mrdoob/three.js) | The top views in the merge dialog | [MIT](https://github.com/mrdoob/three.js/blob/dev/LICENSE) |
| [client-zip](https://github.com/Touffy/client-zip) | The zip download | [MIT](https://github.com/Touffy/client-zip/blob/master/LICENSE.txt) |
| [Manifold](https://github.com/elalish/manifold) (`manifold-3d`) | The block merge, and the classic grid conversion in the library build | [Apache-2.0](https://github.com/elalish/manifold/blob/master/LICENSE) |
| [openscad-wasm](https://github.com/openscad/openscad-wasm) | OpenSCAD for the grid maker and the magnet pusher | [GPL-2.0](https://github.com/openscad/openscad-wasm/blob/main/COPYING) |

The `openscad-wasm` package on npm is a WebAssembly build of [OpenSCAD](https://github.com/openscad/openscad) ([license](https://github.com/openscad/openscad/blob/master/COPYING)).
The package does not name its source repository. OpenSCAD's source, and the project that builds OpenSCAD for WebAssembly, are at the two links above.

The libraries that these libraries use, and the development tools such as Vite and Vitest, are listed with their versions in `package-lock.json`.
Each one's license is in its folder in `node_modules` after `npm install`.
