import express, { NextFunction, Request, Response } from 'express';
import multer from 'multer';
import mongoose from 'mongoose';
import { Task } from '../models/Task';
import { User, UserRole } from '../models/User';
import { DesignJob } from '../models/DesignJob';
import type { IBrandKit } from '../models/BrandKit';
import { isAuthenticated } from '../middleware/auth';
import { canManageTasks, isSystemAdmin } from '../middleware/rbac';
import { checkTaskOwnership } from '../middleware/ownership';
import { validateMongoId } from '../middleware/validation';
import { assertAllowance } from '../services/aiAllowance';
import { AIError } from '../lib/aiError';
import { DesignError } from '../services/designPipeline';
import { editDesign } from '../services/designEdits';
import { applyPack, brandId, engineKit, loadBrandKit, mergeVersions, storeLogoFiles, syncCompanyLogo } from '../services/designBrand';
import { BRAND_PACKS, packById } from '../design/packs';
import { FONTS, FONT_DIR, FONT_CONTENT_TYPE, fontFormatOf, isCustomFontId } from '../design/fonts';
import { uploadBufferToS3, deleteFromS3, objectKeyFromUrl } from '../utils/s3Service';
import { FORMATS, isFormatId } from '../design/formats';
import { isHex } from '../design/color';

/**
 * Designed posters (docs/DESIGN_ENGINE.md):
 *   POST /api/design/tasks/:id/posters          start making poster options for a post
 *   GET  /api/design/jobs/:jobId                 progress of one
 *   GET  /api/design/tasks/:id/jobs/latest       the post's latest job (to pick up progress again)
 *   POST /api/design/tasks/:id/posters/:ref/edit type on the poster, or describe a change
 *   GET/PUT /api/design/brand-kit, logos, partners and fonts: the account's brand kit (Settings › Brand)
 *   GET  /api/design/catalog                     packs, fonts and the poster shape (for the screens)
 */

const router = express.Router();
type Id = mongoose.Types.ObjectId;

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    if (/^image\/(png|jpe?g|webp|svg\+xml)$/i.test(file.mimetype)) cb(null, true);
    else cb(new Error('Use a PNG, JPG, WebP or SVG file'));
  }
});
const uploadFile = (req: Request, res: Response, next: NextFunction) =>
  upload.single('file')(req, res, (err: unknown) => {
    if (!err) return next();
    const message = (err as any)?.code === 'LIMIT_FILE_SIZE' ? 'That file is over 15 MB.' : (err as Error)?.message || 'Upload failed';
    res.status(400).json({ success: false, message });
  });

const fontUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 6 * 1024 * 1024 } });
const uploadFont = (req: Request, res: Response, next: NextFunction) =>
  fontUpload.single('file')(req, res, (err: unknown) => {
    if (!err) return next();
    const message = (err as any)?.code === 'LIMIT_FILE_SIZE' ? 'That font file is over 6 MB.' : (err as Error)?.message || 'Upload failed';
    res.status(400).json({ success: false, message });
  });

const FONT_CATEGORIES = ['sans', 'serif', 'display', 'condensed', 'script'] as const;

/** Reads weight and style from a font's file name ("Kawa-BoldItalic.ttf" → 700 italic). */
function faceFromName(fileName: string): { weight: string; style: 'normal' | 'italic' } {
  const n = fileName.toLowerCase().replace(/\.(ttf|otf|woff2?)$/, '');
  const style = /italic|oblique/.test(n) ? 'italic' : 'normal';
  if (/\[.*wght.*\]|variable|-vf\b/.test(n)) return { weight: '100 900', style };
  const table: [RegExp, string][] = [
    [/thin|hairline/, '100'],
    [/extra-?light|ultra-?light/, '200'],
    [/light/, '300'],
    [/medium/, '500'],
    [/semi-?bold|demi-?bold/, '600'],
    [/extra-?bold|ultra-?bold/, '800'],
    [/black|heavy/, '900'],
    [/bold/, '700']
  ];
  const hit = table.find(([re]) => re.test(n));
  return { weight: hit ? hit[1] : '400', style };
}

function fail(res: Response, error: unknown, fallback: string) {
  if (error instanceof DesignError || error instanceof AIError) {
    const extra = error instanceof AIError && error.status === 429 ? { code: 'AI_DESIGN_LIMIT' } : {};
    return res.status(error.status).json({ success: false, message: error.message, ...extra });
  }
  console.error(fallback, error);
  return res.status(500).json({ success: false, message: fallback });
}

const str = (v: unknown, max = 4000) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const strList = (v: unknown, max = 20) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string' && x.trim()).map((x) => String(x).trim()).slice(0, max) : []);

function jobView(job: any) {
  return {
    id: String(job._id),
    taskId: String(job.taskId),
    status: job.status,
    stage: job.stage,
    progress: job.progress,
    draftIds: job.draftIds || [],
    message: job.message || null,
    error: job.error || null,
    createdAt: job.createdAt
  };
}

// ---------------------------------------------------------------------------
// Posters
// ---------------------------------------------------------------------------

