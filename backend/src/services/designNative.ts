import sharp from 'sharp';
import { uploadBufferToS3 } from '../utils/s3Service';
import { loadPicture } from './postPicture';
import { seedreamPoster } from './falService';
import { posterCopy, references, type PosterInput } from './designPoster';
import { logoPrompt } from './designProbe';
import { foundAcross, readText, sameLine, words, type TextRead } from './textRead';
import { getProviderKey } from './llmService';
import { composeDirection, directionText, posterPrompt, typeBrief, POSTER } from '../design/poster';
import { brandColors } from '../design/scene';
import type { DesignText } from '../design/types';

/**
 * A poster made the native way: the design model composes it, places the real logos into it, and
 * nothing of ours is ever set on top.
 *
 * What this drops, against the engine beside it, is the whole middle: the type measurement, the
 * scene model, the line-break lock, role assignment, the colour reading and the headless render.
 * The design keeps the type it drew. That is not only cheaper — it lifts the ceiling that those
 * steps imposed on what the designer was allowed to attempt. Four directions were deleted from the
 * vocabulary (design/poster.ts) because this engine could not rebuild them: a headline breaking
 * past the edge, one word far larger than the rest, lettering drawn as the artwork, an oversized
 * badge or punctuation mark. None of them is a problem for a poster that is never taken apart.
 *
 * What it gives up is the guarantee. With our own type set into measured positions, the words on
 * the poster are the words we wrote, by construction. Here they are the words the model drew, and
 * the probes say what that is worth: of thirty-six requested lines across six posters, thirty-six
 * came back spelled correctly — but two posters in six carried text nobody asked for, one an
 * invented word and one the club's own name set twice with the second copy misspelled. So the
 * accuracy of what we asked for is not the risk. Surplus is. And surplus is the far easier fault to
 * catch, because the list of lines we asked for is known, so anything else on the poster is surplus
 * by definition and a reader does not have to transcribe it correctly to know it should not be
 * there.
 *
 * Hence the shape: draw, place, read, and remove — the removal using the same edit that placed the
 * logos, which is measured to leave the rest of the poster alone.
 */

export interface NativeStage {
  url: string;
  cost: number;
}

export interface NativeResult {
  copy: DesignText;
  direction: string;
  /** Stage 1: the poster as drawn, markers still on it. */
  drawn: NativeStage;
  /** Stage 2: the real logos in place of the markers. Absent when there was nothing to place. */
  placed?: NativeStage;
  /** Stage 3: surplus text removed. Absent when there was none, which is the hoped-for case. */
  cleaned?: NativeStage;
  /** The poster to show the person. */
  finalUrl: string;
  /** Every line the reader found on the finished poster. */
  lines: string[];
  /** Words we asked for that are not on it. */
  missing: string[];
  /** Words on it that we never asked for. */
  surplus: string[];
  /** Surplus that a removal round was asked to take off, and whether it went. */
  removed?: { asked: string[]; left: string[] };
  cost: number;
  readCost: number;
  /** Anything a person should know that the numbers do not say. */
  notes: string[];
}

/** Every line the copy puts on the poster, which is the list everything else is judged against. */
export function copyLines(copy: DesignText): string[] {
  const out: string[] = [];
  const add = (v?: string) => {
    for (const piece of String(v || '').replace(/\*/g, '').split(/\n+/)) {
      const line = piece.trim();
      if (line) out.push(line);
    }
  };
  add(copy.eyebrow);
  add(copy.headline);
  add(copy.subhead);
  for (const d of copy.details || []) add(d.text);
  add(copy.cta);
  add(copy.hashtag);
  return Array.from(new Set(out));
}

/**
 * Take these words off and leave everything else exactly as it is.
 *
 * Named one by one rather than described. "Remove anything that should not be there" invites the
 * model to decide what belongs, which is how a run loses a line it was supposed to keep; the whole
 * point of having read the poster first is that we can say precisely which words to take.
 */
export function removalPrompt(surplus: string[]): string {
  return [
    'Figure 1 is a finished poster.',
    `Remove these words from it, and only these: ${surplus.map((s) => `"${s}"`).join(', ')}.`,
    'Fill in behind them so the background reads as though the words had never been set there.',
    'Change nothing else whatsoever: every other word stays exactly as it is, in the same place, at the same size, in the same colour, and the photography, the logos, the colours and the composition are untouched.',
    'Do not add anything. Do not re-letter, re-space or re-balance the words that remain.'
  ].join(' ');
}

