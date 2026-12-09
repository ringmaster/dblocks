// Reads the parts of a set PDF that the picture cutting needs, without rendering it:
// the image streams, and where each page draws its images.
//
// Most set PDFs store each page as one JPEG image (see pdf-pictures.js). Some,
// such as Maxi Jungle, draw each page from several images instead: a background
// JPEG, then one JPEG per model with a grayscale soft mask for its transparency.
// pageLayers lists those images so pdf-pictures.js can draw the page again.
//
// The reader finds objects by scanning the file for "N G obj", the same way for
// every PDF, so it does not need the cross-reference table. It does not read
// objects inside object streams. A page whose objects are in an object stream
// has no layers, and its pictures need text recognition, as before.
//
// Values from parseObject:
//   number      a JS number
//   name        a JS string that starts with "/", such as "/Type"
//   string      a PdfString with the bytes as a latin1 string
//   array       a JS array
//   dictionary  a Map from the key without its "/" to the value
//   reference   a PdfRef with the object number
//   true, false and null as JS values

import { createHash } from 'node:crypto';
import { inflateSync } from 'node:zlib';

export class PdfRef {
  constructor(number) {
    this.number = number;
  }
}

export class PdfString {
  constructor(text) {
    this.text = text;
  }
}

// An operator in a content stream, such as "cm" or "Do".
export class PdfOperator {
  constructor(name) {
    this.name = name;
  }
}

const WHITESPACE = new Set([' ', '\t', '\n', '\r', '\f', '\0']);
const DELIMITERS = new Set(['(', ')', '<', '>', '[', ']', '{', '}', '/', '%']);

function skipSpace(text, pos) {
  while (pos < text.length) {
    if (WHITESPACE.has(text[pos])) pos++;
    else if (text[pos] === '%') {
      while (pos < text.length && text[pos] !== '\n' && text[pos] !== '\r') pos++;
    } else break;
  }
  return pos;
}

// Reads the regular characters from `pos`: a number, a keyword or the rest of a name.
function readWord(text, pos) {
  let end = pos;
  while (end < text.length && !WHITESPACE.has(text[end]) && !DELIMITERS.has(text[end])) end++;
  return text.slice(pos, end);
}

