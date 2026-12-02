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

/** The share of a picture that differs from its most common value: how much of it is mark. */
export function coverage(img: Grey): number {
  const bins = new Uint32Array(256);
  for (let i = 0; i < img.data.length; i++) bins[img.data[i]] += 1;
  let ground = 0;
  for (let v = 1; v < 256; v++) if (bins[v] > bins[ground]) ground = v;
  let off = 0;
  for (let i = 0; i < img.data.length; i++) if (Math.abs(img.data[i] - ground) > 24) off += 1;
  return img.data.length ? off / img.data.length : 0;
}

/**
 * The best match of a logo inside a region of a poster, over scale and position.
 *
 * Both pictures are brought down to a common working size first, because a mark's identity is in
 * its shape at a glance and not in its hundredth pixel, and because the search is then cheap enough
 * to be thorough. Scale runs from a third of the region's width to filling it; position is searched
 * on a grid and then refined once around the best point.
 */
export function matchLogo(region: Grey, logo: Grey, opts: { work?: number; scales?: number } = {}): LogoMatch {
  const work = opts.work ?? 128;
  const steps = opts.scales ?? 8;
  // The region at the working size; the logo is resampled per scale inside the loop.
  const rw = region.width >= region.height ? work : Math.max(8, Math.round((region.width / region.height) * work));
  const rh = region.width >= region.height ? Math.max(8, Math.round((region.height / region.width) * work)) : work;
  const r = resampleTo(region, rw, rh);
  const aspect = logo.height / Math.max(1, logo.width);

  const covered = coverage(r);
  let best = { score: -1, share: 0, ox: 0, oy: 0 };

  /** One trial: the logo at this width and offset, against the region beneath it. */
  const tryAt = (lw: number, ox: number, oy: number): void => {
    const lh = Math.max(6, Math.round(lw * aspect));
    if (lw < 6 || lh > rh || lw > rw || ox < 0 || oy < 0 || ox + lw > rw || oy + lh > rh) return;
    const l = resampleTo(logo, lw, lh);
    const patch = new Uint8Array(lw * lh);
    for (let y = 0; y < lh; y++) for (let x = 0; x < lw; x++) patch[y * lw + x] = r.data[(y + oy) * rw + (x + ox)];
    const score = ncc({ data: patch, width: lw, height: lh }, l);
    if (score > best.score) best = { score, share: lw / rw, ox, oy };
  };

  // A coarse sweep to find roughly where and how large the mark is.
  let stepX = 1;
  let stepY = 1;
  for (let s = 0; s < steps; s++) {
    const share = 0.3 + (0.7 * s) / Math.max(1, steps - 1);
    const lw = Math.max(6, Math.round(rw * share));
    const lh = Math.max(6, Math.round(lw * aspect));
    if (lh > rh) continue;
    const grid = 8;
    stepX = Math.max(1, Math.round((rw - lw) / grid));
    stepY = Math.max(1, Math.round((rh - lh) / grid));
    for (let oy = 0; oy + lh <= rh; oy += stepY) for (let ox = 0; ox + lw <= rw; ox += stepX) tryAt(lw, ox, oy);
  }
  if (best.score < -0.5) return { score: 0, scale: 0, at: { x: 0, y: 0 }, covered };

  // Then a refinement around it, pixel by pixel and in finer steps of size. The coarse grid lands
  // within a few pixels of the mark, and a few pixels of misalignment costs a correlation far more
  // than it costs the eye — without this a mark that is plainly the same scored 0.67.
  for (let pass = 0; pass < 2; pass++) {
    const centre = { ...best };
    const widthStep = Math.max(1, Math.round(rw * 0.02));
    for (let dw = -2; dw <= 2; dw++) {
      const lw = Math.round(centre.share * rw) + dw * widthStep;
      for (let dy = -stepY; dy <= stepY; dy++) for (let dx = -stepX; dx <= stepX; dx++) tryAt(lw, centre.ox + dx, centre.oy + dy);
    }
    stepX = Math.max(1, Math.round(stepX / 3));
    stepY = Math.max(1, Math.round(stepY / 3));
  }
  return { score: best.score, scale: best.share, at: { x: best.ox / rw, y: best.oy / rh }, covered };
}

/** What a score means, in words, so a report reads the same way every time. */
export function matchVerdict(score: number): 'same' | 'close' | 'different' {
  if (score >= 0.9) return 'same';
  if (score >= 0.7) return 'close';
  return 'different';
}