/** A marker word the placement was supposed to take off and did not. */
const MARKERISH = /^(logo|partner\s*\d*)$/i;

/**
 * What is on this poster that nobody asked for.
 *
 * The matching is deliberately asymmetric, and the first two live runs each showed why one half of
 * it has to be the way it is.
 *
 * A line is ours when one of our own lines **contains** it: a block the model set over three lines
 * comes back as three, and each piece is ours. The reverse does not hold. A read line that contains
 * one of our lines plus words of its own is not ours — it is our words with something added, which
 * is precisely the fault being looked for.
 *
 * Names and lettering inside a mark match **exactly**, and only exactly. The first run was erasing
 * the client's wordmark, so the second guarded the brand's name by containment — and the model
 * promptly invented the tagline "Claude, AI tools for people who make things." The half carrying
 * the brand name was shielded by that containment and the other half was removed, which left a
 * dangling scrap of invented marketing on the poster: worse than the whole sentence, and worse than
 * doing nothing. A wordmark is a short fixed string. Anything longer that merely mentions it is
 * copy, and copy nobody asked for is surplus.
 */
export function surplusIn(
  read: { lines: string[]; logos?: string[] },
  copy: string[],
  names: string[] = []
): { surplus: string[]; markers: string[] } {
  const exactly = (l: string, list: string[]) => list.some((x) => sameLine(x, l));
  const oursOrPartOf = (l: string) => {
    const a = words(l);
    if (!a) return true;
    return copy.some((c) => {
      const b = words(c);
      return b === a || (a.length >= 6 && b.includes(a));
    });
  };
  const markers = read.lines.filter((l) => MARKERISH.test(l.trim()));
  const surplus = read.lines.filter(
    (l) => !MARKERISH.test(l.trim()) && !oursOrPartOf(l) && !exactly(l, names) && !exactly(l, read.logos || [])
  );
  return { surplus: [...surplus, ...markers], markers };
}

const saveJpeg = async (image: Buffer): Promise<string> =>
  uploadBufferToS3(await sharp(image).jpeg({ quality: 88 }).toBuffer(), 'image/jpeg', 'design-backgrounds');

