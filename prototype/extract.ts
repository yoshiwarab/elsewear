import { load } from 'cheerio';
import { z } from 'zod';
import { get } from './http';
import type { ProductRecord } from './types';
const shopifyProduct = z.object({ handle: z.string(), title: z.string(), vendor: z.string(), body_html: z.string().nullable().optional(), images: z.array(z.object({ src: z.string() })), variants: z.array(z.object({ sku: z.string().nullable().optional() })).optional() });
export async function fetchCatalog(domain: string) {
  const response = await get(`https://${domain}/products.json?limit=50`);
  return z.object({ products: z.array(shopifyProduct) }).parse(await response.json()).products;
}
const jsonLdProduct = z.object({ '@type': z.union([z.string(), z.array(z.string())]), name: z.string(), brand: z.union([z.string(), z.object({ name: z.string() })]).optional(), sku: z.union([z.string(), z.number()]).optional(), mpn: z.string().optional(), image: z.union([z.string(), z.array(z.union([z.string(), z.object({ url: z.string() })])), z.object({ url: z.string() })]).optional() });
export function extractProductHtml(html: string, url: string): ProductRecord {
  const $ = load(html);
  const nodes: unknown[] = [];
  function collect(value: unknown) {
    if (Array.isArray(value)) { value.forEach(collect); return; }
    if (value && typeof value === 'object') {
      nodes.push(value);
      if ('@graph' in value) collect(value['@graph']);
    }
  }
  $('script[type="application/ld+json"]').each((_, element) => {
    try { collect(JSON.parse($(element).text())); } catch { /* Other malformed JSON-LD scripts don't erase valid product data. */ }
  });
  for (const node of nodes) {
    const parsed = jsonLdProduct.safeParse(node);
    if (!parsed.success) continue;
    const data = parsed.data;
    if (!(Array.isArray(data['@type']) ? data['@type'].includes('Product') : ['Product', 'ProductGroup'].includes(data['@type']))) continue;
    const variants = z.object({ hasVariant: z.array(jsonLdProduct).optional() }).parse(node).hasVariant ?? [];
    const rawImages = data.image ?? variants.flatMap(v => v.image ? (Array.isArray(v.image) ? v.image : [v.image]) : []);
    const domImages = $('media-gallery .main-image .product-media img, [id^="MainProduct-"] .product__media-list .product__media img').map((_, e) => $(e).attr('src') || $(e).attr('data-src')).get().filter(Boolean);
    const images = rawImages ? (Array.isArray(rawImages) ? rawImages : [rawImages]).map(i => new URL(typeof i === 'string' ? i : i.url, url).href) : [];
    return { url, storeDomain: new URL(url).hostname, title: data.name, brand: typeof data.brand === 'string' ? data.brand : data.brand?.name ?? '', sku: (data.sku ?? variants[0]?.sku)?.toString(), styleCode: data.mpn ?? variants[0]?.mpn, galleryImages: [...new Map([...domImages, ...images].map(src => { const u = new URL(src, url); u.searchParams.delete('width'); const key = u.pathname; return [key, u.href]; })).values()] };
  }
  throw new Error(`No usable Product JSON-LD on ${url}`);
}
export async function extractLiveProduct(domain: string, handle: string): Promise<{ product: ProductRecord; extraction: unknown }> {
  const url = `https://${domain}/products/${handle}`;
  const html = await (await get(url)).text();
  const fromHtml = extractProductHtml(html, url);
  const productJson = z.object({ product: shopifyProduct }).parse(await (await get(url + '.json')).json()).product;
  const galleryImages = fromHtml.galleryImages;
  const htmlPaths = new Set(galleryImages.map(i => new URL(i).pathname.split('/').pop()));
  const missingImages = productJson.images.map(i => i.src).filter(i => !htmlPaths.has(new URL(i).pathname.split('/').pop()));
  if (missingImages.length) throw new Error(`HTML extractor missed ${missingImages.length} product gallery images on ${url}`);
  return { product: { ...fromHtml, brand: fromHtml.brand || productJson.vendor, galleryImages, sku: fromHtml.sku || productJson.variants?.[0]?.sku || undefined }, extraction: { htmlBytes: html.length, jsonLd: fromHtml, shopifyImageCount: productJson.images.length, htmlGalleryMatchesShopify: missingImages.length === 0 } };
}
export const selectedProducts = [
  { domain: 'shopcanoeclub.com', handle: 'third-cut-digital-denim-print', expected: false, expectedModelImageIndices: [], note: 'One flat product image; no person.' },
  { domain: 'shopcanoeclub.com', handle: 'goodmans-repair-knit-stone-gray', expected: false, expectedModelImageIndices: [], note: 'Sweater alone, with rounded body-like volume; no visible human.' },
  { domain: 'shopcanoeclub.com', handle: 'beach-shell-cotton-wax-olive', expected: false, expectedModelImageIndices: [], note: 'Two flat front/back product images; no person.' },
  { domain: 'mohawkgeneralstore.com', handle: 'amomento-straight-tuck-pant', expected: true, expectedModelImageIndices: [2, 4, 5], note: 'Three real human frames with cropped heads, hands and torso visible; #5 is the rear view.' },
  { domain: 'mohawkgeneralstore.com', handle: 'lemaire-light-trench-coat', expected: false, expectedModelImageIndices: [], note: 'Three hanger/detail images; no person.' },
];

