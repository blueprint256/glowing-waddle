import type { BrandKit, DesignDoc, DesignTemplate, DesignText, DetailLine, FormatId, PhotoSlot, TextField } from './types';

/**
 * Scenes: every poster is a stack of layers the AI plans and code draws (docs/DESIGN_ENGINE.md).
 *
 *   backdrop   art the image model made (its words, logos and photos removed), or a plain colour or
 *              gradient drawn in code
 *   shapes     colour blocks, bands, circles and frames, drawn in code (crisp, editable)
 *   photos     the person's real photos, never redrawn: a frame on the poster (rectangle, rounded,
 *              circle, arch, slanted, organic), the part of the photo shown in it, fades, a colour
 *              tint, and people "breaking out" of the frame (a cut-out of them on top)
 *   text       the real words, fitted to their boxes, in the brand's fonts
 *   logo       the main logo (and campaign logos), with the brand's rules
 *   partners   one strip of partner logos, sized evenly and never outweighing the main logo
 *
 * How a scene is made: the image model designs a concept with the real photos (it composes and
 * treats photos like a designer), Claude reads the concept into a scene (positions, treatments,
 * colours from the brand, the real words from the brief), and the engine draws it, checks it and
 * repairs what the checks find. Positions are percentages of the picture the scene was read on
 * (`aspect`); they're fitted to each poster shape when drawn.
 */

export type ColorRole = 'primary' | 'secondary' | 'accent' | 'ink' | 'paper';
export type TextRole = 'eyebrow' | 'headline' | 'subhead' | 'details' | 'cta' | 'badge' | 'contact';
export type FadeSide = 'left' | 'right' | 'top' | 'bottom' | 'edges';
export type FrameShape = 'rect' | 'rounded' | 'circle' | 'arch' | 'slant-left' | 'slant-right' | 'blob' | 'organic';

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface ShapeLayer {
  type: 'shape';
  id: string;
  box: Box;
  color: ColorRole;
  opacity: number;
  shape: 'rect' | 'rounded' | 'circle' | 'pill' | 'slant-left' | 'slant-right' | 'arch';
  radius?: number;
  /** Turned by this many degrees (a tilted band). */
  angle?: number;
}

export interface PhotoLayer {
  type: 'photo';
  id: string;
  /** Which of the poster's photos (0-based). */
  photo: number;
  /** Where the photo shows on the poster. */
  frame: Box;
  shape: FrameShape;
  radius?: number;
  /** The part of the photo shown, as the reader saw it (shares of the photo: left, top, width). */
  crop?: { x: number; y: number; w: number };
  /** The whole photo's box on the poster (computed: covers the frame exactly). */
  place?: Box;
  /** Soft edge into what's behind (`also`: more sides with the same size). */
  fade?: { side: FadeSide; size: number; also?: FadeSide[] };
  tint?: { color: ColorRole; amount: number; mode: 'tint' | 'duotone' | 'darken' };
  /** A soft shadow over part of the photo so words on it read (what a designer does, not a box). */
  scrim?: { side: 'bottom' | 'top' | 'left' | 'right'; size: number; amount: number };
  /** The people stand in front of what's above the photo, past the frame's top (or all edges). */
  breakout?: 'top' | 'all' | null;
  /** Words for the cut-out ("the woman holding the baby"); default "person". */
  subject?: string;
  border?: { color: ColorRole; width: number };
  /** An organic frame's mask (a small PNG as a data URI, white where the photo shows). */
  mask?: string;
}

export interface TextLayer {
  type: 'text';
  id: string;
  role: TextRole;
  box: Box;
  align: 'left' | 'center' | 'right';
  /** A brand colour, or "auto" (light or dark, whichever reads on what's behind). */
  color: ColorRole | 'auto';
  panel?: ColorRole | 'none';
  panelOpacity?: number;
  radius?: number;
  upper?: boolean;
  weight?: 'regular' | 'bold' | 'black';
  font?: 'display' | 'text' | 'accent';
  lines?: number;
  /** The colour for a phrase the words mark with *stars* (a headline's second colour). */
  emphasis?: ColorRole;
  /**
   * The size this line was measured at, in hundredths of the poster's short side (design/poster.ts).
   * The renderer takes it as the ceiling: the words are set at this size and come down from it only
   * where the brand's own typeface needs more room than the one that was measured.
   */
  size?: number;
  /** Line spacing as a multiple of the font size, as measured. */
  lineHeight?: number;
  /** Turned by this many degrees, as measured. */
  angle?: number;
  /** Letter spacing as a share of the font size, as measured. */
  tracking?: number;
  /**
   * How many lines the design drew this block on, when the words carry its breaks (design/poster.ts
   * › lockBreaks). The renderer then keeps those breaks and brings the size down to suit, instead
   * of re-wrapping the words to whatever fits.
   */
  breaks?: number;
  /** Set at less than full strength, as measured. */
  opacity?: number;
}

export interface LogoLayer {
  type: 'logo';
  id: string;
  box: Box;
  align: 'left' | 'center' | 'right';
}

export interface PartnersLayer {
  type: 'partners';
  id: string;
  box: Box;
  align: 'left' | 'center' | 'right';
  panel?: ColorRole | 'none';
  radius?: number;
}

export type SceneLayer = ShapeLayer | PhotoLayer | TextLayer | LogoLayer | PartnersLayer;

export type Backdrop = { kind: 'art' } | { kind: 'color'; color: ColorRole } | { kind: 'gradient'; from: ColorRole; to: ColorRole; angle: number };

export interface Scene {
  version: 2;
  /** Width / height of the picture the positions were read on. */
  aspect: number;
  backdrop: Backdrop;
  /** Back to front. */
  layers: SceneLayer[];
  copy: DesignText;
  /**
   * A soft shade over the backdrop so words read on it: what a designer does to a photograph, not
   * a box dropped on top. It covers the words' own column (`x`, `w`) and their band down the
   * poster (`y`, `h`), `amount` dark, fading out on every side — so it has no edge of its own and
   * leaves the rest of the artwork alone.
   */
  /**
   * Shade over the artwork, behind one block of words each.
   *
   * A list, not one band. It used to be a single rectangle that every failing block widened, so a
   * poster with words at the top and words at the foot ended up shaded from one to the other — a
   * grey wash over the whole design, which is the opposite of what shading is for. Each block now
   * gets its own small band, and `shadeShare` caps how much of the poster may be shaded at all.
   */
  scrim?: { x: number; w: number; y: number; h: number; amount: number }[];
  /** A note for the person (a weekday that doesn't match its date…). */
  message?: string;
  /** How the poster improves on the concept (for the record and the review). */
  improvements?: string;
}
// ---------------------------------------------------------------------------------- poster shapes

/** Width / height of each poster shape (matches design/formats.ts). */
export const POSTER_ASPECT: Record<string, number> = { square: 1, portrait: 0.8, story: 0.5625, landscape: 1.5, a4: 0.707, a3: 0.707 };

// ------------------------------------------------------------------------------------- cleaning up

