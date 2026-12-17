import sharp from "sharp";
import { sheetThumbnailUrl } from "../extension/src/shared/urls";
import { recordSheet } from "./hooks";
export type Bitmap = {
  bytes: Buffer;
  width: number;
  height: number;
  /** Image URL the bitmap was loaded from; lets the eval name each contact-sheet tile. */
  sourceUrl?: string;
  close: () => void;
};
export type LoadedImage = { imageUrl: string; bitmap: Bitmap };
export async function loadImage(
  imageUrl: string,
  thumbWidth?: number,
): Promise<LoadedImage> {
  const signal = AbortSignal.timeout(8000);
  async function fetchBytes(url: string) {
    const r = await fetch(url, { signal, credentials: "omit" });
    if (!r.ok || !r.headers.get("content-type")?.startsWith("image/"))
      throw Error("A product image could not be fetched.");
    return Buffer.from(await r.arrayBuffer());
  }
  const thumb = thumbWidth ? sheetThumbnailUrl(imageUrl, thumbWidth) : imageUrl;
  let bytes: Buffer = await fetchBytes(thumb).catch((e) => {
    if (thumb === imageUrl) throw e;
    return fetchBytes(imageUrl);
  });
  if (bytes.length > 15000000)
    throw Error("A product image is larger than 15 MB.");
  const meta = await sharp(bytes).metadata();
  let width = meta.width ?? 0,
    height = meta.height ?? 0;
  if (width < 200 || height < 200) throw Error("Product image is too small.");
  const scale = Math.min(1, 640 / Math.max(width, height));
  if (scale !== 1) {
    width = Math.round(width * scale);
    height = Math.round(height * scale);
    bytes = await sharp(bytes).resize(width, height).png().toBuffer();
  }
  return { imageUrl, bitmap: { bytes, width, height, sourceUrl: imageUrl, close() {} } };
}
export async function contactSheet(
  items: { bitmap: Bitmap; label: string; target?: boolean }[],
): Promise<string> {
  if (!items.length) throw Error("There are no images to check.");
  const width = 256,
    height = 336,
    columns = Math.min(4, items.length),
    canvasWidth = columns * width,
    canvasHeight = Math.ceil(items.length / columns) * height;
  const composites: sharp.OverlayOptions[] = [];
  for (const [item, index] of items.map(
    (item, index) => [item, index] as const,
  )) {
    const x = (index % columns) * width,
      y = Math.floor(index / columns) * height;
    const label = item.label
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;");
    composites.push({
      input: Buffer.from(
        `<svg width="256" height="336"><rect x="2" y="2" width="252" height="332" fill="white"/><rect x="4" y="4" width="248" height="328" fill="none" stroke="${item.target ? "#db4600" : "#d7d7d4"}" stroke-width="${item.target ? 7 : 1}"/><text x="14" y="31" font-family="sans-serif" font-size="14" font-weight="bold" textLength="${Math.min(228, item.label.length * 8)}" lengthAdjust="spacingAndGlyphs">${label}</text></svg>`,
      ),
      left: x,
      top: y,
    });
    const scale = Math.min(
        (width - 24) / item.bitmap.width,
        (height - 62) / item.bitmap.height,
      ),
      w = Math.max(1, Math.round(item.bitmap.width * scale)),
      h = Math.max(1, Math.round(item.bitmap.height * scale));
    composites.push({
      input: await sharp(item.bitmap.bytes).resize(w, h).png().toBuffer(),
      left: x + Math.round((width - w) / 2),
      top: y + 49 + Math.round((height - 62 - h) / 2),
    });
  }
  const bytes = await sharp({
    create: {
      width: canvasWidth,
      height: canvasHeight,
      channels: 3,
      background: "#eeeeec",
    },
  })
    .composite(composites)
    .jpeg({ quality: 78 })
    .toBuffer();
  const dataUrl = `data:image/jpeg;base64,${bytes.toString("base64")}`;
  recordSheet(
    dataUrl,
    items.map((item) => item.bitmap.sourceUrl ?? ""),
  );
  return dataUrl;
}
