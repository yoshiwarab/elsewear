import { parse } from "node-html-parser";
import { productFromMetadata } from "../extension/src/content/extract";
import { gallerySelector, galleryImageSource } from "../extension/src/shared/product-data";
export async function extract(url: string) {
  const response = await fetch(url, { signal: AbortSignal.timeout(20000) });
  if (response.status !== 200)
    throw new Error(`Target returned HTTP ${response.status}`);
  const html = await response.text(),
    root = parse(html);
  const jsonLd: unknown[] = [];
  for (const script of root.querySelectorAll(
    'script[type="application/ld+json"]',
  ))
    try {
      jsonLd.push(JSON.parse(script.textContent));
    } catch {}
  const gallery = root
    .querySelectorAll(gallerySelector)
    .find((el) => el.querySelector("img"));
  const domImages: string[] = [];
  if (gallery)
    for (const img of gallery.querySelectorAll("img")) {
      if (
        img.closest(
          'product-recommendations, [class*="recommend"], [class*="related"]',
        )
      )
        continue;
      const w = Number(img.getAttribute("width")),
        h = Number(img.getAttribute("height"));
      if ((w > 0 && w < 100) || (h > 0 && h < 100)) continue;
      const src = galleryImageSource(img);
      if (src) domImages.push(src);
    }
  const meta = (key: string) =>
    root.querySelector(`meta[property="${key}"]`)?.getAttribute("content");
  const product = productFromMetadata({
    jsonLd,
    url,
    canonical: root
      .querySelector('link[rel="canonical"]')
      ?.getAttribute("href"),
    ogTitle: meta("og:title"),
    ogImage: meta("og:image"),
    ogType: meta("og:type"),
    vendor: meta("product:brand"),
    domImages,
  });
  if (!product) throw new Error("Production productFromMetadata returned null");
  return { product, html, status: response.status, finalUrl: response.url };
}
