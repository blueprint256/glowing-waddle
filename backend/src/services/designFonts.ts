import { uploadBufferToS3 } from '../utils/s3Service';
import { FONT_CONTENT_TYPE, fontById, fontFormatOf, isCustomFontId, readFontFile } from '../design/fonts';
import type { BrandFontFile } from './falService';
import type { BrandKit, CustomFont } from '../design/types';

/**
 * The brand's own typefaces, as files Ideogram can fetch when it measures a poster's type
 * (services/falService.ts › layerizeText). Uploaded fonts already live at a URL; bundled ones are
 * local files, so each is put in object storage once and remembered for the life of the process.
 *
 * Ideogram offers four slots — headline, secondary heading, body, small print — and matches the
 * lettering it sees against the candidates. Matching is not forcing: what it actually chose comes
 * back on every measured line, and the engine records that rather than assuming the brand font won.
 */

const uploaded = new Map<string, string>();

/** A bundled font file at a URL, uploaded the first time it is asked for. */
async function bundledUrl(file: string): Promise<string | null> {
  const had = uploaded.get(file);
  if (had) return had;
  const buf = readFontFile(file);
  if (!buf) return null;
  const format = fontFormatOf(buf) || 'truetype';
  try {
    const url = await uploadBufferToS3(buf, FONT_CONTENT_TYPE[format] || 'font/ttf', 'brand-fonts');
    uploaded.set(file, url);
    return url;
  } catch (error: any) {
    console.error('[design] Couldn’t publish a font file for the type measurement:', error?.message);
    return null;
  }
}

const weightOf = (w: string): number => Math.max(...(w.match(/\d{3}/g) || ['400']).map(Number));

/** One family's file for a given weight: the closest upright file it has. */
function pickFile<T extends { style: string; weight: string }>(files: T[], want: number): T | undefined {
  const upright = files.filter((f) => f.style !== 'italic');
  const from = upright.length ? upright : files;
  return from.slice().sort((a, b) => Math.abs(weightOf(a.weight) - want) - Math.abs(weightOf(b.weight) - want))[0];
}

interface Resolved {
  name: string;
  url: string | null;
}

/** A font id (bundled or uploaded) at a given weight, as a name and a URL. */
async function resolve(id: string | undefined, custom: CustomFont[], want: number): Promise<Resolved | null> {
  if (!id) return null;
  if (isCustomFontId(id)) {
    const own = custom.find((c) => c.id === id);
    const file = own && pickFile(own.files, want);
    if (!own || !file) return null;
    return { name: own.name || own.id, url: file.url };
  }
  const family = fontById(id);
  const file = family && pickFile(family.files, want);
  if (!family || !file) return null;
  return { name: family.family, url: await bundledUrl(file.file) };
}

/**
 * The kit's fonts in Ideogram's four slots. Headlines go in heavy, body copy regular, so the match
 * is made against type of about the weight it is looking at. Slots whose file can't be published
 * are left out: a missing candidate costs us the brand match on that line, which is recoverable,
 * whereas a bad URL fails the whole measurement.
 */
export async function brandFontFiles(kit: BrandKit): Promise<BrandFontFile[]> {
  const custom = kit.customFonts || [];
  const [h1, h2, body] = await Promise.all([
    resolve(kit.fonts.display, custom, 800),
    resolve(kit.fonts.accent || kit.fonts.display, custom, 600),
    resolve(kit.fonts.text, custom, 400)
  ]);
  const out: BrandFontFile[] = [];
  const add = (slot: BrandFontFile['slot'], r: Resolved | null) => {
    if (r?.url) out.push({ slot, url: r.url, name: r.name });
  };
  add('h1', h1);
  add('h2', h2);
  add('body', body);
  add('small', body);
  return out;
}

/** The brand's family names, for judging whether a measured line kept the brand's own type. */
export function brandFamilyNames(kit: BrandKit): string[] {
  const custom = kit.customFonts || [];
  const ids = [kit.fonts.display, kit.fonts.text, kit.fonts.accent].filter((id): id is string => !!id);
  const names = ids.map((id) => (isCustomFontId(id) ? custom.find((c) => c.id === id)?.name || '' : fontById(id)?.family || '')).filter(Boolean);
  return Array.from(new Set(names));
}
