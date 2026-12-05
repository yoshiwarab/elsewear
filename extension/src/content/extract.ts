import { collectProducts, gallerySelector, galleryImageSource, imageStrings, jsonLdProductSchema } from '../shared/product-data';
import { cleanUrl, uniqueImages } from '../shared/urls';
import type { PageProduct } from '../shared/types';

const boutiques = /(?:^|\.)(?:shopcanoeclub\.com|mohawkgeneralstore\.com|tres-bien\.com|plus81\.id|plus81\.store|plus81\.com|ssense\.com)$/i;
const clothing = /\b(?:apparel|clothing|shirt|tee|t-shirt|trouser|pant|jean|denim|coat|jacket|blazer|knit|sweater|jumper|cardigan|dress|skirt|shorts|hoodie|sweatshirt|vest|parka|trench|pullover|suit|outerwear|footwear|shoe|boot|sandal|sneaker)\b/i;
const looseClothing = /\btop\b/i;
const nonClothing = /\b(?:book|books|furniture|chair|table|lamp|candle|vase|homeware|electronics|laptop|phone|headphone|television|sofa|rug|plate|bowl|perfume|fragrance|skincare)\b/i;
export function isClothingProduct(title: string, category: string, domain: string): boolean {
  if (nonClothing.test(category)) return false;
  if (clothing.test(category)) return true;
  if (nonClothing.test(title) && !clothing.test(title)) return false;
  return boutiques.test(domain) || clothing.test(title) || (looseClothing.test(title) && !nonClothing.test(title));
}
export function productFromMetadata(input: { jsonLd: unknown[]; url: string; canonical?: string; ogTitle?: string; ogImage?: string; ogType?: string; vendor?: string; domImages: string[] }): PageProduct | null {
  const data = input.jsonLd.flatMap(collectProducts)[0];
  const parsedUrl = new URL(input.url);
  if (/\/(?:collections?|categor(?:y|ies)|search)(?:\/|$)/i.test(parsedUrl.pathname) && !/\/products?\//i.test(parsedUrl.pathname)) return null;
  const hasShopifyImage = [...input.domImages, input.ogImage ?? ''].some(image => {
    try { const url = new URL(image, input.url); return url.hostname === 'cdn.shopify.com' || url.pathname.includes('/cdn/shop/'); } catch { return false; }
  });
  const fallback = parsedUrl.pathname.includes('/products/') && !!input.ogTitle && (input.domImages.length > 0 || !!input.ogImage) && (/product/i.test(input.ogType ?? '') || hasShopifyImage);
  if (!data && !fallback) return null;
  const variants = data?.hasVariant?.flatMap(value => { const result = jsonLdProductSchema.safeParse(value); return result.success ? [result.data] : []; }) ?? [];
  const title = data?.name || input.ogTitle || '';
  const category = [data?.category ?? ''].flat().join(' ');
  if (!title || !isClothingProduct(title, category, parsedUrl.hostname)) return null;
  const images = uniqueImages([...input.domImages, ...imageStrings(data?.image), ...variants.flatMap(v => imageStrings(v.image)), ...(input.ogImage ? [input.ogImage] : [])], input.url).slice(0, 60);
  if (!images.length) return null;
  const canonical = cleanUrl(input.canonical || input.url, input.url) || input.url;
  // A retailer's canonical must describe this retailer, rather than point the cache at a different site.
  const baseCanonical = new URL(canonical).hostname === parsedUrl.hostname ? canonical : cleanUrl(input.url) || input.url;
  const variant = parsedUrl.searchParams.get('variant');
  const canonicalUrlObj = new URL(baseCanonical);
  if (variant && !canonicalUrlObj.searchParams.has('variant')) canonicalUrlObj.searchParams.set('variant', variant);
  const canonicalUrl = canonicalUrlObj.href;
  return {
    url: input.url, canonicalUrl, storeDomain: parsedUrl.hostname.replace(/^www\./, ''), title,
    brand: typeof data?.brand === 'string' ? data.brand : data?.brand?.name || input.vendor || '',
    sku: (data?.sku ?? variants[0]?.sku)?.toString(), styleCode: data?.mpn ?? variants[0]?.mpn,
    galleryImages: images,
  };
}
export function extractProduct(document: Document, url: string): { product: PageProduct; gallery: Element | null } | null {
  const jsonLd: unknown[] = [];
  for (const script of document.querySelectorAll('script[type="application/ld+json"]')) {
    try { jsonLd.push(JSON.parse(script.textContent ?? '')); } catch { /* Ignore malformed unrelated structured data. */ }
  }
  const gallery = [...document.querySelectorAll(gallerySelector)].find(element => element.querySelector('img')) ?? null;
  const domImages: string[] = [];
  if (gallery) for (const img of gallery.querySelectorAll('img')) {
    if (img.closest('product-recommendations, [class*="recommend"], [class*="related"]')) continue;
    const width = Number(img.getAttribute('width')), height = Number(img.getAttribute('height'));
    if ((width > 0 && width < 100) || (height > 0 && height < 100)) continue;
    const src = galleryImageSource(img);
    if (src) domImages.push(src);
  }
  const meta = (property: string) => document.querySelector(`meta[property="${property}"]`)?.getAttribute('content') || undefined;
  const product = productFromMetadata({ jsonLd, url, canonical: document.querySelector('link[rel="canonical"]')?.getAttribute('href') || undefined, ogTitle: meta('og:title'), ogImage: meta('og:image'), ogType: meta('og:type'), vendor: meta('product:brand'), domImages });
  if (!product) return null;
  const mainImage = [...document.querySelectorAll('main img')].find(img => {
    const src = cleanUrl(img.getAttribute('src') || '', url, true);
    return src && product.galleryImages.includes(src);
  });
  return { product, gallery: gallery || mainImage?.parentElement || null };
}
