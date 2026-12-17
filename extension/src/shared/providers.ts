import * as z from 'zod/mini';
import type { MatchKind, Settings } from './types';

export const MODELS = {
  decision: 'google/gemini-3.1-flash-lite',
  discovery: 'google/gemini-3.1-flash-lite:online',
  verification: 'google/gemini-3.1-flash-lite',
};
const usageSchema = z.optional(z.object({ cost: z.catch(z.nullable(z.coerce.number().check(z.nonnegative())), null) }));
const falResponseSchema = z.object({ output: z.nullable(z.string()), usage: usageSchema });
const openRouterContentSchema = z.union([
  z.nullable(z.string()),
  z.pipe(z.array(z.looseObject({ text: z.optional(z.string()) })), z.transform(parts => parts.map(part => part.text ?? '').join('\n'))),
]);
const openRouterResponseSchema = z.object({
  choices: z.array(z.object({ message: z.object({ content: openRouterContentSchema, annotations: z.optional(z.array(z.unknown())) }) })).check(z.minLength(1)),
  usage: usageSchema,
});
const envelopeSchema = z.object({ error: z.optional(z.unknown()), choices: z.catch(z.optional(z.array(z.unknown())), undefined) });
const choiceErrorSchema = z.object({ error: z.optional(z.unknown()) });
const finishSchema = z.object({ finish_reason: z.optional(z.nullable(z.string())), native_finish_reason: z.optional(z.nullable(z.string())) });
const providerDetailSchema = z.union([
  z.string(),
  z.pipe(z.object({ message: z.optional(z.string()), code: z.optional(z.union([z.string(), z.number()])), msg: z.optional(z.string()) }),
    z.transform(value => [value.message ?? value.msg, value.code].filter(value => value !== undefined).join(' '))),
]);
export function sanitizeProviderError(text: string): string {
  return text.replace(/sk-or-[^\s"']+|Bearer\s+\S+|Key\s+\S+|data:image\/[^\s"']+/g, '[REDACTED]').replace(/\s+/g, ' ').trim().slice(0, 180);
}
function errorDetail(raw: unknown): string {
  const parsed = providerDetailSchema.safeParse(raw);
  return parsed.success ? sanitizeProviderError(parsed.data) : '';
}
export class ProviderError extends Error {
  readonly httpStatus: number | null;
  readonly errorCode: string | null;
  readonly latencyMs: number | null;
  constructor(message: string, meta: { httpStatus?: number | null; errorCode?: string | null; latencyMs?: number | null } = {}) {
    super(message);
    this.name = 'ProviderError';
    this.httpStatus = meta.httpStatus ?? null;
    this.errorCode = meta.errorCode ?? null;
    this.latencyMs = meta.latencyMs ?? null;
  }
}
function extractErrorCode(raw: unknown): string | null {
  const parsed = z.object({
    error: z.optional(z.looseObject({ code: z.optional(z.union([z.string(), z.number()])) })),
    detail: z.optional(z.union([z.array(z.looseObject({ type: z.optional(z.string()) })), z.looseObject({ code: z.optional(z.union([z.string(), z.number()])) })])),
  }).safeParse(raw);
  if (!parsed.success) return null;
  const code = parsed.data.error?.code ?? (Array.isArray(parsed.data.detail) ? parsed.data.detail[0]?.type : parsed.data.detail?.code);
  return code !== undefined ? String(code) : null;
}
function httpDetail(raw: unknown): string {
  const parsed = z.object({ error: z.optional(z.unknown()), detail: z.optional(z.unknown()) }).safeParse(raw);
  if (!parsed.success) return '';
  const detail = parsed.data.error ?? parsed.data.detail;
  return errorDetail(Array.isArray(detail) ? detail[0] : detail);
}
function providerName(provider: Settings['provider']): string { return provider === 'fal' ? 'fal.ai' : 'OpenRouter'; }
function parseResponse<T>(schema: z.ZodMiniType<T>, raw: unknown, stage: string): T {
  const parsed = schema.safeParse(raw);
  if (!parsed.success) throw new Error(`${stage}: unexpected response format (${parsed.error.issues[0]?.path.join('.') || 'response'})`);
  return parsed.data;
}
export function parseJsonText(text: string): unknown {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
  const cleaned = (fenced?.[1] ?? text).trim();
  const start = cleaned.indexOf('{');
  if (start !== -1) {
    let depth = 0, quoted = false, escaped = false;
    for (let index = start; index < cleaned.length; index++) {
      const char = cleaned[index];
      if (quoted) {
        if (escaped) escaped = false;
        else if (char === '\\') escaped = true;
        else if (char === '"') quoted = false;
      } else if (char === '"') quoted = true;
      else if (char === '{') depth++;
      else if (char === '}' && --depth === 0) {
        try { return JSON.parse(cleaned.slice(start, index + 1)); } catch { break; }
      }
    }
  } else {
    try { return JSON.parse(cleaned); } catch {}
  }
  throw new Error('Provider returned invalid JSON.');
}
export function parseProviderResponse(provider: Settings['provider'], raw: unknown, stage = 'Model request'): { output: unknown; costUsd: number | null; annotations?: unknown[] } {
  const name = providerName(provider);
  const envelope = envelopeSchema.safeParse(raw);
  const first = envelope.success ? envelope.data.choices?.[0] : undefined;
  const choiceError = choiceErrorSchema.safeParse(first);
  const error = (envelope.success ? envelope.data.error : undefined) ?? (choiceError.success ? choiceError.data.error : undefined);
  if (error !== undefined && error !== null) throw new Error(`${stage}: ${name} ${errorDetail(error) || 'returned a provider error'}.`);
  const parsedFinish = finishSchema.safeParse(first);
  const finish = parsedFinish.success ? [parsedFinish.data.finish_reason, parsedFinish.data.native_finish_reason] : [];
  if (finish.includes('content_filter')) throw new Error(`${stage}: ${name} blocked the response (content_filter).`);
  if (finish.includes('error')) throw new Error(`${stage}: ${name} failed to generate a response (error).`);
  const result = provider === 'fal' ? parseResponse(falResponseSchema, raw, stage) : parseResponse(openRouterResponseSchema, raw, stage);
  const message = 'choices' in result ? result.choices[0]?.message : undefined;
  const content = 'output' in result ? result.output : message?.content;
  if (!content?.trim()) {
    if (finish.includes('length')) throw new Error(`${stage}: ${name} reached the response token limit (length) without content.`);
    throw new Error(`${stage}: ${name} returned an empty response.`);
  }
  let output: unknown;
  try { output = parseJsonText(content); }
  catch { throw new Error(`${stage}: ${name} returned invalid JSON.`); }
  return { output, costUsd: result.usage?.cost ?? null, ...(message?.annotations ? { annotations: message.annotations } : {}) };
}
export type ModelRequest = { stage: string; model: string; prompt: string; image?: string };
export async function callModel(settings: Settings, request: ModelRequest) {
  const started = performance.now();
  const fal = settings.provider === 'fal';
  const name = providerName(settings.provider);
  const endpoint = fal ? `https://fal.run/openrouter/router${request.image ? '/vision' : ''}` : 'https://openrouter.ai/api/v1/chat/completions';
  const mandatoryReasoning = /google\/gemini-3\.(?:8-flash|5-flash)/.test(request.model);
  const body = fal
    ? { model: request.model, prompt: request.prompt, ...(request.image ? { image_urls: [request.image] } : {}), ...(mandatoryReasoning ? { reasoning: true } : {}), temperature: 0, max_tokens: 2500 }
    : {
        model: request.model,
        temperature: 0,
        max_tokens: mandatoryReasoning ? 4000 : 2500,
        reasoning: mandatoryReasoning ? { max_tokens: 1024, exclude: true } : { effort: 'none', exclude: true },
        messages: [{ role: 'user', content: request.image ? [{ type: 'text', text: request.prompt }, { type: 'image_url', image_url: { url: request.image } }] : request.prompt }],
      };
  try {
    const response = await fetch(endpoint, {
      method: 'POST', headers: { Authorization: `${fal ? 'Key' : 'Bearer'} ${settings.apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body), signal: AbortSignal.timeout(120_000), credentials: 'omit',
    });
    const text = await response.text();
    const redacted = settings.apiKey ? text.replaceAll(settings.apiKey, '[REDACTED]') : text;
    let raw: unknown;
    try { raw = JSON.parse(redacted); }
    catch {
      if (response.ok) throw new Error(`${request.stage}: ${name} returned invalid JSON.`);
      raw = null;
    }
    if (!response.ok) {
      const detail = httpDetail(raw), status = response.status, errorCode = extractErrorCode(raw);
      const latencyMs = Math.round(performance.now() - started);
      if (status === 401 || status === 403) throw new ProviderError(`${name} rejected your API key (HTTP ${status}). Check your key in Elsewear settings.`, { httpStatus: status, errorCode, latencyMs });
      if (status === 402) throw new ProviderError(`${name} returned HTTP 402 (no credits). Add credits to your account.`, { httpStatus: status, errorCode, latencyMs });
      if (status === 404) throw new ProviderError(`${request.stage} (${request.model}): model unavailable on ${name} (HTTP 404)${detail ? `: ${detail}` : ''}.`, { httpStatus: status, errorCode, latencyMs });
      if (status === 429) throw new ProviderError(`${name} rate limit reached (HTTP 429). Wait a moment and retry.`, { httpStatus: status, errorCode, latencyMs });
      throw new ProviderError(`${request.stage}: ${name} HTTP ${status}${detail ? ` — ${detail}` : ''}.`, { httpStatus: status, errorCode, latencyMs });
    }
    const result = parseProviderResponse(settings.provider, raw, request.stage);
    return { ...result, httpStatus: response.status, latencyMs: Math.round(performance.now() - started) };
  } catch (error) {
    const latencyMs = Math.round(performance.now() - started);
    const message = error instanceof Error ? error.message : 'Request failed';
    const clean = sanitizeProviderError(settings.apiKey ? message.replaceAll(settings.apiKey, '[REDACTED]') : message);
    if (error instanceof ProviderError) throw new ProviderError(clean, { httpStatus: error.httpStatus, errorCode: error.errorCode, latencyMs: error.latencyMs ?? latencyMs });
    throw new ProviderError(clean, { httpStatus: null, errorCode: null, latencyMs });
  }
}
export const discoverySchema = z.object({ urls: z.pipe(z.nullish(z.array(z.unknown())), z.transform(value => value ?? [])) });
const discoveryEntrySchema = z.union([
  z.pipe(z.string(), z.transform(url => ({ url, store: '' }))),
  z.object({ url: z.string(), store: z.pipe(z.nullish(z.string()), z.transform(value => value ?? '')) }),
]);
function discoveryUrl(value: string): string | null {
  const markdown = /\[[^\]]*\]\((https?:\/\/[^\s]+)\)/.exec(value.trim());
  const url = (markdown?.[1] ?? value).trim().replace(/(?:\[\d+\]|[.,;:!?)])+$/g, '');
  const parsed = z.url({ protocol: /^https?$/ }).safeParse(url);
  return parsed.success ? parsed.data : null;
}
// Search models sometimes invent catalog URLs with filler IDs (123456, A10000000000, 999999) instead of real ones.
// Only a whole path segment or query value counts, so real slugs like /products/tee-1234567 or /item/2000000000 pass.
// Leading zero padding of a real ID is fine (andpheb.com/en/items/000000006809/); a run of nothing but zeros is not.
const FILLER_ID = /^(?:[a-z]{0,3}0*12345(?:6(?:7(?:8(?:9)?)?)?)?|[a-z]{0,3}10{12,}|0{6,}|([1-9])\1{5,}|x{3,})(?:\.[a-z]{2,5})?$/i;
export function isPlaceholderUrl(url: string): boolean {
  const parsed = new URL(url);
  if (/(?:^|\.)example\.(?:com|org|net)$|^localhost$/i.test(parsed.hostname)) return true;
  parsed.searchParams.delete('variant'); // Real Shopify variant IDs can contain long zero runs.
  const segments = parsed.pathname.split('/').map(segment => { try { return decodeURIComponent(segment); } catch { return segment; } });
  return [...segments, ...parsed.searchParams.values()].some(token => FILLER_ID.test(token));
}
const citationSchema = z.object({ url_citation: z.object({ url: z.string(), title: z.optional(z.string()) }) });
export function parseDiscovery(raw: unknown, annotations: unknown[] = []) {
  const parsed = discoverySchema.safeParse(raw);
  const listed = (parsed.success ? parsed.data.urls : []).flatMap(entry => {
    const parsedEntry = discoveryEntrySchema.safeParse(entry);
    if (!parsedEntry.success) return [];
    const url = discoveryUrl(parsedEntry.data.url);
    // Model-written URLs are ungrounded and may be invented; grounded citations below come from real search results.
    return url ? [{ url, store: parsedEntry.data.store, placeholder: isPlaceholderUrl(url) }] : [];
  });
  const cited = annotations.flatMap(annotation => {
    const citation = citationSchema.safeParse(annotation);
    const url = citation.success ? discoveryUrl(citation.data.url_citation.url) : null;
    return url && citation.success ? [{ url, store: citation.data.url_citation.title ?? '', placeholder: false }] : [];
  });
  // Citations are pages the search engine actually returned, so they lead; model-listed URLs fill in after each one.
  const merged = Array.from({ length: Math.max(cited.length, listed.length) }, (_, index) => [cited[index], listed[index]]).flat();
  const seen = new Set<string>();
  const urls = merged.flatMap(entry => {
    if (!entry || entry.placeholder) return [];
    const key = entry.url.replace(/\/$/, '');
    if (seen.has(key)) return [];
    seen.add(key);
    return [{ url: entry.url, store: entry.store }];
  });
  return { urls: urls.slice(0, 20) };
}
export function parseDecision(raw: unknown, count: number) {
  const parsed = parseResponse(z.object({ hasModelShot: z.boolean(), modelImageIndices: z.optional(z.array(z.int())), reason: z.string() }), raw, 'Gallery check');
  const indices = [...new Set((parsed.modelImageIndices ?? []).filter(index => index >= 1 && index <= count))];
  if (parsed.hasModelShot !== (indices.length > 0)) throw new Error('Gallery check: contradictory gallery decision.');
  return { ...parsed, modelImageIndices: indices };
}
const matchEntrySchema = z.object({
  index: z.int(), confidence: z.number().check(z.gte(0), z.lte(1)), view: z.string(), reason: z.string(),
  matchKind: z.optional(z.nullable(z.string())), differenceNote: z.optional(z.nullable(z.string())),
  sameLengthAndType: z.optional(z.nullable(z.boolean())),
});
export type ParsedMatch = { index: number; confidence: number; view: string; reason: string; matchKind: MatchKind; differenceNote?: string };
export function parseMatches(raw: unknown, count: number): ParsedMatch[] {
  const parsed = parseResponse(z.object({ matches: z.array(z.unknown()) }), raw, 'Photo verification');
  const seen = new Set<number>();
  // One malformed entry (say, a match without its reason) is dropped rather than failing the whole verification.
  const entries = parsed.matches.flatMap(entry => { const match = matchEntrySchema.safeParse(entry); return match.success ? [match.data] : []; });
  return entries.filter(match => {
    // The verifier sometimes lists a garment it has itself judged a different length or type (a tunic for a jacket).
    if (match.index < 1 || match.index > count || match.confidence < 0.8 || match.sameLengthAndType === false || seen.has(match.index)) return false;
    seen.add(match.index); return true;
  }).map(({ matchKind, differenceNote, sameLengthAndType: _, ...match }): ParsedMatch => {
    // Anything but an explicit different_colorway is an exact match: older prompts and terse replies omit the field.
    if (matchKind?.trim().toLowerCase() !== 'different_colorway') return { ...match, matchKind: 'exact' };
    const note = differenceNote?.replace(/\s+/g, ' ').trim().slice(0, 80);
    return { ...match, matchKind: 'different_colorway', ...(note ? { differenceNote: note } : {}) };
  }).sort((a, b) => b.confidence - a.confidence);
}
