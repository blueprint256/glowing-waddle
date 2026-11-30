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
  fontAlternatives?: string[];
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
