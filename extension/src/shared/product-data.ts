import { z } from 'zod';
export const jsonLdProductSchema = z.object({
  '@type': z.union([z.string(), z.array(z.string())]), name: z.string(),
  brand: z.union([z.string(), z.object({ name: z.string() })]).optional(),
  sku: z.union([z.string(), z.number()]).optional(), mpn: z.string().optional(),
  category: z.union([z.string(), z.array(z.string())]).optional(),
  image: z.unknown().optional(), hasVariant: z.array(z.unknown()).optional(),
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
