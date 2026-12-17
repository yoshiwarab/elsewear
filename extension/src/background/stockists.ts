import { parse, HTMLElement, TextNode, type Node } from 'node-html-parser';
import * as z from 'zod/mini';
import { jsonLdProductSchema, gallerySelector, galleryImageSource, galleryImageSources, imageStrings } from '../shared/product-data';
import { extractModelNote } from '../shared/fit-note';
import { cleanUrl, fetchPublic, imageKey, uniqueImages } from '../shared/urls';
import type { LoadedImage } from './contact-sheet';

export type Candidate = { imageUrl: string; sourcePageUrl: string; sourceDomain: string; modelNote?: string };
export type LoadedCandidate = Candidate & LoadedImage;
const shopifySchema = z.object({ product: z.object({ title: z.string(), body_html: z.optional(z.nullable(z.string())), images: z.array(z.object({ src: z.string() })) }) });
// Compares names by their letters and digits only: og:title often quotes or punctuates what the alt text does not.
function normalizeName(text: string): string { return text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim(); }
// Phrasing tags that sit inside a sentence ("Model is <strong>186 cm</strong>") join their neighbours; every other
// element is its own run of text. Without the break, textContent glues "ADD TO BAG" and "SIZE GUIDE" onto the note.
const INLINE_TAGS = new Set(['strong', 'em', 'b', 'i', 'u', 's', 'small', 'sup', 'sub', 'abbr', 'mark', 'q', 'cite', 'code', 'time', 'data', 'bdi', 'bdo', 'font', 'nobr', 'wbr']);
const SKIPPED_TAGS = new Set(['script', 'style', 'noscript', 'template', 'svg', 'head', 'iframe', 'select', 'option']);
/** The visible text of `node` with a newline between elements, so a sentence in one element never runs into the next. */
export function blockText(node: Node): string {
  const parts: string[] = [];
  (function walk(current: Node): void {
    if (current instanceof TextNode) { parts.push(current.text); return; }
    if (!(current instanceof HTMLElement)) return;
    const tag = current.rawTagName?.toLowerCase() ?? '';
    if (SKIPPED_TAGS.has(tag)) return;
    if (tag === 'br') { parts.push('\n'); return; }
    const inline = INLINE_TAGS.has(tag);
    if (!inline && tag) parts.push('\n');
    current.childNodes.forEach(walk);
    if (!inline && tag) parts.push('\n');
  })(node);
  return parts.join('').replace(/[^\S\n]+/g, ' ').replace(/ *\n[\s]*/g, '\n').trim();
}
/** The model-fit sentence in an HTML page or fragment. */
export function modelNoteFromHtml(root: HTMLElement): string | undefined { return extractModelNote(blockText(root)); }
export function extractGalleryHtml(html: string, url: string, options: { broad?: boolean } = {}): { images: string[]; modelNote?: string } {
  const root = parse(html), images: string[] = [];
  function collect(value: unknown, inProduct = false): void {
    if (Array.isArray(value)) { value.forEach(item => collect(item, inProduct)); return; }
    if (!value || typeof value !== 'object') return;
    const product = jsonLdProductSchema.safeParse(value);
    if (product.success && [product.data['@type']].flat().some(type => ['Product', 'ProductGroup'].includes(type))) images.push(...imageStrings(product.data.image));
    for (const [key, child] of Object.entries(value)) {
      if (/recommend|related|upsell|crosssell|navigation|footer|collection/i.test(key)) continue;
      if (inProduct && /^(images?|media|gallery|assets)$/i.test(key)) images.push(...imageStrings(child));
      if (typeof child === 'object') collect(child, inProduct || /^(product|productData|currentProduct)$/i.test(key));
    }
  }
  for (const script of root.querySelectorAll('script[type="application/ld+json"], script[type="application/json"], script#__NEXT_DATA__')) {
    try { collect(JSON.parse(script.textContent), /product/i.test(script.id)); } catch { /* Continue with other gallery sources. */ }
  }
  const selectors = gallerySelector.split(',').map(selector => `${selector.trim()} img`).join(',');
  // Product cards (related, recently viewed, "you might also like" carousels) reuse gallery-like class names. Their
  // photos link to another product page, while a real gallery's images link nowhere, to themselves or to a zoom image.
  const ownPath = (() => { try { return new URL(url).pathname.replace(/\/$/, ''); } catch { return ''; } })();
  function linksToOtherPage(img: HTMLElement): boolean {
    const href = img.closest('a[href]')?.getAttribute('href')?.trim();
    if (!href || href.startsWith('#') || /^javascript:/i.test(href)) return false;
    try {
      const target = new URL(href, url);
      if (/\.(?:jpe?g|png|webp|avif|gif)$/i.test(target.pathname)) return false;
      return target.hostname !== new URL(url).hostname || target.pathname.replace(/\/$/, '') !== ownPath;
    } catch { return false; }
  }
  const excluded = 'header, footer, nav, product-recommendations, [class*="recommend"], [id*="recommend"], [class*="related"], [id*="related"], [class*="upsell"], [class*="also-like"], [class*="recently"], .products, [class*="logo"], [class*="icon"]';
  function collectImages(selectors: string) {
    images.push(...galleryImageSources(root.querySelectorAll(selectors).filter(img => !linksToOtherPage(img)), excluded));
  }
  collectImages(selectors + ', img.mainImage, [class*="productThumbnail"] img, .product__media img');
  // Galleries without a recognizable container: images whose alt text is the product's own name are its photos.
  const name = normalizeName(root.querySelector('meta[property="og:title"]')?.getAttribute('content') ?? root.querySelector('h1')?.textContent ?? '');
  if (name.length >= 8) {
    const named = root.querySelectorAll('img[alt]').filter(img => {
      const alt = normalizeName(img.getAttribute('alt') ?? '');
      return (alt === name || alt.startsWith(`${name} `)) && !linksToOtherPage(img);
    });
    images.push(...galleryImageSources(named, excluded));
  }
  // Or whose file sits beside og:image and shares its product-id prefix, e.g. /pm/73036_316299_pm.jpg and /pm/73036_316297_pm.jpg.
  const ogImage = root.querySelector('meta[property="og:image"]')?.getAttribute('content');
  const ogPath = (() => { try { return ogImage ? new URL(ogImage, url).pathname : ''; } catch { return ''; } })();
  const prefix = ogPath.split('/').pop()?.match(/^([a-z0-9]*\d[a-z0-9]*)[_-]/i)?.[1];
  // Only as a fallback: on a recognized gallery the same prefix mostly names size variants of photos already found.
  if (prefix && prefix.length >= 4 && uniqueImages(images, url).length < 3) {
    const directory = ogPath.slice(0, ogPath.lastIndexOf('/') + 1);
    const siblings = root.querySelectorAll('img').filter(img => {
      const src = galleryImageSource(img);
      if (!src || linksToOtherPage(img)) return false;
      try {
        const path = new URL(src, url).pathname;
        return path.startsWith(directory) && new RegExp(`^${prefix}[_-]`, 'i').test(path.slice(directory.length));
      } catch { return false; }
    });
    images.push(...galleryImageSources(siblings, excluded));
  }
  // Color Me Shop (shop-pro.jp) pages list the product's alternate photos as /product/<pid>_oN.jpg thumbnails.
  const pid = new URL(url).searchParams.get('pid');
  if (pid && /^\d+$/.test(pid)) {
    const own = new RegExp(`/product/${pid}(?:_o\\d+)?\\.(?:jpe?g|png|webp)(?:\\?|$)`, 'i');
    for (const img of root.querySelectorAll('img')) {
      const src = galleryImageSource(img);
      if (src && own.test(src)) images.push(src);
    }
  }
  const og = root.querySelector('meta[property="og:image"]')?.getAttribute('content');
  if (og) images.push(og);
  if (options.broad && uniqueImages(images, url).length < 3) collectImages('main img, article img, .content img, body img');
  return { images: uniqueImages(images, url), modelNote: modelNoteFromHtml(root.querySelector('main') ?? root) };
}
async function get(url: string, signal = AbortSignal.timeout(5_000)) {
  const response = await fetchPublic(url, { signal, credentials: 'omit' });
  if (!response.ok) throw new Error(`Stockist returned HTTP ${response.status}`);
  return response;
}
export async function fetchStockistGallery(pageUrl: string, options: { broad?: boolean } = {}, signal = AbortSignal.timeout(5_000)): Promise<Candidate[]> {
  const url = cleanUrl(pageUrl);
  if (!url) return [];
  if (new URL(url).pathname.includes('/products/')) {
    try {
      const jsonUrl = new URL(url); jsonUrl.pathname = jsonUrl.pathname.replace(/\/$/, '') + '.json';
      const product = shopifySchema.parse(await (await get(jsonUrl.href, signal)).json()).product;
      const images = uniqueImages(product.images.map(image => image.src), url);
      if (images.length) {
        const note = modelNoteFromHtml(parse(product.body_html || ''));
        return images.map(imageUrl => ({ imageUrl, sourcePageUrl: url, sourceDomain: new URL(url).hostname.replace(/^www\./, ''), modelNote: note }));
      }
    } catch { /* Non-Shopify and protected JSON endpoints fall back to HTML. */ }
  }
  const response = await get(url, signal);
  const gallery = extractGalleryHtml(await response.text(), response.url, options);
  return gallery.images.map(imageUrl => ({ imageUrl, sourcePageUrl: response.url, sourceDomain: new URL(response.url).hostname.replace(/^www\./, ''), modelNote: gallery.modelNote }));
}
const MODEL_HINT = /(?:^|[-_/])(?:model|on[-_]?model|look(?:book)?|worn|outfit|editorial|fit)(?:[-_/.]|$)/i;
const DETAIL_HINT = /(?:^|[-_/])(?:detail|seams?|pockets?|care[-_]?label|label|logo|fabric|tag|hook|carabiner|belt|zoom|close[-_]?up|swatch|texture|focus\d*)(?:[-_/.]|$)/i;
export function prioritizeGallery(list: Candidate[]): Candidate[] {
  const rank = (url: string) => {
    const file = new URL(url).pathname.split('/').pop() ?? '';
    if (MODEL_HINT.test(file)) return 0;
    if (DETAIL_HINT.test(file)) return 2;
    return 1;
  };
  return list
    .map((candidate, index) => ({ candidate, priority: rank(candidate.imageUrl), index }))
    .sort((a, b) => a.priority - b.priority || a.index - b.index)
    .map(entry => entry.candidate);
}
function detailRank(url: string): number {
  try { return DETAIL_HINT.test(new URL(url).pathname.split('/').pop() ?? '') ? 1 : 0; } catch { return 0; }
}
/**
 * Unchecked photos from the stockist pages that produced a verified match, nearest the matched photo first. A page's
 * other angles usually sit next to the photo that matched (front, side, back of the same shoot), so slot idx+1, idx-1,
 * idx+2, ... are tried before distant ones; several winning pages share the budget round-robin.
 */