router.post('/tasks/:id/posters', isAuthenticated, canManageTasks, validateMongoId('id'), checkTaskOwnership, async (req: Request, res: Response) => {
  try {
    await assertAllowance(req.user!, 'designs');
    const task = await Task.findById(req.params.id);
    if (!task) throw new DesignError(404, 'Post not found');
    const running = await DesignJob.findOne({ taskId: task._id, status: { $in: ['queued', 'running'] } });
    if (running) return res.json({ success: true, job: jobView(running), message: 'Already making posters for this post' });
    const kit = await loadBrandKit(task.ownerId);
    const body = req.body || {};
    const brief = str(body.brief) || task.description || '';
    if (!brief.trim() && !(task.content || '').trim()) throw new DesignError(400, 'Say what the poster is about first.');
    const photoUrls = body.photoUrls !== undefined ? strList(body.photoUrls, 6) : (task.references || []).filter((r) => r.role === 'include').map((r) => r.url).slice(0, 6);
    // Photos must be this post's own pictures or the account's files (never someone else's).
    const known = new Set([task.designedImage, ...(task.references || []).map((r) => r.url), ...(task.imageHistory || []).map((h) => h.url)].filter(Boolean) as string[]);
    for (const url of photoUrls) {
      if (!known.has(url) && !(await isOwnersLibraryFile(url, task.ownerId as Id))) throw new DesignError(400, 'One of the photos isn’t this account’s.');
    }
    const partnerIds = strList(body.partnerIds, 8).filter((id) => kit.partners.some((p) => p.id === id));
    const campaignLogoIds =
      body.campaignLogoIds !== undefined
        ? strList(body.campaignLogoIds, 3).filter((id) => kit.logos.some((l) => l.id === id && l.role === 'campaign'))
        : kit.logos.filter((l) => l.role === 'campaign' && l.always).map((l) => l.id);
    const job = await DesignJob.create({
      taskId: task._id,
      ownerId: task.ownerId,
      userId: req.user!._id,
      request: {
        brief,
        format: isFormatId(body.format) ? body.format : 'portrait',
        photoUrls,
        partnerIds,
        campaignLogoIds,
        count: Math.max(1, Math.min(4, Number(body.count) || 3)),
        aiPhoto: body.aiPhoto === true && !photoUrls.length
      }
    });
    res.status(202).json({ success: true, job: jobView(job), message: 'Making your poster options' });
  } catch (error) {
    fail(res, error, 'Couldn’t start the poster.');
  }
});

async function isOwnersLibraryFile(url: string, ownerId: Id): Promise<boolean> {
  const { objectKeyFromUrl } = await import('../utils/s3Service');
  const { LibraryVersion } = await import('../models/LibraryVersion');
  const key = objectKeyFromUrl(url);
  if (!key) return false;
  return !!(await LibraryVersion.exists({ s3Key: key, ownerId }));
}

router.get('/jobs/:jobId', isAuthenticated, validateMongoId('jobId'), async (req: Request, res: Response) => {
  try {
    const job = await DesignJob.findById(req.params.jobId);
    const mine = job && (req.user!.role === UserRole.SYSTEM_ADMIN || String(job.ownerId) === String(req.user!._id) || String(job.userId) === String(req.user!._id));
    if (!job || !mine) return res.status(404).json({ success: false, message: 'Not found' });
    res.json({ success: true, job: jobView(job) });
  } catch (error) {
    fail(res, error, 'Couldn’t read the poster’s progress.');
  }
});

router.get('/tasks/:id/jobs/latest', isAuthenticated, canManageTasks, validateMongoId('id'), checkTaskOwnership, async (req: Request, res: Response) => {
  try {
    const job = await DesignJob.findOne({ taskId: req.params.id }).sort({ createdAt: -1 });
    res.json({ success: true, job: job ? jobView(job) : null });
  } catch (error) {
    fail(res, error, 'Couldn’t read the poster’s progress.');
  }
});

router.post('/tasks/:id/posters/:ref/edit', isAuthenticated, canManageTasks, validateMongoId('id'), checkTaskOwnership, async (req: Request, res: Response) => {
  try {
    const task = await Task.findById(req.params.id);
    if (!task) throw new DesignError(404, 'Post not found');
    const text = req.body?.text && typeof req.body.text === 'object' ? req.body.text : undefined;
    const request = str(req.body?.request, 1500) || undefined;
    const ops = Array.isArray(req.body?.ops) ? req.body.ops.slice(0, 10) : undefined;
    const remeasure = req.body?.remeasure === true;
    const rebuild = req.body?.rebuild === true;
    if (!text && !request && !ops?.length && !remeasure && !rebuild) throw new DesignError(400, 'Type on the poster or describe the change.');
    const answer = await editDesign(task, String(req.params.ref), { text, request, ops, remeasure, rebuild }, req.user!._id as Id);
    if (answer.draft) {
      task.lastModifiedBy = req.user!._id;
      await task.save();
    }
    res.json({ success: true, draft: answer.draft, reply: answer.reply, refused: answer.refused || null, message: answer.draft ? 'New version ready' : answer.reply });
  } catch (error) {
    fail(res, error, 'Couldn’t change the poster.');
  }
});

// ---------------------------------------------------------------------------
// Catalogue
// ---------------------------------------------------------------------------

/** The bundled open-licence font files, so the brand kit screen can show each font. */
router.use('/font-files', express.static(FONT_DIR, { maxAge: '30d', fallthrough: false, index: false }));

