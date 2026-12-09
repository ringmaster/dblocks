// Prototype: finding the camera of a model's PDF picture, and drawing the mesh
// from that camera (see colorize.js).
//
// A camera is { yaw, pitch, roll, scale, cx, cy, k } for a picture of a given size:
//   yaw     the turn around the model's up axis (z), in radians
//   pitch   how far the camera looks down, in radians (0 = level, pi/2 = from above)
//   roll    the turn of the picture around its center, in radians
//   scale   pixels per model unit (millimeter)
//   cx, cy  the pixel where the middle of the model's bounding box appears
//   k       perspective: 1 / the camera distance in millimeters, or 0 for no perspective
//
// Depth grows toward the camera, so the nearest triangle has the largest depth.

// The middle of the mesh's bounding box.
export function meshCenter(mesh) {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < mesh.vertices.length; i += 3) {
    for (let axis = 0; axis < 3; axis++) {
      min[axis] = Math.min(min[axis], mesh.vertices[i + axis]);
      max[axis] = Math.max(max[axis], mesh.vertices[i + axis]);
    }
  }
  return min.map((value, axis) => (value + max[axis]) / 2);
}

// The camera's axes in model space: right, up, and toward the camera.
export function cameraAxes({ yaw, pitch }) {
  const cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch);
  return {
    right: [cy, sy, 0],
    up: [-sy * sp, cy * sp, cp],
    toward: [cp * sy, -cp * cy, sp]
  };
}

// Projects every vertex. Returns a Float32Array of x, y, depth per vertex, in pixels.
export function projectVertices(mesh, camera, center) {
  const { right, up, toward } = cameraAxes(camera);
  const cosRoll = Math.cos(camera.roll), sinRoll = Math.sin(camera.roll);
  const out = new Float32Array(mesh.vertices.length);
  const v = mesh.vertices;
  for (let i = 0; i < v.length; i += 3) {
    const x = v[i] - center[0], y = v[i + 1] - center[1], z = v[i + 2] - center[2];
    const depth = x * toward[0] + y * toward[1] + z * toward[2];
    const w = 1 - camera.k * depth;
    const sx = (camera.scale * (x * right[0] + y * right[1] + z * right[2])) / w;
    const sy = (-camera.scale * (x * up[0] + y * up[1] + z * up[2])) / w;
    out[i] = camera.cx + sx * cosRoll - sy * sinRoll;
    out[i + 1] = camera.cy + sx * sinRoll + sy * cosRoll;
    out[i + 2] = depth;
  }
  return out;
}

// Draws the mesh into a width x height id buffer. Returns { ids, depth }, where
// ids holds the index of the nearest triangle at each pixel center, or -1.
export function rasterize(mesh, camera, width, height, center) {
  const p = projectVertices(mesh, camera, center);
  const ids = new Int32Array(width * height).fill(-1);
  const depth = new Float32Array(width * height).fill(-Infinity);
  const { indices } = mesh;
  for (let t = 0; t < indices.length / 3; t++) {
    const a = indices[t * 3] * 3, b = indices[t * 3 + 1] * 3, c = indices[t * 3 + 2] * 3;
    const ax = p[a], ay = p[a + 1], bx = p[b], by = p[b + 1], cx = p[c], cy = p[c + 1];
    const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    if (area === 0) continue;
    const left = Math.max(0, Math.ceil(Math.min(ax, bx, cx) - 0.5));
    const right = Math.min(width - 1, Math.floor(Math.max(ax, bx, cx) - 0.5));
    const top = Math.max(0, Math.ceil(Math.min(ay, by, cy) - 0.5));
    const bottom = Math.min(height - 1, Math.floor(Math.max(ay, by, cy) - 0.5));
    for (let y = top; y <= bottom; y++) {
      const py = y + 0.5;
      for (let x = left; x <= right; x++) {
        const px = x + 0.5;
        const w0 = ((bx - px) * (cy - py) - (by - py) * (cx - px)) / area;
        const w1 = ((cx - px) * (ay - py) - (cy - py) * (ax - px)) / area;
        const w2 = 1 - w0 - w1;
        if (w0 < 0 || w1 < 0 || w2 < 0) continue;
        const z = w0 * p[a + 2] + w1 * p[b + 2] + w2 * p[c + 2];
        const pixel = y * width + x;
        if (z > depth[pixel]) {
          depth[pixel] = z;
          ids[pixel] = t;
        }
      }
    }
  }
  return { ids, depth };
}

// Intersection over union of two coverage masks (any nonzero value is covered).
export function iou(a, b) {
  let both = 0, either = 0;
  for (let i = 0; i < a.length; i++) {
    const inA = a[i] !== 0 && a[i] !== -1, inB = b[i] !== 0 && b[i] !== -1;
    if (inA && inB) both++;
    if (inA || inB) either++;
  }
  return either === 0 ? 0 : both / either;
}

// The bounding box { left, top, right, bottom } of the covered pixels of a mask.
export function maskBox(mask, width) {
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i]) continue;
    const x = i % width, y = Math.floor(i / width);
    left = Math.min(left, x); right = Math.max(right, x + 1);
    top = Math.min(top, y); bottom = Math.max(bottom, y + 1);
  }
  return { left, top, right, bottom };
}

// Shrinks a 0/1 mask by `factor`: a small pixel is covered when most of its block is.
export function shrinkMask(mask, width, height, factor) {
  const w = Math.floor(width / factor), h = Math.floor(height / factor);
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let sum = 0;
      for (let dy = 0; dy < factor; dy++) for (let dx = 0; dx < factor; dx++) sum += mask[(y * factor + dy) * width + x * factor + dx];
      out[y * w + x] = sum * 2 >= factor * factor ? 1 : 0;
    }
  }
  return { mask: out, width: w, height: h };
}

