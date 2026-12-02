/**
 * How closely a logo in a finished poster matches the logo file it was meant to be.
 *
 * This exists to answer one question before an architecture is built on it: when an image model is
 * handed a brand's own logo and asked to place it into a poster it drew, how faithful is what comes
 * back? A logo is a trademark rather than a texture, and the eye is unusually good at spotting a
 * malformed letter or a wrong proportion in a mark it knows, so "near enough" is a claim that has
 * to be measured rather than assumed.
 *
 * The measure is a normalised cross-correlation, searched over scale and position, because the
 * model places the mark where and at what size it judges best and we are asking about the shape of
 * the thing, not where it ended up. NCC ignores overall brightness and contrast, which is what we
 * want: a logo rendered a little lighter is still that logo, a logo with a letter in the wrong
 * place is not.
 */

export interface Grey {
  data: Uint8Array | Buffer;
  width: number;
  height: number;
}

export interface LogoMatch {
  /** -1..1. Above about 0.9 the shapes are the same; below about 0.7 they plainly differ. */
  score: number;
  /** The width the mark was found at, as a share of the region's width. */
  scale: number;
  /** Where it was found, in the region's own pixels. */
  at: { x: number; y: number };
  /** The share of the region that is not its background: nearly nothing means nothing was placed. */
  covered: number;
}

/** One pixel, with the edges held rather than wrapped. */
const at = (img: Grey, x: number, y: number): number => {
  const px = x < 0 ? 0 : x >= img.width ? img.width - 1 : x;
  const py = y < 0 ? 0 : y >= img.height ? img.height - 1 : y;
  return img.data[py * img.width + px];
};

/** Bilinear sample, so a mark can be compared at a size it was not stored at. */
function sample(img: Grey, x: number, y: number): number {
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const fx = x - x0;
  const fy = y - y0;
  const a = at(img, x0, y0);
  const b = at(img, x0 + 1, y0);
  const c = at(img, x0, y0 + 1);
  const d = at(img, x0 + 1, y0 + 1);
  return a * (1 - fx) * (1 - fy) + b * fx * (1 - fy) + c * (1 - fx) * fy + d * fx * fy;
}

/**
 * The edges of a picture: how fast it changes at each pixel.
 *
 * Correlating brightness directly is dominated by whatever is largest in the frame, which for a
 * logo on a poster is the background. The first real run showed it plainly: a mark that had been
 * placed correctly scored 0.32, because its crop held a smooth gradient and a bright rule and the
 * mark itself was a seventh of the area. A logo is a shape, and a shape is its edges \u2014 a gradient
 * has almost none, a flat ground none at all, so comparing edges compares the thing we mean.
 */
export function edges(img: Grey): Grey {
  const out = new Uint8Array(img.width * img.height);
  for (let y = 0; y < img.height; y++) {
    for (let x = 0; x < img.width; x++) {
      const gx =
        at(img, x + 1, y - 1) + 2 * at(img, x + 1, y) + at(img, x + 1, y + 1) -
        (at(img, x - 1, y - 1) + 2 * at(img, x - 1, y) + at(img, x - 1, y + 1));
      const gy =
        at(img, x - 1, y + 1) + 2 * at(img, x, y + 1) + at(img, x + 1, y + 1) -
        (at(img, x - 1, y - 1) + 2 * at(img, x, y - 1) + at(img, x + 1, y - 1));
      out[y * img.width + x] = Math.min(255, Math.round(Math.hypot(gx, gy) / 4));
    }
  }
  return { data: out, width: img.width, height: img.height };
}

/**
 * The share of a picture that is a strong edge: how much of it is drawn detail rather than ground.
 *
 * Measured on edges, not on brightness. A brightness histogram calls a smooth gradient "covered",
 * because its ends differ from its middle, which made an empty slot look as though something had
 * been placed in it. A gradient has almost no edges, and a mark is nothing but edges.
 */
export function coverage(img: Grey, floor = 40): number {
  const e = edges(img);
  let on = 0;
  for (let i = 0; i < e.data.length; i++) if (e.data[i] >= floor) on += 1;
  return e.data.length ? on / e.data.length : 0;
}

/** The same picture at another size. */
export function resampleTo(img: Grey, width: number, height: number): Grey {
  const out = new Uint8Array(width * height);
  const sx = img.width / width;
  const sy = img.height / height;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) out[y * width + x] = sample(img, (x + 0.5) * sx - 0.5, (y + 0.5) * sy - 0.5);
  }
  return { data: out, width, height };
}

/**
 * Normalised cross-correlation of two pictures of the same size, -1..1.
 *
 * Brightness and contrast fall out of it, so the answer is about shape. A picture with no variation
 * at all — a blank patch — correlates with nothing, and is reported as 0 rather than as a match.
 */
export function ncc(a: Grey, b: Grey): number {
  const n = Math.min(a.data.length, b.data.length);
  if (!n) return 0;
  let sa = 0;
  let sb = 0;
  for (let i = 0; i < n; i++) {
    sa += a.data[i];
    sb += b.data[i];
  }
  const ma = sa / n;
  const mb = sb / n;
  let num = 0;
  let va = 0;
  let vb = 0;
  for (let i = 0; i < n; i++) {
    const da = a.data[i] - ma;
    const db = b.data[i] - mb;
    num += da * db;
    va += da * da;
    vb += db * db;
  }
  if (va <= 0 || vb <= 0) return 0;
  return num / Math.sqrt(va * vb);
}

