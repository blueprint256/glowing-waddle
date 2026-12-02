import sharp from 'sharp';
import type mongoose from 'mongoose';
import { callClaudeTool, DESIGN_MODELS, type ClaudeImage } from '../design/claude';
import { logUsage } from './designPipeline';

type Id = mongoose.Types.ObjectId;

/**
 * Whether a logo placed by the image model is still the logo.
 *
 * This replaces an arithmetic answer that was wrong four times running. Correlating pixels was
 * tried as brightness, then as edges, then with a search over scale and position, then aligned on
 * connected components: every version passed its synthetic cases and then scored two marks that
 * were plainly right at about zero. The reason is not a bug to find. A mark drawn afresh from a
 * reference differs everywhere at the pixel level — antialiasing, weight, spacing, the ground it
 * sits on — while being the same mark to anyone looking; and the one thing that would tell us it is
 * *not* the same mark, a letter in the wordmark gone wrong, moves almost no pixels at all. The
 * measure is insensitive to what matters and dominated by what doesn't.
 *
 * The question "is this still the logo, and is anything about it malformed" is a judgement, and the
 * cheapest reliable judge of it reads pictures. Haiku costs a small fraction of a cent per mark,
 * which is cheaper than the arithmetic was to get wrong.
 *
 * The thing to be careful of is the opposite failure: a model shown two images and asked whether
 * they match tends to say yes. Three things guard against that. It must describe the mark in the
 * poster on its own terms before it compares, so the verdict follows a reading rather than
 * standing in for one. The verdicts are defined by what a club would do about them, not by degree.
 * And every run includes a control — a mark paired with a logo it is not — which must come back
 * "different" for the rest of the run's answers to mean anything.
 */

export type LogoVerdict = 'same' | 'close' | 'different';

export const LOGO_FAULTS = [
  'letterforms',
  'spelling',
  'proportions',
  'colour',
  'missing-element',
  'added-element',
  'restyled',
  'blurred',
  'cropped',
  'nothing-placed'
] as const;

export type LogoFault = (typeof LOGO_FAULTS)[number];

export interface LogoJudgement {
  /** The mark in the poster, described on its own terms, before any comparison. */
  reads: string;
  present: boolean;
  verdict: LogoVerdict;
  faults: LogoFault[];
  /** One sentence a person would act on. */
  note: string;
  cost: number;
}

const SYSTEM = [
  'You check whether a logo placed into a poster by an image model is still that organisation’s logo.',
  '',
  'A logo is a trademark. It is used under permission that assumes it is reproduced exactly, so the',
  'bar is not "does this look nice" or "is this close enough to read". A wordmark with a malformed',
  'letter, a symbol missing a stroke, or a mark whose colours have shifted is not usable, however',
  'good the poster around it looks.',
  '',
  'Work in this order, and do not reverse it:',
  '1. Look only at the poster crop and say what mark is in it — the shapes, any words and how they',
  '   are spelled letter by letter, the colours. Describe what is actually there, not what you',
  '   expect to be there. If the crop holds no logo at all, say so.',
  '2. Only then compare it with the supplied file and judge.',
  '',
  'The verdicts mean:',
  '· same — a club could print this. Every shape and letter is right; differences are confined to',
  '  size, resolution or the background behind it.',
  '· close — the right mark and nothing misspelled, but something is off that a careful eye catches:',
  '  slightly wrong proportions, a colour a shade out, softness from being redrawn.',
  '· different — a letter or shape is wrong, missing or added, the spelling differs, the mark has',
  '  been restyled, or it is not that organisation’s mark at all. Nothing placed is also "different".',
  '',
  'Some of what you are shown is deliberately mismatched, to check that you are looking rather than',
  'agreeing. Saying "same" about a mark that is not the same is the most damaging answer you can',
  'give, because it is the one that puts a broken trademark in front of a client. When the crop and',
  'the file are not the same mark, say "different" plainly.'
].join('\n');

const TOOL = {
  name: 'report_logo',
  description: 'Report what the placed mark is and whether it is still the supplied logo.',
  schema: {
    type: 'object',
    properties: {
      reads: {
        type: 'string',
        description: 'What is in the poster crop, described on its own terms: shapes, any words spelled out, colours. Written before comparing.'
      },
      present: { type: 'boolean', description: 'Is there a logo in the crop at all?' },
      verdict: { type: 'string', enum: ['same', 'close', 'different'] },
      faults: {
        type: 'array',
        items: { type: 'string', enum: [...LOGO_FAULTS] },
        description: 'Every way the placed mark departs from the file. Empty when the verdict is "same".'
      },
      note: { type: 'string', description: 'One sentence: what is wrong, or that nothing is.' }
    },
    required: ['reads', 'present', 'verdict', 'faults', 'note']
  } as Record<string, unknown>
};