export async function nativePoster(input: PosterInput): Promise<NativeResult> {
  const notes: string[] = [];
  let cost = 0;
  let readCost = 0;

  const [copy, refs] = await Promise.all([
    input.copy?.headline ? Promise.resolve(input.copy) : posterCopy(input),
    references(input)
  ]);

  // The logos that will go in, and the marker words the design is asked to set for them. The names
  // and the order have to match what logoPrompt tells the model, or a partner's mark lands in the
  // organisation's place.
  const primary = (input.kit.logos || []).find((l: any) => l.role === 'primary') || (input.kit.logos || [])[0];
  const primaryUrl = primary ? ((primary.variants || []).find((v: any) => v.variant === 'color') || (primary.variants || [])[0])?.url : undefined;
  const marks: { name: string; url: string }[] = [];
  if (primary && primaryUrl) marks.push({ name: primary.name, url: primaryUrl });
  for (const sp of input.sponsors || []) if (sp?.logo?.url) marks.push({ name: sp.name, url: sp.logo.url });
  if (!marks.length) notes.push('No logo file was available, so the poster was drawn without one and nothing was placed.');

  // 1) The design. Identical to the engine beside it, because this step was never the problem: the
  //    same direction, the same brief, the same marker words for the logos.
  const direction = composeDirection();
  const drawnOut = await seedreamPoster({
    prompt: posterPrompt({
      copy,
      brandName: input.kit.name,
      sector: input.voice?.sector,
      mood: input.voice?.tone,
      colors: brandColors(input.kit),
      photos: refs.length,
      inventPhoto: !refs.length && !!input.inventPhoto,
      partners: Math.max(0, marks.length - 1),
      direction: input.note ? `${input.note}\n  ${directionText(direction)}` : directionText(direction),
      type: typeBrief(input.kit)
    }),
    width: POSTER.width,
    height: POSTER.height,
    references: refs,
    userId: input.userId,
    promptName: 'Native · design'
  });
  cost += drawnOut.cost;
  const drawn: NativeStage = { url: await saveJpeg(drawnOut.image), cost: drawnOut.cost };
  let current = drawnOut.image;
  let finalUrl = drawn.url;

  // 2) The real logos, placed by the model that composed the poster. Measured at 6.6 cents, and it
  //    did more than it was asked: given two marks it set them as a lockup with a rule between them.
  let placed: NativeStage | undefined;
  if (marks.length) {
    const files = await Promise.all(marks.map((m) => loadPicture(m.url).then((p) => p.buffer)));
    const out = await seedreamPoster({
      prompt: logoPrompt(marks.map((m) => m.name)),
      width: POSTER.width,
      height: POSTER.height,
      references: [current, ...files],
      userId: input.userId,
      promptName: 'Native · logos placed'
    });
    cost += out.cost;
    current = out.image;
    placed = { url: await saveJpeg(current), cost: out.cost };
    finalUrl = placed.url;
  }

  // 3) Read it back. This is the step that makes the chain safe: each stage is another chance for
  //    the model to add something, and what it adds is where the nonsense has been every time.
  // What may be on the poster. Not only the copy: a brand's own name belongs to its mark, and the
  // first run of this chain read "Claude" off the logo that had just been placed, found no line of
  // copy saying it, called it surplus and asked the model to erase it. A logo is a trademark, and
  // the one thing this chain must never do is take part of one off.
  const expected = copyLines(copy);
  const names = [input.kit.name, ...marks.map((m) => m.name)].filter(Boolean);
  const apiKey = await getProviderKey('anthropic').catch(() => null);
  let read: TextRead | undefined;
  let surplus: string[] = [];
  let missing: string[] = [];
  let removed: NativeResult['removed'];
  if (!apiKey) {
    notes.push('No Anthropic key, so nothing read the finished poster: the words on it are unchecked.');
  } else {
    read = await readText({ apiKey, image: current, userId: input.userId, promptName: 'Native · read back' });
    readCost += read.cost;
    // A marker word the placement failed to remove is surplus of a kind we can name, so it is
    // reported as itself rather than as a mystery line.
    const found = surplusIn(read, expected, names);
    surplus = found.surplus;
    if (found.markers.length) notes.push(`The logo placement left ${found.markers.length === 1 ? 'a marker word' : 'marker words'} on the poster: ${found.markers.join(', ')}.`);
    missing = expected.filter((e) => !foundAcross(e, read!.lines));

    // 4) One removal round, and only one. A second would be a model arguing with itself over a
    //    poster that is already mostly right, and every round is another chance to disturb it.
    if (surplus.length) {
      const out = await seedreamPoster({
        prompt: removalPrompt(surplus),
        width: POSTER.width,
        height: POSTER.height,
        references: [current],
        userId: input.userId,
        promptName: 'Native · surplus removed'
      });
      cost += out.cost;
      current = out.image;
      const after = await readText({ apiKey, image: current, userId: input.userId, promptName: 'Native · read after removal' });
      readCost += after.cost;
      const left = surplusIn(after, expected, names).surplus;
      removed = { asked: surplus, left };
      // The removal is kept only if it helped. A round that takes a line off and loses two of ours
      // has made the poster worse, and the poster before it is still there to fall back to.
      const lostNow = expected.filter((e) => !foundAcross(e, after.lines));
      if (left.length < surplus.length && lostNow.length <= missing.length) {
        const cleaned: NativeStage = { url: await saveJpeg(current), cost: out.cost };
        finalUrl = cleaned.url;
        read = after;
        surplus = left;
        missing = lostNow;
        return { copy, direction: directionText(direction), drawn, placed, cleaned, finalUrl, lines: after.lines, missing, surplus, removed, cost, readCost: Number(readCost.toFixed(5)), notes };
      }
      notes.push('The removal round was discarded: it did not take the surplus off without costing more than it saved, so the poster before it stands.');
    }
  }

  return { copy, direction: directionText(direction), drawn, placed, finalUrl, lines: read?.lines || [], missing, surplus, removed, cost, readCost: Number(readCost.toFixed(5)), notes };
}
