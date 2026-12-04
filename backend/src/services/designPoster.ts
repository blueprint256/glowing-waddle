import sharp from 'sharp';
import mongoose from 'mongoose';
import { uploadBufferToS3 } from '../utils/s3Service';
import { callClaudeTool, DESIGN_MODELS } from '../design/claude';
import { brandText, copyWithoutAI } from '../design/brief';
import { cleanCopy, sceneDoc, sceneTemplate, separateText, keepGutters, brandColors, type SceneDoc } from '../design/scene';
import { COPY_SYSTEM, COPY_TOOL, POSTER, composeDirection, copyPrompt, directionName, directionText, measuredScene, posterPrompt, brandFontShare, typeBrief } from '../design/poster';
import { brandFamilyNames, brandFontFiles } from './designFonts';
import { inkFromDesign } from './designInk';
import { FAL_MODELS, FAL_PRICES, layerizeText, seedreamPoster, shapeOf, type BrandFontFile } from './falService';
import type { BrandKit, DesignTemplate, DesignText, FormatId, PhotoSlot, SponsorSlot } from '../design/types';

type Id = mongoose.Types.ObjectId;

/**
 * Poster options (docs/DESIGN_ENGINE.md). Once per run, then once per option:
 *
 *  0. the words are written from the brief — a language model doing a language job, not reading a
 *     picture — and every option carries the same facts;
 *  1. Seedream 5.5 designs the poster around those exact words, with the real photographs as
 *     references and the brand palette in the prompt, and the foot of the poster left clear;
 *  2. Ideogram 3.0 measures the type it drew and hands back the poster without words, with the
 *     brand's own font files offered for the match;
 *  3. the engine sets the real words into those measurements in the brand's fonts and colours, and
 *     puts the real logo files in the band that was kept clear.
 *
 * About 13 US cents an option. An option whose design or measurement fails is left out rather than
 * guessed at: there is no step here that invents a position.
 */

export interface PosterInput {
  brief: string;
  caption: string;
  kit: BrandKit;
  format: FormatId;
  photos: { slot: PhotoSlot; buffer: Buffer; description?: string }[];
  sponsors: SponsorSlot[];
  campaignLogoIds: string[];
  campaign?: string;
  voice: { sector?: string; tone?: string } | null;
  count: number;
  /** A ceiling on what one poster may spend (US$): fewer options are made rather than overspending. */
  budget?: number;
  /** No photograph was given and the person asked for imagery: Seedream invents it as it designs. */
  inventPhoto?: boolean;
  /** Words already written (a redesign keeps the poster's facts exactly and only draws it again). */
  copy?: DesignText;
  /** What to do differently, from the person's own words, added to each option's direction. */
  note?: string;
  apiKey: string | null;
  userId: Id;
  today?: Date;
  log: (name: string, model: string, usage: { input: number; output: number; cacheRead?: number; cacheWrite?: number }, cost: number, ms: number, ok?: boolean, error?: string) => Promise<void>;
}

export interface PosterOption {
  doc: SceneDoc;
  design: DesignTemplate;
  why: string;
  /** The designed poster before its words were taken out, kept for the record and the review. */
  conceptUrl?: string;
  /** What this option cost to make (US$). */
  cost: number;
  /** The share of measured lines that kept one of the brand's own typefaces, or null when the
   *  measurement doesn't say which face it used. */
  brandFonts: number | null;
}

/**
 * As many detail lines as the brief has facts, within what a poster can hold.
 *
 * This was a hard ceiling of three, counted by a pattern that matched only dates and times. A gala
 * brief carrying a date, a time, a venue, a dress code, two ticket prices and an address to reply
 * to scored three, so the writer was told to give three, and it dropped the dress code and both
 * prices. A poster for a ticketed event with no ticket price on it is not a poster, and nothing
 * downstream was at fault: the number was decided here, before a word was written.
 *
 * So the count now follows the brief's own shape. People put the facts of an event one to a line,
 * under whatever prose they wrote about the look of it, and those lines are what this counts: short
 * ones that do not end as a sentence does. A brief written as a single paragraph has none, and
 * falls back to the old pattern. The ceiling stands, because `details` is one layer set at one size
 * and a poster that lists ten things is a flyer, but at six rather than three it no longer throws
 * away facts the reader needs to act on.
 */
const DETAIL_CEILING = 6;
export const detailCount = (brief: string): number => {
  const hits = (brief.match(/\b(date|time|venue|place|where|when)\s*:|\b(mon|tues|wednes|thurs|fri|satur|sun)day\b|\d{1,2}(:\d{2})?\s*(am|pm)|\b\d{1,2}\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)/gim) || []).length;
  const listed = brief
    .split(/\n/)
    .map((l) => l.trim())
    .filter((l) => l.length >= 3 && l.length <= 90 && !/[.?!]$/.test(l)).length;
  return Math.max(2, Math.min(DETAIL_CEILING, Math.max(hits, listed)));
};

