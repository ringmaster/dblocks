// Prototype: the mesh side of coloring a model from its PDF picture (see colorize.js).
//
// A mesh is { vertices, indices }: vertices is a Float32Array of x, y, z per
// vertex, and indices is a Uint32Array of three vertex indices per triangle.
// STL files repeat each vertex in every triangle that uses it; readStl joins
// vertices with the same position, so that neighboring triangles share them.

// Reads a binary STL file (a Uint8Array, such as a Node Buffer) into a mesh with shared vertices.
export function readStl(bytes) {
  if (bytes.length < 84) throw new Error('The STL file is too short.');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = view.getUint32(80, true);
  if (bytes.length < 84 + count * 50) throw new Error('The STL file is not a binary STL, or is cut short.');
  const indexOf = new Map();
  const vertices = [];
  const indices = new Uint32Array(count * 3);
  for (let triangle = 0; triangle < count; triangle++) {
    for (let corner = 0; corner < 3; corner++) {
      const offset = 84 + triangle * 50 + 12 + corner * 12;
      const x = view.getFloat32(offset, true);
      const y = view.getFloat32(offset + 4, true);
      const z = view.getFloat32(offset + 8, true);
      const key = `${x},${y},${z}`;
      let index = indexOf.get(key);
      if (index === undefined) {
        index = vertices.length / 3;
        indexOf.set(key, index);
        vertices.push(x, y, z);
      }
      indices[triangle * 3 + corner] = index;
    }
  }
  return { vertices: Float32Array.from(vertices), indices };
}

export function triangleCount(mesh) {
  return mesh.indices.length / 3;
}

// The unit normal and the area of each triangle, as { normals, areas }.
export function triangleNormals(mesh) {
  const count = triangleCount(mesh);
  const normals = new Float32Array(count * 3);
  const areas = new Float32Array(count);
  const { vertices: v, indices } = mesh;
  for (let t = 0; t < count; t++) {
    const a = indices[t * 3] * 3;
    const b = indices[t * 3 + 1] * 3;
    const c = indices[t * 3 + 2] * 3;
    const ux = v[b] - v[a], uy = v[b + 1] - v[a + 1], uz = v[b + 2] - v[a + 2];
    const wx = v[c] - v[a], wy = v[c + 1] - v[a + 1], wz = v[c + 2] - v[a + 2];
    const nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx;
    const length = Math.hypot(nx, ny, nz);
    areas[t] = length / 2;
    if (length > 0) normals.set([nx / length, ny / length, nz / length], t * 3);
  }
  return { normals, areas };
}

// For each triangle, the triangles that share an edge with it, as a list of
// lists. Used to spread colors to the faces the picture does not show.
export function triangleNeighbors(mesh) {
  const count = triangleCount(mesh);
  const byEdge = new Map();
  const neighbors = Array.from({ length: count }, () => []);
  for (let t = 0; t < count; t++) {
    for (let corner = 0; corner < 3; corner++) {
      const a = mesh.indices[t * 3 + corner];
      const b = mesh.indices[t * 3 + ((corner + 1) % 3)];
      const key = a < b ? a * 4294967296 + b : b * 4294967296 + a;
      const other = byEdge.get(key);
      if (other === undefined) {
        byEdge.set(key, t);
      } else {
        neighbors[t].push(other);
        neighbors[other].push(t);
      }
    }
  }
  return neighbors;
}