function galleryImageUrl(raw: string, pageUrl: string): string | null {
  try {
    const decoded = raw.replaceAll('&amp;', '&').replace(/&#(?:x([0-9a-f]+)|(\d+));/gi, (_, hex: string | undefined, decimal: string | undefined) => String.fromCodePoint(Number.parseInt(hex ?? decimal ?? '0', hex ? 16 : 10)));
    const url = new URL(decoded, pageUrl);
    if (!['https:', 'http:'].includes(url.protocol) || /\.(?:svg|gif)(?:$|\?)/i.test(url.href) || /(?:logo|favicon|placeholder|payment[-_]|icon[-_])/i.test(url.pathname)) return null;
    for (const key of ['width', 'height', 'w', 'h']) url.searchParams.delete(key);
    return url.href;
  } catch { return null; }
}
function uniqueGallery(raw: string[], pageUrl: string) {
  const seen = new Set<string>();
  return raw.flatMap(src => {
    const url = galleryImageUrl(src, pageUrl);
    if (!url) return [];
    const parsed = new URL(url);
    const key = parsed.hostname + parsed.pathname.replace(/_\d+x\d*(?=\.[^.]+$)/, '');
    if (seen.has(key)) return [];
    seen.add(key); return [url];
  });
}
function imageStrings(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.flatMap(imageStrings);
  if (!value || typeof value !== 'object') return [];
  for (const key of ['src', 'url', 'contentUrl', 'originalSrc', 'original', 'secure_url']) {
    if (key in value) {
      const result = imageStrings(Reflect.get(value, key));
      if (result.length) return result;
    }
  }
  for (const key of ['edges', 'nodes', 'node', 'previewImage', 'image']) if (key in value) return imageStrings(Reflect.get(value, key));
  return [];
}
export function extractGalleryHtml(html: string, url: string) {
  const $ = load(html);
  const images: string[] = [];
  function collect(value: unknown, inProduct = false) {
    if (Array.isArray(value)) { value.forEach(item => collect(item, inProduct)); return; }
    if (!value || typeof value !== 'object') return;
    const parsed = jsonLdProduct.safeParse(value);
    if (parsed.success && [parsed.data['@type']].flat().some(type => ['Product', 'ProductGroup'].includes(type))) {
      images.push(...imageStrings(parsed.data.image));
    }
    for (const [key, child] of Object.entries(value)) {
      if (/recommend|related|upsell|crosssell|navigation|footer|collection/i.test(key)) continue;
      if (inProduct && /^(?:images?|media|gallery|assets)$/i.test(key)) images.push(...imageStrings(child));
      if (typeof child === 'object') collect(child, inProduct || /^(?:product|productData|currentProduct)$/i.test(key));
    }
  }
  $('script[type="application/ld+json"], script[type="application/json"], script#__NEXT_DATA__').each((_, element) => {
    try { collect(JSON.parse($(element).text()), /product/i.test($(element).attr('id') ?? '')); } catch { /* A malformed script does not invalidate other gallery sources. */ }
  });
  const productImages = $('media-gallery img, [id^="MainProduct-"] img, .product__media img, .product-gallery img, .product-images img, .product__images img, [data-product-media] img, [data-product-images] img, [class*="ProductGallery"] img, [class*="product-gallery"] img, [class*="product__gallery"] img, [class*="productMainImage"] img, [class*="productThumbnail"] img, img.mainImage, [id*="thumbWrap"] img');
  productImages.each((_, element) => {
    const img = $(element);
    const width = Number(img.attr('width')), height = Number(img.attr('height'));
    if ((width > 0 && width < 100) || (height > 0 && height < 100)) return;
    const srcset = img.attr('data-srcset') ?? img.attr('srcset');
    const largest = srcset?.split(',').at(-1)?.trim().split(/\s+/)[0];
    const src = largest ?? img.attr('data-src') ?? img.attr('src');
    if (src) images.push(src);
  });
  const og = $('meta[property="og:image"]').attr('content');
  if (og) images.push(og);
  const text = $('main').text().replace(/\s+/g, ' ') || $('body').text().replace(/\s+/g, ' ');
  return { images: uniqueGallery(images, url), modelNote: text.match(/.{0,30}model\s+(?:is|wears|wearing|height|measures).{0,180}/i)?.[0] };
}
export async function fetchStockistGallery(pageUrl: string) {
  const start = performance.now();
  const url = new URL(pageUrl); url.hash = '';
  for (const key of [...url.searchParams.keys()]) if (/^(?:utm_|fbclid|gclid)/.test(key)) url.searchParams.delete(key);
  const cleanUrl = url.href.replace(/\/$/, '');
  const signal = AbortSignal.timeout(8000);
  async function fetchPage(target: string) {
    const response = await fetch(target, { headers: { 'user-agent': 'Mozilla/5.0' }, signal });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return response;
  }
  let jsonError: string | undefined;
  if (url.pathname.includes('/products/')) {
    try {
      const jsonUrl = new URL(cleanUrl); jsonUrl.pathname += '.json';
      const response = await fetchPage(jsonUrl.href);
      const product = z.object({ product: shopifyProduct }).parse(await response.json()).product;
      const images = uniqueGallery(product.images.map(image => image.src), cleanUrl);
      if (images.length) {
        const text = load(product.body_html ?? '').text().replace(/\s+/g, ' ');
        return { url: cleanUrl, title: product.title, images, method: 'shopify-json', modelNote: text.match(/.{0,30}model\s+(?:is|wears|wearing|height|measures).{0,180}/i)?.[0], latencyMs: Math.round(performance.now() - start) };
      }
    } catch (error) { jsonError = String(error); }
  }
  const response = await fetchPage(cleanUrl);
  const html = await response.text();
  const gallery = extractGalleryHtml(html, response.url);
  if (!gallery.images.length) throw new Error(`No product gallery images${jsonError ? `; JSON attempt: ${jsonError}` : ''}`);
  return { url: response.url, title: load(html)('title').text(), ...gallery, method: 'html', latencyMs: Math.round(performance.now() - start), jsonError };
}
