import sharp from 'sharp';
import type mongoose from 'mongoose';
import { FAL_MODELS, FAL_PRICES, SEEDREAM_INPUT_FEE, seedreamLayerize, seedreamPoster } from './falService';
import { uploadBufferToS3 } from '../utils/s3Service';
import { loadPicture } from './postPicture';
import { coverage, matchLogo, type Grey } from '../design/logoMatch';
import { judgeControl, judgeLogo, type LogoJudgement, type LogoVerdict } from './logoJudge';
import { checkPlate, readText, sameLine, type PlateCheck } from './textRead';
import { getProviderKey } from './llmService';
import { boxPixels } from '../design/inkColour';
import type { Box, SceneDoc } from '../design/scene';
import type { LogoAsset } from '../design/types';

type Id = mongoose.Types.ObjectId;

/**
 * Two measurements, taken before an architecture is built on them.
 *
 * The proposal is to let the image model finish the poster itself: draw it with space kept for the
 * logos, then be handed the real logo files and asked to place them, with our part reduced to
 * checking the result. That rests on two claims, and neither is settled by what the model's makers
 * publish. Their figure is about preserving regions it was *not* asked to change across repeated
 * edits; a logo being placed is the region it *is* asked to change, drawn afresh from a reference.
 * And their text scores say nothing about whether a venue name with a comma in it survives.
 *
 * So rather than argue about it: place the logos and measure the marks against the real files, and
 * draw a few posters whose copy is hard on purpose and read what comes back. Both are cheap, and
 * between them they decide whether the idea is worth building.
 */

/** What one logo came back as. */
export interface LogoProbe {
  name: string;
  role: string;
  /** The slot in the poster this mark was asked to go in. */
  box: Box;
  /**
   * The judgement that counts: a model is shown the crop and the real file and says whether this is
   * still the logo, after describing what it can actually see in the crop.
   */
  judgement?: LogoJudgement;
  /** The judgement's verdict, or 'unread' when there was no key to ask with. */
  verdict: LogoVerdict | 'unread';
  /**
   * Diagnostics, and nothing more. The correlation decided this question four times and was wrong
   * four times; it is kept because it costs nothing and `covered` still usefully says whether
   * anything at all was placed, but it no longer carries a verdict.
   */
  pixels: { score: number; covered: number };
  /** The mark as it came back, and the real file, both at the same size, for looking at. */
  gotUrl: string;
  wantUrl: string;
}

/** The judge, checked against a pairing that is wrong on purpose. */
export interface LogoControl extends LogoJudgement {
  /** The crop that was shown. */
  of: string;
  /** The logo it was falsely presented as. */
  against: string;
  /** False means this run's other answers mean nothing: the judge agreed with whatever it saw. */
  passed: boolean;
}

export interface LogoProbeResult {
  /** The poster the model drew, before the logos went in. */
  beforeUrl: string;
  /** What came back with the logos placed. */
  afterUrl: string;
  logos: LogoProbe[];
  /** Whether the judge was awake, measured rather than assumed. */
  control?: LogoControl;
  cost: number;
  /** What the reading cost, separately from what the placement cost. */
  judgeCost: number;
  prompt: string;
  /** Everything but the call that spends, for telling our faults from the model's. */
  dry?: true;
  /** A picture already paid for, scored again rather than placed again. */
  measured?: string;
}

/** Greyscale raw pixels of a region of an image, for the match. */
async function greyOf(image: Buffer, at?: { left: number; top: number; width: number; height: number }): Promise<Grey> {
  let pipe = sharp(image).flatten({ background: '#ffffff' });
  if (at) pipe = pipe.extract(at);
  const { data, info } = await pipe.greyscale().raw().toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}

/** The instruction. Figure numbering is the model's own convention for its reference images. */
export function logoPrompt(names: string[]): string {
  const figures = names.map((n, i) => `Figure ${i + 2} is the ${n} logo`).join('; ');
  return [
    'Figure 1 is a finished poster with the words LOGO and PARTNER 1, PARTNER 2 and so on marking where logos belong.',
    `${figures}.`,
    'Place each logo exactly where its marker word is, at the size the marker was set at, and remove the marker words entirely.',
    'Reproduce every logo exactly as supplied: the same shapes, the same letterforms, the same proportions and the same colours. A logo is a trademark — do not redraw it, restyle it, add effects to it, or change any part of it.',
    'Change nothing else in the poster: every other word, the photography, the colours and the composition stay exactly as they are.'
  ].join(' ');
}

