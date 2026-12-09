// Prototype: the JPEG previews that colorize.js writes, drawn with the
// rasterizer in colorize-camera.js. The model files come from colorize-files.js,
// which the catalog page uses too.

import jpeg from 'jpeg-js';
import { cameraAxes, rasterize } from './colorize-camera.js';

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
