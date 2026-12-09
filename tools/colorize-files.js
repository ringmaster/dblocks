// Prototype: the model files that colorizing makes, written with plain typed
// arrays so that both colorize.js (Node) and the catalog page (a Web Worker)
// can use them.
//
// - PLY with a color per vertex (the full color version for painting) or per
//   triangle (the filament version).
// - A 3MF with each triangle painted with a filament, as Orca-based slicers
//   such as Snapmaker Orca store paint: a `paint_color` attribute on each
//   triangle. It is zipped with deflate through CompressionStream, which both
//   browsers and Node have.

// A binary PLY as a Uint8Array. `vertexColors` is 3 bytes per vertex, or
// `faceColors` 3 bytes per triangle; give one of them.
// The mesh is Z-up, like the STL files. With yUp, the PLY is turned to Y-up,
// as (x, z, -y): Online 3D Viewer reads PLY files as Y-up and turns STL files
// this way, so the two show the same way up.
export function plyFile(mesh, { vertexColors = null, faceColors = null, yUp = false }) {
  const vertexCount = mesh.vertices.length / 3;
  const faceCount = mesh.indices.length / 3;
  const header = new TextEncoder().encode([
    'ply',
    'format binary_little_endian 1.0',
    `element vertex ${vertexCount}`,
    'property float x', 'property float y', 'property float z',
    ...(vertexColors ? ['property uchar red', 'property uchar green', 'property uchar blue'] : []),
    `element face ${faceCount}`,
    'property list uchar int vertex_indices',
    ...(faceColors ? ['property uchar red', 'property uchar green', 'property uchar blue'] : []),
    'end_header',
    ''
  ].join('\n'));
  const vertexSize = 12 + (vertexColors ? 3 : 0);
  const faceSize = 13 + (faceColors ? 3 : 0);
  const out = new Uint8Array(header.length + vertexCount * vertexSize + faceCount * faceSize);
  out.set(header);
  const view = new DataView(out.buffer);
  let offset = header.length;
  for (let v = 0; v < vertexCount; v++) {
    const [x, y, z] = [mesh.vertices[v * 3], mesh.vertices[v * 3 + 1], mesh.vertices[v * 3 + 2]];
    const position = yUp ? [x, z, -y] : [x, y, z];
    for (let axis = 0; axis < 3; axis++, offset += 4) view.setFloat32(offset, position[axis], true);
    if (vertexColors) for (let c = 0; c < 3; c++) out[offset++] = vertexColors[v * 3 + c];
  }
  for (let t = 0; t < faceCount; t++) {
    out[offset++] = 3;
    for (let corner = 0; corner < 3; corner++, offset += 4) view.setInt32(offset, mesh.indices[t * 3 + corner], true);
    if (faceColors) for (let c = 0; c < 3; c++) out[offset++] = faceColors[t * 3 + c];
  }
  return out;
}

const xmlText = (text) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// The paint_color value of a whole triangle painted with filament `number` (from 1),
// as Bambu Studio's TriangleSelector::serialize and FacetsAnnotation::get_triangle_as_string
// write it, and as Orca-based slicers such as Snapmaker Orca read it: 1 is "4",
// 2 is "8", 3 is "0C", 4 is "1C", up to 17.
export function paintColor(number) {
  if (!Number.isInteger(number) || number < 1 || number > 17) throw new Error(`No paint code for filament ${number}.`);
  if (number === 1) return '4';
  if (number === 2) return '8';
  return `${(number - 3).toString(16).toUpperCase()}C`;
}

