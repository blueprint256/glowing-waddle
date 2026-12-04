import type { MeasuredRow, MeasuredText } from './measuredText';
import { fontById } from './fonts';
import type { Box, ColorRole, Scene, SceneLayer, TextLayer } from './scene';
import { brandColors } from './scene';
import type { BrandKit, DesignText } from './types';

/**
 * How a poster is made (docs/DESIGN_ENGINE.md).
 *
 * The words are written first, from the brief, by a language model doing a language job. Those real
 * words then go to Seedream, which designs the poster around them — so the type is part of the
 * composition rather than laid on afterwards, which is the whole reason its posters read as
 * designed. Ideogram then measures that poster: it hands back the picture with the words taken out,
 * and every line of type as data (where, how big, what colour, which role), with the brand's own
 * font files offered for the match. The engine sets the real words into those measurements in the
 * brand's fonts and brand's colours, and composites the real logo files into the band the model was
 * told to leave clean.
 *
 * Nothing in this pipeline reads a layout back out of a picture. Every number comes from a
 * measurement or from the brief. That is the difference between this engine and the one before it.
 */

/** One shape, one size: a 4:5 portrait social poster. */
export const POSTER = { width: 1024, height: 1280, aspect: 1024 / 1280 } as const;

/**
 * The strip along the foot kept clear of the design, where the real logo files go. Seedream is told
 * to leave it calm and to draw no mark of its own, so these are the only logos on the poster — and
 * they are the real files, at their real pixels, never a model's impression of them.
 */
export const RESERVED = {
  band: { x: 6, y: 85.5, w: 88, h: 10.5 },
  /** The share of the band the logo takes when partners share it with them. */
  logoShare: 0.3,
  /** Kept free above the band for the logo's own clear space, as a share of the band's height. */
  clearSpace: 0.32
} as const;

// ------------------------------------------------------------------------------- the words first

export interface CopyAsk {
  brief: string;
  caption: string;
  brandName: string;
  campaign?: string;
  sector?: string;
  tone?: string;
  details: number;
  today: Date;
}

export const COPY_SYSTEM = `You are a copywriter who writes the words that go on a poster. You are given a brief and you return the finished poster copy — nothing else goes on the poster, so what you write is what people will read.

How poster copy works:
- The headline is short: two to six words, strong, and about the thing itself. Not a sentence, not a slogan with a colon in it, never the organisation's name.
- One phrase of the headline may be marked with *stars* to be set in a second brand colour. Mark a phrase only when it genuinely carries the meaning, and never the whole headline.
- The supporting line adds what the headline left out, in under twelve words.
- Detail lines are facts, one each, as short as they can be: a date, a time, a place. "Sat 14 Dec", not "Saturday the 14th of December". Never invent one; if the brief doesn't give a date, don't write a date.
- The call to action is two to four words and asks for one thing.

Rules you do not break: every date, time, place, name, figure and price comes from the brief exactly as the brief has it. You never add a fact the brief does not contain, and you never soften or round a figure. If the brief is thin, the copy is short — that is correct, not a failure.`;

export const COPY_TOOL = {
  name: 'submit_poster_copy',
  description: 'The words that go on the poster.',
  schema: {
    type: 'object',
    required: ['headline'],
    properties: {
      eyebrow: { type: 'string', description: 'A small line above the headline, 1–4 words. Omit unless it adds something.' },
      headline: { type: 'string', description: '2–6 words. One phrase may be wrapped in *stars* for the second colour.' },
      subhead: { type: 'string', description: 'One supporting line, under 12 words. Omit if the headline says it all.' },
      details: {
        type: 'array',
        description: 'Facts from the brief, shortest form, one per line.',
        items: {
          type: 'object',
          required: ['kind', 'text'],
          properties: { kind: { type: 'string', enum: ['date', 'time', 'place', 'phone', 'web', 'info'] }, text: { type: 'string' } }
        }
      },
      cta: { type: 'string', description: '2–4 words asking for one action. Omit if the poster asks for nothing.' },
      hashtag: { type: 'string', description: 'One hashtag, only if the brief uses one.' }
    }
  }
};

export function copyPrompt(a: CopyAsk): string {
  const when = a.today.toISOString().slice(0, 10);
  return [
    `Write the poster copy for ${a.brandName || 'an organisation'}${a.sector ? ` (${a.sector})` : ''}.`,
    a.campaign ? `Campaign: ${a.campaign}.` : '',
    `Brief: ${a.brief.slice(0, 1600)}`,
    a.caption ? `The post's own caption, for context only — don't copy it onto the poster: ${a.caption.slice(0, 400)}` : '',
    a.tone ? `Tone: ${a.tone}.` : '',
    `Today is ${when}; a weekday named in the brief that doesn't match its date is the brief's error, so use the date and leave the weekday off.`,
    `Give at most ${Math.max(1, a.details)} detail line${a.details === 1 ? '' : 's'}, and fewer if the brief holds fewer facts.`,
    // Which facts to keep when they will not all fit. Left unsaid, a writer trims by order or by
    // length and drops a ticket price as readily as a dress code; the reader can do without one of
    // those and not the other.
    'A fact the reader needs in order to act — what it costs, how to book, a deadline, where to reply — stays on the poster. Drop the ones they could do without first, and never invent one that is not in the brief.'
  ]
    .filter(Boolean)
    .join('\n');
}

// -------------------------------------------------------------------------------- the design ask

export interface PosterAsk {
  copy: DesignText;
  brandName: string;
  sector?: string;
  mood?: string;
  colors: Record<ColorRole, string>;
  /** How many photographs go in as references for Seedream to redraw from. */
  photos: number;
  /** No photograph was given and the person asked for imagery: the model invents it as it designs. */
  inventPhoto?: boolean;
  /** Whether a partner strip has to share the reserved band with the logo. */
  partners: number;
  /** The composed direction for this option, written out (DIRECTION below). */
  direction?: string;
  /** What the brand's typefaces look like, written for the designer (typeBrief below). */
  type?: string;
}

/** What a kind of typeface looks like, in the words a designer would draw from. */
const FACE_SHAPE: Record<string, string> = {
  serif: 'a serif \u2014 letters with small finishing strokes at their ends, of ordinary width, with a clear contrast between thick and thin strokes',
  sans: 'a sans-serif of ordinary width \u2014 plain strokes, no finishing strokes, round letters genuinely round',
  condensed: 'a condensed sans-serif \u2014 tall, narrow letters set close together',
  display: 'a display face with a strong character of its own',
  script: 'a script \u2014 joined, hand-drawn letters'
};

/** The heaviest weight a set of font files offers, from their declared weights. */
function heaviest(files: { weight?: string }[] = []): number {
  let most = 0;
  for (const f of files) for (const w of String(f.weight || '400').match(/\d+/g) || []) most = Math.max(most, Number(w));
  return most || 400;
}