/**
 * What code this server is actually running.
 *
 * Three times in this project a result was read as the model's doing when the real cause was a
 * server still serving the previous commit, and each time it cost a round of looking in the wrong
 * place. The marker below is bumped by hand whenever something lands that a caller needs to know is
 * there, so one cheap call settles it before anything is spent or blamed.
 */
router.get('/build', isAuthenticated, async (_req: Request, res: Response) => {
  const { DESIGN_BUILD } = await import('../services/designProbe');
  res.json({ success: true, build: DESIGN_BUILD, routes: router.stack.filter((l: any) => l.route).map((l: any) => `${Object.keys(l.route.methods)[0].toUpperCase()} ${l.route.path}`) });
});

router.get('/catalog', isAuthenticated, async (_req: Request, res: Response) => {
  try {
    res.json({
      success: true,
      // Posters are scenes made per poster: there is no fixed list of designs any more.
      designs: [],
      packs: BRAND_PACKS.map((p) => ({ id: p.id, name: p.name, colors: p.colors, fonts: p.fonts, rules: p.rules, palette: p.palette })),
      fonts: FONTS.map((f) => ({ id: f.id, family: f.family, category: f.category, note: f.note || null, faces: f.files.map((x) => ({ path: `/design/font-files/${x.file.split('/').map(encodeURIComponent).join('/')}`, style: x.style, weight: x.weight, stretch: x.stretch || null })) })),
      // One social shape: the one the engine designs, measures and checks at.
      formats: Object.values(FORMATS).filter((f) => f.id === 'portrait').map((f) => ({ id: f.id, label: f.label, width: f.width, height: f.height, print: !!f.print }))
    });
  } catch (error) {
    fail(res, error, 'Couldn’t load the catalogue.');
  }
});

// ---------------------------------------------------------------------------
// Brand kit (the signed-in account's; admins may pass ?ownerId=)
// ---------------------------------------------------------------------------

function kitOwner(req: Request): Id {
  const asked = typeof req.query.ownerId === 'string' ? req.query.ownerId : null;
  if (asked && req.user!.role === UserRole.SYSTEM_ADMIN && mongoose.isValidObjectId(asked)) return new mongoose.Types.ObjectId(asked);
  return req.user!._id as Id;
}

function kitView(kit: IBrandKit) {
  const engine = engineKit(kit);
  return {
    name: kit.name,
    pack: kit.pack || null,
    colors: kit.colors,
    fonts: kit.fonts,
    customFonts: (kit.customFonts || []).map((f) => ({ id: f.id, name: f.name, category: f.category, files: f.files.map((x) => ({ url: x.url, style: x.style, weight: x.weight, format: x.format })) })),
    logos: kit.logos,
    partners: kit.partners,
    rules: kit.rules,
    notes: kit.notes || '',
    contact: { social: kit.contact?.social || '', web: kit.contact?.web || '' },
    /** What posters actually use: the pack's rules included. */
    effective: { colors: engine.colors, fonts: engine.fonts, rules: engine.rules }
  };
}

router.get('/brand-kit', isAuthenticated, canManageTasks, async (req: Request, res: Response) => {
  try {
    res.json({ success: true, kit: kitView(await loadBrandKit(kitOwner(req))) });
  } catch (error) {
    fail(res, error, 'Couldn’t load the brand kit.');
  }
});

router.put('/brand-kit', isAuthenticated, canManageTasks, async (req: Request, res: Response) => {
  try {
    const kit = await loadBrandKit(kitOwner(req));
    const b = req.body || {};
    if (typeof b.name === 'string') kit.name = b.name.trim().slice(0, 120);
    if (b.pack !== undefined && (b.pack || null) !== (kit.pack || null)) {
      if (b.pack && !packById(b.pack)) throw new DesignError(400, 'Unknown brand pack.');
      const owner = await User.findById(kit.ownerId).select('companyInfo.brandGuidelines');
      applyPack(kit, b.pack || null, String((owner as any)?.companyInfo?.brandGuidelines || ''));
    }
    if (b.colors && typeof b.colors === 'object') {
      // A brand pack allows only its own palette (Rotary's brand centre colours, for example).
      const pack = packById(kit.pack);
      const allowed = pack ? new Set([...pack.palette, ...Object.values(pack.colors)].map((c) => c.hex.toLowerCase())) : null;
      for (const role of ['primary', 'secondary', 'accent', 'ink', 'paper'] as const) {
        const c = b.colors[role];
        if (!c) continue;
        if (!isHex(c.hex)) throw new DesignError(400, `The ${role} colour must be a hex value like #17458f.`);
        if (allowed && !allowed.has(c.hex.toLowerCase())) throw new DesignError(400, `${pack!.name}’s brand uses its own palette: choose one of its colours.`);
        (kit.colors as any)[role] = { name: str(c.name, 60) || (kit.colors as any)[role]?.name || role, hex: c.hex.toLowerCase() };
      }
      kit.markModified('colors');
    }
    // A brand pack's fonts are part of the brand: they change only by leaving the pack.
    if (b.fonts && typeof b.fonts === 'object' && !kit.pack) {
      const ok = (id: unknown) => typeof id === 'string' && (FONTS.some((f) => f.id === id) || (isCustomFontId(id) && (kit.customFonts || []).some((f) => f.id === id && f.files.length)));
      kit.fonts = { display: ok(b.fonts.display) ? b.fonts.display : kit.fonts.display, text: ok(b.fonts.text) ? b.fonts.text : kit.fonts.text, accent: ok(b.fonts.accent) ? b.fonts.accent : b.fonts.accent === null ? undefined : kit.fonts.accent };
    }
    if (typeof b.notes === 'string') kit.notes = b.notes.slice(0, 3000);
    if (b.contact && typeof b.contact === 'object') kit.contact = { social: str(b.contact.social, 60), web: str(b.contact.web, 60) };
    if (Array.isArray(b.rules)) {
      const admin = req.user!.role === UserRole.SYSTEM_ADMIN;
      // Rules an administrator made mandatory stay as they are unless an administrator changes them.
      const keptHard = admin ? [] : kit.rules.filter((r) => r.hard);
      const hardIds = new Set(keptHard.map((r) => r.id));
      const sent = b.rules
        .filter((r: any) => r && typeof r.text === 'string' && r.text.trim() && !hardIds.has(r.id))
        .map((r: any) => ({ id: typeof r.id === 'string' && r.id ? r.id : brandId(), text: r.text.trim().slice(0, 400), hard: admin ? !!r.hard : false }));
      kit.rules = [...keptHard, ...sent].slice(0, 30);
    }
    kit.updatedBy = req.user!._id;
    await kit.save();
    res.json({ success: true, kit: kitView(kit), message: 'Brand kit saved' });
  } catch (error) {
    fail(res, error, 'Couldn’t save the brand kit.');
  }
});

