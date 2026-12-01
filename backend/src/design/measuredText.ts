/**
 * Reading the type an image model drew, out of what a layerize route hands back.
 *
 * fal returns the measurement as "containers → items → spans" and documents none of the field names
 * inside, so nothing here is assumed. The answer is walked, and a node counts as a measured line
 * when it carries both some text and a box. Style (size, colour, face, alignment) is taken from the
 * node itself or, failing that, from the first descendant that states it, because a container may
 * hold the box while its spans hold the type.
 *
 * This is the one place in the engine that reads another system's output, so it is kept pure and
 * covered by the self-test: everything downstream of it is arithmetic on numbers it produced.
 */

/** One line of type Ideogram measured on the poster, in the picture's own pixels. */
export interface MeasuredText {
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
  /** Degrees; 0 for ordinary horizontal type. */
  angle: number;
  align: 'left' | 'center' | 'right';
  /** Pixels. */
  fontSize: number;
  /** A multiple of the font size. */
  lineHeight: number;
  color?: string;
  bold?: boolean;
  /** Ideogram's own word for what the line is doing: "heading", "body"… */
  role?: string;
  /** The font it matched, and what else it considered — how we see whether the brand font won. */
  fontName?: string;
  /** Which of the font slots we supplied this line was set in ("h1", "h2", "body", "small"). */
  tier?: 'h1' | 'h2' | 'body' | 'small';
  /** Letter spacing as a share of the font size, as it was set. */
  tracking?: number;
  /** The line was set in capitals. */
  upper?: boolean;
  /** Set at less than full strength. */
  opacity?: number;
  /** The colour the measurement itself reported, kept when the colour is read off the design instead. */
  reportedColor?: string;
  /** The weight it was drawn at, 100–900, where the measurement gave one. */
  weight?: number;
  fontAlternatives?: string[];
  /**
   * The lines this block was actually drawn on, in order, top to bottom.
   *
   * A block is one thing to set, but it was drawn on a particular number of lines, broken at
   * particular words, and that is a design decision rather than an accident of fitting: a headline
   * where "summer" ends the first line was composed that way. The engine sets its own words onto
   * these rows (design/poster.ts › lockBreaks), so the break stays where it was drawn.
   */
  rows?: MeasuredRow[];
}

/** One drawn line of a block: how many words were on it, and how wide it ran. */
export interface MeasuredRow {
  words: number;
  width: number;
  fontSize: number;
  /**
   * How many lines this one measured box actually ran to. Usually one; but a measured box is a
   * positioned box with a width, and the type inside it can wrap within it — on the second live run
   * a supporting line reported as two rows was one box of eight words, 267px wide, which only fits
   * as three lines. Where a box wrapped inside itself, where its breaks fell is not known.
   */
  lines?: number;
}

const num = (...v: unknown[]): number | undefined => {
  for (const x of v) {
    const n = typeof x === 'string' ? Number(x) : x;
    if (typeof n === 'number' && Number.isFinite(n)) return n;
  }
  return undefined;
};
const str = (...v: unknown[]): string | undefined => {
  for (const x of v) if (typeof x === 'string' && x.trim()) return x.trim();
  return undefined;
};

/**
 * fal returns the measured type as "containers → items → spans", and documents none of the field
 * names inside. So nothing here is assumed: the answer is walked, and a node counts as a measured
 * line when it carries both some text and a box. Style (size, colour, face, alignment) is taken
 * from the node itself or, failing that, from the first descendant that states it, because a
 * container may hold the box while its spans hold the type.
 */

type Node = Record<string, any>;

const BOX_KEYS = [
  ['x', 'y', 'width', 'height'],
  ['left', 'top', 'width', 'height'],
  ['x0', 'y0', 'x1', 'y1'],
  ['xmin', 'ymin', 'xmax', 'ymax']
];

