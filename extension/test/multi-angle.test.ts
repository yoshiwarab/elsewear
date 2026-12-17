import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { modelTitle, MULTI_ANGLE_TARGET, runPipeline } from '../src/background/pipeline';
import { adjacentCandidates, extractGalleryHtml, type Candidate } from '../src/background/stockists';
import { imageKey } from '../src/shared/urls';
import { defaultSettings, type LookupState, type PageProduct } from '../src/shared/types';

const candidate = (imageUrl: string, page = 'https://a.test/products/coat'): Candidate => ({ imageUrl, sourcePageUrl: page, sourceDomain: new URL(page).hostname });
const page = (prefix: string, count: number, host = 'a.test') =>
  Array.from({ length: count }, (_, index) => candidate(`https://img.${host}/${prefix}${index}.jpg`, `https://${host}/products/coat`));

describe('adjacentCandidates', () => {
  test('tries the slots next to the matched photo first: idx+1, idx-1, idx+2, idx-2, ...', () => {
    const list = page('a', 10);
    const picked = adjacentCandidates([list], [{ imageUrl: list[5]!.imageUrl }], new Set(), 8);
    expect(picked.map(entry => entry.imageUrl.split('/').pop())).toEqual(['a6.jpg', 'a4.jpg', 'a7.jpg', 'a3.jpg', 'a8.jpg', 'a2.jpg', 'a9.jpg', 'a1.jpg']);
  });
  test('skips checked photos, matched photos and pages that produced no match', () => {
    const winning = page('a', 6), other = page('b', 6, 'b.test');
    const checked = new Set([winning[1]!, winning[3]!, winning[4]!].map(entry => imageKey(entry.imageUrl)));
    const picked = adjacentCandidates([other, winning], [{ imageUrl: winning[2]!.imageUrl }], checked, 8);
    expect(picked.map(entry => entry.imageUrl.split('/').pop())).toEqual(['a0.jpg', 'a5.jpg']);
  });
  test('returns nothing when the winning page has no unchecked photos left', () => {
    const list = page('a', 3);
    expect(adjacentCandidates([list], [{ imageUrl: list[0]!.imageUrl }], new Set(list.map(entry => imageKey(entry.imageUrl))), 8)).toEqual([]);
  });
  test('shares the budget across winning pages and respects the limit', () => {
    const a = page('a', 8), b = page('b', 8, 'b.test');
    const picked = adjacentCandidates([a, b], [{ imageUrl: a[0]!.imageUrl }, { imageUrl: b[7]!.imageUrl }], new Set(), 4);
    expect(picked.map(entry => entry.imageUrl.split('/').pop())).toEqual(['a1.jpg', 'b6.jpg', 'a2.jpg', 'b5.jpg']);
  });
  test('ranks detail shots after on-body neighbours at the same distance', () => {
    const list = [candidate('https://img.a.test/0.jpg'), candidate('https://img.a.test/pocket-detail.jpg'), candidate('https://img.a.test/2.jpg'), candidate('https://img.a.test/3.jpg')];
    const picked = adjacentCandidates([list], [{ imageUrl: list[2]!.imageUrl }], new Set(), 8);
    expect(picked.map(entry => entry.imageUrl.split('/').pop())).toEqual(['3.jpg', 'pocket-detail.jpg', '0.jpg']);
  });
});

