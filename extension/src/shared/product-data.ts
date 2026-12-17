import * as z from 'zod/mini';
export const jsonLdProductSchema = z.object({
  '@type': z.union([z.string(), z.array(z.string())]), name: z.string(),
  brand: z.optional(z.union([z.string(), z.object({ name: z.string() })])),
  sku: z.optional(z.union([z.string(), z.number()])), mpn: z.optional(z.string()),
  category: z.optional(z.union([z.string(), z.array(z.string())])),
  image: z.optional(z.unknown()), hasVariant: z.optional(z.array(z.unknown())),
});
export function collectProducts(value: unknown): z.infer<typeof jsonLdProductSchema>[] {
  if (Array.isArray(value)) return value.flatMap(collectProducts);
  if (!value || typeof value !== 'object') return [];
  const parsed = jsonLdProductSchema.safeParse(value);
  if (parsed.success && [parsed.data['@type']].flat().some(type => ['Product', 'ProductGroup'].includes(type))) return [parsed.data];
  return ['@graph', 'mainEntity'].flatMap(key => key in value ? collectProducts(Reflect.get(value, key)) : []);
}
export function imageStrings(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.flatMap(imageStrings);
  if (!value || typeof value !== 'object') return [];
  for (const key of ['src', 'url', 'contentUrl', 'originalSrc', 'original', 'secure_url']) {
    if (key in value) { const images = imageStrings(Reflect.get(value, key)); if (images.length) return images; }
  }
  return ['edges', 'nodes', 'node', 'previewImage', 'image'].flatMap(key => key in value ? imageStrings(Reflect.get(value, key)) : []);
}
export const gallerySelector = 'media-gallery, [id^="ProductGallery"], [id^="product-gallery"], .product__media-wrapper, .product__media-list, .product-gallery, .product-images, .product__images, [data-product-media], [data-product-images], [class*="ProductGallery"], [class*="product-gallery"], [class*="product__gallery"], [class*="productMainImage"], [id*="thumbWrap"]';

export function galleryImageSource(img: { getAttribute: (name: string) => string | null | undefined }): string | undefined {
  const srcset = img.getAttribute('data-srcset') || img.getAttribute('srcset');
  const largest = srcset && !srcset.trim().startsWith('data:') ? srcset.split(',').at(-1)?.trim().split(/\s+/)[0] : undefined;
  return largest || img.getAttribute('data-src') || img.getAttribute('src') || undefined;
}

type GalleryImage = { getAttribute: (name: string) => string | null | undefined; closest: (selector: string) => unknown };
// Works on DOM elements (content script) and node-html-parser elements (background), so both read galleries alike.
export function galleryImageSources(images: Iterable<GalleryImage>, excluded: string): string[] {
  const sources: string[] = [];
  for (const img of images) {
    if (img.closest(excluded)) continue;
    const width = Number(img.getAttribute('width')), height = Number(img.getAttribute('height'));
    if ((width > 0 && width < 100) || (height > 0 && height < 100)) continue;
    const src = galleryImageSource(img);
    if (src) sources.push(src);
  }
  return sources;
}
