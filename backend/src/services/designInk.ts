import sharp from 'sharp';
import { boxPixels, inkFromDifference, inkFromPixels, type Ink } from '../design/inkColour';
import type { Box, Scene, SceneDoc, TextLayer } from '../design/scene';
import type { MeasuredText } from '../design/measuredText';

/**
 * The colours a design set its words in, read back off the design.
 *
 * The colour of a word is the design's decision and this engine's job is to reproduce it. The type
 * measurement usually reports it, but not always — a route can leave it out, or give the colour of
 * a container rather than of the type — and a poster made before this engine stopped repairing
 * contrast may have had its colours overwritten outright. In every one of those cases the design
 * itself still holds the answer, because the words are drawn on it. So the answer is read from
 * there rather than guessed at, and the engine never picks a colour of its own.
 */

/** Little ink in a box means the reading is a guess, not a colour. */
const ENOUGH = 0.02;

/**
 * The ink in each of these regions of a design, in the same order. Null where none could be read.
 *
 * With the text-free picture the measurement returns, the letters are found by what they changed,
 * which holds over a photograph. Without it, the ground is taken as the most common colour in the
 * box, which holds on flat colour and fails over a photograph.
 */
export async function inkInBoxes(image: Buffer, boxes: Box[], bare?: Buffer | null): Promise<(Ink | null)[]> {
  if (!boxes.length) return [];
  const meta = await sharp(image).metadata();
  const w = meta.width || 0;
  const h = meta.height || 0;
  if (!w || !h) return boxes.map(() => null);
  // The text-free picture at the design's own size, so a region means the same pixels in both.
  const plain = bare ? await sharp(bare).resize(w, h, { fit: 'fill' }).removeAlpha().toBuffer().catch(() => null) : null;
  const out: (Ink | null)[] = [];
  for (const box of boxes) {
    try {
      const at = boxPixels(box, w, h);
      const { data, info } = await sharp(image).extract(at).removeAlpha().raw().toBuffer({ resolveWithObject: true });
      let ink: Ink | null = null;
      if (plain) {
        const under = await sharp(plain).extract(at).raw().toBuffer();
        ink = inkFromDifference(data, under, info.width, info.height, info.channels);
      }
      if (!ink) ink = inkFromPixels(data, info.width, info.height, info.channels);
      out.push(ink && ink.share >= ENOUGH ? ink : null);
    } catch {
      out.push(null);
    }
  }
  return out;
}

/**
 * The measured lines, each carrying the colour it was actually drawn in.
 *
 * The measurement's own colour is kept when the design agrees with it, which is the usual case and
 * the cheaper answer; where they disagree, or where the measurement gave no colour at all, the
 * design wins, because the design is what we are reproducing.
 */
export async function inkFromDesign(
  image: Buffer,
  texts: MeasuredText[],
  width: number,
  height: number,
  bare?: Buffer | null
): Promise<MeasuredText[]> {
  if (!texts.length) return texts;
  const boxes: Box[] = texts.map((t) => ({
    x: (t.x / width) * 100,
    y: (t.y / height) * 100,
    w: (t.width / width) * 100,
    h: (t.height / height) * 100
  }));
  const inks = await inkInBoxes(image, boxes, bare).catch(() => texts.map(() => null));
  // The measurement's own colour is kept beside the reading, so a saved poster can be read again.
  return texts.map((t, i) => (inks[i] ? { ...t, reportedColor: t.reportedColor ?? t.color, color: inks[i]!.hex } : t));
}

/**
 * A stored poster whose words lost their colour, given it back from its own design.
 *
 * Only for what the old contrast repair overwrote: paper words with no panel over artwork is its
 * signature and nothing else writes it. Where the design can't be fetched the words are left to
 * choose light or dark for themselves, which is a worse answer than the design's own colour and a
 * better one than white on cream.
 */
export async function restoreInk(doc: SceneDoc, load: (url: string) => Promise<Buffer>): Promise<SceneDoc> {
  const scene: Scene | undefined = doc.scene;
  if (!scene || scene.backdrop.kind !== 'art') return doc;
  const lost = scene.layers.filter((l): l is TextLayer => l.type === 'text' && l.color === 'paper' && l.panel === 'none');
  if (!lost.length) return doc;

  let inks: (Ink | null)[] = lost.map(() => null);
  if (doc.conceptUrl) {
    try {
      const bareUrl = (doc as { background?: { url?: string } }).background?.url;
      const bare = bareUrl ? await load(bareUrl).catch(() => null) : null;
      inks = await inkInBoxes(await load(doc.conceptUrl), lost.map((l) => l.box), bare);
    } catch {
      // The design can't be fetched; the fallback below stands.
    }
  }
  const byId = new Map(lost.map((l, i) => [l.id, inks[i]]));
  return {
    ...doc,
    scene: {
      ...scene,
      layers: scene.layers.map((l) => {
        if (l.type !== 'text' || !byId.has(l.id)) return l;
        const ink = byId.get(l.id);
        return { ...l, color: ink ? ink.hex : ('auto' as const) };
      })
    }
  };
}