describe('stockist gallery noise guard', () => {
  const productUrl = 'https://dry-goods.test/product/neo-jacket-in-light-indigo/';
  const carousel = Array.from({ length: 12 }, (_, index) => `
    <div class="product" id="product-${100 + index}"><div class="img">
      <a href="https://dry-goods.test/product/other-${index}/" class="primary-img"><picture><img src="/images_products/pt/${100 + index}_pt.jpg" width="550" alt="Other ${index}"></picture></a>
    </div></div>`).join('');
  const html = `<html><head><meta property="og:title" content="Cottle &quot;Neo&quot; Jacket in Light Indigo"><meta property="og:image" content="https://dry-goods.test/images_products/pm/1_main_pm.jpg"></head><body>
    <div class="imgs-col">
      <div class="image"><picture><img src="/images_products/pm/1_main_pm.jpg" width="688" alt="Cottle Neo Jacket in Light Indigo	"></picture></div>
      <div class="image"><picture><img src="/images_products/pm/1_side_pm.jpg" width="688" alt="Cottle Neo Jacket in Light Indigo"></picture></div>
      <div class="image"><a href="/images_products/po/1_back_orig.jpg"><img src="/images_products/pm/1_back_pm.jpg" width="688" alt="Cottle Neo Jacket in Light Indigo - 3"></a></div>
    </div>
    <div id="pdp-related"><div class="wp-block-product-gallery has-carousel"><div class="slider-track products">${carousel}</div></div></div>
  </body></html>`;
  test('drops a related-products carousel that reuses gallery class names, and recovers the real gallery by its alt text', () => {
    expect(extractGalleryHtml(html, productUrl).images).toEqual([
      'https://dry-goods.test/images_products/pm/1_main_pm.jpg',
      'https://dry-goods.test/images_products/pm/1_side_pm.jpg',
      'https://dry-goods.test/images_products/pm/1_back_pm.jpg',
    ]);
  });
  test('recovers photos that share og:image\'s folder and product-id prefix when alt text is store-curated', () => {
    const page = `<html><head><meta property="og:title" content="Dear Denim Jacket in Dark Indigo"><meta property="og:image" content="https://dry-goods.test/images_products/pm/73036_316299_pm.jpg"></head><body>
      <div class="imgs-col">${['316299', '316297', '316294'].map(id => `<img src="/images_products/pm/73036_${id}_pm.jpg" alt="Oversized Jacket Medium Wash">`).join('')}</div>
      <img src="/images_products/pm/99999_1_pm.jpg" alt="Something else"><img src="/wp-content/uploads/banner.jpg">
      <div class="other-prods"><a href="/product/another/"><img src="/images_products/pm/73036_9_pm.jpg"></a></div>
    </body></html>`;
    expect(extractGalleryHtml(page, 'https://dry-goods.test/product/dear-denim-jacket-in-dark-indigo/').images.map(src => src.split('/').pop())).toEqual(['73036_316299_pm.jpg', '73036_316297_pm.jpg', '73036_316294_pm.jpg']);
  });
  test('skips gallery-container images that link to another product page but keeps zoom links and self links', () => {
    const gallery = `<div class="product-gallery">
      <a href="/products/coat?variant=1"><img src="https://cdn.test/self.jpg"></a>
      <a href="https://cdn.test/zoom.jpg"><img src="https://cdn.test/zoomed.jpg"></a>
      <a href="/products/another-coat"><img src="https://cdn.test/card.jpg"></a>
      <img src="https://cdn.test/plain.jpg">
    </div>`;
    expect(extractGalleryHtml(gallery, 'https://shop.test/products/coat').images).toEqual(['https://cdn.test/self.jpg', 'https://cdn.test/zoomed.jpg', 'https://cdn.test/plain.jpg']);
  });
  test('names the original image for Shopify {width} lazy-load templates so they dedupe', () => {
    const lazy = `<div class="product-gallery"><img src="https://shop.test/cdn/shop/files/coat-1.jpg"><img data-src="https://shop.test/cdn/shop/files/coat-1_{width}x.jpg"><img data-src="//shop.test/cdn/shop/files/coat-2_%7Bwidth%7Dx.jpg"></div>`;
    expect(extractGalleryHtml(lazy, 'https://shop.test/products/coat').images).toEqual(['https://shop.test/cdn/shop/files/coat-1.jpg', 'https://shop.test/cdn/shop/files/coat-2.jpg']);
  });
});

