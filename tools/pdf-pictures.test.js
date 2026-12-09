import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import jpeg from 'jpeg-js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { listPictures } from './build-library.js';
import { checkPdf, cropPicture, cutPage, drawLayers, findImages, imagesOfPage, loadPositions, picturesFromPositions, pixelRect, sha256, shrink } from './pdf-pictures.js';
import { METHOD_VERSION } from './regrid.js';
import { SETS } from './sets.js';
import { measurementsFile, positionsFile } from './write-stored-data.js';

// Test images are { width, height, data } with RGBA bytes, as jpeg-js uses.
function solid(width, height, [r, g, b]) {
  const data = Buffer.alloc(width * height * 4);
  for (let i = 0; i < data.length; i += 4) data.set([r, g, b, 255], i);
  return { width, height, data };
}

function pixel(image, x, y) {
  return [...image.data.subarray((y * image.width + x) * 4, (y * image.width + x) * 4 + 3)];
}

// A minimal PDF with the given streams, laid out as set PDFs store their pages.
function pdfWith(streams) {
  const parts = [Buffer.from('%PDF-1.6\n')];
  streams.forEach(({ dictionary, bytes }, index) => {
    parts.push(Buffer.from(`${index + 1} 0 obj<<${dictionary}>>stream\n`), bytes, Buffer.from('\nendstream\nendobj\n'));
  });
  parts.push(Buffer.from('%%EOF\n'));
  return Buffer.concat(parts);
}

// A PDF with one page of 100 x 200 points that draws one image on its middle.
function layeredPdf() {
  const content = 'q 50 0 0 50 25 100 cm /Im1 Do Q';
  return Buffer.from([
    '%PDF-1.4',
    '1 0 obj <</Type/Catalog/Pages 2 0 R>> endobj',
    '2 0 obj <</Type/Pages/Kids[3 0 R]/Count 1/MediaBox[0 0 100 200]>> endobj',
    '3 0 obj <</Type/Page/Parent 2 0 R/Resources<</XObject<</Im1 5 0 R>>>>/Contents 4 0 R>> endobj',
    `4 0 obj <</Length ${content.length}>> stream\n${content}\nendstream endobj`,
    '5 0 obj <</Type/XObject/Subtype/Image/Width 1/Height 1/BitsPerComponent 8/ColorSpace/DeviceRGB/Filter/DCTDecode/Length 4>> stream\njpeg\nendstream endobj',
    '%%EOF'
  ].join('\n'), 'latin1');
}

const imageStream = (bytes) => ({ dictionary: `/BitsPerComponent 8/ColorSpace/DeviceRGB/Filter/DCTDecode/Height 10/Length ${bytes.length}/Subtype/Image/Type/XObject/Width 10`, bytes });

let root;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'dblocks-pictures-'));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('findImages', () => {
  it('returns the image streams with their hashes, with direct or indirect lengths, and skips other streams', () => {
    const first = Buffer.from('jpeg one with >> and endstream inside');
    const second = Buffer.from('jpeg two');
    const mask = Buffer.from('flate');
    const indirect = Buffer.from('indirect');
    const pdf = pdfWith([
      imageStream(first),
      { dictionary: '/Filter/FlateDecode/Length 5/Subtype/Image', bytes: mask },
      { dictionary: '/Length 4', bytes: Buffer.from('page') },
      { dictionary: '/Filter/DCTDecode/Length 9 0 R/Subtype/Image', bytes: indirect },
      { dictionary: '/Filter/DCTDecode/Length 99 0 R/Subtype/Image', bytes: Buffer.from('no length object') },
      imageStream(second)
    ]);
    const withLength = Buffer.concat([pdf, Buffer.from('9 0 obj 8 endobj\n')]);
    expect(findImages(withLength)).toEqual([
      { sha256: sha256(first), bytes: first },
      { sha256: sha256(mask), bytes: mask },
      { sha256: sha256(indirect), bytes: indirect },
      { sha256: sha256(second), bytes: second }
    ]);
  });

  it('skips a stream whose length runs past the end of the file', () => {
    const pdf = Buffer.from('1 0 obj<</Filter/DCTDecode/Length 999/Subtype/Image>>stream\nshort');
    expect(findImages(pdf)).toEqual([]);
  });
});

