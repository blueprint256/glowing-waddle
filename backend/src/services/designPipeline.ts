import sharp from 'sharp';
import mongoose from 'mongoose';
import { Task, type ITask, type PostAIDraft } from '../models/Task';
import { Campaign } from '../models/Campaign';
import { LLMUsage } from '../models/LLMUsage';
import { LibraryVersion } from '../models/LibraryVersion';
import { LibraryAsset } from '../models/LibraryAsset';
import type { IDesignJob, DesignJobStage } from '../models/DesignJob';
import { DesignJob } from '../models/DesignJob';
import { getProviderKey } from './llmService';
import { falAvailable } from './falService';
import { loadPicture } from './postPicture';
import { addDraft, deleteUnusedPictures, newId } from './posts';
import { DESIGN_USAGE_LABEL } from './aiAllowance';
import { brandVoice, engineKit, loadBrandKit, sponsorFromPartner, upgradeKitLogos } from './designBrand';
import { objectKeyFromUrl, uploadBufferToS3 } from '../utils/s3Service';
import { renderDesign, type RenderResult } from '../design/renderer';
import { findFocal, photoStats } from '../design/assets';
import { callClaudeTool, DESIGN_MODELS, type ClaudeImage } from '../design/claude';
import { copyWithoutAI } from '../design/brief';
import { POSTER_ASPECT, fallbackScene, keepGutters, repairScene, sceneDoc, sceneTemplate, separateText, type SceneDoc } from '../design/scene';
import { posterOptions, type PosterOption } from './designPoster';
import { CRITIC_SYSTEM, CRITIC_TOOL, applyRanking, type CriticRanking } from '../design/critic';
import { brokenIssues, checkScore, editableAreas, hasErrors, isBroken } from '../design/checks';
import { replication, replicationNote, type Replication } from '../design/replication';
import type { BrandKit, FormatId, PhotoSlot, SponsorSlot } from '../design/types';

/**
 * Making a poster (docs/DESIGN_ENGINE.md): read the material, make the options as scenes (concept
 * with the real photos → Claude's reading → layers the engine draws), render and check each, fix
 * what can be fixed, let the critic rank what's left, and save the options as the post's drafts.
 * Without AI keys (or if every concept fails), clean posters are made from the brief in code.
 */

type Id = mongoose.Types.ObjectId;

/**
 * How many designs one run makes, whatever the request asks for.
 *
 * One, deliberately, while the engine is being ironed out: a run designs once and measures once, so
 * a defect shows up as itself instead of being hidden by a sibling option that happened to survive,
 * and a run costs about a third of what three cost. Raise it once replication is reliable.
 */
const DESIGN_OPTIONS = 1;

export class DesignError extends Error {
  constructor(public readonly status: number, message: string) {
    super(message);
  }
}

const loader = async (url: string) => (await loadPicture(url)).buffer;

export async function logUsage(userId: Id, promptName: string, model: string, usage: { input: number; output: number; cacheRead?: number; cacheWrite?: number }, cost: number, ms: number, success = true, errorMessage?: string) {
  try {
    await LLMUsage.create({
      userId,
      promptName,
      llmModel: model,
      promptTokens: usage.input + (usage.cacheRead || 0) + (usage.cacheWrite || 0),
      completionTokens: usage.output,
      totalTokens: usage.input + usage.output + (usage.cacheRead || 0) + (usage.cacheWrite || 0),
      estimatedCost: cost,
      success,
      errorMessage,
      requestDuration: ms
    });
  } catch (error) {
    console.error('[design] Couldn’t log usage:', error);
  }
}

async function anthropicKey(): Promise<string | null> {
  try {
    return await getProviderKey('anthropic');
  } catch {
    return null;
  }
}

