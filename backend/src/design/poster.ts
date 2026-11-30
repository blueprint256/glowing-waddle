import type { MeasuredText } from './measuredText';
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
    `Give at most ${Math.max(1, a.details)} detail line${a.details === 1 ? '' : 's'}, and fewer if the brief holds fewer facts.`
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
}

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
    'an expressive type poster where the lettering itself is the artwork',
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
    'mix scales hard inside the headline — one word far larger than the rest',
    'open the tracking right up on the small lines so they read as a rule across the page',
    'let the headline break out past the edge of the poster'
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
    'an oversized piece of punctuation as a graphic element',
    'a circular badge or seal, set at an angle',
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
    'THE PALETTE',
    `  ${[a.colors.primary, a.colors.secondary, a.colors.accent].join(', ')}, with ${a.colors.paper} and ${a.colors.ink} for light and dark.${a.mood ? ` The mood is ${a.mood}.` : ''}`,
    '  Use them as a designer uses a palette: one colour can carry the whole poster and another appear once. Do not spread them evenly, and do not wash a gradient of all of them over everything.',
    '',
    'THE PHOTOGRAPHY',
    `  ${photo}`,
    '',
    'WHAT TO LEAVE ROOM FOR',
    `  The real logo${a.partners ? ` and a row of ${a.partners} partner logos are` : ' is'} placed on top afterwards, along the foot of the poster. Compose so that band settles: the background, a colour field or a shape may run through it, but keep it free of words and of fine detail so a logo dropped there reads cleanly.`,
    '  Draw no logo, emblem, wordmark, badge, seal, monogram or placeholder box for one, anywhere. No watermark, no signature, no mock-up frame, no border around the poster, no other organisation’s branding.',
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
export function snapColor(hex: string | undefined, kit: BrandKit): ColorRole | 'auto' {
  if (!hex || !/^#?[0-9a-f]{3,8}$/i.test(hex.trim())) return 'auto';
  const palette = brandColors(kit);
  let best: { role: ColorRole; d: number } | null = null;
  for (const role of ['primary', 'secondary', 'accent', 'ink', 'paper'] as ColorRole[]) {
    const d = colorDistance(hex, palette[role]);
    if (!best || d < best.d) best = { role, d };
  }
  // Beyond this the match is a guess, and automatic contrast is the safer answer.
  return best && best.d < 170 ? best.role : 'auto';
}

// ------------------------------------------------------------------------ the measured type → scene

type Want = { eyebrow: boolean; subhead: boolean; details: number; cta: boolean; contact: boolean };

interface Placed {
  role: TextLayer['role'];
  box: Box;
  m: MeasuredText;
  /** Detail lines are one layer, so several measurements can stand behind it. */
  lines?: number;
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
export function assignRoles(texts: MeasuredText[], want: Want, imgW: number, imgH: number): Placed[] {
  const band = RESERVED.band;
  const pool = texts
    // Anything the model put in the reserved band is dropped: that strip belongs to the real logos.
    .filter((m) => centreY(m, imgH) * 100 < band.y - 1)
    .sort((a, b) => b.fontSize - a.fontSize);
  const head = pool.shift();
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
  const headBox = carryOn.length ? mergeBox([head, ...carryOn].map((m) => toBox(m, imgW, imgH))) : toBox(head, imgW, imgH);
  const out: Placed[] = [{ role: 'headline', box: headBox, m: head, lines: 1 + carryOn.length }];
  const headTop = Math.min(head.y, ...carryOn.map((m) => m.y)) / imgH;
  const headBottom = Math.max(head.y + head.height, ...carryOn.map((m) => m.y + m.height)) / imgH;
  const left = pool;

  const take = (pick: (m: MeasuredText) => boolean): MeasuredText | undefined => {
    const i = left.findIndex(pick);
    return i < 0 ? undefined : left.splice(i, 1)[0];
  };

  if (want.eyebrow) {
    // The nearest small line above the headline.
    const above = left.filter((m) => centreY(m, imgH) < headTop).sort((a, b) => b.y - a.y)[0];
    if (above) {
      left.splice(left.indexOf(above), 1);
      out.push({ role: 'eyebrow', box: toBox(above, imgW, imgH), m: above });
    }
  }
  if (want.subhead) {
    const below = take((m) => centreY(m, imgH) > headBottom);
    if (below) out.push({ role: 'subhead', box: toBox(below, imgW, imgH), m: below });
  }
  if (want.cta) {
    // A short line low down, set apart: the button.
    const cta = take((m) => centreY(m, imgH) > 0.6 && m.text.trim().split(/\s+/).length <= 5);
    if (cta) out.push({ role: 'cta', box: toBox(cta, imgW, imgH), m: cta });
  }
  if (want.details > 0) {
    const facts = left
      .filter((m) => DETAIL_RE.test(m.text) || m.text.trim().split(/\s+/).length <= 6)
      .sort((a, b) => a.y - b.y)
      .slice(0, Math.max(want.details, 1));
    if (facts.length) {
      for (const f of facts) left.splice(left.indexOf(f), 1);
      out.push({ role: 'details', box: mergeBox(facts.map((f) => toBox(f, imgW, imgH))), m: facts[0], lines: facts.length });
    }
  }
  if (want.contact) {
    const foot = left.sort((a, b) => b.y - a.y)[0];
    if (foot) out.push({ role: 'contact', box: toBox(foot, imgW, imgH), m: foot });
  }
  return out;
}

/** Which of the kit's three faces a line should be set in, from the part it plays. */
const faceFor = (role: TextLayer['role']): TextLayer['font'] => (role === 'headline' || role === 'badge' ? 'display' : role === 'eyebrow' || role === 'cta' ? 'display' : 'text');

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
  const placed = assignRoles(a.texts, want, a.imageWidth, a.imageHeight);
  if (!placed.some((p) => p.role === 'headline')) return null;

  const short = Math.min(a.imageWidth, a.imageHeight);
  const emphasis = /\*[^*]+\*/.test(copy.headline || '');
  const layers: SceneLayer[] = [];
  let n = 0;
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
      font: faceFor(role),
      // How many lines the measured block actually ran to, worked out in the picture's own pixels so
      // no share-of-width and share-of-height ever get mixed.
      // How many lines the block actually ran to: the reader's own count where it joined them,
      // otherwise worked out in the picture's pixels so no share-of-width and share-of-height mix.
      lines: role === 'details' || role === 'headline' ? Math.max(1, p.lines ?? Math.round(p.m.height / Math.max(1, p.m.fontSize * p.m.lineHeight))) : 2,
      // The size Seedream set it at, in hundredths of the poster's short side — the renderer takes
      // this as the ceiling and only comes down from it if the brand's own face needs the room.
      size: (p.m.fontSize / short) * 100,
      lineHeight: p.m.lineHeight,
      tracking: p.m.tracking,
      opacity: p.m.opacity
    };
    if (p.m.angle && Math.abs(p.m.angle) > 1.5) layer.angle = Math.max(-30, Math.min(30, p.m.angle));
    if (role === 'headline' && emphasis) layer.emphasis = layer.color === 'accent' ? 'paper' : 'accent';
    // No panel is drawn behind a button. The shape the model drew it on is part of the picture the
    // words were lifted out of, so it is still there: drawing another one puts a slab on top of it.
    layers.push(layer);
  }

  // The reserved band: the real logo, and the partner strip beside it when there are partners.
  const band = RESERVED.band;
  // A block may be measured above the band and still reach down into it. The logo also keeps clear
  // space around itself — a quarter of its own height — and words inside that fail the checks just
  // as surely as words on top of it, so they stop short of the clear space, not of the logo.
  const clear = band.h * RESERVED.clearSpace;
  for (const l of layers) {
    if (l.type !== 'text') continue;
    const over = l.box.y + l.box.h - (band.y - clear);
    if (over > 0) l.box.h = Math.max(2, l.box.h - over);
  }
  const logoW = a.partners ? band.w * RESERVED.logoShare : Math.min(band.w, 38);
  layers.push({ type: 'logo', id: 'logo', box: { x: band.x, y: band.y, w: logoW, h: band.h * 0.8 }, align: 'left' });
  if (a.partners) {
    const gap = 3;
    layers.push({
      type: 'partners',
      id: 'partners',
      box: { x: band.x + logoW + gap, y: band.y, w: band.w - logoW - gap, h: band.h * 0.8 },
      align: 'right'
    });
  }

  return {
    version: 2,
    aspect: a.imageWidth / a.imageHeight,
    backdrop: { kind: 'art' },
    layers,
    copy,
    improvements: 'Designed by the image model, measured line by line, then set in the brand’s own type and colours.'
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
    return supplied.size ? tiered.filter((t) => supplied.has(t.tier!)).length / tiered.length : null;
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
