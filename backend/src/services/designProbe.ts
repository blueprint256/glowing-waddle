import sharp from 'sharp';
import type mongoose from 'mongoose';
import { FAL_MODELS, SEEDREAM_INPUT_FEE, seedreamPoster } from './falService';
import { uploadBufferToS3 } from '../utils/s3Service';
import { loadPicture } from './postPicture';
import { coverage, matchLogo, matchVerdict, type Grey } from '../design/logoMatch';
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
  /** -1..1 against the real file, searched over scale and position. */
  score: number;
  verdict: 'same' | 'close' | 'different';
  /** How much of the slot holds anything at all: near zero means nothing was placed. */
  covered: number;
  /** The mark as it came back, and the real file, both at the same size, for looking at. */
  gotUrl: string;
  wantUrl: string;
}

export interface LogoProbeResult {
  /** The poster the model drew, before the logos went in. */
  beforeUrl: string;
  /** What came back with the logos placed. */
  afterUrl: string;
  logos: LogoProbe[];
  cost: number;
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
 * The logos placed into a poster by the model that drew it, measured against the real files.
 *
 * The poster used is the design as it was drawn, with its marker words still on it, because that is
 * what the proposed pipeline would hand over. Each mark that comes back is compared with the file
 * it was meant to be, and both are saved at the same size so the numbers can be checked by eye —
 * which for a logo is the judgement that counts.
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
  // A picture already paid for, measured again. The measure itself has been wrong more than once,
  // and getting it right should not cost another placement: the result of a run can be re-scored as
  // often as it takes, for nothing.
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

  const out: LogoProbe[] = [];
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
    const want = await greyOf(files[i]);
    const m = matchLogo(region, want);
    const side = 320;
    const [got, ref] = await Promise.all([
      sharp(image).extract(boxPixels(box, width, height)).resize(side, null, { fit: 'inside' }).png().toBuffer(),
      sharp(files[i]).flatten({ background: '#ffffff' }).resize(side, null, { fit: 'inside' }).png().toBuffer()
    ]);
    out.push({
      name: l.name,
      role: l.role,
      box: l.box,
      score: Number(m.score.toFixed(3)),
      verdict: matchVerdict(m.score),
      covered: Number(coverage(region).toFixed(3)),
      gotUrl: await uploadBufferToS3(got, 'image/png', 'design-backgrounds'),
      wantUrl: await uploadBufferToS3(ref, 'image/png', 'design-backgrounds')
    });
  }

  return {
    beforeUrl: doc.conceptUrl,
    afterUrl: await uploadBufferToS3(await sharp(image).jpeg({ quality: 92 }).toBuffer(), 'image/jpeg', 'design-backgrounds'),
    logos: out,
    cost,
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

/** The brief for a text probe: a plain poster, the words stated exactly, nothing else to judge. */
export function textPrompt(lines: string[]): string {
  return [
    'A clean, modern event poster, portrait, on a plain pale background with a simple geometric shape or two. No photograph, no logo, no emblem of any kind.',
    'Set exactly these lines and no others, spelled exactly as written, each on its own line:',
    ...lines.map((l) => `  "${l}"`),
    'Every character matters: the digits of the date, the colon and the meridiem in the time, the comma in the place name, the ampersand, the dash. Do not abbreviate, reword, translate, reorder or add anything.'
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
  model: FAL_MODELS.seedreamEdit
};