/** A node's box, in the picture's pixels, or null when it states none. */
function boxOf(n: Node, imgW: number, imgH: number): { x: number; y: number; w: number; h: number } | null {
  for (const src of [n.bbox, n.box, n.bounding_box, n.rect, n.position, n]) {
    if (!src || typeof src !== 'object') continue;
    for (const [a, b, c, d] of BOX_KEYS) {
      const p = num(src[a]);
      const q = num(src[b]);
      let r = num(src[c]);
      let t = num(src[d]);
      if (p === undefined || q === undefined || r === undefined || t === undefined) continue;
      // x0,y0,x1,y1 style boxes give opposite corners rather than a size.
      if (c.endsWith('1') || c.endsWith('max')) {
        r = r - p;
        t = t - q;
      }
      if (r <= 0 || t <= 0) continue;
      // Normalised coordinates (0..1) come back from some routes; scale them to the picture.
      const unit = p <= 1 && q <= 1 && r <= 1 && t <= 1;
      return unit ? { x: p * imgW, y: q * imgH, w: r * imgW, h: t * imgH } : { x: p, y: q, w: r, h: t };
    }
  }
  return null;
}

const textOf = (n: Node): string | undefined => str(n.text, n.content, n.value, n.characters, n.string);

/** Every descendant of a node, nearest first, so style can be looked up where it is actually stated. */
function descendants(n: Node, depth = 0): Node[] {
  if (depth > 6 || !n || typeof n !== 'object') return [];
  const kids: Node[] = [];
  for (const v of Object.values(n)) {
    if (Array.isArray(v)) kids.push(...v.filter((x) => x && typeof x === 'object'));
    else if (v && typeof v === 'object') kids.push(v as Node);
  }
  return [...kids, ...kids.flatMap((k) => descendants(k, depth + 1))];
}

/** All the text a node holds, its descendants' included, in the order it is written. */
function allText(n: Node, depth = 0): string {
  if (depth > 6 || !n || typeof n !== 'object') return '';
  const own = textOf(n);
  if (own) return own;
  const parts: string[] = [];
  for (const v of Object.values(n)) {
    if (Array.isArray(v)) for (const x of v) parts.push(allText(x, depth + 1));
    else if (v && typeof v === 'object') parts.push(allText(v as Node, depth + 1));
  }
  return parts.filter(Boolean).join(' ').trim();
}

/** The first value for a field on a node or, failing that, on its nearest descendant. */
function styleOf<T>(n: Node, read: (x: Node) => T | undefined): T | undefined {
  const own = read(n);
  if (own !== undefined) return own;
  for (const d of descendants(n)) {
    const got = read(d);
    if (got !== undefined) return got;
  }
  return undefined;
}

function measure(n: Node, imgW: number, imgH: number): MeasuredText | null {
  const box = boxOf(n, imgW, imgH);
  if (!box) return null;
  const text = allText(n);
  const size = styleOf(n, (x) => num(x.font_size, x.fontSize, x.size)) ?? box.h * 0.8;
  const lh = styleOf(n, (x) => num(x.line_height, x.lineHeight, x.leading));
  const alignRaw = (styleOf(n, (x) => str(x.alignment, x.align, x.text_align, x.textAlign)) || 'left').toLowerCase();
  const align = alignRaw.startsWith('cent') ? 'center' : alignRaw.startsWith('right') || alignRaw.startsWith('end') ? 'right' : 'left';
  const weight = styleOf(n, (x) => str(x.font_weight, x.weight)) || '';
  const bold = styleOf(n, (x) => (typeof x.bold === 'boolean' ? x.bold : typeof x.formatting?.bold === 'boolean' ? x.formatting.bold : undefined));
  return {
    text,
    x: box.x,
    y: box.y,
    width: box.w,
    height: box.h,
    angle: styleOf(n, (x) => num(x.angle, x.rotation, x.rotate)) ?? 0,
    align,
    fontSize: size,
    // Line height comes back as a multiple on some routes and in pixels on others.
    lineHeight: lh === undefined ? 1.2 : lh > 4 ? lh / Math.max(1, size) : lh,
    color: styleOf(n, (x) => str(x.color, x.fill, x.text_color, x.textColor)),
    bold: bold ?? /bold|black|heavy|[7-9]00/.test(weight),
    role: styleOf(n, (x) => str(x.role, x.kind, x.tier, x.type)),
    fontName: styleOf(n, (x) => str(x.font_name, x.fontName, x.font, x.family, x.font_family)),
    fontAlternatives: styleOf(n, (x) => (Array.isArray(x.font_alternatives) ? x.font_alternatives.filter((s: unknown) => typeof s === 'string').slice(0, 8) : undefined))
  };
}