/**
 * The logos placed into a poster by the model that drew it, read against the real files.
 *
 * The poster used is the design as it was drawn, with its marker words still on it, because that is
 * what the proposed pipeline would hand over. Each mark that comes back is shown to a model beside
 * the file it was meant to be, which describes what it can see and then judges it (services/
 * logoJudge.ts says why that replaced the arithmetic). Every crop is still written out at a size
 * worth looking at, because a logo is finally the eye's call, and the run carries a control so the
 * reading can be disbelieved when it should be.
 */
export async function probeLogoComposite(
  doc: SceneDoc,
  logos: { name: string; role: string; asset: LogoAsset; box: Box }[],
  userId: Id,
  dry = false,
  measureUrl?: string
): Promise<LogoProbeResult> {
  if (!doc.conceptUrl) throw new Error('This poster has no design on file to place logos into.');
  if (!logos.length) throw new Error('No logos to place.');
  const design = await loadPicture(doc.conceptUrl).then((p) => p.buffer);
  const files = await Promise.all(logos.map((l) => loadPicture(l.asset.url).then((p) => p.buffer)));

  const prompt = logoPrompt(logos.map((l) => l.name));
  // A dry run does everything but the one call that spends: it fetches the design and the logo
  // files, measures each mark against itself, and writes out the crops. If that passes, whatever
  // goes wrong on a real run is the model's end, not ours — which is worth knowing for nothing.
  // A picture already paid for, read again. Getting the check right has taken several attempts and
  // should not cost another placement: the result of a run can be re-read as often as it takes, for
  // the price of the reading alone.
  const { image, width, height, cost } = measureUrl
    ? await loadPicture(measureUrl).then(async (p) => {
        const meta = await sharp(p.buffer).metadata();
        return { image: p.buffer, width: meta.width || 1024, height: meta.height || 1280, cost: 0 };
      })
    : dry
    ? { image: design, width: doc.background?.width || 1024, height: doc.background?.height || 1280, cost: 0 }
    : await seedreamPoster({
        prompt,
        width: doc.background?.width || 1024,
        height: doc.background?.height || 1280,
        references: [design, ...files],
        userId,
        promptName: 'Probe · logos placed by the designer'
      });

  // No key means no judge. The probe still runs and still writes out the crops, because looking at
  // them is the fallback that always works — it just says plainly that nothing read them.
  const apiKey = await getProviderKey('anthropic').catch(() => null);

  const out: LogoProbe[] = [];
  const crops: { placed: Buffer; real: Buffer; name: string }[] = [];
  let judgeCost = 0;
  for (let i = 0; i < logos.length; i++) {
    const l = logos[i];
    // A little wider than the slot, because the model places the mark where it judges best and the
    // question is whether the mark is right, not whether it landed on our pixel. Only a little,
    // though: a generous crop fills up with the poster's own furniture, and the mark it is meant to
    // be about ends up a small part of what is being looked at.
    const pad = 0.1;
    const box: Box = {
      x: Math.max(0, l.box.x - l.box.w * pad),
      y: Math.max(0, l.box.y - l.box.h * pad * 2),
      w: Math.min(100, l.box.w * (1 + pad * 2)),
      h: Math.min(100, l.box.h * (1 + pad * 4))
    };
    const region = await greyOf(image, boxPixels(box, width, height));
    const m = matchLogo(region, await greyOf(files[i]));
    // Large enough to read a wordmark in: a logo judged from a thumbnail is judged on its outline.
    const side = 640;
    const [got, ref] = await Promise.all([
      sharp(image).extract(boxPixels(box, width, height)).resize(side, null, { fit: 'inside' }).png().toBuffer(),
      sharp(files[i]).flatten({ background: '#ffffff' }).resize(side, null, { fit: 'inside' }).png().toBuffer()
    ]);
    crops.push({ placed: got, real: ref, name: l.name });
    const judgement = apiKey ? await judgeLogo({ apiKey, placed: got, real: ref, name: l.name, userId }) : undefined;
    if (judgement) judgeCost += judgement.cost;
    out.push({
      name: l.name,
      role: l.role,
      box: l.box,
      judgement,
      verdict: judgement ? judgement.verdict : 'unread',
      pixels: { score: Number(m.score.toFixed(3)), covered: Number(coverage(region).toFixed(3)) },
      gotUrl: await uploadBufferToS3(got, 'image/png', 'design-backgrounds'),
      wantUrl: await uploadBufferToS3(ref, 'image/png', 'design-backgrounds')
    });
  }

  // The judge, shown one mark beside a logo it is not. This needs two logos to arrange, which is
  // the normal case here; with one, the run says so rather than quietly going unchecked.
  let control: LogoControl | undefined;
  if (apiKey && crops.length > 1) {
    const c = await judgeControl({
      apiKey,
      placed: crops[0].placed,
      wrong: crops[1].real,
      wrongName: crops[1].name,
      userId
    }).catch(() => null);
    if (c) {
      judgeCost += c.cost;
      control = { ...c, of: crops[0].name, against: crops[1].name };
    }
  }

  return {
    beforeUrl: doc.conceptUrl,
    afterUrl: await uploadBufferToS3(await sharp(image).jpeg({ quality: 92 }).toBuffer(), 'image/jpeg', 'design-backgrounds'),
    logos: out,
    control,
    cost,
    judgeCost: Number(judgeCost.toFixed(5)),
    prompt,
    dry: dry || undefined,
    measured: measureUrl || undefined
  };
}