const num = (v: unknown, lo: number, hi: number, d: number) => {
  const n = typeof v === 'number' && isFinite(v) ? v : d;
  return Math.max(lo, Math.min(hi, n));
};
const pick = <T extends string>(v: unknown, list: readonly T[], d: T): T => (list.includes(v as T) ? (v as T) : d);
/** Trimmed to fit, at a word boundary (never "The Great Laker"). */
/**
 * HTML entities a model sometimes writes instead of the character itself. They would print on the
 * poster exactly as written ("Coffee &amp; Cake"), because the runtime sets words as text and never
 * as markup, so they are turned back into their characters here, where the words are cleaned.
 */
const ENTITIES: Record<string, string> = {
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#39;': "'",
  '&apos;': "'",
  '&nbsp;': ' ',
  '&ndash;': '–',
  '&mdash;': '—',
  '&hellip;': '…',
  '&rsquo;': '’',
  '&lsquo;': '‘',
  '&ldquo;': '“',
  '&rdquo;': '”',
  '&eacute;': 'é',
  '&egrave;': 'è',
  '&ecirc;': 'ê',
  '&agrave;': 'à',
  '&acirc;': 'â',
  '&aacute;': 'á',
  '&iacute;': 'í',
  '&oacute;': 'ó',
  '&uacute;': 'ú',
  '&ouml;': 'ö',
  '&uuml;': 'ü',
  '&auml;': 'ä',
  '&ccedil;': 'ç',
  '&ntilde;': 'ñ',
  '&deg;': '°',
  '&euro;': '€',
  '&pound;': '£',
  '&times;': '×'
};

const NAMED = new RegExp(`(?:${Object.keys(ENTITIES).join('|')})`, 'gi');

