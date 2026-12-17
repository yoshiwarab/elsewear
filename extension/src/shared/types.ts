import * as z from 'zod/mini';

export const webUrl = z.url().check(z.refine(value => ['https:', 'http:'].includes(new URL(value).protocol), 'Expected an HTTP URL'));
export const settingsSchema = z.object({ provider: z.enum(['fal', 'openrouter']), apiKey: z.string().check(z.maxLength(1000)), autoDetect: z.boolean() });
export type ProviderId = 'fal' | 'openrouter';
export type Settings = z.infer<typeof settingsSchema>;
export const defaultSettings: Settings = { provider: 'fal', apiKey: '', autoDetect: true };
export const pageProductSchema = z.object({
  url: webUrl, canonicalUrl: webUrl, storeDomain: z.string(), brand: z.string(), title: z.string().check(z.minLength(1)),
  sku: z.optional(z.string()), styleCode: z.optional(z.string()), galleryImages: z.array(webUrl).check(z.minLength(1), z.maxLength(60)),
});
export type PageProduct = z.infer<typeof pageProductSchema>;
export const matchKindSchema = z.enum(['exact', 'different_colorway']);
export type MatchKind = z.infer<typeof matchKindSchema>;
// matchKind and differenceNote are optional so entries cached before they existed still parse (they were all exact).
export const verifiedMatchSchema = z.object({ imageUrl: webUrl, sourcePageUrl: webUrl, sourceDomain: z.string(), confidence: z.number().check(z.gte(0), z.lte(1)), view: z.string(), reason: z.string(), modelNote: z.optional(z.string()), matchKind: z.optional(matchKindSchema), differenceNote: z.optional(z.string()) });
export type VerifiedMatch = z.infer<typeof verifiedMatchSchema>;
const cost = z.nullable(z.number().check(z.nonnegative()));
export const lookupStateSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('idle') }),
  z.object({ status: z.literal('needs_key') }),
  z.object({ status: z.literal('checking_gallery') }),
  z.object({ status: z.literal('has_model_already'), modelImageIndices: z.array(z.int().check(z.positive())), reason: z.string(), costUsd: cost, checkedAt: z.number() }),
  z.object({ status: z.literal('searching_stockists') }),
  z.object({ status: z.literal('verifying_matches'), candidateCount: z.int(), stockistCount: z.int() }),
  z.object({ status: z.literal('ready'), tierUsed: z.optional(z.union([z.literal(1), z.literal(2)])), tier1Matched: z.optional(z.boolean()), matches: z.array(verifiedMatchSchema).check(z.minLength(1)), matchKind: z.optional(matchKindSchema), searchedStockists: z.int(), totalCostUsd: cost, cachedAt: z.number() }),
  z.object({ status: z.literal('no_matches'), tierUsed: z.optional(z.union([z.literal(1), z.literal(2)])), tier1Matched: z.optional(z.boolean()), searchedStockists: z.int(), reason: z.string(), totalCostUsd: cost, cachedAt: z.number() }),
  z.object({ status: z.literal('error'), message: z.string() }),
]);
export type LookupState = z.infer<typeof lookupStateSchema>;
export type CachedState = Extract<LookupState, { status: 'ready' | 'no_matches' | 'has_model_already' }>;
export const extensionMessageSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('LOOKUP'), product: pageProductSchema, force: z.optional(z.boolean()), automatic: z.optional(z.boolean()) }),
  z.object({ type: z.literal('GET_STATE'), canonicalUrl: webUrl }),
  z.object({ type: z.literal('STATE_UPDATED'), canonicalUrl: webUrl, state: lookupStateSchema }),
  z.object({ type: z.literal('GET_PRODUCT') }),
  z.object({ type: z.literal('SETTINGS_CHANGED') }),
  z.object({ type: z.literal('OPEN_GALLERY') }),
  z.object({ type: z.literal('OPEN_SETTINGS') }),
  z.object({ type: z.literal('CLEAR_CACHE') }),
  z.object({ type: z.literal('GET_CACHE_COUNT') }),
]);
export type ExtensionMessage = z.infer<typeof extensionMessageSchema>;
export const productReplySchema = z.object({ product: z.nullable(pageProductSchema), state: lookupStateSchema });
export const stateReplySchema = z.object({ state: lookupStateSchema });
export async function getSettings(): Promise<Settings> {
  const stored = await chrome.storage.local.get('settings');
  const parsed = settingsSchema.safeParse(stored.settings);
  return parsed.success ? parsed.data : { ...defaultSettings };
}
export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'Something went wrong. Please retry.';
}
