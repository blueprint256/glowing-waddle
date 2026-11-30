import mongoose from 'mongoose';
import sharp from 'sharp';
import { LLMUsage } from '../models/LLMUsage';
import { getProviderKey } from './llmService';

/**
 * fal.ai: one key (Settings › AI, or FAL_KEY in .env) for the two models the poster engine runs on.
 *
 *  - Seedream 5.5 (ByteDance) designs the poster: `text-to-image` from the brief alone, or `edit`
 *    with the real photographs as references, which it redraws while keeping the people
 *    recognisable. It composes with the words in place, which is why its posters read as designed
 *    rather than assembled, and it never repeats a layout.
 *  - Ideogram 3.0 Layerize Text measures that poster: it returns the picture with the words taken
 *    out, plus every line of type as data — where it sits, how big, what colour, which role — with
 *    the brand's own font files offered for the match. That measurement is what the engine sets the
 *    real words into, so no model ever has to guess a layout back out of a picture.
 *  - BiRefNet stays for one job only: lifting a named real person off their background when their
 *    actual face has to appear, rather than a redrawn likeness of it.
 *
 * Calls go through fal's queue (submit, wait, fetch), so a slow model never hits a request timeout.
 * Pictures go in as data URIs, so nothing has to be public first. Every call is logged with its cost.
 */

type Id = mongoose.Types.ObjectId;

export const FAL_MODELS = {
  seedream: 'bytedance/seedream/v5.5/text-to-image',
  seedreamEdit: 'bytedance/seedream/v5.5/edit',
  layerize: 'fal-ai/ideogram/v3/layerize-text',
  birefnet: 'fal-ai/birefnet/v2'
} as const;

/**
 * US$ per call (fal's posted prices, November 2026). Seedream charges per output picture by
 * resolution tier, plus an input fee for each reference; Ideogram's layerize is a flat fee and the
 * single biggest line on a poster.
 */
export const SEEDREAM_INPUT_FEE = 0.012;
export const FAL_PRICES: Record<string, (megapixels: number, inputs?: number) => number> = {
  [FAL_MODELS.seedream]: (mp, inputs = 0) => (mp > 1.6 ? 0.0405 : 0.03) + inputs * SEEDREAM_INPUT_FEE,
  [FAL_MODELS.seedreamEdit]: (mp, inputs = 0) => (mp > 1.6 ? 0.0405 : 0.03) + inputs * SEEDREAM_INPUT_FEE,
  [FAL_MODELS.layerize]: () => 0.09,
  [FAL_MODELS.birefnet]: () => 0.003
};

/** Seedream's limits: total pixels, and the aspect ratio it will draw. */
export const SEEDREAM_LIMITS = { minPixels: 921600, maxPixels: 4624220, minAspect: 1 / 16, maxAspect: 16 };

export class FalError extends Error {}

async function falKey(): Promise<string> {
  try {
    return await getProviderKey('fal');
  } catch (error: any) {
    throw new FalError(error?.message || 'fal.ai key not configured');
  }
}