export function adjacentCandidates(lists: Candidate[][], winners: { imageUrl: string }[], skip: Set<string>, limit = 8): Candidate[] {
  const winnerKeys = new Set(winners.map(winner => imageKey(winner.imageUrl)));
  const queues = lists.flatMap(list => {
    const anchors = list.flatMap((candidate, index) => winnerKeys.has(imageKey(candidate.imageUrl)) ? [index] : []);
    if (!anchors.length) return [];
    return [list
      .map((candidate, index) => {
        const offsets = anchors.map(anchor => index - anchor);
        const distance = Math.min(...offsets.map(Math.abs));
        return { candidate, index, distance, before: !offsets.some(offset => offset === distance), detail: detailRank(candidate.imageUrl) };
      })
      .filter(entry => entry.distance > 0 && !skip.has(imageKey(entry.candidate.imageUrl)))
      .sort((a, b) => a.distance - b.distance || a.detail - b.detail || Number(a.before) - Number(b.before) || a.index - b.index)
      .map(entry => entry.candidate)];
  });
  const seen = new Set<string>(), picked: Candidate[] = [];
  for (let rank = 0; picked.length < limit && queues.some(queue => rank < queue.length); rank++) {
    for (const queue of queues) {
      const candidate = queue[rank];
      if (!candidate || picked.length >= limit || seen.has(imageKey(candidate.imageUrl))) continue;
      seen.add(imageKey(candidate.imageUrl)); picked.push(candidate);
    }
  }
  return picked;
}
export function sampleCandidates(lists: Candidate[][]): Candidate[] {
  const ordered = lists.map(prioritizeGallery);
  const seen = new Set<string>(), candidates: Candidate[] = [];
  for (const rank of [1, 2, 0, 3, 4, 5, 6, 7]) for (const list of ordered) {
    const candidate = list[rank];
    if (!candidate || seen.has(imageKey(candidate.imageUrl))) continue;
    seen.add(imageKey(candidate.imageUrl)); candidates.push(candidate);
  }
  return candidates;
}
export function streamStockistGalleries(urls: string[], options: { broad?: boolean } = {}) {
  const lists: Candidate[][] = [];
  let publishFirst: (batch: Candidate[][]) => void = () => {};
  const firstBatch = new Promise<Candidate[][]>(resolve => { publishFirst = resolve; });
  let published = false, elapsed = false;
  function publish() {
    if (published) return;
    published = true;
    clearTimeout(timer);
    publishFirst([...lists]);
  }
  const timer = setTimeout(() => {
    elapsed = true;
    if (lists.length) publish();
  }, 2_000);
  const settled = Promise.allSettled(urls.map(async url => {
    const gallery = await fetchStockistGallery(url, options);
    if (!gallery.length) return;
    lists.push(gallery);
    if ((lists.length >= 2 && sampleCandidates(lists).length >= 4) || elapsed) publish();
  })).then(() => {
    publish();
    return [...lists];
  });
  return { firstBatch, settled };
}
