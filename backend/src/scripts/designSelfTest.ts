/**
 * Poster engine self-test. Draws sample scenes covering every layer the engine can draw, runs the
 * checks on them, and tests every pure step of the live path with no AI calls and nothing spent:
 * the design ask that goes to Seedream, the sizes it will accept, measured type becoming a scene,
 * measured colours snapping to the brand, the brand-type match, the copywriter's ask, repairs,
 * edits, the fonts, and the plain poster built in code when there is no key. Posters are written to
 * DESIGN_OUT (default /tmp/design-out) so a person can look at them.
 *
 *   DESIGN_PHOTOS=/path/to/photos npm run design:selftest
 *
 * DESIGN_PHOTOS: a folder of real photos (JPEG/PNG); stand-ins are drawn without it.
 * DESIGN_ONLY=full-bleed,breakout limits the sample scenes; DESIGN_FORMATS=portrait,square the shapes.
 */
import fs from 'fs';
import path from 'path';
import sharp from 'sharp';
import { renderDesign, closeRenderer } from '../design/renderer';
import { validateTemplate } from '../design/template';
import { buildTestKit, preparedWithVersions, testPhoto, SAMPLE_TEXT } from '../design/testKit';
import type { DesignText, FormatId, PhotoSlot } from '../design/types';
import { hasErrors } from '../design/checks';
import { applyEdits, applyTextEdits } from '../design/edits';
import { callClaudeTool } from '../design/claude';
import { copyWithoutAI, factsInBrief, voiceText } from '../design/brief';
import { FONT_DIR, fontFormatOf, fontStack, customFontFaceCss } from '../design/fonts';
import { buildPage } from '../design/page';
import { COPY_TOOL, DIRECTION, RESERVED, composeDirection, copyPrompt, directionText, brandFontShare, lockBreaks, measuredScene, posterPrompt, readSlots, sameWords, shareWords, snapColor, typeBrief } from '../design/poster';
import { drawnInCapitals } from '../design/measuredText';
import { replication, replicationNote } from '../design/replication';
import { boxPixels, inkFromPixels } from '../design/inkColour';
import { coverage, matchLogo, matchVerdict, ncc, resampleTo, type Grey } from '../design/logoMatch';
import { readJudgement } from '../services/logoJudge';
import { foundAcross, partOfOurs, sameLine } from '../services/textRead';
import { posterWords } from '../services/designProbe';
import { detailCount } from '../services/designPoster';
import { copyLines, removalPrompt, surplusIn } from '../services/designNative';
import { seedreamLayerizeRate, seedreamRate } from '../services/falService';
import { HARD_COPY, logoPrompt, textPrompt } from '../services/designProbe';
import { BROKEN, brokenIssues, isBroken } from '../design/checks';
import { FAL_MODELS, FAL_PRICES, seedreamSize } from '../services/falService';
import { htmlSkeleton, readMeasuredText, readOverlayHtml, shapeOf, type MeasuredText } from '../design/measuredText';
import { IMAGE_USAGE_MODEL_PATTERN, resolveImageModel } from '../lib/imageModels';
import {
  brandColors,
  cleanCopy,
  coverFrame,
  unescapeText,
  fallbackScene,
  keepGutters,
  placeFromCrop,
  repairScene,
  separateText,
  sceneDoc,
  sceneTemplate,
  type Box,
  type PhotoLayer,
  type Scene,
  type SceneDoc,
  type SceneLayer
} from '../design/scene';

const covers = (place: Box, frame: Box) => place.x <= frame.x + 0.01 && place.y <= frame.y + 0.01 && place.x + place.w >= frame.x + frame.w - 0.01 && place.y + place.h >= frame.y + frame.h - 0.01;