describe('drawLayers', () => {
  const red = Buffer.from(jpeg.encode(solid(4, 4, [255, 0, 0]), 100).data);
  // A 2x1 image: green on the left, blue on the right.
  const twoTone = solid(2, 1, [0, 255, 0]);
  twoTone.data.set([0, 0, 255], 4);
  const twoToneJpeg = Buffer.from(jpeg.encode(twoTone, 100).data);
  // A 2x2 mask: opaque on the left column, half on the top right, clear on the bottom right.
  const mask = Buffer.from([255, 128, 255, 0]);
  const images = new Map([['red', red], ['two', twoToneJpeg], ['mask', deflateSync(mask)]]);
  const near = (actual, expected) => actual.forEach((value, index) => expect(Math.abs(value - expected[index])).toBeLessThan(12));

  it('draws on white, scales each layer into its rect and blends it with its mask', () => {
    const page = drawLayers({
      width: 10,
      height: 10,
      layers: [
        { image: 'red', rect: [0, 0, 0.5, 0.5], flipX: false, flipY: false },
        { image: 'red', rect: [0.5, 0.5, 0.4, 0.4], flipX: false, flipY: false, mask: { image: 'mask', width: 2, height: 2 } }
      ]
    }, images);
    near(pixel(page, 2, 2), [255, 0, 0]);
    expect(pixel(page, 7, 2)).toEqual([255, 255, 255]);
    near(pixel(page, 5, 5), [255, 0, 0]); // the opaque column
    near(pixel(page, 8, 5), [255, 127, 127]); // half covered
    expect(pixel(page, 8, 8)).toEqual([255, 255, 255]); // clear
    expect(pixel(page, 9, 9)).toEqual([255, 255, 255]); // outside the rect
  });

  it('flips a layer', () => {
    const plain = drawLayers({ width: 2, height: 1, layers: [{ image: 'two', rect: [0, 0, 1, 1], flipX: false, flipY: false }] }, images);
    const flipped = drawLayers({ width: 2, height: 1, layers: [{ image: 'two', rect: [0, 0, 1, 1], flipX: true, flipY: false }] }, images);
    expect(pixel(plain, 0, 0)[1]).toBeGreaterThan(200);
    expect(pixel(flipped, 0, 0)[2]).toBeGreaterThan(200);
  });

  it('throws for a mask that is shorter than its size', () => {
    expect(() => drawLayers({ width: 2, height: 2, layers: [{ image: 'red', rect: [0, 0, 1, 1], mask: { image: 'mask', width: 3, height: 3 } }] }, images)).toThrow(/shorter/);
  });
});

describe('imagesOfPage', () => {
  it('lists the page image, or each layer image and mask, or null', () => {
    expect(imagesOfPage({ page: 1, image: 'a' })).toEqual(['a']);
    expect(imagesOfPage({ page: 1, image: null, layers: [{ image: 'b', mask: { image: 'c' } }, { image: 'd' }] })).toEqual(['b', 'c', 'd']);
    expect(imagesOfPage({ page: 1, image: null })).toBeNull();
    expect(imagesOfPage(undefined)).toBeNull();
  });
});

describe('pixelRect', () => {
  it('rounds outward and stays on the page', () => {
    const page = { width: 100, height: 200 };
    expect(pixelRect([0.105, 0.101, 0.2, 0.1], page)).toEqual({ left: 10, top: 20, right: 31, bottom: 41 });
    expect(pixelRect([-0.1, 0.9, 1.5, 0.5], page)).toEqual({ left: 0, top: 180, right: 100, bottom: 200 });
  });
});

describe('cropPicture', () => {
  it('cuts out the crop and covers each hidden box with its sample color', () => {
    const page = solid(10, 10, [200, 200, 200]);
    page.data.set([10, 20, 30], (0 * 10 + 9) * 4); // the sample point at (9, 0)
    page.data.set([255, 0, 0], (5 * 10 + 5) * 4); // a model pixel at (5, 5)
    const picture = cropPicture(page, {
      crop: [0.2, 0.2, 0.6, 0.6],
      // The box reaches past the crop's left edge; only its part inside the crop is filled.
      hide: [{ box: [0, 0.7, 0.4, 0.1], sample: [0.9, 0] }]
    });
    expect([picture.width, picture.height]).toEqual([6, 6]);
    expect(pixel(picture, 3, 3)).toEqual([255, 0, 0]);
    expect(pixel(picture, 0, 5)).toEqual([10, 20, 30]);
    expect(pixel(picture, 1, 5)).toEqual([10, 20, 30]);
    expect(pixel(picture, 2, 5)).toEqual([200, 200, 200]);
    expect(pixel(picture, 0, 4)).toEqual([200, 200, 200]);
    // The page is not changed.
    expect(pixel(page, 2, 7)).toEqual([200, 200, 200]);
  });

  it('works without hidden boxes', () => {
    expect(cropPicture(solid(4, 4, [1, 2, 3]), { crop: [0, 0, 0.5, 0.5] })).toMatchObject({ width: 2, height: 2 });
  });
});