// The point on triangle a, b, c nearest to p, from Ericson, "Real-Time
// Collision Detection", section 5.1.5. Points are [x, y, z].
export function closestPointOnTriangle(p, a, b, c) {
  const sub = (u, w) => [u[0] - w[0], u[1] - w[1], u[2] - w[2]];
  const dot = (u, w) => u[0] * w[0] + u[1] * w[1] + u[2] * w[2];
  const along = (from, u, s) => [from[0] + u[0] * s, from[1] + u[1] * s, from[2] + u[2] * s];
  const ab = sub(b, a), ac = sub(c, a), ap = sub(p, a);
  const d1 = dot(ab, ap), d2 = dot(ac, ap);
  if (d1 <= 0 && d2 <= 0) return a;
  const bp = sub(p, b);
  const d3 = dot(ab, bp), d4 = dot(ac, bp);
  if (d3 >= 0 && d4 <= d3) return b;
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) return along(a, ab, d1 / (d1 - d3));
  const cp = sub(p, c);
  const d5 = dot(ab, cp), d6 = dot(ac, cp);
  if (d6 >= 0 && d5 <= d6) return c;
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) return along(a, ac, d2 / (d2 - d6));
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) return along(b, sub(c, b), (d4 - d3) / (d4 - d3 + (d5 - d6)));
  const denominator = 1 / (va + vb + vc);
  const v = vb * denominator, w = vc * denominator;
  return [a[0] + ab[0] * v + ac[0] * w, a[1] + ab[1] * v + ac[1] * w, a[2] + ab[2] * v + ac[2] * w];
}

// For each triangle of `to`, the triangle of `from` whose surface holds the
// middle of it, or -1 when no surface of `from` is within `maxDistance` mm.
// The classic grid version of an XL block keeps the block's surfaces and adds
// the faces of the channels it cuts; those new faces get -1.
// `offset` is added to the positions of `to` first, to line the two meshes up.
// Calls onProgress(fraction) as it goes.
export function surfaceMatches(from, to, { maxDistance = 0.05, cell = 2, offset = [0, 0, 0], onProgress = () => {} } = {}) {
  const v = from.vertices;
  const cells = new Map();
  const key = (x, y, z) => `${x},${y},${z}`;
  const point = (vertices, i, shift = [0, 0, 0]) => [vertices[i] + shift[0], vertices[i + 1] + shift[1], vertices[i + 2] + shift[2]];
  for (let t = 0; t < from.indices.length / 3; t++) {
    const corners = [0, 1, 2].map((corner) => point(v, from.indices[t * 3 + corner] * 3));
    const low = [0, 1, 2].map((axis) => Math.floor((Math.min(...corners.map((p) => p[axis])) - maxDistance) / cell));
    const high = [0, 1, 2].map((axis) => Math.floor((Math.max(...corners.map((p) => p[axis])) + maxDistance) / cell));
    for (let x = low[0]; x <= high[0]; x++) {
      for (let y = low[1]; y <= high[1]; y++) {
        for (let z = low[2]; z <= high[2]; z++) {
          const k = key(x, y, z);
          if (!cells.has(k)) cells.set(k, []);
          cells.get(k).push(t);
        }
      }
    }
  }
  // Filing the triangles of `from` takes about a third of the time.
  onProgress(0.3);
  const matches = new Int32Array(to.indices.length / 3).fill(-1);
  for (let t = 0; t < matches.length; t++) {
    if (t % 8192 === 0) onProgress(0.3 + (0.7 * t) / matches.length);
    const corners = [0, 1, 2].map((corner) => point(to.vertices, to.indices[t * 3 + corner] * 3, offset));
    const middle = [0, 1, 2].map((axis) => (corners[0][axis] + corners[1][axis] + corners[2][axis]) / 3);
    const candidates = cells.get(key(...middle.map((value) => Math.floor(value / cell)))) ?? [];
    let best = maxDistance;
    for (const candidate of candidates) {
      const [a, b, c] = [0, 1, 2].map((corner) => point(v, from.indices[candidate * 3 + corner] * 3));
      const q = closestPointOnTriangle(middle, a, b, c);
      const distance = Math.hypot(q[0] - middle[0], q[1] - middle[1], q[2] - middle[2]);
      if (distance <= best) {
        best = distance;
        matches[t] = candidate;
      }
    }
  }
  onProgress(1);
  return matches;
}
