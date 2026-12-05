import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { loadImage } from '../src/background/contact-sheet';
import { fetchStockistGallery } from '../src/background/stockists';

// fetch stub that answers every request as if it came from finalUrl, as after a redirect.
function serveFrom(finalUrl: (requested: string) => string, body: () => BodyInit, contentType: string) {
  return spyOn(globalThis, 'fetch').mockImplementation((async (input: RequestInfo | URL) => {
    const response = new Response(body(), { headers: { 'content-type': contentType } });
    Object.defineProperty(response, 'url', { value: finalUrl(String(input)) });
    return response;
  }) as typeof fetch);
}
const image = () => new Blob([new Uint8Array(64)]);
const productPage = () => '<html><head><meta property="og:image" content="https://boutique.test/coat.jpg"></head><body></body></html>';

const originalBitmap = Reflect.get(globalThis, 'createImageBitmap');
beforeEach(() => { Reflect.set(globalThis, 'createImageBitmap', async () => ({ width: 600, height: 800, close() {} })); });
afterEach(() => { Reflect.set(globalThis, 'createImageBitmap', originalBitmap); });

describe('background fetches stay on public hosts', () => {
  test('image URLs on private hosts are never fetched', async () => {
    const fetchMock = serveFrom(url => url, image, 'image/jpeg');
    try {
      for (const url of ['http://192.168.1.10/coat.jpg', 'http://localhost:3000/coat.jpg', 'https://router.lan/coat.jpg']) {
        await expect(loadImage(url)).rejects.toThrow();
      }
      expect(fetchMock).not.toHaveBeenCalled();
      expect((await loadImage('https://cdn.boutique.test/coat.jpg')).imageUrl).toBe('https://cdn.boutique.test/coat.jpg');
    } finally { fetchMock.mockRestore(); }
  });
  test('images that redirect to a private host are rejected', async () => {
    const fetchMock = serveFrom(() => 'http://127.0.0.1/coat.jpg', image, 'image/jpeg');
    try { await expect(loadImage('https://cdn.boutique.test/coat.jpg')).rejects.toThrow(); }
    finally { fetchMock.mockRestore(); }
  });
  test('stockist pages that redirect to a private host are rejected', async () => {
    const fetchMock = serveFrom(() => 'https://10.0.0.5/products/coat', productPage, 'text/html');
    try { await expect(fetchStockistGallery('https://boutique.test/products/coat')).rejects.toThrow(); }
    finally { fetchMock.mockRestore(); }
    const publicMock = serveFrom(url => url, productPage, 'text/html');
    try { expect((await fetchStockistGallery('https://boutique.test/products/coat')).map(candidate => candidate.imageUrl)).toEqual(['https://boutique.test/coat.jpg']); }
    finally { publicMock.mockRestore(); }
  });
});
