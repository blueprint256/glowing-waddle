import type { Box } from './scene';

/**
 * The colour a design set its words in, read off the design itself.
 *
 * The colour of a word is the design's decision, and this engine's job is to reproduce it. The
 * measurement usually reports it, but not always — a route can leave it out, or report the colour
 * of a container rather than the type — and once it is wrong there is nothing in the finished
 * poster to correct it against. The design is still there, though: the concept image holds the
 * words as they were drawn, so the colour can simply be read back off it.
 *
 * This is the reading. Given the pixels of a region of the design that held a block of words, it
 * separates the ink from the ground it was set on and returns the ink.
 */

export interface Ink {
  hex: string;
  /** 0..1, the share of the region that was ink. Very little means the reading is a guess. */
  share: number;
}

const hex2 = (v: number) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');
const toHex = (r: number, g: number, b: number) => `#${hex2(r)}${hex2(g)}${hex2(b)}`;

/** Perceived lightness, 0..1. Enough to tell ink from ground; not a colour space. */
const lum = (r: number, g: number, b: number) => (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;

/** How far apart two colours are, 0..~442 in plain RGB distance. */
const far = (a: number[], b: number[]) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/**
 * The ink in a region of a design.
 *
 * Words are a minority of the pixels they sit among, so the ground is whatever is most common and
 * the ink is what stands away from it. Pixels are binned coarsely, because a drawn letter has soft
 * edges and no two of its pixels are exactly equal, and the edge pixels — part ink, part ground —
 * are left out so they cannot drag the answer towards the middle.
 *
 * `data` is RGB or RGBA, row by row.
 */
export function inkFromPixels(data: Uint8Array | Buffer, width: number, height: number, channels = 3): Ink | null {
  if (width <= 0 || height <= 0 || data.length < width * height * channels) return null;
  const bins = new Map<number, { n: number; r: number; g: number; b: number }>();
  const step = Math.max(1, Math.floor(Math.sqrt((width * height) / 20000)));
  let seen = 0;
  for (let y = 0; y < height; y += step) {
    for (let x = 0; x < width; x += step) {
      const i = (y * width + x) * channels;
      if (channels === 4 && data[i + 3] < 128) continue;
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      // 32 levels a channel: close enough that a letter's body lands in one bin, far enough apart
      // that ink and ground do not share one.
      const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
      const at = bins.get(key) || { n: 0, r: 0, g: 0, b: 0 };
      at.n += 1;
      at.r += r;
      at.g += g;
      at.b += b;
      bins.set(key, at);
      seen += 1;
    }
  }
  if (!seen) return null;
  const all = [...bins.values()].map((v) => ({ n: v.n, c: [v.r / v.n, v.g / v.n, v.b / v.n] }));
  all.sort((a, b) => b.n - a.n);
  const ground = all[0];

  // The ink: of everything that stands clearly away from the ground, the colour the most pixels
  // were. A letter's own body outnumbers its soft edge, so the body wins; the edge is skipped by
  // requiring real distance from the ground rather than any difference at all.
  const APART = 60;
  const ink = all.filter((v) => far(v.c, ground.c) >= APART).sort((a, b) => b.n - a.n)[0];
  if (!ink) return null;

  // Everything of roughly that colour is the same ink, so the share counts all of it: one letter
  // shape is a small part of its box, and a share says how much to trust the reading.
  const share = all.filter((v) => far(v.c, ink.c) < APART).reduce((t, v) => t + v.n, 0) / seen;
  // Weighted towards the body of the stroke rather than its edge: the darkest or lightest tenth of
  // the ink bins, whichever way the ink runs from its ground.
  const darker = lum(ink.c[0], ink.c[1], ink.c[2]) < lum(ground.c[0], ground.c[1], ground.c[2]);
  const body = all
    .filter((v) => far(v.c, ink.c) < APART)
    .sort((a, b) => (darker ? lum(a.c[0], a.c[1], a.c[2]) - lum(b.c[0], b.c[1], b.c[2]) : lum(b.c[0], b.c[1], b.c[2]) - lum(a.c[0], a.c[1], a.c[2])))[0];
  const c = body ? body.c : ink.c;
  return { hex: toHex(c[0], c[1], c[2]), share };
}

/** A box given in percentages, as pixels of an image, clamped inside it and never empty. */
export function boxPixels(box: Box, width: number, height: number): { left: number; top: number; width: number; height: number } {
  const left = Math.max(0, Math.min(width - 1, Math.round((box.x / 100) * width)));
  const top = Math.max(0, Math.min(height - 1, Math.round((box.y / 100) * height)));
  return {
    left,
    top,
    width: Math.max(1, Math.min(width - left, Math.round((box.w / 100) * width))),
    height: Math.max(1, Math.min(height - top, Math.round((box.h / 100) * height)))
  };
}
