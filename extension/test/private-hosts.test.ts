import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { loadImage } from '../src/background/contact-sheet';
import { fetchStockistGallery } from '../src/background/stockists';
import { fetchPublic } from '../src/shared/urls';

// fetch stub that answers every request as if it came from finalUrl, as after a redirect.
function serveFrom(finalUrl: (requested: string) => string, body: () => BodyInit, contentType: string) {
  return spyOn(globalThis, 'fetch').mockImplementation((async (input: RequestInfo | URL) => {
    const response = new Response(body(), { headers: { 'content-type': contentType } });
    Object.defineProperty(response, 'url', { value: finalUrl(String(input)) });
    return response;
  }) as typeof fetch);
}
// fetch stub for redirect: 'manual': answers from a table of redirects, else 200 with the body.
function redirectTable(redirects: Record<string, string>, body: () => BodyInit, contentType: string) {
  return spyOn(globalThis, 'fetch').mockImplementation((async (input: RequestInfo | URL, init?: RequestInit) => {
    const requested = String(input), location = redirects[requested];
    if (location) {
      if (init?.redirect !== 'manual') throw new Error('Expected a manual redirect request');
      return new Response(null, { status: 302, headers: { location } });
    }
    const response = new Response(body(), { headers: { 'content-type': contentType } });
    Object.defineProperty(response, 'url', { value: requested });
    return response;
  }) as typeof fetch);
}
const requestedUrls = (mock: { mock: { calls: unknown[][] } }) => mock.mock.calls.map(call => String(call[0]));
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
  test('a redirect to a private host is refused before that host is ever requested', async () => {
    const fetchMock = redirectTable({ 'https://cdn.boutique.test/coat.jpg': 'http://192.168.1.10/coat.jpg' }, image, 'image/jpeg');
    try {
      await expect(loadImage('https://cdn.boutique.test/coat.jpg')).rejects.toThrow('public websites');
      expect(requestedUrls(fetchMock)).toEqual(['https://cdn.boutique.test/coat.jpg']);
    } finally { fetchMock.mockRestore(); }
  });
  test('every hop of a redirect chain is checked before it is requested', async () => {
    const fetchMock = redirectTable({
      'https://boutique.test/products/coat': 'https://www.boutique.test/products/coat',
      'https://www.boutique.test/products/coat': 'http://localhost:8080/products/coat',
    }, productPage, 'text/html');
    try {
      await expect(fetchPublic('https://boutique.test/products/coat', {})).rejects.toThrow('public websites');
      expect(requestedUrls(fetchMock)).toEqual(['https://boutique.test/products/coat', 'https://www.boutique.test/products/coat']);
    } finally { fetchMock.mockRestore(); }
  });
  test('public redirects are followed, relative locations included, up to five hops', async () => {
    const fetchMock = redirectTable({ 'https://boutique.test/products/coat': '/en/products/coat' }, productPage, 'text/html');
    try {
      const response = await fetchPublic('https://boutique.test/products/coat', {});
      expect(response.url).toBe('https://boutique.test/en/products/coat');
    } finally { fetchMock.mockRestore(); }
    const loop = redirectTable(Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map(n => [`https://boutique.test/${n}`, `https://boutique.test/${n + 1}`])), productPage, 'text/html');
    try {
      await expect(fetchPublic('https://boutique.test/0', {})).rejects.toThrow('Too many redirects');
      expect(loop).toHaveBeenCalledTimes(6);
    } finally { loop.mockRestore(); }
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
