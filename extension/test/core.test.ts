import { describe, expect, spyOn, test } from 'bun:test';
import { extractGalleryHtml, streamStockistGalleries, prioritizeGallery, sampleCandidates, type Candidate } from '../src/background/stockists';
import { cleanUrl, uniqueImages, stockistUrls, sheetThumbnailUrl } from '../src/shared/urls';
import { callModel, isPlaceholderUrl, MODELS, parseProviderResponse, parseDecision, parseDiscovery, parseJsonText, parseMatches, sanitizeProviderError } from '../src/shared/providers';
import { galleryImageSource } from '../src/shared/product-data';
import { isClothingProduct, isLikelyProductUrl, productFromMetadata } from '../src/content/extract';
import { CACHE_TTL_MS, cleanSearchTitle, extractStyleCode, isCacheFresh, LookupCoordinator } from '../src/background/pipeline';
import { appendTelemetryRing, TELEMETRY_LIMIT, TELEMETRY_STORAGE_KEY } from '../src/background/telemetry';
import { defaultSettings, type CachedState, type LookupState, type PageProduct } from '../src/shared/types';

const product: PageProduct = { url: 'https://boutique.test/products/coat', canonicalUrl: 'https://boutique.test/products/coat', storeDomain: 'boutique.test', brand: 'Lemaire', title: 'Light trench coat', galleryImages: ['https://boutique.test/coat.jpg'] };
const noMatches: CachedState = { status: 'no_matches', searchedStockists: 2, reason: 'No exact match', totalCostUsd: .01, cachedAt: Date.now() };
describe('product and gallery extraction', () => {
  test('keeps watching the DOM only on likely product URLs', () => {
    for (const url of ['https://shop.test/products/coat', 'https://shop.test/en/product/123', 'https://shop.test/item/9', 'https://shop.test/p/coat-1', 'https://shop.test/shop/coat', 'https://www.ssense.com/en-us/men']) expect(isLikelyProductUrl(url)).toBe(true);
    for (const url of ['https://mail.google.com/mail/u/0/#inbox', 'https://github.com/org/repo/pull/1', 'https://docs.google.com/document/d/abc/edit', 'https://shop.test/']) expect(isLikelyProductUrl(url)).toBe(false);
  });
  test('recognizes plural garment names on sites outside the boutique allowlist', () => {
    for (const title of ['Wide Pants', 'Selvedge Jeans', 'Wool Trousers', 'Leather Boots', 'Canvas Sneakers', 'Oxford Shirts', 'Rain Jackets', 'Wrap Dresses', 'Fleece Hoodies', 'Down Vests'])
      expect(isClothingProduct(title, '', 'shop.example.test')).toBe(true);
    for (const title of ['Collected Short Stories Book', 'Brass Table Lamp', 'Soy Candles', 'Ceramic Vase'])
      expect(isClothingProduct(title, '', 'shop.example.test')).toBe(false);
    expect(isClothingProduct('Wide Pants', 'Books', 'shop.example.test')).toBe(false);
  });
  test('ignores inline SVG lazy srcsets and uses the real gallery src', () => {
    const attrs: Record<string, string> = { srcset: "data:image/svg+xml;utf8,<svg%20xmlns='http://www.w3.org/2000/svg'></svg>", src: '//plus81.id/cdn/shop/files/coat.jpg' };
    expect(galleryImageSource({ getAttribute: name => attrs[name] })).toBe(attrs.src);
    expect(extractGalleryHtml(`<div class="product-gallery"><img src="${attrs.src}" srcset="${attrs.srcset}"></div>`, product.url).images).toEqual(['https://plus81.id/cdn/shop/files/coat.jpg']);
  });
  test('extracts manufacturer codes from metadata, titles and slugs without treating measurements as codes', () => {
    for (const code of ['262OJ-KN02', 'TTT16LS003', '26AWSHI311', 'A24AP01DM', 'OW1267', 'M4205TDD']) {
      expect(extractStyleCode({ ...product, styleCode: code })).toBe(code);
      expect(extractStyleCode({ ...product, sku: code })).toBe(code);
      expect(extractStyleCode({ ...product, title: `Coat - ${code}` })).toBe(code);
      expect(extractStyleCode({ ...product, url: `https://boutique.test/products/coat-fog-${code.toLowerCase()}` })).toBe(code);
    }
    for (const code of ['278135', '14oz', '5p', '100%', '5-inch', '1000mm', 'soa-26d3-00101']) {
      expect(extractStyleCode({ ...product, styleCode: code, sku: code, title: `Denim ${code}`, url: `https://boutique.test/products/denim-${code}` })).toBeUndefined();
    }
    expect(extractStyleCode({ ...product, title: '14oz Denim 5p 1000mm 5-inch' })).toBeUndefined();
    expect(extractStyleCode({ ...product, sku: 'soa-26d3-00101', url: 'https://boutique.test/products/the-trilogy-tapes-sachsenspiegel-black-ttt16ls003' })).toBe('TTT16LS003');
    expect(extractStyleCode({ ...product, styleCode: '278135', sku: 'OW1267', title: 'Coat TTT16LS003' })).toBe('OW1267');
  });
  test('closes up spaced hyphens in metadata codes before validating them', () => {
    expect(extractStyleCode({ ...product, sku: 'YS - 26SS - 42' })).toBe('YS-26SS-42');
    expect(extractStyleCode({ ...product, styleCode: ' ys -26ss- 43 ' })).toBe('YS-26SS-43');
    expect(extractStyleCode({ ...product, sku: 'STPT - 3450' })).toBe('STPT-3450');
    // Spaces between words stay invalid, and measurement codes stay rejected after normalizing.
    for (const code of ['YS 26SS 42', '5 - inch', '1000 - mm']) expect(extractStyleCode({ ...product, sku: code, title: 'Pants' })).toBeUndefined();
  });
  test('cleans duplicate brand prefixes and bracketed stock banners', () => {
    expect(cleanSearchTitle('Old Joe Brand', '【LAST 1】 old joe brand | cable pattern windsor sweater FOG - 262OJ-KN02')).toBe('cable pattern windsor sweater FOG - 262OJ-KN02');
    expect(cleanSearchTitle('Lemaire', 'Lemaire - [SOLD OUT] Light trench coat')).toBe('Light trench coat');
    expect(cleanSearchTitle('The Trilogy Tapes', 'The Trilogy Tapes Memorial Post T-shirt White')).toBe('Memorial Post T-shirt White');
    expect(cleanSearchTitle('Lemaire', 'Light trench coat - Brown')).toBe('Light trench coat - Brown');
  });
  test('accepts +81 Shopify product metadata with website og:type and no Product JSON-LD', () => {
    const input = { url: 'https://plus81.id/products/26awshi311shadow-palette', jsonLd: [], ogTitle: 'SHADOW PALETTE', ogType: 'website', domImages: ['/cdn/shop/files/shirt.jpg'] };
    expect(productFromMetadata(input)).toMatchObject({ title: 'SHADOW PALETTE', galleryImages: ['https://plus81.id/cdn/shop/files/shirt.jpg'] });
    expect(productFromMetadata({ ...input, domImages: [], ogImage: 'https://cdn.shopify.com/s/files/shirt.jpg' })?.galleryImages).toHaveLength(1);
    expect(productFromMetadata({ ...input, domImages: ['/photo.jpg'] })).toBeNull();
    expect(productFromMetadata({ ...input, domImages: [] })).toBeNull();
    expect(productFromMetadata({ ...input, ogTitle: undefined })).toBeNull();
    expect(productFromMetadata({ ...input, url: 'https://plus81.id/collections/all' })).toBeNull();
  });
  test('broad extraction finds custom detail/editorial images and excludes page chrome, tiny images and duplicates', () => {
    const html = `<body><header><img src="/header.jpg"></header><nav><img src="/nav.jpg"></nav><main><article><img src="/wearing.jpg?width=300" srcset="/wearing.jpg?width=1200 1200w"><img data-src="/wearing.jpg?width=600"><img src="/back.jpg" width="800"><img src="/small.jpg" width="60"><img src="/logo.svg"><img src="/icon-cart.png"><div class="recommendations"><img src="/other.jpg"></div></article></main><footer><img src="/footer.jpg"></footer></body>`;
    expect(extractGalleryHtml(html, product.url).images).toEqual([]);
    expect(extractGalleryHtml(html, product.url, { broad: true }).images).toEqual(['https://boutique.test/wearing.jpg', 'https://boutique.test/back.jpg']);
    const standard = `<body><div class="product-gallery">${[1, 2, 3].map(n => `<img src="/${n}.jpg">`).join('')}</div><article><img src="/unrelated.jpg"></article></body>`;
    expect(extractGalleryHtml(standard, product.url, { broad: true }).images).toHaveLength(3);
  });
  test('extracts a ProductGroup variant, canonical, and deduplicated gallery', () => {
    const result = productFromMetadata({ url: product.url + '?utm_source=mail', canonical: '/products/coat', domImages: ['/coat.jpg?width=600', '/coat.jpg?width=1200', '/side.jpg'], jsonLd: [{ '@graph': [{ '@type': 'ProductGroup', name: product.title, brand: { name: 'Lemaire' }, image: { url: '/coat.jpg' }, hasVariant: [{ '@type': 'Product', name: product.title, sku: 'CO123', mpn: 'STYLE-1' }] }] }] });
    expect(result).toMatchObject({ canonicalUrl: product.url, title: product.title, sku: 'CO123', styleCode: 'STYLE-1', galleryImages: ['https://boutique.test/coat.jpg', 'https://boutique.test/side.jpg'] });
  });
  test('rejects books and table lamps even on a boutique and preserves Shopify colorway variants in canonicalUrl', () => {
    const input = { url: 'https://mohawkgeneralstore.com/products/item', domImages: ['/large.jpg'] };
    expect(productFromMetadata({ ...input, jsonLd: [{ '@type': 'Product', name: 'Architecture book', category: 'Books' }] })).toBeNull();
    expect(productFromMetadata({ ...input, url: 'https://home.test/products/item', jsonLd: [{ '@type': 'Product', name: 'Table Top Lamp' }] })).toBeNull();
    expect(productFromMetadata({ ...input, jsonLd: [], ogType: 'product', ogTitle: 'Straight tuck pant' })?.title).toBe('Straight tuck pant');
    expect(productFromMetadata({ ...input, url: 'https://electronics.test/products/item', jsonLd: [{ '@type': 'Product', name: 'Smart phone' }] })).toBeNull();
    const variantA = productFromMetadata({ url: 'https://boutique.test/products/coat?variant=111', canonical: '/products/coat', domImages: ['/a.jpg'], jsonLd: [{ '@type': 'Product', name: 'Light trench coat' }] });
    const variantB = productFromMetadata({ url: 'https://boutique.test/products/coat?variant=222', canonical: '/products/coat', domImages: ['/b.jpg'], jsonLd: [{ '@type': 'Product', name: 'Light trench coat' }] });
    expect(variantA?.canonicalUrl).toBe('https://boutique.test/products/coat?variant=111');
    expect(variantB?.canonicalUrl).toBe('https://boutique.test/products/coat?variant=222');
  });
  test('does not detect clothing recommendation lists as a product page', () => {
    const recommendation = { '@type': 'Product', name: 'Light trench coat', image: '/coat.jpg' };
    expect(productFromMetadata({ url: 'https://boutique.test/', jsonLd: [{ '@type': 'ItemList', itemListElement: [recommendation] }], domImages: [] })).toBeNull();
    expect(productFromMetadata({ url: 'https://boutique.test/collections/clothing', jsonLd: [recommendation], domImages: [] })).toBeNull();
  });
  test('collects Color Me Shop alternate product photos for the page pid only', () => {
    const base = 'https://img21.shop-pro.jp/PA01466/960';
    const html = `<img src="${base}/PA01466960.png" alt="logo"><img src="${base}/product/194171849.jpg?cmsp_timestamp=1" class="mainImage">
      <img src="${base}/product/194171849.jpg?cmsp_timestamp=1" class="thumb"><img src="${base}/product/194171849_o1.jpg?cmsp_timestamp=1" class="thumb">
      <img src="${base}/product/194171849_o2.jpg?cmsp_timestamp=1" class="thumb"><img src="${base}/product/111111_o1.jpg" class="thumb">`;
    expect(extractGalleryHtml(html, 'https://newchantilly-2f.shop-pro.jp/?pid=194171849').images).toEqual([
      `${base}/product/194171849.jpg?cmsp_timestamp=1`, `${base}/product/194171849_o1.jpg?cmsp_timestamp=1`, `${base}/product/194171849_o2.jpg?cmsp_timestamp=1`,
    ]);
  });
  test('parses worker-compatible HTML sources and model notes', () => {
    const html = `<main><script type="application/ld+json">{"@type":"Product","name":"Coat","image":["/front.jpg"]}</script><div class="product-gallery"><img src="/icon-bag.svg"><img src="/tiny.jpg" width="80"><img src="/back.jpg?width=300" srcset="/back.jpg?width=300 300w, /back.jpg?width=1400 1400w"></div><p>Model is 188 cm and wears size M.</p></main>`;
    const result = extractGalleryHtml(html, product.url);
    expect(result.images).toEqual(['https://boutique.test/front.jpg', 'https://boutique.test/back.jpg']);
    expect(result.modelNote).toContain('Model is 188 cm');
  });
  test('extracts embedded product JSON without including related products', () => {
    const html = `<script type="application/json" id="product-data">{"product":{"images":[{"url":"//cdn.test/coat.jpg"}]},"recommendations":{"@type":"Product","name":"Other coat","image":"/unrelated.jpg","images":["/unrelated.jpg"]}}</script>`;
    expect(extractGalleryHtml(html, product.url).images).toEqual(['https://cdn.test/coat.jpg']);
  });
});
describe('URL handling and candidate sampling', () => {
  test('broad URLs allow editorial paths but still exclude tried domains, the target store and unsafe URLs', () => {
    const urls = ['https://new.test/blogs/styling/coat', 'https://new.test/journal/coat', 'https://tried.test/products/coat', 'https://jp.tried.test/article/coat', 'https://boutique.test/products/coat', 'https://new.test/collections/all', 'http://new.test/article', 'https://127.0.0.1/post', 'https://new.test/products/coat'];
    expect(stockistUrls(urls, 'boutique.test', { triedDomains: ['www.tried.test'] })).toEqual(['https://new.test/products/coat']);
    expect(stockistUrls(urls, 'boutique.test', { allowBroadPaths: true, triedDomains: ['www.tried.test'] })).toEqual(['https://new.test/blogs/styling/coat', 'https://new.test/journal/coat', 'https://new.test/products/coat']);
  });
  test('keeps Shopify product pages reached through a collection path, as the plain product URL', () => {
    expect(stockistUrls([
      'https://www.unanegozio.com/collections/yoko-sakamoto/products/5-pocket-baggy-pant-2',
      'https://namu-shop.com/en/collections/new/products/work-pants?variant=1',
      'https://www.unanegozio.com/products/5-pocket-baggy-pant-2',
      'https://brand.test/collections/yoko-sakamoto',
      'https://brand.test/collections/yoko-sakamoto/',
      'https://brand.test/collections/all/products',
      'https://brand.test/search?q=pants',
      'https://brand.test/category/pants',
    ], 'boutique.test')).toEqual([
      'https://www.unanegozio.com/products/5-pocket-baggy-pant-2',
      'https://namu-shop.com/en/products/work-pants?variant=1',
    ]);
  });
  test('requests Shopify sheet thumbnails while preserving the full-size source URL and other query parameters', () => {
    const source = 'https://cdn.shopify.com/s/files/coat.jpg?v=123';
    expect(sheetThumbnailUrl(source)).toBe(source + '&width=480');
    expect(sheetThumbnailUrl('https://shop.test/cdn/shop/files/coat.jpg?width=1600', 360)).toBe('https://shop.test/cdn/shop/files/coat.jpg?width=360');
    expect(sheetThumbnailUrl('https://other.test/photos/coat.jpg?width=1200')).toBe('https://other.test/photos/coat.jpg?width=1200');
    expect(source).toBe('https://cdn.shopify.com/s/files/coat.jpg?v=123');
  });
  test('publishes the first two usable galleries before a slower stockist finishes', async () => {
    const fetchMock = spyOn(globalThis, 'fetch');
    let release: (value: Response) => void = () => {};
    const slow = new Promise<Response>(resolve => { release = resolve; });
    const gallery = (domain: string) => new Response(JSON.stringify({ product: { title: 'Coat', images: [1, 2, 3].map(index => ({ src: `https://${domain}/${index}.jpg` })) } }));
    try {
      fetchMock.mockResolvedValueOnce(gallery('a.test')).mockResolvedValueOnce(gallery('b.test')).mockReturnValueOnce(slow);
      const stream = streamStockistGalleries(['https://a.test/products/coat', 'https://b.test/products/coat', 'https://c.test/products/coat']);
      const first = await stream.firstBatch;
      expect(first.map(list => list[0]?.sourceDomain)).toEqual(['a.test', 'b.test']);
      release(gallery('c.test'));
      expect(await stream.settled).toHaveLength(3);
      expect(first).toHaveLength(2);
    } finally { release(gallery('c.test')); fetchMock.mockRestore(); }
  });
  test('resolves relative images and strips tracking and size parameters', () => {
    expect(cleanUrl('/coat.jpg?width=400&utm_source=ad#zoom', product.url, true)).toBe('https://boutique.test/coat.jpg');
    expect(cleanUrl('javascript:alert(1)', product.url)).toBeNull();
    expect(uniqueImages(['/coat_400x.jpg', '/coat_800x.jpg', '/logo.svg'], product.url)).toEqual(['https://boutique.test/coat_400x.jpg']);
  });
  test('excludes the current retailer, categories, duplicate stockist URLs, plain http, private networks, and unsafe schemes', () => {
    expect(stockistUrls([
      'https://boutique.test/coat',
      'https://eu.boutique.test/coat',
      'https://brand.test/collections/all',
      'https://brand.test/products/coat?utm_source=x',
      'https://brand.test/products/coat#photo',
      'http://brand.test/products/coat-http',
      'https://localhost/products/coat',
      'https://127.0.0.1/products/coat',
      'https://192.168.1.5/products/coat',
      'https://10.0.0.2/products/coat',
      'https://100.64.1.2/products/coat',
      'https://remote-dev.tail123.ts.net/products/coat',
      'https://[::1]/products/coat',
      'file:///etc/passwd',
    ], 'boutique.test')).toEqual(['https://brand.test/products/coat']);
  });
  test('round-robins likely model slots across stockists before flat images and deprioritizes detail macros', () => {
    const list = (domain: string): Candidate[] => [0, 1, 2, 3, 4].map(index => ({ imageUrl: `https://${domain}/${index}.jpg`, sourcePageUrl: `https://${domain}/coat`, sourceDomain: domain }));
    expect(sampleCandidates([list('a.test'), list('b.test')]).slice(0, 6).map(value => value.imageUrl)).toEqual(['https://a.test/1.jpg', 'https://b.test/1.jpg', 'https://a.test/2.jpg', 'https://b.test/2.jpg', 'https://a.test/0.jpg', 'https://b.test/0.jpg']);
    const noisy: Candidate[] = ['front.jpg', 'seams.jpg', 'care-label.jpg', 'detail-1.jpg', 'on-model.jpg'].map(f => ({ imageUrl: `https://brand.test/${f}`, sourcePageUrl: 'https://brand.test/p', sourceDomain: 'brand.test' }));
    const ordered = prioritizeGallery(noisy).map(c => c.imageUrl.split('/').pop());
    expect(ordered[0]).toBe('on-model.jpg');
    expect(ordered[1]).toBe('front.jpg');
    expect(ordered.slice(2)).toEqual(['seams.jpg', 'care-label.jpg', 'detail-1.jpg']);
  });
});
describe('provider boundary', () => {
  test('parses fenced fal and direct OpenRouter output with nullable usage', () => {
    expect(parseProviderResponse('fal', { output: '```json\n{"ok":true}\n```', usage: { cost: .001 } })).toEqual({ output: { ok: true }, costUsd: .001 });
    expect(parseProviderResponse('openrouter', { choices: [{ message: { content: '{"ok":true}' } }] })).toEqual({ output: { ok: true }, costUsd: null });
    expect(parseProviderResponse('openrouter', { choices: [{ message: { content: [{ type: 'text', text: 'Here is the JSON:\n{"ok":true}' }] } }], usage: { cost: 0.002 } })).toEqual({ output: { ok: true }, costUsd: 0.002 });
    expect(() => parseProviderResponse('fal', { output: { ok: true } })).toThrow();
  });
  test('defaults omitted negative decision indices and filters stray indices', () => {
    expect(parseDecision({ hasModelShot: false, reason: 'flat lay' }, 2)).toEqual({ hasModelShot: false, modelImageIndices: [], reason: 'flat lay' });
    expect(parseDecision({ hasModelShot: true, modelImageIndices: [0, 1, 3, 1], reason: 'human' }, 2).modelImageIndices).toEqual([1]);
    expect(() => parseDecision({ hasModelShot: false, modelImageIndices: [1], reason: 'bad' }, 2)).toThrow('contradictory gallery decision');
    expect(() => parseDecision({ hasModelShot: true, modelImageIndices: [3], reason: 'bad' }, 2)).toThrow('contradictory gallery decision');
  });
  test('extracts fenced JSON and balances braces inside strings before online prose', () => {
    const expected = { reason: 'a } brace and "quote"', nested: { ok: true } };
    const json = JSON.stringify(expected);
    expect(parseJsonText('Result: ```json\n' + json + '\n```\nSources: {braces}')).toEqual(expected);
    expect(parseJsonText('Result: ```\n' + json + '\n```\nSources: {braces}')).toEqual(expected);
    expect(parseJsonText('Result: ' + json + '\nSources: {braces}')).toEqual(expected);
  });
  test('accepts string costs and rejects empty, filtered, and malformed responses cleanly', () => {
    expect(parseProviderResponse('openrouter', { choices: [{ message: { content: '{"ok":true}' } }], usage: { cost: '0.001' } }).costUsd).toBe(.001);
    expect(parseProviderResponse('fal', { output: '{"ok":true}', usage: { cost: '0.001' } }).costUsd).toBe(.001);
    expect(parseProviderResponse('fal', { output: '{"ok":true}', usage: { cost: 'unknown' } }).costUsd).toBeNull();
    expect(() => parseProviderResponse('openrouter', { choices: [{ message: { content: null } }] }, 'Stockist search')).toThrow('Stockist search: OpenRouter returned an empty response.');
    expect(() => parseProviderResponse('openrouter', { choices: [{ finish_reason: 'content_filter', message: { content: null } }] }, 'Photo verification')).toThrow('Photo verification: OpenRouter blocked the response (content_filter).');
    expect(() => parseProviderResponse('openrouter', { choices: [{ native_finish_reason: 'error', message: { content: null } }] })).toThrow('failed to generate');
    expect(() => parseProviderResponse('openrouter', { choices: [{ finish_reason: 'length', message: { content: '' } }] })).toThrow('response token limit (length)');
    expect(() => parseProviderResponse('fal', { output: null })).toThrow('empty response');
    expect(() => parseProviderResponse('openrouter', { choices: [{ message: { content: 123 } }] }, 'Gallery check')).toThrow('Gallery check: unexpected response format (choices.0.message.content)');
  });
  test('surfaces HTTP-200 provider errors before reading content and redacts secrets', () => {
    for (const provider of ['openrouter', 'fal'] satisfies ('openrouter' | 'fal')[]) {
      expect(() => parseProviderResponse(provider, { error: { message: 'Unavailable sk-or-test-secret', code: 'model_gone' }, choices: 'invalid' }, 'Stockist search')).toThrow('Unavailable [REDACTED] model_gone');
      expect(() => parseProviderResponse(provider, { choices: [{ error: { message: 'Provider overloaded' }, message: { content: null } }] })).toThrow('Provider overloaded');
    }
    expect(sanitizeProviderError('sk-or-secret Bearer token Key token data:image/png;base64,secret')).toBe('[REDACTED] [REDACTED] [REDACTED] [REDACTED]');
    expect(sanitizeProviderError('x'.repeat(200))).toHaveLength(180);
  });
  test('extracts usable stockist URLs individually and falls back to citations', () => {
    expect(parseDiscovery({ urls: [
      { url: '[Brand](https://brand.test/products/coat)', store: null },
      'https://shop.test/products/coat[1].',
      { url: 'not a URL', store: 'bad' }, null,
      { url: 'https://other.test/products/coat', store: 'Other' },
    ] }).urls).toEqual([
      { url: 'https://brand.test/products/coat', store: '' },
      { url: 'https://shop.test/products/coat', store: '' },
      { url: 'https://other.test/products/coat', store: 'Other' },
    ]);
    const annotations = [{ url_citation: { url: 'https://cited.test/products/coat', title: 'Cited store' } }, { url_citation: { url: 'bad' } }];
    const response = parseProviderResponse('openrouter', { choices: [{ message: { content: '{"urls":[]}', annotations } }] });
    expect(parseDiscovery(response.output, response.annotations).urls).toEqual([{ url: 'https://cited.test/products/coat', store: 'Cited store' }]);
    expect(parseDiscovery({ urls: [{ url: 'bad' }] }, annotations).urls).toHaveLength(1);
  });
  test('merges grounded citations ahead of model-listed URLs and drops placeholder catalog URLs from model output only', () => {
    const annotations = [
      { url_citation: { url: 'https://namu-shop.com/products/work-pants', title: 'NAMU' } },
      { url_citation: { url: 'https://brand.test/products/coat', title: 'Brand' } },
      { url_citation: { url: 'https://cited.test/item/000000000', title: 'Filler' } },
    ];
    const response = parseProviderResponse('openrouter', { choices: [{ message: { content: JSON.stringify({ urls: [
      { url: 'https://deepinsideinc.com/item.php?id=123456', store: 'Deep Inside' },
      { url: 'https://brand.test/products/coat/', store: 'Brand' },
      { url: 'https://www.arknets.co.jp/i/A10000000000000000000/', store: 'ARKnets' },
      { url: 'https://public-tokyo.com/shop/g/g123456789/', store: 'Public Tokyo' },
      { url: 'https://example.com/products/coat', store: 'Example' },
      { url: 'https://in-part.net/products/yoko-sakamoto-work-5pocket-straight-pants', store: 'in-part' },
      { url: 'https://shop.test/products/coat?variant=44000000012345', store: 'Shop' },
      { url: 'https://andpheb.com/en/items/000000006809/', store: 'andPheb' },
      { url: 'https://www.digital-mountain.net/shopdetail/000000012345/', store: 'Digital Mountain' },
      { url: 'https://store.test/item/999999', store: 'Nines' },
    ] }), annotations } }] });
    expect(parseDiscovery(response.output, response.annotations).urls).toEqual([
      { url: 'https://namu-shop.com/products/work-pants', store: 'NAMU' },
      { url: 'https://brand.test/products/coat', store: 'Brand' },
      // A grounded citation is a page search actually returned, so its odd-looking ID is kept.
      { url: 'https://cited.test/item/000000000', store: 'Filler' },
      { url: 'https://in-part.net/products/yoko-sakamoto-work-5pocket-straight-pants', store: 'in-part' },
      { url: 'https://shop.test/products/coat?variant=44000000012345', store: 'Shop' },
      { url: 'https://andpheb.com/en/items/000000006809/', store: 'andPheb' },
    ]);
  });
  test('placeholder detection targets whole filler IDs, not real product slugs', () => {
    for (const url of [
      'https://shop.test/products/tee-1234567', 'https://shop.test/products/xxxl-hoodie', 'https://shop.test/item/2000000000',
      'https://andpheb.com/en/items/000000006809/', 'https://shop.test/products/coat-123456-navy', 'https://shop.test/p/9999-black',
      'https://shop.test/products/coat?variant=44000000012345',
    ]) expect(isPlaceholderUrl(url)).toBe(false);
    for (const url of [
      'https://example.com/products/coat', 'https://shop.example.org/p/1', 'http://localhost/products/coat',
      'https://deepinsideinc.com/item.php?id=123456', 'https://public-tokyo.com/shop/g/g123456789/', 'https://store.test/item/999999',
      'https://www.arknets.co.jp/i/A10000000000000000000/', 'https://www.digital-mountain.net/shopdetail/000000012345/',
      'https://store.test/item/00000000', 'https://store.test/products/xxxx', 'https://store.test/item/123456.html',
    ]) expect(isPlaceholderUrl(url)).toBe(true);
    expect(parseDiscovery({ urls: [{ url: 'https://shop.test/products/tee-1234567', store: 'Shop' }] }).urls).toEqual([{ url: 'https://shop.test/products/tee-1234567', store: 'Shop' }]);
  });
  test('disables optional reasoning and reserves reasoning tokens only for mandatory models', async () => {
    const fetchMock = spyOn(globalThis, 'fetch');
    const payloads: unknown[] = [];
    fetchMock.mockImplementation(Object.assign(async (_input: RequestInfo | URL, init?: RequestInit) => {
      payloads.push(JSON.parse(String(init?.body)));
      return new Response(JSON.stringify({ output: '{"ok":true}', choices: [{ message: { content: '{"ok":true}' } }] }));
    }, { preconnect: fetch.preconnect }));
    try {
      for (const provider of ['fal', 'openrouter'] satisfies typeof defaultSettings.provider[]) {
        for (const model of [MODELS.verification, 'google/gemini-3.8-flash']) await callModel({ ...defaultSettings, provider, apiKey: 'test' }, { stage: 'test', model, prompt: 'test' });
      }
      expect(payloads[0]).toMatchObject({ max_tokens: 2500, temperature: 0 });
      expect(payloads[0]).not.toHaveProperty('reasoning');
      expect(payloads[1]).toMatchObject({ max_tokens: 2500, reasoning: true });
      expect(payloads[2]).toMatchObject({ max_tokens: 2500, reasoning: { effort: 'none', exclude: true } });
      expect(payloads[3]).toMatchObject({ max_tokens: 4000, reasoning: { max_tokens: 1024, exclude: true } });
    } finally { fetchMock.mockRestore(); }
  });
  test('maps HTTP failures to actionable sanitized provider messages', async () => {
    const fetchMock = spyOn(globalThis, 'fetch');
    const request = { stage: 'Stockist search', model: MODELS.discovery, prompt: 'test' };
    const settings = { ...defaultSettings, provider: 'openrouter', apiKey: 'unit-test-placeholder' } satisfies typeof defaultSettings;
    try {
      for (const [status, expected] of [
        [401, 'OpenRouter rejected your API key (HTTP 401). Check your key in Elsewear settings.'],
        [403, 'OpenRouter rejected your API key (HTTP 403). Check your key in Elsewear settings.'],
        [402, 'OpenRouter returned HTTP 402 (no credits). Add credits to your account.'],
        [404, `Stockist search (${MODELS.discovery}): model unavailable on OpenRouter (HTTP 404): Gone [REDACTED] model_gone.`],
        [429, 'OpenRouter rate limit reached (HTTP 429). Wait a moment and retry.'],
        [503, 'Stockist search: OpenRouter HTTP 503 — Gone [REDACTED] model_gone.'],
      ] satisfies [number, string][]) {
        fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ error: { message: 'Gone sk-or-test-secret', code: 'model_gone' } }), { status }));
        await expect(callModel(settings, request)).rejects.toThrow(expected);
      }
      fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ detail: [{ msg: 'No provider Key secret' }] }), { status: 422 }));
      await expect(callModel({ ...settings, provider: 'fal' }, request)).rejects.toThrow('Stockist search: fal.ai HTTP 422 — No provider [REDACTED].');
      fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ detail: 'Failure unit-test-placeholder' }), { status: 500 }));
      await expect(callModel({ ...settings, provider: 'fal' }, request)).rejects.toThrow('Failure [REDACTED]');
      const longKey = 'test-credential-'.repeat(20);
      fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ error: { message: longKey } })));
      await expect(callModel({ ...settings, apiKey: longKey }, request)).rejects.toThrow('Stockist search: OpenRouter [REDACTED].');
    } finally { fetchMock.mockRestore(); }
  });
  test('keeps only confident, distinct, ranked, in-range candidate indices', () => {
    const match = { index: 1, confidence: .9, view: 'front', reason: 'same seams' };
    expect(parseMatches({ matches: [match, match, { ...match, index: 2, confidence: .5 }] }, 2)).toEqual([{ ...match, matchKind: 'exact' }]);
    expect(parseMatches({ matches: [{ ...match, index: 0 }, { ...match, index: 3 }, { ...match, index: 2, confidence: .95 }] }, 2)).toEqual([{ ...match, index: 2, confidence: .95, matchKind: 'exact' }]);
  });
  test('drops a malformed match instead of failing the verification', () => {
    const match = { index: 1, confidence: .9, view: 'front', reason: 'neck visible' };
    expect(parseMatches({ matches: [{ index: 2, confidence: .9, view: 'side', matchKind: 'different_colorway' }, match] }, 2)).toEqual([{ ...match, matchKind: 'exact' }]);
    expect(() => parseMatches({ matches: 'none' }, 2)).toThrow('Photo verification');
  });
  test('reads matchKind and differenceNote, defaults a missing or unknown kind to exact, and drops self-declared length or type mismatches', () => {
    const match = { index: 1, confidence: .9, view: 'front', reason: 'neck visible; same seams' };
    expect(parseMatches({ matches: [
      { ...match, matchKind: 'exact', differenceNote: 'ignored on exact' },
      { ...match, index: 2, matchKind: 'different_colorway', differenceNote: '  Darker   indigo wash ' },
      { ...match, index: 3, matchKind: 'Different_Colorway' },
      { ...match, index: 4 },
      { ...match, index: 5, matchKind: 'similar', differenceNote: 'x' },
      { ...match, index: 6, matchKind: null, differenceNote: null },
      { ...match, index: 7, matchKind: 'different_colorway', confidence: .7, differenceNote: 'too unsure' },
      { ...match, index: 8, sameLengthAndType: false, reason: 'neck visible; knee-length tunic, target is a waist-length jacket' },
      { ...match, index: 9, sameLengthAndType: true, matchKind: 'different_colorway', differenceNote: 'Indigo wash' },
    ] }, 9)).toEqual([
      { ...match, matchKind: 'exact' },
      { ...match, index: 2, matchKind: 'different_colorway', differenceNote: 'Darker indigo wash' },
      { ...match, index: 3, matchKind: 'different_colorway' },
      { ...match, index: 4, matchKind: 'exact' },
      { ...match, index: 5, matchKind: 'exact' },
      { ...match, index: 6, matchKind: 'exact' },
      { ...match, index: 9, matchKind: 'different_colorway', differenceNote: 'Indigo wash' },
    ]);
  });
});
describe('lookup orchestration', () => {
  test('expires cached results after 24 hours', () => {
    expect(isCacheFresh(noMatches, noMatches.cachedAt + CACHE_TTL_MS - 1)).toBe(true);
    expect(isCacheFresh(noMatches, noMatches.cachedAt + CACHE_TTL_MS)).toBe(false);
    expect(isCacheFresh(noMatches, noMatches.cachedAt - 1)).toBe(false);
  });
  test('auto-check disabled stays idle; missing key never starts the provider', async () => {
    let calls = 0;
    const coordinator = new LookupCoordinator({ readCache: async () => null, writeCache: async () => {}, broadcast: () => {}, run: async () => { calls++; return noMatches; } });
    expect(await coordinator.lookup(product, { ...defaultSettings, autoDetect: false }, { automatic: true })).toEqual({ status: 'idle' });
    expect(await coordinator.lookup(product, defaultSettings)).toEqual({ status: 'needs_key' });
    expect(calls).toBe(0);
  });
  test('concurrent requests share one run, broadcast stages, and write one result', async () => {
    const states: LookupState[] = []; let calls = 0, writes = 0;
    const coordinator = new LookupCoordinator({ readCache: async () => null, writeCache: async () => { writes++; }, broadcast: (_url, state) => states.push(state), run: async (_product, _settings, _force, update) => { calls++; update({ status: 'checking_gallery' }); await Promise.resolve(); update({ status: 'searching_stockists' }); return noMatches; } });
    const first = coordinator.lookup(product, { ...defaultSettings, apiKey: 'unit-test-placeholder' });
    const second = coordinator.lookup(product, { ...defaultSettings, apiKey: 'unit-test-placeholder' });
    expect(first).toBe(second); expect(await first).toEqual(noMatches); expect(calls).toBe(1); expect(writes).toBe(1);
    expect(states.map(value => value.status)).toEqual(['checking_gallery', 'searching_stockists', 'no_matches']);
  });
  test('broadcasts progressive ready states while keeping the lookup in flight until the merged result is cached', async () => {
    const states: LookupState[] = [], cached: CachedState[] = [];
    const match = { imageUrl: 'https://brand.test/front.jpg', sourcePageUrl: 'https://brand.test/coat', sourceDomain: 'brand.test', confidence: .99, view: 'front', reason: 'same coat' };
    const first: CachedState = { status: 'ready', matches: [match], searchedStockists: 2, totalCostUsd: .001, cachedAt: Date.now() };
    const final: CachedState = { ...first, matches: [match, { ...match, imageUrl: 'https://brand.test/back.jpg', view: 'back' }], searchedStockists: 3 };
    let finish: () => void = () => {};
    const remaining = new Promise<void>(resolve => { finish = resolve; });
    let observed: () => void = () => {};
    const firstReady = new Promise<void>(resolve => { observed = resolve; });
    const coordinator = new LookupCoordinator({
      readCache: async () => null, writeCache: async (_url, state) => { cached.push(state); }, broadcast: (_url, state) => states.push(state),
      run: async (_product, _settings, _force, update) => { update(first); observed(); await remaining; return final; },
    });
    const lookup = coordinator.lookup(product, { ...defaultSettings, apiKey: 'test' });
    await firstReady;
    expect(coordinator.get(product.canonicalUrl)).toEqual(first);
    expect(coordinator.inFlight.size).toBe(1);
    expect(cached).toHaveLength(0);
    finish();
    expect(await lookup).toEqual(final);
    expect(states).toEqual([first, final]);
    expect(cached).toEqual([final]);
    expect(coordinator.inFlight.size).toBe(0);
  });
  test('uses fresh cache without a key and force bypasses it', async () => {
    let forced = false;
    const coordinator = new LookupCoordinator({ readCache: async () => noMatches, writeCache: async () => {}, broadcast: () => {}, run: async (_product, _settings, force) => { forced = force; return noMatches; } });
    expect(await coordinator.lookup(product, defaultSettings)).toEqual(noMatches);
    expect(forced).toBe(false);
    await coordinator.lookup(product, { ...defaultSettings, apiKey: 'unit-test-placeholder' }, { force: true });
    expect(forced).toBe(true);
  });
  test('a failed run becomes a retryable error and releases the in-flight slot', async () => {
    const coordinator = new LookupCoordinator({ readCache: async () => null, writeCache: async () => {}, broadcast: () => {}, run: async () => { throw new Error('Provider unavailable'); } });
    expect(await coordinator.lookup(product, { ...defaultSettings, apiKey: 'unit-test-placeholder' })).toEqual({ status: 'error', message: 'Provider unavailable' });
    expect(coordinator.inFlight.size).toBe(0);
  });
  test('turning auto-check off preserves cached results instead of resetting open tabs to idle', async () => {
    const coordinator = new LookupCoordinator({ readCache: async () => noMatches, writeCache: async () => {}, broadcast: () => {}, run: async () => noMatches });
    expect(await coordinator.lookup(product, { ...defaultSettings, autoDetect: false }, { automatic: true })).toEqual(noMatches);
  });
  test('telemetry ring buffer caps at 50 events and redacts secrets', async () => {
    const storeData: Record<string, unknown> = {};
    const store = {
      get: async (key: string) => ({ [key]: storeData[key] }),
      set: async (items: Record<string, unknown>) => { Object.assign(storeData, items); },
    };
    for (let i = 0; i < TELEMETRY_LIMIT + 5; i++) {
      await appendTelemetryRing({
        ts: `2026-12-04T00:00:${String(i).padStart(2, '0')}Z`,
        step: 'Stockist search',
        runId: '1234abcd',
        firstReadyMs: 1234,
        tierUsed: 2,
        tier1Matched: false,
        provider: 'openrouter',
        model: 'google/gemini-3.8-flash:online',
        httpStatus: 404,
        errorCode: '404',
        errorMessage: `Failed with sk-or-v1-secret${i} Bearer tok${i}`,
        latencyMs: i,
        domain: 'shopcanoeclub.com',
        resultStatus: 'error',
      }, store);
    }
    const stored = storeData[TELEMETRY_STORAGE_KEY] as Array<{ latencyMs: number; errorMessage: string }>;
    expect(stored).toHaveLength(TELEMETRY_LIMIT);
    expect(stored.at(-1)).toMatchObject({ runId: '1234abcd', firstReadyMs: 1234, tierUsed: 2, tier1Matched: false });
    expect(stored[0]?.latencyMs).toBe(5);
    expect(stored.at(-1)?.latencyMs).toBe(TELEMETRY_LIMIT + 4);
    expect(stored.at(-1)?.errorMessage).not.toContain('sk-or-v1');
    expect(stored.at(-1)?.errorMessage).not.toContain('tok');
  });
});