/** Upload a logo file: form fields file, role (primary|campaign), name, logoId (adds a version to it). */
router.post('/brand-kit/logos', isAuthenticated, canManageTasks, uploadFile, async (req: Request, res: Response) => {
  try {
    if (!req.file) throw new DesignError(400, 'Choose a logo file.');
    const kit = await loadBrandKit(kitOwner(req));
    const files = await storeLogoFiles(req.file.buffer);
    const variant = files[0];
    const logoId = str(req.body?.logoId, 40);
    const existing = logoId ? kit.logos.find((l) => l.id === logoId) : null;
    const pack = packById(kit.pack);
    if (existing) {
      existing.variants = mergeVersions(existing.variants, files);
    } else {
      const role = req.body?.role === 'campaign' ? 'campaign' : 'primary';
      if (role === 'primary' && kit.logos.some((l) => l.role === 'primary')) {
        // One main logo: a new upload replaces it (its other versions go).
        kit.logos = kit.logos.filter((l) => l.role !== 'primary');
      }
      const d = role === 'primary' ? pack?.logoDefaults.primary : pack?.logoDefaults.campaign;
      kit.logos.push({
        id: brandId(),
        name: str(req.body?.name, 80) || (role === 'primary' ? 'Main logo' : 'Campaign logo'),
        role,
        variants: files,
        clearSpace: d?.clearSpace ?? 0.25,
        minHeight: d?.minHeight ?? 0.05,
        requiresPrimary: role === 'campaign' ? d?.requiresPrimary ?? true : undefined,
        always: false
      } as any);
    }
    kit.markModified('logos');
    await kit.save();
    await syncCompanyLogo(kit);
    const warning = variant.lowRes ? 'This file is small: it’s fine on social media but may look soft in print. Upload a larger PNG or an SVG if you have one.' : null;
    res.json({ success: true, kit: kitView(kit), warning, message: 'Logo added' });
  } catch (error) {
    fail(res, error, 'Couldn’t add the logo.');
  }
});

router.patch('/brand-kit/logos/:logoId', isAuthenticated, canManageTasks, async (req: Request, res: Response) => {
  try {
    const kit = await loadBrandKit(kitOwner(req));
    const logo = kit.logos.find((l) => l.id === req.params.logoId);
    if (!logo) throw new DesignError(404, 'Logo not found');
    const b = req.body || {};
    if (typeof b.name === 'string' && b.name.trim()) logo.name = b.name.trim().slice(0, 80);
    if (typeof b.always === 'boolean') logo.always = b.always;
    // Pack logos keep the pack's clear space and minimum size.
    if (!kit.pack) {
      if (typeof b.clearSpace === 'number' && b.clearSpace >= 0 && b.clearSpace <= 1) logo.clearSpace = b.clearSpace;
      if (typeof b.minHeight === 'number' && b.minHeight >= 0.02 && b.minHeight <= 0.3) logo.minHeight = b.minHeight;
    }
    if (typeof b.removeVariant === 'string') logo.variants = logo.variants.filter((v) => v.id !== b.removeVariant);
    const syncLogo = logo.role === 'primary' && (typeof b.removeVariant === 'string' || typeof b.variantId === 'string');
    if (typeof b.variantId === 'string' && ['color', 'reverse', 'mono-dark', 'mono-light'].includes(b.variant)) {
      const v = logo.variants.find((x) => x.id === b.variantId);
      if (v) v.variant = b.variant;
    }
    kit.markModified('logos');
    await kit.save();
    if (syncLogo) await syncCompanyLogo(kit);
    res.json({ success: true, kit: kitView(kit) });
  } catch (error) {
    fail(res, error, 'Couldn’t update the logo.');
  }
});