// ------------------------------------------------------------------------------- words, as drawn

/**
 * Copy chosen to be hard in the ways a club's poster is hard.
 *
 * Not nonsense: every line here is the kind of thing that actually goes on an invitation, and each
 * one is a different way for drawn type to go wrong — a date whose digits must all be right, a time
 * with a colon and a meridiem, a place name with a comma and two proper nouns, a word with an
 * accent, an ampersand, a hyphen, and a number that reads differently if a digit moves.
 */
export const HARD_COPY = {
  headline: 'Coffee & Cake Morning',
  subhead: 'Rotaract Club of Kampala East invites you',
  details: ['Saturday 18 December 2026', '6:00 pm – 9:30 pm', 'The Innovation Hub, Kampala'],
  cta: 'RSVP by 11 December'
};

export interface TextProbeResult {
  /** Exactly what the model was asked to draw, line by line. */
  asked: string[];
  /** What it drew, one URL per attempt, in order. */
  posters: { url: string; cost: number }[];
  cost: number;
  prompt: string;
}

/**
 * The brief for a text probe: a plain poster, the words stated exactly, nothing else to judge.
 *
 * The count is stated, and surplus is forbidden by name, because that is the fault the first three
 * posters actually had. None of them misspelled a line it was asked for — every character of every
 * requested line came back right. Two of the three added something nobody asked for: one invented a
 * word ("Resperuatly"), the other set the club's name twice and misspelled the second copy
 * ("Rotapact"). The model spells what it is given and invents what it isn't, so the instruction
 * worth strengthening is the one about surplus, not the one about accuracy.
 */
export function textPrompt(lines: string[]): string {
  return [
    'A clean, modern event poster, portrait, on a plain pale background with a simple geometric shape or two. No photograph, no logo, no emblem of any kind.',
    `Set exactly these ${lines.length} lines of text, spelled exactly as written, each on its own line:`,
    ...lines.map((l) => `  "${l}"`),
    'Every character matters: the digits of the date, the colon and the meridiem in the time, the comma in the place name, the ampersand, the dash. Do not abbreviate, reword, translate or reorder anything.',
    `The poster must carry those ${lines.length} lines and no other text whatsoever. Do not set any line twice. Do not add a sign-off, a greeting, a closing word, a tagline, a caption, a label, a web address, a price, a decorative word or any other text of your own, anywhere on the poster, at any size. If you are unsure whether something belongs, leave it out: ${lines.length} lines, nothing more.`
  ].join('\n');
}

/**
 * A few posters drawn from copy that is hard on purpose, for reading afterwards.
 *
 * No measurement, no rendering, no logos: just the drawn words, so what comes back is only about
 * whether this model can be trusted to spell. Nothing here judges the result — the whole point is
 * to look at them and count, because an automatic reading of stylised display type is exactly the
 * thing that is not reliable enough to settle the question.
 */