/** A small JPEG for the AI to look at. */
async function thumb(buffer: Buffer, size = 640): Promise<ClaudeImage> {
  const jpeg = await sharp(buffer, { failOn: 'none' }).rotate().resize({ width: size, height: size, fit: 'inside' }).jpeg({ quality: 78 }).toBuffer();
  return { mediaType: 'image/jpeg', base64: jpeg.toString('base64') };
}

/** What the Library knows about a photo (who or what is in it). */
async function libraryDescription(url: string): Promise<string | undefined> {
  try {
    const key = objectKeyFromUrl(url);
    if (!key) return undefined;
    const version = await LibraryVersion.findOne({ s3Key: key }).select('assetId');
    if (!version) return undefined;
    const asset = await LibraryAsset.findById(version.assetId).select('description title');
    return asset?.description || asset?.title || undefined;
  } catch {
    return undefined;
  }
}

export interface PreparedPhoto {
  slot: PhotoSlot;
  description?: string;
  brightness?: number;
  buffer: Buffer;
}

export async function preparePhotos(urls: string[]): Promise<PreparedPhoto[]> {
  const out: PreparedPhoto[] = [];
  for (const url of urls.slice(0, 6)) {
    const { buffer } = await loadPicture(url);
    const [focal, stats, description] = await Promise.all([findFocal(buffer), photoStats(buffer), libraryDescription(url)]);
    out.push({ slot: { url, width: focal.width, height: focal.height, focal: { x: focal.x, y: focal.y }, description, consent: true }, description, brightness: stats.brightness, buffer });
  }
  return out;
}

async function stage(job: IDesignJob, s: DesignJobStage, progress: number): Promise<void> {
  job.stage = s;
  job.progress = progress;
  await DesignJob.updateOne({ _id: job._id }, { $set: { stage: s, progress } });
}

interface Rendered {
  option: PosterOption;
  result: RenderResult;
}

/**
 * How faithfully a rendered poster reproduces the design it was measured from (design/replication.ts).
 * Worked out fresh each time a poster is rendered, because a repair changes it.
 */
const fidelity = (r: Rendered): Replication => replication(r.option.doc.scene, r.result.report);

async function renderOption(option: PosterOption, kit: BrandKit): Promise<Rendered> {
  const result = await renderDesign(option.design, option.doc, kit, loader, { type: 'jpeg', quality: 90 });
  return { option, result };
}

const SHORTEN_TOOL = {
  name: 'submit_shorter_words',
  description: 'Shorter words for the poster options that overflow.',
  schema: {
    type: 'object',
    required: ['options'],
    properties: {
      options: {
        type: 'array',
        items: {
          type: 'object',
          required: ['option'],
          properties: { option: { type: 'integer' }, changes: { type: 'object', additionalProperties: { type: 'string' } } }
        }
      }
    }
  }
};

/** Overflowing words: asks for shorter versions that keep every fact (one call for all options). */
async function shorten(failing: Rendered[], apiKey: string, userId: Id): Promise<Map<number, Record<string, string>>> {
  const started = Date.now();
  const prompt = failing
    .map((r, i) => {
      const fields = r.option.design.fields.map((f) => `${f.name}${f.max ? ` ≤${f.max}` : ''}`).join(', ');
      const problems = r.result.report.issues.filter((x) => x.code === 'text-overflow' || x.code === 'text-small').map((x) => x.message);
      return `Option ${i + 1} (${r.option.design.name}, fields: ${fields})\nWords now: ${JSON.stringify(r.option.doc.text)}\nProblems: ${problems.join(' ')}`;
    })
    .join('\n\n');
  try {
    const res = await callClaudeTool<{ options: { option: number; changes?: Record<string, string> }[] }>({
      apiKey,
      model: DESIGN_MODELS.quick,
      system:
        'You are a copy editor fitting words onto posters. For each option, rewrite only the fields that are too long so they fit: keep the meaning and every fact (dates, times, places, numbers, names) exactly; cut adjectives and repetition first; a headline should drop to 2–6 words. Return only changed fields.',
      prompt,
      tool: SHORTEN_TOOL,
      maxTokens: 1500
    });
    await logUsage(userId, 'Design · shorten', `anthropic/${res.model}`, res.usage, res.cost, Date.now() - started);
    const map = new Map<number, Record<string, string>>();
    for (const o of res.input.options || []) if (o?.changes && typeof o.changes === 'object') map.set(Number(o.option) - 1, o.changes);
    return map;
  } catch (error: any) {
    await logUsage(userId, 'Design · shorten', `anthropic/${DESIGN_MODELS.quick}`, { input: 0, output: 0 }, 0, Date.now() - started, false, error?.message);
    return new Map();
  }
}