// The camera for a yaw and pitch that puts the model's projected bounding box
// on the mask's bounding box.
export function cameraForBox(mesh, center, yaw, pitch, box) {
  const flat = projectVertices(mesh, { yaw, pitch, roll: 0, scale: 1, cx: 0, cy: 0, k: 0 }, center);
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (let i = 0; i < flat.length; i += 3) {
    left = Math.min(left, flat[i]); right = Math.max(right, flat[i]);
    top = Math.min(top, flat[i + 1]); bottom = Math.max(bottom, flat[i + 1]);
  }
  const scale = ((box.right - box.left) / (right - left) + (box.bottom - box.top) / (bottom - top)) / 2;
  return {
    yaw, pitch, roll: 0, scale, k: 0,
    cx: (box.left + box.right) / 2 - scale * (left + right) / 2,
    cy: (box.top + box.bottom) / 2 - scale * (top + bottom) / 2
  };
}

// Draws each vertex as one pixel: a quick outline for the coarse search.
function splat(mesh, camera, width, height, center) {
  const p = projectVertices(mesh, camera, center);
  const out = new Uint8Array(width * height);
  for (let i = 0; i < p.length; i += 3) {
    const x = Math.floor(p[i]), y = Math.floor(p[i + 1]);
    if (x >= 0 && y >= 0 && x < width && y < height) out[y * width + x] = 1;
  }
  return out;
}

function scaled(camera, factor) {
  return { ...camera, scale: camera.scale * factor, cx: camera.cx * factor, cy: camera.cy * factor, k: camera.k };
}

// Changes one camera value at a time while the outline matches the mask better,
// halving the steps when no change helps. Returns { camera, score }.
function refine(mesh, center, camera, target, steps, rounds, onRound = () => {}) {
  const score = (candidate) => iou(rasterize(mesh, candidate, target.width, target.height, center).ids, target.mask);
  let best = { camera, score: score(camera) };
  let step = { ...steps };
  for (let round = 0; round < rounds; round++) {
    let improved = false;
    for (const key of Object.keys(step)) {
      for (const direction of [1, -1]) {
        const candidate = { ...best.camera, [key]: best.camera[key] + direction * step[key] };
        if (key === 'k' && candidate.k < 0) continue;
        const candidateScore = score(candidate);
        if (candidateScore > best.score) {
          best = { camera: candidate, score: candidateScore };
          improved = true;
        }
      }
    }
    if (!improved) for (const key of Object.keys(step)) step[key] /= 2;
    onRound((round + 1) / rounds);
  }
  return best;
}

// Finds the camera whose outline of the mesh best matches `mask` (0/1 per pixel).
// 1. Tries every yaw and pitch in 5 degree steps on a small copy of the mask,
//    drawing only the vertices. This needs a dense mesh, with vertices about a
//    pixel apart on the small copy, as the sold models have.
// 2. Refines the best few with whole triangles on a medium copy.
// 3. Refines the best one on the full mask.
// Returns { camera, score } with score the intersection over union.
// Calls onProgress(fraction) as it goes; the shares of the steps are measured.
export function fitCamera(mesh, mask, width, height, { log = () => {}, onProgress = () => {} } = {}) {
  const SHARES = { coarse: 0.3, medium: 0.56, full: 0.14 };
  const center = meshCenter(mesh);
  const degree = Math.PI / 180;
  const small = shrinkMask(mask, width, height, Math.max(1, Math.round(Math.max(width, height) / 160)));
  const smallBox = maskBox(small.mask, small.width);
  const coarse = [];
  for (let yaw = 0; yaw < 360; yaw += 5) {
    for (let pitch = 5; pitch <= 85; pitch += 5) {
      const camera = cameraForBox(mesh, center, yaw * degree, pitch * degree, smallBox);
      coarse.push({ camera, score: iou(splat(mesh, camera, small.width, small.height, center), small.mask) });
    }
    onProgress((SHARES.coarse * (yaw + 5)) / 360);
  }
  coarse.sort((a, b) => b.score - a.score);
  log(`coarse best: ${coarse.slice(0, 3).map(({ camera, score }) => `yaw ${Math.round(camera.yaw / degree)} pitch ${Math.round(camera.pitch / degree)} iou ${score.toFixed(3)}`).join('; ')}`);

  const factor = Math.max(1, Math.round(Math.max(width, height) / 320));
  const medium = shrinkMask(mask, width, height, factor);
  const mediumFactor = medium.width / small.width;
  const steps = { yaw: 2 * degree, pitch: 2 * degree, roll: 1 * degree, scale: 0.02, cx: 2, cy: 2, k: 0.0005 };
  let best = null;
  const candidates = coarse.slice(0, 4);
  for (const [index, candidate] of candidates.entries()) {
    const start = scaled(candidate.camera, mediumFactor);
    const result = refine(mesh, center, start, medium, { ...steps, scale: start.scale * 0.02 }, 12, (done) => onProgress(SHARES.coarse + (SHARES.medium * (index + done)) / candidates.length));
    log(`refined: yaw ${(result.camera.yaw / degree).toFixed(1)} pitch ${(result.camera.pitch / degree).toFixed(1)} iou ${result.score.toFixed(3)}`);
    if (!best || result.score > best.score) best = result;
  }
  const full = scaled(best.camera, width / medium.width);
  const result = refine(mesh, center, full, { mask, width, height }, { ...steps, yaw: 0.5 * degree, pitch: 0.5 * degree, roll: 0.25 * degree, scale: full.scale * 0.005, cx: 1, cy: 1, k: 0.0002 }, 8, (done) => onProgress(SHARES.coarse + SHARES.medium + SHARES.full * done));
  return { ...result, center };
}