/**
 * Where the mark is in an edge map: the largest connected run of edges, with whatever sits beside
 * it taken in too.
 *
 * Not simply the box around every edge in the crop. A poster has furniture — a rule, a border, the
 * edge of a photograph — and on the first real run a box drawn around everything stretched from a
 * hairline rule to the logo and swallowed the lot, which collapsed every score to nothing. The
 * largest run of edges is the mark; a wordmark set beside a symbol is two runs, so anything
 * overlapping the first once it is grown a little is folded in, and a hairline sitting apart is not.
 */
export function inkBox(e: Grey, floor = 40): { left: number; top: number; width: number; height: number } | null {
  const seen = new Int32Array(e.width * e.height).fill(-1);
  const boxes: { left: number; top: number; right: number; bottom: number; n: number }[] = [];
  const stack: number[] = [];
  for (let p = 0; p < seen.length; p++) {
    if (seen[p] !== -1 || e.data[p] < floor) continue;
    const id = boxes.length;
    const box = { left: e.width, top: e.height, right: -1, bottom: -1, n: 0 };
    seen[p] = id;
    stack.push(p);
    while (stack.length) {
      const q = stack.pop()!;
      const qx = q % e.width;
      const qy = (q / e.width) | 0;
      box.n += 1;
      if (qx < box.left) box.left = qx;
      if (qx > box.right) box.right = qx;
      if (qy < box.top) box.top = qy;
      if (qy > box.bottom) box.bottom = qy;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = qx + dx;
          const ny = qy + dy;
          if (nx < 0 || ny < 0 || nx >= e.width || ny >= e.height) continue;
          const r = ny * e.width + nx;
          if (seen[r] !== -1 || e.data[r] < floor) continue;
          seen[r] = id;
          stack.push(r);
        }
      }
    }
    boxes.push(box);
  }
  if (!boxes.length) return null;
  const main = boxes.reduce((a, b) => (b.n > a.n ? b : a));
  // A little room around the mark, so a symbol set beside a wordmark joins it and a rule does not.
  const near = Math.max(2, Math.round(Math.max(main.right - main.left, main.bottom - main.top) * 0.25));
  let { left, top, right, bottom } = main;
  for (const b of boxes) {
    if (b === main || b.n < main.n * 0.02) continue;
    const touches = b.left <= right + near && b.right >= left - near && b.top <= bottom + near && b.bottom >= top - near;
    if (!touches) continue;
    left = Math.min(left, b.left);
    top = Math.min(top, b.top);
    right = Math.max(right, b.right);
    bottom = Math.max(bottom, b.bottom);
  }
  return { left, top, width: right - left + 1, height: bottom - top + 1 };
}

/** A sub-rectangle of a picture. */
function crop(img: Grey, box: { left: number; top: number; width: number; height: number }): Grey {
  const out = new Uint8Array(box.width * box.height);
  for (let y = 0; y < box.height; y++)
    for (let x = 0; x < box.width; x++) out[y * box.width + x] = at(img, box.left + x, box.top + y);
  return { data: out, width: box.width, height: box.height };
}

/** A picture fitted inside a square of `side`, keeping its proportions, the rest left empty. */
function letterbox(img: Grey, side: number): Grey {
  const scale = Math.min(side / img.width, side / img.height);
  const w = Math.max(1, Math.round(img.width * scale));
  const h = Math.max(1, Math.round(img.height * scale));
  const fitted = resampleTo(img, w, h);
  const out = new Uint8Array(side * side);
  const ox = Math.floor((side - w) / 2);
  const oy = Math.floor((side - h) / 2);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) out[(y + oy) * side + x + ox] = fitted.data[y * w + x];
  return { data: out, width: side, height: side };
}

/**
 * How closely the mark in a region of a poster matches the logo file it was meant to be.
 *
 * Both are reduced to their edges, the box around those edges is found, and the two boxes are
 * fitted into a common square keeping their proportions. That is how a person compares two logos:
 * put them side by side at the same size and look. It replaces searching for the mark by
 * correlation, which was the first attempt and was not steady enough to trust \u2014 the answer moved
 * with the step size of the search, and a correctly placed mark scored anywhere from 0.32 to 0.74
 * depending on how the crop happened to line up with the sizes being tried.
 *
 * Because the fit keeps proportions, a mark drawn at the wrong aspect loses marks for it, which is
 * right: a stretched logo is a wrong logo.
 */
export function matchLogo(region: Grey, logo: Grey, opts: { side?: number } = {}): LogoMatch {
  const side = opts.side ?? 160;
  const er = edges(region);
  const el = edges(logo);
  const covered = (() => {
    let on = 0;
    for (let i = 0; i < er.data.length; i++) if (er.data[i] >= 40) on += 1;
    return er.data.length ? on / er.data.length : 0;
  })();
  const br = inkBox(er);
  const bl = inkBox(el);
  if (!br || !bl || br.width < 3 || br.height < 3) return { score: 0, scale: 0, at: { x: 0, y: 0 }, covered };
  const a = letterbox(crop(er, br), side);
  const b = letterbox(crop(el, bl), side);
  return {
    score: ncc(a, b),
    // What share of the region the mark occupies, and where it sits in it.
    scale: br.width / Math.max(1, er.width),
    at: { x: br.left / Math.max(1, er.width), y: br.top / Math.max(1, er.height) },
    covered
  };
}

/** What a score means, in words, so a report reads the same way every time. */
export function matchVerdict(score: number): 'same' | 'close' | 'different' {
  if (score >= 0.9) return 'same';
  if (score >= 0.7) return 'close';
  return 'different';
}