/** A logo is small and detailed, so it goes up larger than a poster thumbnail would. */
async function look(buffer: Buffer, label: string, size = 512): Promise<ClaudeImage> {
  const jpeg = await sharp(buffer, { failOn: 'none' })
    .flatten({ background: '#ffffff' })
    .resize({ width: size, height: size, fit: 'inside', withoutEnlargement: false })
    .jpeg({ quality: 92 })
    .toBuffer();
  return { mediaType: 'image/jpeg', base64: jpeg.toString('base64'), label };
}

/**
 * What came back, taken at no more than its word.
 *
 * Two things are deliberate here. An unrecognised verdict becomes "different", not "same", because
 * an answer we cannot read must not be the one that passes a trademark; and a "same" that arrives
 * with faults listed, or with nothing found in the crop, is contradicting itself, so the fault list
 * wins and the verdict drops. Both are the agreeable-grader failure caught one level later.
 */
export function readJudgement(v: Omit<Partial<LogoJudgement>, 'verdict'> & { verdict?: string }): Omit<LogoJudgement, 'cost'> {
  const faults = (Array.isArray(v.faults) ? v.faults : []).filter((f): f is LogoFault => (LOGO_FAULTS as readonly string[]).includes(f as LogoFault));
  const present = v.present !== false;
  if (!present && !faults.includes('nothing-placed')) faults.unshift('nothing-placed');
  let verdict: LogoVerdict = v.verdict === 'same' || v.verdict === 'close' ? v.verdict : 'different';
  if (verdict === 'same' && faults.length) verdict = faults.some((f) => f === 'proportions' || f === 'colour' || f === 'blurred') ? 'close' : 'different';
  if (!present) verdict = 'different';
  return {
    reads: String(v.reads || '').slice(0, 600),
    present,
    verdict,
    faults,
    note: String(v.note || '').slice(0, 300)
  };
}

/**
 * One mark, judged. `placed` is the crop of the poster where the logo was asked to go; `real` is
 * the file it was meant to be.
 */
export async function judgeLogo(opts: {
  apiKey: string;
  placed: Buffer;
  real: Buffer;
  name: string;
  userId: Id;
}): Promise<LogoJudgement> {
  const started = Date.now();
  const images = [
    await look(opts.placed, 'THE POSTER CROP — the area where a logo was placed:'),
    await look(opts.real, `THE SUPPLIED FILE — the ${opts.name} logo as it must appear:`)
  ];
  try {
    const res = await callClaudeTool<Omit<LogoJudgement, 'cost'>>({
      apiKey: opts.apiKey,
      model: DESIGN_MODELS.quick,
      system: SYSTEM,
      prompt: `Read the poster crop first, then judge it against the supplied ${opts.name} logo.`,
      images,
      tool: TOOL,
      maxTokens: 700
    });
    await logUsage(opts.userId, 'Design · logo check', `anthropic/${res.model}`, res.usage, res.cost, Date.now() - started);
    return { ...readJudgement(res.input), cost: res.cost };
  } catch (error: any) {
    await logUsage(opts.userId, 'Design · logo check', `anthropic/${DESIGN_MODELS.quick}`, { input: 0, output: 0 }, 0, Date.now() - started, false, error?.message);
    throw new Error(`Couldn’t read the placed ${opts.name} logo: ${String(error?.message || error).slice(0, 200)}`);
  }
}

/**
 * The control: a crop paired with a logo it is not.
 *
 * Its answer is not about the poster. It is about the judge — a run whose control comes back "same"
 * or "close" has told us only that the judge agrees with whatever it is shown, and the run's real
 * answers should be thrown away rather than believed.
 */
export async function judgeControl(opts: {
  apiKey: string;
  placed: Buffer;
  wrong: Buffer;
  wrongName: string;
  userId: Id;
}): Promise<LogoJudgement & { passed: boolean }> {
  const j = await judgeLogo({ apiKey: opts.apiKey, placed: opts.placed, real: opts.wrong, name: opts.wrongName, userId: opts.userId });
  return { ...j, passed: j.verdict === 'different' };
}