router.delete('/brand-kit/logos/:logoId', isAuthenticated, canManageTasks, async (req: Request, res: Response) => {
  try {
    const kit = await loadBrandKit(kitOwner(req));
    kit.logos = kit.logos.filter((l) => l.id !== req.params.logoId);
    kit.markModified('logos');
    await kit.save();
    await syncCompanyLogo(kit);
    res.json({ success: true, kit: kitView(kit) });
  } catch (error) {
    fail(res, error, 'Couldn’t remove the logo.');
  }
});

/** A partner (sponsor) logo kept in the kit for future posters: form fields file, name. */
router.post('/brand-kit/partners', isAuthenticated, canManageTasks, uploadFile, async (req: Request, res: Response) => {
  try {
    if (!req.file) throw new DesignError(400, 'Choose the partner’s logo file.');
    const name = str(req.body?.name, 80);
    if (!name) throw new DesignError(400, 'Give the partner’s name.');
    const kit = await loadBrandKit(kitOwner(req));
    if (kit.partners.length >= 60) throw new DesignError(400, 'The kit holds up to 60 partners. Remove some first.');
    const [logo, ...alts] = await storeLogoFiles(req.file.buffer);
    kit.partners.push({ id: brandId(), name, logo, alts });
    kit.markModified('partners');
    await kit.save();
    const warning = logo.lowRes ? 'This logo file is small and may look soft in print.' : null;
    res.json({ success: true, kit: kitView(kit), warning, message: 'Partner added' });
  } catch (error) {
    fail(res, error, 'Couldn’t add the partner.');
  }
});

router.delete('/brand-kit/partners/:partnerId', isAuthenticated, canManageTasks, async (req: Request, res: Response) => {
  try {
    const kit = await loadBrandKit(kitOwner(req));
    kit.partners = kit.partners.filter((p) => p.id !== req.params.partnerId);
    kit.markModified('partners');
    await kit.save();
    res.json({ success: true, kit: kitView(kit) });
  } catch (error) {
    fail(res, error, 'Couldn’t remove the partner.');
  }
});

/**
 * Upload a font file (TTF, OTF, WOFF or WOFF2) the account has the right to use. Form fields: file,
 * name (the family, e.g. "Kawa Sans"), category, fontId (adds a weight or italic to that family).
 * Weight and italic are read from the file name and can be given as weight/style.
 */
router.post('/brand-kit/fonts', isAuthenticated, canManageTasks, uploadFont, async (req: Request, res: Response) => {
  try {
    if (!req.file) throw new DesignError(400, 'Choose a font file.');
    const format = fontFormatOf(req.file.buffer);
    if (!format) throw new DesignError(400, 'That isn’t a font file. Use a TTF, OTF, WOFF or WOFF2 file.');
    const kit = await loadBrandKit(kitOwner(req));
    kit.customFonts = kit.customFonts || [];
    const b = req.body || {};
    const face = faceFromName(req.file.originalname || '');
    const weight = /^\d{3}( \d{3})?$/.test(String(b.weight || '')) ? String(b.weight) : face.weight;
    const style: 'normal' | 'italic' = b.style === 'italic' || b.style === 'normal' ? b.style : face.style;
    const url = await uploadBufferToS3(req.file.buffer, FONT_CONTENT_TYPE[format], 'brand-fonts');
    const file = { url, style, weight, format, bytes: req.file.size };
    const fontId = str(b.fontId, 40);
    let font = fontId ? kit.customFonts.find((f) => f.id === fontId) : undefined;
    if (fontId && !font) throw new DesignError(404, 'Font not found');
    if (font) {
      if (font.files.length >= 12) throw new DesignError(400, 'A font holds up to 12 files.');
      font.files = [...font.files.filter((f) => !(f.weight === weight && f.style === style)), file];
    } else {
      if (kit.customFonts.length >= 10) throw new DesignError(400, 'You can upload up to 10 fonts. Remove one first.');
      const name = str(b.name, 60) || (req.file.originalname || 'My font').replace(/\.(ttf|otf|woff2?)$/i, '').replace(/[-_](thin|light|regular|medium|semibold|bold|extrabold|black|italic|variable|vf).*$/i, '').replace(/[-_]+/g, ' ').trim().slice(0, 60) || 'My font';
      const category = (FONT_CATEGORIES as readonly string[]).includes(b.category) ? b.category : 'sans';
      font = { id: `custom-${brandId()}`, name, category, files: [file] } as any;
      kit.customFonts.push(font!);
    }
    kit.markModified('customFonts');
    await kit.save();
    res.json({ success: true, kit: kitView(kit), fontId: font!.id, message: `${font!.name} added` });
  } catch (error) {
    fail(res, error, 'Couldn’t add the font.');
  }
});

/** One file of an uploaded font, for showing it on screen (signed-in, the account's own). */
router.get('/brand-kit/fonts/:fontId/files/:index', isAuthenticated, canManageTasks, async (req: Request, res: Response) => {
  try {
    const kit = await loadBrandKit(kitOwner(req));
    const font = (kit.customFonts || []).find((f) => f.id === req.params.fontId);
    const file = font?.files[Number(req.params.index)];
    if (!file) throw new DesignError(404, 'Font not found');
    const { loadPicture } = await import('../services/postPicture');
    const { buffer } = await loadPicture(file.url);
    res.setHeader('Content-Type', FONT_CONTENT_TYPE[file.format] || 'application/octet-stream');
    res.setHeader('Cache-Control', 'private, max-age=86400');
    res.send(buffer);
  } catch (error) {
    fail(res, error, 'Couldn’t load the font.');
  }
});