// The files of a 3MF of one object, [{ name, data }] with data as a Uint8Array,
// with triangle t painted with filament labels[t] + 1.
// Snapmaker Orca keeps this paint. It does not turn a standard 3MF color group
// into paint when it loads a file from the command line, and a 3MF that names
// its filament colors in Metadata/project_settings.config without the rest of
// the settings makes it crash, so the filaments are named only in the description.
// `filaments` is [{ name, hex }].
export function threeMfEntries(mesh, labels, filaments, title) {
  const parts = [
    '<?xml version="1.0" encoding="UTF-8"?>\n',
    '<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">\n',
    ` <metadata name="Title">${xmlText(title)}</metadata>\n`,
    ` <metadata name="Description">${xmlText(filaments.map((filament, i) => `Filament ${i + 1}: ${filament.name} ${filament.hex}`).join('; '))}</metadata>\n`,
    ' <resources>\n  <object id="1" type="model">\n   <mesh>\n    <vertices>\n'
  ];
  const v = mesh.vertices;
  for (let i = 0; i < v.length; i += 3) parts.push(`     <vertex x="${v[i]}" y="${v[i + 1]}" z="${v[i + 2]}"/>\n`);
  parts.push('    </vertices>\n    <triangles>\n');
  const codes = filaments.map((_, i) => paintColor(i + 1));
  for (let t = 0; t < labels.length; t++) {
    parts.push(`     <triangle v1="${mesh.indices[t * 3]}" v2="${mesh.indices[t * 3 + 1]}" v3="${mesh.indices[t * 3 + 2]}" paint_color="${codes[labels[t]]}"/>\n`);
  }
  parts.push('    </triangles>\n   </mesh>\n  </object>\n </resources>\n <build>\n  <item objectid="1"/>\n </build>\n</model>\n');
  const text = (value) => new TextEncoder().encode(value);
  return [
    { name: '[Content_Types].xml', data: text('<?xml version="1.0" encoding="UTF-8"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>\n') },
    { name: '_rels/.rels', data: text('<?xml version="1.0" encoding="UTF-8"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>\n') },
    { name: '3D/3dmodel.model', data: text(parts.join('')) }
  ];
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

// The CRC-32 of the bytes, as zip files store it.
export function crc32(bytes) {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

async function deflateRaw(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

// A zip file, as a Uint8Array, with each entry compressed with deflate.
// `entries` is [{ name, data }] with data a Uint8Array.
export async function zipFile(entries) {
  const encoder = new TextEncoder();
  const parts = [];
  const centrals = [];
  let offset = 0;
  for (const { name, data } of entries) {
    const nameBytes = encoder.encode(name);
    const compressed = await deflateRaw(data);
    const crc = crc32(data);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true); // version needed
    local.setUint16(6, 0x0800, true); // UTF-8 names
    local.setUint16(8, 8, true); // deflate
    local.setUint32(14, crc, true);
    local.setUint32(18, compressed.length, true);
    local.setUint32(22, data.length, true);
    local.setUint16(26, nameBytes.length, true);
    const central = new DataView(new ArrayBuffer(46));
    central.setUint32(0, 0x02014b50, true);
    central.setUint16(4, 20, true);
    central.setUint16(6, 20, true);
    central.setUint16(8, 0x0800, true);
    central.setUint16(10, 8, true);
    central.setUint32(16, crc, true);
    central.setUint32(20, compressed.length, true);
    central.setUint32(24, data.length, true);
    central.setUint16(28, nameBytes.length, true);
    central.setUint32(42, offset, true);
    parts.push(new Uint8Array(local.buffer), nameBytes, compressed);
    centrals.push(new Uint8Array(central.buffer), nameBytes);
    offset += 30 + nameBytes.length + compressed.length;
  }
  const centralSize = centrals.reduce((sum, part) => sum + part.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, entries.length, true);
  end.setUint16(10, entries.length, true);
  end.setUint32(12, centralSize, true);
  end.setUint32(16, offset, true);
  const all = [...parts, ...centrals, new Uint8Array(end.buffer)];
  const out = new Uint8Array(all.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of all) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

// A 3MF file of one object, as a Uint8Array, with triangle t painted with
// filament labels[t] + 1 (see threeMfEntries). `filaments` is [{ name, hex }].
export function paintedThreeMf(mesh, labels, filaments, title) {
  return zipFile(threeMfEntries(mesh, labels, filaments, title));
}