export function unescapeText(v: string): string {
  return v.replace(NAMED, (m) => ENTITIES[m.toLowerCase()] || m).replace(/&#(\d{2,5});/g, (_, n) => String.fromCodePoint(Number(n)));
}

function str(v: unknown, max: number): string | undefined {
  if (typeof v !== 'string' || !v.trim()) return undefined;
  const t = unescapeText(v).trim().replace(/\s+/g, ' ');
  if (t.length <= max) return t;
  const cut = t.slice(0, max + 1);
  const space = cut.lastIndexOf(' ');
  return (space > max * 0.6 ? cut.slice(0, space) : t.slice(0, max)).replace(/[\s,;:–-]+$/, '');
}

/** A box kept on the canvas (photos and shapes may bleed off by up to half their size). */
function boxOf(r: any, bleed: boolean): Box {
  if (bleed) {
    const w = num(r.w, 2, 200, 50);
    const h = num(r.h, 2, 200, 50);
    return { x: num(r.x, -w / 2, 100, 0), y: num(r.y, -h / 2, 100, 0), w, h };
  }
  const x = num(r.x, 0, 96, 6);
  const y = num(r.y, 0, 96, 6);
  return { x, y, w: num(r.w, 3, 100 - x, 40), h: num(r.h, 2, 100 - y, 10) };
}

export function cleanCopy(c: any): DesignText {
  const copy: DesignText = { headline: str(c?.headline, 90) || 'Join us' };
  if (str(c?.eyebrow, 60)) copy.eyebrow = str(c.eyebrow, 60);
  if (str(c?.subhead, 200)) copy.subhead = str(c.subhead, 200);
  if (str(c?.cta, 50)) copy.cta = str(c.cta, 50);
  if (str(c?.sponsorsTitle, 40)) copy.sponsorsTitle = str(c.sponsorsTitle, 40);
  if (str(c?.social, 40)) copy.social = str(c.social, 40);
  if (str(c?.web, 60)) copy.web = str(c.web, 60);
  if (Array.isArray(c?.details)) {
    const details: DetailLine[] = c.details
      .filter((d: any) => d && typeof d.text === 'string' && d.text.trim())
      .slice(0, 4)
      .map((d: any) => ({ kind: pick(d.kind, ['date', 'time', 'place', 'phone', 'web', 'info'] as const, 'info'), text: unescapeText(d.text).trim().slice(0, 90) }));
    if (details.length) copy.details = details;
  }
  if (c?.badge && typeof c.badge === 'object' && str(c.badge.main, 12)) copy.badge = { top: str(c.badge.top, 12), main: str(c.badge.main, 12)!, bottom: str(c.badge.bottom, 12) };
  return copy;
}

// ------------------------------------------------------------------------------------- photo place

/**
 * The whole photo's box on the canvas so that `crop` (the part of the photo the reader saw) fills
 * the frame, or, without a crop, so the photo covers the frame around its subject. Always covers
 * the frame. Boxes in % of the canvas; `aspect` is the canvas's width / height.
 */
export function placeFromCrop(frame: Box, canvasAspect: number, photo: { width: number; height: number; focal?: { x: number; y: number } }, crop?: { x: number; y: number; w: number }): Box {
  const pa = photo.width / photo.height;
  const fw = (frame.w / 100) * canvasAspect;
  const fh = frame.h / 100;
  const fx = (frame.x / 100) * canvasAspect;
  const fy = frame.y / 100;
  let pw = Math.max(fw / (crop?.w || 1), fh * pa, fw);
  if (!crop) pw = Math.max(fw, fh * pa);
  const ph = pw / pa;
  const clampTo = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
  let left: number;
  let top: number;
  if (crop) {
    left = fx - crop.x * pw;
    top = fy - crop.y * ph;
  } else {
    const f = photo.focal || { x: 0.5, y: 0.45 };
    left = fx + fw / 2 - f.x * pw;
    top = fy + fh * 0.42 - f.y * ph;
  }
  left = clampTo(left, fx + fw - pw, fx);
  top = clampTo(top, fy + fh - ph, fy);
  return { x: (left / canvasAspect) * 100, y: top * 100, w: (pw / canvasAspect) * 100, h: ph * 100 };
}

/** Makes a placement cover the frame (after edits or repairs moved things). */
export function coverFrame(place: Box, frame: Box, canvasAspect: number, photoAspect: number): Box {
  let w = Math.max(place.w, frame.w, (frame.h / 100) * photoAspect / canvasAspect * 100);
  let h = (w / 100) * canvasAspect / photoAspect * 100;
  if (h < frame.h) {
    h = frame.h;
    w = (h / 100) * photoAspect / canvasAspect * 100;
  }
  const cx = place.x + place.w / 2;
  const cy = place.y + place.h / 2;
  let x = cx - w / 2;
  let y = cy - h / 2;
  x = Math.max(frame.x + frame.w - w, Math.min(frame.x, x));
  y = Math.max(frame.y + frame.h - h, Math.min(frame.y, y));
  return { x, y, w, h };
}

// ------------------------------------------------------------------------------- fit to the poster

/**
 * The scene's canvas is shown "cover" on the poster (like its art): a part of it is trimmed when
 * the shapes differ. Boxes move to where that part lands; words and logos in a trimmed edge are
 * pulled inside a small margin; photos and shapes keep bleeding.
 */
export function fitBox(b: Box, canvasAspect: number, posterAspect: number, bleed: boolean): Box {
  if (!canvasAspect || Math.abs(canvasAspect - posterAspect) < 0.01) return { ...b };
  const taller = canvasAspect < posterAspect;
  const v = taller ? canvasAspect / posterAspect : posterAspect / canvasAspect;
  const off = ((1 - v) / 2) * 100;
  const m = 3;
  const map = (pos: number, size: number): [number, number] => {
    let p = (pos - off) / v;
    let sz = size / v;
    if (bleed) return [p, sz];
    if (p < m) {
      sz = Math.max(2, sz - (m - p));
      p = m;
    }
    if (p + sz > 100 - m) {
      const over = p + sz - (100 - m);
      p = Math.max(m, p - over);
      sz = Math.min(sz, 100 - m - p);
    }
    return [p, sz];
  };
  const out = { ...b };
  if (taller) [out.y, out.h] = map(b.y, b.h);
  else [out.x, out.w] = map(b.x, b.w);
  return out;
}

const meets = (a: Box, b: Box) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

// --------------------------------------------------------------------------------------- drawing

/** Text sizes per role (hundredths of the poster's short side) and the field each shows. */
const TEXT_ROLE: Partial<Record<TextRole, { field: TextField; min: number; max: number; order: number; tag: string }>> = {
  headline: { field: 'headline', min: 4.2, max: 16, order: 1, tag: 'h1' },
  subhead: { field: 'subhead', min: 2.6, max: 5, order: 2, tag: 'p' },
  eyebrow: { field: 'eyebrow', min: 2.1, max: 3.4, order: 4, tag: 'p' },
  cta: { field: 'cta', min: 2.2, max: 4, order: 3, tag: 'p' }
};

const colorVar = (c: ColorRole) => `var(--c-${c})`;
const pct = (v: number) => `${Math.round(v * 100) / 100}%`;
const boxCss = (b: Box) => `left:${pct(b.x)};top:${pct(b.y)};width:${pct(b.w)};height:${pct(b.h)};`;

function frameClip(shape: FrameShape | ShapeLayer['shape'], radius = 0, minSide = 1): string {
  switch (shape) {
    case 'rounded':
      return `border-radius:${Math.max(4, radius) / 100 * minSide * 2}cqmin;`;
    case 'pill':
      return 'border-radius:999px;';
    case 'circle':
      return 'border-radius:50%;';
    case 'arch':
      return 'border-radius:50% 50% 0 0 / 34% 34% 0 0;';
    case 'blob':
      return 'border-radius:42% 58% 55% 45% / 48% 40% 60% 52%;';
    case 'slant-left':
      return 'clip-path:polygon(18% 0,100% 0,100% 100%,0 100%);';
    case 'slant-right':
      return 'clip-path:polygon(0 0,100% 0,82% 100%,0 100%);';
    default:
      return radius ? `border-radius:${radius / 100 * minSide * 2}cqmin;` : '';
  }
}

/** Sides a photo fades on. */
export const fadeSides = (f?: PhotoLayer['fade']): FadeSide[] => (f ? [f.side, ...(f.also || [])] : []);

function fadeMask(f: PhotoLayer['fade']): string {
  if (!f) return '';
  const s = Math.max(5, Math.min(70, f.size));
  const one = (side: FadeSide) =>
    side === 'edges'
      ? `radial-gradient(ellipse at center, #000 ${100 - s * 1.4}%, transparent 100%)`
      : `linear-gradient(${{ left: 'to right', right: 'to left', top: 'to bottom', bottom: 'to top' }[side]}, transparent 0, #000 ${s}%)`;
  const sides = Array.from(new Set(fadeSides(f)));
  const g = sides.map(one).join(', ');
  // Several sides: each gradient keeps its own edge soft (intersected).
  const compose = sides.length > 1 ? `-webkit-mask-composite:source-in;mask-composite:intersect;` : '';
  return `-webkit-mask-image:${g};mask-image:${g};${compose}`;
}

/** The scene as the runtime draws it, fitted to one poster shape. */
export type PhotoInfo = { width: number; height: number; focal?: { x: number; y: number }; cutout?: PhotoSlot['cutout'] };

export function sceneTemplate(scene: Scene, id: string, format: FormatId, photos: PhotoInfo[] = []): DesignTemplate {
  const pa = POSTER_ASPECT[format] || 0.8;
  const fit = (b: Box, bleed: boolean) => fitBox(b, scene.aspect, pa, bleed);
  const parts: string[] = [];
  const css: string[] = [
    `#poster { background: var(--c-paper); }`,
    `.sc-l { position: absolute; box-sizing: border-box; }`,
    `.sc-r { position: absolute; display: flex; flex-direction: column; justify-content: center; overflow: hidden; box-sizing: border-box; }`,
    `.sc-r > * { margin: 0; }`
  ];
  const bd = scene.backdrop;
  if (bd.kind === 'art') {
    parts.push('<div class="sc-art d-fill" data-bg></div>');
    css.push('.sc-art { position: absolute; inset: 0; }');
    (scene.scrim || []).forEach((sc, si) => {
      const a = Math.max(0, Math.min(0.9, sc.amount));
      // The shade covers the words' own column, widened to fade out: a band straight across the
      // poster would grey the artwork beside them, which is the opposite of what it is for.
      const fadeX = Math.max(6, sc.w * 0.35);
      const left = Math.max(0, sc.x - fadeX);
      const right = Math.min(100, sc.x + sc.w + fadeX);
      const span = Math.max(1, right - left);
      const edge = Math.min(45, (fadeX / span) * 100);
      const top = Math.max(0, Math.min(100, sc.y));
      const bottom = Math.max(top, Math.min(100, sc.y + sc.h));
      const fadeY = Math.max(6, (bottom - top) * 0.5);
      const stops: string[] = [];
      if (top - fadeY > 0) stops.push(`rgba(0,0,0,0) ${(top - fadeY).toFixed(1)}%`);
      stops.push(`rgba(0,0,0,${a}) ${top.toFixed(1)}%`, `rgba(0,0,0,${a}) ${bottom.toFixed(1)}%`);
      if (bottom + fadeY < 100) stops.push(`rgba(0,0,0,0) ${(bottom + fadeY).toFixed(1)}%`);
      const mask = `linear-gradient(to right, transparent 0, #000 ${edge.toFixed(1)}%, #000 ${(100 - edge).toFixed(1)}%, transparent 100%)`;
      parts.push(`<div class="sc-scrim sc-scrim${si}" aria-hidden="true"></div>`);
      css.push(
        `.sc-scrim${si} { position: absolute; left: ${left.toFixed(1)}%; width: ${span.toFixed(1)}%; top: 0; bottom: 0; background: linear-gradient(to bottom, ${stops.join(', ')}); -webkit-mask-image: ${mask}; mask-image: ${mask}; pointer-events: none; }`
      );
    });
  }
  else if (bd.kind === 'color') css.push(`#poster { background: ${colorVar(bd.color)}; }`);
  else css.push(`#poster { background: linear-gradient(${Math.round(bd.angle)}deg, ${colorVar(bd.from)}, ${colorVar(bd.to)}); }`);

  const breakouts: { layer: PhotoLayer; frame: Box; place: Box }[] = [];
  const logoLayer = scene.layers.find((l) => l.type === 'logo');
  const logoH = logoLayer ? fit(logoLayer.box, false).h : 8;
  const details = scene.copy.details?.length || 2;
  let k = 0;
  for (const layer of scene.layers) {
    const c = `sc-${++k}`;
    if (layer.type === 'shape') {
      const b = fit(layer.box, true);
      const rot = layer.angle ? `transform:rotate(${layer.angle}deg);` : '';
      parts.push(`<div class="sc-l ${c}" aria-hidden="true"></div>`);
      css.push(`.${c} { ${boxCss(b)} background: ${colorVar(layer.color)}; opacity: ${layer.opacity}; ${frameClip(layer.shape, layer.radius, Math.min(b.w, b.h))} ${rot} pointer-events: none; }`);
    } else if (layer.type === 'photo') {
      const frame = fit(layer.frame, true);
      const p = photos[layer.photo];
      const place0 = layer.place || (p ? placeFromCrop(layer.frame, scene.aspect, p, layer.crop) : layer.frame);
      const place = fit(place0, true);
      // The photo's own box, inside its frame (in % of the frame).
      const inner = { x: ((place.x - frame.x) / frame.w) * 100, y: ((place.y - frame.y) / frame.h) * 100, w: (place.w / frame.w) * 100, h: (place.h / frame.h) * 100 };
      const mask = layer.shape === 'organic' && layer.mask ? `-webkit-mask-image:url("${layer.mask}");mask-image:url("${layer.mask}");-webkit-mask-size:100% 100%;mask-size:100% 100%;` : fadeMask(layer.fade);
      const border = layer.border ? `outline:${layer.border.width}cqmin solid ${colorVar(layer.border.color)};outline-offset:-${layer.border.width}cqmin;` : '';
      parts.push(
        `<div class="sc-l ${c}" data-frame><div class="sc-pl" data-photo="${layer.photo + 1}" style="position:absolute;${boxCss(inner)}"></div>${layer.tint ? `<div class="sc-tint ${c}-t" aria-hidden="true"></div>` : ''}${layer.scrim ? `<div class="${c}-s" aria-hidden="true"></div>` : ''}</div>`
      );
      css.push(`.${c} { ${boxCss(frame)} overflow: hidden; ${frameClip(layer.shape, layer.radius, Math.min(frame.w, frame.h))} ${mask} ${border} }`);
      if (layer.scrim) {
        const sc = layer.scrim;
        const to = { bottom: 'to top', top: 'to bottom', left: 'to right', right: 'to left' }[sc.side];
        const solid = Math.round(Math.max(4, sc.size * 0.42));
        css.push(`.${c}-s { position: absolute; inset: 0; background: linear-gradient(${to}, rgba(0,0,0,${sc.amount}) 0, rgba(0,0,0,${sc.amount}) ${solid}%, rgba(0,0,0,0) ${Math.round(sc.size)}%); pointer-events: none; }`);
      }
      if (layer.tint) {
        const t = layer.tint;
        const blend = t.mode === 'duotone' ? 'color' : t.mode === 'darken' ? 'multiply' : 'soft-light';
        css.push(`.${c}-t { position: absolute; inset: 0; background: ${colorVar(t.color)}; opacity: ${t.amount}; mix-blend-mode: ${blend}; pointer-events: none; }`);
        if (t.mode === 'duotone') css.push(`.${c} img { filter: grayscale(1) contrast(1.08); }`);
      }
      if (layer.breakout) breakouts.push({ layer, frame, place });
    } else if (layer.type === 'text') {
      const b = fit(layer.box, false);
      const hasPanel = layer.panel && layer.panel !== 'none';
      const pad = hasPanel ? 'padding: 1.6cqmin 2.4cqmin;' : '';
      const panel = hasPanel ? `background: color-mix(in srgb, ${colorVar(layer.panel as ColorRole)} ${Math.round((layer.panelOpacity ?? 1) * 100)}%, transparent);` : '';
      const radius = layer.radius ? `border-radius: ${(layer.radius / 100) * Math.min(b.w, b.h) * 2}cqmin;` : '';
      const align = layer.align === 'center' ? 'center' : layer.align === 'right' ? 'flex-end' : 'flex-start';
      const tone = layer.color === 'auto' ? '' : `color: ${colorVar(layer.color)};`;
      const font = `font-family: var(--f-${layer.font || 'text'});`;
      const weight = layer.weight === 'black' ? 'font-weight: 900;' : layer.weight === 'bold' ? 'font-weight: 700;' : 'font-weight: 400;';
      // Turned type: the box stops clipping, because a rotated box's upright bounding rectangle
      // always overhangs its parent's and would read as overflow when nothing is actually cut.
      const turn = layer.angle ? `transform: rotate(${Math.round(layer.angle * 10) / 10}deg); overflow: visible;` : '';
      // Tracking as it was drawn. A line set wide open is a different line from the same words set
      // tight, and throwing the spacing away is half of what makes a rebuilt poster look flat.
      const track = layer.tracking !== undefined ? `letter-spacing: ${layer.tracking.toFixed(3)}em;` : layer.upper ? 'letter-spacing: 0.04em;' : '';
      const fade = layer.opacity !== undefined && layer.opacity < 1 ? `opacity: ${layer.opacity.toFixed(2)};` : '';
      // Words that carry the design's own breaks are not re-wrapped: the line holds, and the fit
      // brings the size down until it fits, which is the one thing allowed to change.
      const hold = layer.breaks ? 'white-space: pre;' : '';
      css.push(`.${c} { ${boxCss(b)} align-items: ${align}; text-align: ${layer.align}; ${pad} ${panel} ${radius} ${tone} ${font} ${weight} ${turn} ${track} ${fade} ${hold} ${layer.upper ? 'text-transform: uppercase;' : ''} }`);
      // A phrase the words mark with *stars*: the design's second colour, never italic.
      if (layer.emphasis) css.push(`.${c} em { font-style: normal; color: ${colorVar(layer.emphasis)}; }`);
      const toneAttr = layer.color === 'auto' ? ` data-tone="auto" data-key="${layer.role}"` : '';
      // A person breaking out of a frame may stand in front of the headline a little, by design.
      const personOk = layer.role === 'headline' && breakoutsLater(scene, layer) ? ' data-person-ok="0.25"' : '';
      const tr = TEXT_ROLE[layer.role];
      if (tr) {
        // A measured size is the ceiling, and the floor comes down with it so a longer word in the
        // brand's own face can still be set rather than failing its box.
        const max = layer.size ? Math.max(tr.min * 0.8, Math.min(26, layer.size)) : tr.max;
        const min = layer.size ? Math.min(tr.min, max * 0.55) : tr.min;
        const lh = layer.lineHeight && layer.lineHeight > 0.7 && layer.lineHeight < 3 ? layer.lineHeight : layer.role === 'headline' ? 1.02 : 1.25;
        parts.push(`<div class="sc-r ${c}" data-fit-box${personOk}><${tr.tag} data-field="${tr.field}" data-fit data-min="${min.toFixed(2)}" data-max="${max.toFixed(2)}" data-lines="${layer.breaks || layer.lines || 2}" data-fit-order="${tr.order}"${toneAttr} style="line-height:${lh}"></${tr.tag}></div>`);
      } else if (layer.role === 'details') {
        parts.push(`<div class="sc-r ${c}"${toneAttr} data-details><template><div class="d-detail sc-detail"><span data-detail-icon></span><span data-detail-text></span></div></template></div>`);
        // As large as reads well: one line per detail, or two when the box is tall enough and that
        // makes the words bigger. Sizes in cqw (the poster's width), from the box's height and width.
        const n = Math.max(1, details);
        const longest = Math.max(8, ...(scene.copy.details || []).map((d) => d.text.length));
        const per = b.h / n / pa; // each detail's share of the height, in cqw
        const one = Math.min(per * 0.5, (b.w * 0.94) / (longest * 0.56 + 1.6));
        const two = Math.min(per / 2.7, (b.w * 0.94) / (longest * 0.3 + 1.6));
        // With a measurement, that size leads and the computed one is only a ceiling for safety.
        // Both are in cqw: a measured size is already a share of the poster's short side.
        const size = layer.size ? Math.min(layer.size, Math.max(one, two) * 1.3) : Math.max(one, two);
        css.push(`.${c} { gap: ${(per * 0.18).toFixed(2)}cqw; } .${c} .sc-detail { display: flex; align-items: flex-start; gap: 0.5em; font-family: var(--f-display); font-weight: 700; font-size: clamp(2.1cqmin, ${size.toFixed(2)}cqw, 4.8cqmin); line-height: 1.18; justify-content: ${align}; } .${c} .sc-detail svg { margin-top: 0.1em; }`);
        css.push(`.${c} .sc-detail svg { width: 1em; height: 1em; flex: none; }`);
      } else if (layer.role === 'badge') {
        parts.push(`<div class="sc-r ${c}" data-badge style="align-items:center;text-align:center"><span data-badge-top></span><span data-badge-main style="font-size:2.2em;line-height:1;font-weight:900"></span><span data-badge-bottom></span></div>`);
        css.push(`.${c} { font-family: var(--f-display); font-weight: 700; font-size: ${Math.max(2.4, Math.min(5, b.h * 0.18))}cqmin; text-transform: uppercase; }`);
      } else if (layer.role === 'contact') {
        parts.push(`<div class="sc-r ${c}"${toneAttr} style="flex-direction:row;gap:3cqmin;justify-content:${align};font-size:1.9cqmin"><p data-if="social"><span data-icon="at"></span> <span data-field="social"></span></p><p data-if="web"><span data-icon="web"></span> <span data-field="web"></span></p></div>`);
      }
    } else if (layer.type === 'logo') {
      const b = fit(layer.box, false);
      const align = layer.align === 'center' ? 'center' : layer.align === 'right' ? 'flex-end' : 'flex-start';
      parts.push(`<div class="sc-r ${c}" style="flex-direction:row;gap:2cqmin;justify-content:${align}"><div class="sc-logo" data-logo="primary"></div><div class="sc-logo" data-logo="campaign"></div></div>`);
      css.push(`.${c} { ${boxCss(b)} }`);
      css.push(`.${c} .sc-logo { height: 100%; flex: 0 1 auto; min-width: 0; max-width: 100%; display: flex; align-items: center; } .${c} .sc-logo + .sc-logo { max-width: 45%; } .${c} .sc-logo img { height: 100%; width: auto; max-width: 100%; object-fit: contain; }`);
    } else if (layer.type === 'partners') {
      const b = fit(layer.box, false);
      const align = layer.align === 'center' ? 'center' : layer.align === 'right' ? 'flex-end' : 'flex-start';
      const panel = layer.panel && layer.panel !== 'none' ? `background: ${colorVar(layer.panel)}; padding: 1cqmin 2cqmin;` : '';
      const radius = layer.radius ? `border-radius: ${(layer.radius / 100) * Math.min(b.w, b.h) * 2}cqmin;` : '';
      parts.push(`<div class="sc-r ${c}" data-sponsors data-rows="1"><p class="sc-sp-title" data-field="sponsorsTitle"></p><div class="d-sponsor-row sc-sp-row" data-sponsor-row></div></div>`);
      css.push(`.${c} { ${boxCss(b)} gap: 0.8cqmin; ${panel} ${radius} } .${c} .sc-sp-title { font-family: var(--f-display); font-size: 1.7cqmin; letter-spacing: 0.08em; text-transform: uppercase; } .${c} .sc-sp-row { flex: 1; width: 100%; min-height: 0; max-height: ${(logoH * 0.7).toFixed(2)}cqh; justify-content: ${align}; }`);
    }
  }
  // Breakouts: the photo's people cut out, exactly over the photo, after the back layers (photos,
  // shapes) and before words and logos; clipped to the frame's sides and bottom ("top": they rise
  // above it) or not at all ("all").
  if (breakouts.length) {
    const html: string[] = [];
    breakouts.forEach(({ layer, frame, place }, i) => {
      const c = `sc-b${i + 1}`;
      const clip = layer.breakout === 'top' ? `clip-path: inset(0 ${pct(100 - frame.x - frame.w)} ${pct(100 - frame.y - frame.h)} ${pct(frame.x)});` : '';
      html.push(`<div class="sc-l ${c}" style="inset:0;${clip}"><div class="sc-cut" data-cutout="${layer.photo + 1}" data-exact style="position:absolute;${boxCss(cutBox(place, photos[layer.photo]))}"></div></div>`);
      css.push(`.${c} { pointer-events: none; }`);
    });
    const firstFront = parts.findIndex((p) => /class="sc-r /.test(p));
    parts.splice(firstFront < 0 ? parts.length : firstFront, 0, ...html);
  }

  const fields: DesignTemplate['fields'] = [];
  for (const l of scene.layers) {
    if (l.type !== 'text') continue;
    const tr = TEXT_ROLE[l.role];
    if (tr) fields.push({ name: tr.field, required: tr.field === 'headline', max: tr.field === 'headline' ? 90 : tr.field === 'subhead' ? 200 : 60 });
    if (l.role === 'details') fields.push({ name: 'details' });
    if (l.role === 'badge') fields.push({ name: 'badge' });
    if (l.role === 'contact') fields.push({ name: 'social', max: 40 }, { name: 'web', max: 40 });
  }
  if (scene.layers.some((l) => l.type === 'partners')) fields.push({ name: 'sponsorsTitle', max: 40 });
  const maxPhoto = Math.max(0, ...scene.layers.filter((l): l is PhotoLayer => l.type === 'photo').map((l) => l.photo + 1));
  const tall = format === 'portrait' || format === 'story' || format === 'a4' || format === 'a3';
  return {
    id,
    version: 2,
    name: 'Scene',
    description: 'A layered poster read from a concept.',
    tags: ['scene'],
    formats: tall ? [format, 'a4', 'a3'] : [format],
    fields,
    photos: { min: 0, max: maxPhoto },
    sponsors: { min: 0, max: scene.layers.some((l) => l.type === 'partners') ? 12 : 0 },
    background: scene.backdrop.kind === 'art' ? 'required' : 'none',
    params: [],
    html: parts.join('\n'),
    css: css.join('\n'),
    source: 'imported'
  };
}

function breakoutsLater(scene: Scene, _l: SceneLayer): boolean {
  return scene.layers.some((x) => x.type === 'photo' && !!x.breakout);
}

/** Where the trimmed cut-out sits on the poster: its box inside the photo, mapped onto the photo's place. */
function cutBox(place: Box, p?: PhotoInfo): Box {
  const b = p?.cutout?.box || { x: 0, y: 0, w: 1, h: 1 };
  return { x: place.x + b.x * place.w, y: place.y + b.y * place.h, w: b.w * place.w, h: b.h * place.h };
}

// ------------------------------------------------------------------------- words and gutters

/**
 * No two blocks of words sit on each other. Boxes come from a reading of a picture, and two can
 * overlap by a few percent; nothing in the checks can rescue a button printed over a date. The
 * lower block gives way downwards where there's room, otherwise the upper one is shortened. Logos
 * and partner strips hold their place; words move around them.
 */
export function separateText(scene: Scene): void {
  const GAP = 1;
  const fixed = (l: SceneLayer) => l.type === 'logo' || l.type === 'partners';
  const blocks = scene.layers.filter((l): l is TextLayer | LogoLayer | PartnersLayer => l.type === 'text' || l.type === 'logo' || l.type === 'partners');
  for (let pass = 0; pass < 3; pass++) {
    let touched = false;
    const sorted = [...blocks].sort((a, b) => a.box.y - b.box.y || a.box.h - b.box.h);
    for (let i = 0; i < sorted.length; i++) {
      for (let j = i + 1; j < sorted.length; j++) {
        const a = sorted[i];
        const b = sorted[j];
        if (!meets(a.box, b.box)) continue;
        const want = a.box.y + a.box.h + GAP;
        const room = 97 - b.box.h;
        if (!fixed(b) && want <= room) {
          b.box.y = want;
          touched = true;
        } else if (!fixed(a) && b.box.y - GAP - a.box.y >= 3) {
          a.box.h = b.box.y - GAP - a.box.y;
          touched = true;
        } else if (!fixed(b)) {
          // No room below and the upper block can't give: the lower one takes what's left.
          const y = Math.min(want, room);
          b.box.h = Math.max(3, Math.min(b.box.h, 97 - y));
          b.box.y = y;
          touched = true;
        }
      }
    }
    if (!touched) break;
  }
}

/**
 * Room between words and a photo's hard edge: words, logos and partners that start (or end) within
 * 3% of a hard frame edge inside the poster move off it, giving up width (never below 15%).
 */
export function keepGutters(scene: Scene): void {
  const G = 3;
  for (const l of scene.layers) {
    if (l.type !== 'text' && l.type !== 'logo' && l.type !== 'partners') continue;
    if (l.type === 'text' && l.panel && l.panel !== 'none') continue;
    for (const p of scene.layers) {
      if (p.type !== 'photo') continue;
      const f = p.frame;
      const soft = new Set(fadeSides(p.fade));
      if (soft.has('edges') || p.shape === 'circle' || p.shape === 'blob' || p.shape === 'organic') continue;
      const vertical = l.box.y < f.y + f.h && f.y < l.box.y + l.box.h;
      if (!vertical) continue;
      const R = f.x + f.w;
      if (R < 99.5 && !soft.has('right') && l.box.x > R - 8 && l.box.x < R + G) {
        const nx = R + G;
        const nw = l.box.w - (nx - l.box.x);
        if (nw >= 15) l.box = { ...l.box, x: nx, w: nw };
      }
      const L = f.x;
      const right = l.box.x + l.box.w;
      if (L > 0.5 && !soft.has('left') && right < L + 8 && right > L - G) {
        const nw = L - G - l.box.x;
        if (nw >= 15) l.box = { ...l.box, w: nw };
      }
    }
  }
}

// --------------------------------------------------------------------------------------- the doc

/**
 * A poster, everything needed to draw it again. `references` are the photographs the image model
 * designed from: they are not drawn on the poster (its photography lives in the backdrop art), but
 * a redesign needs them, so they travel with the document.
 */
export type SceneDoc = DesignDoc & { scene: Scene; conceptUrl?: string; references?: PhotoSlot[] };

export function sceneDoc(o: {
  id: string;
  format: FormatId;
  scene: Scene;
  art?: { url: string; width: number; height: number } | null;
  photos: PhotoSlot[];
  sponsors: DesignDoc['sponsors'];
  primaryLogo: string;
  campaignLogos: string[];
  conceptUrl?: string;
  /** The photographs the design was made from (kept for a redesign, not drawn). */
  references?: PhotoSlot[];
}): SceneDoc {
  const used = new Set(o.scene.layers.filter((l): l is PhotoLayer => l.type === 'photo').map((l) => l.photo));
  const last = used.size ? Math.max(...used) : -1;
  return {
    version: 1,
    designId: o.id,
    designVersion: 2,
    format: o.format,
    params: {},
    text: o.scene.copy,
    // Photo numbers in the scene are positions in this list.
    photos: o.photos.slice(0, last + 1),
    logos: { primary: o.primaryLogo, campaign: o.campaignLogos },
    sponsors: o.scene.layers.some((l) => l.type === 'partners') ? o.sponsors : [],
    background: o.scene.backdrop.kind === 'art' && o.art ? { url: o.art.url, width: o.art.width, height: o.art.height, prompt: 'scene backdrop' } : null,
    scene: o.scene,
    conceptUrl: o.conceptUrl,
    references: o.references?.length ? o.references : undefined
  };
}

/** The template a stored scene doc draws with (edits, prints, sizes). */
export function templateForDoc(doc: DesignDoc, format?: FormatId): DesignTemplate | null {
  const scene = (doc as SceneDoc).scene;
  if (!scene || scene.version !== 2) return null;
  return sceneTemplate(scene, doc.designId, format || doc.format, doc.photos);
}

// --------------------------------------------------------------------------------------- repairs

/** Whether a box would run into another word or logo layer. */
function overlapsFront(scene: Scene, self: SceneLayer, box: Box): boolean {
  return scene.layers.some((l) => l !== self && (l.type === 'text' || l.type === 'logo' || l.type === 'partners') && meets(l.box, box));
}

const textLayerFor = (scene: Scene, key?: string): TextLayer | undefined => {
  if (!key) return undefined;
  const role = key.startsWith('detail') ? 'details' : (Object.keys(TEXT_ROLE) as TextRole[]).find((r) => TEXT_ROLE[r]!.field === key || key.startsWith(TEXT_ROLE[r]!.field)) || key;
  return scene.layers.find((l): l is TextLayer => l.type === 'text' && l.role === role);
};

/**
 * Fixes a scene from what the checks found, the way a designer would: words that don't read get
 * "auto" colour, then a panel; partners that outweigh the logo get a smaller strip; words that
 * overflow get a taller box; a photo enlarged too much is shown less zoomed. Null if nothing to fix.
 */
/**
 * The most of a poster that may be shaded to make words read: a third. Past that the shading is no
 * longer helping one block read, it is draining the design's own colour, and the design is worth
 * more than the last point of contrast — especially now that contrast never drops a poster.
 */
const SHADE_CEILING = 0.33;

/** How much of the poster the shade bands already cover, 0..1. */
const shadeShare = (bands: { w: number; h: number }[]): number => bands.reduce((t, b) => t + (b.w * b.h) / 10000, 0);

export function repairScene(scene: Scene, issues: { level: string; code: string; key?: string }[], photos: PhotoInfo[] = []): Scene | null {
  const next: Scene = JSON.parse(JSON.stringify(scene));
  let changed = false;
  for (const i of issues) {
    if (i.code === 'contrast') {
      const t = textLayerFor(next, i.key) || next.layers.find((l): l is TextLayer => l.type === 'text' && l.role === 'headline');
      if (!t) continue;
      // Over a photo, a designer shades the photo under the words, never puts a box on top: the
      // photo keeps its shape and the words read. A box is the last resort, off the photo.
      const under = next.layers.find((l): l is PhotoLayer => l.type === 'photo' && meets(l.frame, t.box));
      if (under && (!t.panel || t.panel === 'none')) {
        const f = under.frame;
        const mid = t.box.y + t.box.h / 2;
        const side = mid > f.y + f.h / 2 ? 'bottom' : 'top';
        const reach = side === 'bottom' ? ((f.y + f.h - t.box.y) / f.h) * 100 : ((t.box.y + t.box.h - f.y) / f.h) * 100;
        const want = Math.max(28, Math.min(100, reach + 12));
        if (!under.scrim) under.scrim = { side, size: want, amount: 0.5 };
        else under.scrim = { side: under.scrim.side, size: Math.max(under.scrim.size, want), amount: Math.min(0.78, under.scrim.amount + 0.16) };
        t.color = 'paper';
        changed = true;
        continue;
      }
      // The imagery a model draws lives in the backdrop, not in a photo layer, so there is nothing
      // to shade underneath. The backdrop itself is shaded instead — the same move, over the whole
      // picture — and a hard panel stays what it always was: the last resort, off the artwork.
      if (next.backdrop.kind === 'art') {
        // Colour first. The design chose a colour for these words against this artwork, and letting
        // the renderer pick light or dark for itself costs the poster nothing. Shading the artwork
        // changes the design, so it is what comes next, not what comes first.
        if (t.color !== 'auto') {
          t.color = 'auto';
          t.panel = 'none';
          changed = true;
          continue;
        }
        // Then a band of its own behind this block, and only this block. One band that every
        // failing block widened is what turned a poster with words top and bottom grey from end to
        // end. There is also a ceiling: past it the artwork matters more than the last point of
        // contrast, and since contrast no longer drops a design, the poster is simply left as the
        // design made it.
        const pad = 2.5;
        const band = {
          x: Math.max(0, t.box.x - pad),
          y: Math.max(0, t.box.y - pad),
          w: Math.min(100, t.box.w + pad * 2),
          h: Math.min(100, t.box.h + pad * 2),
          amount: 0.55
        };
        next.scrim = next.scrim || [];
        const mine = next.scrim.find((b) => b.y <= t.box.y + 1 && b.y + b.h >= t.box.y + t.box.h - 1 && b.x <= t.box.x + 1);
        if (mine) mine.amount = Math.min(0.78, mine.amount + 0.15);
        else if (shadeShare(next.scrim) + (band.w * band.h) / 10000 <= SHADE_CEILING) next.scrim.push(band);
        else continue;
        t.color = 'paper';
        t.panel = 'none';
        changed = true;
        continue;
      }
      if (t.emphasis) {
        // Shaded and still hard to read: the second colour is what fails. One colour it is.
        t.emphasis = undefined;
        changed = true;
        continue;
      }
      if (t.color !== 'auto' && (!t.panel || t.panel === 'none')) t.color = 'auto';
      else if (!t.panel || t.panel === 'none') {
        t.panel = 'ink';
        t.panelOpacity = 0.8;
        t.color = 'paper';
        t.radius = t.radius || 4;
      } else t.panelOpacity = 1;
      changed = true;
    } else if (i.code === 'sponsor-dominant') {
      const p = next.layers.find((l) => l.type === 'partners');
      const g = next.layers.find((l) => l.type === 'logo');
      if (p) p.box.h = Math.max(6, p.box.h * 0.72);
      if (g && g.box.h < 7) g.box.h = 7;
      changed = true;
    } else if (i.level === 'error' && (i.code === 'text-overflow' || i.code === 'text-small')) {
      const t = textLayerFor(next, i.key);
      if (!t) continue;
      // Wider first, where nothing else sits; then taller.
      const wider = { ...t.box, w: Math.min(100 - t.box.x - 5, t.box.w * 1.3) };
      if (wider.w > t.box.w + 0.5 && !overlapsFront(next, t, wider)) t.box = wider;
      t.box.h = Math.min(97 - t.box.y, t.box.h * 1.25);
      t.lines = Math.min(8, (t.lines || 2) + 1);
      changed = true;
    } else if (i.level === 'error' && (i.code === 'text-overlap' || (i.code === 'text-covered' && !!textLayerFor(next, i.key)))) {
      // Words running into other words: this box gives way (it stops above the one below, or
      // starts under the one above); the words then fit the smaller box.
      const t = textLayerFor(next, i.key);
      if (!t) continue;
      for (const o of next.layers) {
        if (o === t || (o.type !== 'text' && o.type !== 'logo' && o.type !== 'partners') || !meets(o.box, t.box)) continue;
        if (o.box.y >= t.box.y) t.box.h = Math.max(3, o.box.y - 1 - t.box.y);
        else {
          const ny = o.box.y + o.box.h + 1;
          t.box.h = Math.max(3, t.box.h - (ny - t.box.y));
          t.box.y = ny;
        }
        changed = true;
      }
    } else if (i.code === 'clear-space') {
      // Words inside the logo's clear space move away from it.
      const g = next.layers.find((l): l is LogoLayer => l.type === 'logo');
      if (!g) continue;
      const m = g.box.h * 0.35;
      const zone = { x: g.box.x - m, y: g.box.y - m, w: g.box.w + 2 * m, h: g.box.h + 2 * m };
      for (const t of next.layers) {
        if (t.type !== 'text' || !meets(zone, t.box)) continue;
        if (t.box.y >= g.box.y) {
          const ny = zone.y + zone.h;
          t.box.h = Math.max(3, t.box.h - (ny - t.box.y));
          t.box.y = ny;
        } else t.box.h = Math.max(3, zone.y - t.box.y);
        changed = true;
      }
    } else if (i.code === 'logo-small') {
      const g = next.layers.find((l): l is LogoLayer => l.type === 'logo');
      if (!g) continue;
      const bigger = { ...g.box, h: Math.min(16, Math.max(g.box.h * 1.3, 8)), w: Math.min(100 - g.box.x - 4, Math.max(g.box.w * 1.45, 30)) };
      if (g.align === 'right') bigger.x = Math.max(4, g.box.x + g.box.w - bigger.w);
      if (g.box.y + g.box.h > 60) bigger.y = Math.max(3, g.box.y + g.box.h - bigger.h);
      g.box = bigger;
      changed = true;
    } else if (i.code === 'text-over-subject' || (i.code === 'text-over-person' && i.level === 'error')) {
      // Words on a face: shade that part of the photo (and the words go light) rather than
      // covering the face with a box.
      const t = textLayerFor(next, i.key);
      if (!t) continue;
      const under = next.layers.find((l): l is PhotoLayer => l.type === 'photo' && meets(l.frame, t.box));
      if (under) {
        const f = under.frame;
        const side = t.box.y + t.box.h / 2 > f.y + f.h / 2 ? 'bottom' : 'top';
        const reach = side === 'bottom' ? ((f.y + f.h - t.box.y) / f.h) * 100 : ((t.box.y + t.box.h - f.y) / f.h) * 100;
        under.scrim = { side, size: Math.max(under.scrim?.size || 0, Math.min(100, reach + 12)), amount: Math.min(0.8, (under.scrim?.amount || 0.4) + 0.2) };
        t.color = 'paper';
        changed = true;
      } else if (!t.panel || t.panel === 'none') {
        t.panel = 'ink';
        t.panelOpacity = 0.85;
        t.color = 'paper';
        t.radius = t.radius || 3;
        changed = true;
      }
    } else if (i.code === 'photo-small') {
      for (const l of next.layers) {
        if (l.type !== 'photo' || !photos[l.photo]) continue;
        const p = photos[l.photo];
        const least = placeFromCrop(l.frame, next.aspect, p);
        if (!l.place || l.place.w > least.w * 1.02) {
          l.place = { ...least, x: l.place ? Math.max(l.frame.x + l.frame.w - least.w, Math.min(l.frame.x, l.place.x + (l.place.w - least.w) / 2)) : least.x, y: l.place ? Math.max(l.frame.y + l.frame.h - least.h, Math.min(l.frame.y, l.place.y + (l.place.h - least.h) / 2)) : least.y };
          l.crop = undefined;
          changed = true;
        }
      }
    }
  }
  return changed ? next : null;
}

// ------------------------------------------------------------------------------- without the AI

/**
 * A poster without a concept (no image model, or every concept failed): a clean scene in the
 * brand's colours from code, its words stacked so nothing collides. With a photo: the photo across
 * the top (variant 1: full-bleed, fading into the colour), the words on a colour band below; without:
 * a typographic poster on a colour ground with one bold shape away from the words.
 */
export function fallbackScene(o: { copy: DesignText; photos: PhotoSlot[]; partners: number; aspect: number; variant?: number }): Scene {
  const v = (o.variant || 0) % 2;
  const photo = o.photos.length > 0;
  const layers: SceneLayer[] = [];
  const rowH = 7;
  const logoW = 40;
  // The bottom block first (button and logo), so the words only ever take the room left above it.
  const floor = o.partners ? 81 : 95;
  const ctaW = o.copy.cta ? Math.max(34, Math.min(86, o.copy.cta.length * 1.9 + 10)) : 0;
  const sideBySide = !!o.copy.cta && ctaW + 4 + logoW <= 86;
  const stacked = !!o.copy.cta && !sideBySide;
  const bottomH = stacked ? rowH * 2 + 6 : rowH + 1;
  const bottomTop = floor - bottomH;
  if (o.copy.cta) layers.push({ type: 'text', id: 'cta', role: 'cta', box: { x: 7, y: floor - rowH + 0.5, w: Math.min(ctaW, 86), h: rowH - 1 }, align: 'center', color: 'ink', panel: 'accent', radius: 50, weight: 'bold', font: 'display', lines: 2 });
  layers.push({
    type: 'logo',
    id: 'logo',
    box: sideBySide ? { x: 93 - logoW, y: floor - rowH - 0.5, w: logoW, h: rowH + 1 } : { x: 7, y: bottomTop, w: 44, h: rowH + 1 },
    align: sideBySide ? 'right' : 'left'
  });
  if (o.partners) layers.push({ type: 'partners', id: 'partners', box: { x: 5, y: 86.5, w: 90, h: 10 }, align: 'center', panel: 'paper', radius: 6 });

  // How much room the words need, so the picture can take what's left (a poster with partners and
  // a stacked button has far less room than one without).
  const want = {
    eyebrow: !photo && o.copy.eyebrow ? 4 : 0,
    headline: photo ? 15 : 26,
    subhead: !photo && o.copy.subhead ? 9 : 0,
    details: o.copy.details?.length ? o.copy.details.length * 4.4 : 0
  };
  const gaps = 1.5 * [want.eyebrow, want.subhead, want.details].filter(Boolean).length;
  const total = want.eyebrow + want.headline + want.subhead + want.details + gaps;
  const wordsBottom = bottomTop - 4; // the logo needs clear space above it
  const top = photo ? Math.max(30, Math.min(62, wordsBottom - total)) + 3 : 24;

  // The picture, or a graphic shape where there is none.
  if (photo) {
    const ph = top - 3;
    if (!v) layers.unshift({ type: 'shape', id: 's1', box: { x: 0, y: ph - 1, w: 100, h: 102 - ph }, color: 'primary', opacity: 1, shape: 'rect' });
    layers.unshift({ type: 'photo', id: 'p1', photo: 0, frame: { x: 0, y: 0, w: 100, h: v ? ph + 8 : ph }, shape: 'rect', fade: v ? { side: 'bottom', size: 30 } : undefined });
  } else {
    layers.unshift(v ? { type: 'shape', id: 's1', box: { x: 64, y: -14, w: 58, h: 40 }, color: 'accent', opacity: 0.95, shape: 'circle' } : { type: 'shape', id: 's1', box: { x: 7, y: 19, w: 14, h: 1.2 }, color: 'accent', opacity: 1, shape: 'rect' });
  }

  // The words, top to bottom, scaled to the room between the picture and the bottom block.
  const room = Math.max(10, wordsBottom - top);
  const k = total > room ? room / total : 1;
  let y = top;
  const put = (role: TextRole, h: number, extra: Partial<TextLayer> = {}, w = 86) => {
    if (!h) return;
    layers.push({ type: 'text', id: role, role, box: { x: 7, y, w, h: h * k }, align: 'left', color: 'auto', panel: 'none', weight: role === 'headline' ? 'black' : 'bold', font: 'display', lines: role === 'headline' ? 3 : 2, ...extra });
    y += h * k + 1.5 * k;
  };
  put('eyebrow', want.eyebrow, { upper: true, lines: 1 });
  put('headline', want.headline);
  put('subhead', want.subhead, { weight: 'regular', font: 'text', lines: 3 });
  put('details', want.details, {}, 80);
  return { version: 2, aspect: o.aspect, backdrop: { kind: 'color', color: 'primary' }, layers, copy: o.copy };
}

export function brandColors(kit: BrandKit): Record<ColorRole, string> {
  return { primary: kit.colors.primary.hex, secondary: kit.colors.secondary.hex, accent: kit.colors.accent.hex, ink: kit.colors.ink.hex, paper: kit.colors.paper.hex };
}
