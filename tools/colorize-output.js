// Prototype: the files that colorize.js writes.
//
// - PLY with a color per vertex (the full color version for painting).
// - PLY with a color per triangle (the filament version, for the catalog viewer).
// - 3MF with each triangle painted with a filament, as Orca-based slicers such as
//   Snapmaker Orca store paint: a `paint_color` attribute on each triangle.
// - JPEG previews drawn with the rasterizer in colorize-camera.js.

import { crc32, deflateRawSync } from 'node:zlib';
import jpeg from 'jpeg-js';
import { cameraAxes, rasterize } from './colorize-camera.js';

// A binary PLY. `vertexColors` is 3 bytes per vertex, or `faceColors` 3 bytes per
// triangle; give one of them.
export function plyFile(mesh, { vertexColors = null, faceColors = null }) {
  const vertexCount = mesh.vertices.length / 3;
  const faceCount = mesh.indices.length / 3;
  const header = [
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
  ].join('\n');
  const vertexSize = 12 + (vertexColors ? 3 : 0);
  const faceSize = 13 + (faceColors ? 3 : 0);
  const body = Buffer.alloc(vertexCount * vertexSize + faceCount * faceSize);
  let offset = 0;
  for (let v = 0; v < vertexCount; v++) {
    for (let axis = 0; axis < 3; axis++) offset = body.writeFloatLE(mesh.vertices[v * 3 + axis], offset);
    if (vertexColors) for (let c = 0; c < 3; c++) offset = body.writeUInt8(vertexColors[v * 3 + c], offset);
  }
  for (let t = 0; t < faceCount; t++) {
    offset = body.writeUInt8(3, offset);
    for (let corner = 0; corner < 3; corner++) offset = body.writeInt32LE(mesh.indices[t * 3 + corner], offset);
    if (faceColors) for (let c = 0; c < 3; c++) offset = body.writeUInt8(faceColors[t * 3 + c], offset);
  }
  return Buffer.concat([Buffer.from(header, 'latin1'), body]);
}

// A zip file with each entry compressed with deflate. `entries` is [{ name, data }].
export function zipFile(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const { name, data } of entries) {
    const nameBytes = Buffer.from(name, 'utf8');
    const compressed = deflateRawSync(data);
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4); // version needed
    local.writeUInt16LE(0x0800, 6); // UTF-8 names
    local.writeUInt16LE(8, 8); // deflate
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, nameBytes, compressed);
    centrals.push(central, nameBytes);
    offset += local.length + nameBytes.length + compressed.length;
  }
  const centralSize = centrals.reduce((sum, part) => sum + part.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, ...centrals, end]);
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

// A 3MF file of one object, with triangle t painted with filament labels[t] + 1.
// Snapmaker Orca keeps this paint. It does not turn a standard 3MF color group
// into paint when it loads a file from the command line, and a 3MF that names
// its filament colors in Metadata/project_settings.config without the rest of
// the settings makes it crash, so the filaments are named only in the description.
// `filaments` is [{ name, hex }].
export function paintedThreeMf(mesh, labels, filaments, title) {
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
  return zipFile([
    { name: '[Content_Types].xml', data: Buffer.from('<?xml version="1.0" encoding="UTF-8"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>\n') },
    { name: '_rels/.rels', data: Buffer.from('<?xml version="1.0" encoding="UTF-8"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>\n') },
    { name: '3D/3dmodel.model', data: Buffer.from(parts.join('')) }
  ]);
}

// Draws the mesh with a color per triangle, lit from the camera's upper left,
// on a white background. Returns an RGBA image { width, height, data }.
export function renderColored(mesh, camera, center, width, height, colors, normals) {
  const { ids } = rasterize(mesh, camera, width, height, center);
  const { right, up, toward } = cameraAxes(camera);
  const light = [0, 1, 2].map((axis) => toward[axis] * 0.8 - right[axis] * 0.35 + up[axis] * 0.5);
  const length = Math.hypot(...light);
  const data = Buffer.alloc(width * height * 4, 255);
  for (let pixel = 0; pixel < ids.length; pixel++) {
    const t = ids[pixel];
    if (t < 0) continue;
    const dot = (normals[t * 3] * light[0] + normals[t * 3 + 1] * light[1] + normals[t * 3 + 2] * light[2]) / length;
    const shade = 0.45 + 0.55 * Math.max(0, dot);
    for (let c = 0; c < 3; c++) data[pixel * 4 + c] = Math.min(255, Math.round(colors[t * 3 + c] * shade));
  }
  return { width, height, data };
}

// Puts images side by side in rows on white. `rows` is a list of lists of
// RGBA images of the same size. Returns JPEG bytes.
export function sheet(rows, quality = 88) {
  const cell = rows[0][0];
  const columns = Math.max(...rows.map((row) => row.length));
  const width = cell.width * columns, height = cell.height * rows.length;
  const data = Buffer.alloc(width * height * 4, 255);
  rows.forEach((row, r) => row.forEach((image, c) => {
    if (!image) return;
    for (let y = 0; y < image.height; y++) {
      image.data.copy(data, ((r * cell.height + y) * width + c * cell.width) * 4, y * image.width * 4, (y + 1) * image.width * 4);
    }
  }));
  return Buffer.from(jpeg.encode({ width, height, data }, quality).data);
}
