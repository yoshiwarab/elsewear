import sharp from 'sharp';
import { imageBuffer } from './http';
import { discoverStockistUrls } from './fal';
import { fetchStockistGallery } from './extract';
import type { ProductRecord, SearchCandidate, ImageCandidate } from './types';
export function normalizeUrl(url: string) {
  const parsed = new URL(url);
  parsed.hash = '';
  for (const key of ['width', 'height', 'w', 'h', 'quality', 'q', 'v', 'utm_source', 'utm_medium', 'utm_campaign']) parsed.searchParams.delete(key);
  return parsed.href;
}
export async function findCandidates(product: ProductRecord) {
  const start = performance.now();
  const discovery = await discoverStockistUrls(product);
  const stockists = await Promise.all(discovery.urls.map(async entry => {
    try { return { ...entry, gallery: await fetchStockistGallery(entry.url) }; }
    catch (error) { return { ...entry, error: String(error) }; }
  }));
  const lists = stockists.flatMap(stockist => {
    if (!('gallery' in stockist)) return [];
    const gallery = stockist.gallery;
    return [gallery.images.map((imageUrl): SearchCandidate => ({ imageUrl, sourcePageUrl: gallery.url, sourceDomain: new URL(gallery.url).hostname.replace(/^www\./, ''), title: gallery.title, query: `${product.brand} ${product.title}`, modelNote: gallery.modelNote }))];
  });
  const seen = new Set<string>();
  const unique: SearchCandidate[] = [];
  // Spread the first gallery frames across stores, prioritizing likely model slots.
  const order = [1, 2, 0, 3, 4];
  for (const rank of order) for (const list of lists) {
    const candidate = list[rank];
    if (!candidate) continue;
    const key = normalizeUrl(candidate.imageUrl);
    if (seen.has(key)) continue;
    seen.add(key); unique.push(candidate);
  }
  const valid: ImageCandidate[] = [];
  const errors: string[] = [];
  for (let offset = 0; offset < unique.length && valid.length < 12; offset += 12) {
    const batch = await Promise.all(unique.slice(offset, offset + 12).map(async candidate => {
      try {
        const buffer = await imageBuffer(candidate.imageUrl);
        const meta = await sharp(buffer).metadata();
        if ((meta.width ?? 0) < 200 || (meta.height ?? 0) < 200) throw new Error('Image smaller than 200px');
        return { ...candidate, buffer };
      } catch (error) { errors.push(`${candidate.imageUrl}: ${String(error)}`); return null; }
    }));
    valid.push(...batch.filter(candidate => candidate !== null));
  }
  return { queries: [`${product.brand} ${product.title}`], found: unique.length, candidates: valid.slice(0, 12), fetchErrors: errors, rawCandidates: unique, discovery, stockists, latencyMs: Math.round(performance.now() - start) };
}
