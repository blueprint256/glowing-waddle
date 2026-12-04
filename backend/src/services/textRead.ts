import sharp from 'sharp';
import type mongoose from 'mongoose';
import { callClaudeTool, DESIGN_MODELS, type ClaudeImage } from '../design/claude';
import { logUsage } from './designPipeline';

type Id = mongoose.Types.ObjectId;

/**
 * What text can actually be seen in a picture.
 *
 * Two questions in this project reduce to this one. Does the base plate a decomposition hands back
 * still have type baked into it — because our words would then be set over ghost letters. And has a
 * drawn poster carried words nobody asked for — the surplus the text probe found on two posters in
 * six. Both are answered by reading the picture and comparing what comes back with the list we
 * expect.
 *
 * It asks for a transcription rather than a yes or no on purpose. "Is there any text here" invites
 * a guess and gives nothing to check; a list of lines either matches what we expect or it does not,
 * and when it is wrong it is wrong in a way we can see.
 */

export interface TextRead {
  /** Every line of text visible, verbatim, top to bottom. Empty means a clean picture. */
  lines: string[];
  /**
   * The lines that are lettering inside a logo or wordmark rather than type set on the page.
   *
   * These are still text and still listed above, but they are not ours to add or remove: a brand's
   * own name is part of its mark. Without this the first native run read "Claude" off the logo that
   * had just been placed, called it surplus because no line of our copy said it, and asked the
   * model to erase it.
   */
  logos: string[];
  /** The reader's own note: faintness, partial erasure, anything odd. */
  note: string;
  cost: number;
}

const SYSTEM = [
  'You transcribe the text visible in an image. Nothing else.',
  '',
  'Rules:',
  '· List every piece of text you can see, as a separate line, top to bottom and left to right.',
  '· Transcribe exactly what is drawn, character for character, including misspellings. Do not',
  '  correct, complete or tidy anything. A misspelled word is the most useful thing you can report,',
  '  so copy it as it appears.',
  '· Include faint, ghosted, half-erased or low-contrast text, and say in the note that it is faint.',
  '  Half-removed text is the single most important thing to catch here.',
  '· Letters that are part of a logo or wordmark count as text and go in the list, but also name them',
  '  in logoLines, exactly as you wrote them. A brand name set inside its own mark is lettering, not',
  '  a line of copy, and the difference matters.',
  '· If there is no text at all, return an empty list. An empty list is a perfectly good answer and',
  '  you should not invent text to avoid giving one.',
  '',
  'Do not describe the picture, the colours or the layout. Only the words.'
].join('\n');

const TOOL = {
  name: 'report_text',
  description: 'Report every piece of text visible in the image.',
  schema: {
    type: 'object',
    properties: {
      lines: {
        type: 'array',
        items: { type: 'string' },
        description: 'Each line of visible text, verbatim, in reading order. Empty if the image has none.'
      },
      logoLines: {
        type: 'array',
        items: { type: 'string' },
        description: 'Those of the lines above that are lettering inside a logo or wordmark rather than type set on the page. Empty if none.'
      },
      note: { type: 'string', description: 'Anything worth knowing: faint or half-erased text, uncertainty. One or two sentences.' }
    },
    required: ['lines', 'logoLines', 'note']
  } as Record<string, unknown>
};

async function look(buffer: Buffer): Promise<ClaudeImage> {
  // Ghost type is faint by definition, so the picture goes up large and lightly compressed; a
  // thumbnail would hide exactly the thing this is looking for.
  const jpeg = await sharp(buffer, { failOn: 'none' })
    .flatten({ background: '#ffffff' })
    .resize({ width: 1024, height: 1024, fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality: 95 })
    .toBuffer();
  return { mediaType: 'image/jpeg', base64: jpeg.toString('base64'), label: 'The image:' };
}

export async function readText(o: { apiKey: string; image: Buffer; userId: Id; promptName?: string }): Promise<TextRead> {
  const started = Date.now();
  const name = o.promptName || 'Design · text read';
  try {
    const res = await callClaudeTool<{ lines: string[]; logoLines?: string[]; note: string }>({
      apiKey: o.apiKey,
      model: DESIGN_MODELS.quick,
      system: SYSTEM,
      prompt: 'Transcribe every piece of text visible in this image.',
      images: [await look(o.image)],
      tool: TOOL,
      maxTokens: 900
    });
    await logUsage(o.userId, name, `anthropic/${res.model}`, res.usage, res.cost, Date.now() - started);
    const clean = (v: unknown) => (Array.isArray(v) ? v : []).map((l) => String(l || '').trim()).filter(Boolean);
    return { lines: clean(res.input.lines), logos: clean(res.input.logoLines), note: String(res.input.note || '').slice(0, 400), cost: res.cost };
  } catch (error: any) {
    await logUsage(o.userId, name, `anthropic/${DESIGN_MODELS.quick}`, { input: 0, output: 0 }, 0, Date.now() - started, false, error?.message);
    throw new Error(`Couldn’t read the text in the picture: ${String(error?.message || error).slice(0, 200)}`);
  }
}

