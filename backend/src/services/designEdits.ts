import mongoose from 'mongoose';
import type { ITask, PostAIDraft, PostDesign } from '../models/Task';
import { getProviderKey } from './llmService';
import { loadPicture } from './postPicture';
import { addDraft, newId } from './posts';
import { brandVoice, engineKit, loadBrandKit } from './designBrand';
import { DesignError, logUsage, preparePhotos } from './designPipeline';
import { posterOptions } from './designPoster';
import { uploadBufferToS3 } from '../utils/s3Service';
import { renderDesign } from '../design/renderer';
import { applyEdits, applyTextEdits, editPrompt, EDIT_SYSTEM, EDIT_TOOL, type EditOp, type TextEdits } from '../design/edits';
import { callClaudeTool, DESIGN_MODELS } from '../design/claude';
import { brokenIssues, editableAreas, hasErrors, isBroken } from '../design/checks';
import { keepGutters, oldScene, repairScene, separateText, templateForDoc, type SceneDoc } from '../design/scene';
import { restoreInk } from './designInk';
import type { BrandKit } from '../design/types';

/**
 * Changing a designed poster: typing on the poster, one-tap buttons (bigger headline, swap the
 * colours, drop a partner) or a change described in words, which a quick model turns into the same
 * operations. Small changes redraw the poster from its scene in seconds. A change to the design
 * itself is not a nudge — the poster is drawn again by the image model, keeping every fact — and
 * either way the result arrives as a new draft beside the original, so nothing is lost.
 */

type Id = mongoose.Types.ObjectId;

const loader = async (url: string) => (await loadPicture(url)).buffer;

/** "current" is the post's picture; anything else is a draft id. */
export function findDesign(task: ITask, ref: string): { design: PostDesign; draft?: PostAIDraft } {
  if (ref === 'current') {
    if (!task.pictureDesign?.doc) throw new DesignError(400, 'The post’s picture isn’t a designed poster.');
    return { design: task.pictureDesign };
  }
  const draft = (task.aiDrafts || []).find((d) => d.id === ref);
  if (!draft?.design?.doc) throw new DesignError(404, 'That poster option is no longer here.');
  return { design: draft.design, draft };
}

function sceneDocOf(design: PostDesign): SceneDoc {
  const doc = JSON.parse(JSON.stringify(design.doc)) as SceneDoc;
  if (!doc.scene || doc.scene.version !== 2) throw new DesignError(400, 'This poster was made by the old design library and can’t be changed here. Make a new poster for this post.');
  // Brought up to date on the way in, so a poster made by an older engine still opens.
  if (doc.scene) doc.scene = oldScene(doc.scene);
  return doc;
}

export interface EditRequest {
  text?: TextEdits;
  request?: string;
  ops?: EditOp[];
}

/** The operations the app's buttons may send directly (no AI). */
const QUICK_OPS = new Set(['headline_size', 'swap_colours', 'remove_sponsor', 'set_backdrop', 'redesign']);

export interface EditAnswer {
  draft: PostAIDraft | null;
  reply: string;
  refused?: string;
}

async function anthropicKey(): Promise<string | null> {
  try {
    return await getProviderKey('anthropic');
  } catch {
    return null;
  }
}