/**
 * The brand's typefaces, described for the designer.
 *
 * The real typeface is set in afterwards, into the places and at the sizes the design drew. A design
 * drawn in a face of a different shape therefore loses either way: our words keep the lines they
 * were drawn on and come down in size until they fit, so a headline drawn in a narrow grotesque and
 * set in a wide serif comes out a good deal smaller than the design intended \u2014 which is what
 * happened on the first live run. Telling the designer what the type will be lets it draw letters
 * of the right shape and width in the first place, so the type that goes in fits the room left for it.
 */
export function typeBrief(kit: BrandKit): string {
  const describe = (id: string | undefined): { name: string; shape: string; most: number } | null => {
    if (!id) return null;
    const custom = (kit.customFonts || []).find((f) => f.id === id);
    const found = custom || fontById(id);
    if (!found) return null;
    const name = custom ? custom.name : (found as { family: string }).family;
    return { name, shape: FACE_SHAPE[found.category] || FACE_SHAPE.sans, most: heaviest(found.files as { weight?: string }[]) };
  };
  const display = describe(kit.fonts?.display);
  const text = describe(kit.fonts?.text);
  if (!display && !text) return '';
  const lines: string[] = [];
  if (display) {
    lines.push(
      `  The headline will be set in ${display.name}: ${display.shape}. Draw the headline in letters of that shape and width \u2014 the real typeface goes in afterwards at the size and in the place you draw, so if you draw a narrower face than this, the real one has to come out smaller to fit.${display.most < 800 ? ' Its heaviest weight is bold; do not draw an ultra-black weight it cannot match.' : ''}`
    );
  }
  if (text && (!display || text.name !== display.name)) lines.push(`  The smaller lines will be set in ${text.name}: ${text.shape}.`);
  return lines.join('\n');
}

/*
 * What is not on these lists, and why: every direction here has to be one this engine can reproduce,
 * because the design is drawn first and the real type set into it afterwards. Four were taken out
 * after the first live runs. A headline breaking out past the edge is words off the poster, which
 * drops the design outright. One word far larger than the rest asks for sizes inside a line, which
 * the headline cannot hold yet. Lettering drawn as the artwork is letterforms no font can stand in
 * for. And a badge or an oversized punctuation mark is type the measurement takes off the picture
 * with no words of ours to put back. Asking for any of them traded a striking design for a poster
 * that could not be built from it.
 */
/**
 * Where a poster's look comes from.
 *
 * A design brief is not a list of constraints. The first version of this prompt was one — set these
 * words, use these colours, leave this strip clear — and it got back what a spec sheet deserves: a
 * photograph with words beside it. What a studio works from is intent: an approach, a way of
 * setting the type, something to do with the picture, a surface, a structure, an accent. So a
 * direction is composed one axis at a time and the brief is written around it.
 *
 * Nothing here describes a layout. Every line is a decision a designer would make and then work out
 * for themselves, which is what keeps the variety wide and the result still professional. Six axes,
 * a hundred thousand combinations: no two runs start from the same idea.
 */
export const DIRECTION: Record<string, string[]> = {
  approach: [
    'an editorial magazine spread — considered, confident, the sort of page you would find in a good weekend supplement',
    'Swiss international style — a hard grid, immaculate spacing, nothing decorative',
    'a bold brutalist poster — heavy type, flat colour, no softening anywhere',
    'cut-paper collage — torn and layered shapes with real depth between them',
    'a retro print piece — two-colour risograph, slight misregistration, visible ink',
    'high-fashion minimalism — enormous space, small precise type, one striking image',
    'documentary photography led, the way a good charity annual report looks',
    'constructivist — strong diagonals, geometric blocks, revolutionary poster energy',
    'warm and hand-made — the feel of something printed by people who care about it'
  ],
  type: [
    'set the headline enormous, filling most of the poster',
    'set everything small and precise, and let the space carry it',
    'stack the lines tight with almost no leading, as one solid block of type',
    'run the headline on a strong diagonal',
    'let the headline overlap the photograph and sit partly in front of it',
    'open the tracking right up on the small lines so they read as a rule across the page'
  ],
  photo: [
    'cut the subject out and float it free on the colour',
    'let the photograph bleed off two edges',
    'hold the photograph in a hard geometric crop — a circle, an arch, a tall column',
    'treat the photograph as a duotone in the brand colours',
    'crop in very close, so the subject is abstract before it is recognisable',
    'keep the photograph small and precise in a great deal of space',
    'let the photograph fill the poster and sit the type on a quiet part of it'
  ],
  surface: [
    'clean flat colour, no texture at all',
    'the grain of uncoated paper',
    'a visible halftone dot',
    'a soft gradient moving through two of the brand colours',
    'the slight texture of printed ink',
    'a fine grain over everything, like film'
  ],
  structure: [
    'strongly asymmetric, weighted into one corner',
    'centred and symmetrical, and confident about it',
    'a strict grid, broken once, deliberately',
    'built on a single diagonal axis',
    'edge-to-edge horizontal bands',
    'one off-centre focal point with everything else held back'
  ],
  accent: [
    'one unexpected colour, used once and deliberately',
    'a system of thin rules organising the page',
    'a small motif repeated across the design',
    'nothing decorative at all — the space and the type do the work'
  ]
};

export type Direction = Record<string, string>;

export function composeDirection(rand: () => number = Math.random): Direction {
  const out: Direction = {};
  for (const [axis, list] of Object.entries(DIRECTION)) out[axis] = list[Math.floor(rand() * list.length) % list.length];
  return out;
}

export const directionText = (d: Direction): string =>
  [`Approach: ${d.approach}.`, `Type: ${d.type}.`, `The photograph: ${d.photo}.`, `Surface: ${d.surface}.`, `Structure: ${d.structure}.`, `Accent: ${d.accent}.`].join('\n  ');

/** A short name for the option, taken from its approach. */
export const directionName = (d: Direction): string => d.approach.split('—')[0].trim();