/** Removes an uploaded font (or one of its files, with ?file=<url>). Posters using it go back to the default. */
router.delete('/brand-kit/fonts/:fontId', isAuthenticated, canManageTasks, async (req: Request, res: Response) => {
  try {
    const kit = await loadBrandKit(kitOwner(req));
    const font = (kit.customFonts || []).find((f) => f.id === req.params.fontId);
    if (!font) throw new DesignError(404, 'Font not found');
    const only = typeof req.query.file === 'string' ? req.query.file : null;
    const gone = only ? font.files.filter((f) => f.url === only) : font.files;
    font.files = only ? font.files.filter((f) => f.url !== only) : [];
    if (!font.files.length) {
      kit.customFonts = kit.customFonts.filter((f) => f.id !== font.id);
      for (const k of ['display', 'text', 'accent'] as const) {
        if (kit.fonts[k] === font.id) (kit.fonts as any)[k] = k === 'accent' ? undefined : k === 'display' ? 'opensans' : 'gelasio';
      }
      kit.markModified('fonts');
    }
    kit.markModified('customFonts');
    await kit.save();
    // Posters already made keep their pictures; the files are only needed for new ones and edits.
    for (const f of gone) {
      const key = objectKeyFromUrl(f.url);
      if (key) await deleteFromS3(key).catch(() => undefined);
    }
    res.json({ success: true, kit: kitView(kit) });
  } catch (error) {
    fail(res, error, 'Couldn’t remove the font.');
  }
});

// ---------------------------------------------------------------------------
// Admins
// ---------------------------------------------------------------------------

/**
 * The poster engine's health for admins (Settings › AI and the connector): the keys each step needs
 * — fal.ai for Seedream, which designs the poster, and for Ideogram, which measures its type;
 * Anthropic for the words, the review and described changes — plus the renderer and the models used.
 */
/**
 * The two probes behind the Seedream-native proposal (services/designProbe.ts).
 *
 * They spend money, so they sit behind the same gate as designing a poster and count against the
 * same monthly allowance, and each one says what it will cost before it is asked to spend it.
 */
/**
 * Can the model swap the picture in a finished poster and leave the design alone?
 *
 * The question behind it is the one the staged architecture turns on next: a poster built around a
 * guest of honour, where the person is supplied rather than invented. A logo reproduced at
 * ninety-five per cent passes unnoticed; a face at ninety-five per cent is a different person, and
 * the likeness belongs to somebody.
 *
 * The portrait is drawn to order unless one is given, which keeps a real person out of a test they
 * did not agree to and has the side benefit that the source is known exactly, so how faithfully it
 * survives can be judged against it. Pass `portraitUrl` to use a real photograph instead.
 */
router.post('/tasks/:id/probe/swap', isAuthenticated, canManageTasks, validateMongoId('id'), checkTaskOwnership, async (req: Request, res: Response) => {
  try {
    await assertAllowance(req.user!, 'designs');
    const { probeSwap } = await import('../services/designProbe');
    const posterUrl = str(req.body?.posterUrl);
    if (!posterUrl) throw new DesignError(400, 'Give the poster to change, as posterUrl.');
    const result = await probeSwap({
      posterUrl,
      portraitUrl: str(req.body?.portraitUrl) || undefined,
      subject: str(req.body?.subject) || undefined,
      userId: req.user!._id as Id
    }).catch((e: any) => {
      throw new DesignError(502, `Swapping the picture failed: ${String(e?.message || e).slice(0, 400)}`);
    });
    res.json({ success: true, probe: result });
  } catch (error) {
    if (error instanceof DesignError || error instanceof AIError) return fail(res, error, 'Couldn\u2019t swap the picture.');
    console.error('probe/swap', error);
    return res.status(500).json({ success: false, message: `Couldn\u2019t swap the picture: ${String((error as any)?.message || error).slice(0, 400)}` });
  }
});

/**
 * A poster made the native way, end to end, for comparison against the engine beside it.
 *
 * The three stages have each been measured on their own and never as a chain, which is the only way
 * to learn what the whole thing produces: whether the surplus the text probe found on plain posters
 * also appears under a real brief, whether the logos place in a live run as they did in a probe,
 * and whether what comes out stands next to what the current engine makes.
 *
 * It runs in the request rather than as a job, because it exists to be watched: two model calls,
 * sometimes three, and every one of them reported.
 */