describe('shrink', () => {
  it('keeps an image that already fits', () => {
    const image = solid(4, 2, [1, 2, 3]);
    expect(shrink(image, 4)).toBe(image);
  });

  it('shrinks the longest side to the limit and averages the pixels it covers', () => {
    const image = solid(4, 2, [0, 0, 0]);
    image.data.set([200, 100, 50], 0); // (0, 0)
    image.data.set([0, 100, 250], 4); // (1, 0)
    const small = shrink(image, 2);
    expect([small.width, small.height]).toEqual([2, 1]);
    expect(pixel(small, 0, 0)).toEqual([50, 50, 75]);
    expect(pixel(small, 1, 0)).toEqual([0, 0, 0]);
  });
});

describe('picturesFromPositions', () => {
  const page = solid(40, 20, [220, 220, 220]);
  const pageJpeg = Buffer.from(jpeg.encode(page, 90).data);
  const coverJpeg = Buffer.from(jpeg.encode(solid(8, 8, [0, 0, 0]), 90).data);
  let pdfPath;
  let positions;

  beforeEach(() => {
    const pdf = pdfWith([imageStream(coverJpeg), imageStream(pageJpeg)]);
    pdfPath = join(root, 'Set.pdf');
    writeFileSync(pdfPath, pdf);
    positions = {
      set: 'TS',
      pdf: { name: 'Set.pdf', bytes: pdf.length, sha256: sha256(pdf) },
      pages: [
        { page: 1, image: sha256(coverJpeg) },
        { page: 2, image: sha256(pageJpeg) }
      ],
      pictures: [
        { number: '001', caption: 'Ground', section: 'BASIC', page: 2, file: '001.jpg', crop: [0, 0, 0.5, 1], hide: [] },
        { number: '001', caption: 'Ground B', section: 'BASIC', page: 2, file: '001-2.jpg', crop: [0.5, 0, 0.5, 0.5], hide: [] }
      ]
    };
  });

  it('refuses without positions', () => {
    expect(picturesFromPositions(null, pdfPath, join(root, 'out'))).toEqual({ ok: false, reason: 'no stored picture positions' });
  });

  it('refuses a different PDF and writes nothing', () => {
    positions.pdf.sha256 = 'other';
    expect(picturesFromPositions(positions, pdfPath, join(root, 'out'))).toMatchObject({ ok: false, reason: expect.stringMatching(/not the one/) });
    expect(() => readFileSync(join(root, 'out', 'thumbs.json'))).toThrow();
  });

  it('refuses when a page image is missing from the PDF', () => {
    positions.pages[1].image = 'missing';
    expect(picturesFromPositions(positions, pdfPath, join(root, 'out'))).toEqual({ ok: false, reason: 'the PDF has no stored image for page 2' });
  });

  it('checkPdf gives the images by hash for a matching PDF', () => {
    const check = checkPdf(positions, readFileSync(pdfPath));
    expect(check.ok).toBe(true);
    expect(check.images.get(sha256(pageJpeg))).toEqual(pageJpeg);
  });

  it('cutPage cuts only the pictures on that page, and throws for a page without an image', () => {
    const out = join(root, 'page');
    const { images } = checkPdf(positions, readFileSync(pdfPath));
    expect(cutPage(positions, images, 2, out)).toBe(2);
    expect(cutPage(positions, images, 1, out)).toBe(0);
    expect(() => cutPage(positions, new Map(), 2, out)).toThrow(/no stored image for page 2/);
    // No temporary files are left behind.
    expect(readdirSync(out).sort()).toEqual(['001-2.jpg', '001.jpg']);
  });

  it('cuts a page drawn from layers, and refuses it when a layer image is missing', () => {
    const mask = Buffer.alloc(4, 255);
    const maskStream = { dictionary: `/BitsPerComponent 8/ColorSpace/DeviceGray/Filter/FlateDecode/Height 2/Length ${deflateSync(mask).length}/Subtype/Image/Width 2`, bytes: deflateSync(mask) };
    const pdf = pdfWith([imageStream(coverJpeg), imageStream(pageJpeg), maskStream]);
    writeFileSync(pdfPath, pdf);
    positions.pdf.sha256 = sha256(pdf);
    positions.pages[1] = {
      page: 2, image: null, width: 40, height: 20,
      layers: [{ image: sha256(pageJpeg), rect: [0, 0, 1, 1], flipX: false, flipY: false, mask: { image: sha256(deflateSync(mask)), width: 2, height: 2 } }]
    };
    const out = join(root, 'layers');
    expect(picturesFromPositions(positions, pdfPath, out)).toEqual({ ok: true, count: 2 });
    expect(jpeg.decode(readFileSync(join(out, '001.jpg')))).toMatchObject({ width: 20, height: 20 });
    positions.pages[1].layers[0].mask.image = 'missing';
    expect(picturesFromPositions(positions, pdfPath, out)).toEqual({ ok: false, reason: 'the PDF has no stored image for page 2' });
  });

  it('writes each picture and thumbs.json in the Swift tool format', () => {
    const out = join(root, 'out');
    expect(picturesFromPositions(positions, pdfPath, out)).toEqual({ ok: true, count: 2 });
    expect(JSON.parse(readFileSync(join(out, 'thumbs.json'), 'utf8'))).toEqual([
      { caption: 'Ground', file: '001.jpg', number: '001', page: 2, section: 'BASIC' },
      { caption: 'Ground B', file: '001-2.jpg', number: '001', page: 2, section: 'BASIC' }
    ]);
    const first = jpeg.decode(readFileSync(join(out, '001.jpg')));
    const second = jpeg.decode(readFileSync(join(out, '001-2.jpg')));
    expect([first.width, first.height, second.width, second.height]).toEqual([20, 20, 20, 10]);
  });
});

