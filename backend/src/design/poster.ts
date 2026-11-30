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
  logoShare: 0.3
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
  /** A one-line nudge so several options from one brief don't arrive alike. */
  variation?: string;
}

const detailWords = (copy: DesignText): string => (copy.details || []).map((d) => d.text).filter(Boolean).join(' · ');

/**
 * What Seedream is asked for. The real words are in the prompt, so the model composes around the
 * headline it will actually carry; and it is told to draw no logo at all, because the logo is a
 * trademark and a model's version of one is always close and wrong.
 */
export function posterPrompt(a: PosterAsk): string {
  const plain = (s?: string) => (s || '').replace(/\*/g, '').trim();
  const lines: string[] = [
    `Design a finished 4:5 portrait social media poster for ${a.brandName || 'an organisation'}${a.sector ? ` (${a.sector})` : ''}.`,
    `Set this exact text on it, nothing else:`,
    `  Headline: "${plain(a.copy.headline)}"`
  ];
  if (a.copy.eyebrow) lines.push(`  Small line above the headline: "${plain(a.copy.eyebrow)}"`);
  if (a.copy.subhead) lines.push(`  Supporting line: "${plain(a.copy.subhead)}"`);
  if (a.copy.details?.length) lines.push(`  Detail lines, separately: ${(a.copy.details || []).map((d) => `"${d.text}"`).join(', ')}`);
  if (a.copy.cta) lines.push(`  A call-to-action button reading: "${plain(a.copy.cta)}"`);
  lines.push(
    `Spell every word exactly as written. Give each of those a clear place in the composition, with real typographic hierarchy — the headline large and dominant, the details quiet and legible.`,
    `Colours: build the poster in ${[a.colors.primary, a.colors.secondary, a.colors.accent].join(', ')}, with ${a.colors.paper} and ${a.colors.ink} for light and dark. Use them as a designer would — flat colour fields, a confident accent — not as a gradient wash over everything.${a.mood ? ` Mood: ${a.mood}.` : ''}`
  );
  if (a.photos) {
    lines.push(
      `The ${a.photos > 1 ? `${a.photos} attached photographs are` : 'attached photograph is'} the real photography for this poster. Keep the people in ${a.photos > 1 ? 'them' : 'it'} recognisably themselves — the same faces, the same number of people — and compose with ${a.photos > 1 ? 'them' : 'it'} freely: crop, scale, cut into a shape, let someone overlap an edge, drop the background out, fade into a colour field. You decide what the photography does in the design.`
    );
  } else if (a.inventPhoto) {
    lines.push(
      `No photograph is supplied: invent the photography this poster needs and draw it yourself — real, warm, documentary photography of the people and place the brief describes, not illustration and not stock-library posing. Compose the poster around it as you would around a commissioned shoot.`
    );
  } else {
    lines.push(`There is no photograph. Build it from type, colour and graphic form — no people, no faces.`);
  }
  lines.push(
    `Leave the bottom ${Math.round(100 - RESERVED.band.y)}% of the poster calm and uncluttered: a plain colour field with no text, no graphic detail and no imagery${a.partners ? `, wide enough for a logo and a row of ${a.partners} partner logos` : ', wide enough for a logo'}.`,
    `Draw no logo, emblem, wordmark, badge, seal, monogram, app icon or placeholder box for one, anywhere on the poster — the real logo files are added afterwards. No watermark, no signature, no mock-up frame, no border around the poster, no other organisation's branding.`,
    `Avoid template clichés: no corner swooshes, no wavy stripes along the foot, no lens flare, and never a plain rectangle of photograph beside a plain rectangle of colour with the words stacked in the middle.`,
    a.variation ? `For this version: ${a.variation}` : '',
    `Make it look like the work of a good studio: one strong idea, generous margins, nothing floating unresolved.`
  );
  return lines.filter(Boolean).join('\n');
}

/**
 * A nudge per option so a brief run twice doesn't come back twice the same. These are not templates
 * and not a style list: each names one decision and leaves every other to the model, which is what
 * keeps the variety wide and the result still professional.
 */
export const VARIATIONS: string[] = [
  'let the photography dominate, with the type held tight in one corner',
  'make the type the design — very large headline, photography reduced to a supporting shape',
  'build it on a single bold diagonal',
  'use a wide flat colour field with the photography cut into a simple geometric shape',
  'stack the composition in clear horizontal bands',
  'let a person break out past the edge of the shape holding them',
  'go almost monochrome in one brand colour, with the accent used once and deliberately',
  'use generous empty space and set everything small and precise',
  'frame the subject in an arch or a circle, centred and symmetrical',
  'crop the photography very close and run the headline across it'
];

export const variationFor = (i: number, rand: () => number = Math.random): string => VARIATIONS[Math.floor(rand() * VARIATIONS.length + i) % VARIATIONS.length];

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
      upper: role === 'eyebrow' || role === 'cta',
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
      lineHeight: p.m.lineHeight
    };
    if (p.m.angle && Math.abs(p.m.angle) > 1.5) layer.angle = Math.max(-30, Math.min(30, p.m.angle));
    if (role === 'headline' && emphasis) layer.emphasis = layer.color === 'accent' ? 'paper' : 'accent';
    // A button is a shape with words in it; the measurement gives the words, so the shape is ours.
    if (role === 'cta') {
      layer.panel = layer.color === 'paper' ? 'primary' : 'paper';
      layer.panelOpacity = 1;
      layer.radius = 50;
      layer.color = layer.panel === 'paper' ? 'ink' : 'paper';
    }
    layers.push(layer);
  }

  // The reserved band: the real logo, and the partner strip beside it when there are partners.
  const band = RESERVED.band;
  // A block may be measured above the band and still reach down into it, which puts words inside
  // the logo's clear space. The band belongs to the logos, so words stop short of it.
  for (const l of layers) {
    if (l.type !== 'text') continue;
    const over = l.box.y + l.box.h - (band.y - 1.5);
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