router.post('/tasks/:id/native', isAuthenticated, canManageTasks, validateMongoId('id'), checkTaskOwnership, async (req: Request, res: Response) => {
  try {
    await assertAllowance(req.user!, 'designs');
    const task = await Task.findById(req.params.id);
    if (!task) throw new DesignError(404, 'Post not found');
    const { nativePoster } = await import('../services/designNative');
    const { anthropicKey, preparePhotos } = await import('../services/designPipeline');
    const { brandVoice, engineKit, loadBrandKit, upgradeKitLogos } = await import('../services/designBrand');
    const { logUsage } = await import('../services/designPipeline');

    const brief = str(req.body?.brief) || task.description || '';
    if (!brief.trim()) throw new DesignError(400, 'Say what the poster is about first.');
    const kitDoc = await loadBrandKit(task.ownerId);
    await upgradeKitLogos(kitDoc);
    const kit = engineKit(kitDoc);
    const photoUrls = strList(req.body?.photoUrls, 2);
    const photos = await preparePhotos(photoUrls);
    const sponsors = strList(req.body?.partnerIds, 4)
      .map((id) => (kitDoc.partners || []).find((p: any) => p.id === id))
      .filter(Boolean)
      .map((p: any) => ({ name: p.name, logo: p.logo }));

    const userId = req.user!._id as Id;
    const result = await nativePoster({
      brief,
      caption: task.content || '',
      kit,
      format: 'portrait',
      photos: photos.map((p: any) => ({ slot: p.slot, buffer: p.buffer, description: p.description })),
      sponsors: sponsors as any,
      campaignLogoIds: [],
      voice: await brandVoice(task.ownerId),
      count: 1,
      inventPhoto: req.body?.aiPhoto === true && !photos.length,
      note: str(req.body?.note) || undefined,
      apiKey: await anthropicKey(),
      userId,
      today: new Date(),
      log: (name, model, usage, c, ms, ok = true, err) => logUsage(userId, name, model, usage, c, ms, ok, err)
    } as any).catch((e: any) => {
      throw new DesignError(502, `The native run failed: ${String(e?.message || e).slice(0, 400)}`);
    });
    res.json({ success: true, native: result });
  } catch (error) {
    if (error instanceof DesignError || error instanceof AIError) return fail(res, error, 'Couldn\u2019t make the poster.');
    console.error('native', error);
    return res.status(500).json({ success: false, message: `Couldn\u2019t make the poster: ${String((error as any)?.message || error).slice(0, 400)}` });
  }
});

/**
 * Takes a poster this account already paid for apart with Seedream's own layer decomposition, to
 * find out whether it could stand in for Ideogram's layerize in the engine.
 *
 * `maxImages` is the cost dial and is quoted at its ceiling before anything is spent, because this
 * endpoint bills per picture it hands back — the base plate included — and the vendor's own default
 * of thirty would be most of a dollar a call.
 */
router.post('/tasks/:id/posters/:ref/probe/layerize', isAuthenticated, canManageTasks, validateMongoId('id'), checkTaskOwnership, async (req: Request, res: Response) => {
  try {
    const task = await Task.findById(req.params.id);
    if (!task) throw new DesignError(404, 'Post not found');
    const { findDesign } = await import('../services/designEdits');
    const { posterWords, probeLayerize, probeCost } = await import('../services/designProbe');
    const { design } = findDesign(task as any, String(req.params.ref));
    const doc = design.doc as any;

    // What the plate is supposed to come back without: every word the design set on it. These live
    // in the document's text, not on the scene's layers, which carry only geometry.
    // The caller may state the words itself: the plate check is only as good as the list it compares
    // against, and a document whose shape this gatherer does not know should not stop the probe.
    const given = Array.isArray(req.body?.expected) ? req.body.expected.map((x: unknown) => String(x || '').trim()).filter(Boolean).slice(0, 60) : [];
    const expected = given.length ? given : posterWords(doc);
    if (!expected.length) throw new DesignError(422, 'This poster has no words on file to check the plate against, and none were given.');

    const maxImages = Math.max(2, Math.min(12, Number(req.body?.maxImages) || 6));
    const prompt = typeof req.body?.prompt === 'string' ? req.body.prompt : undefined;
    await assertAllowance(req.user!, 'designs');
    const result = await probeLayerize(doc, expected, req.user!._id as Id, { maxImages, prompt }).catch((e: any) => {
      throw new DesignError(502, `Taking the poster apart failed: ${String(e?.message || e).slice(0, 400)}`);
    });
    res.json({ success: true, ceiling: probeCost.layerize(maxImages), expected, probe: result });
  } catch (error) {
    if (error instanceof DesignError || error instanceof AIError) return fail(res, error, 'Couldn\u2019t take the poster apart.');
    console.error('probe/layerize', error);
    return res.status(500).json({ success: false, message: `Couldn\u2019t take the poster apart: ${String((error as any)?.message || error).slice(0, 400)}` });
  }
});