const TEXT_KEYS = ['eyebrow', 'headline', 'subhead', 'body', 'cta', 'footnote', 'hashtag', 'sponsorsTitle'];

async function critic(rendered: Rendered[], apiKey: string, userId: Id): Promise<CriticRanking | null> {
  if (rendered.length < 2) return null;
  const started = Date.now();
  try {
    const images: ClaudeImage[] = [];
    for (let i = 0; i < rendered.length; i++) images.push({ ...(await thumb(rendered[i].result.file, 720)), label: `Option ${i + 1}:` });
    const res = await callClaudeTool<CriticRanking>({
      apiKey,
      model: DESIGN_MODELS.critic,
      system: CRITIC_SYSTEM,
      prompt: `Rank these ${rendered.length} options.`,
      images,
      tool: CRITIC_TOOL,
      maxTokens: 1200
    });
    await logUsage(userId, 'Design · review', `anthropic/${res.model}`, res.usage, res.cost, Date.now() - started);
    return res.input;
  } catch (error: any) {
    await logUsage(userId, 'Design · review', `anthropic/${DESIGN_MODELS.critic}`, { input: 0, output: 0 }, 0, Date.now() - started, false, error?.message);
    return null;
  }
}

export async function runDesignJob(job: IDesignJob): Promise<void> {
  const userId = job.userId as Id;
  const started = Date.now();
  let cost = 0;

  // 1) Material.
  await stage(job, 'reading', 0.05);
  const task = await Task.findById(job.taskId);
  if (!task) throw new DesignError(404, 'The post was deleted.');
  const kitDoc = await loadBrandKit(job.ownerId);
  await upgradeKitLogos(kitDoc);
  const kit = engineKit(kitDoc);
  if (!kit.logos.some((l) => l.role === 'primary')) throw new DesignError(400, 'Add your logo in Settings › Brand first: every poster carries it.');
  // Posters are social posts: one portrait shape (4:5). Everything in this engine — the size
  // Seedream draws at, the measurement, the reserved band — is built for that one shape, so a
  // request for another is served as portrait rather than stretched into something untested.
  const format: FormatId = 'portrait';
  // No photograph given and the person asked for imagery: Seedream draws the photography itself as
  // it designs, rather than a separate picture being made first and then designed around.
  const inventPhoto = !!job.request.aiPhoto && !(job.request.photoUrls || []).length;
  const photos = await preparePhotos(job.request.photoUrls || []);
  const sponsors: SponsorSlot[] = (job.request.partnerIds || [])
    .map((id) => kitDoc.partners.find((p) => p.id === id))
    .filter(Boolean)
    .map((p) => sponsorFromPartner(p!));
  const campaignLogoIds = (job.request.campaignLogoIds || []).filter((id) => kit.logos.some((l) => l.id === id && l.role === 'campaign'));
  const campaign = task.campaignId ? await Campaign.findById(task.campaignId).select('name') : null;
  const brief = job.request.brief || task.description || '';
  const count = Math.max(1, Math.min(4, job.request.count || 4));
  const voice = await brandVoice(job.ownerId);
  const primary = kit.logos.find((l) => l.role === 'primary');

  // 2) The words, then the designs: Seedream draws each option, Ideogram measures its type.
  await stage(job, 'directing', 0.15);
  const apiKey = await anthropicKey();
  let options: PosterOption[] = [];
  let fontNote = '';
  if (await falAvailable()) {
    const made = await posterOptions({
      brief,
      caption: task.content || '',
      kit,
      format,
      photos: photos.map((p) => ({ slot: p.slot, buffer: p.buffer, description: p.description })),
      sponsors,
      campaignLogoIds,
      campaign: campaign?.name,
      voice,
      count: Math.min(DESIGN_OPTIONS, count),
      // DESIGN_BUDGET caps what one poster may spend (US$): options come off the run before
      // anything is spent, rather than a run stopping half-way with the money already gone.
      budget: Number(process.env.DESIGN_BUDGET) > 0 ? Number(process.env.DESIGN_BUDGET) : undefined,
      inventPhoto,
      apiKey,
      userId,
      today: new Date(),
      log: (name, model, usage, c, ms, ok = true, err) => {
        cost += c;
        return logUsage(userId, name, model, usage, c, ms, ok, err);
      }
    });
    options = made.options;
    cost += made.cost;
    if (!options.length) console.error('[design] No option survived; using the plain posters.');
    // Matching is not forcing: if the brand's own faces lost the match on most lines, the person is
    // told rather than left to wonder why the type looks unfamiliar.
    const known = options.map((o) => o.brandFonts).filter((v): v is number => v !== null);
    const share = known.length ? known.reduce((t, v) => t + v, 0) / known.length : null;
    if (share !== null && share < 0.5) fontNote = 'Some type on these posters didn’t match your brand fonts.';
  } else {
    console.error('[design] No fal key; the poster engine can’t design. Using the plain posters.');
  }
  const notes = Array.from(new Set(options.map((o) => o.doc.scene.message).filter(Boolean)));
  // Posters from code (no AI, or every concept failed): the brief's words on a clean layout.
  const fallbacks = (n: number, start = 0): PosterOption[] => {
    const copy = copyWithoutAI(brief, campaign?.name);
    return Array.from({ length: n }, (_, i) => {
      const scene = fallbackScene({ copy, photos: photos.map((p) => p.slot), partners: sponsors.length, aspect: POSTER_ASPECT[format] || 0.8, variant: start + i });
      const id = `scene-plain${start + i}-${Date.now().toString(36)}`;
      const doc = sceneDoc({ id, format, scene, photos: photos.map((p) => p.slot), sponsors, primaryLogo: primary?.id || '', campaignLogos: campaignLogoIds });
      return { doc, design: sceneTemplate(scene, id, format, doc.photos), why: 'A clean layout from your brief', cost: 0, brandFonts: 1 };
    });
  };
  if (!options.length) options = fallbacks(Math.min(DESIGN_OPTIONS, count));

  // 3) Render and check.
  await stage(job, 'rendering', 0.6);
  let rendered: Rendered[] = [];
  for (const o of options) rendered.push(await renderOption(o, kit));

  // 4) Fix what can be fixed, the way a designer would (colour, a panel behind words, a smaller
  // partner strip, a taller box, a photo shown less zoomed), twice at most; then shorter words.
  await stage(job, 'checking', 0.72);
  const photoInfo = (o: PosterOption) => o.doc.photos;
  for (let round = 0; round < 2; round++) {
    for (const r of rendered.filter((x) => hasErrors(x.result.report.issues))) {
      const next = repairScene(r.option.doc.scene, r.result.report.issues, photoInfo(r.option));
      if (!next) continue;
      separateText(next);
      keepGutters(next);
      const doc: SceneDoc = { ...JSON.parse(JSON.stringify(r.option.doc)), text: next.copy, scene: next };
      const again = await renderOption({ ...r.option, doc, design: sceneTemplate(next, doc.designId, format, doc.photos) }, kit);
      if (checkScore(again.result.report.issues) >= checkScore(r.result.report.issues)) rendered = rendered.map((x) => (x === r ? again : x));
    }
  }
  const failing = rendered.filter((r) => hasErrors(r.result.report.issues));
  if (failing.length && apiKey && failing.some((r) => r.result.report.issues.some((i) => i.code === 'text-overflow' || i.code === 'text-small'))) {
    const changes = await shorten(failing, apiKey, userId);
    for (let i = 0; i < failing.length; i++) {
      const c = changes.get(i);
      if (!c) continue;
      const doc: SceneDoc = JSON.parse(JSON.stringify(failing[i].option.doc));
      for (const [k, v] of Object.entries(c)) {
        if (!TEXT_KEYS.includes(k) || typeof v !== 'string' || !v.trim()) continue;
        (doc.text as any)[k] = v.trim();
        (doc.scene.copy as any)[k] = v.trim();
        // These are no longer the words the design was drawn around, so there is no drawn break left
        // to hold: the block is free to wrap again. Holding a break that belongs to words we have
        // just replaced is holding nothing.
        for (const l of doc.scene.layers) if (l.type === 'text' && l.role === k) delete l.breaks;
      }
      const again = await renderOption({ ...failing[i].option, doc }, kit);
      rendered = rendered.map((r) => (r === failing[i] ? again : r));
    }
  }
  // What still fails is kept in the AI usage log (render, concept, what failed), so it can be
  // fixed. Whether it was broken or merely imperfect is written down with it, because the two are
  // worth very different amounts of attention: a broken poster is a defect in this engine, an
  // imperfect one is usually the design model's judgement disagreeing with a rule of ours.
  for (const r of rendered.filter((x) => hasErrors(x.result.report.issues) && x.option.conceptUrl)) {
    const renderUrl = await uploadBufferToS3(r.result.file, r.result.contentType || 'image/jpeg', 'design-backgrounds').catch(() => '');
    const errs = r.result.report.issues.filter((i) => i.level === 'error').map((i) => `${i.code}${i.key ? `(${i.key})` : ''}: ${i.message}`);
    const verdict = isBroken(r.result.report.issues) ? 'dropped' : 'kept';
    await logUsage(userId, 'Design · scene checks', 'design/checks', { input: 0, output: 0 }, 0, 0, false, `${verdict}: ${errs.join(' | ')} · render: ${renderUrl} · concept: ${r.option.conceptUrl}`.slice(0, 1900));
  }
  // The gate: broken, not imperfect (design/checks.ts › BROKEN). A poster whose contrast is middling
  // or whose type sits over a person is served and scored down, because the design model composed it
  // that way and the alternative is a plain layout from code, which is worse by any measure.
  let good = rendered.filter((r) => !isBroken(r.result.report.issues));
  // What was dropped, and why, so the person is told rather than quietly handed a code poster.
  const binned = rendered
    .filter((r) => isBroken(r.result.report.issues))
    .map((r) => brokenIssues(r.result.report.issues)[0]?.message.replace(/\.$/, '') || 'something broken');
  // Too few clean posters: plain ones from code make up the number.
  const wanted = Math.min(count, DESIGN_OPTIONS);
  if (good.length < wanted) {
    for (const o of fallbacks(wanted - good.length, good.length)) {
      const r = await renderOption(o, kit);
      if (!isBroken(r.result.report.issues)) good.push(r);
    }
  }
  if (!good.length) {
    const errors = rendered.flatMap((r) => brokenIssues(r.result.report.issues));
    const has = (c: string) => errors.some((e) => e.code === c);
    const hint = has('text-over-subject') || has('text-over-person')
      ? 'The words would cover the people in the photo. Try a photo with more space beside the people, or fewer words.'
      : has('text-overflow') || has('text-small')
        ? 'The words don’t fit. Try saying less, or fewer partners.'
        : `No poster passed its checks${errors[0] ? ` (${errors[0].message.replace(/\.$/, '')})` : ''}. Try fewer words, partners or another photo.`;
    throw new DesignError(422, hint);
  }

  // 5) Review. Before anyone looks at the poster, it is compared with the design it came from: the
  // engine's job is replication, so "how close is this to what was drawn" is the measure that says
  // whether the engine worked. It is recorded for every poster, kept or dropped, because that log is
  // how a fault here gets found without paying for another run to find it.
  const fid = new Map<Rendered, Replication>();
  for (const r of rendered) {
    const f = fidelity(r);
    fid.set(r, f);
    if (!r.option.conceptUrl) continue;
    const worst = f.faults.slice(0, 4).map((x) => x.message).join(' ');
    await logUsage(
      userId,
      'Design · replication',
      'design/replication',
      { input: 0, output: 0 },
      0,
      0,
      f.score >= 80,
      `${replicationNote(f)}${worst ? ` · ${worst}` : ''} · concept: ${r.option.conceptUrl}`.slice(0, 1900)
    );
  }
  const faithful = (r: Rendered) => fid.get(r)?.score ?? 0;

  await stage(job, 'reviewing', 0.85);
  const ranking = apiKey ? await critic(good, apiKey, userId) : null;
  let ranked = applyRanking(good, ranking);
  if (ranked.some((r) => !r.reject)) ranked = ranked.filter((r) => !r.reject);
  // The critic judges the poster as it finds it; replication judges whether we built what was
  // designed. Where the critic has no opinion, replication and the checks decide the order between
  // them, and a poster that reproduced its design faithfully goes first.
  if (!ranking) ranked.sort((a, b) => checkScore(b.item.result.report.issues) + faithful(b.item) - (checkScore(a.item.result.report.issues) + faithful(a.item)));
  else ranked.sort((a, b) => (b.score ?? 0) - (a.score ?? 0) || faithful(b.item) - faithful(a.item));

  // 6) Save as the post's drafts, best first.
  await stage(job, 'saving', 0.93);
  const drafts: PostAIDraft[] = [];
  for (const r of ranked) {
    const url = await uploadBufferToS3(r.item.result.file, 'image/jpeg', 'post-pictures');
    drafts.push({
      id: newId(),
      url,
      kind: 'design',
      prompt: brief.slice(0, 4000),
      size: format,
      at: new Date(),
      design: {
        doc: r.item.option.doc,
        issues: r.item.result.report.issues.map((i) => ({ level: i.level, code: i.code, message: i.message })),
        score: r.score,
        note: r.note,
        why: r.item.option.why,
        replication: fid.get(r.item)?.score,
        jobId: String(job._id),
        areas: editableAreas(r.item.result.report)
      }
    });
  }
  const fresh = await Task.findById(job.taskId);
  if (!fresh) {
    void deleteUnusedPictures(drafts.map((d) => d.url));
    throw new DesignError(404, 'The post was deleted.');
  }
  const dropped: string[] = [];
  for (const d of [...drafts].reverse()) dropped.push(...addDraft(fresh, d));
  await fresh.save();
  if (dropped.length) void deleteUnusedPictures(dropped);

  await logUsage(userId, DESIGN_USAGE_LABEL, 'design/poster', { input: 0, output: 0 }, cost, Date.now() - started);
  job.draftIds = drafts.map((d) => d.id);
  // A design that was dropped is said out loud. Quietly serving a poster built in code, with no word
  // of the design that was made and binned, is how a fault in this engine goes unnoticed for weeks.
  const dropNote = binned.length
    ? `${binned.length === 1 ? 'One design was' : `${binned.length} designs were`} set aside: ${Array.from(new Set(binned)).join('; ')}.`
    : '';
  job.message = [dropNote, fontNote, notes[0] || ''].filter(Boolean).join(' ').slice(0, 600) || undefined;
  job.cost = cost;
}

export type { ITask };