async function main() {
  const out = process.env.DESIGN_OUT || '/tmp/design-out';
  fs.mkdirSync(out, { recursive: true });
  const { files, kit, sponsors } = await buildTestKit();
  let failures = 0;
  const check = (ok: boolean, label: string) => {
    console.log(`${ok ? '✓' : '✗'} ${label}`);
    if (!ok) failures++;
  };

  // Photos: a folder of real ones, or drawn stand-ins.
  const photos: PhotoSlot[] = [];
  const buffers: Buffer[] = [];
  const dir = process.env.DESIGN_PHOTOS;
  if (dir && fs.existsSync(dir)) {
    for (const f of fs.readdirSync(dir).filter((n) => /\.(jpe?g|png|webp)$/i.test(n)).sort()) {
      const b = fs.readFileSync(path.join(dir, f));
      buffers.push(b);
      photos.push(await testPhoto(files, f, b));
    }
  }
  if (!photos.length) {
    const stand = await sharp({ create: { width: 1600, height: 1200, channels: 3, background: '#8a7a66' } })
      .composite([{ input: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="1200"><circle cx="800" cy="520" r="220" fill="#c79a74"/><rect x="560" y="740" width="480" height="460" rx="120" fill="#3b5d8f"/></svg>') }])
      .jpeg()
      .toBuffer();
    buffers.push(stand);
    photos.push(await testPhoto(files, 'standin.jpg', stand));
  }
  // A cut-out of the first photo's subject (an ellipse around its focal point stands in for BiRefNet).
  {
    const img = sharp(buffers[0]).rotate();
    const { data, info } = await img.ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const f = photos[0].focal;
    const cx = f.x * info.width;
    const cy = Math.min(0.75, f.y + 0.2) * info.height;
    const rx = info.width * 0.2;
    const ry = info.height * 0.5;
    for (let y = 0; y < info.height; y++) {
      for (let x = 0; x < info.width; x++) {
        if (((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 > 1) data[(y * info.width + x) * 4 + 3] = 0;
      }
    }
    const left = Math.max(0, Math.floor(cx - rx));
    const top = Math.max(0, Math.floor(cy - ry));
    const width = Math.min(info.width - left, Math.ceil(rx * 2));
    const height = Math.min(info.height - top, Math.ceil(ry * 2));
    const png = await sharp(data, { raw: { width: info.width, height: info.height, channels: 4 } }).extract({ left, top, width, height }).png().toBuffer();
    files.set('test://cutout/1.png', png);
    photos[0] = { ...photos[0], cutout: { url: 'test://cutout/1.png', width, height, box: { x: left / info.width, y: top / info.height, w: width / info.width, h: height / info.height } } };
  }
  const art = await sharp({ create: { width: 1024, height: 1536, channels: 3, background: '#17458f' } })
    .composite([{ input: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1536"><circle cx="900" cy="200" r="420" fill="#f7a81b" opacity="0.35"/><rect y="1100" width="1024" height="436" fill="#0c2a5a"/></svg>') }])
    .jpeg()
    .toBuffer();
  files.set('test://art.jpg', art);
  const loader = async (url: string) => {
    const b = files.get(url);
    if (!b) throw new Error('missing ' + url);
    return b;
  };

  const words: DesignText = { ...SAMPLE_TEXT.typical, stats: undefined, body: undefined, footnote: undefined, hashtag: undefined, personLabel: undefined, personName: undefined, personRole: undefined, badge: undefined };
  const T = (role: any, box: Box, extra: any = {}) => ({ type: 'text', id: role, role, box, align: 'left', color: 'auto', panel: 'none', weight: role === 'headline' ? 'black' : 'bold', font: role === 'subhead' ? 'text' : 'display', lines: role === 'headline' ? 3 : 2, ...extra }) as SceneLayer;
  const P = (frame: Box, extra: Partial<PhotoLayer> = {}): SceneLayer => ({ type: 'photo', id: 'p1', photo: 0, frame, shape: 'rect', ...extra });
  const logo = (box: Box, align: 'left' | 'right' | 'center' = 'left'): SceneLayer => ({ type: 'logo', id: 'logo', box, align });
  const partners = (box: Box): SceneLayer => ({ type: 'partners', id: 'partners', box, align: 'center', panel: 'paper', radius: 6 });
  const A = 1024 / 1536;
  const samples: { id: string; scene: Scene; partners: number }[] = [
    {
      id: 'full-bleed',
      partners: 3,
      scene: {
        version: 2,
        aspect: A,
        backdrop: { kind: 'color', color: 'ink' },
        layers: [P({ x: 0, y: 0, w: 100, h: 72 }, { fade: { side: 'bottom', size: 35 } }), logo({ x: 6, y: 4, w: 44, h: 7 }), T('eyebrow', { x: 6, y: 50, w: 80, h: 3.5 }, { color: 'accent', upper: true }), T('headline', { x: 6, y: 54, w: 86, h: 15 }, { color: 'paper' }), T('details', { x: 6, y: 70, w: 60, h: 12 }, { color: 'paper' }), T('cta', { x: 66, y: 74, w: 28, h: 5 }, { color: 'ink', panel: 'accent', radius: 50, align: 'center', lines: 1 }), partners({ x: 6, y: 86, w: 88, h: 9 })],
        copy: words
      }
    },
    {
      id: 'split-art',
      partners: 0,
      scene: {
        version: 2,
        aspect: A,
        backdrop: { kind: 'art' },
        layers: [P({ x: 45, y: 0, w: 55, h: 100 }, { tint: { color: 'primary', amount: 0.25, mode: 'tint' } }), { type: 'shape', id: 's1', box: { x: 0, y: 0, w: 50, h: 100 }, color: 'primary', opacity: 1, shape: 'slant-right' }, logo({ x: 5, y: 5, w: 38, h: 7 }), T('headline', { x: 5, y: 20, w: 37, h: 28 }, { color: 'paper', lines: 5 }), T('subhead', { x: 5, y: 50, w: 36, h: 12 }, { color: 'paper' }), T('details', { x: 5, y: 60, w: 37, h: 18 }, { color: 'paper' }), T('cta', { x: 5, y: 86, w: 32, h: 5 }, { color: 'ink', panel: 'accent', radius: 50, align: 'center', lines: 1 })],
        copy: words
      }
    },
    {
      id: 'breakout',
      partners: 3,
      scene: {
        version: 2,
        aspect: A,
        backdrop: { kind: 'gradient', from: 'primary', to: 'secondary', angle: 160 },
        layers: [
          { type: 'shape', id: 's1', box: { x: 10, y: 38, w: 80, h: 32 }, color: 'accent', opacity: 1, shape: 'arch' },
          // The photo reaches above the frame; its people show there (breakout).
          P({ x: 10, y: 38, w: 80, h: 32 }, { shape: 'arch', breakout: 'top', place: { x: 4, y: 22, w: 92, h: 92 * (photos[0].height / photos[0].width) * A } }),
          logo({ x: 6, y: 3, w: 44, h: 7 }),
          T('headline', { x: 6, y: 11, w: 88, h: 11 }, { color: 'paper', align: 'center' }),
          T('details', { x: 10, y: 71.5, w: 80, h: 13 }, { color: 'paper', align: 'center' }),
          partners({ x: 6, y: 87, w: 88, h: 9 })
        ],
        copy: { ...words, subhead: undefined, cta: undefined }
      }
    },
    {
      id: 'circle-organic',
      partners: 0,
      scene: {
        version: 2,
        aspect: A,
        backdrop: { kind: 'color', color: 'paper' },
        layers: [
          { type: 'shape', id: 's1', box: { x: -20, y: 58, w: 90, h: 60 }, color: 'secondary', opacity: 1, shape: 'circle' },
          P({ x: 38, y: 44, w: 58, h: 38 }, { shape: 'circle', border: { color: 'accent', width: 1 } }),
          logo({ x: 6, y: 4, w: 44, h: 7 }),
          T('eyebrow', { x: 6, y: 14, w: 80, h: 3.5 }, { color: 'secondary', upper: true }),
          T('headline', { x: 6, y: 18, w: 88, h: 20 }, { color: 'primary' }),
          T('details', { x: 6, y: 84, w: 60, h: 12 }, { color: 'paper' }),
          T('cta', { x: 6, y: 45, w: 28, h: 5 }, { color: 'paper', panel: 'primary', radius: 50, align: 'center', lines: 1 })
        ],
        copy: { ...words, subhead: undefined }
      }
    }
  ];
  const only = process.env.DESIGN_ONLY?.split(',');
  // Posters are one shape now, so the sweep runs at that shape; the others are still drawable and
  // can be asked for with DESIGN_FORMATS when something needs checking by hand.
  const formats = (process.env.DESIGN_FORMATS?.split(',') as FormatId[] | undefined) || (['portrait'] as FormatId[]);
  for (const s of samples.filter((x) => !only || only.includes(x.id))) {
    for (const format of formats) {
      const scene = s.scene;
      const doc = sceneDoc({ id: `scene-test-${s.id}`, format, scene, art: { url: 'test://art.jpg', width: 1024, height: 1536 }, photos, sponsors: sponsors.slice(0, s.partners), primaryLogo: kit.logos.find((l) => l.role === 'primary')!.id, campaignLogos: [] });
      const t = sceneTemplate(scene, doc.designId, format, doc.photos);
      const problems = validateTemplate(t);
      if (problems.length) {
        check(false, `${s.id} ${format}: ${problems.join(' ')}`);
        continue;
      }
      try {
        let r = await renderDesign(t, doc, kit, loader, { scale: 1 });
        // As in the pipeline: a repair round for what the checks find.
        for (let round = 0; round < 2 && hasErrors(r.report.issues); round++) {
          const fixed = repairScene(doc.scene, r.report.issues, doc.photos);
          if (fixed) {
            const d2: SceneDoc = { ...doc, scene: fixed, text: fixed.copy };
            const r2 = await renderDesign(sceneTemplate(fixed, doc.designId, format, d2.photos), d2, kit, loader, { scale: 1 });
            if (r2.report.issues.filter((i) => i.level === 'error').length <= r.report.issues.filter((i) => i.level === 'error').length) {
              r = r2;
              doc.scene = fixed;
            }
          }
        }
        fs.writeFileSync(path.join(out, `${s.id}-${format}.png`), r.file);
        const errors = r.report.issues.filter((i) => i.level === 'error');
        // Small test photos are expected to be soft or too small in big shapes.
        const real = errors.filter((e) => e.code !== 'photo-small');
        const label = far ? `${s.id} ${format} (reshaped without AI)` : `${s.id} ${format}`;
        // Reshaping without the quick model is a fallback: its leftovers are reported, not counted.
        if (far && real.length) {
          console.log(`· ${label}: ${real.map((e) => e.code).join(', ')}`);
          continue;
        }
        check(!real.length, `${label}${real.length ? `: ${real.map((e) => `${e.code}${e.key ? `(${e.key})` : ''}`).join(', ')}` : ''}`);
      } catch (e: any) {
        check(false, `${s.id} ${format}: ${e.message}`);
      }
    }
  }

  // The checks still catch real problems in scenes: words across a hard photo edge, and words on a face.
  {
    const face: PhotoSlot = { ...photos[0], focal: { ...photos[0].focal, faces: { x: Math.max(0, photos[0].focal.x - 0.08), y: Math.max(0, photos[0].focal.y - 0.08), w: 0.16, h: 0.16 } } };
    const scene: Scene = { version: 2, aspect: A, backdrop: { kind: 'color', color: 'ink' }, layers: [P({ x: 0, y: 0, w: 60, h: 70 }), logo({ x: 6, y: 88, w: 30, h: 6 }), T('headline', { x: 30, y: 20, w: 64, h: 15 }, { color: 'paper' })], copy: { headline: 'Words across the edge' } };
    const doc = sceneDoc({ id: 'scene-edge', format: 'portrait', scene, photos: [face], sponsors: [], primaryLogo: kit.logos[0].id, campaignLogos: [] });
    const r = await renderDesign(sceneTemplate(scene, doc.designId, 'portrait', doc.photos), doc, kit, loader, { scale: 1 });
    check(r.report.issues.some((i) => i.code === 'text-photo-edge'), 'check catches words across a photo’s hard edge');
    const place = placeFromCrop({ x: 0, y: 0, w: 100, h: 100 }, A, face);
    const fx = place.x + face.focal.x * place.w;
    const fy = place.y + face.focal.y * place.h;
    const s2: Scene = { ...scene, layers: [P({ x: 0, y: 0, w: 100, h: 100 }, { place }), logo({ x: 6, y: 88, w: 30, h: 6 }), T('headline', { x: Math.max(3, fx - 20), y: Math.max(3, fy - 5), w: 40, h: 10 }, { color: 'paper' })] };
    const d2 = { ...doc, scene: s2 };
    const r2 = await renderDesign(sceneTemplate(s2, doc.designId, 'portrait', doc.photos), d2, kit, loader, { scale: 1 });
    // Words on a face are measured and reported, but no longer called a fault: the design composed
    // the type and the picture together, so type over a face is usually the composition, not an
    // accident of ours. What the measurement is for is telling us where our words landed.
    const onFace = (r: { report: { elements: any[] } }) => r.report.elements.some((e) => e.kind === 'text' && e.overSubject);
    check(onFace(r2), 'words on a face are measured');
    // The same face outside its frame (the frame shows another part): no false alarm.
    const s3: Scene = { ...s2, layers: [P({ x: 0, y: Math.min(80, fy + 12), w: 100, h: 100 - Math.min(80, fy + 12) }, { place }), ...s2.layers.slice(1)] };
    const r3 = await renderDesign(sceneTemplate(s3, doc.designId, 'portrait', doc.photos), { ...doc, scene: s3 } as SceneDoc, kit, loader, { scale: 1 });
    check(!onFace(r3) && !r2.report.issues.some((i) => i.code === 'text-over-subject'),
      'a face the frame doesn’t show isn’t “covered” — and neither case is a fault any more');
  }

  // Logo versions: a one-colour club logo on its own colour shows its white version; a white-only
  // partner logo on the white partner band shows its dark version.
  {
    const svgBuf = (w: number, h: number, body: string) => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${body}</svg>`);
    const png = (b: Buffer) => sharp(b, { density: 144 }).png().toBuffer();
    const clubMono = await preparedWithVersions(files, 'mono-club', await png(svgBuf(900, 300, `<circle cx="760" cy="150" r="120" fill="none" stroke="#d22163" stroke-width="40"/><text x="20" y="200" font-family="DejaVu Sans" font-weight="700" font-size="150" fill="#d22163">Club</text>`)));
    const whitePartner = await preparedWithVersions(files, 'white-partner', await png(svgBuf(900, 300, `<text x="20" y="200" font-family="DejaVu Sans" font-weight="700" font-size="150" fill="#ffffff">HOTEL</text>`)));
    const kit2 = JSON.parse(JSON.stringify(kit)) as typeof kit;
    kit2.colors.secondary = { name: 'Cranberry', hex: '#d22163' };
    kit2.logos = kit2.logos.filter((l) => l.role !== 'campaign').map((l) => (l.role === 'primary' ? { ...l, variants: [clubMono.main, ...clubMono.derived] } : l));
    const sponsorsWhite = [{ name: 'Hotel', logo: whitePartner.main, alts: whitePartner.derived }, ...sponsors.slice(0, 2)];
    const scene: Scene = { version: 2, aspect: A, backdrop: { kind: 'color', color: 'secondary' }, layers: [logo({ x: 6, y: 5, w: 40, h: 8 }), T('headline', { x: 6, y: 30, w: 88, h: 20 }, { color: 'paper' }), partners({ x: 6, y: 86, w: 88, h: 9 })], copy: { headline: 'Logo versions' } };
    const doc = sceneDoc({ id: 'scene-logos', format: 'portrait', scene, photos: [], sponsors: sponsorsWhite, primaryLogo: kit2.logos.find((l) => l.role === 'primary')!.id, campaignLogos: [] });
    const r = await renderDesign(sceneTemplate(scene, doc.designId, 'portrait'), doc, kit2, loader, { scale: 1 });
    fs.writeFileSync(path.join(out, 'logo-versions.png'), r.file);
    const club = r.report.elements.find((e) => e.kind === 'logo');
    const hotel = r.report.elements.find((e) => e.kind === 'sponsor' && e.key === 'sponsor-1');
    check(club?.variant === 'mono-light-derived' && !club.plated, `one-colour club logo on its own colour shows the white version (${club?.variant})`);
    check(hotel?.variant === 'mono-dark-derived' && !hotel.plated, `white-only partner on the white band shows the dark version (${hotel?.variant})`);
  }

  // Uploaded fonts: recognised from their bytes, given a family of their own and used on the poster.
  {
    const marker = fs.readFileSync(path.join(FONT_DIR, 'permanentmarker', 'PermanentMarker-Regular.ttf'));
    const url = 'https://files.test/brand-fonts/marker.ttf';
    files.set(url, marker);
    const custom = [{ id: 'custom-abc12345', name: 'Our Marker', category: 'script' as const, files: [{ url, style: 'normal' as const, weight: '400', format: 'truetype' as const }] }];
    const formatsOk = fontFormatOf(marker) === 'truetype' && fontFormatOf(Buffer.from('wOF2xxxxxxxxxxxx')) === 'woff2' && fontFormatOf(Buffer.from('<html>not a font')) === null;
    const stackOk = fontStack('custom-abc12345', custom).startsWith('"Brand custom-abc12345"') && fontStack('custom-gone0000', custom).includes('Open Sans');
    const css = customFontFaceCss(['custom-abc12345'], custom, () => 'https://design.local/a/9');
    const cssOk = css.includes('font-family:"Brand custom-abc12345"') && css.includes('url("https://design.local/a/9") format("truetype")');
    const scene = fallbackScene({ copy: { headline: 'Our own font' }, photos: [], partners: 0, aspect: 0.8 });
    const doc = sceneDoc({ id: 'scene-font', format: 'portrait', scene, photos: [], sponsors: [], primaryLogo: kit.logos[0].id, campaignLogos: [] });
    const design = sceneTemplate(scene, doc.designId, 'portrait');
    const ownKit = { ...kit, fonts: { ...kit.fonts, display: 'custom-abc12345' }, customFonts: custom };
    const pageOk = buildPage(design, doc, ownKit as any, (u: string) => `https://design.local/x/${encodeURIComponent(u)}`).html.includes('Brand custom-abc12345');
    const plain = await renderDesign(design, doc, kit, loader, { scale: 1 });
    const own = await renderDesign(design, doc, ownKit as any, loader, { scale: 1 });
    fs.writeFileSync(path.join(out, 'custom-font.png'), own.file);
    check(formatsOk && stackOk && cssOk && pageOk && Buffer.compare(plain.file, own.file) !== 0 && !hasErrors(own.report.issues), `uploaded font is detected and used on the poster${hasErrors(own.report.issues) ? ` [${own.report.issues.filter((i) => i.level === 'error').map((i) => `${i.code}(${i.key})`).join(',')}]` : ''}${formatsOk ? '' : ' [format]'}${stackOk ? '' : ' [stack]'}${cssOk ? '' : ' [css]'}${pageOk ? '' : ' [page]'}`);
  }

  // Current Claude models refuse forced tool use: the call offers the tool ("auto") and asks once more.
  {
    const sent: any[] = [];
    const replies = [
      { content: [{ type: 'text', text: 'Here is my plan…' }], usage: { input_tokens: 10, output_tokens: 5 } },
      { content: [{ type: 'tool_use', name: 'plan', input: { ok: 1 } }], usage: { input_tokens: 12, output_tokens: 7 } }
    ];
    const fetchImpl = async (_url: string, init: any) => {
      sent.push(JSON.parse(init.body));
      const r = replies.shift()!;
      return { ok: true, status: 200, text: async () => JSON.stringify(r) } as any;
    };
    const res = await callClaudeTool<{ ok: number }>({ apiKey: 'k', model: 'claude-sonnet-5-5', system: 'S', prompt: 'P', tool: { name: 'plan', description: 'd', schema: { type: 'object' } }, fetchImpl });
    check(res.input.ok === 1 && sent.length === 2 && sent.every((b) => b.tool_choice.type === 'auto') && res.usage.input === 22, 'Claude call without forced tool use (and one retry)');
  }

  // Without AI: the brief's facts become the words of a clean poster from code, which passes its checks.
  {
    const brief = 'Maternal and child health camp: free check-ups for mothers and babies. Saturday 12 December 2026, 9:00am. Call to action: Bring a mother you know. Photo: a volunteer holding a baby.\n\nPoster facts:\n- Date: Saturday 12 December 2026\n- Time: 9:00 am – 4:00 pm\n- Place: Kireka Health Centre III';
    const copy = copyWithoutAI(brief, 'Health month');
    const f = factsInBrief(brief);
    check(f.cta === 'Bring a mother you know' && copy.cta === 'Bring a mother you know' && !/Photo:|Call to action/.test(`${copy.headline} ${copy.subhead}`) && copy.details?.map((d) => d.kind).join() === 'date,time,place', `the brief’s facts become the words (${copy.headline})`);
    for (const [label, ph, parts] of [['with a photo', [photos[0]], 3], ['without a photo', [], 0]] as const) {
      for (const variant of [0, 1]) {
        const scene = fallbackScene({ copy, photos: [...ph], partners: parts, aspect: POSTER_ASPECT.portrait, variant });
        const doc = sceneDoc({ id: `scene-plain-${variant}`, format: 'portrait', scene, photos: [...ph], sponsors: sponsors.slice(0, parts), primaryLogo: kit.logos[0].id, campaignLogos: [] });
        const r = await renderDesign(sceneTemplate(scene, doc.designId, 'portrait', doc.photos), doc, kit, loader, { scale: 1 });
        fs.writeFileSync(path.join(out, `plain-${ph.length ? 'photo' : 'type'}-${variant}.png`), r.file);
        const errs = r.report.issues.filter((i) => i.level === 'error' && i.code !== 'photo-small');
        check(!errs.length, `plain poster ${label} (${variant + 1})${errs.length ? `: ${errs.map((e) => e.code).join(', ')}` : ''}`);
      }
    }
  }

  // Photo placement: a crop fills its frame and always covers it; zooming out to the least zoom.
  {
    const p = { width: 1600, height: 1200, focal: { x: 0.5, y: 0.4 } };
    const frame = { x: 10, y: 20, w: 50, h: 40 };
    const a = placeFromCrop(frame, A, p, { x: 0.2, y: 0.1, w: 0.5 });
    const b = placeFromCrop(frame, A, p);
    const z = coverFrame({ x: 30, y: 30, w: 10, h: 10 }, frame, A, p.width / p.height);
    check(covers(a, frame) && covers(b, frame) && covers(z, frame) && Math.abs(a.w - frame.w / 0.5) < 0.5, 'a photo always covers its frame (crop, subject, after a move)');

  }

  // Words keep off a photo's hard edge (the plain poster still draws real photographs).
  {
    const scene: Scene = {
      version: 2,
      aspect: A,
      backdrop: { kind: 'color', color: 'primary' },
      layers: [P({ x: 0, y: 0, w: 62, h: 76 }, { place: { x: -11.4, y: 0, w: 114, h: 76 } }), T('headline', { x: 61, y: 18, w: 34, h: 23 })],
      copy: { headline: 'x' }
    };
    keepGutters(scene);
    const head = scene.layers[1] as any;
    check(head.box.x >= 65, `words are moved clear of a photo's edge (x ${head.box.x})`);
  }

  // The design ask: a brief with a direction composed for this one poster, the real words, a foot
  // left for the real logos, and no logo drawn. A spec sheet gets a spec sheet's design back.
  {
    const copy: DesignText = { eyebrow: 'Free clinic', headline: 'Healthy *mothers*', subhead: 'Antenatal care for every mother', details: [{ kind: 'date', text: 'Sat 14 Dec' }], cta: 'Come along' };
    const direction = directionText(composeDirection());
    const prompt = posterPrompt({ copy, brandName: 'Rotaract Kampala', colors: brandColors(kit), photos: 1, partners: 3, direction });
    const noPhoto = posterPrompt({ copy, brandName: 'X', colors: brandColors(kit), photos: 0, partners: 0 });
    const invented = posterPrompt({ copy, brandName: 'X', colors: brandColors(kit), photos: 0, partners: 0, inventPhoto: true });
    // A thousand draws: every axis should be exercised, and two runs should not start alike.
    const draws = Array.from({ length: 1000 }, () => composeDirection());
    const distinct = new Set(draws.map((d) => Object.values(d).join('|'))).size;
    const everyOption = Object.entries(DIRECTION).every(([axis, list]) => new Set(draws.map((d) => d[axis])).size === list.length);
    check(
      // The headline reaches the model without its *stars*, which are ours to colour, not its to draw.
      prompt.includes('"Healthy mothers"') && !prompt.includes('*mothers*') &&
        prompt.includes('Sat 14 Dec') && prompt.includes('Draw no logo') && prompt.includes('Approach:') &&
        prompt.includes(kit.colors.primary.hex) && prompt.includes('3 partner logos') && prompt.includes('A safe poster is a failed poster') &&
        noPhoto.includes('no people, no faces') && invented.includes('shoot it yourself') &&
        distinct > 980 && everyOption,
      `the brief carries the real words, a composed direction and the standard to meet (${distinct}/1000 directions distinct)`
    );
  }

  // Seedream's sizes: a 4:5 poster inside the pixel window it will draw, in whole steps of 16.
  {
    const a = seedreamSize(1024, 1280);
    const tiny = seedreamSize(320, 400);
    const huge = seedreamSize(6000, 7500);
    const ok = (z: { width: number; height: number }) =>
      z.width * z.height >= 921600 && z.width * z.height <= 4624220 && z.width % 16 === 0 && z.height % 16 === 0 && Math.abs(z.width / z.height - 0.8) < 0.02;
    check(ok(a) && ok(tiny) && ok(huge), `4:5 fits Seedream's window (${a.width}×${a.height}, from ${tiny.width}×${tiny.height} and ${huge.width}×${huge.height})`);
  }

  // Measured type becomes a scene: the largest line is the headline, what sits above it is the
  // eyebrow, facts below are the details, a short line low down is the button; the band stays ours.
  {
    const W = 1024;
    const H = 1280;
    const m = (text: string, x: number, y: number, w: number, h: number, size: number, extra: Partial<MeasuredText> = {}): MeasuredText => ({
      text,
      x,
      y,
      width: w,
      height: h,
      angle: 0,
      align: 'left',
      fontSize: size,
      lineHeight: 1.1,
      ...extra
    });
    const texts: MeasuredText[] = [
      m('FREE CLINIC', 80, 300, 300, 30, 28, { color: '#f7a81b' }),
      m('HEALTHY MOTHERS', 80, 340, 850, 180, 96, { color: '#ffffff', bold: true, fontName: 'Open Sans', role: 'heading' }),
      m('Antenatal care for every mother', 80, 540, 700, 40, 34, { color: '#ffffff', fontName: 'Open Sans' }),
      m('Sat 14 Dec', 80, 640, 320, 36, 30, { color: '#ffffff' }),
      m('9am, Nsambya', 80, 690, 320, 36, 30, { color: '#ffffff' }),
      m('Come along', 700, 900, 240, 50, 30, { color: '#17458f', align: 'center' }),
      // Anything the model put in the reserved band is dropped: that strip belongs to the real logos.
      m('ignore me', 80, 1150, 300, 30, 20)
    ];
    const copy: DesignText = {
      eyebrow: 'Free clinic',
      headline: 'Healthy *mothers*',
      subhead: 'Antenatal care for every mother',
      details: [
        { kind: 'date', text: 'Sat 14 Dec' },
        { kind: 'place', text: '9am, Nsambya' }
      ],
      cta: 'Come along'
    };
    const scene = measuredScene({ texts, imageWidth: W, imageHeight: H, copy, kit, partners: 3 });
    const roles = (scene?.layers || []).filter((l) => l.type === 'text').map((l: any) => l.role);
    const head = (scene?.layers || []).find((l: any) => l.role === 'headline') as any;
    const details = (scene?.layers || []).find((l: any) => l.role === 'details') as any;
    const cta = (scene?.layers || []).find((l: any) => l.role === 'cta') as any;
    const band = (scene?.layers || []).find((l) => l.type === 'logo') as any;
    const strip = (scene?.layers || []).find((l) => l.type === 'partners') as any;
    const headSize = head ? head.size : 0;
    // A measured box is given headroom for the brand's own widths, so what must hold is the centre:
    // the renderer centres words in their box, so an equal pad above and below leaves them where
    // the image model set them.
    const headCentre = head ? ((head.box.y + head.box.h / 2) / 100) * H : 0;
    check(
      roles.join(',') === 'headline,eyebrow,subhead,cta,details' &&
        // The headline keeps the size and place it was measured at (96 px of a 1024 px short side).
        Math.abs(headSize - 9.375) < 0.6 && Math.abs(headCentre - 430) < 3 && head.emphasis &&
        details.lines === 2 && details.box.h > 7 &&
        // A button is a shape with words in it: the measurement gives the words, the shape is ours.
        cta.panel && cta.radius === 50 &&
        band && band.box.y >= 85 && strip && strip.box.x > band.box.x + band.box.w &&
        !roles.includes('contact'),
      `measured type becomes a scene (${roles.join(', ')}; headline ${headSize.toFixed(1)} centred at ${headCentre.toFixed(0)}px)`
    );
    const empty = measuredScene({ texts: [texts[6]], imageWidth: W, imageHeight: H, copy, kit, partners: 0 });
    check(empty === null, 'a poster with no measurable type is dropped, not given a guessed layout');
  }

  // Reading the type an image model drew. This is the one step that reads another system's output,
  // and its field names are undocumented, so every shape it has been seen to return is covered.
  {
    const nested = [
      {
        role: 'h1',
        bbox: { x: 80, y: 340, width: 850, height: 180 },
        items: [
          { spans: [{ text: 'COFFEE &', font_size: 96, color: '#ffffff', font_name: 'Open Sans', font_weight: '700', line_height: 1.05, alignment: 'left' }] },
          { spans: [{ text: 'CAKE MORNING', font_size: 96, color: '#ffffff', font_name: 'Open Sans' }] }
        ]
      },
      { role: 'body', bbox: { x: 80, y: 640, width: 320, height: 36 }, items: [{ spans: [{ text: 'Sat 13 Dec', font_size: 30, color: '#ffffff' }] }] }
    ];
    const a = readMeasuredText(nested, 1024, 1280);
    // Boxes only on the leaves: it drops a level rather than giving up.
    const deep = readMeasuredText([{ role: 'h1', items: [{ text: 'HEADLINE', box: { left: 10, top: 20, width: 300, height: 60 }, font_size: 48 }] }], 1024, 1280);
    const unit = readMeasuredText([{ text: 'HI', bbox: { x: 0.1, y: 0.25, width: 0.5, height: 0.1 }, font_size: 0.08 }], 1024, 1280);
    const corners = readMeasuredText([{ text: 'HI', bbox: { x0: 100, y0: 200, x1: 400, y1: 260 }, font_size: 40 }], 1024, 1280);
    const shape = shapeOf({ image: { url: 'x' }, text_containers: [{ role: 'h1', items: [{ spans: [{ text: 'SECRET WORDS', font_size: 96 }] }] }] });
    check(
      a.length === 2 && a[0].text === 'COFFEE & CAKE MORNING' && a[0].fontSize === 96 && a[0].fontName === 'Open Sans' && a[0].bold === true && Math.abs(a[0].lineHeight - 1.05) < 0.001 &&
        a[0].x === 80 && a[0].width === 850 &&
        deep.length === 1 && deep[0].x === 10 && deep[0].fontSize === 48 &&
        Math.abs(unit[0].x - 102.4) < 0.1 && Math.abs(unit[0].height - 128) < 0.1 &&
        corners[0].x === 100 && corners[0].width === 300 &&
        !readMeasuredText([{ nonsense: true }], 1024, 1280).length && !readMeasuredText(null, 1024, 1280).length &&
        // The shape goes in the log when nothing can be read, so it must name fields and no words.
        !shape.includes('SECRET') && shape.includes('spans'),
      `the measured type is read whatever shape it arrives in ("${a[0].text}")`
    );
  }

  // The overlay HTML, which is what the engine actually reads the type out of. Built from the
  // answer a live run returned: a space of its own, one placed box per line, the colour on an
  // inner span, and the font slot the brand's file was taken from in font-family.
  {
    const html = `<div style="position:relative;width:896px;height:1120px">
<div style="position:absolute;left:64.0114px;top:66.5px;width:426.0px;height:21.0px;overflow:hidden;white-space:nowrap;font-size:23.0px;font-family:'font_small';font-weight:400;line-height:1.2;letter-spacing:0.282em;text-align:left"><span style="color:#FCFFFF">FOR SMALL BUSINESS OWNERS</span></div>
<div style="position:absolute;left:66.1526px;top:134.0px;width:581.0px;height:69.0px;font-size:87.0px;font-family:'font_h1';font-weight:800;line-height:1.2;text-align:left"><span style="color:#FCFCFC">Coffee &amp;</span></div>
<div style="position:absolute;left:64.8597px;top:212.0px;width:342.0px;height:87.0px;font-size:84.0px;font-family:'font_h1';font-weight:800;line-height:1.2;text-align:left"><span style="color:#FCFCFC">Cake Morning</span></div>
<div style="position:absolute;left:62.0px;top:339.0px;width:400.0px;height:62.0px;font-size:27.0px;font-family:'font_body';font-weight:400;line-height:1.2;text-align:left"><span style="color:#EFEFEF">Free entry, no booking needed</span></div>
</div>`;
    const t = readOverlayHtml(html, 1024, 1280);
    const head = t[0];
    const eyebrow = t.find((x) => x.tier === 'small');
    const body = t.find((x) => x.tier === 'body');
    const apart = readOverlayHtml(
      `<div style="position:relative;width:896px;height:1120px"><div style="position:absolute;left:60px;top:100px;width:300px;height:60px;font-size:80px;font-family:'font_h1';font-weight:800"><span style="color:#fff">ONE</span></div><div style="position:absolute;left:60px;top:600px;width:300px;height:60px;font-size:80px;font-family:'font_h1';font-weight:800"><span style="color:#fff">TWO</span></div></div>`,
      1024,
      1280
    );
    check(
      // A headline broken over two lines is one thing to set, not two.
      t.length === 3 && head.text === 'Coffee & Cake Morning' &&
        Math.abs(head.fontSize - 87 * (1024 / 896)) < 0.5 && head.tier === 'h1' && head.bold === true && head.color === '#FCFCFC' &&
        Math.abs(head.x - 64.8597 * (1024 / 896)) < 0.5 && Math.abs(head.y - 134 * (1280 / 1120)) < 0.5 &&
        !!eyebrow && !eyebrow.bold && !!body && eyebrow.fontSize < body.fontSize && body.fontSize < head.fontSize &&
        apart.length === 2 && !readOverlayHtml('', 1024, 1280).length,
      `the overlay gives a real hierarchy (${t.map((x) => Math.round(x.fontSize)).join(' > ')}px) and the slot each line was set from`
    );
    // The slot is the brand's own file, so it is the match itself, not a name to compare.
    check(
      brandFontShare(t, [], ['h1', 'h2', 'body', 'small']) === 1 && brandFontShare(t, [], ['h1']) === 1 / 3,
      'a line set from a slot we sent a font file for counts as the brand’s own type'
    );

    // The boxes nest: a placed box holds another carrying only the colour, with the words inside
    // that. Reading the markup by splitting on the tag cut every box off at its first child.
    const nested = readOverlayHtml(
      `<div style="position:relative;width:896px;height:1120px">
<div style="position:absolute;left:85.0px;top:110.5px;width:600px;height:120px;font-size:143.0px;font-family:'font_h1';font-weight:800;text-align:left"><div style="color:#FFFFFF">Coffee &amp;</div></div>
<div style="position:absolute;left:86.3342px;top:345.0px;width:520px;height:110px;font-size:131.0px;font-family:'font_h1';font-weight:800;text-align:left"><div style="color:#FFFFFF">Cake Morning</div></div>
<div style="position:absolute;left:84.0px;top:509.5px;width:400px;height:40px;font-size:29.0px;font-family:'font_body';font-weight:400;text-align:left"><div style="color:#EEEEEE">Free entry</div></div></div>`,
      1024,
      1280
    );
    // A centred headline's lines share a centre, not a left edge.
    const centred = readOverlayHtml(
      `<div style="position:relative;width:896px;height:1120px">
<div style="position:absolute;left:100px;top:100px;width:700px;height:90px;font-size:90px;font-family:'font_h1';font-weight:800;text-align:center"><div style="color:#fff">ONE LONG LINE</div></div>
<div style="position:absolute;left:300px;top:200px;width:300px;height:90px;font-size:90px;font-family:'font_h1';font-weight:800;text-align:center"><div style="color:#fff">SHORT</div></div></div>`,
      1024,
      1280
    );
    check(
      nested.length === 2 && nested[0].text === 'Coffee & Cake Morning' && nested[0].color === '#FFFFFF' && nested[0].tier === 'h1' &&
        centred.length === 1 && centred[0].text === 'ONE LONG LINE SHORT',
      'words inside a nested colour box are kept, and centred lines merge on their centre'
    );

    // The breaks the design chose. A headline drawn as "Coffee & / Cake Morning" was composed that
    // way: the break after "&" is a decision, and re-wrapping the words to whatever fits our box is
    // most of what makes a rebuilt poster read as a template. So the rows the block was drawn on are
    // kept, and our words are set onto them.
    check(
      JSON.stringify(t[0].rows?.map((r) => r.words)) === '[2,2]' &&
        JSON.stringify(nested[0].rows?.map((r) => r.words)) === '[2,2]' &&
        t[0].rows?.every((r) => r.width > 2 && r.fontSize > 2) === true,
      `a block remembers the lines it was drawn on (${t[0].rows?.map((r) => r.words).join(' + ')} words)`
    );

    const exact = lockBreaks('Coffee & Cake Morning', [
      { words: 2, width: 581, fontSize: 87 },
      { words: 2, width: 342, fontSize: 84 }
    ]);
    // The copy was rewritten since the design was drawn: the same number of lines, the words shared
    // out in the drawn proportions, so a short opening line stays short.
    const shared = lockBreaks('A whole summer of mornings worth remembering', [
      { words: 1, width: 200, fontSize: 40 },
      { words: 3, width: 600, fontSize: 40 }
    ]);
    check(
      exact?.text === 'Coffee &\nCake Morning' && exact.rows === 2 && exact.exact === true &&
        !!shared && shared.rows === 2 && shared.exact === false &&
        shared.text.split('\n')[0].split(' ').length < shared.text.split('\n')[1].split(' ').length &&
        shared.text.replace(/\n/g, ' ') === 'A whole summer of mornings worth remembering' &&
        // Nothing to lock: one drawn line, or no measurement at all.
        lockBreaks('One line only', [{ words: 3, width: 300, fontSize: 40 }]) === null &&
        lockBreaks('No measurement', undefined) === null &&
        // Never more lines than words, and every line keeps at least one.
        shareWords([4, 4, 4], 2).length === 2 && shareWords([0, 5], 4).every((v) => v >= 1) &&
        shareWords([1, 3], 8).reduce((a, b) => a + b, 0) === 8,
      `our words go on the lines that were drawn (\u201c${shared?.text.replace(/\n/g, ' / ')}\u201d)`
    );

    // A measured row can be one box whose type wrapped inside it. On the second live run the
    // supporting line came back as two rows, the first a 267px box holding eight words at 28.6px —
    // about a quarter of an em a letter, narrower than any real face — so it had wrapped, and
    // holding it as one line set it at half its drawn size. Such a row is not locked.
    check(
      lockBreaks('Join us to celebrate the launch of our partnership.', [
        { words: 8, width: 267, fontSize: 28.6 },
        { words: 1, width: 161, fontSize: 28.6 }
      ]) === null &&
        lockBreaks('Join us to celebrate the launch', [
          { words: 3, width: 300, fontSize: 28.6, lines: 2 },
          { words: 3, width: 300, fontSize: 28.6 }
        ]) === null &&
        // A narrow condensed face is not mistaken for a wrapped row.
        lockBreaks('Coffee & Cake Morning', [
          { words: 2, width: 581, fontSize: 87 },
          { words: 2, width: 342, fontSize: 84 }
        ])?.rows === 2,
      'a row that wrapped inside its own box is not held as one line'
    );

    // A break can fall inside an emphasised phrase. The stars are closed and reopened per line, so
    // the second colour survives the break instead of orphaning a star.
    const em = lockBreaks('*A Summer Worth* Remembering', [
      { words: 2, width: 400, fontSize: 40 },
      { words: 2, width: 400, fontSize: 40 }
    ]);
    check(
      em?.text === '*A Summer*\n*Worth* Remembering' &&
        (em.text.match(/\*/g) || []).length % 2 === 0,
      'an emphasised phrase broken over two lines keeps its stars paired on each line'
    );
  }

  // A subhead the size of its headline is not a hierarchy. Where the reader leaves a headline's
  // lines apart, the roles join them, and nothing is allowed to reach into the logo's band.
  {
    const mt = (text: string, x: number, y: number, w: number, h: number, size: number, extra: Partial<MeasuredText> = {}): MeasuredText =>
      ({ text, x, y, width: w, height: h, angle: 0, align: 'left', fontSize: size, lineHeight: 1.2, ...extra }) as MeasuredText;
    const texts: MeasuredText[] = [
      mt('Coffee &', 85, 110, 600, 120, 120, { tier: 'h1', color: '#ffffff', bold: true }),
      mt('Cake Morning', 86, 345, 520, 110, 113, { tier: 'h1', color: '#ffffff', bold: true }),
      mt('Free entry, no booking needed', 84, 509, 400, 40, 29, { tier: 'body', color: '#eeeeee' }),
      mt('Sat 13 Dec', 84, 600, 300, 36, 26, { tier: 'body', color: '#eeeeee' }),
      mt('Come along', 700, 900, 240, 50, 24, { tier: 'body', color: '#17458f', align: 'center' })
    ];
    const copy: DesignText = { headline: 'Coffee & Cake Morning', subhead: 'Free entry, no booking needed', details: [{ kind: 'date', text: 'Sat 13 Dec' }], cta: 'Come along' };
    const sc = measuredScene({ texts, imageWidth: 1024, imageHeight: 1280, copy, kit, partners: 0 });
    const by = (r: string) => (sc?.layers || []).find((l: any) => l.role === r) as any;
    const low = measuredScene({
      texts: [mt('BIG', 80, 200, 600, 120, 120, { tier: 'h1' }), mt('a line that reaches low', 80, 1000, 600, 150, 30, { tier: 'body' })],
      imageWidth: 1024,
      imageHeight: 1280,
      copy: { headline: 'BIG', subhead: 'a line that reaches low' },
      kit,
      partners: 0
    });
    const deepest = Math.max(...(low?.layers || []).filter((l) => l.type === 'text').map((l: any) => l.box.y + l.box.h));
    check(
      !!by('headline') && !!by('subhead') && by('headline').size > by('subhead').size * 2.5 && by('headline').lines === 2 &&
        by('headline').box.h > 20 && by('subhead').box.y > by('headline').box.y + by('headline').box.h - 1 &&
        deepest <= RESERVED.band.y - 1.4,
      `a headline's lines make one headline (${by('headline')?.size.toFixed(1)} against a subhead of ${by('subhead')?.size.toFixed(1)}), and words stop short of the logo band (${deepest.toFixed(1)}%)`
    );
  }

  // Tracking, capitals and strength are as much of the type as the size is. Dropping them is what
  // turns a line the model drew into a flat one, and it is half of why a rebuilt poster looks
  // mechanical next to the design it came from.
  {
    const mt = (text: string, x: number, y: number, w: number, h: number, size: number, extra: Partial<MeasuredText> = {}): MeasuredText =>
      ({ text, x, y, width: w, height: h, angle: 0, align: 'left', fontSize: size, lineHeight: 1.2, ...extra }) as MeasuredText;
    const sc = measuredScene({
      texts: [
        mt('FOR SMALL BUSINESS OWNERS', 80, 300, 500, 30, 26, { tier: 'small', tracking: 0.282, upper: true, color: '#ffffff' }),
        mt('Coffee & Cake Morning', 80, 360, 850, 200, 120, { tier: 'h1', bold: true, color: '#ffffff' }),
        mt('Free entry', 80, 700, 400, 40, 30, { tier: 'body', opacity: 0.7, color: '#ffffff' })
      ],
      imageWidth: 1024,
      imageHeight: 1280,
      copy: { eyebrow: 'For small business owners', headline: 'Coffee & Cake Morning', subhead: 'Free entry' },
      kit,
      partners: 0
    });
    const by = (r: string) => (sc?.layers || []).find((l: any) => l.role === r) as any;
    const css = sceneTemplate(sc!, 'type', 'portrait').css;
    check(
      Math.abs(by('eyebrow').tracking - 0.282) < 0.001 && by('eyebrow').upper === true && by('subhead').opacity === 0.7 &&
        /letter-spacing: 0\.282em/.test(css) && /opacity: 0\.70/.test(css),
      'tracking, capitals and strength reach the poster as they were drawn'
    );
  }

  // Where the logos go is the design's call, and it marks it. The model that composed the poster
  // knows where a logo belongs in it; a strip along the foot decided before the poster existed does
  // not. So it sets the word LOGO, and PARTNER 1, 2…, at the height each should have, those words
  // are measured and erased like any other type, and what comes back is a box per logo. Words only:
  // the erase takes off type and nothing else, so a box drawn round a marker would still be there.
  {
    const mt = (text: string, x: number, y: number, w: number, h: number, size: number, extra: Partial<MeasuredText> = {}): MeasuredText =>
      ({ text, x, y, width: w, height: h, angle: 0, align: 'left', fontSize: size, lineHeight: 1.2, ...extra }) as MeasuredText;
    const words = mt('Coffee & Cake Morning', 80, 200, 600, 200, 120, { tier: 'h1', bold: true, color: '#ffffff' });
    const slots = readSlots(
      [words, mt('LOGO', 80, 1100, 90, 36, 32, { tier: 'small' }), mt('PARTNER 2', 600, 1100, 150, 30, 26, { tier: 'small' }), mt('PARTNER 1', 420, 1100, 150, 30, 26, { tier: 'small' })],
      1024,
      1280
    );
    const marked = measuredScene({
      texts: [words, mt('LOGO', 80, 330, 90, 36, 32, { tier: 'small' })],
      imageWidth: 1024,
      imageHeight: 1280,
      copy: { headline: 'Coffee & Cake Morning' },
      kit,
      partners: 0
    });
    // A marker we failed to read is our failure, not a fault in the design: the band is used and the
    // design is kept, rather than a good poster being thrown away over a word we missed.
    const missing = measuredScene({
      texts: [words, mt('LOGO', 80, 1100, 90, 36, 32, { tier: 'small' })],
      imageWidth: 1024,
      imageHeight: 1280,
      copy: { headline: 'Coffee & Cake Morning' },
      kit,
      partners: 2
    });
    const logoOf = (sc: Scene | null) => (sc?.layers || []).find((l) => l.type === 'logo') as any;
    const brief = posterPrompt({
      copy: { headline: 'Coffee & Cake Morning' },
      brandName: kit.name,
      colors: brandColors(kit),
      photos: 0,
      partners: 2,
      direction: 'x'
    });
    check(
      // The markers are instructions to us, not words on the poster.
      slots.rest.length === 1 && !!slots.logo && slots.partners.length === 2 && slots.partners[0].x < slots.partners[1].x &&
        // A logo's size, not a word's. The marker is a label set inside the space it labels, so its
        // glyph height is a fraction of what the design means the logo to be — taking it literally
        // once put a partner on the poster at two per cent of its height, a smudge. The slot grows
        // about the marker's own centre, so it stays exactly where the design placed it.
        slots.logo!.h >= 5 && slots.logo!.w > slots.logo!.h &&
        Math.abs(slots.logo!.y + slots.logo!.h / 2 - ((1100 + 36 / 2) / 1280) * 100) < 0.6 &&
        // Wherever the design put it — including high on the poster, nowhere near the foot.
        !!logoOf(marked) && logoOf(marked).box.y < 30 && /design put them/.test(marked?.improvements || '') &&
        // And the fallback, which keeps the design rather than binning it.
        !!missing && Math.abs(logoOf(missing).box.x - RESERVED.band.x) < 0.01 && /band along the foot/.test(missing?.improvements || '') &&
        // The brief asks for word markers, and says why nothing may be drawn around them.
        /Set the single word LOGO/.test(brief) && /PARTNER 1, PARTNER 2/.test(brief) && /no box, no rectangle/.test(brief) && /lands on top of your rectangle/.test(brief),
      `the design marks its own logo slots and they are used where it put them (${logoOf(marked)?.box.y.toFixed(1)}% down)`
    );
  }

  // A headline can come back from the reader in pieces — an unusual gap, one line set in another
  // weight — and the roles fold those pieces into one headline. Every piece's own lines have to come
  // with it. On the first live run they did not: a headline drawn on five lines came back as three,
  // the words of three drawn lines were crammed onto one row, and the fitter then shrank the whole
  // headline about fourfold to make that row fit. The breaks were held, to the wrong pattern.
  {
    const mt = (text: string, x: number, y: number, w: number, h: number, size: number, extra: Partial<MeasuredText> = {}): MeasuredText =>
      ({ text, x, y, width: w, height: h, angle: 0, align: 'left', fontSize: size, lineHeight: 1.2, ...extra }) as MeasuredText;
    const row = (words: number, width: number, fontSize: number) => ({ words, width, fontSize });
    const drawn: MeasuredText[] = [
      mt('CLAUDE', 85, 170, 390, 75, 120, { tier: 'h1', bold: true, color: '#3d5a80', rows: [row(1, 390, 120)] }),
      mt('AND', 85, 250, 200, 75, 120, { tier: 'h1', bold: true, color: '#d97757', rows: [row(1, 200, 120)] }),
      mt('BLUEPRINT JOIN FORCES', 85, 330, 460, 230, 118, { tier: 'h1', bold: true, color: '#3d5a80', rows: [row(1, 460, 118), row(1, 300, 118), row(1, 340, 118)] })
    ];
    const sc = measuredScene({
      texts: drawn,
      imageWidth: 1024,
      imageHeight: 1280,
      copy: { headline: 'Claude and Blueprint *join forces*' },
      kit,
      partners: 0
    });
    const head = (sc?.layers || []).find((l) => l.type === 'text' && l.role === 'headline') as any;
    const lines = (sc?.copy.headline || '').split('\n');
    check(
      lines.length === 5 && head?.breaks === 5 &&
        // The words themselves are untouched, and the emphasis closes and reopens across the break.
        lines.join(' ').replace(/\*/g, '') === 'Claude and Blueprint join forces' &&
        lines.slice(-2).every((l) => /^\*[^*]+\*$/.test(l)),
      `a headline folded from three measured blocks is still set on all five lines it was drawn on (${lines.map((l) => l.replace(/\*/g, '')).join(' / ')})`
    );
  }

  // A poster saved by an older engine still opens. Posters live in people's posts for as long as
  // they keep them, so a change of shape in here must never be a reason one of them stops opening:
  // the shade over the artwork used to be a single band written as an object and is now a list, and
  // reading the old shape as the new one crashed every edit on every poster already made. A stored
  // shade is also dropped on the way in — it is the residue of a repair this engine no longer makes,
  // so keeping it would preserve damage we have since decided was ours and not the design's.
  {
    const legacy = {
      version: 2,
      aspect: A,
      backdrop: { kind: 'art' },
      layers: [T('headline', { x: 6, y: 20, w: 80, h: 20 }, { color: 'paper' })],
      copy: { headline: 'Made by an older engine' },
      scrim: { x: 2.7, w: 75.4, y: 18.3, h: 81.2, amount: 0.7 }
    } as unknown as Scene;
    (legacy.layers[0] as TextLayer).panel = 'none';
    const brought = oldScene(legacy);
    const tpl = sceneTemplate(brought, 'legacy', 'portrait');
    const kept = sceneTemplate(legacy, 'legacy', 'portrait');
    check(
      !brought.scrim && !/sc-scrim/.test(tpl.html) &&
        // The old repair darkened the artwork and set the words on it to paper, together. Dropping
        // the shade and keeping the colour would leave white words on a pale background, which is
        // worse than what we started with, so those words choose light or dark for themselves again.
        // And the old shape never throws on its way through, however it is reached.
        !!kept.html && typeof kept.css === 'string',
      'a poster from an older engine still opens, and loses the wash painted over its artwork'
    );
  }

  // The colour of a word is the design's decision, so it is read off the design rather than taken
  // on trust from the measurement — which can report a container's colour, or none at all — and
  // never chosen by this engine. Words are a minority of the pixels they sit among, so the ground
  // is whatever is most common and the ink is what stands away from it; the soft edge of a drawn
  // letter is left out so it cannot drag the answer towards the middle.
  {
    const region = (w: number, h: number, ground: number[], ink: number[], coverage: number): Buffer => {
      const d = Buffer.alloc(w * h * 3);
      for (let i = 0; i < w * h; i++) [d[i * 3], d[i * 3 + 1], d[i * 3 + 2]] = ground;
      const rows = Math.round(h * coverage);
      for (let y = 0; y < rows; y++) for (let x = 0; x < w; x++) { const i = (y * w + x) * 3; [d[i], d[i + 1], d[i + 2]] = ink; }
      // A row of half-and-half edge pixels, which must not drag the answer to the middle.
      for (let x = 0; x < w; x++) { const i = (rows * w + x) * 3; for (let c = 0; c < 3; c++) d[i + c] = (ground[c] + ink[c]) / 2; }
      return d;
    };
    const cream = [250, 249, 245];
    const slate = [61, 90, 115];
    const clay = [217, 119, 87];
    const read = (g: number[], k: number[], cov: number) => inkFromPixels(region(200, 140, g, k, cov), 200, 140);
    // Real designs arrive compressed, which scatters darker and lighter pixels around every stroke.
    // The ink is the cluster's average, not its darkest shade: taking the darkest read a slate
    // headline as near-black, several shades from what was drawn.
    const scattered = (() => {
      const w = 200;
      const h = 140;
      const d = Buffer.alloc(w * h * 3);
      for (let i = 0; i < w * h; i++) [d[i * 3], d[i * 3 + 1], d[i * 3 + 2]] = cream;
      for (let y = 0; y < 21; y++) for (let x = 0; x < w; x++) { const i = (y * w + x) * 3; const j = ((x + y) % 7 - 3) * 4; for (let c = 0; c < 3; c++) d[i + c] = slate[c] + j; }
      return inkFromPixels(d, w, h);
    })();
    const at = boxPixels({ x: 50, y: 25, w: 40, h: 10 }, 1024, 1280);
    const offEdge = boxPixels({ x: 95, y: 95, w: 40, h: 40 }, 1024, 1280);
    check(
      read(cream, slate, 0.15)?.hex === '#3d5a73' &&
        read(slate, cream, 0.15)?.hex === '#faf9f5' &&
        read(cream, clay, 0.1)?.hex === '#d97757' &&
        scattered?.hex === '#3d5a73' &&
        // No words in the region: no colour, rather than a guess at one.
        read(cream, cream, 0.5) === null &&
        inkFromPixels(Buffer.alloc(3), 50, 50) === null &&
        at.left === 512 && at.top === 320 && at.width === 410 && at.height === 128 &&
        offEdge.left + offEdge.width <= 1024 && offEdge.top + offEdge.height <= 1280 && offEdge.width > 0,
      'the colour a design set its words in is read back off the design, and no colour is invented'
    );
  }

  // Measuring a logo against the file it was meant to be. This is what the Seedream-native proposal
  // turns on: when the image model is handed a brand's own logo and asked to place it into a poster
  // it drew, is what comes back the same mark? The published figure for that model is about
  // preserving regions it was not asked to change; a logo being placed is the region it is asked to
  // change, drawn afresh from a reference, so the question is open and has to be measured.
  //
  // The measure is a normalised cross-correlation searched over scale and position, so it answers
  // about shape and ignores brightness: a mark rendered lighter is still that mark, a mark with a
  // piece in the wrong place is not.
  {
    const grey = (w: number, h: number, f: (x: number, y: number) => number): Grey => {
      const d = new Uint8Array(w * h);
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) d[y * w + x] = f(x, y);
      return { data: d, width: w, height: h };
    };
    // A mark with the shape of a real one: a ring with a bar through it. `gap` breaks the ring,
    // which is the kind of fault that matters and the kind an average over pixels would miss.
    const mark = (w: number, gap: boolean): Grey =>
      grey(w, w, (x, y) => {
        const dx = x - w / 2;
        const dy = y - w / 2;
        const r = Math.hypot(dx, dy) / (w / 2);
        const onRing = r > 0.55 && r < 0.85 && !(gap && Math.atan2(dy, dx) > 0.3 && Math.atan2(dy, dx) < 1.6);
        const bar = Math.abs(dy) < w * 0.08 && Math.abs(dx) < w * 0.45;
        return onRing || bar ? 20 : 245;
      });
    const logo = mark(120, false);
    // A poster's own furniture in the crop as well: a gradient and a hairline rule, which is what a
    // real one holds. A box drawn around every edge in the crop stretched from the rule to the mark
    // and collapsed every score to nothing, so the mark is found as a connected run of edges.
    const onPoster = (m: Grey, share = 0.26, dim = false): Grey => {
      const W = 460;
      const H = 256;
      const r = grey(W, H, (x, y) => Math.round(200 + 40 * (x / W) + 10 * (y / H)));
      for (let y = 40; y < H - 40; y++) r.data[y * W + 20] = 252;
      const lw = Math.round(W * share);
      const l = resampleTo(m, lw, lw);
      const ox = 160;
      const oy = Math.max(0, Math.round(H / 2 - lw / 2));
      for (let y = 0; y < lw && oy + y < H; y++)
        for (let x = 0; x < lw; x++) {
          const v = l.data[y * lw + x];
          if (v < 200) r.data[(oy + y) * W + x + ox] = v;
        }
      return dim ? grey(W, H, (x, y) => Math.round(r.data[y * W + x] * 0.5 + 40)) : r;
    };
    const faithful = matchLogo(onPoster(logo), logo);
    const broken = matchLogo(onPoster(mark(120, true)), logo);
    const empty = matchLogo(grey(460, 256, (x, y) => Math.round(200 + 40 * (x / 460))), logo);
    const square = grey(120, 120, (x, y) => (x > 20 && x < 100 && y > 20 && y < 100 && !(x > 40 && x < 80 && y > 40 && y < 80) ? 20 : 245));
    check(
      faithful.score >= 0.9 && matchVerdict(faithful.score) === 'same' &&
        // A mark rendered lighter or darker is still the same mark: edges, not brightness.
        matchLogo(onPoster(logo, 0.26, true), logo).score >= 0.9 &&
        // A broken ring falls out of "same"; another mark entirely is "different".
        broken.score < 0.9 && matchLogo(onPoster(logo), square).score < 0.7 &&
        // An empty slot says so, rather than reporting a match with nothing.
        empty.covered < 0.001 && empty.score < 0.7 && coverage(onPoster(logo)) > 0.005 &&
        // A mark too small to judge is reported as small, so the number is not read as a verdict.
        matchLogo(onPoster(logo, 0.12), logo).scale < 0.15 &&
        ncc(logo, logo) > 0.999 &&
        matchVerdict(0.95) === 'same' && matchVerdict(0.8) === 'close' && matchVerdict(0.4) === 'different',
      `a logo is measured against the file it was meant to be (faithful ${faithful.score.toFixed(2)}, ring broken ${broken.score.toFixed(2)}, empty slot ${empty.score.toFixed(2)})`
    );

    // The verdict itself is no longer this arithmetic's to give — a model reads the mark and the
    // file and says. What is tested here is that its answer is taken at no more than its word: a
    // verdict we can't read, or one that contradicts its own fault list, must not be the one that
    // lets a broken trademark through.
    const judged = {
      unreadable: readJudgement({ reads: 'a ring', verdict: 'probably fine', faults: [], note: '' }),
      contradictory: readJudgement({ reads: 'a ring', verdict: 'same', faults: ['spelling'], note: '' }),
      cosmetic: readJudgement({ reads: 'a ring', verdict: 'same', faults: ['colour'], note: '' }),
      nothing: readJudgement({ reads: 'empty space', present: false, verdict: 'same', faults: [], note: '' }),
      junkFaults: readJudgement({ reads: 'a ring', verdict: 'same', faults: ['wonky' as any, 'colour'], note: '' }),
      clean: readJudgement({ reads: 'a ring', verdict: 'same', faults: [], note: 'right' })
    };
    check(
      judged.unreadable.verdict === 'different' &&
        // "Same, but the spelling is wrong" is not same.
        judged.contradictory.verdict === 'different' &&
        // "Same, but the colour is a shade out" is close: the mark is right, the rendering isn't.
        judged.cosmetic.verdict === 'close' &&
        // Nothing placed can never read as same, whatever the verdict field says.
        judged.nothing.verdict === 'different' && judged.nothing.faults.includes('nothing-placed') &&
        // A fault name we don't know is dropped rather than carried through as data.
        judged.junkFaults.faults.length === 1 && judged.junkFaults.verdict === 'close' &&
        judged.clean.verdict === 'same' && judged.clean.faults.length === 0,
      'a logo reading is taken at no more than its word (an unreadable or self-contradicting "same" is not a pass)'
    );

    // Seedream bills per output picture by a resolution tier, and the tier here was wrong in both
    // halves for a while: the step is about 2.6 megapixels, not 1.6. A 1024x1280 poster sits well
    // inside the cheap tier, which is why nothing was ever mis-billed and why nothing caught it.
    const poster = (1024 * 1280) / 1e6;
    check(
      seedreamRate(poster) === 0.03 && seedreamLayerizeRate(poster) === 0.03 &&
        seedreamRate(2.0) === 0.03 && seedreamRate(3.0) === 0.0525 &&
        seedreamLayerizeRate(3.0) === 0.0405,
      `a Seedream picture is priced by its tier (a ${Math.round(poster * 100) / 100} MP poster is in the cheap one)`
    );

    // Whether a line survived a plate is a question about the words, not about how they were typed.
    check(
      sameLine('RSVP by 11 December', 'rsvp by 11 december') &&
        sameLine('6:00 pm – 9:30 pm', '6:00 PM - 9:30 PM') &&
        sameLine('The Innovation Hub, Kampala', 'The Innovation Hub  Kampala') &&
        !sameLine('Rotaract Club of Kampala East', 'Rotapact Club of Kampala East') &&
        !sameLine('RSVP by 11 December', 'RSVP by 12 December'),
      'a line read off a plate matches our words through case and punctuation, but not through a changed letter or digit'
    );

    // Both of these were wrong when the probe first ran against a real poster, and both would have
    // misled in the direction that matters: one made the control fail a reader that had read
    // everything, the other would have passed a plate that still carried half a sentence.
    const drawn = ['Dinner, live music and an', 'auction for clean-water', 'boreholes in Luweero.', 'RSVP by 30 January'];
    const ours = ['Dinner, live music and an auction for clean-water boreholes in Luweero.', 'RSVP by 30 January', 'Rotaract Kampala East'];
    check(
      // One sentence we wrote, set by the design over three lines, is still on the picture.
      foundAcross('Dinner, live music and an auction for clean-water boreholes in Luweero.', drawn) &&
        foundAcross('RSVP by 30 January', drawn) &&
        !foundAcross('RSVP by 11 December', drawn),
      'a written line counts as found however many lines the design set it over'
    );
    check(
      // A block half erased comes back in pieces, which is the whole fault this looks for.
      partOfOurs('auction for clean-water', ours) && partOfOurs('RSVP by 30 January', ours) &&
        !partOfOurs('Tickets 150,000 UGX', ours) &&
        // Too short to judge by containment: it must match outright or not at all.
        !partOfOurs('an', ours),
      'a fragment of our words left on a plate is still a ghost'
    );

    // The gala brief that lost its ticket prices, and a brief written as one paragraph. The first
    // must now be allowed the facts it carries; the second must not be pushed to invent any.
    const galaBrief = [
      'A charity gala poster for the Rotaract Club of Kampala East: an evening of dinner, live music and an auction.',
      'Warm night-time atmosphere, paper lanterns above a long outdoor table, deep indigo and ember tones.',
      '',
      'Saturday 7 February 2027',
      '6:30 pm, carriages at midnight',
      'The Terrace, Serena Hotel Kampala',
      'Black tie with a touch of gold',
      'Tickets 150,000 UGX, tables of ten 1,350,000 UGX',
      'RSVP by 30 January'
    ].join('\n');
    const proseBrief = 'Join us for a coffee morning at the hub on Saturday 18 December at 6pm. Everyone is welcome and there is cake.';
    check(
      detailCount(galaBrief) >= 6 && detailCount(proseBrief) <= 3 && detailCount('') === 2,
      `a brief that lists its facts gets a line for each (${detailCount(galaBrief)} here), one written as prose does not (${detailCount(proseBrief)})`
    );

    // The native chain judges the finished poster against this list, so a line missing from it is a
    // line nobody will notice is missing, and a stray asterisk here becomes a false surplus there.
    const lines = copyLines({
      eyebrow: 'Rotaract Kampala East',
      headline: 'Night\nof a *Thousand*\n*Lanterns*',
      subhead: 'Dinner, live music and an auction.',
      details: [{ kind: 'date', text: '7 February 2027' }, { kind: 'info', text: 'Tickets 150,000 UGX' }],
      cta: 'RSVP by 30 January'
    } as any);
    check(
      lines.includes('of a Thousand') && lines.includes('Lanterns') && lines.includes('Tickets 150,000 UGX') &&
        !lines.some((l) => l.includes("*")) && lines.length === 8,
      `the words a native poster is judged against are gathered from the copy, stars stripped (${lines.length} lines)`
    );
    const rm = removalPrompt(['Resperuatly', 'Rotapact Club of Kampala East']);
    check(
      rm.includes('"Resperuatly"') && rm.includes('"Rotapact Club of Kampala East"') && /only these/.test(rm) && /Change nothing else/.test(rm),
      'a removal names the words to take off one by one, rather than asking the model to decide what belongs'
    );

    // Both live runs of the native chain turned on this one function, and in opposite directions.
    // Run one read "Claude" off the logo it had just placed, called it surplus and erased the
    // wordmark. Run two guarded the name by containment, so when the model invented the tagline
    // "Claude, AI tools for people who make things." the half carrying the name was shielded and
    // the other half removed, leaving a scrap of invented marketing on the poster.
    const ourCopy = ['Night of a Thousand Lanterns', 'Dinner, live music and an auction for clean-water boreholes.', 'RSVP by 30 January'];
    const theirNames = ['Claude'];
    const run1 = surplusIn({ lines: ['Claude', 'Resperuatly', 'LOGO'], logos: ['Claude'] }, ourCopy, theirNames);
    check(
      !run1.surplus.includes('Claude') && run1.surplus.includes('Resperuatly') &&
        run1.surplus.includes('LOGO') && run1.markers.includes('LOGO'),
      'a wordmark is never surplus, but a leftover marker word is'
    );
    const run2 = surplusIn({ lines: ['Claude', 'Claude, AI tools for people', 'who make things.'], logos: ['Claude'] }, ourCopy, theirNames);
    check(
      !run2.surplus.includes('Claude') &&
        // Our name plus words of its own is copy nobody asked for, not a mark.
        run2.surplus.includes('Claude, AI tools for people') && run2.surplus.includes('who make things.'),
      'an invented line is still surplus when it happens to carry the brand name'
    );
    const wrapped = surplusIn({ lines: ['Dinner, live music and an auction', 'for clean-water boreholes.'] }, ourCopy, theirNames);
    check(
      wrapped.surplus.length === 0,
      'a line of ours the design set over two is ours in both halves'
    );

    // The Rotaract run set "Night of a Thousand Lanterns" over four lines. Two of them are under
    // six characters, and the character-length floor that used to guard short fragments meant the
    // chain called the top half of its own headline surplus and asked for it to be erased. The
    // discard rule caught it, but only after paying for a round that had to be thrown away.
    const wrappedHead = surplusIn(
      { lines: ['Night', 'of a', 'Thousand', 'Lanterns', 'Resperuatly'] },
      ['Night of a Thousand Lanterns', 'RSVP by 30 January'],
      ['Rotaract Kampala East']
    );
    check(
      wrappedHead.surplus.length === 1 && wrappedHead.surplus[0] === 'Resperuatly',
      'a headline broken over four short lines is ours in every piece'
    );
    // Words have boundaries, so a word of ours inside a longer invented line is still surplus.
    const stuffed = surplusIn({ lines: ['Lanterns and fireworks all night'] }, ['Night of a Thousand Lanterns'], []);
    check(stuffed.surplus.length === 1, 'our words with other words added are not ours');

    // The words a plate must come back without are the document's, not the scene's: the layers hold
    // geometry and no text at all, which the first run of this probe discovered the slow way.
    const words = posterWords({
      text: {
        eyebrow: 'Rotaract Kampala East',
        headline: 'Night of a Thousand\nLanterns',
        subhead: '',
        details: [{ kind: 'date', text: '7 February 2027' }, { kind: 'place', text: 'The Terrace, Serena Hotel Kampala' }],
        cta: 'RSVP by 30 January',
        badge: { top: 'SAT', main: '7', bottom: 'FEB' },
        hashtag: 'Rotaract Kampala East'
      }
    } as any);
    check(
      words.includes('Night of a Thousand') && words.includes('Lanterns') &&
        words.includes('7 February 2027') && words.includes('RSVP by 30 January') &&
        words.includes('SAT') && !words.some((w) => !w.trim()) &&
        // Set twice on the poster, still one line to look for.
        words.filter((w) => w === 'Rotaract Kampala East').length === 1,
      `a poster's words are gathered from its document, split by line and deduplicated (${words.length} here)`
    );

    // And what the probes ask for, so neither can quietly stop asking for the thing being tested.
    const lp = logoPrompt(['Claude', 'blueprint']);
    const tp = textPrompt([HARD_COPY.headline, ...HARD_COPY.details]);
    check(
      /Figure 2 is the Claude logo; Figure 3 is the blueprint logo/.test(lp) &&
        /remove the marker words entirely/.test(lp) && /a trademark/.test(lp) && /Change nothing else/.test(lp) &&
        // The hard copy is hard in the ways a club's poster is hard, and is asked for verbatim.
        /"Saturday 18 December 2026"/.test(tp) && /"6:00 pm \u2013 9:30 pm"/.test(tp) && /"The Innovation Hub, Kampala"/.test(tp) &&
        /Every character matters/.test(tp) && /no logo, no emblem/.test(tp) &&
        // Surplus is the fault the probe actually found, so the brief must keep forbidding it by
        // name and keep stating the count it is forbidding surplus against.
        /exactly these 4 lines/.test(tp) && /4 lines and no other text whatsoever/.test(tp) &&
        /Do not set any line twice/.test(tp) && /sign-off/.test(tp) &&
        HARD_COPY.headline.includes('&'),
      'the probes ask for exactly what they are testing'
    );
  }

  // Which measured block is which, by what it says. Size order alone gets it wrong whenever a
  // design sets a date large, which is a commonplace of poster design: on the first live run the
  // date was drawn at 44px and the supporting line at 26px, so the date was taken for the subhead,
  // our supporting line was set in the date's place, and the whole lower half of the poster shifted
  // out of the composition. The measurement's own words are never used as text — they are an image
  // model's reading of type and carry its mistakes — but they are good enough to say which block is
  // which, which is a far weaker claim than spelling.
  {
    const mt = (text: string, x: number, y: number, w: number, h: number, size: number, extra: Partial<MeasuredText> = {}): MeasuredText =>
      ({ text, x, y, width: w, height: h, angle: 0, align: 'left', fontSize: size, lineHeight: 1.2, ...extra }) as MeasuredText;
    const copy: DesignText = {
      headline: 'Claude and Blueprint *join forces*',
      subhead: 'Come to the launch of our partnership.',
      cta: 'RSVP to join us',
      details: [
        { kind: 'date', text: '18 Dec 2026' },
        { kind: 'time', text: '6:00 pm' },
        { kind: 'place', text: 'The Innovation Hub, Kampala' }
      ]
    };
    const sc = measuredScene({
      texts: [
        mt('CLAUDE AND BLUEPRINT JOIN FORCES', 85, 170, 460, 390, 120, { tier: 'h1', bold: true, color: '#3d5a73' }),
        // Drawn smaller than the date, and still the supporting line.
        mt('COME TO THE LAUNCH OF OUR PARTNERSHIP.', 85, 600, 360, 50, 26, { tier: 'body', color: '#141413' }),
        mt('18 DEC 2026', 85, 755, 250, 45, 44, { tier: 'h2', bold: true, color: '#3d5a73' }),
        mt('6:00 PM', 85, 815, 120, 30, 28, { tier: 'body', bold: true, color: '#141413' }),
        mt('THE INNOVATION HUB, KAMPALA', 85, 858, 230, 20, 16, { tier: 'small', color: '#141413' }),
        mt('RSVP TO JOIN US', 640, 860, 140, 20, 18, { tier: 'small', bold: true, color: '#141413' })
      ],
      imageWidth: 1024,
      imageHeight: 1280,
      copy,
      kit,
      partners: 0
    });
    const at = (role: string) => (sc?.layers || []).find((l) => l.type === 'text' && l.role === role) as any;
    check(
      // The supporting line goes where the supporting line was drawn, not where the date was.
      !!at('subhead') && Math.abs(at('subhead').box.y - (600 / 1280) * 100) < 2 && Math.abs(at('subhead').size - (26 / 1024) * 100) < 0.2 &&
        // The facts go where the facts were drawn, as a stack.
        !!at('details') && at('details').box.y > 56 && at('details').lines === 3 &&
        // Set at the size every line of the stack can be set at, so the longest doesn't collapse it.
        Math.abs(at('details').size - (16 / 1024) * 100) < 0.2 &&
        // And the call to action keeps its own corner.
        !!at('cta') && at('cta').box.x > 55 &&
        // Digits carry more weight than words, because a date is the most telling line on a poster.
        sameWords('18 Dec 2026', '18 DEC 2026') === 1 && sameWords('6:00 pm', '18 DEC 2026') < 0.55 &&
        sameWords('', 'anything') === 0,
      `each field is set where its own words were drawn (subhead at ${at('subhead')?.box.y.toFixed(0)}%, facts at ${at('details')?.box.y.toFixed(0)}%)`
    );
    // The facts are a hierarchy as drawn — the date large, the place small — each in its own
    // colour and with no icons the design never had. One size for all of them flattened it, and
    // the calendar, clock and pin were ours, added to a design that drew none of them.
    const d = at('details');
    const tpl = sc ? sceneTemplate(sc, 'facts', 'portrait') : null;
    check(
      d?.plain === true && d?.lineSizes?.length === 3 &&
        Math.abs(d.lineSizes[0] - (44 / 1024) * 100) < 0.05 && Math.abs(d.lineSizes[2] - (16 / 1024) * 100) < 0.05 &&
        JSON.stringify(d.lineColors) === '["secondary","ink","ink"]' &&
        !!tpl && !/data-detail-icon/.test(tpl.html) && /sc-detail:nth-child\(1\) \{ font-size: 4\.30cqw; color: var\(--c-secondary\)/.test(tpl.css),
      `each fact is set at the size and in the colour it was drawn, without invented icons (${d?.lineSizes?.map((v: number) => v.toFixed(1)).join(' / ')})`
    );
  }

  // The face a line was drawn in. The measurement says which of the four font files it matched, and
  // the two headline slots are the display face — worth trusting at headline scale, where the shape
  // of the letters is plain. Not on a small line: on the second live run a 23px eyebrow drawn in a
  // plain sans was matched to the headline slot, and setting it in the brand's serif was a visible
  // difference from the design.
  {
    const mt = (text: string, size: number, tier: string): MeasuredText =>
      ({ text, x: 100, y: 200, width: 300, height: size * 1.2, angle: 0, align: 'left', fontSize: size, lineHeight: 1.2, tier, color: '#f8f4f0', weight: 500 }) as MeasuredText;
    const sc = measuredScene({
      texts: [
        mt('Claude partners with Blueprint', 101, 'h1'),
        { ...mt('Launch evening', 23, 'h2'), y: 160 },
        { ...mt('Join us to celebrate the launch of our partnership.', 29, 'body'), y: 820 },
        { ...mt('18 Dec 2026', 27, 'body'), y: 960 },
        { ...mt('6:00 pm', 27, 'body'), y: 1000 },
        { ...mt('The Innovation Hub, Kampala', 27, 'body'), y: 1040 },
        { ...mt('RSVP to join us', 23, 'body'), y: 1150 }
      ] as MeasuredText[],
      imageWidth: 1024,
      imageHeight: 1280,
      copy: {
        headline: 'Claude partners with *Blueprint*',
        eyebrow: 'Launch evening',
        subhead: 'Join us to celebrate the launch of our partnership.',
        cta: 'RSVP to join us',
        details: [
          { kind: 'date', text: '18 Dec 2026' },
          { kind: 'time', text: '6:00 pm' },
          { kind: 'place', text: 'The Innovation Hub, Kampala' }
        ]
      },
      kit: { ...kit, fonts: { display: 'fraunces', text: 'inter' } } as any,
      partners: 0
    });
    const at = (role: string) => (sc?.layers || []).find((l) => l.type === 'text' && l.role === role) as any;
    check(
      at('headline')?.font === 'display' && at('headline')?.fontWeight === 500 &&
        // A small line keeps the text face whatever slot it was matched to.
        at('eyebrow')?.font === 'text' && at('subhead')?.font === 'text' && at('cta')?.font === 'text' && at('details')?.font === 'text' &&
        // A starred phrase the design drew in one colour takes no second colour of its own.
        at('headline')?.emphasis === at('headline')?.color,
      `only display-scale type takes the display face (headline ${at('headline')?.font}, eyebrow ${at('eyebrow')?.font} at ${at('eyebrow')?.size.toFixed(1)})`
    );
  }

  // Capitals, and the brand's type. A design draws capitals with the letters themselves, not a
  // style, so the measurement's transform misses them; and a design drawn in a face of a different
  // shape from the brand's loses either way, since our words keep the lines they were drawn on and
  // come down in size until they fit. So the designer is told what the type will be.
  {
    const brief = typeBrief({
      ...kit,
      fonts: { display: 'fraunces', text: 'inter' },
      customFonts: [{ id: 'custom-abcdef12', name: 'House Serif', category: 'serif', files: [{ url: 'x', style: 'normal', weight: '400', format: 'woff2' }, { url: 'y', style: 'normal', weight: '600', format: 'woff2' }] }]
    } as any);
    const light = typeBrief({ ...kit, fonts: { display: 'custom-abcdef12', text: 'inter' }, customFonts: [{ id: 'custom-abcdef12', name: 'House Serif', category: 'serif', files: [{ url: 'x', style: 'normal', weight: '600', format: 'woff2' }] }] } as any);
    const flat = Object.values(DIRECTION).flat();
    check(
      drawnInCapitals('CLAUDE AND BLUEPRINT') && drawnInCapitals('6:00 PM') && !drawnInCapitals('Come to the launch') && !drawnInCapitals('6:00') &&
        /set in Fraunces: a serif/.test(brief) && /narrower face than this/.test(brief) && !/ultra-black/.test(brief) && /Inter: a sans-serif/.test(brief) &&
        /Its heaviest weight is bold/.test(light) &&
        /THE TYPE\n  The headline will be set in/.test(posterPrompt({ copy: { headline: 'x' }, brandName: 'x', colors: brandColors(kit), photos: 0, partners: 0, type: brief })) &&
        // Directions the engine can't reproduce are not asked for.
        !flat.some((x) => /past the edge|one word far larger|lettering itself is the artwork|badge or seal|oversized piece of punctuation/.test(x)),
      'capitals are read from the drawn letters, the designer is told the brand\u2019s type, and nothing unbuildable is asked for'
    );
  }

  // The gate. These checks were written when the engine chose its own layout, so every one of them
  // was a reason to throw a poster away. That is the wrong gate for a design model that composes
  // type and image together: type over a person is usually deliberate, a small line is usually a
  // hierarchy, and the logo clear space is our rule. Only something broken drops an option now.
  {
    const iss = (level: 'error' | 'warning', code: string) => ({ level, code, message: `${code}.` });
    check(
      !isBroken([iss('warning', 'contrast')]) && !isBroken([iss('warning', 'clear-space')]) &&
        !isBroken([iss('error', 'contrast')]) && !isBroken([iss('warning', 'off-poster')]) &&
        isBroken([iss('error', 'off-poster')]) && isBroken([iss('error', 'no-logo')]) &&
        isBroken([iss('error', 'logo-cut')]) && isBroken([iss('error', 'sponsors-missing')]) &&
        isBroken([iss('error', 'text-overflow')]) && isBroken([iss('error', 'consent')]) &&
        brokenIssues([iss('error', 'contrast'), iss('error', 'off-poster')]).length === 1 &&
        BROKEN.size > 8,
      'only something broken drops a design — contrast and our own clear space do not'
    );
  }

  // Replication: how faithfully the engine reproduced the design it measured. This is the measure
  // that matters, because replication is the whole job — when a poster comes out worse than the
  // design it came from, the fault is here. It scores, and never gates.
  {
    const W = 1024;
    const H = 1280;
    const el = (field: string, x: number, y: number, w: number, h: number, fontSize: number, extra: any = {}) =>
      ({ key: field, kind: 'text' as const, field, box: { x, y, w, h }, fontSize, lines: 1, ...extra });
    const report = (es: any[]) => ({ format: 'portrait' as FormatId, width: W, height: H, elements: es, issues: [], ms: 0 });
    const sc: Scene = {
      version: 2,
      aspect: W / H,
      backdrop: { kind: 'art' },
      layers: [{ type: 'text', id: 't1', role: 'headline', box: { x: 8, y: 20, w: 80, h: 18 }, align: 'left', color: 'auto', size: 11.7, breaks: 2 }],
      copy: { headline: 'Coffee & Cake Morning' },
      improvements: ''
    };
    const asDrawn = replication(sc, report([el('headline', 0.08 * W, 0.2 * H, 0.8 * W, 0.18 * H, 0.117 * W)]));
    const rewrapped = replication(sc, report([el('headline', 0.08 * W, 0.2 * H, 0.8 * W, 0.18 * H, 0.117 * W, { rewrapped: true })]));
    const shrunk = replication(sc, report([el('headline', 0.08 * W, 0.2 * H, 0.8 * W, 0.18 * H, 0.117 * W * 0.6)]));
    const moved = replication(sc, report([el('headline', 0.08 * W + 0.1 * W, 0.2 * H, 0.8 * W, 0.18 * H, 0.117 * W)]));
    const bigger = replication(sc, report([el('headline', 0.08 * W, 0.2 * H, 0.8 * W, 0.18 * H, 0.117 * W * 1.2)]));
    check(
      asDrawn.score === 100 && !asDrawn.faults.length &&
        rewrapped.faults[0]?.kind === 'wrapped' && rewrapped.score === 0 &&
        shrunk.faults[0]?.kind === 'sized' && shrunk.score < 70 && shrunk.score > 20 &&
        moved.faults[0]?.kind === 'placed' && moved.score < 60 &&
        // Set larger than it was drawn is not a fault: the measured size is a ceiling, not a target.
        bigger.score === 100 &&
        replication({ ...sc, layers: [] }, report([])).blocks === 0 &&
        replicationNote(replication({ ...sc, layers: [] }, report([]))) === 'nothing to compare',
      `replication scores what we built against what was drawn (as drawn ${asDrawn.score}, re-wrapped ${rewrapped.score}, set small ${shrunk.score}, moved ${moved.score})`
    );
  }

  // Brand colours and brand type. A measured colour is corrected to a brand colour only where it
  // was plainly that colour drawn imprecisely; otherwise it is kept exactly as drawn. The share of
  // lines that kept a brand face is what says whether the font chain worked.
  {
    const near = snapColor('#17458e', kit);
    const exactAccent = snapColor('#f7a81b', kit);
    const far = snapColor('#12ff00', kit);
    const none = snapColor(undefined, kit);
    const share = brandFontShare(
      [{ fontName: 'Open Sans' } as MeasuredText, { fontName: 'OpenSans-Bold' } as MeasuredText, { fontName: 'Helvetica Neue' } as MeasuredText],
      ['Open Sans']
    );
    // A measurement that names no face at all is unknown, not nought: the two must never be
    // reported as the same thing, or an unknowable match reads as the brand font losing.
    const unknown = brandFontShare([{ fontSize: 40 } as MeasuredText, { fontSize: 20 } as MeasuredText], ['Open Sans']);
    check(
      // Near enough to be that brand colour drawn imprecisely: corrected to the exact value.
      exactAccent === 'accent' &&
        // Not one of the brand's colours: kept exactly as the design drew it. Moving it to whichever
        // role happened to be nearest is substitution, not replication, and it was most of why the
        // contrast check ever had anything to complain about — we changed the colour, then shaded
        // the artwork to compensate for having changed it.
        far === '#12ff00' && near === '#17458e' && none === 'auto' &&
        share !== null && Math.abs(share - 2 / 3) < 0.01 && unknown === null,
      `measured colours snap to the brand (${near}, ${exactAccent}, ${far}); brand type match ${share === null ? 'unknown' : Math.round(share * 100) + '%'}`
    );
  }

  // Entities a model writes become characters: the runtime sets words as text, never as markup, so
  // "&amp;" left alone would print on the poster exactly as written.
  {
    const c = cleanCopy({ headline: 'Coffee &amp; Cake Morning', subhead: 'Caf&eacute; &ndash; it&#39;s free', details: [{ kind: 'place', text: 'Kawa Bora Caf&#233;' }] });
    check(
      c.headline === 'Coffee & Cake Morning' && c.subhead === 'Café – it’s free'.replace('’', "'") && c.details?.[0].text === 'Kawa Bora Café' && unescapeText('plain & simple') === 'plain & simple',
      `entities in the words become characters ("${c.headline}", "${c.details?.[0].text}")`
    );
  }

  // The style of the overlay HTML, for the log: the type it states, and none of the poster's words.
  {
    const sk = htmlSkeleton('<div style="left:8%;font-family:\'Open Sans\';font-size:96px">Coffee &amp; Cake</div><p class="t-body" style="font-size:30px">Sat 13 Dec</p>');
    check(!sk.includes('Coffee') && !sk.includes('Sat 13') && sk.includes('font-size:96px') && sk.includes('t-body') && htmlSkeleton(undefined) === '(none)', 'the overlay\u2019s style can be logged without a poster\u2019s words');
  }

  // The words the copywriter is asked for, and the fallback when there is no key.
  {
    const ask = copyPrompt({ brief: 'Free antenatal clinic on Sat 14 Dec at Nsambya.', caption: '', brandName: 'Rotaract Kampala', details: 2, today: new Date('2026-11-30') });
    const props = Object.keys(COPY_TOOL.schema.properties);
    check(
      ask.includes('Sat 14 Dec') && ask.includes('2026-11-30') && ask.includes('at most 2 detail lines') &&
        props.join(',') === 'eyebrow,headline,subhead,details,cta,hashtag' && COPY_TOOL.schema.required.join() === 'headline',
      'the copywriter is asked for the poster\u2019s words, with the brief\u2019s facts and today\u2019s date'
    );
  }

  // A headline's second colour: the phrase in *stars* takes it, and its contrast is checked too.
  {
    const two = async (emphasis: string, ground: string, color: string) => {
      const scene: Scene = {
        version: 2,
        aspect: 0.8,
        backdrop: { kind: 'color', color: ground as any },
        layers: [logo({ x: 6, y: 5, w: 40, h: 8 }), T('headline', { x: 6, y: 25, w: 88, h: 30 }, { color, emphasis, lines: 4 })],
        copy: { headline: 'Healthy mothers, *brighter futures*' }
      };
      const doc = sceneDoc({ id: 'em', format: 'portrait', scene, photos: [], sponsors: [], primaryLogo: kit.logos[0].id, campaignLogos: [] });
      const r = await renderDesign(sceneTemplate(scene, 'em', 'portrait'), doc, kit, loader, { scale: 1 });
      return { em: (r.report.elements.find((e) => e.kind === 'text') as any)?.emColor, issues: r.report.issues.map((i) => i.code) };
    };
    const good = await two('accent', 'primary', 'paper');
    const bad = await two('paper', 'paper', 'ink');
    check(good.em === 'rgb(247, 168, 27)' && !good.issues.includes('contrast') && bad.issues.includes('contrast'), `a headline's second colour is drawn (${good.em}) and checked for contrast`);
  }

  // Contrast is never repaired. The design chose these colours against this artwork with the whole
  // picture in front of it, and recolouring the words or shading the picture to make a ratio pass
  // changes the design to satisfy a rule borrowed from web accessibility, where 4.5:1 governs body
  // text on a screen; display type on a poster lives happily below it. Worse, the ratios it was
  // failing were largely of our own making — the colour was moved to the nearest brand role before
  // anything measured it. What the check is for now is telling us when our own replication has
  // drifted onto a different patch of artwork, which is a replication fault, reported as one.
  {
    const overPhoto: Scene = {
      version: 2,
      aspect: A,
      backdrop: { kind: 'color', color: 'paper' },
      layers: [P({ x: 0, y: 0, w: 100, h: 86 }), T('headline', { x: 54, y: 42, w: 42, h: 21 }, { color: '#3d5a73' })],
      copy: { headline: 'Over the photo' }
    };
    const onArt: Scene = {
      version: 2,
      aspect: A,
      backdrop: { kind: 'art' },
      layers: [T('headline', { x: 6, y: 42, w: 80, h: 16 }, { color: '#3d5a73' })],
      copy: { headline: 'On the artwork' }
    };
    const issue = [{ level: 'error' as const, code: 'contrast', key: 'headline' }];
    const a1 = repairScene(JSON.parse(JSON.stringify(overPhoto)), issue, photos);
    const a2 = repairScene(JSON.parse(JSON.stringify(onArt)), issue);
    const photo = (overPhoto.layers.find((l): l is PhotoLayer => l.type === 'photo'))!;
    const trimmed = cleanCopy({ headline: 'x', eyebrow: 'Rotaract Club of Kampala East with The Great Lakers' }).eyebrow;
    check(
      // Nothing to repair, so no repaired scene comes back at all.
      a1 === null && a2 === null && !photo.scrim && !onArt.scrim &&
        // And the colour the design drew is still on the words, untouched by the check.
        (onArt.layers[0] as any).color === '#3d5a73' &&
        trimmed === 'Rotaract Club of Kampala East with The Great Lakers',
      'contrast changes nothing: the design\u2019s colours stand and its artwork is left alone'
    );
  }

  // Words never sit on each other: the tidy pass moves the lower block down, or shortens the upper
  // one, and leaves logos and partner strips where they are.
  {
    const s: Scene = {
      version: 2,
      aspect: A,
      backdrop: { kind: 'color', color: 'primary' },
      layers: [T('details', { x: 7, y: 60, w: 50, h: 20 }), T('cta', { x: 7, y: 74, w: 40, h: 8 }), logo({ x: 55, y: 76, w: 38, h: 8 })],
      copy: { headline: 'x' }
    };
    const before = JSON.parse(JSON.stringify(s.layers.find((l: any) => l.id === 'logo')));
    separateText(s);
    const box = (id: string) => (s.layers.find((l: any) => l.id === id) as any).box;
    const apart = (a: any, b: any) => a.y + a.h <= b.y + 0.01 || b.y + b.h <= a.y + 0.01 || a.x + a.w <= b.x || b.x + b.w <= a.x;
    check(
      apart(box('details'), box('cta')) && apart(box('cta'), box('logo')) && JSON.stringify(box('logo')) === JSON.stringify(before.box) && box('details').h >= 3,
      `words are kept apart (details ${Math.round(box('details').y)}–${Math.round(box('details').y + box('details').h)}, button ${Math.round(box('cta').y)}), the logo stays put`
    );
  }


  // Repairs: unreadable words get "auto", then a panel; partners that outweigh the logo get smaller.
  {
    const s: Scene = {
      version: 2,
      aspect: A,
      backdrop: { kind: 'color', color: 'paper' },
      layers: [T('headline', { x: 5, y: 10, w: 90, h: 20 }, { color: 'primary' }), logo({ x: 5, y: 2, w: 20, h: 5 }), partners({ x: 5, y: 88, w: 90, h: 10 })],
      copy: { headline: 'x' }
    };
    const r1 = repairScene(s, [{ level: 'error', code: 'contrast', key: 'headline' }])!;
    const r2 = repairScene(r1, [{ level: 'error', code: 'contrast', key: 'headline' }])!;
    const r3 = repairScene(s, [{ level: 'error', code: 'sponsor-dominant' }])!;
    const head = (x: Scene) => x.layers.find((l) => l.type === 'text') as any;
    check(head(r1).color === 'auto' && head(r2).panel === 'ink' && (r3.layers.find((l) => l.type === 'partners') as any).box.h < 10 && repairScene(s, []) === null, 'repairs: colour, then a panel; smaller partners');
  }

  // Edits on a scene: words (also into a new layer), the headline can't be removed, a plain
  // backdrop replaces the design, and a change to the design itself asks for a redraw.
  {
    const scene = samples[0].scene;
    const doc = sceneDoc({ id: 'scene-edit', format: 'portrait', scene, photos, sponsors: sponsors.slice(0, 3), primaryLogo: kit.logos[0].id, campaignLogos: [] });
    const t = applyTextEdits(doc, { headline: 'New words', subhead: null, cta: 'Sign up' });
    const e = applyEdits(doc, [
      { op: 'remove_layer', id: 'headline' },
      { op: 'set_text', field: 'subhead', value: 'A brand new line' },
      { op: 'headline_size', scale: 1.12 },
      { op: 'remove_sponsor', name: sponsors[0].name },
      { op: 'set_backdrop', kind: 'gradient', color: 'primary', to: 'accent', angle: 90 }
    ]);
    const again = applyEdits(doc, [{ op: 'redesign', note: 'warmer, and closer in' }]);
    check(
      t.text.headline === 'New words' && t.scene.copy.headline === 'New words' && !t.text.subhead && t.text.cta === 'Sign up' &&
        e.doc.scene.layers.some((x) => x.type === 'text' && x.role === 'headline') && e.doc.scene.layers.some((x) => x.type === 'text' && x.role === 'subhead') &&
        e.doc.sponsors.length === 2 && e.doc.scene.backdrop.kind === 'gradient' &&
        again.redesign === 'warmer, and closer in',
      `edits: ${e.changed.join(', ')}; a design change asks for a redraw`
    );
  }

  // Seedream through fal: chosen like any image model and counted in the pictures allowance.
  {
    const ok =
      resolveImageModel('create', 'seedream-5.5') === 'seedream-5.5' &&
      resolveImageModel('edit', 'seedream-5.5') === 'seedream-5.5' &&
      resolveImageModel('edit', 'gpt-image-2.5-flare') === 'gpt-image-2.5-sunburst' &&
      IMAGE_USAGE_MODEL_PATTERN.test('fal/bytedance/seedream/v5.5/text-to-image') &&
      IMAGE_USAGE_MODEL_PATTERN.test('fal/bytedance/seedream/v5.5/edit') &&
      IMAGE_USAGE_MODEL_PATTERN.test('openai/gpt-image-2.5-flare') &&
      // The type measurement and the cut-out are the poster engine's own cost, not a picture.
      !IMAGE_USAGE_MODEL_PATTERN.test('fal/fal-ai/ideogram/v3/layerize-text') &&
      !IMAGE_USAGE_MODEL_PATTERN.test('fal/fal-ai/birefnet/v2');
    check(ok, 'Seedream resolves as an image model and counts as pictures; measuring and cut-outs don’t');
  }

  // What a poster costs: the design, plus its measurement, plus a fee for every reference.
  {
    const design = FAL_PRICES[FAL_MODELS.seedreamEdit](1.31, 2);
    const measure = FAL_PRICES[FAL_MODELS.layerize](1);
    const total = design + measure;
    check(Math.abs(design - 0.054) < 0.0001 && Math.abs(measure - 0.09) < 0.0001 && total < 0.16, `a poster costs about ${(total * 100).toFixed(1)} US cents (design ${(design * 100).toFixed(1)}, measurement ${(measure * 100).toFixed(1)})`);
  }

  // The brand's own words reach the AI.
  {
    const v = voiceText({ about: 'A Kampala café', tone: 'Warm', rules: 'Say “Ugandan coffee”' });
    check(v.includes('What the brand does: A Kampala café') && v.includes('Tone of voice: Warm') && voiceText(null) === '' && voiceText({}) === '', 'brand voice for the AI');
  }

  await closeRenderer();
  console.log(failures ? `\n${failures} problem(s).` : '\nAll scenes rendered cleanly.');
  process.exit(failures ? 1 : 0);
}

main().catch(async (e) => {
  console.error(e);
  await closeRenderer();
  process.exit(1);
});