export async function probeTextAccuracy(count: number, width: number, height: number, userId: Id): Promise<TextProbeResult> {
  const lines = [HARD_COPY.headline, HARD_COPY.subhead, ...HARD_COPY.details, HARD_COPY.cta];
  const prompt = textPrompt(lines);
  const posters: { url: string; cost: number }[] = [];
  let cost = 0;
  for (let i = 0; i < Math.max(1, Math.min(12, count)); i++) {
    const drawn = await seedreamPoster({ prompt, width, height, userId, promptName: `Probe · words as drawn (${i + 1})` });
    cost += drawn.cost;
    posters.push({
      url: await uploadBufferToS3(await sharp(drawn.image).jpeg({ quality: 92 }).toBuffer(), 'image/jpeg', 'design-backgrounds'),
      cost: drawn.cost
    });
  }
  return { asked: lines, posters, cost, prompt };
}

/** What a probe is expected to cost before it is run, so nothing is spent by surprise. */
export const probeCost = {
  logos: (n: number) => 0.03 + (n + 1) * SEEDREAM_INPUT_FEE,
  text: (n: number) => 0.03 * Math.max(1, Math.min(12, n)),
  // The worst case, not the likely one: billing is per picture returned, so a decomposition that
  // finds fewer elements than it was allowed costs less. Quoting the ceiling is the honest way
  // round, because the one number nobody should be surprised by is the bill.
  layerize: (maxImages: number) => SEEDREAM_INPUT_FEE + Math.max(2, Math.min(100, maxImages)) * 0.03,
  model: FAL_MODELS.seedreamEdit
};

// --------------------------------------------------------------- can Seedream replace Ideogram?

/**
 * What this build is, for the /build route.
 *
 * Bumped by hand when something lands that a caller needs to know is there. It is a marker, not a
 * version number: its only job is to answer "is the code I just pushed the code you are running".
 */
export const DESIGN_BUILD = 'word-run-matching 2026-12-04';

/**
 * Every line of type the poster sets, which is the list a plate is supposed to come back without.
 *
 * It reads the document's words rather than the scene's layers, because the layers carry geometry
 * and the words live in `doc.text`. Multi-line fields are split, since a plate check compares one
 * read line against one written line, and a headline that was set over three lines comes back off
 * the picture as three.
 */
export function posterWords(doc: SceneDoc): string[] {
  const t: any = (doc as any)?.text || {};
  const out: string[] = [];
  const add = (v: unknown) => {
    for (const piece of String(v ?? '').split(/\n+/)) {
      const line = piece.trim();
      if (line) out.push(line);
    }
  };
  for (const k of ['eyebrow', 'headline', 'subhead', 'body', 'cta', 'footnote', 'hashtag', 'sponsorsTitle', 'personLabel', 'personName', 'personRole', 'social', 'web']) add(t[k]);
  for (const d of Array.isArray(t.details) ? t.details : []) add(d?.text);
  for (const st of Array.isArray(t.stats) ? t.stats : []) { add(st?.value); add(st?.label); }
  if (t.badge) { add(t.badge.top); add(t.badge.main); add(t.badge.bottom); }
  // A line set twice on the poster is still one line to look for.
  return Array.from(new Set(out));
}

/** One element Seedream pulled out, as the probe reports it. */
export interface LayerReport {
  index: number;
  name?: string;
  description?: string;
  zIndex?: number;
  box?: { left: number; top: number; right: number; bottom: number } | null;
  url: string;
  /** Present only on text layers: what it read, and the style it reported per run. */
  text?: {
    text: string;
    lines: { box: { left: number; top: number; right: number; bottom: number } | null; runs: { text: string; style: Record<string, unknown> }[] }[];
    /** Derived, because the OCR has no size field: the height of each line's box, in pixels. */
    lineHeights: number[];
  } | null;
}