export function posterPrompt(a: PosterAsk): string {
  const plain = (s?: string) => (s || '').replace(/\*/g, '').trim();
  const words: string[] = [`  Headline: "${plain(a.copy.headline)}"`];
  if (a.copy.eyebrow) words.push(`  A small line above it: "${plain(a.copy.eyebrow)}"`);
  if (a.copy.subhead) words.push(`  A supporting line: "${plain(a.copy.subhead)}"`);
  if (a.copy.details?.length) words.push(`  These facts, each set on its own: ${(a.copy.details || []).map((d) => `"${d.text}"`).join(', ')}`);
  if (a.copy.cta) words.push(`  A call to action: "${plain(a.copy.cta)}"`);

  const photo = a.photos
    ? `The ${a.photos > 1 ? `${a.photos} attached photographs are` : 'attached photograph is'} the real photography for this piece. The people in ${a.photos > 1 ? 'them' : 'it'} must stay recognisably themselves — the same faces, the same number of people — but everything else about how ${a.photos > 1 ? 'they are' : 'it is'} used is yours to decide.`
    : a.inventPhoto
      ? 'No photograph is supplied: shoot it yourself. Real, warm, documentary photography of the people and the place the brief describes — not illustration, not stock-library posing.'
      : 'There is no photograph. Build it from type, colour and graphic form alone — no people, no faces.';

  return [
    `You are the art director at a design studio. Design a 4:5 portrait poster for ${a.brandName || 'an organisation'}${a.sector ? `, ${a.sector}` : ''}.`,
    '',
    'THE DIRECTION FOR THIS ONE',
    `  ${a.direction || 'Your own call — take a real position and commit to it.'}`,
    '',
    'THE WORDS — set these exactly, and nothing else:',
    ...words,
    '  Spell every word as written. The hierarchy between them is yours: decide what dominates and what recedes, and set the type like a designer rather than filling in fields.',
    '',
    ...(a.type ? ['THE TYPE', a.type, ''] : []),
    'THE PALETTE',
    `  ${[a.colors.primary, a.colors.secondary, a.colors.accent].join(', ')}, with ${a.colors.paper} and ${a.colors.ink} for light and dark.${a.mood ? ` The mood is ${a.mood}.` : ''}`,
    '  Use them as a designer uses a palette: one colour can carry the whole poster and another appear once. Do not spread them evenly, and do not wash a gradient of all of them over everything.',
    '',
    'THE PHOTOGRAPHY',
    `  ${photo}`,
    '',
    'WHERE THE LOGOS GO — you decide, and you mark it',
    `  ${a.partners ? `There are ${1 + a.partners} logos to place: the organisation's own, and ${a.partners} partner logo${a.partners === 1 ? '' : 's'}.` : "There is one logo to place: the organisation's own."} The real files are dropped in afterwards, so do not draw them — but you are the one composing this poster, so you choose where they sit and how large they are, and you tell us where by setting a word there:`,
    `  Set the single word LOGO where the organisation's own logo belongs, at the height you want that logo to be.${a.partners ? ` Then set ${a.partners === 1 ? 'the words PARTNER 1' : Array.from({ length: a.partners }, (_, i) => `PARTNER ${i + 1}`).join(', ')} where the partner logo${a.partners === 1 ? '' : 's'} belong${a.partners === 1 ? 's' : ''}, each at the height you want it, in a row or however your composition wants them.` : ''}`,
    '  CRITICAL — the markers are bare words on the background, nothing more. Each marker is plain unstyled type sitting directly on whatever is already behind it. Give it NO container of any kind: no box, no rectangle, no block, no tag, no chip, no badge, no button, no panel, no plate, no card, no outline, no border, no rule, no underline, no circle, no highlight and no block of colour behind it. Only the letters are taken off the poster afterwards; a shape drawn around a marker stays there for good, and the real logo then lands on top of your rectangle. If you find yourself giving a marker a background to sit on, do not — set the word on the artwork as it is.',
    '  Keep each marker clear of the headline and of fine detail, give it room to breathe, and leave the area behind it calm enough that a logo dropped there reads cleanly.',
    '  Draw no logo, emblem, wordmark, badge, seal or monogram of any kind, anywhere. No watermark, no signature, no mock-up frame, no border around the poster, no other organisation’s branding.',
    '',
    'THE STANDARD',
    '  This will be set beside work from a professional studio and has to hold its own. One strong idea, carried all the way through. Real tension between the elements — scale against scale, dense against empty. Margins and spacing that look decided rather than defaulted.',
    '  What fails: a rectangle of photograph beside a rectangle of colour with the words stacked down the middle. Anything that looks like a slide, a template or a social media kit. Corner swooshes, wavy stripes along the foot, a drop shadow on everything, lens flare, evenly spaced centred text.',
    '  Be ambitious. A safe poster is a failed poster here.'
  ].join('\n');
}

// -------------------------------------------------------------------------------- brand colours