describe('modelTitle', () => {
  test('drops the colorway suffix for the Tier 2 same-cut search', () => {
    expect(modelTitle('Dear Denim Champetre Bouquet - Sand Beach Sun Fade')).toBe('Dear Denim Champetre Bouquet');
    expect(modelTitle('Organic Denim Jacket in Sun Fade Indigo')).toBe('Organic Denim Jacket');
    expect(modelTitle('Service Trouser')).toBe('Service Trouser');
  });
});

// End-to-end runs of the production pipeline on scripted stockists. The fake verifier "sees" photos: it accepts the
// tiles whose image URLs the scenario labels, so assertions follow what was actually put on each contact sheet.
const product: PageProduct = {
  url: 'https://shop.test/products/coat', canonicalUrl: 'https://shop.test/products/coat', storeDomain: 'shop.test', brand: 'Brand', title: 'Coat - Sand Beach',
  galleryImages: ['https://shop.test/coat-1.jpg'],
};
const settings = { ...defaultSettings, provider: 'fal' as const, apiKey: 'test-key' };
const reply = (output: unknown, cost = .001) => new Response(JSON.stringify({ output: JSON.stringify(output), usage: { cost } }));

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

type Verdict = { kind: 'exact' } | { kind: 'different_colorway'; note?: string };
type Scenario = {
  /** Stockist page URL to its photo URLs, in gallery order. */
  stockists: Record<string, string[]>;
  tier1: string[];
  tier2?: string[] | 'fail';
  verdicts: Record<string, Verdict>;
};
type Event = { type: 'verify'; tiles: string[] } | { type: 'discovery'; tier: 1 | 2; prompt: string } | { type: 'update'; state: LookupState };
function photos(host: string, count: number) { return Array.from({ length: count }, (_, index) => `https://img.${host}/p${index}.jpg`); }
async function run(scenario: Scenario, options: { tier2?: boolean } = {}) {
  const events: Event[] = [];
  let pending: string[] = [];
  const fetchMock = spyOn(globalThis, 'fetch').mockImplementation((async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith('https://fal.run/')) {
      const prompt = String(JSON.parse(String(init?.body)).prompt);
      if (prompt.startsWith('Inspect this product gallery')) return reply({ hasModelShot: false, modelImageIndices: [], reason: 'flat lay' });
      if (prompt.startsWith('You are verifying')) {
        const tiles = pending; pending = [];
        events.push({ type: 'verify', tiles });
        return reply({ matches: tiles.flatMap((tile, index) => {
          const verdict = scenario.verdicts[tile];
          if (!verdict) return [];
          return [{ index: index + 1, confidence: .9, view: 'front', reason: 'neck visible', matchKind: verdict.kind, ...(verdict.kind === 'different_colorway' && verdict.note ? { differenceNote: verdict.note } : {}) }];
        }) });
      }
      const tier = prompt.includes('styling pages') ? 2 : 1;
      events.push({ type: 'discovery', tier, prompt });
      const urls = tier === 1 ? scenario.tier1 : scenario.tier2;
      if (urls === 'fail') return new Response('{}', { status: 500 });
      return reply({ urls: (urls ?? []).map(entry => ({ url: entry })) }, .002);
    }
    const stockist = Object.keys(scenario.stockists).find(pageUrl => url === `${pageUrl}.json`);
    if (stockist) return Response.json({ product: { title: 'Coat', images: scenario.stockists[stockist]!.map(src => ({ src })) } });
    // Image loads start in contact-sheet order, so the next verification's tiles are the photos fetched since the last one.
    if (url.startsWith('https://img.')) pending.push(url);
    return new Response(new Blob([new Uint8Array(64)]), { headers: { 'content-type': 'image/jpeg' } });
  }) as typeof fetch);
  try {
    const result = await runPipeline(product, settings, false, state => events.push({ type: 'update', state }), options);
    return { result, events, verifies: events.flatMap(event => event.type === 'verify' ? [event.tiles] : []) };
  } finally { fetchMock.mockRestore(); }
}
const file = (url: string) => url.replace(/^https:\/\/img\./, '');
const readyUpdates = (events: Event[]) => events.flatMap(event => event.type === 'update' && event.state.status === 'ready' ? [event.state] : []);

