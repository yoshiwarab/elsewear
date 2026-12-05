import "./register";
import { mkdir, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import sharp from "sharp";
import { z } from "zod";
import { context, spend, type Context } from "./hooks";
import { extract } from "./extract";
import { contactSheet, loadImage } from "./images";
const { runPipeline } = await import("../extension/src/background/pipeline");
const { MODELS, parseDecision, parseDiscovery, parseMatches, callModel } =
  await import("../extension/src/shared/providers");
const { stockistUrls, sheetThumbnailUrl } =
  await import("../extension/src/shared/urls");
const { fetchStockistGallery, prioritizeGallery, sampleCandidates } =
  await import("../extension/src/background/stockists");
// These imports are also used by the unmodified pipeline; retain identities in the run manifest.
const productionModules = {
  callModel,
  fetchStockistGallery,
  prioritizeGallery,
  sampleCandidates,
  sheetThumbnailUrl,
};
const itemSchema = z.object({
  id: z.string(),
  url: z.url(),
  boutique: z.string(),
  category: z.enum(["pants", "jackets", "shirts", "knitwear", "shorts"]),
  expectedHasModel: z.boolean(),
  groundTruth: z.object({ proof: z.string(), notes: z.string() }),
});
const datasetSchema = z
  .object({ baselineCommit: z.string(), items: z.array(itemSchema).length(18) })
  .passthrough();
const args = process.argv.slice(2),
  outIndex = args.indexOf("--out"),
  out = outIndex >= 0 ? args[outIndex + 1] : "eval/out/baseline",
  tier2 = !args.includes("--no-tier2");
if (!out) throw Error("--out requires a directory");
if (!process.env.FAL_KEY) throw Error("FAL_KEY must be injected with op run");
const datasetText = await Bun.file("eval/dataset.json").text(),
  dataset = datasetSchema.parse(JSON.parse(datasetText));
if (dataset.items.filter((i) => i.expectedHasModel).length !== 3)
  throw Error("Expected exactly 3 controls and 15 no-model products");
const head = execFileSync("git", ["rev-parse", "HEAD"], {
  encoding: "utf8",
}).trim();
const taxonomy = z.object({ datasetSha256: z.string(), failures: z.array(z.object({ id: z.string(), bucket: z.string() })) }).parse(await Bun.file("eval/out/baseline/taxonomy.json").json());
if (createHash("sha256").update(datasetText).digest("hex") !== taxonomy.datasetSha256) throw Error("Dataset differs from the frozen baseline audit");
const extensionDiff = execFileSync("git", ["diff", "HEAD", "--", "extension/"], { encoding: "utf8" });
await mkdir(out, { recursive: true });
if (await Bun.file(`${out}/results.json`).exists())
  throw Error(
    `Refusing to overwrite ${out}/results.json; choose a fresh --out directory`,
  );
const runStarted = new Date().toISOString();
async function proofSheets(id: string, c: Context) {
  const sheets = c.models
    .filter((m) => m.stage.startsWith("Photo verification") && m.request.image)
    .map((m) => Buffer.from(m.request.image!.split(",")[1]!, "base64"));
  if (!sheets.length) {
    const images = await Promise.allSettled(
      c.stockists
        .flatMap((s) => s.images)
        .slice(0, 14)
        .map((i) => loadImage(i.imageUrl, 480)),
    );
    const loaded = images.flatMap((r) =>
      r.status === "fulfilled" ? [r.value] : [],
    );
    if (loaded.length)
      sheets.push(
        Buffer.from(
          (
            await contactSheet(
              loaded.map((i, n) => ({ bitmap: i.bitmap, label: `#${n + 1}` })),
            )
          ).split(",")[1]!,
          "base64",
        ),
      );
  }
  if (!sheets.length) {
    await sharp({
      create: { width: 256, height: 336, channels: 3, background: "#eeeeec" },
    })
      .png()
      .toFile(`${out}/${id}-sheet.png`);
    return;
  }
  let top = 0,
    width = 0;
  const overlays = [];
  for (const bytes of sheets) {
    const m = await sharp(bytes).metadata();
    overlays.push({ input: bytes, left: 0, top });
    top += m.height ?? 0;
    width = Math.max(width, m.width ?? 0);
  }
  await sharp({
    create: { width, height: top, channels: 3, background: "#eeeeec" },
  })
    .composite(overlays)
    .png()
    .toFile(`${out}/${id}-sheet.png`);
}
async function runItem(item: z.infer<typeof itemSchema>) {
  const started = performance.now(),
    c: Context = {
      started,
      models: [],
      stockists: [],
      pending: [],
      tier2: false,
    };
  return context.run(c, async () => {
    let extracted = null,
      resultStatus = "error",
      error: string | undefined,
      totalLatencyMs = 0,
      firstReadyMs: number | null = null,
      matches: import("../extension/src/shared/types").VerifiedMatch[] = [],
      pipelineLatencyMs = 0,
      tier1Matched = false,
      tierUsed: 1 | 2 = 1;
    try {
      const { product } = await extract(item.url);
      extracted = {
        brand: product.brand,
        title: product.title,
        sku: product.sku ?? null,
        styleCode: product.styleCode ?? null,
        galleryCount: product.galleryImages.length,
        galleryImages: product.galleryImages,
      };
      const pipelineStarted = performance.now();
      const result = await runPipeline(
        product,
        { provider: "fal", apiKey: process.env.FAL_KEY!, autoDetect: true },
        false,
        (state) => {
          if (state.status === "ready" && firstReadyMs === null)
            firstReadyMs = Math.round(performance.now() - started);
        },
        { tier2 },
      );
      totalLatencyMs = Math.round(performance.now() - started);
      pipelineLatencyMs = Math.round(performance.now() - pipelineStarted);
      resultStatus = result.status;
      if (result.status === "ready") matches = result.matches;
      if (result.status === "ready" || result.status === "no_matches") {
        tier1Matched = result.tier1Matched ?? result.status === "ready";
        tierUsed = result.tierUsed ?? 1;
      }
    } catch (e) {
      error = e instanceof Error ? e.message : "Item failed";
      totalLatencyMs = Math.round(performance.now() - started);
    }
    // Production starts discovery speculatively even for controls. Include every completed request in spend.
    await Promise.allSettled(c.pending);
    const decisionEvent = c.models.find((m) => m.stage === "Gallery check"),
      discoveryEvent = c.models.find((m) => m.stage === "Stockist search");
    const discovery = discoveryEvent?.result
      ? parseDiscovery(
          discoveryEvent.result.output,
          discoveryEvent.result.annotations,
        )
      : null;
    const wave1Event = c.models.find(
      (m) => m.stage === "Photo verification (wave 1)",
    );
    const wave1Count = wave1Event
      ? Number(/#1 to #(\d+)/.exec(wave1Event.request.prompt)?.[1] ?? 0)
      : 0;
    const wave1Matches = wave1Event?.result
      ? parseMatches(wave1Event.result.output, wave1Count)
      : [];
    const totalCostUsd = c.models.every(
      (m) => m.result?.costUsd !== null && m.result?.costUsd !== undefined,
    )
      ? c.models.reduce((n, m) => n + (m.result?.costUsd ?? 0), 0)
      : null;
    const row = {
      id: item.id,
      url: item.url,
      boutique: item.boutique,
      category: item.category,
      expectedHasModel: item.expectedHasModel,
      extracted,
      decision: decisionEvent?.result
        ? {
            ...parseDecision(
              decisionEvent.result.output,
              Math.min(6, extracted?.galleryCount ?? 0),
            ),
            latencyMs: decisionEvent.result.latencyMs,
          }
        : null,
      discovery: discoveryEvent
        ? {
            latencyMs: discoveryEvent.result?.latencyMs ?? null,
            rawUrlsCount: discovery?.urls.length ?? 0,
            filteredUrls: stockistUrls(
              discovery?.urls.map((i) => i.url) ?? [],
              new URL(item.url).hostname.replace(/^www\./, ""),
            ),
            costUsd: discoveryEvent.result?.costUsd ?? null,
          }
        : null,
      stockists: c.stockists,
      wave1: {
        candidatesCount: wave1Count,
        matchesCount: wave1Matches.length,
        firstReadyMs: wave1Matches.length
          ? (wave1Event?.endedMs ?? null)
          : null,
      },
      firstReadyMs,
      tierUsed,
      tier1Matched,
      finalMatched: matches.length > 0,
      totalMatches: matches.length,
      matchDomains: [...new Set(matches.map((m) => m.sourceDomain))],
      matchedUrls: matches.map((m) => m.imageUrl),
      matches,
      resultStatus,
      totalLatencyMs,
      pipelineLatencyMs,
      totalCostUsd,
      ...(error ? { error } : {}),
    };
    if (resultStatus !== "has_model_already") await proofSheets(item.id, c);
    if (matches.length && extracted) {
      const loaded = await Promise.allSettled(
        [extracted.galleryImages[0]!, ...matches.map((m) => m.imageUrl)].map(
          (u) => loadImage(u, 480),
        ),
      );
      const good = loaded.flatMap((r, n) =>
        r.status === "fulfilled"
          ? [
              {
                bitmap: r.value.bitmap,
                label: n === 0 ? "#0 TARGET" : `#${n} MATCH`,
                target: n === 0,
              },
            ]
          : [],
      );
      if (good.length) {
        const data = await contactSheet(good);
        await writeFile(
          `${out}/${item.id}-matches.jpg`,
          Buffer.from(data.split(",")[1]!, "base64"),
        );
      }
    }
    await writeFile(`${out}/${item.id}.json`, JSON.stringify(row, null, 2));
    await writeFile(
      `${out}/${item.id}-trace.json`,
      JSON.stringify(
        c.models.map(({ request, ...m }) => ({
          ...m,
          model: request.model,
          prompt: request.prompt,
          imageFile: request.image
            ? `${item.id}-${request.stage.replaceAll(/[^a-z0-9]/gi, "-")}.jpg`
            : null,
        })),
        null,
        2,
      ),
    );
    for (const m of c.models)
      if (m.request.image)
        await writeFile(
          `${out}/${item.id}-${m.request.stage.replaceAll(/[^a-z0-9]/gi, "-")}.jpg`,
          Buffer.from(m.request.image.split(",")[1]!, "base64"),
        );
    console.log(
      `${item.id.padEnd(78)} ${resultStatus.padEnd(18)} matches=${matches.length} first=${firstReadyMs ?? "-"}ms total=${totalLatencyMs}ms cost=${totalCostUsd?.toFixed(6) ?? "unknown"}`,
    );
    return row;
  });
}
const results: Awaited<ReturnType<typeof runItem>>[] = [];
let next = 0;
await Promise.all(
  Array.from({ length: 3 }, async () => {
    while (next < dataset.items.length) {
      const item = dataset.items[next++];
      if (item) results.push(await runItem(item));
    }
  }),
);
results.sort(
  (a, b) =>
    dataset.items.findIndex((i) => i.id === a.id) -
    dataset.items.findIndex((i) => i.id === b.id),
);
const percentile = (values: number[], p: number) => {
  const s = values.toSorted((a, b) => a - b);
  if (!s.length) return null;
  if (p === 0.5)
    return s.length % 2
      ? s[Math.floor(s.length / 2)]
      : ((s[s.length / 2 - 1] ?? 0) + (s[s.length / 2] ?? 0)) / 2;
  return s[Math.ceil(s.length * p) - 1];
};
const first = results
    .filter((r) => !r.expectedHasModel && r.resultStatus === "ready")
    .flatMap((r) => (r.firstReadyMs === null ? [] : [r.firstReadyMs])),
  total = results
    .filter((r) => !r.expectedHasModel)
    .map((r) => r.totalLatencyMs);
// The unfindable item is fixed by the pre-iteration baseline audit, never inferred from this run's failures.
const unfindableIds = taxonomy.failures.filter(item => item.bucket === "truly_unfindable").map(item => item.id);
const recall = (tier: "tier1Matched" | "finalMatched", findable = false) => ({
  ready: results.filter(r => !r.expectedHasModel && (!findable || !unfindableIds.includes(r.id)) && r[tier]).length,
  total: findable ? 15 - unfindableIds.length : 15,
});
const metrics = {
  tier1RawRecall: recall("tier1Matched"),
  tier1FindableRecall: recall("tier1Matched", true),
  combinedRawRecall: recall("finalMatched"),
  combinedFindableRecall: recall("finalMatched", true),
  rawRecall: {
    ready: results.filter(
      (r) => !r.expectedHasModel && r.resultStatus === "ready",
    ).length,
    total: 15,
  },
  controlAccuracy: {
    skipped: results.filter(
      (r) => r.expectedHasModel && r.resultStatus === "has_model_already",
    ).length,
    total: 3,
  },
  firstReadyMs: {
    median: percentile(first, 0.5),
    p90: percentile(first, 0.9),
    denominator: first.length,
  },
  totalLatencyMs: {
    median: percentile(total, 0.5),
    p90: percentile(total, 0.9),
    denominator: total.length,
  },
  errors: results.filter((r) => r.resultStatus === "error").length,
  totalCostUsd: spend().unknownCosts ? null : spend().spent,
  unknownCostRequests: spend().unknownCosts,
};
const sources = [
  "extension/src/background/pipeline.ts",
  "extension/src/background/contact-sheet.ts",
  "extension/src/background/stockists.ts",
  "extension/src/shared/providers.ts",
  "extension/src/content/extract.ts",
  "extension/src/shared/urls.ts",
  "extension/src/shared/product-data.ts",
  "eval/extract.ts",
  "eval/run.ts",
  "eval/hooks.ts",
  "eval/register.ts",
];
await writeFile(
  `${out}/results.json`,
  JSON.stringify(
    {
      manifest: {
        head,
        extensionDiffSha256: createHash("sha256").update(extensionDiff).digest("hex"),
        baselineCommit: dataset.baselineCommit,
        runStarted,
        runEnded: new Date().toISOString(),
        datasetSha256: createHash("sha256").update(datasetText).digest("hex"),
        concurrency: 3,
        tier2,
        models: MODELS,
        productionModules: Object.keys(productionModules),
        sourceHashes: Object.fromEntries(
          await Promise.all(
            sources.map(async (f) => [
              f,
              createHash("sha256")
                .update(new Uint8Array(await Bun.file(f).arrayBuffer()))
                .digest("hex"),
            ]),
          ),
        ),
        timing:
          "Cold per-item wall time including target HTML extraction; excludes proof-file generation and waiting for speculative search after a control skips. Pipeline latency also recorded. One trial; no comparative speedup claim.",
      },
      metrics,
      results,
    },
    null,
    2,
  ),
);
console.table(
  results.map((r) => ({
    id: r.id,
    status: r.resultStatus,
    matches: r.totalMatches,
    firstReadyMs: r.firstReadyMs,
    totalLatencyMs: r.totalLatencyMs,
  })),
);
console.log(JSON.stringify(metrics, null, 2));
