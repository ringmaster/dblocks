// Reading and writing STL files.
// A mesh is kept as a flat "triangle soup": 9 floats per triangle (x,y,z for each corner).
const HEADER_BYTES = 80;

const BINARY_TRIANGLE_BYTES = 50;

/** Parses a binary or ASCII STL file into a triangle soup. Throws on malformed input. */
export function parseStl(buffer) {
  if (isBinaryStl(buffer)) return parseBinaryStl(buffer);
  return parseAsciiStl(new TextDecoder().decode(buffer));
}
// Some binary files start with "solid" in the header, so the size check decides first.
function isBinaryStl(buffer) {
  if (buffer.byteLength < HEADER_BYTES + 4) return false;
  const count = new DataView(buffer).getUint32(HEADER_BYTES, true);
  return buffer.byteLength === HEADER_BYTES + 4 + count * BINARY_TRIANGLE_BYTES;
}

function parseBinaryStl(buffer) {
  const view = new DataView(buffer);
  const count = view.getUint32(HEADER_BYTES, true);
  const out = new Float32Array(count * 9);
  for (let t = 0; t < count; t++) {
    // Skip the 12-byte facet normal; the corner order defines the facing.
    const offset = HEADER_BYTES + 4 + t * BINARY_TRIANGLE_BYTES + 12;
    for (let k = 0; k < 9; k++) out[t * 9 + k] = view.getFloat32(offset + k * 4, true);
  }
  return out;
}

function parseAsciiStl(text) {
  if (!/^\s*solid/.test(text)) throw new Error('Not an STL file: no binary size match and no "solid" header.');
  const values = [];
  const vertexPattern = /vertex\s+(\S+)\s+(\S+)\s+(\S+)/g;
  for (const match of text.matchAll(vertexPattern)) {
    values.push(Number(match[1]), Number(match[2]), Number(match[3]));
  }
  if (values.length === 0 || values.length % 9 !== 0 || values.some((v) => !Number.isFinite(v))) {
    throw new Error('ASCII STL has missing or invalid vertex data.');
  }
  return new Float32Array(values);
}

/** Writes a triangle soup as a binary STL. Facet normals are computed from the corner order. */
export function writeBinaryStl(triangles, header = 'dungeon-block-merger') {
  const count = triangles.length / 9;
  const buffer = new ArrayBuffer(HEADER_BYTES + 4 + count * BINARY_TRIANGLE_BYTES);
  const view = new DataView(buffer);
  const headerBytes = new TextEncoder().encode(header.slice(0, HEADER_BYTES));
  new Uint8Array(buffer, 0, headerBytes.length).set(headerBytes);
  view.setUint32(HEADER_BYTES, count, true);
  for (let t = 0; t < count; t++) {
    const p = t * 9;
    const offset = HEADER_BYTES + 4 + t * BINARY_TRIANGLE_BYTES;
    const normal = facetNormal(triangles, p);
    for (let k = 0; k < 3; k++) view.setFloat32(offset + k * 4, normal[k], true);
    for (let k = 0; k < 9; k++) view.setFloat32(offset + 12 + k * 4, triangles[p + k], true);
  }
  return buffer;
}

function facetNormal(tri, p) {
  const ux = tri[p + 3] - tri[p],
    uy = tri[p + 4] - tri[p + 1],
    uz = tri[p + 5] - tri[p + 2];
  const vx = tri[p + 6] - tri[p],
    vy = tri[p + 7] - tri[p + 1],
    vz = tri[p + 8] - tri[p + 2];
  const nx = uy * vz - uz * vy,
    ny = uz * vx - ux * vz,
    nz = ux * vy - uy * vx;
  const length = Math.hypot(nx, ny, nz) || 1;
  return [nx / length, ny / length, nz / length];
}

/** Axis-aligned bounds of a triangle soup. */
export function bounds(triangles) {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < triangles.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      const v = triangles[i + k];
      if (v < min[k]) min[k] = v;
      if (v > max[k]) max[k] = v;
    }
  }
  return { min, max };
}
