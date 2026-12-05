import { z } from 'zod';
import type { DecisionOutcome, ProductRecord } from './types';
import sharp from 'sharp';
export type FalCall = { endpoint: string; model?: string; latencyMs: number; costUsd: number | null; requestId: string | null; response: unknown };
export const calls: FalCall[] = [];
export async function fal(endpoint: string, input: object): Promise<FalCall> {
  const key = process.env.FAL_KEY;
  if (!key) throw new Error('FAL_KEY missing; run through op run --env-file .env.tpl');
  const start = performance.now();
  const response = await fetch(`https://fal.run/${endpoint}`, { method: 'POST', headers: { Authorization: `Key ${key}`, 'Content-Type': 'application/json' }, body: JSON.stringify(input), signal: AbortSignal.timeout(120000) });
  const raw: unknown = await response.json();
  if (!response.ok) throw new Error(`FAL ${endpoint} HTTP ${response.status}: ${JSON.stringify(raw).slice(0,1500)}`);
  const usage = z.object({ usage: z.object({ cost: z.number() }).optional() }).parse(raw).usage;
  const result = { endpoint, model: 'model' in input && typeof input.model === 'string' ? input.model : undefined, latencyMs: Math.round(performance.now() - start), costUsd: usage?.cost ?? null, requestId: response.headers.get('x-fal-request-id') ?? response.headers.get('x-request-id'), response: raw };
  calls.push(result);
  return result;
}
export function parseJsonOutput(raw: unknown): unknown {
  const { output } = z.object({ output: z.string() }).parse(raw);
  const text = output.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  return JSON.parse(text);
}
export async function discoverStockistUrls(product: ProductRecord) {
  const call = await fal('openrouter/router', {
    model: 'google/gemini-2.5-flash:online', temperature: 0, max_tokens: 2500,
    prompt: `Search the live web for this exact clothing product: ${JSON.stringify({ brand: product.brand, title: product.title, sku: product.sku, styleCode: product.styleCode, excludeDomain: product.storeDomain })}. Find up to 8 direct product page URLs from the official brand store and other fashion retailers/boutiques carrying this exact garment and colorway. Prefer pages with on-model photography. Use exact style codes when useful. Include sold-out product pages if they still have photos. Do not invent URLs. Exclude ${product.storeDomain} and its subdomains. Avoid search results, category/collection pages, editorial articles, Pinterest, social media, and resale listings. Return ONLY strict JSON {"urls":[{"url":"https://...","store":"retailer name"}]}.`,
  });
  const parsed = z.object({ urls: z.array(z.object({ url: z.url(), store: z.string() })) }).parse(parseJsonOutput(call.response));
  const seen = new Set<string>();
  const urls = parsed.urls.filter(entry => {
    const url = new URL(entry.url);
    url.hash = '';
    for (const key of [...url.searchParams.keys()]) if (/^(?:utm_|fbclid|gclid)/.test(key)) url.searchParams.delete(key);
    const domain = url.hostname.replace(/^www\./, '');
    const key = url.href.replace(/\/$/, '');
    if (!['https:', 'http:'].includes(url.protocol) || domain === product.storeDomain || domain.endsWith('.' + product.storeDomain) || /\/(?:search|collections?|categor(?:y|ies))(?:\/|$)/i.test(url.pathname) || seen.has(key)) return false;
    seen.add(key); return true;
  }).slice(0, 8);
  return { urls, latencyMs: call.latencyMs, costUsd: call.costUsd, requestId: call.requestId };
}
export async function vision(dataUri: string, prompt: string, model: string) {
  try { return await fal('openrouter/router/vision', { image_urls: [dataUri], prompt, model, temperature: 0, max_tokens: 3000 }); }
  catch (error) {
    if (model === 'google/gemini-2.5-flash-lite' && /model|provider|not found/i.test(String(error))) {
      return fal('openrouter/router/vision', { image_urls: [dataUri], prompt, model: 'google/gemini-2.5-flash', temperature: 0, max_tokens: 3000 });
    }
    throw error;
  }
}
const personLabel = /^(?:person|man|woman|boy|girl|human|people|male|female|model)(?:\b|$)/i;
export async function florenceDecision(images: Buffer[]): Promise<DecisionOutcome> {
  const start = performance.now();
  const results = await Promise.all(images.map(async (buffer, i) => {
    const resized = await sharp(buffer).rotate().resize({ width: 900, height: 1200, fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 85 }).toBuffer();
    const call = await fal('fal-ai/florence-2-large/object-detection', { image_url: `data:image/jpeg;base64,${resized.toString('base64')}` });
    const boxes = z.object({ results: z.object({ bboxes: z.array(z.object({ label: z.string() }).passthrough()) }) }).parse(call.response).results.bboxes;
    return { index: i + 1, labels: boxes.map(b => b.label), boxes, cost: call.costUsd };
  }));
  const modelImageIndices = results.filter(r => r.labels.some(l => personLabel.test(l))).map(r => r.index);
  return { method: 'florence2', hasModelShot: modelImageIndices.length > 0, modelImageIndices, latencyMs: Math.round(performance.now() - start), costUsd: results.every(r => r.cost !== null) ? results.reduce((s, r) => s + (r.cost ?? 0), 0) : null, rawLabelsOrReason: JSON.stringify(results) };
}
export async function vlmDecision(dataUri: string, count: number): Promise<DecisionOutcome> {
  const call = await vision(dataUri, `Inspect this product gallery, numbered #1 through #${count}. Does ANY tile show the actual target clothing being WORN by a real human? Count cropped models with visible human body parts wearing the target clothing. Exclude a hand merely holding a garment, hangers, flat lays, ghost mannequins, plastic mannequins, drawings, and garment-shaped volume without real body evidence. Return ONLY JSON {"hasModelShot":boolean,"modelImageIndices":[1-based tile numbers],"reason":"brief visible evidence"}. Do not infer a human because clothing has a body-like silhouette.`, 'google/gemini-2.5-flash-lite');
  const parsed = z.object({ hasModelShot: z.boolean(), modelImageIndices: z.array(z.number().int().min(1).max(count)), reason: z.string() }).parse(parseJsonOutput(call.response));
  if (parsed.hasModelShot !== (parsed.modelImageIndices.length > 0)) throw new Error('VLM returned contradictory decision');
  return { method: 'vlm-contact-sheet', hasModelShot: parsed.hasModelShot, modelImageIndices: parsed.modelImageIndices, latencyMs: call.latencyMs, costUsd: call.costUsd, rawLabelsOrReason: parsed.reason };
}
