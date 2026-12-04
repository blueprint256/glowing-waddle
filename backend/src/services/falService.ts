import mongoose from 'mongoose';
import sharp from 'sharp';
import { LLMUsage } from '../models/LLMUsage';
import { getProviderKey } from './llmService';
import { htmlSkeleton, readMeasuredText, readOverlayHtml, shapeOf, type MeasuredText } from '../design/measuredText';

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
  seedreamLayerize: 'bytedance/seedream/v5.5/layerize',
  birefnet: 'fal-ai/birefnet/v2'
} as const;

/**
 * US$ per call (fal's posted prices, read December 2026). Seedream charges per output picture by
 * resolution tier, plus an input fee for each reference; Ideogram's layerize is a flat fee however
 * much type the poster carries, which at four or five blocks is the cheaper shape, not the dearer
 * one.
 *
 * The tier boundary used to be written here as 1.6 megapixels at 4.05 cents, and both halves of
 * that were wrong. fal's own pages now put the step at about 2.6 megapixels, and then disagree with
 * each other about what is above it: the edit page says 5.25 cents and the layerize page says 4.05.
 * Each is believed about its own endpoint, and where there is doubt the dearer figure is used,
 * because a budget that guesses low is the one that hurts. None of this is live yet — a 1024x1280
 * poster is 1.31 megapixels and sits in the 3-cent tier whichever boundary is right — but it would
 * bite the moment a larger format is asked for.
 */
