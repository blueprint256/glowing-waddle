/**
 * Rebuild a poster we have already paid for, through whatever the code says today.
 *
 * The design and its type measurement are what a run costs; everything after them — reading the
 * measurement, building the scene, drawing it, checking it, repairing it — is arithmetic and a
 * headless browser, and costs nothing. So a fault found in a run should be fixed and then checked
 * against that same run, as many times as it takes, rather than against a fresh design that is a
 * different poster with different faults. That is what this does.
 *
 * It takes a draft saved out of the app and rebuilds it: re-reads the saved measurement, rebuilds
 * the scene through today's code, renders, checks, and scores the result against the design it came
 * from. It writes the picture beside the input and prints what changed.
 *
 *   npx ts-node src/scripts/designReplay.ts <draft.json> [out.jpg]
 *
 * The input is the `design` object off a draft (doc, issues and the rest), as the app's API returns
 * it. A draft saved before measurements were kept has no `doc.measured`: the scene it already has
 * is rebuilt and rendered, which exercises the renderer, the checks and the repairs, but not the
 * part that reads the measurement — for that, the draft must come from a run made since.
 */
import { readFileSync, writeFileSync } from 'fs';
import { resolve } from 'path';
import { checkScore, isBroken } from '../design/checks';
import { measuredScene, type MeasuredSceneAsk } from '../design/poster';
import { replication, replicationNote } from '../design/replication';
import { renderDesign } from '../design/renderer';
import { sceneTemplate, templateForDoc, type SceneDoc } from '../design/scene';
import type { BrandKit } from '../design/types';
import { loadPicture } from '../services/postPicture';
import { restoreInk } from '../services/designInk';

const loader = async (url: string) => (await loadPicture(url)).buffer;

async function main(): Promise<void> {
  const [file, out] = process.argv.slice(2);
  if (!file) {
    console.error('usage: designReplay.ts <draft.json> [out.jpg]\n\nThe draft.json holds { design: { doc, ... }, kit }.');
    process.exit(2);
  }
  const saved = JSON.parse(readFileSync(resolve(file), 'utf8'));
  const design = saved.design || saved;
  const kit: BrandKit = saved.kit || design.kit;
  if (!kit) throw new Error('No brand kit in the file: save it alongside the draft as { design, kit }.');
  const doc: SceneDoc = design.doc;

  // Where the measurement survives, the scene is built again from it, so a change to the part that
  // reads the measurement is exercised too. Otherwise the saved scene is rendered as it stands.
  let rebuilt = false;
  if (doc.measured?.length) {
    const ask: MeasuredSceneAsk = {
      texts: doc.measured,
      imageWidth: doc.background?.width || 1024,
      imageHeight: doc.background?.height || 1280,
      copy: doc.text,
      kit,
      partners: (doc.sponsors || []).length
    };
    const scene = measuredScene(ask);
    if (!scene) throw new Error('The measurement no longer yields a scene: no headline was found in it.');
    doc.scene = scene;
    doc.text = scene.copy;
    rebuilt = true;
  }

  // Words whose colour an older engine overwrote get it back from the design they came from.
  const ready = await restoreInk(doc, loader);
  const template = templateForDoc(ready) || sceneTemplate(ready.scene, ready.designId, ready.format);
  const result = await renderDesign(template, ready, kit, loader, { type: 'jpeg', quality: 90 });
  const file2 = resolve(out || file.replace(/\.json$/, '') + '-replay.jpg');
  writeFileSync(file2, result.file);

  const fid = replication(ready.scene, result.report);
  const was = design.issues || [];
  const now = result.report.issues;
  const list = (xs: { level: string; code: string }[]) =>
    xs.length ? xs.map((i) => `${i.level === 'error' ? '!' : '·'} ${i.code}`).join('  ') : 'none';

  console.log(`\n${file2}`);
  console.log(`  scene       ${rebuilt ? 'rebuilt from the saved measurement' : 'rendered as saved (no measurement kept with this draft)'}`);
  console.log(`  was         ${list(was)}`);
  console.log(`  now         ${list(now)}`);
  console.log(`  broken      ${isBroken(now) ? 'yes — this would be dropped' : 'no'}`);
  console.log(`  checks      ${checkScore(now)}/100`);
  console.log(`  replication ${replicationNote(fid)}${design.replication !== undefined ? ` (was ${design.replication})` : ''}`);
  for (const f of fid.faults.slice(0, 6)) console.log(`              ${f.message}`);
  console.log('');
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
