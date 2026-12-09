import { createHash } from 'node:crypto';
import { deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { drawnImages, imageStreams, multiply, pageLayers, pages, parseObject, PdfOperator, PdfRef, PdfString, readPdf, resolve, streamBytes } from './pdf-reader.js';

const sha256 = (text) => createHash('sha256').update(Buffer.from(text, 'latin1')).digest('hex');

// Builds a PDF from object bodies. An object { dictionary, stream } becomes a stream object.
function pdfFrom(objects) {
  const lines = ['%PDF-1.4'];
  for (const [number, body] of Object.entries(objects)) {
    if (typeof body === 'string') lines.push(`${number} 0 obj ${body} endobj`);
    else lines.push(`${number} 0 obj <<${body.dictionary}/Length ${Buffer.from(body.stream, 'latin1').length}>> stream\n${body.stream}\nendstream endobj`);
  }
  lines.push('%%EOF');
  return Buffer.from(lines.join('\n'), 'latin1');
}

const JPEG = '/Type/XObject/Subtype/Image/Width 4/Height 2/BitsPerComponent 8/ColorSpace/DeviceRGB/Filter/DCTDecode';
const MASK = '/Type/XObject/Subtype/Image/Width 4/Height 2/BitsPerComponent 8/ColorSpace/DeviceGray/Filter/FlateDecode';

// A PDF with a page of 100 x 200 points, with `content` as its content stream
// and `xObjects` as its XObject resources. Objects 10 to 12 are images.
function pagePdf(content, { xObjects = '/Bg 10 0 R/Im1 11 0 R', extra = {}, contentFilter = null } = {}) {
  const stream = contentFilter === 'flate' ? deflateSync(Buffer.from(content, 'latin1')).toString('latin1') : content;
  return pdfFrom({
    1: '<</Type/Catalog/Pages 2 0 R>>',
    2: '<</Type/Pages/Kids[3 0 R]/Count 1/MediaBox[0 0 100 200]/Resources 6 0 R>>',
    3: '<</Type/Page/Parent 2 0 R/Contents 4 0 R>>',
    4: { dictionary: contentFilter === 'flate' ? '/Filter/FlateDecode' : contentFilter ? `/Filter${contentFilter}` : '', stream },
    6: `<</XObject<<${xObjects}>>>>`,
    10: { dictionary: JPEG, stream: 'background' },
    11: { dictionary: `${JPEG}/SMask 12 0 R`, stream: 'model' },
    12: { dictionary: MASK, stream: 'mask bytes' },
    ...extra
  });
}

describe('parseObject', () => {
  const parse = (text, options) => parseObject(text, 0, options).value;

  it('reads numbers, names, booleans and null', () => {
    expect(parse('  -12.5 ')).toBe(-12.5);
    expect(parse('.5')).toBe(0.5);
    expect(parse('/Type')).toBe('/Type');
    expect(parse('/A#20B')).toBe('/A B');
    expect(parse('true')).toBe(true);
    expect(parse('false')).toBe(false);
    expect(parse('null')).toBeNull();
  });

  it('reads references, and a number pair without R as numbers', () => {
    expect(parse('12 0 R')).toEqual(new PdfRef(12));
    // In a content stream, "RG" after two numbers is an operator, not a reference.
    expect(parse('[12 0 RG]', { operators: true })).toEqual([12, 0, new PdfOperator('RG')]);
    expect(parse('[1 0 2 0 R]')).toEqual([1, 0, new PdfRef(2)]);
  });

  it('reads literal strings with escapes and nested parentheses, and hex strings', () => {
    expect(parse('(a (b) \\) \\n \\101 \\\nc)')).toEqual(new PdfString('a (b) ) \n A c'));
    expect(parse('<41 42 4>')).toEqual(new PdfString('AB@'));
  });

  it('reads arrays and dictionaries, with comments between values', () => {
    const value = parse('<</Kids [1 0 R 2 0 R] % a comment\n /Box [0 0 595 842] /Inner <</A (x)>> >>');
    expect(value).toEqual(new Map([['Kids', [new PdfRef(1), new PdfRef(2)]], ['Box', [0, 0, 595, 842]], ['Inner', new Map([['A', new PdfString('x')]])]]));
  });

  it('reads operators only when asked', () => {
    expect(parse('cm', { operators: true })).toEqual(new PdfOperator('cm'));
    expect(() => parse('cm')).toThrow(/Unexpected keyword/);
  });

  it('throws on text that is not a value', () => {
    expect(() => parse('')).toThrow(/end of data/);
    expect(() => parse(')')).toThrow(/Unexpected character/);
    expect(() => parse('(open')).toThrow(/Unterminated/);
    expect(() => parse('<41')).toThrow(/Unterminated/);
    expect(() => parse('<<(key) 1>>')).toThrow(/not a name/);
  });
});

describe('readPdf', () => {
  it('indexes objects and streams, with direct and indirect lengths', () => {
    const pdf = Buffer.from('1 0 obj <</Length 5>> stream\nhello\nendstream endobj\n2 0 obj <</Length 3 0 R>> stream\nworld!\nendstream endobj\n3 0 obj 6 endobj', 'latin1');
    const reader = readPdf(pdf);
    expect(streamBytes(reader, 1).toString()).toBe('hello');
    expect(streamBytes(reader, 2).toString()).toBe('world!');
    expect(streamBytes(reader, 3)).toBeNull();
    expect(streamBytes(reader, 9)).toBeNull();
    expect(resolve(reader, new PdfRef(3))).toBe(6);
    expect(resolve(reader, new PdfRef(9))).toBeNull();
    expect(resolve(reader, 4)).toBe(4);
  });

  it('lets a later object replace an earlier one, and skips objects that do not parse', () => {
    const reader = readPdf(Buffer.from('1 0 obj (old) endobj 2 0 obj ) endobj 1 0 obj (new) endobj', 'latin1'));
    expect(resolve(reader, new PdfRef(1))).toEqual(new PdfString('new'));
    expect(reader.objects.has(2)).toBe(false);
  });

  it('gives no stream bytes when the length is missing or runs past the end', () => {
    const reader = readPdf(Buffer.from('1 0 obj <</Length 2 0 R>> stream\nabc\nendstream endobj 3 0 obj <</Length 99>> stream\nabc', 'latin1'));
    expect(streamBytes(reader, 1)).toBeNull();
    expect(streamBytes(reader, 3)).toBeNull();
  });
});

describe('imageStreams', () => {
  it('lists every image stream with its hash and filter', () => {
    const images = imageStreams(readPdf(pagePdf('')));
    expect(images.map(({ number, sha256: hash, filter }) => ({ number, hash, filter }))).toEqual([
      { number: 10, hash: sha256('background'), filter: '/DCTDecode' },
      { number: 11, hash: sha256('model'), filter: '/DCTDecode' },
      { number: 12, hash: sha256('mask bytes'), filter: '/FlateDecode' }
    ]);
  });
});

describe('pages', () => {
  it('lists the pages in order through nested page trees, with inherited values', () => {
    const reader = readPdf(pdfFrom({
      1: '<</Type/Catalog/Pages 2 0 R>>',
      2: '<</Type/Pages/Kids[4 0 R 3 0 R]/MediaBox[0 0 10 20]/Resources<</A 1>>>>',
      3: '<</Type/Page/Parent 2 0 R/Name(last)>>',
      4: '<</Type/Pages/Kids[5 0 R]/MediaBox[0 0 30 40]>>',
      5: '<</Type/Page/Parent 4 0 R/Name(first)/Resources<</B 2>>>>'
    }));
    expect(pages(reader).map((page) => [page.dictionary.get('Name').text, page.inherited.MediaBox, [...page.inherited.Resources.keys()]])).toEqual([
      ['first', [0, 0, 30, 40], ['B']],
      ['last', [0, 0, 10, 20], ['A']]
    ]);
  });

  it('gives no pages without a catalog', () => {
    expect(pages(readPdf(Buffer.from('1 0 obj <</Type/Page>> endobj')))).toEqual([]);
  });
});

describe('drawnImages and multiply', () => {
  it('applies cm inside q and Q, and skips other operators and text', () => {
    const content = '0.5 0 0 0.5 0 0 cm q 10 0 0 20 4 6 cm /Im1 Do Q BT /F1 12 Tf (q Q cm) Tj ET [1 2] 0 d q /Im2 Do Q';
    expect(drawnImages(content)).toEqual([
      { name: 'Im1', matrix: [5, 0, 0, 10, 2, 3] },
      { name: 'Im2', matrix: [0.5, 0, 0, 0.5, 0, 0] }
    ]);
  });

  it('refuses an inline image', () => {
    expect(drawnImages('BI /W 1 /H 1 ID x EI')).toBeNull();
  });

  it('multiplies the first matrix, then the second', () => {
    expect(multiply([2, 0, 0, 2, 1, 1], [1, 0, 0, -1, 0, 10])).toEqual([2, 0, 0, -2, 1, 9]);
  });
});

describe('pageLayers', () => {
  const draws = 'q 100 0 0 200 0 0 cm /Bg Do Q q 50 0 0 -40 10 150 cm /Im1 Do Q';

  it('lists each image with its rect from the top left, its flips and its mask', () => {
    expect(pageLayers(readPdf(pagePdf(draws, { contentFilter: 'flate' })), 1)).toEqual([
      { image: sha256('background'), rect: [0, 0, 1, 1], flipX: false, flipY: false },
      { image: sha256('model'), rect: [0.1, 0.25, 0.5, 0.2], flipX: false, flipY: true, mask: { image: sha256('mask bytes'), width: 4, height: 2 } }
    ]);
  });

  it('marks an image drawn from right to left as flipped', () => {
    expect(pageLayers(readPdf(pagePdf('q -100 0 0 200 100 0 cm /Bg Do Q')), 1)[0]).toMatchObject({ rect: [0, 0, 1, 1], flipX: true, flipY: false });
  });

  it('gives null for a page it cannot draw again', () => {
    const cases = {
      'a page number past the end': [pagePdf(draws), 2],
      'a rotated image': [pagePdf('q 0 100 -200 0 100 0 cm /Bg Do Q'), 1],
      'a form': [pagePdf('/Fm Do', { xObjects: '/Fm 13 0 R', extra: { 13: { dictionary: '/Type/XObject/Subtype/Form', stream: '' } } }), 1],
      'an image that is not a JPEG': [pagePdf('/Im Do', { xObjects: '/Im 12 0 R' }), 1],
      'a mask that is not plain gray': [pagePdf('/Im1 Do', { extra: { 12: { dictionary: `${MASK}/Matte[0 0 0]`, stream: 'mask' } } }), 1],
      'a missing image': [pagePdf('/Nope Do'), 1],
      'an inline image': [pagePdf('BI /W 1 ID x EI'), 1],
      'a content stream with another filter': [pagePdf(draws, { contentFilter: '/LZWDecode' }), 1]
    };
    for (const [name, [pdf, page]] of Object.entries(cases)) expect(pageLayers(readPdf(pdf), page), name).toBeNull();
  });
});