export async function editDesign(task: ITask, ref: string, edit: EditRequest, userId: Id): Promise<EditAnswer> {
  const { design, draft: source } = findDesign(task, ref);
  let doc = sceneDocOf(design);
  const kit = engineKit(await loadBrandKit(task.ownerId));
  // Words whose colour an older engine overwrote get it back from the design they came from, so a
  // poster made before this one stopped repairing contrast is set in the colours it was drawn in.
  doc = await restoreInk(doc, loader);
  let reply = 'Done.';
  let refused: string | undefined;
  const ops: EditOp[] = [];

  if (edit.text && Object.keys(edit.text).length) doc = applyTextEdits(doc, edit.text);
  if (Array.isArray(edit.ops)) ops.push(...edit.ops.filter((o: any) => o && QUICK_OPS.has(o.op)).slice(0, 10));

  if (edit.request?.trim()) {
    const apiKey = await anthropicKey();
    if (!apiKey) throw new DesignError(400, 'Describing changes needs an Anthropic key (Settings › AI). You can still type on the poster and use the buttons.');
    const started = Date.now();
    const res = await callClaudeTool<{ ops: EditOp[]; reply: string }>({
      apiKey,
      model: DESIGN_MODELS.quick,
      system: EDIT_SYSTEM,
      prompt: editPrompt(doc, edit.request.slice(0, 1500), kit.rules.filter((r) => r.hard).map((r) => r.text)),
      tool: EDIT_TOOL,
      maxTokens: 1500
    });
    await logUsage(userId, 'Design · change', `anthropic/${res.model}`, res.usage, res.cost, Date.now() - started);
    ops.push(...(res.input.ops || []));
    if (typeof res.input.reply === 'string' && res.input.reply.trim()) reply = res.input.reply.trim().slice(0, 300);
  }

  let redesign: string | undefined;
  if (ops.length) {
    const applied = applyEdits(doc, ops);
    refused = applied.refused;
    if (!applied.changed.length && !edit.text) return { draft: null, reply: refused || 'That change isn’t possible with this poster.', refused };
    doc = applied.doc;
    redesign = applied.redesign;
  }

  // A change to the design itself: the image model draws the poster again, keeping every fact the
  // poster already carries, and the measurement and type-setting run as they did the first time.
  // Nudging a finished composition around is what made posters worse before, so it isn't done here.
  if (redesign !== undefined) {
    const made = await redrawDesign(task, doc, kit, redesign, userId);
    if (!made) throw new DesignError(422, 'The poster couldn’t be designed again just now. Try once more, or change the words instead.');
    const draft = await renderAndKeep(task, made, kit, { prompt: edit.request || redesign || 'Designed again', from: source ? source.url : task.designedImage || undefined, why: made.scene.improvements });
    return { draft, reply: reply === 'Done.' ? 'Designed again.' : reply, refused };
  }

  const draft = await renderAndKeep(task, doc, kit, { prompt: edit.request || 'Edited on the poster', from: source ? source.url : task.designedImage || undefined, why: design.why });
  return { draft, reply, refused };
}

/**
 * The poster designed again by the image model: the same words, the same photographs, the person's
 * note added to the direction. Null when the design or its measurement fails.
 */
async function redrawDesign(task: ITask, doc: SceneDoc, kit: BrandKit, note: string, userId: Id): Promise<SceneDoc | null> {
  const apiKey = await anthropicKey();
  const urls = (doc.references || []).map((r) => r.url).filter(Boolean);
  const photos = urls.length ? await preparePhotos(urls).catch(() => []) : [];
  const voice = await brandVoice(task.ownerId as Id);
  const { options } = await posterOptions({
    brief: doc.text.headline || task.description || '',
    caption: '',
    kit,
    format: doc.format,
    photos: photos.map((p) => ({ slot: p.slot, buffer: p.buffer, description: p.description })),
    sponsors: doc.sponsors || [],
    campaignLogoIds: doc.logos.campaign || [],
    voice,
    count: 1,
    // The words are the poster's own: a redesign never rewrites a date.
    copy: doc.text,
    note: note || undefined,
    inventPhoto: !urls.length && doc.scene.backdrop.kind === 'art',
    apiKey,
    userId,
    log: (name, model, usage, c, ms, ok = true, err) => logUsage(userId, name, model, usage, c, ms, ok, err)
  });
  return options[0]?.doc || null;
}

/** Draws a scene doc (repairing once if the checks find something) and adds it as a draft. */
async function renderAndKeep(task: ITask, doc0: SceneDoc, kit: BrandKit, o: { prompt: string; from?: string; why?: string }): Promise<PostAIDraft> {
  let doc = doc0;
  let result = await renderDesign(templateForDoc(doc)!, doc, kit, loader, { type: 'jpeg', quality: 90 });
  if (hasErrors(result.report.issues)) {
    const fixed = repairScene(doc.scene, result.report.issues, doc.photos);
    if (fixed) {
      separateText(fixed);
      keepGutters(fixed);
      const again: SceneDoc = { ...doc, scene: fixed, text: fixed.copy };
      const r2 = await renderDesign(templateForDoc(again)!, again, kit, loader, { type: 'jpeg', quality: 90 });
      if (!hasErrors(r2.report.issues)) {
        doc = again;
        result = r2;
      }
    }
  }
  // An edit is refused only for something broken (design/checks.ts › BROKEN). Refusing a person's
  // own change because our contrast rule disagrees with the design they are editing is a worse
  // answer than making the change.
  if (isBroken(result.report.issues)) {
    const first = brokenIssues(result.report.issues)[0]!;
    throw new DesignError(422, `${first.message} Try fewer words or another change.`);
  }
  const url = await uploadBufferToS3(result.file, 'image/jpeg', 'post-pictures');
  const draft: PostAIDraft = {
    id: newId(),
    url,
    kind: 'design',
    prompt: o.prompt.slice(0, 4000),
    from: o.from,
    size: doc.format,
    at: new Date(),
    design: { doc, issues: result.report.issues.map((i) => ({ level: i.level, code: i.code, message: i.message })), why: o.why, areas: editableAreas(result.report) }
  };
  addDraft(task, draft);
  return draft;
}