describe('matched-stockist follow-up mining', () => {
  const a = photos('a.test', 12), b = photos('b.test', 4);
  const stockists = { 'https://a.test/products/coat': a, 'https://b.test/products/coat': b };
  test('mines the slots next to a thin exact result in one extra verification, after the first photo is shown', async () => {
    const { result, events, verifies } = await run({ stockists, tier1: Object.keys(stockists), verdicts: { [a[7]!]: { kind: 'exact' }, [a[8]!]: { kind: 'exact' }, [a[10]!]: { kind: 'exact' } } });
    expect(verifies).toHaveLength(3);
    // Waves 1 and 2 sample galleries round-robin; the follow-up sheet holds only the winning page's unchecked neighbours.
    expect(verifies[2]!.map(file)).toEqual(['a.test/p8.jpg', 'a.test/p9.jpg', 'a.test/p10.jpg', 'a.test/p11.jpg']);
    const checkedBefore = new Set(verifies.slice(0, 2).flat());
    expect(verifies[2]!.some(tile => checkedBefore.has(tile))).toBe(false);
    // The first ready update comes before the follow-up starts, so first-photo latency is unchanged.
    const firstReady = events.findIndex(event => event.type === 'update' && event.state.status === 'ready');
    const followUp = events.findIndex(event => event.type === 'verify' && event.tiles.includes(a[8]!));
    expect(firstReady).toBeGreaterThan(-1);
    expect(firstReady).toBeLessThan(followUp);
    expect(readyUpdates(events).map(state => state.status === 'ready' && state.matches.length)).toEqual([1, 3]);
    expect(result).toMatchObject({ status: 'ready', matchKind: 'exact', tierUsed: 1, tier1Matched: true });
    expect(result.status === 'ready' && result.matches.map(match => file(match.imageUrl))).toEqual(['a.test/p7.jpg', 'a.test/p8.jpg', 'a.test/p10.jpg']);
    expect(result.status === 'ready' && result.matches.every(match => match.matchKind === 'exact')).toBe(true);
    expect(result.status === 'ready' && result.totalCostUsd).toBeCloseTo(.002 + .001 * 4);
  });
  test(`skips the follow-up once there are ${MULTI_ANGLE_TARGET} exact photos`, async () => {
    const verdicts = Object.fromEntries([a[3]!, a[4]!, a[5]!, a[6]!].map(url => [url, { kind: 'exact' as const }]));
    const { result, verifies } = await run({ stockists, tier1: Object.keys(stockists), verdicts });
    expect(verifies).toHaveLength(2);
    expect(result.status === 'ready' && result.matches).toHaveLength(4);
  });
  test('skips the follow-up when the winning page has no unchecked photos left', async () => {
    const small = { 'https://a.test/products/coat': photos('a.test', 3), 'https://b.test/products/coat': photos('b.test', 3) };
    const { result, verifies } = await run({ stockists: small, tier1: Object.keys(small), verdicts: { [small['https://a.test/products/coat']![1]!]: { kind: 'exact' } } });
    expect(verifies).toHaveLength(1);
    expect(result).toMatchObject({ status: 'ready', matchKind: 'exact' });
  });
  test('never mines more angles from same-cut photos', async () => {
    const { verifies, result } = await run({ stockists, tier1: Object.keys(stockists), tier2: [], verdicts: { [a[7]!]: { kind: 'different_colorway', note: 'Darker wash' } } });
    expect(verifies).toHaveLength(2);
    expect(result).toMatchObject({ status: 'ready', matchKind: 'different_colorway' });
  });
});

