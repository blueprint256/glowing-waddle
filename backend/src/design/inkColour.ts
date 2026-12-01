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

  // Everything of roughly that colour is the same ink, averaged by how many pixels were each shade.
  // The average is the body of the stroke, because the body is most of it: a letter's edge is a thin
  // fringe between ink and ground, and the compression a design arrives in scatters darker and
  // lighter pixels around every stroke. Taking the darkest of them instead read this poster's slate
  // headline as near-black, several shades from what was drawn. The share counts the whole cluster,
  // because one letter shape is a small part of its box and the share says how far to trust this.
  const same = all.filter((v) => far(v.c, ink.c) < APART);
  const n = same.reduce((t, v) => t + v.n, 0);
  const c = [0, 1, 2].map((i) => same.reduce((t, v) => t + v.c[i] * v.n, 0) / n);
  return { hex: toHex(c[0], c[1], c[2]), share: n / seen };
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

/**
 * The ink in a region, found by what the type changed.
 *
 * The reading above assumes the ground is one colour and the most common thing in the box. Over a
 * photograph that is false: on the second live run a cream headline sat across a cream wall and a
 * dark crowd, the letters merged into the wall, and the crowd was read as the ink — so the
 * headline was set near-black over the photograph, where the design had it white.
 *
 * The measurement gives back the design with its type taken off, so there is a better way: the
 * pixels where the design and that text-free picture differ are the letters, whatever is behind
 * them. Their colour in the design is the ink. Only the pixels that changed the most are counted,
 * so the soft edge of a letter — part ink, part whatever was behind it — cannot drag the answer.
 *
 * `design` and `bare` are the same region of the two pictures, RGB or RGBA, row by row.
 */
export function inkFromDifference(
  design: Uint8Array | Buffer,
  bare: Uint8Array | Buffer,
  width: number,
  height: number,
  channels = 3
): Ink | null {
  const n = width * height;
  if (n <= 0 || design.length < n * channels || bare.length < n * channels) return null;
  const diffs = new Float32Array(n);
  let most = 0;
  for (let p = 0; p < n; p++) {
    const i = p * channels;
    const d = Math.hypot(design[i] - bare[i], design[i + 1] - bare[i + 1], design[i + 2] - bare[i + 2]);
    diffs[p] = d;
    if (d > most) most = d;
  }
  // Nothing the type changed by much: there were no letters here to read.
  if (most < 40) return null;
  // The body of the letters: what changed by at least three fifths of the most anything changed.
  const floor = most * 0.6;
  let r = 0;
  let g = 0;
  let b = 0;
  let count = 0;
  let changed = 0;
  for (let p = 0; p < n; p++) {
    if (diffs[p] >= 40) changed += 1;
    if (diffs[p] < floor) continue;
    const i = p * channels;
    r += design[i];
    g += design[i + 1];
    b += design[i + 2];
    count += 1;
  }
  if (!count) return null;
  return { hex: toHex(r / count, g / count, b / count), share: changed / n };
}
