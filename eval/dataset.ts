import { createHash } from "node:crypto";
import { z } from "zod";

export const itemSchema = z
  .object({
    id: z.string(),
    url: z.url(),
    boutique: z.string(),
    category: z.enum(["pants", "jackets", "shirts", "knitwear", "shorts"]),
    expectedHasModel: z.boolean(),
    // Schema v2 ground truth. All optional, so v1 items stay valid unchanged.
    /** Manufacturer code production extractStyleCode must return for this page. */
    expectedStyleCode: z.string().optional(),
    /** Accepted photos needed to count as multi-angle coverage. */
    minExpectedPhotos: z.number().int().positive().optional(),
    /** exact: only the same colorway counts. same_cut_ok: a same-cut, different-colorway fallback is acceptable. */
    colorwayPolicy: z.enum(["exact", "same_cut_ok"]).optional(),
    /** Accepted matches from these domains are graded known_good. */
    knownGoodDomains: z.array(z.string()).optional(),
    knownGoodImages: z.array(z.url()).optional(),
    /** Accepting any of these is a precision failure and fails --gate. */
    knownBadImages: z.array(z.url()).optional(),
    groundTruth: z
      .object({ proof: z.string().optional(), notes: z.string() })
      .passthrough(),
  })
  .passthrough();
export type DatasetItem = z.infer<typeof itemSchema>;

export const datasetSchema = z
  .object({
    schemaVersion: z.union([z.literal(1), z.literal(2)]),
    baselineCommit: z.string(),
    items: z.array(itemSchema).min(1),
  })
  .passthrough()
  .superRefine((dataset, ctx) => {
    const seen = new Set<string>();
    for (const item of dataset.items) {
      if (seen.has(item.id))
        ctx.addIssue({ code: "custom", message: `Duplicate item id ${item.id}` });
      seen.add(item.id);
    }
  });

export async function loadDataset(path = "eval/dataset.json") {
  const text = await Bun.file(path).text();
  return {
    text,
    sha256: createHash("sha256").update(text).digest("hex"),
    dataset: datasetSchema.parse(JSON.parse(text)),
  };
}

/** Comma-separated, case-insensitive substrings matched against id, URL, boutique and category. */
export function filterItems(items: DatasetItem[], filter?: string) {
  const terms = (filter ?? "")
    .split(",")
    .map((t) => t.trim().toLowerCase())
    .filter(Boolean);
  if (!terms.length) return items;
  return items.filter((item) =>
    terms.some((t) =>
      [item.id, item.url, item.boutique, item.category].some((f) =>
        f.toLowerCase().includes(t),
      ),
    ),
  );
}