describe('exact-first colorway precedence', () => {
  const a = photos('a.test', 4), b = photos('b.test', 4), c = photos('c.test', 4);
  const tier1 = { 'https://a.test/products/coat': a, 'https://b.test/products/coat': b };
  const all = { ...tier1, 'https://c.test/products/coat-indigo': c };
  test('drops same-cut photos once an exact photo is found', async () => {
    const { result, events } = await run({ stockists: tier1, tier1: Object.keys(tier1), verdicts: { [a[1]!]: { kind: 'different_colorway', note: 'Indigo wash' }, [b[1]!]: { kind: 'exact' } } });
    expect(result).toMatchObject({ status: 'ready', matchKind: 'exact', tierUsed: 1 });
    expect(result.status === 'ready' && result.matches.map(match => file(match.imageUrl))).toEqual(['b.test/p1.jpg']);
    for (const state of readyUpdates(events)) expect(state.status === 'ready' && state.matches.every(match => match.matchKind === 'exact')).toBe(true);
    expect(events.some(event => event.type === 'discovery' && event.tier === 2)).toBe(false);
  });
  test('keeps searching Tier 2 for an exact photo before settling on a different colorway', async () => {
    const { result, events } = await run({ stockists: all, tier1: Object.keys(tier1), tier2: ['https://c.test/products/coat-indigo'], verdicts: { [a[1]!]: { kind: 'different_colorway', note: 'Indigo wash instead of sun-fade' } } });
    const tier2 = events.findIndex(event => event.type === 'discovery' && event.tier === 2);
    const firstReady = events.findIndex(event => event.type === 'update' && event.state.status === 'ready');
    expect(tier2).toBeGreaterThan(-1);
    expect(firstReady).toBeGreaterThan(tier2);
    expect(readyUpdates(events)).toHaveLength(1);
    // Tier 2 is told to look for the same garment model without its colorway words.
    const prompt = events[tier2]!.type === 'discovery' ? events[tier2]!.prompt : '';
    expect(prompt).toContain('"Brand Coat"');
    expect(prompt).toContain('other colorways');
    expect(result).toMatchObject({ status: 'ready', matchKind: 'different_colorway', tierUsed: 2, tier1Matched: true });
    expect(result.status === 'ready' && result.matches).toEqual([expect.objectContaining({ imageUrl: a[1], matchKind: 'different_colorway', differenceNote: 'Indigo wash instead of sun-fade' })]);
  });
  test('an exact Tier 2 photo replaces Tier 1 same-cut photos', async () => {
    const { result } = await run({ stockists: all, tier1: Object.keys(tier1), tier2: ['https://c.test/products/coat-indigo'], verdicts: { [a[1]!]: { kind: 'different_colorway' }, [c[1]!]: { kind: 'exact' } } });
    expect(result).toMatchObject({ status: 'ready', matchKind: 'exact', tierUsed: 2, tier1Matched: false });
    expect(result.status === 'ready' && result.matches.map(match => file(match.imageUrl))).toEqual(['c.test/p1.jpg']);
  });
  test('still shows same-cut photos when the Tier 2 search fails', async () => {
    const { result } = await run({ stockists: tier1, tier1: Object.keys(tier1), tier2: 'fail', verdicts: { [b[2]!]: { kind: 'different_colorway', note: 'Darker wash' } } });
    expect(result).toMatchObject({ status: 'ready', matchKind: 'different_colorway', tierUsed: 2 });
  });
  test('falls back to same-cut photos when Tier 2 is off', async () => {
    const { result, events } = await run({ stockists: tier1, tier1: Object.keys(tier1), verdicts: { [b[2]!]: { kind: 'different_colorway' } } }, { tier2: false });
    expect(result).toMatchObject({ status: 'ready', matchKind: 'different_colorway', tierUsed: 1 });
    expect(events.some(event => event.type === 'discovery' && event.tier === 2)).toBe(false);
  });
  test('reports no matches when neither kind is found', async () => {
    const { result } = await run({ stockists: tier1, tier1: Object.keys(tier1), tier2: [], verdicts: {} });
    expect(result).toMatchObject({ status: 'no_matches', tierUsed: 2 });
  });
});
