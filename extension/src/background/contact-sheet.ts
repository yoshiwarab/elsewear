import { fetchPublic, sheetThumbnailUrl } from '../shared/urls';

export type LoadedImage = { imageUrl: string; bitmap: ImageBitmap };
export async function loadImage(imageUrl: string, thumbWidth?: number): Promise<LoadedImage> {
  const signal = AbortSignal.timeout(8_000);
  async function fetchBlob(url: string) {
    const response = await fetchPublic(url, { signal, credentials: 'omit' });
    if (!response.ok || !response.headers.get('content-type')?.startsWith('image/')) throw new Error('A product image could not be fetched.');
    return response.blob();
  }
  const thumbnailUrl = thumbWidth ? sheetThumbnailUrl(imageUrl, thumbWidth) : imageUrl;
  const blob = await fetchBlob(thumbnailUrl).catch(error => {
    if (thumbnailUrl === imageUrl) throw error;
    return fetchBlob(imageUrl);
  });
  if (blob.size > 15_000_000) throw new Error('A product image is larger than 15 MB.');
  const bitmap = await createImageBitmap(blob);
  if (bitmap.width < 200 || bitmap.height < 200) { bitmap.close(); throw new Error('Product image is too small.'); }
  const scale = Math.min(1, 640 / Math.max(bitmap.width, bitmap.height));
  if (scale === 1) return { imageUrl, bitmap };
  try {
    const resized = await createImageBitmap(bitmap, { resizeWidth: Math.round(bitmap.width * scale), resizeHeight: Math.round(bitmap.height * scale), resizeQuality: 'medium' });
    return { imageUrl, bitmap: resized };
  } finally { bitmap.close(); }
}
export async function contactSheet(items: { bitmap: ImageBitmap; label: string; target?: boolean }[]): Promise<string> {
  if (!items.length) throw new Error('There are no images to check.');
  const columns = Math.min(4, items.length), width = 256, height = 336;
  const canvas = new OffscreenCanvas(columns * width, Math.ceil(items.length / columns) * height);
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Image rendering is unavailable.');
  context.fillStyle = '#eeeeec'; context.fillRect(0, 0, canvas.width, canvas.height);
  items.forEach((item, index) => {
    const x = (index % columns) * width, y = Math.floor(index / columns) * height;
    context.fillStyle = '#fff'; context.fillRect(x + 2, y + 2, width - 4, height - 4);
    context.strokeStyle = item.target ? '#db4600' : '#d7d7d4'; context.lineWidth = item.target ? 7 : 1;
    context.strokeRect(x + 4, y + 4, width - 8, height - 8);
    context.fillStyle = '#111'; context.font = 'bold 14px sans-serif';
    context.fillText(item.label, x + 14, y + 31, width - 28);
    const scale = Math.min((width - 24) / item.bitmap.width, (height - 62) / item.bitmap.height);
    const w = item.bitmap.width * scale, h = item.bitmap.height * scale;
    context.drawImage(item.bitmap, x + (width - w) / 2, y + 49 + (height - 62 - h) / 2, w, h);
  });
  const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.78 });
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 8192) binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
  return `data:image/jpeg;base64,${btoa(binary)}`;
}
