import type { MeasuredElement, RenderReport } from './types';
import type { Scene, TextLayer } from './scene';

/**
 * How faithfully our poster reproduces the design it was measured from.
 *
 * The engine's job is replication. Seedream composes the poster — where the type sits, how big it
 * is, where its lines break — and everything after that is the engine setting the real words, in
 * the real fonts, into those measurements. So when a poster comes out looking worse than the design
 * it came from, the fault is almost always here: a block that drifted, a headline that lost half
 * its size to a fit, a line that re-wrapped. Those are our failures, not the design model's.
 *
 * This measures exactly that, by arithmetic rather than opinion: for every text block, what the
 * design asked for against what the renderer actually produced. It costs nothing and needs no model
 * to look at the picture, and unlike the checks it does not gate anything — a faithful poster wins
 * the ranking, and an unfaithful one tells us which part of this engine to fix.
 */

export interface ReplicationFault {
  key: string;
  kind: 'placed' | 'sized' | 'wrapped';
  /** 0..1, how far off this block is on that count. */
  off: number;
  message: string;
}

export interface Replication {
  /** 0..100. 100 is the design reproduced as drawn. */
  score: number;
  /** How many text blocks were compared. Zero means there was nothing to compare. */
  blocks: number;
  faults: ReplicationFault[];
}

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));

/**
 * The size the renderer was asked for, in the same units it reports (poster pixels). A layer's
 * measured size is kept in hundredths of the poster's short side.
 */
const askedSize = (layer: TextLayer, report: RenderReport): number | null =>
  layer.size ? (layer.size / 100) * Math.min(report.width, report.height) : null;

const elementFor = (report: RenderReport, role: string): MeasuredElement | undefined =>
  report.elements.find((e) => e.kind === 'text' && (e.field === role || e.key === role));

/**
 * The comparison. Three things can go wrong and each is weighed by how much it costs the design:
 *
 *  - wrapped: the drawn line breaks were let go. The composition changed shape; costs most.
 *  - sized:   the words were set well below the size they were drawn at, because the brand's face
 *             needed more room than the one that was measured. A headline at two thirds of its
 *             drawn size is a different poster.
 *  - placed:  the block landed away from where it was drawn, measured against the poster's own
 *             short side so a drift is judged by how visible it is.
 */
export function replication(scene: Scene, report: RenderReport): Replication {
  const short = Math.min(report.width, report.height);
  const texts = scene.layers.filter((l): l is TextLayer => l.type === 'text');
  const faults: ReplicationFault[] = [];
  let blocks = 0;
  let lost = 0;

  for (const layer of texts) {
    const el = elementFor(report, layer.role);
    if (!el || el.box.w <= 0 || el.box.h <= 0) continue;
    blocks += 1;

    if (layer.breaks && el.rewrapped) {
      faults.push({ key: layer.role, kind: 'wrapped', off: 1, message: `The ${layer.role} lost the line breaks it was designed with.` });
      lost += 1;
    }

    const asked = askedSize(layer, report);
    if (asked && el.fontSize) {
      // Larger than drawn is not a fault: the fit only ever comes down from the measured ceiling,
      // so anything above it means the measurement was the floor and the words had room.
      const kept = clamp01(el.fontSize / asked);
      // A tenth of the drawn size is within the difference between two typefaces; past that it
      // starts to read as a different poster, and it is counted from there.
      const off = clamp01((0.9 - kept) / 0.5);
      if (off > 0.02) {
        faults.push({
          key: layer.role,
          kind: 'sized',
          off,
          message: `The ${layer.role} is set at ${Math.round(kept * 100)}% of the size it was designed at.`
        });
        lost += off * 0.6;
      }
    }

    // Where it was asked to go, in the poster's pixels, against where it landed.
    const wantX = (layer.box.x / 100) * report.width;
    const wantY = (layer.box.y / 100) * report.height;
    const drift = Math.hypot(el.box.x - wantX, el.box.y - wantY) / short;
    // A fiftieth of the short side is a rounding difference; a tenth is plainly somewhere else.
    const off = clamp01((drift - 0.02) / 0.08);
    if (off > 0.02) {
      faults.push({
        key: layer.role,
        kind: 'placed',
        off,
        message: `The ${layer.role} sits ${Math.round(drift * 100)}% of the poster away from where it was designed.`
      });
      lost += off * 0.5;
    }
  }

  if (!blocks) return { score: 0, blocks: 0, faults: [] };
  const score = Math.max(0, Math.round(100 * (1 - lost / blocks)));
  return { score, blocks, faults: faults.sort((a, b) => b.off - a.off) };
}

/** One line for the log: the score, and what cost it most. */
export function replicationNote(r: Replication): string {
  if (!r.blocks) return 'nothing to compare';
  const worst = r.faults.slice(0, 3).map((f) => `${f.key}/${f.kind}`).join(', ');
  return `${r.score}/100 over ${r.blocks} block${r.blocks === 1 ? '' : 's'}${worst ? ` · ${worst}` : ' · as drawn'}`;
}