/**
 * The measured lines, taken from the shallowest level of the answer that actually carries boxes.
 * A container's box covers the block of type we want to set as one layer; only if containers state
 * no box do we drop to the items or spans inside them.
 */
export function readMeasuredText(blocks: unknown, imgW: number, imgH: number): MeasuredText[] {
  let level: Node[] = Array.isArray(blocks) ? blocks.filter((b) => b && typeof b === 'object') : [];
  for (let depth = 0; depth < 5 && level.length; depth++) {
    const found = level.map((n) => measure(n, imgW, imgH)).filter((m): m is MeasuredText => !!m && m.width > 2 && m.height > 2 && !!m.text);
    if (found.length) return found.sort((a, b) => b.fontSize - a.fontSize);
    level = level.flatMap((n) => descendants(n).filter((d) => !!textOf(d) || !!boxOf(d, imgW, imgH)));
  }
  return [];
}

/**
 * What the answer looked like, for the log, when no type could be read out of it. Field names, not
 * values: enough to see the shape and write against it, without putting a poster's words in a log.
 */
export function shapeOf(value: unknown, depth = 0): string {
  if (Array.isArray(value)) return value.length ? `[${value.length} × ${shapeOf(value[0], depth + 1)}]` : '[]';
  if (value && typeof value === 'object') {
    // Deep enough to reach the spans inside containers → items, which is where the type is stated.
    if (depth > 5) return '{…}';
    return `{${Object.entries(value as Record<string, unknown>)
      .slice(0, 14)
      .map(([k, v]) => `${k}: ${shapeOf(v, depth + 1)}`)
      .join(', ')}}`;
  }
  return typeof value;
}

/**
 * The style skeleton of the overlay HTML a layerize route returns: its tags and their style, class,
 * id and data attributes, with every word stripped out. Where the measured containers carry boxes
 * but no type metrics, this is where the size, colour and face are stated — and this is the form it
 * can be written to a log in, because it holds no poster's words.
 */
