import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { runPipeline } from '../src/background/pipeline';
import { defaultSettings, type LookupState, type PageProduct } from '../src/shared/types';

const product: PageProduct = {
  url: 'https://shop.test/products/coat', canonicalUrl: 'https://shop.test/products/coat', storeDomain: 'shop.test', brand: 'Brand', title: 'Coat',
  galleryImages: ['https://shop.test/coat-1.jpg', 'https://shop.test/coat-2.jpg'],
};
const settings = { ...defaultSettings, provider: 'fal' as const, apiKey: 'test-key' };
const providerReply = (output: unknown, cost: number) => new Response(JSON.stringify({ output: JSON.stringify(output), usage: { cost } }));

class FakeCanvas {
  constructor(public width: number, public height: number) {}
  getContext() { return new Proxy({}, { get: () => () => {}, set: () => true }); }
  async convertToBlob() { return new Blob([new Uint8Array([1, 2, 3])], { type: 'image/jpeg' }); }
}
const originals = { OffscreenCanvas: Reflect.get(globalThis, 'OffscreenCanvas'), createImageBitmap: Reflect.get(globalThis, 'createImageBitmap') };
beforeEach(() => {
  Reflect.set(globalThis, 'OffscreenCanvas', FakeCanvas);
  Reflect.set(globalThis, 'createImageBitmap', async () => ({ width: 600, height: 800, close() {} }));
});
afterEach(() => {
  Reflect.set(globalThis, 'OffscreenCanvas', originals.OffscreenCanvas);
  Reflect.set(globalThis, 'createImageBitmap', originals.createImageBitmap);
});

function stubNetwork(search: () => Promise<Response>) {
  return spyOn(globalThis, 'fetch').mockImplementation((async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === 'https://fal.run/openrouter/router/vision') return providerReply({ hasModelShot: true, modelImageIndices: [2], reason: 'worn by a model' }, .001);
    if (url === 'https://fal.run/openrouter/router') return search();
    return new Response(new Blob([new Uint8Array(64)]), { headers: { 'content-type': 'image/jpeg' } });
  }) as typeof fetch);
}

describe('gallery that already has model photos', () => {
  test('shows the result before the stockist search finishes and reports the search cost', async () => {
    let releaseSearch!: () => void;
    const searchDone = new Promise<void>(resolve => { releaseSearch = resolve; });
    const fetchMock = stubNetwork(async () => { await searchDone; return providerReply({ urls: [] }, .02); });
    try {
      const updates: LookupState[] = [];
      let shown!: () => void;
      const shownEarly = new Promise<void>(resolve => { shown = resolve; });
      const run = runPipeline(product, settings, false, state => { updates.push(state); if (state.status === 'has_model_already') shown(); });
      await Promise.race([shownEarly, run]);
      expect(updates.map(state => state.status)).toContain('has_model_already');
      releaseSearch();
      const result = await run;
      expect(result.status).toBe('has_model_already');
      expect(result.status === 'has_model_already' && result.costUsd).toBeCloseTo(.021);
    } finally { fetchMock.mockRestore(); }
  });
  test('still returns the gallery result when the stockist search fails', async () => {
    const fetchMock = stubNetwork(async () => new Response('{}', { status: 500 }));
    try {
      const result = await runPipeline(product, settings, false, () => {});
      expect(result).toMatchObject({ status: 'has_model_already', modelImageIndices: [2], costUsd: .001 });
    } finally { fetchMock.mockRestore(); }
  });
});