/**
 * The words, written once for the whole run. Without an Anthropic key the brief is read into copy in
 * code instead (design/brief.ts) — shorter and plainer, but every fact still the brief's own.
 */
export async function posterCopy(input: PosterInput): Promise<DesignText> {
  const plain = () => copyWithoutAI(input.brief, input.campaign);
  if (!input.apiKey) return plain();
  const started = Date.now();
  try {
    const res = await callClaudeTool<any>({
      apiKey: input.apiKey,
      model: DESIGN_MODELS.quick,
      system: COPY_SYSTEM,
      context: brandText(input.kit),
      prompt: copyPrompt({
        brief: input.brief,
        caption: input.caption,
        brandName: input.kit.name,
        campaign: input.campaign,
        sector: input.voice?.sector,
        tone: input.voice?.tone,
        details: detailCount(input.brief),
        today: input.today || new Date()
      }),
      tool: COPY_TOOL,
      maxTokens: 1200
    });
    await input.log('Design · words', `anthropic/${res.model}`, res.usage, res.cost, Date.now() - started);
    const copy = cleanCopy(res.input);
    return copy.headline ? copy : plain();
  } catch (error: any) {
    await input.log('Design · words', `anthropic/${DESIGN_MODELS.quick}`, { input: 0, output: 0 }, 0, Date.now() - started, false, error?.message);
    console.error('[design] The copywriter failed; reading the brief in code instead:', error?.message);
    return plain();
  }
}

/** The references Seedream redraws from, in the order they matter. */
export async function references(input: PosterInput): Promise<Buffer[]> {
  // Two photographs at most. References are charged for one by one and they compete with each
  // other: a model given ten images honours none of them.
  const photos = input.photos.slice(0, 2);
  return Promise.all(photos.map((p) => sharp(p.buffer).rotate().resize({ width: 1280, height: 1280, fit: 'inside' }).jpeg({ quality: 90 }).toBuffer()));
}

interface OneAsk {
  input: PosterInput;
  copy: DesignText;
  refs: Buffer[];
  fonts: BrandFontFile[];
  families: string[];
  index: number;
}