const ESCAPES = { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', '(': '(', ')': ')', '\\': '\\' };

function readLiteralString(text, pos) {
  let depth = 1;
  let value = '';
  pos++;
  while (pos < text.length) {
    const char = text[pos];
    if (char === '\\') {
      const next = text[pos + 1];
      if (next in ESCAPES) {
        value += ESCAPES[next];
        pos += 2;
      } else if (next >= '0' && next <= '7') {
        const octal = text.slice(pos + 1, pos + 4).match(/^[0-7]{1,3}/)[0];
        value += String.fromCharCode(parseInt(octal, 8) & 0xff);
        pos += 1 + octal.length;
      } else if (next === '\r' || next === '\n') {
        pos += next === '\r' && text[pos + 2] === '\n' ? 3 : 2;
      } else {
        pos += 1;
      }
      continue;
    }
    if (char === '(') depth++;
    if (char === ')' && --depth === 0) return { value: new PdfString(value), end: pos + 1 };
    value += char;
    pos++;
  }
  throw new Error('Unterminated string');
}

function readHexString(text, pos) {
  const end = text.indexOf('>', pos);
  if (end < 0) throw new Error('Unterminated hex string');
  let hex = text.slice(pos + 1, end).replace(/\s+/g, '');
  if (hex.length % 2) hex += '0';
  return { value: new PdfString(Buffer.from(hex, 'hex').toString('latin1')), end: end + 1 };
}

// Parses one value at `pos`. With `operators`, a keyword that is not true, false,
// null or R becomes a PdfOperator, as in a content stream; without it, it is an error.
// Returns { value, end }, or throws when the text is not a value.
export function parseObject(text, pos, { operators = false } = {}) {
  pos = skipSpace(text, pos);
  const char = text[pos];
  if (char === undefined) throw new Error('Unexpected end of data');
  if (char === '/') {
    const word = readWord(text, pos + 1);
    return { value: '/' + word.replace(/#([0-9a-fA-F]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16))), end: pos + 1 + word.length };
  }
  if (char === '(') return readLiteralString(text, pos);
  if (char === '<' && text[pos + 1] === '<') {
    const dictionary = new Map();
    pos += 2;
    for (;;) {
      pos = skipSpace(text, pos);
      if (text[pos] === '>' && text[pos + 1] === '>') return { value: dictionary, end: pos + 2 };
      const key = parseObject(text, pos);
      if (typeof key.value !== 'string' || !key.value.startsWith('/')) throw new Error('Dictionary key is not a name');
      const entry = parseObject(text, key.end, { operators });
      dictionary.set(key.value.slice(1), entry.value);
      pos = entry.end;
    }
  }
  if (char === '<') return readHexString(text, pos);
  if (char === '[') {
    const array = [];
    pos++;
    for (;;) {
      pos = skipSpace(text, pos);
      if (text[pos] === ']') return { value: array, end: pos + 1 };
      const item = parseObject(text, pos, { operators });
      array.push(item.value);
      pos = item.end;
    }
  }
  const word = readWord(text, pos);
  if (word === '') throw new Error(`Unexpected character ${JSON.stringify(char)}`);
  const end = pos + word.length;
  if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(word)) {
    // "N G R" is a reference.
    const reference = text.slice(end).match(/^\s+(\d+)\s+R(?![^\s()<>[\]{}/%])/);
    if (/^\d+$/.test(word) && reference) return { value: new PdfRef(Number(word)), end: end + reference[0].length };
    return { value: Number(word), end };
  }
  if (word === 'true') return { value: true, end };
  if (word === 'false') return { value: false, end };
  if (word === 'null') return { value: null, end };
  if (operators) return { value: new PdfOperator(word), end };
  throw new Error(`Unexpected keyword ${word}`);
}

// Indexes the objects of a PDF. Returns a reader for the other functions here.
// A later object with the same number replaces an earlier one, as in an
// updated PDF. An object that does not parse is skipped.
export function readPdf(pdf) {
  const text = pdf.toString('latin1');
  const objects = new Map();
  const header = /(?<![0-9])(\d+)\s+\d+\s+obj\b/g;
  let match;
  while ((match = header.exec(text))) {
    let parsed;
    try {
      parsed = parseObject(text, match.index + match[0].length);
    } catch {
      continue;
    }
    const object = { value: parsed.value };
    header.lastIndex = parsed.end;
    const stream = text.slice(parsed.end, parsed.end + 20).match(/^\s*stream\r?\n/);
    if (stream && parsed.value instanceof Map) {
      object.streamStart = parsed.end + stream[0].length;
      const length = parsed.value.get('Length');
      if (typeof length === 'number') {
        object.streamLength = length;
        header.lastIndex = object.streamStart + length;
      } else {
        // The length is another object, which may come later. Scanning resumes
        // after the stream, and the length is looked up once every object is known.
        object.lengthRef = length;
        const end = text.indexOf('endstream', object.streamStart);
        header.lastIndex = end < 0 ? text.length : end;
      }
    }
    objects.set(Number(match[1]), object);
  }
  for (const object of objects.values()) {
    if (object.lengthRef instanceof PdfRef) {
      const length = objects.get(object.lengthRef.number)?.value;
      if (typeof length === 'number') object.streamLength = length;
    }
  }
  return { pdf, objects };
}

// The value of a reference, or the value itself when it is not a reference.
export function resolve(reader, value) {
  return value instanceof PdfRef ? (reader.objects.get(value.number)?.value ?? null) : value;
}

// The raw bytes of an object's stream, or null when it has none or its length
// runs past the end of the file.
export function streamBytes(reader, number) {
  const object = reader.objects.get(number);
  if (!object || object.streamStart === undefined || object.streamLength === undefined) return null;
  const end = object.streamStart + object.streamLength;
  return end > reader.pdf.length ? null : reader.pdf.subarray(object.streamStart, end);
}

function sha256(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

// Every image stream in the PDF: { number, sha256, bytes, filter }, where `bytes`
// is the stream as stored and `filter` is its one filter name, such as "/DCTDecode", or null.
export function imageStreams(reader) {
  const images = [];
  for (const [number, object] of reader.objects) {
    if (!(object.value instanceof Map) || object.value.get('Subtype') !== '/Image') continue;
    const bytes = streamBytes(reader, number);
    if (!bytes) continue;
    const filter = object.value.get('Filter');
    images.push({ number, sha256: sha256(bytes), bytes, filter: typeof filter === 'string' ? filter : null });
  }
  return images;
}

// The page objects in page order, each as { dictionary, inherited }, where
// `inherited` holds the Resources and MediaBox from the page or its parents.
// Returns [] when the page tree cannot be read, for example when it is in an object stream.
export function pages(reader) {
  const catalog = [...reader.objects.values()].reverse().find((object) => object.value instanceof Map && object.value.get('Type') === '/Catalog');
  const result = [];
  const visit = (node, inherited, depth) => {
    if (!(node instanceof Map) || depth > 50) return;
    const own = { ...inherited };
    for (const key of ['Resources', 'MediaBox']) if (node.has(key)) own[key] = resolve(reader, node.get(key));
    if (node.get('Type') === '/Pages') {
      for (const kid of resolve(reader, node.get('Kids')) ?? []) visit(resolve(reader, kid), own, depth + 1);
    } else if (node.get('Type') === '/Page') {
      result.push({ dictionary: node, inherited: own });
    }
  };
  if (catalog) visit(resolve(reader, catalog.value.get('Pages')), {}, 0);
  return result;
}

// The decoded content stream of a page, or null when a stream uses a filter
// other than FlateDecode.
function pageContent(reader, page) {
  const contents = page.dictionary.get('Contents');
  const refs = Array.isArray(contents) ? contents : [contents];
  const parts = [];
  for (const ref of refs) {
    if (!(ref instanceof PdfRef)) return null;
    const dictionary = resolve(reader, ref);
    const bytes = streamBytes(reader, ref.number);
    if (!(dictionary instanceof Map) || !bytes) return null;
    const filter = dictionary.get('Filter');
    if (filter === undefined) parts.push(bytes.toString('latin1'));
    else if (filter === '/FlateDecode' && !dictionary.has('DecodeParms')) parts.push(inflateSync(bytes).toString('latin1'));
    else return null;
  }
  return parts.join('\n');
}

// Multiplies two PDF matrices [a b c d e f]: first `m`, then `n`.
export function multiply(m, n) {
  return [
    m[0] * n[0] + m[1] * n[2],
    m[0] * n[1] + m[1] * n[3],
    m[2] * n[0] + m[3] * n[2],
    m[2] * n[1] + m[3] * n[3],
    m[4] * n[0] + m[5] * n[2] + n[4],
    m[4] * n[1] + m[5] * n[3] + n[5]
  ];
}

// Each image that a content stream draws, in order, as { name, matrix }, where
// `matrix` maps the image's unit square to the page. Follows q, Q and cm.
// Returns null for content that this reader cannot follow: an inline image.
export function drawnImages(content) {
  const drawn = [];
  const stack = [];
  let matrix = [1, 0, 0, 1, 0, 0];
  let operands = [];
  let pos = 0;
  for (;;) {
    pos = skipSpace(content, pos);
    if (pos >= content.length) return drawn;
    const { value, end } = parseObject(content, pos, { operators: true });
    pos = end;
    if (!(value instanceof PdfOperator)) {
      operands.push(value);
      continue;
    }
    if (value.name === 'q') stack.push(matrix);
    else if (value.name === 'Q') matrix = stack.pop() ?? matrix;
    else if (value.name === 'cm' && operands.length === 6 && operands.every((operand) => typeof operand === 'number')) matrix = multiply(operands, matrix);
    else if (value.name === 'Do' && typeof operands[0] === 'string') drawn.push({ name: operands[0].slice(1), matrix });
    else if (value.name === 'BI') return null;
    operands = [];
  }
}

// Whether an image can be drawn from the stored bytes: one JPEG in RGB or gray.
function isPlainJpeg(dictionary) {
  return dictionary.get('Filter') === '/DCTDecode' && ['/DeviceRGB', '/DeviceGray'].includes(dictionary.get('ColorSpace'))
    && !dictionary.get('ImageMask') && !dictionary.has('Decode') && !dictionary.has('Mask');
}

// Whether a soft mask can be read: 8-bit gray, compressed with FlateDecode alone.
function isPlainMask(dictionary) {
  return dictionary instanceof Map && dictionary.get('Filter') === '/FlateDecode' && !dictionary.has('DecodeParms')
    && dictionary.get('ColorSpace') === '/DeviceGray' && dictionary.get('BitsPerComponent') === 8
    && !dictionary.has('Decode') && !dictionary.has('Matte');
}

const round = (value) => Math.round(value * 1_000_000) / 1_000_000;

// The images that page `pageNumber` (from 1) draws, in drawing order, for
// pdf-pictures.js to draw the page again. Each layer is
//   { image, rect: [x, y, width, height], flipX, flipY, mask? }
// where `image` is the SHA-256 of the JPEG stream, `rect` is where it is drawn in
// fractions of the page with the origin at the top left, and `mask`, when the image
// has a soft mask, is { image, width, height } with the SHA-256 of the mask stream.
// Returns null when the page draws anything this cannot reproduce: a rotated or
// skewed image, a form, an image other than a plain JPEG, or a mask other than plain gray.
// Text and vector drawings are not layers; the page is drawn without them.
export function pageLayers(reader, pageNumber) {
  const page = pages(reader)[pageNumber - 1];
  if (!page) return null;
  const box = page.inherited.MediaBox;
  const xObjects = resolve(reader, page.inherited.Resources?.get('XObject'));
  const content = pageContent(reader, page);
  if (!Array.isArray(box) || box.length !== 4 || !(xObjects instanceof Map) || content === null) return null;
  const [left, bottom, right, top] = box;
  const width = right - left;
  const height = top - bottom;
  const drawn = drawnImages(content);
  if (!drawn) return null;
  const layers = [];
  for (const { name, matrix } of drawn) {
    const ref = xObjects.get(name);
    const dictionary = resolve(reader, ref);
    if (!(ref instanceof PdfRef) || !(dictionary instanceof Map) || dictionary.get('Subtype') !== '/Image' || !isPlainJpeg(dictionary)) return null;
    const [a, b, c, d, e, f] = matrix;
    if (Math.abs(b) > 1e-9 || Math.abs(c) > 1e-9) return null;
    // The image's first row is at the top of its unit square (v = 1).
    const firstX = (e - left) / width;
    const lastX = (a + e - left) / width;
    const firstY = (top - (d + f)) / height;
    const lastY = (top - f) / height;
    const bytes = streamBytes(reader, ref.number);
    if (!bytes) return null;
    const layer = {
      image: sha256(bytes),
      rect: [Math.min(firstX, lastX), Math.min(firstY, lastY), Math.abs(lastX - firstX), Math.abs(lastY - firstY)].map(round),
      flipX: lastX < firstX,
      flipY: lastY < firstY
    };
    const maskRef = dictionary.get('SMask');
    if (maskRef !== undefined) {
      const mask = resolve(reader, maskRef);
      const maskBytes = maskRef instanceof PdfRef ? streamBytes(reader, maskRef.number) : null;
      if (!isPlainMask(mask) || !maskBytes) return null;
      layer.mask = { image: sha256(maskBytes), width: mask.get('Width'), height: mask.get('Height') };
    }
    layers.push(layer);
  }
  return layers;
}