/** Words only: case, punctuation and spacing are not what either caller is asking about. */
export const words = (s: string): string => String(s || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

export const sameLine = (a: string, b: string): boolean => words(a) === words(b);

/**
 * Is this written line on the picture, across however many lines the design set it on?
 *
 * A line we wrote and a line the picture shows are not the same unit. The gala poster sets one
 * sentence — "Dinner, live music and an auction for clean-water boreholes in Luweero." — over three
 * drawn lines, and comparing one against one found none of them. That made the control report that
 * the reader had missed three of eleven lines, when the reader had in fact read every one: the
 * fault was the comparison, and it would have had us disbelieve a verdict that was right.
 */
export function foundAcross(expected: string, lines: string[], maxRun = 5): boolean {
  for (let i = 0; i < lines.length; i++) {
    let joined = '';
    for (let n = 0; n < maxRun && i + n < lines.length; n++) {
      joined = joined ? `${joined} ${lines[i + n]}` : lines[i + n];
      if (sameLine(joined, expected)) return true;
    }
  }
  return false;
}

/** The words of a line, in order. */
export const wordRun = (s: string): string[] => words(s).split(' ').filter(Boolean);

/** Does this run of words appear, unbroken and in order, inside that one? */
export function runInside(needle: string[], hay: string[]): boolean {
  if (!needle.length || needle.length > hay.length) return false;
  for (let i = 0; i + needle.length <= hay.length; i++) {
    let hit = true;
    for (let j = 0; j < needle.length; j++) {
      if (hay[i + j] !== needle[j]) { hit = false; break; }
    }
    if (hit) return true;
  }
  return false;
}

/**
 * Is this line one of ours, whole or in part?
 *
 * Matched as a run of words, not as a run of characters. The character version carried a floor —
 * fragments under six characters had to match a whole line outright — to stop three or four letters
 * turning up inside anything. That floor broke on the first poster whose headline was set over four
 * lines: "Night" and "of a" are both under six characters, neither matched "Night of a Thousand
 * Lanterns" outright, and the chain declared the top half of its own headline surplus and asked for
 * it to be erased. Words have their own boundaries, so no floor is needed: "night" is the first
 * word of that headline, "of a" is the next two in order, and "Resperuatly" is no part of anything.
 *
 * It also stays one-directional. A line of ours containing the read line means the design broke our
 * line up, which is normal. The read line containing ours means something was added to our words,
 * which is the fault being looked for.
 */
export function partOfOurs(line: string, expected: string[]): boolean {
  const needle = wordRun(line);
  if (!needle.length) return false;
  return expected.some((e) => runInside(needle, wordRun(e)));
}

export interface PlateCheck {
  /** Lines the reader found on the plate that were supposed to have been taken off it. */
  ghosts: string[];
  /** Lines it found that match nothing expected — usually a logo, sometimes a misread. */
  strangers: string[];
  clean: boolean;
  read: TextRead;
  /** The reader, checked against a picture whose text we already know. */
  control?: { found: number; of: number; passed: boolean; read: TextRead };
}

/**
 * Is this plate clean?
 *
 * The control matters more here than anywhere else in the project, because the answer we are hoping
 * for is "nothing found", and "nothing found" is also exactly what a reader that cannot see returns.
 * So the same reader is first shown the original poster, where the text is known: if it cannot find
 * the lines there, its silence about the plate means nothing and the check reports no verdict
 * rather than a clean one.
 */
export async function checkPlate(o: {
  apiKey: string;
  plate: Buffer;
  expected: string[];
  /** The picture the plate was made from, used to prove the reader can read.*/
  original?: Buffer;
  userId: Id;
}): Promise<PlateCheck> {
  let control: PlateCheck['control'];
  if (o.original) {
    const read = await readText({ apiKey: o.apiKey, image: o.original, userId: o.userId, promptName: 'Design · text read (control)' });
    const found = o.expected.filter((e) => foundAcross(e, read.lines)).length;
    // Most, not all: a poster can set a line in a way that defeats any reader, and demanding a
    // perfect score would throw away a reader that is working well enough to trust about ghosts.
    control = { found, of: o.expected.length, passed: o.expected.length > 0 && found >= Math.ceil(o.expected.length * 0.75), read };
  }
  const read = await readText({ apiKey: o.apiKey, image: o.plate, userId: o.userId, promptName: 'Design · plate check' });
  const ghosts = read.lines.filter((l) => partOfOurs(l, o.expected));
  const strangers = read.lines.filter((l) => !partOfOurs(l, o.expected));
  return { ghosts, strangers, clean: read.lines.length === 0, read, control };
}