/** One option: designed, measured, and set in the brand's own type. Null when a step fails. */
async function onePoster(a: OneAsk): Promise<PosterOption | null> {
  const { input, copy } = a;
  // A direction composed for this option: an approach, a way with the type, something to do with
  // the photograph, a surface, a structure, an accent (design/poster.ts › DIRECTION).
  const direction = composeDirection();
  let cost = 0;

  // 1) The design.
  let drawn: { image: Buffer; width: number; height: number };
  try {
    const out = await seedreamPoster({
      prompt: posterPrompt({
        copy,
        brandName: input.kit.name,
        sector: input.voice?.sector,
        mood: input.voice?.tone,
        colors: brandColors(input.kit),
        photos: a.refs.length,
        inventPhoto: !a.refs.length && !!input.inventPhoto,
        partners: input.sponsors.length,
        direction: input.note ? `${input.note}\n  ${directionText(direction)}` : directionText(direction),
        type: typeBrief(input.kit)
      }),
      width: POSTER.width,
      height: POSTER.height,
      references: a.refs,
      userId: input.userId,
      promptName: 'Design · poster'
    });
    cost += out.cost;
    drawn = out;
  } catch (error: any) {
    console.error('[design] Seedream failed:', error?.message);
    return null;
  }
  const conceptUrl = await uploadBufferToS3(await sharp(drawn.image).jpeg({ quality: 85 }).toBuffer(), 'image/jpeg', 'design-backgrounds').catch(() => undefined);

  // 2) The measurement.
  let measured: Awaited<ReturnType<typeof layerizeText>>;
  try {
    measured = await layerizeText({ image: drawn.image, fonts: a.fonts, userId: input.userId, promptName: 'Design · type measurement' });
    cost += measured.cost;
  } catch (error: any) {
    console.error('[design] The type measurement failed:', error?.message);
    await input.log('Design · type measurement', 'fal/ideogram-layerize', { input: 0, output: 0 }, 0, 0, false, `${error?.message} · poster: ${conceptUrl}`.slice(0, 1900));
    return null;
  }
  if (!measured.texts.length) {
    // A poster we can't measure is a poster we'd have to guess a layout for, which is the one thing
    // this engine doesn't do. The option is dropped, the picture kept, and the answer's shape (field
    // names only, never a poster's words) written down so the reader can be fixed against it.
    await input.log(
      'Design · type measurement',
      'fal/ideogram-layerize',
      { input: 0, output: 0 },
      measured.cost,
      0,
      false,
      `No type measured · shape: ${shapeOf(measured.raw)} · poster: ${conceptUrl}`.slice(0, 1900)
    );
    return null;
  }

  // 3) The scene: our words, in the brand's type, at the measured places.
  const base = await sharp(measured.base).resize(drawn.width, drawn.height, { fit: 'fill' }).jpeg({ quality: 92 }).toBuffer();
  // The colour of a word is the design's decision, so it is read off the design itself rather than
  // taken on trust from the measurement, which can report a container's colour or none at all.
  measured.texts = await inkFromDesign(drawn.image, measured.texts, drawn.width, drawn.height, base);

  const scene = measuredScene({
    texts: measured.texts,
    imageWidth: drawn.width,
    imageHeight: drawn.height,
    copy,
    kit: input.kit,
    partners: input.sponsors.length
  });
  if (!scene) return null;
  const social = input.kit.contact?.social?.trim();
  const web = input.kit.contact?.web?.trim().replace(/^https?:\/\//, '').replace(/\/$/, '');
  const bare = (v?: string) => (v || '').toLowerCase().replace(/^@/, '').replace(/^www\./, '');
  if (social) scene.copy.social = social;
  // A handle and a website that are the same thing print twice and read as a mistake.
  if (web && bare(web) !== bare(social)) scene.copy.web = web;
  separateText(scene);
  keepGutters(scene);

  const art = { url: await uploadBufferToS3(base, 'image/jpeg', 'design-backgrounds'), width: drawn.width, height: drawn.height };
  const id = `poster-${Date.now().toString(36)}${a.index}`;
  const primary = input.kit.logos.find((l) => l.role === 'primary');
  const doc = sceneDoc({
    id,
    format: input.format,
    scene,
    art,
    photos: [],
    sponsors: input.sponsors,
    primaryLogo: primary?.id || '',
    campaignLogos: input.campaignLogoIds,
    conceptUrl,
    references: input.photos.map((p) => p.slot),
    // The measurement, saved with the poster. The design and its measurement are what a run costs;
    // everything after them is arithmetic and a headless browser. Keeping the lines as they were
    // measured turns this run into a case we can rebuild through changed code for nothing, as often
    // as it takes, instead of paying for a new design to find out whether a fix worked.
    measured: measured.texts
  });
  const brandFonts = brandFontShare(measured.texts, a.families, a.fonts.map((f) => f.slot));
  // Whether the brand's own typeface won the match is the one number that says if the font chain is
  // working, so it is recorded on every poster rather than assumed — and recorded as unknown when
  // the measurement doesn't name the face it used. The style of the overlay HTML goes with it,
  // because that is where a route that states no size or face on its containers states them.
  const match = brandFonts === null ? 'not stated by the measurement' : `${Math.round(brandFonts * 100)}% of ${measured.texts.length} lines`;
  const sizes = measured.texts.slice(0, 6).map((t) => `${Math.round(t.fontSize)}px/${t.tier || t.fontName || '?'}`).join(', ');
  await input.log(
    'Design · brand type match',
    'fal/ideogram-layerize',
    { input: 0, output: 0 },
    0,
    0,
    true,
    `brand face: ${match} · lines: ${sizes} · shape: ${shapeOf(measured.raw)} · style: ${measured.styleHtml}`.slice(0, 1900)
  );
  return { doc, design: sceneTemplate(scene, id, input.format, doc.photos), why: directionName(direction), conceptUrl, cost, brandFonts };
}

/**
 * The options for one poster, made side by side. Those that fail are left out; the pipeline falls
 * back to a plain poster built in code if none survive.
 */
export async function posterOptions(input: PosterInput): Promise<{ options: PosterOption[]; copy: DesignText; cost: number }> {
  const asked = Math.max(1, Math.min(4, input.count));
  // What an option costs is known before anything is spent, so a budget takes options off the run
  // rather than stopping it part-way with half the money gone and nothing to show.
  const perOption = FAL_PRICES[FAL_MODELS.seedreamEdit](1.31, Math.min(2, input.photos.length)) + FAL_PRICES[FAL_MODELS.layerize](1);
  const n = input.budget ? Math.max(1, Math.min(asked, Math.floor(input.budget / perOption))) : asked;
  if (n < asked) console.error(`[design] Budget of $${input.budget} allows ${n} of ${asked} options at $${perOption.toFixed(3)} each.`);
  const [copy, refs, fonts] = await Promise.all([
    input.copy?.headline ? Promise.resolve(input.copy) : posterCopy(input),
    references(input),
    brandFontFiles(input.kit).catch(() => [] as BrandFontFile[])
  ]);
  const families = brandFamilyNames(input.kit);
  if (!fonts.length) console.error('[design] No brand font file could be published; the type measurement will match against Ideogram’s own faces.');
  const made = await Promise.all(
    Array.from({ length: n }, (_, i) =>
      onePoster({ input, copy, refs, fonts, families, index: i }).catch((e) => {
        console.error('[design] Option failed:', e?.message);
        return null;
      })
    )
  );
  const options = made.filter((o): o is PosterOption => !!o);
  return { options, copy, cost: options.reduce((t, o) => t + o.cost, 0) };
}
