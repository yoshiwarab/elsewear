export type ProductRecord = {
  url: string; storeDomain: string; brand: string; title: string;
  sku?: string; styleCode?: string; galleryImages: string[];
};
export type DecisionOutcome = {
  method: 'florence2' | 'vlm-contact-sheet'; hasModelShot: boolean;
  modelImageIndices: number[]; latencyMs: number; costUsd: number | null;
  rawLabelsOrReason: string;
};
export type SearchCandidate = {
  imageUrl: string; sourcePageUrl: string; sourceDomain: string; title: string; query: string;
  modelNote?: string;
};
export type VerifiedMatch = {
  index: number; imageUrl: string; sourcePageUrl: string; sourceDomain: string;
  confidence: number; view: string; reason: string;
};
export type ProductRunResult = {
  product: ProductRecord; expectedHasModelShot: boolean | null; decisions: DecisionOutcome[];
  queries: string[]; candidatesFound: number; candidatesInSheet: number; matches: VerifiedMatch[];
  contactSheetPath: string | null; summaryStripPath: string | null; totalLatencyMs: number;
  stockistUrlsFound: number; stockistsFetched: number; searchLatencyMs: number | null;
  decisionCostUsd: number | null; searchCostUsd: number | null; verificationCostUsd: number | null; totalCostUsd: number | null;
};
export type ImageCandidate = SearchCandidate & { buffer: Buffer };