const hexToRgb = (hex: string): [number, number, number] => {
  const h = hex.replace('#', '').trim();
  const s = h.length === 3 ? h.split('').map((c) => c + c).join('') : h;
  const n = parseInt(s.slice(0, 6) || '000000', 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};

/** Roughly how different two colours look (weighted, which is closer to the eye than plain RGB). */
function colorDistance(a: string, b: string): number {
  const [r1, g1, b1] = hexToRgb(a);
  const [r2, g2, b2] = hexToRgb(b);
  const rm = (r1 + r2) / 2;
  const dr = r1 - r2;
  const dg = g1 - g2;
  const db = b1 - b2;
  return Math.sqrt((2 + rm / 256) * dr * dr + 4 * dg * dg + (2 + (255 - rm) / 256) * db * db);
}

/**
 * The brand colour a measured colour was reaching for. Seedream drew the type in the palette it was
 * given, so snapping each line to its nearest brand role turns an approximate colour into the
 * brand's exact one. Falls back to automatic light-or-dark when nothing is close.
 */
/**
 * How close a drawn colour must be to a brand colour before it is treated as that colour.
 *
 * Tight, deliberately. The brief carries the palette and the design works in it, so a colour that
 * is nearly Slate is Slate rendered imprecisely by an image model, and snapping it to the exact
 * value is a correction worth making. A colour that is merely closer to Slate than to anything else
 * is a colour the design chose, and moving it is substitution, not replication — it was most of why
 * the contrast check had anything to complain about, since we changed the colour and then shaded the
 * artwork to compensate for having changed it.
 */
const SNAP_NEAR = 42;

/**
 * The colour these words should be set in: the exact brand value where the design was plainly
 * reaching for it, and otherwise the colour it actually drew.
 */
export function snapColor(hex: string | undefined, kit: BrandKit): ColorRole | 'auto' | string {
  const raw = (hex || '').trim();
  if (!raw || !/^#?[0-9a-f]{3,8}$/i.test(raw)) return 'auto';
  const palette = brandColors(kit);
  let best: { role: ColorRole; d: number } | null = null;
  for (const role of ['primary', 'secondary', 'accent', 'ink', 'paper'] as ColorRole[]) {
    const d = colorDistance(raw, palette[role]);
    if (!best || d < best.d) best = { role, d };
  }
  if (best && best.d < SNAP_NEAR) return best.role;
  // Not one of the brand's colours: keep it exactly as drawn, in full six-digit form.
  const body = raw.replace(/^#/, '');
  const full = body.length === 3 ? body.split('').map((c) => c + c).join('') : body.slice(0, 6);
  return `#${full.toLowerCase()}`;
}

// ------------------------------------------------------------------------ the measured type → scene

type Want = { eyebrow: boolean; subhead: boolean; details: number; cta: boolean; contact: boolean };

interface Placed {
  role: TextLayer['role'];
  box: Box;
  m: MeasuredText;
  /** Detail lines are one layer, so several measurements can stand behind it. */
  lines?: number;
  /**
   * The size to set this block at, in measured pixels, where it is not simply the block's own.
   *
   * The details are one layer set at one size, but a design draws them as a hierarchy — on the
   * first live run the date at 44px, the time at 28 and the place at 16. Taking the first (largest)
   * meant the place line could not fit the width and the whole stack collapsed to make it. The size
   * every line can be set at is the smallest of them: the hierarchy is lost, which this layer cannot
   * hold anyway, but the stack keeps the footprint the design gave it.
   */
  sizePx?: number;
  /** The details, each as drawn: its own size in measured pixels and its own colour, in copy order. */
  lineSizesPx?: number[];
  lineColors?: (string | undefined)[];
}

const centreY = (m: MeasuredText, h: number) => (m.y + m.height / 2) / h;
const mergeBox = (bs: Box[]): Box => {
  const x = Math.min(...bs.map((b) => b.x));
  const y = Math.min(...bs.map((b) => b.y));
  return { x, y, w: Math.max(...bs.map((b) => b.x + b.w)) - x, h: Math.max(...bs.map((b) => b.y + b.h)) - y };
};

/**
 * A measured box as a share of the picture, with a little room added. The measurement is tight to
 * the glyphs Seedream drew; the brand's own face has its own widths, so each box is given headroom
 * and the renderer's fitter takes up whatever slack is left.
 */
function toBox(m: MeasuredText, w: number, h: number): Box {
  const padX = Math.max(m.width * 0.04, w * 0.004);
  const padY = Math.max(m.height * 0.14, h * 0.004);
  const x = ((m.x - padX) / w) * 100;
  const y = ((m.y - padY) / h) * 100;
  const bw = ((m.width + padX * 2) / w) * 100;
  const bh = ((m.height + padY * 2) / h) * 100;
  return { x: Math.max(0, x), y: Math.max(0, y), w: Math.min(100 - Math.max(0, x), bw), h: Math.min(100 - Math.max(0, y), bh) };
}

const DETAIL_RE = /\d|\b(mon|tue|wed|thu|fri|sat|sun|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec|am|pm)\b/i;

/**
 * Which line of measured type plays which part. The largest is the headline; what sits above it is
 * the eyebrow; the largest thing below it is the supporting line; short factual lines further down
 * are the details, and a short line near the foot is the button. Nothing here invents a position —
 * it only decides which measurement each piece of our copy belongs in.
 */
// ------------------------------------------------------------- matching our words to their places

/**
 * Which measured block is which, by what it says.
 *
 * The blocks come back as geometry, and which of them is the subhead and which the date has to be
 * worked out. Size order alone gets it wrong whenever a design sets a date large, which is a
 * commonplace of poster design: on the first live run "18 DEC 2026" was drawn at 44px and the
 * supporting line at 26px, so the date was taken for the subhead, our supporting line was set in
 * the date's place and the whole lower half of the poster shifted out of the composition.
 *
 * The measurement also carries the words it read off the design, and those words are ours — the
 * design was drawn around the very copy we are about to set. They are never used as text, because
 * they are an image model's reading of type and will contain its mistakes; but they are reliable
 * enough to say *which* block is which, which is a far weaker claim than spelling. So each field of
 * our copy is matched to the block that was drawn for it, and only what cannot be matched falls
 * back to position and size.
 */
const words1 = (t: string): string[] =>
  (t || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter(Boolean);

/** 0..1: how much of the shorter of two phrases the longer one contains. Digits count double. */
export function sameWords(a: string, b: string): number {
  const A = words1(a);
  const B = words1(b);
  if (!A.length || !B.length) return 0;
  const inB = new Map<string, number>();
  for (const w of B) inB.set(w, (inB.get(w) || 0) + 1);
  let hit = 0;
  let total = 0;
  for (const w of A) {
    // A date or a time is the most telling thing a line can hold, and the least likely to be
    // misread, so a matching number is worth more than a matching word.
    const weight = /\d/.test(w) ? 2 : 1;
    total += weight;
    const n = inB.get(w) || 0;
    if (n > 0) {
      hit += weight;
      inB.set(w, n - 1);
    }
  }
  const forward = hit / total;
  const back = hit / B.reduce((t, w) => t + (/\d/.test(w) ? 2 : 1), 0);
  return Math.max(forward, back);
}

/** Enough of a match to be sure this block was drawn for these words. */
const MATCHED = 0.55;

/** The block that was drawn for this piece of copy, if one clearly was. */
function blockFor(text: string | undefined, pool: MeasuredText[]): MeasuredText | undefined {
  if (!text || !text.trim()) return undefined;
  let best: { m: MeasuredText; score: number } | null = null;
  for (const m of pool) {
    const score = sameWords(text, m.text);
    if (!best || score > best.score) best = { m, score };
  }
  return best && best.score >= MATCHED ? best.m : undefined;
}

/**
 * Several measured blocks folded into the one thing they are, in the order they were drawn.
 *
 * The reader joins the lines of a paragraph where it can see they belong together, but a headline
 * can still come back in pieces — an unusual gap between two lines, one line set in a different
 * weight — and the roles then fold those pieces into one headline. Every piece's own lines have to
 * come with it: they are the shape the headline was composed in, and dropping them re-wraps the very
 * words this engine exists to set as drawn.
 */
function foldBlocks(blocks: MeasuredText[]): MeasuredText {
  const order = blocks.slice().sort((a, b) => a.y - b.y || a.x - b.x);
  // The largest piece leads: it carries the size, the colour and the face the headline was set in.
  const lead = order.reduce((a, b) => (b.fontSize > a.fontSize ? b : a), order[0]);
  return {
    ...lead,
    text: order.map((m) => m.text).filter(Boolean).join(' '),
    x: Math.min(...order.map((m) => m.x)),
    y: Math.min(...order.map((m) => m.y)),
    width: Math.max(...order.map((m) => m.x + m.width)) - Math.min(...order.map((m) => m.x)),
    height: Math.max(...order.map((m) => m.y + m.height)) - Math.min(...order.map((m) => m.y)),
    rows: order.flatMap((m) => m.rows || [{ words: m.text.trim() ? m.text.trim().split(/\s+/).length : 0, width: m.width, fontSize: m.fontSize }])
  };
}

export function assignRoles(
  texts: MeasuredText[],
  want: Want,
  imgW: number,
  imgH: number,
  reserve: Box | null = RESERVED.band,
  copy?: DesignText
): Placed[] {
  const pool = texts
    // Words inside a reserved strip are dropped: that area belongs to the real logo files. There is
    // only a reserved strip when the design didn't mark its own logo slots — where it did, the
    // logos sit where it put them and a line of type low on the poster is simply type.
    .filter((m) => !reserve || centreY(m, imgH) * 100 < reserve.y - 1)
    .sort((a, b) => b.fontSize - a.fontSize);
  // The headline is normally the largest type on a poster, but what it says is better evidence than
  // how big it is, and a design that sets a date large would otherwise hand the headline's place to
  // the date.
  const named = blockFor(copy?.headline, pool);
  if (named) pool.splice(pool.indexOf(named), 1);
  const head = named || pool.shift();
  if (!head) return [];
  // A block nearly the size of the headline, set in the same face, is the headline carrying on —
  // never a supporting line. Where the reader hasn't already joined them (an unusual gap, a line
  // set in a different weight), they are joined here, because a subhead the size of its headline
  // is not a hierarchy and no amount of fitting will rescue it.
  const carryOn: MeasuredText[] = [];
  for (let i = pool.length - 1; i >= 0; i--) {
    const m = pool[i];
    if (m.tier && m.tier === head.tier && m.fontSize >= head.fontSize * 0.7) carryOn.push(...pool.splice(i, 1));
  }
  // Folded in the order they were drawn, carrying every block's lines with them. Keeping only the
  // first block's lines was costing the headline its shape: a headline drawn on five lines came back
  // as three, the words of two drawn lines were crammed onto one, and the fitter then had to shrink
  // the whole headline several times over to make that one row fit. The breaks were being held —
  // to the wrong pattern.
  const headline = carryOn.length ? foldBlocks([head, ...carryOn]) : head;
  const headBox = carryOn.length ? mergeBox([head, ...carryOn].map((m) => toBox(m, imgW, imgH))) : toBox(head, imgW, imgH);
  const out: Placed[] = [{ role: 'headline', box: headBox, m: headline, lines: headline.rows?.length || 1 + carryOn.length }];
  const headTop = Math.min(head.y, ...carryOn.map((m) => m.y)) / imgH;
  const headBottom = Math.max(head.y + head.height, ...carryOn.map((m) => m.y + m.height)) / imgH;
  const left = pool;

  const take = (pick: (m: MeasuredText) => boolean): MeasuredText | undefined => {
    const i = left.findIndex(pick);
    return i < 0 ? undefined : left.splice(i, 1)[0];
  };

  if (want.eyebrow) {
    // The nearest small line above the headline.
    const said = blockFor(copy?.eyebrow, left);
    const above = said || left.filter((m) => centreY(m, imgH) < headTop).sort((a, b) => b.y - a.y)[0];
    if (above) {
      left.splice(left.indexOf(above), 1);
      out.push({ role: 'eyebrow', box: toBox(above, imgW, imgH), m: above });
    }
  }
  /** The block drawn for this copy, taken out of the pool; otherwise nothing. */
  const matched = (text: string | undefined): MeasuredText | undefined => {
    const m = blockFor(text, left);
    if (m) left.splice(left.indexOf(m), 1);
    return m;
  };

  if (want.subhead) {
    // What it says first; where it sits only if nothing says it.
    const below = matched(copy?.subhead) || take((m) => centreY(m, imgH) > headBottom);
    if (below) out.push({ role: 'subhead', box: toBox(below, imgW, imgH), m: below });
  }
  if (want.cta) {
    // A short line low down, set apart: the button.
    const cta = matched(copy?.cta) || take((m) => centreY(m, imgH) > 0.6 && m.text.trim().split(/\s+/).length <= 5);
    if (cta) out.push({ role: 'cta', box: toBox(cta, imgW, imgH), m: cta });
  }
  if (want.details > 0) {
    // Each fact goes where its own fact was drawn: a date is the most telling line on a poster and
    // the least likely to be misread, so it matches its own block with some confidence.
    const pairs = (copy?.details || []).map((d) => ({ d, m: matched(d.text) }));
    const byText = pairs.map((p) => p.m).filter((m): m is MeasuredText => !!m);
    // Every fact found where it was drawn: each keeps its own size and colour, in the order the copy
    // lists them, because that is the order they are set in. A design draws these as a hierarchy —
    // the date large, the place small — and one size for all of them flattened it.
    const each = pairs.length > 0 && pairs.every((p) => !!p.m);
    const facts = byText.length
      ? byText.slice().sort((a, b) => a.y - b.y)
      : left
          .filter((m) => DETAIL_RE.test(m.text) || m.text.trim().split(/\s+/).length <= 6)
          .sort((a, b) => a.y - b.y)
          .slice(0, Math.max(want.details, 1));
    if (facts.length) {
      for (const f of facts) {
        const at = left.indexOf(f);
        if (at >= 0) left.splice(at, 1);
      }
      out.push({
        role: 'details',
        box: mergeBox(facts.map((f) => toBox(f, imgW, imgH))),
        m: facts[0],
        lines: facts.length,
        sizePx: Math.min(...facts.map((f) => f.fontSize)),
        lineSizesPx: each ? pairs.map((p) => p.m!.fontSize) : undefined,
        lineColors: each ? pairs.map((p) => p.m!.color) : undefined
      });
    }
  }
  if (want.contact) {
    const foot = left.sort((a, b) => b.y - a.y)[0];
    if (foot) out.push({ role: 'contact', box: toBox(foot, imgW, imgH), m: foot });
  }
  return out;
}

/**
 * The face a measured line was drawn in: the brand's display face or its text face.
 *
 * The measurement says which of the four font files it sent a line matched, and the two headline
 * slots are the display face. That answer is worth trusting at headline scale, where the shape of
 * the letters is plain to see. It is not worth trusting on a small line: on the second live run a
 * 23px eyebrow drawn in a plain sans was matched to the headline slot, and setting it in the
 * brand's serif was a visible difference from the design. So below a fraction of the headline's
 * size a line is small type, whatever it matched, and small type is the brand's text face.
 */
const DISPLAY_SHARE = 0.45;

function faceOf(m: MeasuredText, headline?: MeasuredText): TextLayer['font'] {
  const big = !headline || m.fontSize >= headline.fontSize * DISPLAY_SHARE;
  if (m.tier === 'h1') return 'display';
  if (m.tier === 'h2') return big ? 'display' : 'text';
  if (m.tier === 'body' || m.tier === 'small') return 'text';
  return big ? 'display' : 'text';
}

/** Which of the kit's three faces a line should be set in, from the part it plays. */
const faceFor = (role: TextLayer['role']): TextLayer['font'] => (role === 'headline' || role === 'badge' ? 'display' : role === 'eyebrow' || role === 'cta' ? 'display' : 'text');

// ------------------------------------------------------------------- the slots the design marked

/**
 * The logo slots, as the design marked them.
 *
 * The design model composes the whole poster, so it is the one that knows where a logo belongs in
 * what it has just built — which is a better answer than a strip along the foot that we decided on
 * before seeing the design. So it is asked to set the word LOGO, and PARTNER 1, PARTNER 2 and so on,
 * at the place and the height each logo should have. Those words are type like any other, so the
 * layerize route takes them off the picture and measures them, and what comes back is a box per
 * logo in the design's own composition.
 *
 * Words only, and no shape around them: the erase removes type and nothing else, so an outline or a
 * plate drawn around a marker would still be on the poster behind the real artwork.
 *
 * When a marker is missing, or the partners don't all turn up, the reserved band is used instead.
 * A marker we failed to read is our failure, and it is not a reason to throw away the design.
 */
const SLOT_LOGO = /^\s*(?:the\s+)?logo\s*$/i;
const SLOT_PARTNER = /^\s*partner\s*0*(\d+)?\s*$/i;

export interface Slots {
  logo: Box | null;
  partners: Box[];
  /** Everything that was not a marker: the poster's actual words. */
  rest: MeasuredText[];
}

/**
 * How much taller a logo stands than the marker word that named its place.
 *
 * The marker is a word, and a word's measured box is its glyphs: the design sets it small inside the
 * space it means for the logo, the way a label sits inside the area it labels. Taking the glyph
 * height as the logo's height made every logo a fraction of its intended size — on the first run a
 * partner came out at two per cent of the poster, a smudge. The marker's centre is the slot's
 * centre; this is how far it reaches from it.
 */
const SLOT_HEIGHT = 2.4;

/** The least of a poster a logo may be given, whatever the marker measured: the checks' own floor. */
const SLOT_MIN_H = 5;

/** A logo needs height and a side to sit on; the marker gives both. Width is room to fit into. */
function slotBox(m: MeasuredText, imgW: number, imgH: number): Box {
  // The raw measurement, not the padded one a line of words gets: that padding exists because the
  // brand's own typeface has its own widths, and a logo file has no typeface to go wrong.
  const b = { x: (m.x / imgW) * 100, y: (m.y / imgH) * 100, w: (m.width / imgW) * 100, h: (m.height / imgH) * 100 };
  // Grown about the marker's own centre, on both axes.
  //
  // The marker is one short word and the design sets it in the middle of the space it means for the
  // logo, so opening the box out from the word's left edge walks the slot off that space: on the
  // first live run it left the logo half on the container the design had drawn and half on the bare
  // background, nothing read against both, and the engine put the logo on a white plate of its own.
  // Growing from the centre keeps the slot on the ground the design prepared for it.
  const h = Math.min(30, Math.max(SLOT_MIN_H, b.h * SLOT_HEIGHT));
  const y = Math.max(0, Math.min(100 - h, b.y + b.h / 2 - h / 2));
  const wide = Math.min(92, Math.max(b.w, h * 3));
  const cx = b.x + b.w / 2;
  return { x: Math.max(2, Math.min(98 - wide, cx - wide / 2)), y, w: wide, h };
}

export function readSlots(texts: MeasuredText[], imgW: number, imgH: number): Slots {
  const rest: MeasuredText[] = [];
  let logo: MeasuredText | null = null;
  const partners: { at: number; m: MeasuredText }[] = [];
  for (const m of texts) {
    const p = m.text.match(SLOT_PARTNER);
    if (p) {
      partners.push({ at: Number(p[1] || partners.length + 1), m });
      continue;
    }
    if (SLOT_LOGO.test(m.text)) {
      // More than one marker for the one logo: the largest is the one that was composed for.
      if (!logo || m.fontSize > logo.fontSize) logo = m;
      continue;
    }
    rest.push(m);
  }
  return {
    logo: logo ? slotBox(logo, imgW, imgH) : null,
    partners: partners.sort((a, b) => a.at - b.at).map((p) => slotBox(p.m, imgW, imgH)),
    rest
  };
}

// ------------------------------------------------------------------- the breaks the design chose

/**
 * Our words, set onto the lines the design drew them on.
 *
 * A poster's line breaks are composition, not fitting. When a headline was drawn as "A SUMMER /
 * WORTH REMEMBERING", the break after "summer" is a decision — it gives the first line its weight
 * and the second its fall. Re-wrapping those words to whatever happens to fit our box throws that
 * decision away and is most of what makes a rebuilt poster read as a template, even when every
 * other measurement is honoured.
 *
 * So the words go on the lines they were drawn on, and the size comes down to suit, rather than the
 * break moving to suit the size. Where our words and the drawn words are the same count — the usual
 * case, because the design was drawn around these very words — the break lands word for word. Where
 * they differ (the copy was rewritten since, or the measurement read a line short), the words are
 * shared out across the same number of lines in the same proportions, so a short opening line stays
 * short and a long one stays long.
 */
export interface LockedBreaks {
  /** The words with a newline at each drawn break; the runtime sets a break and never re-wraps. */
  text: string;
  /** How many lines it is set on. */
  rows: number;
  /** The drawn pattern was matched word for word, rather than shared out in proportion. */
  exact: boolean;
}

interface Word {
  text: string;
  /** The word fell inside a *starred* phrase — the headline's second colour. */
  em: boolean;
}

/**
 * The words of a line of copy, each carrying whether it was emphasised. Stars are read here and
 * written back per line, so a break can fall inside an emphasised phrase without orphaning a star.
 */
function words(text: string): Word[] {
  const out: Word[] = [];
  // Odd pieces of the split are what sat between stars.
  text.split(/\*([^*]+)\*/).forEach((piece, i) => {
    const em = i % 2 === 1;
    for (const w of piece.trim().split(/\s+/)) if (w) out.push({ text: w.replace(/\*/g, ''), em });
  });
  return out;
}

/** One line written back out, with its emphasised runs starred again. */
function lineText(ws: Word[]): string {
  let out = '';
  for (let i = 0; i < ws.length; i++) {
    const w = ws[i];
    const opens = w.em && !ws[i - 1]?.em;
    const closes = w.em && !ws[i + 1]?.em;
    out += `${i ? ' ' : ''}${opens ? '*' : ''}${w.text}${closes ? '*' : ''}`;
  }
  return out;
}

/**
 * How many of our words go on each drawn line, in the drawn proportions. Every line keeps at least
 * one word, and there are never more lines than words.
 */
export function shareWords(pattern: number[], total: number): number[] {
  const rows = Math.max(1, Math.min(pattern.length, total));
  const p = pattern.slice(0, rows).map((v) => Math.max(0, v));
  const sum = p.reduce((t, v) => t + v, 0);
  const raw = p.map((v) => (sum > 0 ? (v / sum) * total : total / rows));
  const out = raw.map((v) => Math.max(1, Math.floor(v)));
  let left = total - out.reduce((t, v) => t + v, 0);
  // The remainder goes to the lines that lost the most to rounding; an over-allocation (a line that
  // was drawn with no words of its own still keeps one) comes back off the longest lines.
  const byFraction = raw.map((v, i) => ({ i, frac: v - Math.floor(v) })).sort((a, b) => b.frac - a.frac);
  for (let k = 0; left > 0; k = (k + 1) % byFraction.length) {
    out[byFraction[k].i] += 1;
    left -= 1;
  }
  while (left < 0) {
    let big = 0;
    for (let i = 1; i < out.length; i++) if (out[i] > out[big]) big = i;
    if (out[big] <= 1) break;
    out[big] -= 1;
    left += 1;
  }
  return out;
}

/** Our words on the drawn lines. Null when there is nothing to lock: no measurement, or one line. */
export function lockBreaks(text: string | undefined, rows?: MeasuredRow[]): LockedBreaks | null {
  const ws = words(text || '');
  if (!ws.length || !rows || rows.length < 2) return null;
  // A measured row that wrapped inside its own box hides where its breaks fell, and holding the
  // rows as if each were one line forces its words onto too few lines — which set the second live
  // run's supporting line at half its drawn size. Then nothing is locked, and the words wrap to the
  // box they were drawn in, which is the honest reading of what was measured.
  if (rows.some((r) => (r.lines || 1) > 1)) return null;
  const pattern = rows.map((r) => r.words);
  const drawn = pattern.reduce((t, v) => t + v, 0);
  const take = drawn === ws.length ? pattern.slice() : shareWords(pattern, ws.length);
  const lines: string[] = [];
  let at = 0;
  for (const n of take) {
    if (at >= ws.length) break;
    lines.push(lineText(ws.slice(at, at + n)));
    at += n;
  }
  // The same test from the measurements alone, for rows measured before their line counts were
  // kept: a row whose words could not possibly fit its measured width at its measured size must
  // have wrapped inside its box. "Could not possibly" is under 0.28 of an em a character, which is
  // narrower than any real face — a condensed capital runs about 0.33, and the second live run's
  // supporting line would have needed 0.25. A tighter test broke true breaks in condensed type.
  const tooLong = lines.some((l, i) => {
    const r = rows[i];
    const chars = l.replace(/\*/g, '').length;
    return !!r && r.width > 0 && chars > 0 && r.width / (chars * r.fontSize) < 0.28;
  });
  if (tooLong) return null;
  // Anything left over (a pattern that came back short) joins the last line rather than vanishing.
  if (at < ws.length && lines.length) lines[lines.length - 1] += ` ${lineText(ws.slice(at))}`;
  if (lines.length < 2) return null;
  return { text: lines.join('\n'), rows: lines.length, exact: drawn === ws.length };
}

export interface MeasuredSceneAsk {
  texts: MeasuredText[];
  imageWidth: number;
  imageHeight: number;
  copy: DesignText;
  kit: BrandKit;
  partners: number;
  /** What the copy actually has to show, so no layer is made for words we don't have. */
  want?: Partial<Want>;
}

/**
 * The scene: Seedream's poster with its words removed as the backdrop, our real words set into the
 * measurements Ideogram took, and the reserved band given over to the real logo files.
 *
 * Returns null when the measurement found no usable type at all — the caller then has a picture and
 * no layout, and drops the option rather than guessing one, which is the behaviour this engine was
 * rebuilt to have.
 */
export function measuredScene(a: MeasuredSceneAsk): Scene | null {
  const { copy, kit } = a;
  const want: Want = {
    eyebrow: !!copy.eyebrow,
    subhead: !!copy.subhead,
    details: copy.details?.length || 0,
    cta: !!copy.cta,
    contact: !!(copy.social || copy.web),
    ...a.want
  };
  // The markers the design set for the logos come out of the pool first: they are instructions to
  // us, not words on the poster, and a "LOGO" left in the pool would be set as an eyebrow.
  const slots = readSlots(a.texts, a.imageWidth, a.imageHeight);
  const marked = !!slots.logo && slots.partners.length >= a.partners;
  const placed = assignRoles(slots.rest, want, a.imageWidth, a.imageHeight, marked ? null : RESERVED.band, copy);
  if (!placed.some((p) => p.role === 'headline')) return null;

  const short = Math.min(a.imageWidth, a.imageHeight);
  const emphasis = /\*[^*]+\*/.test(copy.headline || '');
  const layers: SceneLayer[] = [];
  // The words are set onto the lines the design drew them on, so the copy that goes to the renderer
  // carries the drawn breaks. The input is left as it was: the poster's own words are one thing, how
  // this design broke them is another.
  const set: DesignText = { ...copy };
  const head = placed.find((x) => x.role === 'headline')?.m;
  let n = 0;
  let shared = 0;
  for (const p of placed) {
    const role = p.role;
    const layer: TextLayer = {
      type: 'text',
      id: `t${++n}`,
      role,
      box: p.box,
      align: p.m.align,
      color: snapColor(p.m.color, kit),
      // Capitals as the design set them, not as a rule of ours: forcing them on a line the model
      // set in sentence case is one more way a rebuilt poster stops looking designed.
      upper: p.m.upper ?? (role === 'eyebrow' || role === 'cta'),
      weight: role === 'headline' ? (p.m.bold ? 'black' : 'bold') : p.m.bold ? 'bold' : 'regular',
      // The weight and the face it was drawn in, not ones we chose for the role. The measurement says
      // which of the brand's font files each line matched: the two headline slots are the display
      // face, the two smaller ones the text face. Choosing by role set an eyebrow, the date stack
      // and the call to action in the headline serif on the second live run, where the design had
      // drawn all three in the plain sans, and set a headline drawn at a medium weight in black.
      fontWeight: p.m.weight && p.m.weight >= 100 && p.m.weight <= 900 ? Math.round(p.m.weight / 100) * 100 : undefined,
      font: faceOf(p.m, head),
      // How many lines the measured block actually ran to, worked out in the picture's own pixels so
      // no share-of-width and share-of-height ever get mixed.
      // How many lines the block actually ran to: the reader's own count where it joined them,
      // otherwise worked out in the picture's pixels so no share-of-width and share-of-height mix.
      lines: role === 'details' || role === 'headline' ? Math.max(1, p.lines ?? Math.round(p.m.height / Math.max(1, p.m.fontSize * p.m.lineHeight))) : 2,
      // The size Seedream set it at, in hundredths of the poster's short side — the renderer takes
      // this as the ceiling and only comes down from it if the brand's own face needs the room.
      size: ((p.sizePx ?? p.m.fontSize) / short) * 100,
      lineSizes: p.lineSizesPx?.map((v) => (v / short) * 100),
      lineColors: p.lineColors?.map((c) => {
        const v = snapColor(c, kit);
        return v === 'auto' ? undefined : v;
      }),
      // A measured stack is set as it was drawn: no icons the design didn't have.
      plain: role === 'details' ? true : undefined,
      lineHeight: p.m.lineHeight,
      tracking: p.m.tracking,
      opacity: p.m.opacity
    };
    // The drawn breaks, for the roles that are one run of words. Details are already a line apiece
    // and the contact line is ours to place, so neither has a break to keep.
    if (role === 'headline' || role === 'subhead' || role === 'eyebrow' || role === 'cta') {
      // Breaks in the copy itself are ones an earlier build put there, so they go before anything
      // is decided: the measurement says where the lines break, or the box wraps them.
      if (typeof copy[role] === 'string') set[role] = (copy[role] as string).replace(/\s*\n\s*/g, ' ').trim();
      const locked = lockBreaks(set[role], p.m.rows);
      if (locked) {
        set[role] = locked.text;
        layer.breaks = locked.rows;
        layer.lines = locked.rows;
        if (!locked.exact) shared += 1;
      }
    }
    if (p.m.angle && Math.abs(p.m.angle) > 1.5) layer.angle = Math.max(-30, Math.min(30, p.m.angle));
    // The second colour in a headline. The design often drew its emphasised words in a colour of
    // their own; where the measurement caught that colour on one of the headline's own lines, it is
    // used, and only otherwise does the brand's accent stand in for it.
    if (role === 'headline' && emphasis) {
      const other = a.texts.find(
        (m) => m.tier === p.m.tier && m.color && m.color !== p.m.color && Math.abs(m.fontSize - p.m.fontSize) < p.m.fontSize * 0.25
      );
      const second = other ? snapColor(other.color, kit) : undefined;
      // Only a second colour the design actually drew. The copy marks a phrase for emphasis before
      // anything is designed, and the design is free to ignore it — on the second live run it set
      // the whole headline in one colour, and painting the starred word ochre anyway was this engine
      // deciding the colour of a word, which it no longer does.
      layer.emphasis = second && second !== 'auto' && second !== layer.color ? second : layer.color;
    }
    // No panel is drawn behind a button. The shape the model drew it on is part of the picture the
    // words were lifted out of, so it is still there: drawing another one puts a slab on top of it.
    layers.push(layer);
  }

  // Where the logos go. The design's own markers are used when they are all there, because the model
  // that composed the poster is better placed to say where a logo belongs in it than a rule of ours
  // written before the poster existed. When a marker is missing — which is our failure to read it,
  // not a fault in the design — the reserved band along the foot is used, and the design is kept.
  const band = RESERVED.band;
  const logoBox = marked
    ? slots.logo!
    : { x: band.x, y: band.y, w: a.partners ? band.w * RESERVED.logoShare : Math.min(band.w, 38), h: band.h * 0.8 };
  const partnerBox = marked && a.partners
    ? mergeBox(slots.partners.slice(0, a.partners))
    : a.partners
      ? { x: band.x + logoBox.w + 3, y: band.y, w: band.w - logoBox.w - 3, h: band.h * 0.8 }
      : null;

  // A block of words may be measured above a logo and still reach down into it. The logo keeps clear
  // space around itself — a quarter of its own height — and words inside that fail the checks just
  // as surely as words on top of it, so they stop short of the clear space, not of the logo.
  for (const l of layers) {
    if (l.type !== 'text') continue;
    for (const box of [logoBox, partnerBox].filter(Boolean) as Box[]) {
      const clear = box.h * RESERVED.clearSpace;
      // Only where the words actually sit over the slot, side to side: a logo in one corner is no
      // reason to cut a line short on the other side of the poster.
      const sideBySide = l.box.x < box.x + box.w && l.box.x + l.box.w > box.x;
      if (!sideBySide) continue;
      const over = l.box.y + l.box.h - (box.y - clear);
      if (over > 0 && l.box.y < box.y) l.box.h = Math.max(2, l.box.h - over);
    }
  }
  // A slot's height is the design's; its width is ours, opened out because one short marker word
  // says nothing about how wide a wordmark runs. So the width is pulled back wherever it would run
  // into the words — the design kept its marker clear of them, and our guess at a width must not
  // undo that.
  const textBoxes = layers.filter((l): l is TextLayer => l.type === 'text').map((l) => l.box);
  for (const box of [logoBox, partnerBox].filter(Boolean) as Box[]) {
    if (!marked) continue;
    for (const t of textBoxes) {
      // Only words on the same rows as the slot can be run into.
      if (!(t.y < box.y + box.h && t.y + t.h > box.y)) continue;
      // Pull back from whichever side the words are on, never past half the slot.
      if (t.x >= box.x + box.w / 2) box.w = Math.max(box.w / 2, Math.min(box.w, t.x - box.x - 1));
      else if (t.x + t.w > box.x) {
        const right = box.x + box.w;
        box.x = Math.min(right - box.w / 2, t.x + t.w + 1);
        box.w = right - box.x;
      }
    }
  }
  layers.push({ type: 'logo', id: 'logo', box: logoBox, align: 'left' });
  if (partnerBox) layers.push({ type: 'partners', id: 'partners', box: partnerBox, align: 'right' });

  return {
    version: 2,
    aspect: a.imageWidth / a.imageHeight,
    backdrop: { kind: 'art' },
    layers,
    copy: set,
    improvements: [
      shared
        ? 'Designed by the image model, measured line by line, then set in the brand’s own type and colours — with the words shared across the lines it drew.'
        : 'Designed by the image model, measured line by line, then set in the brand’s own type and colours, breaking where it broke.',
      marked ? 'The logos sit where the design put them.' : 'The logos sit in the band along the foot.'
    ].join(' ')
  };
}

/**
 * Whether the brand's own typeface won the match, per measured line. Ideogram matches rather than
 * forces, so this is recorded on every poster instead of assumed — it is the one number that says
 * whether the font chain is doing its job.
 */
export function brandFontShare(texts: MeasuredText[], families: string[], slots: string[] = []): number | null {
  // A line set from one of the slots we sent a font file for was set in the brand's own typeface:
  // the slot is the file, so this is the match itself rather than a name to compare.
  const tiered = texts.filter((t) => t.tier);
  if (tiered.length) {
    const supplied = new Set(slots);
    // Measured against every line, not only the ones that named a slot. Counting only the tiered
    // lines made this number unable to fail: we send a file for all four slots, so every line that
    // named one had named ours, and the answer was always 100%. A line the route set in a face of
    // its own names no slot, and that is exactly the case this number exists to catch.
    return supplied.size ? tiered.filter((t) => supplied.has(t.tier!)).length / texts.length : null;
  }
  const named = texts.filter((t) => t.fontName);
  // The route need not say which face it used. That is not the brand font losing the match, it is
  // the match being unknowable from the answer, and the two must never be reported as the same.
  if (!named.length || !families.length) return null;
  const want = families.map((f) => f.toLowerCase().replace(/\s+/g, ''));
  const hit = named.filter((t) => {
    const got = (t.fontName || '').toLowerCase().replace(/\s+/g, '');
    return want.some((w) => got.includes(w) || w.includes(got));
  });
  return hit.length / named.length;
}