describe('listPictures', () => {
  it('lists pictures from matching positions for the server to cut, and sends the others to text recognition', () => {
    const ts = SETS.find((set) => set.code === 'TS');
    const lc = SETS.find((set) => set.code === 'LC');
    const pageJpeg = Buffer.from(jpeg.encode(solid(10, 10, [9, 9, 9]), 90).data);
    const pdf = pdfWith([imageStream(pageJpeg)]);
    const tsPdf = join(root, 'TS.pdf');
    const lcPdf = join(root, 'LC.pdf');
    writeFileSync(tsPdf, pdf);
    writeFileSync(lcPdf, pdf);
    const positionsDir = join(root, 'positions');
    mkdirSync(positionsDir);
    const tsPositions = {
      set: 'TS',
      pdf: { name: 'TS.pdf', bytes: pdf.length, sha256: sha256(pdf) },
      pages: [{ page: 1, image: sha256(pageJpeg) }],
      pictures: [{ number: '004', caption: 'Pipe', section: '', page: 1, file: '004.jpg', crop: [0, 0, 1, 1], hide: [] }]
    };
    writeFileSync(join(positionsDir, `${ts.slug}.json`), JSON.stringify(tsPositions));
    // LC's positions belong to another PDF.
    writeFileSync(join(positionsDir, `${lc.slug}.json`), JSON.stringify({ ...tsPositions, pdf: { sha256: 'other' } }));

    const library = join(root, 'library');
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const listed = listPictures(new Map([['TS', tsPdf], ['LC', lcPdf]]), library, { positionsDir });
    expect(listed.needVision).toEqual([lc]);
    expect(listed.toCut).toEqual([ts]);
    expect(listed.pictures).toEqual([{ caption: 'Pipe', file: `sets/${ts.slug}/images/004.jpg`, number: '004', page: 1, section: '', set: 'TS' }]);
    expect(listed.onDemand).toEqual({ [`sets/${ts.slug}/images/004.jpg`]: { pdfPath: tsPdf, positionsPath: join(positionsDir, `${ts.slug}.json`), page: 1 } });
    // Nothing is cut while listing.
    expect(() => readFileSync(join(library, 'sets', ts.slug, 'images', '004.jpg'))).toThrow();
    vi.restoreAllMocks();
  });

  it('keeps the pictures in an existing thumbs.json, unless forced', () => {
    const ts = SETS.find((set) => set.code === 'TS');
    const library = join(root, 'library');
    const imagesDir = join(library, 'sets', ts.slug, 'images');
    mkdirSync(imagesDir, { recursive: true });
    writeFileSync(join(imagesDir, 'thumbs.json'), JSON.stringify([{ caption: 'Old', file: '001.jpg', number: '001', page: 2, section: '' }]));
    writeFileSync(join(imagesDir, '001.jpg'), 'old picture');
    const pdfPath = join(root, 'TS.pdf');
    writeFileSync(pdfPath, 'not the stored PDF');
    vi.spyOn(console, 'log').mockImplementation(() => {});

    const kept = listPictures(new Map([['TS', pdfPath]]), library, { positionsDir: root });
    expect(kept).toMatchObject({ toCut: [], needVision: [], onDemand: {} });
    expect(kept.pictures).toEqual([{ caption: 'Old', file: `sets/${ts.slug}/images/001.jpg`, number: '001', page: 2, section: '', set: 'TS' }]);

    // Forced, the set has no matching positions, so it goes to text recognition and the old pictures stay until then.
    const forced = listPictures(new Map([['TS', pdfPath]]), library, { force: true, positionsDir: root });
    expect(forced).toMatchObject({ pictures: [], needVision: [ts] });
    vi.restoreAllMocks();
  });
});