export function htmlSkeleton(html: unknown, max = 1200): string {
  if (typeof html !== 'string' || !html.trim()) return '(none)';
  return html
    // Only the attributes that describe type are kept; the rest is noise or content.
    .replace(/<([a-z0-9-]+)((?:\s+[a-z-]+\s*=\s*"[^"]*")*)\s*\/?>/gi, (_m, tag, attrs) => {
      const kept = String(attrs)
        .match(/\b(style|class|id|data-[a-z-]+)\s*=\s*"[^"]*"/gi)
        ?.join(' ');
      return `<${tag}${kept ? ' ' + kept : ''}>`;
    })
    .replace(/<\/([a-z0-9-]+)>/gi, '</$1>')
    // Anything between tags is the poster's own words.
    .replace(/>[^<]+</g, '>·<')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

// --------------------------------------------------------------- the overlay HTML (what to read)

/**
 * The type, read from the overlay HTML the route returns.
 *
 * This is the better of the two answers and the one the engine reads first. The measured containers
 * carry boxes and nothing else; the overlay states, for every line, its box, its size, its weight,
 * its line spacing, its alignment, its colour, and the font slot it was set in — `font_h1`,
 * `font_body` and so on, which are the slots the brand's own files were sent for. That last part is
 * how we know the brand's typeface was used: not by a name the route invents, but by the slot it
 * took the file from.
 *
 * The overlay has a coordinate space of its own (its root box), so everything is scaled to the
 * picture's pixels on the way out. Lines of one paragraph arrive as separate boxes and are joined
 * back into one, because a headline broken over two lines is one thing to set, not two.
 */

const TIERS: Record<string, 'h1' | 'h2' | 'body' | 'small'> = { font_h1: 'h1', font_h2: 'h2', font_body: 'body', font_small: 'small' };

const css = (style: string, key: string): string | undefined => {
  const m = style.match(new RegExp(`(?:^|;)\\s*${key}\\s*:\\s*([^;]+)`, 'i'));
  return m ? m[1].trim() : undefined;
};
const px = (v: string | undefined): number | undefined => {
  if (!v) return undefined;
  const n = Number.parseFloat(v);
  return Number.isFinite(n) ? n : undefined;
};

interface Line extends MeasuredText {
  weight: number;
}

/**
 * Every absolutely placed box in the overlay, in the overlay's own pixels, with what it contains.
 *
 * The boxes nest — a placed box holds another that carries only the colour, and the words sit
 * inside that — so the markup is walked with its depth tracked rather than split on a tag. Splitting
 * cut each box off at its first child and lost the words of every line that had one.
 */
function overlayLines(html: string): { lines: Line[]; width: number; height: number } {
  let width = 0;
  let height = 0;
  const lines: Line[] = [];
  const open = /<div\b([^>]*)>/gi;
  let m: RegExpExecArray | null;
  while ((m = open.exec(html))) {
    const style = (m[1].match(/style\s*=\s*"([^"]*)"/i) || [])[1] || '';
    const w = px(css(style, 'width'));
    const h = px(css(style, 'height'));
    const left = px(css(style, 'left'));
    const top = px(css(style, 'top'));
    // The root box has a size but no place: it is the space everything else is placed in.
    if (left === undefined || top === undefined) {
      if (w && h && !width) {
        width = w;
        height = h;
      }
      continue;
    }
    const size = px(css(style, 'font-size'));
    if (!w || !h || !size) continue;
    // Everything this box holds, to its own closing tag: its children included, which is where the
    // colour and the words are.
    const from = open.lastIndex;
    let depth = 1;
    const tag = /<(\/?)div\b[^>]*>/gi;
    tag.lastIndex = from;
    let to = html.length;
    let t: RegExpExecArray | null;
    while ((t = tag.exec(html))) {
      depth += t[1] ? -1 : 1;
      if (depth === 0) {
        to = t.index;
        break;
      }
    }
    const inner = html.slice(from, to);
    const color = (inner.match(/color\s*:\s*(#[0-9a-f]{3,8}|rgba?\([^)]*\))/i) || [])[1] || (css(style, 'color') || undefined);
    const family = (css(style, 'font-family') || '').replace(/['"]/g, '').trim().toLowerCase();
    const lh = px(css(style, 'line-height'));
    const alignRaw = (css(style, 'text-align') || 'left').toLowerCase();
    const weight = px(css(style, 'font-weight')) ?? 400;
    // Tracking, capitals and strength are as much of the type as the size is, and dropping them is
    // what turns a drawn line into a flat one. Spacing is kept as a share of the size, so it holds
    // when the words are set again at a size of their own.
    const spacingRaw = css(style, 'letter-spacing');
    const spacing = px(spacingRaw);
    const tracking = spacing === undefined ? undefined : /em\s*$/i.test(spacingRaw || '') ? spacing : spacing / size;
    const transform = (css(style, 'text-transform') || '').toLowerCase();
    const opacity = px(css(style, 'opacity'));
    const text = inner
      .replace(/<[^>]*>/g, ' ')
      .replace(/&amp;/gi, '&')
      .replace(/&nbsp;/gi, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    lines.push({
      text,
      x: left,
      y: top,
      width: w,
      height: h,
      angle: 0,
      align: alignRaw.startsWith('cent') ? 'center' : alignRaw.startsWith('right') || alignRaw.startsWith('end') ? 'right' : 'left',
      fontSize: size,
      lineHeight: lh && lh > 0 ? (lh > 4 ? lh / size : lh) : 1.2,
      color,
      bold: weight >= 600,
      tier: TIERS[family],
      fontName: family || undefined,
      tracking: tracking !== undefined && Math.abs(tracking) < 1 ? tracking : undefined,
      // Set in capitals, however that came about. A design that draws its words in capitals does so
      // with the letters themselves rather than with a style, so the transform alone misses it and our
      // sentence-case copy came out in sentence case over a design drawn in capitals. The drawn text
      // is never used as words, but it is good enough to say what case they were drawn in.
      upper: transform === 'uppercase' || drawnInCapitals(text),
      opacity: opacity !== undefined && opacity > 0 && opacity < 1 ? opacity : undefined,
      weight
    });
  }
  return { lines, width, height };
}

/** Letters, at least two of them, and every one a capital. */
export const drawnInCapitals = (text: string): boolean => {
  const letters = (text || '').replace(/[^\p{L}]/gu, '');
  return letters.length >= 2 && letters === letters.toUpperCase() && letters !== letters.toLowerCase();
};

/** Lines of one paragraph: same slot, same edge, same size, one line apart. */
function sameBlock(a: Line, b: Line): boolean {
  const size = Math.max(a.fontSize, b.fontSize);
  // The edge that lines up is the one the type is set from: centred lines share a centre, not a
  // left, and their lefts can be a long way apart on a two-line headline.
  const edge = (l: Line) => (l.align === 'center' ? l.x + l.width / 2 : l.align === 'right' ? l.x + l.width : l.x);
  return (
    a.tier === b.tier &&
    // A headline's second line is often set a little smaller to fit; that is still one headline.
    Math.abs(a.fontSize - b.fontSize) <= size * 0.25 &&
    a.align === b.align &&
    Math.abs(edge(a) - edge(b)) <= Math.max(8, size * 0.3) &&
    b.y >= a.y &&
    b.y - (a.y + a.height) <= size * 1.3
  );
}

const wordsIn = (text: string): number => (text.trim() ? text.trim().split(/\s+/).length : 0);

function joinBlock(group: Line[]): MeasuredText {
  const x = Math.min(...group.map((g) => g.x));
  const y = Math.min(...group.map((g) => g.y));
  const first = group[0];
  return {
    ...first,
    text: group.map((g) => g.text).filter(Boolean).join(' '),
    // Where the block broke, kept rather than flattened into one run of words.
    rows: group.map((g) => ({
      words: wordsIn(g.text),
      width: g.width,
      fontSize: g.fontSize,
      lines: Math.max(1, Math.round(g.height / Math.max(1, g.fontSize * (g.lineHeight || 1.2))))
    })),
    x,
    y,
    width: Math.max(...group.map((g) => g.x + g.width)) - x,
    height: Math.max(...group.map((g) => g.y + g.height)) - y,
    // The largest line leads the block, so a headline keeps the size it was drawn at.
    fontSize: Math.max(...group.map((g) => g.fontSize)),
    color: group.find((g) => g.color)?.color
  };
}

export function readOverlayHtml(html: unknown, imgW: number, imgH: number): MeasuredText[] {
  if (typeof html !== 'string' || !html.trim()) return [];
  const { lines, width, height } = overlayLines(html);
  if (!lines.length) return [];
  // The overlay is drawn at a size of its own; everything comes out in the picture's pixels.
  const sx = width > 0 ? imgW / width : 1;
  const sy = height > 0 ? imgH / height : sx;
  const byY = lines.slice().sort((a, b) => a.y - b.y || a.x - b.x);
  const blocks: Line[][] = [];
  for (const line of byY) {
    const open = blocks.find((g) => sameBlock(g[g.length - 1], line));
    if (open) open.push(line);
    else blocks.push([line]);
  }
  return blocks
    .map(joinBlock)
    .map((m) => ({
      ...m,
      x: m.x * sx,
      y: m.y * sy,
      width: m.width * sx,
      height: m.height * sy,
      fontSize: m.fontSize * sx,
      rows: m.rows?.map((r) => ({ ...r, width: r.width * sx, fontSize: r.fontSize * sx }))
    }))
    .filter((m) => m.width > 2 && m.height > 2 && !!m.text)
    .sort((a, b) => b.fontSize - a.fontSize);
}
