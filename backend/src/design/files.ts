/**
 * Every side file a poster document refers to, as addresses: the backdrop it is drawn on, the
 * designed poster before its words were removed, any cut-outs, the photographs it was designed from
 * (kept so a redesign can use them again), and the print files of posters made by the older engine.
 */
export function designFileUrls(design: any, out: Set<string>): Set<string> {
  const doc = design?.doc;
  const add = (url: unknown) => {
    if (typeof url === 'string' && url) out.add(url);
  };
  add(doc?.background?.url);
  // The concept a scene was read from (kept while its poster is, to look at or read again).
  add(doc?.conceptUrl);
  add(doc?.concept?.conceptUrl);
  for (const p of doc?.photos || []) add(p?.cutout?.url);
  // The photographs the image model designed from: a redesign needs them, so they are not swept.
  for (const r of doc?.references || []) add(r?.url);
  add(design?.pdf_a4);
  add(design?.pdf_a3);
  for (const url of Object.values(design?.sizes || {})) add(url);
  return out;
}