export const SEEDREAM_INPUT_FEE = 0.012;
const SEEDREAM_TIER_1 = 2601123;
const SEEDREAM_TIER_2 = 4624220;
/** Per output picture, for the text-to-image and edit endpoints. */
export const seedreamRate = (mp: number): number => {
  const px = mp * 1e6;
  if (px <= SEEDREAM_TIER_1) return 0.03;
  return px <= SEEDREAM_TIER_2 ? 0.0525 : 0.1185;
};
/** Per output picture — base image included — for the layerize endpoint, which posts its own rate. */
export const seedreamLayerizeRate = (mp: number): number => (mp * 1e6 <= 2610000 ? 0.03 : 0.0405);
export const FAL_PRICES: Record<string, (megapixels: number, inputs?: number) => number> = {
  [FAL_MODELS.seedream]: (mp, inputs = 0) => seedreamRate(mp) + inputs * SEEDREAM_INPUT_FEE,
  [FAL_MODELS.seedreamEdit]: (mp, inputs = 0) => seedreamRate(mp) + inputs * SEEDREAM_INPUT_FEE,
  // Here the second argument is the number of pictures that came back, not the number that went in:
  // layerize bills for every output, and the base image is one of them. The count is only known
  // once the call returns, so this is applied afterwards rather than estimated in advance.
  [FAL_MODELS.seedreamLayerize]: (mp, outputs = 1) => SEEDREAM_INPUT_FEE + Math.max(1, outputs) * seedreamLayerizeRate(mp),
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
    watermark: false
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

export type { MeasuredText };
export { shapeOf, htmlSkeleton };

export interface LayerizeResult {
  /** The poster with every word taken out. */
  base: Buffer;
  texts: MeasuredText[];
  cost: number;
  /** The raw answer, kept so an unexpected shape can be read in the logs rather than guessed at. */
  raw: unknown;
  /** The overlay HTML's tags and style, with every word stripped out. */
  styleHtml: string;
}

export interface BrandFontFile {
  /** Which kind of type it is for: the headline, a secondary heading, body copy, or small print. */
  slot: 'h1' | 'h2' | 'body' | 'small';
  /** A URL fal can fetch (fonts are uploaded once and cached). */
  url: string;
  name: string;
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
  // The route takes a picture of at most 10 MB, so the poster goes in as a JPEG rather than as the
  // PNG Seedream returned; nothing here depends on the alpha channel.
  const jpeg = await sharp(o.image).jpeg({ quality: 92 }).toBuffer();
  const input: Record<string, unknown> = { image_url: await dataUri(jpeg, 2048) };
  for (const f of o.fonts || []) {
    // A file and a name for the same tier are refused: the file is what carries the brand's own
    // typeface, so it wins and the name is only sent when there is no file to send.
    if (f?.url) input[`font_file_${f.slot}_url`] = f.url;
    else if (f?.name) input[`font_name_${f.slot}`] = f.name;
  }
  const { out, cost } = await logged<any>(o.userId, o.promptName, FAL_MODELS.layerize, input, 1, 0, 240000);
  const base = await fetchFalImage(out.image || out.background || out.base_image || out.images?.[0]);
  // The overlay HTML is the better answer and is read first: it states each line's size, weight,
  // colour and font slot. The measured containers carry boxes and nothing else, so they stand in
  // only when there is no overlay.
  const blocks = out.text_containers || out.text_blocks || out.containers || out.texts || out.blocks || [];
  const texts = readOverlayHtml(out.text_html, imgW, imgH);
  if (!texts.length) texts.push(...readMeasuredText(blocks, imgW, imgH));
  // The overlay HTML, as tags and style only: where the containers state no size, colour or face,
  // this is where they are, and it can be written to a log without a poster's words going with it.
  return { base, texts, cost, raw: out, styleHtml: htmlSkeleton(out.text_html) };
}

/** One piece Seedream pulled out of a poster. */
export interface SeedreamLayer {
  /** The layer itself, a transparent PNG; for the base it is the plate everything sat on. */
  image: Buffer;
  url: string;
  zIndex?: number;
  name?: string;
  description?: string;
  /** Pixel box in the original, when the layer reports one. */
  box?: { left: number; top: number; right: number; bottom: number } | null;
  /** Rich-text OCR, present only on text layers and only when it was asked for. */
  text?: SeedreamOcr | null;
}

/**
 * What Seedream says about a text layer.
 *
 * Note what is *not* here: a font size. The published fields are per-line boxes, a foreground
 * colour, a handful of style booleans and a nearest-font guess, and the vendor calls the fonts
 * approximations. Anything that needs a size has to derive it from the line's box height, which
 * moves with whichever ascenders and descenders happen to be in the words.
 */
export interface SeedreamOcr {
  text: string;
  lines: {
    box: { left: number; top: number; right: number; bottom: number } | null;
    runs: { text: string; style: Record<string, unknown> }[];
  }[];
}

const asBox = (b: any): { left: number; top: number; right: number; bottom: number } | null => {
  // Boxes arrive either as four-number arrays or as named corners, under `absolute` or at the top
  // level, and the published schema is thin enough that it is not worth betting on one shape.
  const raw = b?.absolute ?? b?.bounding_box?.absolute ?? b?.bounding_box ?? b;
  if (Array.isArray(raw) && raw.length >= 4) return { left: +raw[0], top: +raw[1], right: +raw[2], bottom: +raw[3] };
  if (raw && typeof raw === 'object' && 'left' in raw) return { left: +raw.left, top: +raw.top, right: +raw.right, bottom: +raw.bottom };
  return null;
};

const asOcr = (t: any): SeedreamOcr | null => {
  if (!t) return null;
  const lines = Array.isArray(t.lines) ? t.lines : [];
  return {
    text: String(t.text ?? ''),
    lines: lines.map((l: any) => ({
      box: asBox(l?.bounding_box ?? l?.box),
      runs: (Array.isArray(l?.runs) ? l.runs : []).map((r: any) => ({ text: String(r?.text ?? ''), style: (r?.style ?? {}) as Record<string, unknown> }))
    }))
  };
};

/**
 * Seedream 5.5's own layer decomposition: one poster in, an inpainted base plate plus a transparent
 * PNG per element out, with rich-text OCR on the text layers when asked for.
 *
 * This exists to be measured, not yet to be used. On paper it does what Ideogram's layerize does for
 * the engine today, and the documents say two things that decide whether it could replace it — and
 * the documents do not actually answer either. Billing is per returned picture, so `maxImages` is
 * the cost dial and is deliberately not defaulted to the vendor's 30, which at our rate would be
 * most of a dollar a call. And the base is described everywhere as inpainted, but one published
 * hands-on run left a button's text baked into it, which for us would mean setting our words over
 * ghost type.
 *
 * The raw response is returned alongside the parsed layers on purpose: the field names here are
 * read defensively from thin documentation, and the probe's first job is to find out what really
 * comes back.
 */
export async function seedreamLayerize(o: {
  image: Buffer;
  /** Total pictures back, base included. Range 2 to 100; every one of them is billed. */
  maxImages?: number;
  /** Guides what becomes a layer. Supports <bbox>l t r b</bbox> tags in thousandths. */
  prompt?: string;
  ocr?: boolean;
  userId?: Id;
  promptName: string;
}): Promise<{ base: SeedreamLayer | null; layers: SeedreamLayer[]; cost: number; raw: any }> {
  const meta = await sharp(o.image).metadata();
  const mp = ((meta.width || 1024) * (meta.height || 1280)) / 1e6;
  const jpeg = await sharp(o.image).jpeg({ quality: 92 }).toBuffer();
  const input: Record<string, unknown> = {
    image_url: await dataUri(jpeg, 2048),
    max_images: Math.min(100, Math.max(2, o.maxImages ?? 6)),
    enable_text_recognition: o.ocr !== false,
    output_format: 'png'
  };
  if (o.prompt) input.prompt = o.prompt;

  const t0 = Date.now();
  let out: any;
  try {
    out = await falRun<any>(FAL_MODELS.seedreamLayerize, input, { timeoutMs: 300000 });
  } catch (error: any) {
    await logFal(o.userId, o.promptName, FAL_MODELS.seedreamLayerize, 0, Date.now() - t0, false, error?.message);
    throw error;
  }

  const raw: any[] = Array.isArray(out?.layers) ? out.layers : Array.isArray(out?.images) ? out.images : [];
  // Billed on what came back, not on what was asked for, because a decomposition that finds fewer
  // elements than `max_images` allows returns fewer pictures and costs correspondingly less.
  const cost = FAL_PRICES[FAL_MODELS.seedreamLayerize](mp, raw.length);
  await logFal(o.userId, o.promptName, FAL_MODELS.seedreamLayerize, cost, Date.now() - t0, true);

  const parsed: SeedreamLayer[] = [];
  for (const l of raw) {
    const img = l?.image ?? l;
    const url = String(img?.url ?? '');
    if (!url) continue;
    parsed.push({
      image: await fetchFalImage(img),
      url,
      zIndex: typeof l?.z_index === 'number' ? l.z_index : undefined,
      name: l?.name ? String(l.name) : undefined,
      description: l?.description ? String(l.description) : undefined,
      box: asBox(l?.bounding_box),
      text: asOcr(l?.text_recognition)
    });
  }
  // The base is documented as first, and as the one opaque picture among transparent ones; first is
  // used, since trusting the stated order is cheaper than inspecting alpha, and the probe will say
  // soon enough if the order is not what the page claims.
  const base = parsed.length ? parsed[0] : null;
  return { base, layers: parsed.slice(1), cost, raw: out };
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