export interface LayerizeProbeResult {
  posterUrl: string;
  /** The inpainted plate, which is the thing the whole question turns on. */
  baseUrl?: string;
  layers: LayerReport[];
  textLayers: number;
  /** Whether any of our words are still on the plate, read rather than guessed. */
  plate?: PlateCheck;
  /** What it actually cost, billed on pictures returned rather than pictures asked for. */
  cost: number;
  readCost: number;
  /** The same poster through Ideogram costs this, flat, however many blocks it has. */
  ideogramCost: number;
  /** The untouched response, because the published field names are thin and may be wrong here. */
  raw: unknown;
}

/**
 * Does Seedream's own layer decomposition do what Ideogram does for the engine today?
 *
 * The documents answer the cheap half of this and not the dear half. Billing per returned picture
 * is stated plainly enough that the arithmetic can be done on paper, and on paper it loses: text is
 * grouped by block, a poster carries four or five blocks, and five or six pictures at three cents
 * each beats Ideogram's flat nine only if the decomposition is unusually sparse. What no document
 * states is whether the base plate comes back free of type. Every vendor page calls it inpainted;
 * one published run left a button's text baked into it. For us that is not a blemish — our words
 * would be set over ghost letters — and the block that failed there was button-shaped, which is
 * what a call to action is.
 *
 * So this spends once, on a poster already drawn, and answers three things that cannot be read off
 * a price list: what the response actually contains, how many pictures a real poster of ours costs,
 * and whether the plate is clean. The plate is read rather than eyeballed, and the reader is itself
 * checked against the original poster first — because "found nothing" is both the answer we want
 * and the answer a blind reader gives.
 */
export async function probeLayerize(
  doc: SceneDoc,
  expected: string[],
  userId: Id,
  opts: { maxImages?: number; prompt?: string } = {}
): Promise<LayerizeProbeResult> {
  if (!doc.conceptUrl) throw new Error('This poster has no design on file to take apart.');
  const poster = await loadPicture(doc.conceptUrl).then((p) => p.buffer);

  const { base, layers, cost, raw } = await seedreamLayerize({
    image: poster,
    maxImages: opts.maxImages ?? 6,
    prompt: opts.prompt,
    ocr: true,
    userId,
    promptName: 'Design · layerize probe'
  });

  const report: LayerReport[] = [];
  for (let i = 0; i < layers.length; i++) {
    const l = layers[i];
    report.push({
      index: i + 1,
      name: l.name,
      description: l.description,
      zIndex: l.zIndex,
      box: l.box,
      url: l.url,
      text: l.text
        ? {
            text: l.text.text,
            lines: l.text.lines,
            // The size the engine needs and the OCR does not give. Box height is not font size —
            // it moves with whichever ascenders and descenders are in the words — but it is the
            // only thing here to derive one from, so it is reported raw rather than converted,
            // and how far it wobbles across lines of equal type is itself part of the answer.
            lineHeights: l.text.lines.map((ln) => (ln.box ? Math.round(ln.box.bottom - ln.box.top) : 0))
          }
        : null
    });
  }

  let plate: PlateCheck | undefined;
  let readCost = 0;
  const apiKey = await getProviderKey('anthropic').catch(() => null);
  if (apiKey && base) {
    plate = await checkPlate({ apiKey, plate: base.image, expected, original: poster, userId }).catch(() => undefined);
    if (plate) readCost = plate.read.cost + (plate.control?.read.cost ?? 0);
  }

  return {
    posterUrl: doc.conceptUrl,
    baseUrl: base?.url,
    layers: report,
    textLayers: report.filter((r) => r.text).length,
    plate,
    cost,
    readCost: Number(readCost.toFixed(5)),
    ideogramCost: FAL_PRICES[FAL_MODELS.layerize](1),
    raw
  };
}

// --------------------------------------------------------------- can it swap the picture out?

export interface SwapProbeResult {
  /** The poster it started from. */
  beforeUrl: string;
  /** The portrait it was asked to put in. */
  portraitUrl: string;
  /** The poster with the portrait in it. */
  afterUrl: string;
  /** What the poster said before and after, so a swap that quietly rewrote the words is caught. */
  wordsBefore?: string[];
  wordsAfter?: string[];
  lost: string[];
  gained: string[];
  cost: number;
  readCost: number;
}

/**
 * Swap the picture in a finished poster for a supplied one, and change nothing else.
 *
 * Named rather than described, because "use this image instead" leaves the model to decide what
 * counts as the image and what counts as the design, and the words are what it tends to take
 * liberties with once it is redrawing anything at all.
 *
 * The fidelity clause is the point of the test. A logo at ninety-five per cent passes unnoticed;
 * a face at ninety-five per cent is a different person, and the likeness is somebody's own.
 */