router.post('/tasks/:id/posters/:ref/probe/logos', isAuthenticated, canManageTasks, validateMongoId('id'), checkTaskOwnership, async (req: Request, res: Response) => {
  // A probe reports whatever went wrong, wherever it went wrong — including while loading its own
  // code or reading the brand kit. A broken import once came back as "couldn't place the logos",
  // which sent us looking at the image model for a fault that was a wrong path in this file.
  try {
    const task = await Task.findById(req.params.id);
    if (!task) throw new DesignError(404, 'Post not found');
    const { findDesign } = await import('../services/designEdits');
    const { probeLogoComposite, probeCost } = await import('../services/designProbe');
    const { engineKit, loadBrandKit } = await import('../services/designBrand');
    const { design } = findDesign(task as any, String(req.params.ref));
    const doc = design.doc as any;
    const kit = engineKit(await loadBrandKit(task.ownerId));

    // The slots as the design marked them, paired with the real files meant to fill them.
    const scene = doc.scene;
    const logoBox = (scene?.layers || []).find((l: any) => l.type === 'logo')?.box;
    const partnerBox = (scene?.layers || []).find((l: any) => l.type === 'partners')?.box;
    const primary = (kit.logos || []).find((l: any) => l.role === 'primary') || (kit.logos || [])[0];
    const want: any[] = [];
    if (primary && logoBox) {
      const v = (primary.variants || []).find((x: any) => x.variant === 'color') || (primary.variants || [])[0];
      if (v) want.push({ name: primary.name, role: 'primary', asset: v, box: logoBox });
    }
    const sponsors = doc.sponsors || [];
    if (partnerBox && sponsors.length) {
      const each = partnerBox.w / sponsors.length;
      sponsors.forEach((sp: any, i: number) => {
        if (sp?.logo) want.push({ name: sp.name, role: 'partner', asset: sp.logo, box: { ...partnerBox, x: partnerBox.x + each * i, w: each } });
      });
    }
    if (!want.length) throw new DesignError(422, 'This poster has no logo slots to place anything in.');

    const dry = req.body?.dry === true;
    // Scoring a picture this account already paid for costs nothing and spends nothing.
    const measureUrl = typeof req.body?.measureUrl === 'string' ? req.body.measureUrl : undefined;
    const free = dry || !!measureUrl;
    if (!free) await assertAllowance(req.user!, 'designs');
    // A probe exists to be read, so when it fails it says why rather than swallowing the reason.
    const result = await probeLogoComposite(doc, want, req.user!._id as Id, dry, measureUrl).catch((e: any) => {
      throw new DesignError(502, `Placing the logos failed: ${String(e?.message || e).slice(0, 400)}`);
    });
    res.json({ success: true, expected: free ? 0 : probeCost.logos(want.length), probe: result });
  } catch (error) {
    if (error instanceof DesignError || error instanceof AIError) return fail(res, error, 'Couldn\u2019t place the logos.');
    console.error('probe/logos', error);
    return res.status(500).json({ success: false, message: `Couldn\u2019t place the logos: ${String((error as any)?.message || error).slice(0, 400)}` });
  }
});

router.post('/tasks/:id/probe/text', isAuthenticated, canManageTasks, validateMongoId('id'), checkTaskOwnership, async (req: Request, res: Response) => {
  try {
    const task = await Task.findById(req.params.id);
    if (!task) throw new DesignError(404, 'Post not found');
    const { probeTextAccuracy, probeCost } = await import('../services/designProbe');
    const count = Math.max(1, Math.min(12, Number(req.body?.count) || 6));
    await assertAllowance(req.user!, 'designs');
    const result = await probeTextAccuracy(count, 1024, 1280, req.user!._id as Id).catch((e: any) => {
      throw new DesignError(502, `Drawing the probe posters failed: ${String(e?.message || e).slice(0, 400)}`);
    });
    res.json({ success: true, expected: probeCost.text(count), probe: result });
  } catch (error) {
    if (error instanceof DesignError || error instanceof AIError) return fail(res, error, 'Couldn\u2019t draw the probe posters.');
    console.error('probe/text', error);
    return res.status(500).json({ success: false, message: `Couldn\u2019t draw the probe posters: ${String((error as any)?.message || error).slice(0, 400)}` });
  }
});

router.get('/admin/status', isAuthenticated, isSystemAdmin, async (_req: Request, res: Response) => {
  try {
    const { getProviderKey } = await import('../services/llmService');
    const has = async (p: 'anthropic' | 'openai' | 'fal') => {
      try {
        return Boolean(await getProviderKey(p));
      } catch {
        return false;
      }
    };
    const [anthropic, openai, fal] = await Promise.all([has('anthropic'), has('openai'), has('fal')]);
    const [{ rendererStatus }, { cutoutAvailable }, { DESIGN_MODELS }, { FAL_MODELS }] = await Promise.all([
      import('../design/renderer'),
      import('../services/cutout'),
      import('../design/claude'),
      import('../services/falService')
    ]);
    const renderer = await rendererStatus();
    const problems: string[] = [];
    if (!fal) problems.push('No fal.ai key: posters can’t be designed or measured, so they fall back to plain layouts from the brief. Add the key in Settings › AI.');
    if (!anthropic) problems.push('No Anthropic (Claude) key: the poster’s words are read from the brief in code instead of written, and there is no review or described editing. Add the key in Settings › AI.');
    if (!renderer.ok) problems.push(`The poster renderer can’t start: ${renderer.error || 'unknown error'}`);
    res.json({
      success: true,
      ready: fal && renderer.ok,
      anthropic,
      openai,
      fal,
      renderer,
      cutouts: cutoutAvailable() ? 'server model' : fal ? 'BiRefNet on fal.ai' : false,
      models: {
        design: FAL_MODELS.seedreamEdit,
        type_measurement: FAL_MODELS.layerize,
        words: DESIGN_MODELS.quick,
        review: DESIGN_MODELS.critic,
        quick_edits: DESIGN_MODELS.quick
      },
      problems
    });
  } catch (error) {
    fail(res, error, 'Couldn’t check the poster engine.');
  }
});

export default router;