describe('loadPositions and positionsFile', () => {
  it('returns null for a set without positions', () => {
    expect(loadPositions(SETS[0], root)).toBeNull();
  });

  it('adds the layers of a page with pictures and without a single image', () => {
    const pdfPath = join(root, 'Layers.pdf');
    writeFileSync(pdfPath, layeredPdf());
    const pictures = [{ number: '001', caption: 'Tree', section: '', page: 1, file: '001.jpg', crop: [0, 0, 1, 1], hide: [] }];
    const file = positionsFile(SETS[0], pdfPath, { pages: [{ page: 1, image: null, width: 400, height: 800 }, { page: 2, image: null, width: 400, height: 800 }], pictures });
    expect(file.pages).toEqual([
      { page: 1, image: null, width: 400, height: 800, layers: [{ image: sha256(Buffer.from('jpeg')), rect: [0.25, 0.25, 0.5, 0.25], flipX: false, flipY: false }] },
      { page: 2, image: null }
    ]);
    // Without the page size, as an older Swift tool wrote it, the page gets no layers.
    expect(positionsFile(SETS[0], pdfPath, { pages: [{ page: 1, image: null }], pictures }).pages).toEqual([{ page: 1, image: null }]);
    // A page that pageLayers cannot read gets no layers either.
    writeFileSync(pdfPath, 'not a PDF');
    expect(positionsFile(SETS[0], pdfPath, { pages: [{ page: 1, image: null, width: 400, height: 800 }], pictures }).pages).toEqual([{ page: 1, image: null }]);
  });

  it('names the PDF with its size and hash', () => {
    const pdfPath = join(root, 'MT2 PDF.pdf');
    writeFileSync(pdfPath, 'pdf bytes');
    const file = positionsFile(SETS[0], pdfPath, { pages: [{ page: 1, image: null }], pictures: [] });
    expect(file).toEqual({
      set: SETS[0].code,
      pdf: { name: 'MT2 PDF.pdf', bytes: 9, sha256: sha256(Buffer.from('pdf bytes')) },
      pages: [{ page: 1, image: null }],
      pictures: []
    });
  });
});

describe('measurementsFile', () => {
  it('keeps the classic grid result', () => {
    const classic = { ok: false, reason: 'too thin' };
    const result = measurementsFile([{ fileName: 'CD-001.stl', bytes: 1, mtimeMs: 1, hash: 'h', triangles: 1, size: [1, 1, 1], classic }]);
    expect(result.files['CD-001.stl'][0].classic).toEqual(classic);
  });

  it('groups files by name, stores copies once, and records the conversion method', () => {
    const file = (fileName, bytes, hash) => ({ path: `/Users/someone/${fileName}`, fileName, bytes, mtimeMs: 1, hash, triangles: 2, size: [1, 2, 3] });
    const result = measurementsFile([file('B.stl', 10, 'b'), file('A.stl', 20, 'a2'), file('A.stl', 10, 'a1'), file('A.stl', 10, 'a1')]);
    expect(result.classicMethod).toBe(METHOD_VERSION);
    expect(Object.keys(result.files)).toEqual(['A.stl', 'B.stl']);
    expect(result.files['A.stl'].map((entry) => entry.hash)).toEqual(['a1', 'a2']);
    // The local path is not stored.
    expect(result.files['A.stl'][0]).toEqual({ bytes: 10, mtimeMs: 1, hash: 'a1', triangles: 2, size: [1, 2, 3] });
    expect(JSON.stringify(result)).not.toMatch(/someone/);
  });
});