export function swapPrompt(): string {
  return [
    'Figure 1 is a finished poster. Figure 2 is a photograph of a person.',
    'Replace the photograph in Figure 1 with the person in Figure 2, filling the same area and cropped as the composition needs.',
    'Reproduce the person exactly as they appear in Figure 2: the same face, the same features, the same skin tone, the same hair, the same clothing, the same age. This is a real person and the likeness must be theirs. Do not substitute anyone else, and do not restyle, beautify, slim, lighten or age them.',
    'Everything else in the poster stays exactly as it is: every word in the same wording, the same place, the same size, the same colour and the same lettering; the logo untouched; the layout, the margins and the colours unchanged.',
    'Do not add any text, and do not re-letter or re-space the words that are there.'
  ].join(' ');
}

/** A portrait to swap in, drawn rather than taken from a real person who did not ask to be here. */
export function portraitPrompt(subject: string): string {
  return `A photographic portrait of ${subject}. Natural light, shallow depth of field, shot on a 85mm lens, head and shoulders, looking at the camera, plain uncluttered background. Photographic, not illustrated. No text anywhere in the picture.`;
}

export async function probeSwap(opts: {
  posterUrl: string;
  portraitUrl?: string;
  subject?: string;
  userId: Id;
}): Promise<SwapProbeResult> {
  const poster = await loadPicture(opts.posterUrl).then((p) => p.buffer);
  const meta = await sharp(poster).metadata();
  const width = meta.width || 1024;
  const height = meta.height || 1280;
  let cost = 0;

  // Either a portrait supplied, or one drawn to order. Drawing it keeps a real person's likeness
  // out of a test they did not agree to, and has the side benefit that the source file is known
  // exactly, so how faithfully it survives the swap can be judged against it.
  let portraitUrl = opts.portraitUrl;
  let portrait: Buffer;
  if (portraitUrl) {
    portrait = await loadPicture(portraitUrl).then((p) => p.buffer);
  } else {
    const made = await seedreamPoster({
      prompt: portraitPrompt(opts.subject || 'a woman in her forties, a community organiser in Kampala, warm and composed'),
      width: 1024,
      height: 1024,
      userId: opts.userId,
      promptName: 'Probe · portrait drawn'
    });
    cost += made.cost;
    portrait = made.image;
    portraitUrl = await uploadBufferToS3(await sharp(portrait).jpeg({ quality: 92 }).toBuffer(), 'image/jpeg', 'design-backgrounds');
  }

  const out = await seedreamPoster({
    prompt: swapPrompt(),
    width,
    height,
    references: [poster, portrait],
    userId: opts.userId,
    promptName: 'Probe · picture swapped'
  });
  cost += out.cost;
  const afterUrl = await uploadBufferToS3(await sharp(out.image).jpeg({ quality: 88 }).toBuffer(), 'image/jpeg', 'design-backgrounds');

  // A swap that redraws the words is not a swap, and that is easy to miss by eye when the new
  // picture is the thing being looked at.
  let wordsBefore: string[] | undefined;
  let wordsAfter: string[] | undefined;
  let readCost = 0;
  const apiKey = await getProviderKey('anthropic').catch(() => null);
  if (apiKey) {
    const [b, a] = await Promise.all([
      readText({ apiKey, image: poster, userId: opts.userId, promptName: 'Probe · words before swap' }),
      readText({ apiKey, image: out.image, userId: opts.userId, promptName: 'Probe · words after swap' })
    ]);
    wordsBefore = b.lines;
    wordsAfter = a.lines;
    readCost = b.cost + a.cost;
  }
  const lost = (wordsBefore || []).filter((l) => !(wordsAfter || []).some((x) => sameLine(x, l)));
  const gained = (wordsAfter || []).filter((l) => !(wordsBefore || []).some((x) => sameLine(x, l)));

  return { beforeUrl: opts.posterUrl, portraitUrl: portraitUrl!, afterUrl, wordsBefore, wordsAfter, lost, gained, cost, readCost: Number(readCost.toFixed(5)) };
}
