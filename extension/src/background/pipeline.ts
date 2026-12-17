import type { CachedState, LookupState, PageProduct, Settings, VerifiedMatch } from '../shared/types';
import { errorMessage } from '../shared/types';
import { callModel, MODELS, parseDiscovery, parseDecision, parseMatches, ProviderError, type ModelRequest } from '../shared/providers';
import { imageKey, stockistUrls } from '../shared/urls';
import { contactSheet, loadImage, type LoadedImage } from './contact-sheet';
import { adjacentCandidates, sampleCandidates, streamStockistGalleries, type Candidate, type LoadedCandidate } from './stockists';
import { recordTelemetry } from './telemetry';
import { decisionPrompt, discoveryPrompt, STAGES, tier2DiscoveryPrompt, verificationPrompt } from '../shared/prompts';

export const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
export function isCacheFresh(state: CachedState, now = Date.now()): boolean {
  const timestamp = state.status === 'has_model_already' ? state.checkedAt : state.cachedAt;
  return now >= timestamp && now - timestamp < CACHE_TTL_MS;
}
export function isCacheable(state: LookupState): state is CachedState {
  return state.status === 'has_model_already' || state.status === 'ready' || state.status === 'no_matches';
}
export function sumCosts(costs: (number | null)[]): number | null {
  return costs.every(value => value !== null) ? costs.reduce<number>((sum, value) => sum + (value ?? 0), 0) : null;
}
function looksLikeManufacturerCode(code?: string): boolean {
  if (!code) return false;
  const trimmed = code.trim();
  return /^[a-z0-9][a-z0-9-]{3,16}[a-z0-9]$/i.test(trimmed)
    && /[a-z]/i.test(trimmed) && /\d/.test(trimmed)
    && !/^[a-z]{2,4}-[a-z0-9]{3,5}-\d{5,}$/i.test(trimmed)
    && !/^\d+(?:oz|p|mm|cm|inch|inches|in|kg|gsm|ml|g|l)$/i.test(trimmed.replaceAll('-', ''));
}
function productPath(url: string): string {
  try { return decodeURIComponent(new URL(url).pathname); } catch { return ''; }
}
// Some boutiques space out hyphens in metadata codes, e.g. Canoe Club's "YS - 26SS - 42".
function normalizeCode(code?: string): string | undefined {
  return code?.trim().replace(/\s*-\s*/g, '-');
}
export function extractStyleCode(product: PageProduct): string | undefined {
  for (const raw of [product.styleCode, product.sku]) {
    const code = normalizeCode(raw);
    if (looksLikeManufacturerCode(code)) return code?.toUpperCase();
  }
  for (const text of [product.title, productPath(product.url)]) {
    const tokens = text.match(/[a-z0-9]+/gi) ?? [];
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i];
      const next = tokens[i + 1];
      // Preserve hyphenated codes without absorbing adjacent garment or color words from a slug.
      if (token && next && looksLikeManufacturerCode(token) && /[a-z]/i.test(next) && /\d/.test(next)) {
        const pair = `${token}-${next}`;
        if (looksLikeManufacturerCode(pair)) return pair.toUpperCase();
      }
      if (looksLikeManufacturerCode(token)) return token?.toUpperCase();
    }
  }
  return undefined;
}
export function cleanSearchTitle(brand: string, title: string): string {
  const clean = title.replace(/【[^】]*】|\[[^\]]*\]/g, ' ').replace(/\s+/g, ' ').trim();
  const brandName = brand.trim();
  const rest = clean.slice(brandName.length);
  return brandName && clean.slice(0, brandName.length).toLowerCase() === brandName.toLowerCase() && /^\s/.test(rest)
    ? rest.replace(/^\s*(?:[|–—-]\s*)?/, '').trim() || clean
    : clean;
}
// The garment model without its colorway: Canoe Club's "Dear Denim Champetre Bouquet - Sand Beach Sun Fade" and
// "Jacket in Light Indigo" style titles both name the color after a separator.
export function modelTitle(title: string): string {
  const base = title.split(/\s+[-–—|/]\s+/)[0]?.replace(/\s+in\s+[^,]+$/i, '').trim() ?? '';
  return base.length >= 4 ? base : title;
}
async function tracedModel(settings: Settings, domain: string, path: string, runId: string, request: ModelRequest, tierUsed: 1 | 2 = 1) {
  try {
    const result = await callModel(settings, request);
    recordTelemetry({ runId, tierUsed, step: request.stage, provider: settings.provider, model: request.model, httpStatus: result.httpStatus, latencyMs: result.latencyMs, costUsd: result.costUsd, domain, path, resultStatus: 'ok' });
    return result;
  } catch (error) {
    recordTelemetry({
      runId,
      tierUsed,
      step: request.stage,
      provider: settings.provider,
      model: request.model,
      httpStatus: error instanceof ProviderError ? error.httpStatus : null,
      errorCode: error instanceof ProviderError ? error.errorCode : null,
      errorMessage: errorMessage(error),
      latencyMs: error instanceof ProviderError ? error.latencyMs : null,
      domain,
      path,
      resultStatus: 'error',
    });
    throw error;
  }
}
// Follow-up mining stops once a product has this many exact photos: richer results pay nothing extra.
export const MULTI_ANGLE_TARGET = 4;
const FOLLOW_UP_LIMIT = 8;
export async function runPipeline(product: PageProduct, settings: Settings, force: boolean, update: (state: LookupState) => void, options: { tier2?: boolean } = {}): Promise<CachedState> {
  const started = performance.now(), runId = crypto.randomUUID().slice(0, 8);
  const path = productPath(product.url);
  const costs: (number | null)[] = [], gallery: LoadedImage[] = [], candidates: LoadedCandidate[] = [];
  // Exact matches always win. Same-cut photos in another colorway are kept apart and shown only when the whole search,
  // Tier 2 included, finds no exact photo.
  const checked = new Set<string>(), exactMatches: VerifiedMatch[] = [], colorwayMatches: VerifiedMatch[] = [];
  // Every stockist gallery fetched, in page order, so follow-up mining can find the photos next to a match.
  const pageLists: Candidate[][] = [];
  let urlsFound = 0, stockistsFetched = 0, firstReadyMs: number | undefined;
  let tierUsed: 1 | 2 = 1, tier1Matched = false, tier1Colorway = false;
  const returned = () => exactMatches.length ? exactMatches : colorwayMatches;
  function traceResult(resultStatus: string, error?: unknown) {
    recordTelemetry({ runId, tierUsed, tier1Matched, step: 'pipeline', provider: settings.provider, latencyMs: Math.round(performance.now() - started), firstReadyMs, domain: product.storeDomain, path, urlsFound, stockistsFetched, candidatesCount: candidates.length, matchCount: returned().length, resultStatus, ...(error ? { errorMessage: errorMessage(error) } : {}) });
  }
  function readyState(): CachedState {
    const exact = exactMatches.length > 0;
    return { status: 'ready', tierUsed, tier1Matched: exact ? tier1Matched : tier1Colorway, matches: [...returned()], matchKind: exact ? 'exact' : 'different_colorway', searchedStockists: stockistsFetched, totalCostUsd: sumCosts(costs), cachedAt: Date.now() };
  }
  function showReady() {
    if (firstReadyMs === undefined) firstReadyMs = Math.round(performance.now() - started);
    update(readyState());
  }
  async function loadCandidates(sampled: Candidate[]) {
    for (const candidate of sampled) checked.add(imageKey(candidate.imageUrl));
    const loaded = await Promise.allSettled(sampled.map(async candidate => ({ ...candidate, ...await loadImage(candidate.imageUrl, 480) })));
    const batch = loaded.flatMap(result => result.status === 'fulfilled' ? [result.value] : []);
    candidates.push(...batch);
    return batch;
  }
  function loadBatch(lists: Candidate[][], limit: number) {
    return loadCandidates(sampleCandidates(lists).filter(candidate => !checked.has(imageKey(candidate.imageUrl))).slice(0, limit));
  }
  try {
    update({ status: force ? 'searching_stockists' : 'checking_gallery' });
    const styleCode = extractStyleCode(product);
    const title = cleanSearchTitle(product.brand, product.title);
    const discoveryPromise = tracedModel(settings, product.storeDomain, path, runId, {
      stage: STAGES.discovery, model: MODELS.discovery,
      prompt: discoveryPrompt(product, title, styleCode),
    }).then(result => { costs.push(result.costUsd); return result; });
    // Settles once the search's cost is in costs, whether the search succeeds or fails.
    const discoverySettled = discoveryPromise.then(() => {}, () => {});
    const images = product.galleryImages.slice(0, force ? 1 : 6);
    const results = await Promise.allSettled(images.map(url => loadImage(url, 360)));
    for (const result of results) if (result.status === 'fulfilled') gallery.push(result.value);
    const target = gallery[0];
    if (!target) throw new Error('The product photos could not be loaded. Please retry.');
    if (!force) {
      const sheet = await contactSheet(gallery.map((image, index) => ({ bitmap: image.bitmap, label: `#${index + 1}` })));
      const decisionCall = await tracedModel(settings, product.storeDomain, path, runId, { stage: STAGES.decision, model: MODELS.decision, image: sheet, prompt: decisionPrompt(gallery.length) });
      costs.push(decisionCall.costUsd);
      const decision = parseDecision(decisionCall.output, gallery.length);
      if (decision.hasModelShot) {
        const result = (): CachedState => ({ status: 'has_model_already', modelImageIndices: decision.modelImageIndices, reason: decision.reason, costUsd: sumCosts(costs), checkedAt: Date.now() });
        // Show the answer now, then wait for the already-started search so the cached cost includes it.
        update(result());
        await discoverySettled;
        traceResult('has_model_already');
        return result();
      }
    }
    update({ status: 'searching_stockists' });
    const discoveryCall = await discoveryPromise;
    const discovered = parseDiscovery(discoveryCall.output, discoveryCall.annotations);
    const filteredUrls = stockistUrls(discovered.urls.map(entry => entry.url), product.storeDomain);
    urlsFound = filteredUrls.length;
    const stream = streamStockistGalleries(filteredUrls);
    async function verify(batch: LoadedCandidate[], stage: string, tier: 1 | 2 = 1) {
      if (!batch.length) return;
      if (!exactMatches.length) update({ status: 'verifying_matches', candidateCount: candidates.length, stockistCount: stockistsFetched });
      const sheet = await contactSheet([{ bitmap: target.bitmap, label: '#0 TARGET', target: true }, ...batch.map((candidate, index) => ({ bitmap: candidate.bitmap, label: `#${index + 1} ${candidate.sourceDomain}` }))]);
      const verification = await tracedModel(settings, product.storeDomain, path, runId, { stage, model: MODELS.verification, image: sheet, prompt: verificationPrompt(product, title, styleCode, batch.length) }, tier);
      costs.push(verification.costUsd);
      const seen = new Set([...exactMatches, ...colorwayMatches].map(match => imageKey(match.imageUrl)));
      const before = exactMatches.length;
      for (const match of parseMatches(verification.output, batch.length)) {
        const candidate = batch[match.index - 1];
        if (!candidate || seen.has(imageKey(candidate.imageUrl))) continue;
        seen.add(imageKey(candidate.imageUrl));
        const verified: VerifiedMatch = { imageUrl: candidate.imageUrl, sourcePageUrl: candidate.sourcePageUrl, sourceDomain: candidate.sourceDomain, confidence: match.confidence, view: match.view, reason: match.reason, modelNote: candidate.modelNote, matchKind: match.matchKind };
        if (match.matchKind === 'exact') exactMatches.push(verified);
        else colorwayMatches.push({ ...verified, ...(match.differenceNote ? { differenceNote: match.differenceNote } : {}) });
      }
      if (tier === 1 && exactMatches.length) tier1Matched = true;
      if (tier === 1 && colorwayMatches.length) tier1Colorway = true;
      // Only exact photos are shown while the search runs; the first one shows at once, later ones stream in.
      if (exactMatches.length > before) showReady();
    }
    // More angles from the pages that already matched: one extra verification, only for a thin exact result.
    async function mineWinningPages(tier: 1 | 2) {
      if (!exactMatches.length || exactMatches.length >= MULTI_ANGLE_TARGET) return;
      const picked = adjacentCandidates(pageLists, exactMatches, checked, FOLLOW_UP_LIMIT);
      if (!picked.length) return;
      try { await verify(await loadCandidates(picked), STAGES.verificationFollowUp, tier); }
      catch { /* Exact photos are already found; a failed follow-up only means fewer angles. */ }
    }
    const firstLists = await stream.firstBatch;
    stockistsFetched = firstLists.length;
    await verify(await loadBatch(firstLists, 6), STAGES.verificationWave(1));
    const allLists = await stream.settled;
    pageLists.push(...allLists);
    stockistsFetched = allLists.length;
    if (exactMatches.length < 6) {
      const batch = await loadBatch(allLists, 8);
      try { await verify(batch, STAGES.verificationWave(2)); }
      catch (error) { if (!exactMatches.length && !colorwayMatches.length) throw error; }
    }
    await mineWinningPages(1);
    if (!exactMatches.length && (options.tier2 ?? true)) {
      tierUsed = 2;
      if (!colorwayMatches.length) update({ status: 'searching_stockists' });
      try {
        const triedDomains = [...new Set([...filteredUrls.map(url => new URL(url).hostname.replace(/^www\./, '')), ...allLists.flatMap(list => list.map(candidate => candidate.sourceDomain))])];
        const fallback = await tracedModel(settings, product.storeDomain, path, runId, {
          stage: STAGES.discoveryTier2, model: MODELS.discovery,
          prompt: tier2DiscoveryPrompt(product, title, styleCode, triedDomains, modelTitle(title)),
        }, 2);
        costs.push(fallback.costUsd);
        const discovered = parseDiscovery(fallback.output, fallback.annotations);
        const urls = stockistUrls(discovered.urls.map(entry => entry.url), product.storeDomain, { allowBroadPaths: true, triedDomains });
        urlsFound += urls.length;
        const broadStream = streamStockistGalleries(urls, { broad: true });
        const first = await broadStream.firstBatch;
        const tier1Fetched = stockistsFetched;
        stockistsFetched = tier1Fetched + first.length;
        await verify(await loadBatch(first, 12), STAGES.verificationTier2, 2);
        const all = await broadStream.settled;
        pageLists.push(...all);
        stockistsFetched = tier1Fetched + all.length;
        if (exactMatches.length < 6) {
          try { await verify(await loadBatch(all, 12), STAGES.verificationTier2, 2); }
          catch (error) { if (!exactMatches.length && !colorwayMatches.length) throw error; }
        }
        await mineWinningPages(2);
      } catch (error) {
        // Tier 1 already found same-cut photos: a Tier 2 failure still leaves those to show.
        if (!colorwayMatches.length) throw error;
      }
    }
    const found = returned().length > 0;
    if (found && !exactMatches.length) showReady();
    traceResult(found ? 'ready' : 'no_matches');
    return found ? readyState() : { status: 'no_matches', tierUsed, tier1Matched, searchedStockists: stockistsFetched, reason: candidates.length ? 'No photos could be confidently matched to this garment and colorway.' : 'No usable stockist photos were found for this product.', totalCostUsd: sumCosts(costs), cachedAt: Date.now() };
  } catch (error) {
    traceResult('error', error);
    throw error;
  } finally {
    for (const image of [...gallery, ...candidates]) image.bitmap.close();
  }
}
type Dependencies = {
  readCache: (url: string) => Promise<CachedState | null>;
  writeCache: (url: string, state: CachedState) => Promise<void>;
  broadcast: (url: string, state: LookupState) => void;
  run: typeof runPipeline;
};
const RATE_WINDOW_MS = 10 * 60 * 1000;
const MAX_LOOKUPS_PER_WINDOW = 30;
export class LookupCoordinator {
  readonly states = new Map<string, LookupState>();
  readonly inFlight = new Map<string, Promise<LookupState>>();
  private readonly recentRuns: number[] = [];
  constructor(private dependencies: Dependencies) {}
  get(url: string): LookupState { return this.states.get(url) ?? { status: 'idle' }; }
  update(url: string, state: LookupState): void {
    this.states.set(url, state); this.dependencies.broadcast(url, state);
  }
  lookup(product: PageProduct, settings: Settings, options: { automatic?: boolean; force?: boolean } = {}): Promise<LookupState> {
    const url = product.canonicalUrl;
    const existing = this.inFlight.get(url);
    if (existing) return existing;
    if (options.automatic && !settings.autoDetect && !options.force) {
      const current = this.states.get(url);
      if (current && isCacheable(current)) return Promise.resolve(current);
      return this.dependencies.readCache(url).then(cached => {
        const next: LookupState = cached && isCacheFresh(cached) ? cached : { status: 'idle' };
        this.update(url, next);
        return next;
      });
    }
    const work = this.perform(product, settings, options.force ?? false).finally(() => this.inFlight.delete(url));
    this.inFlight.set(url, work);
    return work;
  }
  private async perform(product: PageProduct, settings: Settings, force: boolean): Promise<LookupState> {
    const url = product.canonicalUrl;
    try {
      const cached = !force ? await this.dependencies.readCache(url) : null;
      if (cached && isCacheFresh(cached)) { this.update(url, cached); return cached; }
      if (!settings.apiKey.trim()) { const state: LookupState = { status: 'needs_key' }; this.update(url, state); return state; }
      const now = Date.now();
      while (this.recentRuns.length && now - (this.recentRuns[0] ?? 0) > RATE_WINDOW_MS) this.recentRuns.shift();
      if (this.recentRuns.length >= MAX_LOOKUPS_PER_WINDOW) {
        const state: LookupState = { status: 'error', message: 'Rate limit reached (30 lookups per 10 minutes). Wait a few minutes and retry.' };
        this.update(url, state); return state;
      }
      this.recentRuns.push(now);
      const result = await this.dependencies.run(product, settings, force, state => this.update(url, state));
      await this.dependencies.writeCache(url, result);
      this.update(url, result);
      return result;
    } catch (error) {
      const state: LookupState = { status: 'error', message: errorMessage(error) };
      this.update(url, state); return state;
    }
  }
}
