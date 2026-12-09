// Prototype: the mesh side of coloring a model from its PDF picture (see colorize.js).
//
// A mesh is { vertices, indices }: vertices is a Float32Array of x, y, z per
// vertex, and indices is a Uint32Array of three vertex indices per triangle.
// STL files repeat each vertex in every triangle that uses it; readStl joins
// vertices with the same position, so that neighboring triangles share them.

// Reads a binary STL file into a mesh with shared vertices.
export function readStl(buffer) {
  if (buffer.length < 84) throw new Error('The STL file is too short.');
  const count = buffer.readUInt32LE(80);
  if (buffer.length < 84 + count * 50) throw new Error('The STL file is not a binary STL, or is cut short.');
  const indexOf = new Map();
  const vertices = [];
  const indices = new Uint32Array(count * 3);
  for (let triangle = 0; triangle < count; triangle++) {
    for (let corner = 0; corner < 3; corner++) {
      const offset = 84 + triangle * 50 + 12 + corner * 12;
      const x = buffer.readFloatLE(offset);
      const y = buffer.readFloatLE(offset + 4);
      const z = buffer.readFloatLE(offset + 8);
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