/** Whether a fal key is set (without throwing). */
export async function falAvailable(): Promise<boolean> {
  try {
    await getProviderKey('fal');
    return true;
  } catch {
    return false;
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Runs a fal model through the queue and returns its JSON answer. */
export async function falRun<T = any>(model: string, input: Record<string, unknown>, options: { timeoutMs?: number } = {}): Promise<T> {
  const key = await falKey();
  const headers = { Authorization: `Key ${key}`, 'Content-Type': 'application/json' };
  const submit = await fetch(`https://queue.fal.run/${model}`, { method: 'POST', headers, body: JSON.stringify(input) });
  if (!submit.ok) throw new FalError(`fal ${model}: ${submit.status} ${(await submit.text()).slice(0, 300)}`);
  const queued: any = await submit.json();
  const statusUrl: string = queued.status_url || `https://queue.fal.run/${model}/requests/${queued.request_id}/status`;
  const responseUrl: string = queued.response_url || `https://queue.fal.run/${model}/requests/${queued.request_id}`;
  const deadline = Date.now() + (options.timeoutMs || 180000);
  let wait = 700;
  for (;;) {
    if (Date.now() > deadline) throw new FalError(`fal ${model}: no answer in time`);
    await sleep(wait);
    wait = Math.min(2500, wait * 1.4);
    const st = await fetch(statusUrl, { headers });
    if (!st.ok) continue;
    const s: any = await st.json();
    if (s.status === 'COMPLETED') break;
    if (s.status === 'FAILED' || s.status === 'ERROR') throw new FalError(`fal ${model}: ${s.error || 'failed'}`);
  }
  const res = await fetch(responseUrl, { headers });
  const body: any = await res.json().catch(() => null);
  if (!res.ok || !body) throw new FalError(`fal ${model}: ${res.status} ${JSON.stringify(body)?.slice(0, 300)}`);
  return body as T;
}

/** A picture as a data URI (fal reads these directly). Large pictures are reduced first. */
export async function dataUri(buffer: Buffer, maxSide = 2048): Promise<string> {
  const meta = await sharp(buffer).metadata();
  let out = buffer;
  let type = meta.format === 'png' ? 'image/png' : 'image/jpeg';
  if ((meta.width || 0) > maxSide || (meta.height || 0) > maxSide || (meta.format !== 'png' && meta.format !== 'jpeg')) {
    const s = sharp(buffer).rotate().resize({ width: maxSide, height: maxSide, fit: 'inside', withoutEnlargement: true });
    out = meta.hasAlpha ? await s.png().toBuffer() : await s.jpeg({ quality: 92 }).toBuffer();
    type = meta.hasAlpha ? 'image/png' : 'image/jpeg';
  }
  return `data:${type};base64,${out.toString('base64')}`;
}

/** The bytes of a picture fal returned (a URL or a data URI). */
export async function fetchFalImage(file: { url?: string } | string | undefined | null): Promise<Buffer> {
  const url = typeof file === 'string' ? file : file?.url;
  if (!url) throw new FalError('fal returned no picture');
  if (url.startsWith('data:')) return Buffer.from(url.slice(url.indexOf(',') + 1), 'base64');
  const res = await fetch(url);
  if (!res.ok) throw new FalError(`Couldn’t fetch the picture fal made (${res.status})`);
  return Buffer.from(await res.arrayBuffer());
}

export async function logFal(userId: Id | undefined, promptName: string, model: string, cost: number, ms: number, ok: boolean, error?: string): Promise<void> {
  if (!userId) return;
  try {
    await LLMUsage.create({ userId, promptName, llmModel: `fal/${model}`, promptTokens: 0, completionTokens: 0, totalTokens: 0, estimatedCost: cost, success: ok, errorMessage: error, requestDuration: ms });
  } catch (e) {
    console.error('[fal] Couldn’t log usage:', e);
  }
}

/** Runs a model and logs it (cost from FAL_PRICES). */
async function logged<T>(userId: Id | undefined, promptName: string, model: string, input: Record<string, unknown>, megapixels = 1, inputs = 0, timeoutMs?: number): Promise<{ out: T; cost: number }> {
  const t0 = Date.now();
  try {
    const out = await falRun<T>(model, input, { timeoutMs });
    const cost = (FAL_PRICES[model] || (() => 0))(megapixels, inputs);
    await logFal(userId, promptName, model, cost, Date.now() - t0, true);
    return { out, cost };
  } catch (error: any) {
    await logFal(userId, promptName, model, 0, Date.now() - t0, false, error?.message);
    throw error;
  }
}

// --------------------------------------------------------------------------------- Seedream 5.5

/**
 * A size Seedream will accept: the shape asked for, scaled so the total pixel count sits inside its
 * window, and rounded to whole multiples of 16 (which image models prefer).
 */
export function seedreamSize(width: number, height: number): { width: number; height: number } {
  const aspect = Math.min(SEEDREAM_LIMITS.maxAspect, Math.max(SEEDREAM_LIMITS.minAspect, width / height));
  const target = Math.min(SEEDREAM_LIMITS.maxPixels, Math.max(SEEDREAM_LIMITS.minPixels * 1.05, width * height));
  const h = Math.sqrt(target / aspect);
  const round16 = (n: number) => Math.max(16, Math.round(n / 16) * 16);
  let out = { width: round16(h * aspect), height: round16(h) };
  // Rounding can push it back under the floor; grow the short side until it clears.
  for (let i = 0; i < 8 && out.width * out.height < SEEDREAM_LIMITS.minPixels; i++) out = { width: out.width + 16, height: round16((out.width + 16) / aspect) };
  return out;
}

export interface SeedreamAsk {
  prompt: string;
  width: number;
  height: number;
  /** References Seedream redraws from: the hero photographs, and the brand mark for harmony only. */
  references?: Buffer[];
  /** PNG with transparency instead of a filled background. */
  transparent?: boolean;
  userId?: Id;
  promptName: string;
}

/** Seedream 5.5: the designed poster, words and all. Returns the picture and what it cost. */
export async function seedreamPoster(o: SeedreamAsk): Promise<{ image: Buffer; width: number; height: number; cost: number }> {
  const image_size = seedreamSize(o.width, o.height);
  const refs = (o.references || []).slice(0, 10);
  const edit = refs.length > 0;
  const input: Record<string, unknown> = {
    prompt: o.prompt,
    image_size,
    num_images: 1,
    output_format: 'png',
    enable_safety_checker: true,
    enable_watermark: false
  };
  if (edit) {
    input.image_urls = await Promise.all(refs.map((b) => dataUri(b)));
    if (o.transparent) input.background = 'transparent';
  }
  const model = edit ? FAL_MODELS.seedreamEdit : FAL_MODELS.seedream;
  const mp = (image_size.width * image_size.height) / 1e6;
  const { out, cost } = await logged<any>(o.userId, o.promptName, model, input, mp, refs.length, 240000);
  const image = await fetchFalImage(out.images?.[0] || out.image);
  return { image, width: image_size.width, height: image_size.height, cost };
}

// ------------------------------------------------------------------- Ideogram 3.0 Layerize Text

/** One line of type Ideogram measured on the poster, in the picture's own pixels. */
export interface MeasuredText {
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
  /** Degrees; 0 for ordinary horizontal type. */
  angle: number;
  align: 'left' | 'center' | 'right';
  /** Pixels. */
  fontSize: number;
  /** A multiple of the font size. */
  lineHeight: number;
  color?: string;
  bold?: boolean;
  /** Ideogram's own word for what the line is doing: "heading", "body"… */
  role?: string;
  /** The font it matched, and what else it considered — how we see whether the brand font won. */
  fontName?: string;
  fontAlternatives?: string[];
}

export interface LayerizeResult {
  /** The poster with every word taken out. */
  base: Buffer;
  texts: MeasuredText[];
  cost: number;
  /** The raw answer, kept so an unexpected shape can be read in the logs rather than guessed at. */
  raw: unknown;
}

export interface BrandFontFile {
  /** Which kind of type it is for: the headline, a secondary heading, body copy, or small print. */
  slot: 'h1' | 'h2' | 'body' | 'small';
  /** A URL fal can fetch (fonts are uploaded once and cached). */
  url: string;
  name: string;
}

const num = (...v: unknown[]): number | undefined => {
  for (const x of v) {
    const n = typeof x === 'string' ? Number(x) : x;
    if (typeof n === 'number' && Number.isFinite(n)) return n;
  }
  return undefined;
};
const str = (...v: unknown[]): string | undefined => {
  for (const x of v) if (typeof x === 'string' && x.trim()) return x.trim();
  return undefined;
};

/**
 * Ideogram returns a text block under a few different field names depending on the route, so each
 * one is read through its aliases rather than assumed. A block without a box is dropped: a position
 * we had to invent is exactly the guesswork this engine exists to remove.
 */
function readBlock(b: any, imgW: number, imgH: number): MeasuredText | null {
  if (!b || typeof b !== 'object') return null;
  const box = b.bbox || b.box || b.bounding_box || b;
  let x = num(box.x, box.left, box.x0, box.min_x);
  let y = num(box.y, box.top, box.y0, box.min_y);
  let w = num(box.width, box.w, box.x1 !== undefined && box.x0 !== undefined ? Number(box.x1) - Number(box.x0) : undefined);
  let h = num(box.height, box.h, box.y1 !== undefined && box.y0 !== undefined ? Number(box.y1) - Number(box.y0) : undefined);
  if (x === undefined || y === undefined || w === undefined || h === undefined) return null;
  // Normalised coordinates (0..1) come back from some routes; scale them to the picture.
  if (w <= 1 && h <= 1 && x <= 1 && y <= 1) {
    x *= imgW;
    y *= imgH;
    w *= imgW;
    h *= imgH;
  }
  const text = str(b.text, b.content, b.value) || '';
  const size = num(b.font_size, b.fontSize, b.size) ?? h * 0.8;
  const lh = num(b.line_height, b.lineHeight);
  const alignRaw = (str(b.alignment, b.align, b.text_align) || 'left').toLowerCase();
  const align = alignRaw.startsWith('cent') ? 'center' : alignRaw.startsWith('right') || alignRaw.startsWith('end') ? 'right' : 'left';
  const fmt = b.formatting || {};
  return {
    text,
    x,
    y,
    width: w,
    height: h,
    angle: num(b.angle, b.rotation, b.rotate) ?? 0,
    align,
    fontSize: size,
    // Ideogram may give line height in pixels or as a multiple; normalise to a multiple.
    lineHeight: lh === undefined ? 1.2 : lh > 4 ? lh / Math.max(1, size) : lh,
    color: str(b.color, b.fill, b.text_color),
    bold: !!(fmt.bold ?? b.bold ?? /bold|black|heavy/i.test(str(b.font_weight, b.weight) || '')),
    role: str(b.role, b.kind, b.type),
    fontName: str(b.font_name, b.fontName, b.font),
    fontAlternatives: Array.isArray(b.font_alternatives) ? b.font_alternatives.filter((s: unknown) => typeof s === 'string').slice(0, 8) : undefined
  };
}

/**
 * Ideogram 3.0 Layerize Text: the poster with its words removed, and every line of type measured.
 * The brand's font files go in as candidates for the match; what it actually chose comes back on
 * each block, so the engine can record whether the brand font won rather than assume it.
 */
export async function layerizeText(o: { image: Buffer; fonts?: BrandFontFile[]; userId?: Id; promptName: string }): Promise<LayerizeResult> {
  const meta = await sharp(o.image).metadata();
  const imgW = meta.width || 1024;
  const imgH = meta.height || 1280;
  const input: Record<string, unknown> = { image_url: await dataUri(o.image, 2048), output_format: 'png' };
  for (const f of o.fonts || []) {
    if (!f?.url) continue;
    input[`font_file_${f.slot}_url`] = f.url;
    if (f.name) input[`font_name_${f.slot}`] = f.name;
  }
  const { out, cost } = await logged<any>(o.userId, o.promptName, FAL_MODELS.layerize, input, 1, 0, 240000);
  const baseFile = out.background || out.base_image || out.image || out.background_image || out.images?.[0];
  const base = await fetchFalImage(baseFile);
  const blocks: any[] = out.text_blocks || out.text_containers || out.containers || out.texts || out.blocks || [];
  const texts = (Array.isArray(blocks) ? blocks : [])
    .map((b) => readBlock(b, imgW, imgH))
    .filter((t): t is MeasuredText => !!t && t.width > 2 && t.height > 2)
    .sort((a, b) => b.fontSize - a.fontSize);
  return { base, texts, cost, raw: out };
}

// ----------------------------------------------------------------------------------- cut-outs

/**
 * BiRefNet: the picture with its background removed (PNG with transparency). Used only when a named
 * real person's own face has to be on the poster, where a redrawn likeness would not do.
 */
export async function removeBackground(o: { image: Buffer; userId?: Id; promptName: string }): Promise<Buffer> {
  const { out } = await logged<any>(o.userId, o.promptName, FAL_MODELS.birefnet, {
    image_url: await dataUri(await sharp(o.image).rotate().jpeg({ quality: 92 }).toBuffer()),
    model: 'General Use (Heavy)',
    operating_resolution: '1024x1024',
    output_format: 'png',
    refine_foreground: true
  });
  return fetchFalImage(out.image || out.images?.[0]);
}

/** Settings › AI › Test: a cheap call that proves the key works (background removal on a tiny picture). */
export async function falTest(): Promise<{ ok: boolean; message: string }> {
  const png = await sharp({ create: { width: 64, height: 64, channels: 3, background: '#ffffff' } })
    .composite([{ input: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><circle cx="32" cy="32" r="18" fill="#c00"/></svg>') }])
    .png()
    .toBuffer();
  await falRun(FAL_MODELS.birefnet, { image_url: await dataUri(png), model: 'General Use (Light)', output_format: 'png' }, { timeoutMs: 60000 });
  return { ok: true, message: 'fal.ai key works (BiRefNet answered).' };
}
