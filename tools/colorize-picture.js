// Prototype: the picture of a model and its mask, for colorize.js.
//
// A picture is an RGBA image { width, height, data }. A mask has one byte per
// pixel: 255 where the model is, 0 where it is not, or values between for the
// soft edge of a page drawn from layers.

import { rgbToLab } from './colorize-color.js';

// The layer of a stored page that holds a picture: the masked layer whose rect
// contains the middle of the picture's crop, or null.
export function pictureLayer(page, crop) {
  const x = crop[0] + crop[2] / 2;
  const y = crop[1] + crop[3] / 2;
  return page.layers?.find((layer) => layer.mask && x >= layer.rect[0] && x <= layer.rect[0] + layer.rect[2] && y >= layer.rect[1] && y <= layer.rect[1] + layer.rect[3]) ?? null;
}

// The picture on white, using its mask.
export function pictureOnWhite(picture, mask) {
  const data = new Uint8Array(picture.width * picture.height * 4).fill(255);
  for (let pixel = 0; pixel < mask.length; pixel++) {
    const a = mask[pixel] / 255;
    for (let c = 0; c < 3; c++) data[pixel * 4 + c] = Math.round(picture.data[pixel * 4 + c] * a + 255 * (1 - a));
  }
  return { width: picture.width, height: picture.height, data };
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

// A mask for a photo of a model on paper, such as the pictures in most set PDFs.
// The paper color is the median of the picture's border. Paper is every pixel
// connected to the border through pixels that look like paper: no darker than
// `darker` CIELAB lightness units below the paper, and within `tint` units of its
// hue and saturation. Pixels like paper inside the model, such as a highlight,
// are not connected to the border and stay part of the model. Parts of the model
// smaller than `minPart` of the picture, such as dust, are dropped.
export function paperMask(picture, { darker = 18, tint = 10, minPart = 0.002 } = {}) {
  const { width, height, data } = picture;
  const border = [];
  for (let x = 0; x < width; x++) border.push(x, (height - 1) * width + x);
  for (let y = 0; y < height; y++) border.push(y * width, y * width + width - 1);
  const paper = rgbToLab([0, 1, 2].map((c) => median(border.map((pixel) => data[pixel * 4 + c]))));
  const isPaper = new Uint8Array(width * height);
  for (let pixel = 0; pixel < width * height; pixel++) {
    const lab = rgbToLab([data[pixel * 4], data[pixel * 4 + 1], data[pixel * 4 + 2]]);
    isPaper[pixel] = lab[0] >= paper[0] - darker && Math.hypot(lab[1] - paper[1], lab[2] - paper[2]) <= tint ? 1 : 0;
  }
  const mask = new Uint8Array(width * height).fill(255);
  const stack = border.filter((pixel) => isPaper[pixel]);
  for (const pixel of stack) mask[pixel] = 0;
  while (stack.length > 0) {
    const pixel = stack.pop();
    const x = pixel % width;
    for (const next of [x > 0 ? pixel - 1 : -1, x < width - 1 ? pixel + 1 : -1, pixel - width, pixel + width]) {
      if (next < 0 || next >= width * height || !mask[next] || !isPaper[next]) continue;
      mask[next] = 0;
      stack.push(next);
    }
  }
  return dropSmallParts(mask, width, height, Math.round(minPart * width * height));
}

// Clears the connected parts of a mask that have fewer than `minPixels` pixels.
export function dropSmallParts(mask, width, height, minPixels) {
  const seen = new Uint8Array(mask.length);
  for (let start = 0; start < mask.length; start++) {
    if (!mask[start] || seen[start]) continue;
    const part = [start];
    seen[start] = 1;
    for (let i = 0; i < part.length; i++) {
      const pixel = part[i];
      const x = pixel % width;
      for (const next of [x > 0 ? pixel - 1 : -1, x < width - 1 ? pixel + 1 : -1, pixel - width, pixel + width]) {
        if (next < 0 || next >= mask.length || !mask[next] || seen[next]) continue;
        seen[next] = 1;
        part.push(next);
      }
    }
    if (part.length < minPixels) for (const pixel of part) mask[pixel] = 0;
  }
  return mask;
}

// Shrinks a mask by `radius` pixels: a pixel keeps its value only when every
// pixel within the square around it is at least as covered. Sampling colors
// inside the shrunk mask keeps paper and soft edges out of the model's colors.
export function shrinkEdges(mask, width, height, radius) {
  const out = new Uint8Array(mask.length);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let value = 255;
      for (let dy = -radius; dy <= radius && value > 0; dy++) {
        for (let dx = -radius; dx <= radius; dx++) {
          const nx = x + dx, ny = y + dy;
          value = nx < 0 || ny < 0 || nx >= width || ny >= height ? 0 : Math.min(value, mask[ny * width + nx]);
          if (value === 0) break;
        }
      }
      out[y * width + x] = value;
    }
  }
  return out;
}
