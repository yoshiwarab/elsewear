import "./register";
import { mkdir, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { parseArgs } from "node:util";
import sharp from "sharp";
import { z } from "zod";
import { context, spend, SPEND_GUARD_USD, type Context } from "./hooks";
import { extract } from "./extract";
import { contactSheet, loadImage } from "./images";
import { filterItems, loadDataset, type DatasetItem } from "./dataset";
import { computeMetrics, gate, gradeMatch, type ScoredRow } from "./metrics";
import { modelFixtures, startRecording, startReplay, type Fixtures } from "./replay";
const { runPipeline, extractStyleCode } = await import("../extension/src/background/pipeline");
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

const { values: flags } = parseArgs({
  options: {
    out: { type: "string" },
    filter: { type: "string" },
    "no-tier2": { type: "boolean", default: false },
    "no-record": { type: "boolean", default: false },
    replay: { type: "string" },
    "live-verify": { type: "boolean", default: false },
    gate: { type: "boolean", default: false },
    baseline: { type: "string" },
    "min-recall": { type: "string" },
    "max-first-ready-ms": { type: "string" },
    "max-avg-cost": { type: "string" },
    tolerance: { type: "string", default: "0.25" },
    taxonomy: { type: "string", default: "eval/out/baseline/taxonomy.json" },
    concurrency: { type: "string", default: "3" },
  },
  strict: true,
});
const num = (name: string, value?: string) => {
  if (value === undefined) return undefined;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) throw Error(`--${name} must be a non-negative number`);
  return n;
};
const out = flags.out ?? `eval/out/run-${new Date().toISOString().replaceAll(/[:.]/g, "-")}`,
  tier2 = !flags["no-tier2"],
  replayDir = flags.replay,
  liveVerify = flags["live-verify"],
  concurrency = Math.max(1, num("concurrency", flags.concurrency) ?? 3);
if (liveVerify && !replayDir) throw Error("--live-verify only applies with --replay");
if ((!replayDir || liveVerify) && !process.env.FAL_KEY)
  throw Error("FAL_KEY must be injected with op run (not needed for --replay without --live-verify)");

const { text: datasetText, sha256: datasetSha256, dataset } = await loadDataset();
const replay = replayDir ? await startReplay(replayDir, { liveVerify }) : null;
// Replay scores only what the fixtures recorded; other items would fail on unrecorded pages.
const items = filterItems(dataset.items, flags.filter).filter(
  (item) => !replay || item.id in replay.fixtures.models,
);
if (!items.length) {
  replay?.stop();
  throw Error(`No dataset items to run${flags.filter ? ` for --filter ${flags.filter}` : ""}${replay ? " among the recorded items" : ""}`);
}
const head = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
const extensionDiff = execFileSync("git", ["diff", "HEAD", "--", "extension/"], { encoding: "utf8" });

// The baseline audit's unfindable label is optional: a fresh checkout has no eval/out/.
const taxonomySchema = z.object({
  datasetSha256: z.string(),
  failures: z.array(z.object({ id: z.string(), bucket: z.string() })),
});
const taxonomyFile = Bun.file(flags.taxonomy);
const taxonomy = (await taxonomyFile.exists()) ? taxonomySchema.parse(await taxonomyFile.json()) : null;
const unfindableIds = (taxonomy?.failures ?? [])
  .filter((f) => f.bucket === "truly_unfindable" && dataset.items.some((i) => i.id === f.id))
  .map((f) => f.id);
const baselineFile = flags.baseline ? Bun.file(flags.baseline) : null;
if (baselineFile && !(await baselineFile.exists())) throw Error(`--baseline ${flags.baseline} does not exist`);
const baseline = baselineFile ? (await baselineFile.json()) as { results: { id: string; expectedHasModel: boolean; finalMatched?: boolean; firstReadyMs?: number | null; totalCostUsd?: number | null }[] } : undefined;

await mkdir(out, { recursive: true });
if (await Bun.file(`${out}/results.json`).exists())
  throw Error(`Refusing to overwrite ${out}/results.json; choose a fresh --out directory`);
const recorder = !replay && !flags["no-record"] ? startRecording(out) : null;
const recordedModels: Fixtures["models"] = {};
const runStarted = new Date().toISOString();

const fileStage = (stage: string) => stage.replaceAll(/[^a-z0-9]/gi, "-");
async function proofSheets(id: string, c: Context) {
  const sheets = c.models
    .filter((m) => m.stage.startsWith("Photo verification") && m.request.image)
    .map((m) => Buffer.from(m.request.image!.split(",")[1]!, "base64"));
  if (!sheets.length) {
    const images = await Promise.allSettled(
      c.stockists.flatMap((s) => s.images).slice(0, 14).map((i) => loadImage(i.imageUrl, 480)),
    );
    const loaded = images.flatMap((r) => (r.status === "fulfilled" ? [r.value] : []));
    if (loaded.length)
      sheets.push(
        Buffer.from(
          (await contactSheet(loaded.map((i, n) => ({ bitmap: i.bitmap, label: `#${n + 1}` })))).split(",")[1]!,
          "base64",
        ),
      );
  }
  if (!sheets.length) {
    await sharp({ create: { width: 256, height: 336, channels: 3, background: "#eeeeec" } })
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
  await sharp({ create: { width, height: top, channels: 3, background: "#eeeeec" } })
    .composite(overlays)
    .png()
    .toFile(`${out}/${id}-sheet.png`);
}

async function runItem(item: DatasetItem) {
  const started = performance.now(),
    c: Context = { id: item.id, started, models: [], stockists: [], pending: [], tier2: false };
  return context.run(c, async () => {
    let extracted = null,
      resultStatus = "error",
      error: string | undefined,
      totalLatencyMs = 0,
      firstReadyMs: number | null = null,
      matches: import("../extension/src/shared/types").VerifiedMatch[] = [],
      pipelineLatencyMs = 0,
      tier1Matched = false,
      tierUsed: 1 | 2 = 1,
      matchKind: "exact" | "different_colorway" | null = null,
      styleCode: string | null = null;
    try {
      const { product } = await extract(item.url);
      styleCode = extractStyleCode(product) ?? null;
      extracted = {
        brand: product.brand,
        title: product.title,
        sku: product.sku ?? null,
        styleCode: product.styleCode ?? null,
        extractedStyleCode: styleCode,
        galleryCount: product.galleryImages.length,
        galleryImages: product.galleryImages,
      };
      const pipelineStarted = performance.now();
      const result = await runPipeline(
        product,
        { provider: "fal", apiKey: process.env.FAL_KEY || "replay", autoDetect: true },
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
      if (result.status === "ready") {
        matches = result.matches;
        matchKind = result.matchKind ?? "exact";
      }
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
      discoveryEvent = c.models.find((m) => m.stage === "Stockist search"),
      verifyEvents = c.models.filter((m) => m.stage.startsWith("Photo verification"));
    const discovery = discoveryEvent?.result
      ? parseDiscovery(discoveryEvent.result.output, discoveryEvent.result.annotations)
      : null;
    const wave1Event = c.models.find((m) => m.stage === "Photo verification (wave 1)");
    // Tile #0 is the target; the rest are candidates.
    const wave1Count = Math.max(0, (wave1Event?.tiles?.length ?? 1) - 1);
    const wave1Matches = wave1Event?.result ? parseMatches(wave1Event.result.output, wave1Count) : [];
    const totalCostUsd = c.models.every((m) => m.result?.costUsd !== null && m.result?.costUsd !== undefined)
      ? c.models.reduce((n, m) => n + (m.result?.costUsd ?? 0), 0)
      : null;
    const tier2Started = c.models.find((m) => m.stage === "Stockist search (tier 2)")?.startedMs ?? Infinity;
    const tier1Stockists = c.stockists.filter((s) => s.startedMs < tier2Started);
    const stageMs = {
      discoveryMs: discoveryEvent?.result?.latencyMs ?? null,
      galleryCheckMs: decisionEvent?.result?.latencyMs ?? null,
      // Wall time from the first Tier 1 stockist fetch starting to the last one settling.
      stockistFetchMs: tier1Stockists.length
        ? Math.max(...tier1Stockists.map((s) => s.endedMs)) - Math.min(...tier1Stockists.map((s) => s.startedMs))
        : null,
      verifyMs: verifyEvents.length ? verifyEvents.reduce((n, m) => n + (m.result?.latencyMs ?? 0), 0) : null,
    };
    const graded = matches.map((m) => ({ ...m, grade: gradeMatch(item, m) }));
    const row = {
      id: item.id,
      url: item.url,
      boutique: item.boutique,
      category: item.category,
      expectedHasModel: item.expectedHasModel,
      colorwayPolicy: item.colorwayPolicy ?? null,
      minExpectedPhotos: item.minExpectedPhotos ?? null,
      extracted,
      styleCode: item.expectedStyleCode
        ? { expected: item.expectedStyleCode, extracted: styleCode, hit: styleCode === item.expectedStyleCode.toUpperCase() }
        : null,
      decision: decisionEvent?.result
        ? {
            ...parseDecision(decisionEvent.result.output, decisionEvent.tiles?.length ?? Math.min(6, extracted?.galleryCount ?? 0)),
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
        firstReadyMs: wave1Matches.length ? (wave1Event?.endedMs ?? null) : null,
      },
      firstReadyMs,
      tierUsed,
      tier1Matched,
      finalMatched: matches.length > 0,
      matchKind,
      totalMatches: matches.length,
      matchDomains: [...new Set(matches.map((m) => m.sourceDomain))],
      matchedUrls: matches.map((m) => m.imageUrl),
      matches: graded,
      resultStatus,
      totalLatencyMs,
      pipelineLatencyMs,
      stageMs,
      totalCostUsd,
      ...(error ? { error } : {}),
    } satisfies ScoredRow & Record<string, unknown>;
    if (recorder) recordedModels[item.id] = modelFixtures(c.models);
    if (resultStatus !== "has_model_already") await proofSheets(item.id, c);
    if (matches.length && extracted) {
      const loaded = await Promise.allSettled(
        [extracted.galleryImages[0]!, ...matches.map((m) => m.imageUrl)].map((u) => loadImage(u, 480)),
      );
      const good = loaded.flatMap((r, n) =>
        r.status === "fulfilled"
          ? [{ bitmap: r.value.bitmap, label: n === 0 ? "#0 TARGET" : `#${n} ${graded[n - 1]!.grade.toUpperCase()}`, target: n === 0 }]
          : [],
      );
      if (good.length) {
        const data = await contactSheet(good);
        await writeFile(`${out}/${item.id}-matches.jpg`, Buffer.from(data.split(",")[1]!, "base64"));
      }
    }
    await writeFile(`${out}/${item.id}.json`, JSON.stringify(row, null, 2));
    const seen = new Map<string, number>();
    const imageFiles = c.models.map((m) => {
      if (!m.request.image) return null;
      const n = (seen.get(m.stage) ?? 0) + 1;
      seen.set(m.stage, n);
      return `${item.id}-${fileStage(m.stage)}${n > 1 ? `-${n}` : ""}.jpg`;
    });
    await writeFile(
      `${out}/${item.id}-trace.json`,
      JSON.stringify(
        c.models.map(({ request, ...m }, n) => ({ ...m, model: request.model, prompt: request.prompt, imageFile: imageFiles[n] })),
        null,
        2,
      ),
    );
    for (const [n, m] of c.models.entries())
      if (m.request.image) await writeFile(`${out}/${imageFiles[n]}`, Buffer.from(m.request.image.split(",")[1]!, "base64"));
    console.log(
      `${item.id.padEnd(78)} ${resultStatus.padEnd(18)} matches=${matches.length}${matchKind === "different_colorway" ? " (same cut)" : ""} first=${firstReadyMs ?? "-"}ms total=${totalLatencyMs}ms cost=${totalCostUsd?.toFixed(6) ?? "unknown"}`,
    );
    return row;
  });
}

type Row = Awaited<ReturnType<typeof runItem>>;
const results: Row[] = [];
let next = 0;
try {
  await Promise.all(
    Array.from({ length: concurrency }, async () => {
      while (next < items.length) {
        const item = items[next++];
        if (item) results.push(await runItem(item));
      }
    }),
  );
} finally {
  replay?.stop();
}
results.sort((a, b) => items.findIndex((i) => i.id === a.id) - items.findIndex((i) => i.id === b.id));
const fixtureSummary = recorder ? await recorder.save({ head, datasetSha256 }, recordedModels) : null;

const metrics = computeMetrics(results, { unfindableIds });
const gateResult = flags.gate
  ? gate(
      metrics,
      results,
      {
        minRecall: num("min-recall", flags["min-recall"]),
        maxFirstReadyMs: num("max-first-ready-ms", flags["max-first-ready-ms"]),
        maxAvgCostUsd: num("max-avg-cost", flags["max-avg-cost"]),
        tolerance: num("tolerance", flags.tolerance) ?? 0.25,
        checkLatency: !replay,
      },
      baseline,
    )
  : null;
const sources = [
  "extension/src/background/pipeline.ts",
  "extension/src/background/contact-sheet.ts",
  "extension/src/background/stockists.ts",
  "extension/src/shared/providers.ts",
  "extension/src/shared/prompts.ts",
  "extension/src/content/extract.ts",
  "extension/src/shared/urls.ts",
  "extension/src/shared/product-data.ts",
  "eval/extract.ts",
  "eval/run.ts",
  "eval/hooks.ts",
  "eval/register.ts",
  "eval/metrics.ts",
  "eval/replay.ts",
];
await writeFile(
  `${out}/results.json`,
  JSON.stringify(
    {
      manifest: {
        mode: replay ? (liveVerify ? "replay-live-verify" : "replay") : "live",
        ...(replay
          ? { replay: { dir: replayDir, source: replay.fixtures.source, recordedAt: replay.fixtures.recordedAt, ...replay.stats } }
          : {}),
        ...(fixtureSummary ? { fixtures: fixtureSummary } : {}),
        head,
        extensionDiffSha256: createHash("sha256").update(extensionDiff).digest("hex"),
        baselineCommit: dataset.baselineCommit,
        runStarted,
        runEnded: new Date().toISOString(),
        datasetSchemaVersion: dataset.schemaVersion,
        datasetSha256,
        datasetBytes: datasetText.length,
        filter: flags.filter ?? null,
        itemIds: items.map((i) => i.id),
        taxonomy: taxonomy ? { path: flags.taxonomy, matchesDataset: taxonomy.datasetSha256 === datasetSha256, unfindableIds } : null,
        concurrency,
        tier2,
        spendGuardUsd: SPEND_GUARD_USD,
        models: MODELS,
        productionModules: Object.keys(productionModules),
        sourceHashes: Object.fromEntries(
          await Promise.all(
            sources.map(async (f) => [
              f,
              createHash("sha256").update(new Uint8Array(await Bun.file(f).arrayBuffer())).digest("hex"),
            ]),
          ),
        ),
        timing: replay
          ? "Replay: HTTP and model responses served from fixtures. Latency fields measure local replay, not live latency; costs are the recorded provider costs."
          : "Cold per-item wall time including target HTML extraction; excludes proof-file generation and waiting for speculative search after a control skips. Pipeline latency also recorded. One trial; no comparative speedup claim.",
      },
      metrics,
      providerSpendUsd: { spent: spend().spent, unknownCostRequests: spend().unknownCosts },
      ...(gateResult ? { gate: gateResult } : {}),
      results,
    },
    null,
    2,
  ),
);

const pct = (r: { hits: number; total: number; rate: number | null }) =>
  `${r.hits}/${r.total}${r.rate === null ? "" : ` (${(r.rate * 100).toFixed(0)}%)`}`;
const ms = (s: { median: number | null; p90: number | null; n: number }) =>
  s.n ? `median ${Math.round(s.median!)}ms  p90 ${Math.round(s.p90!)}ms  (n=${s.n})` : "n/a";
console.table(
  results.map((r) => ({
    id: r.id,
    status: r.resultStatus,
    kind: r.matchKind ?? "",
    matches: r.totalMatches,
    // G known good, B known bad, ? unreviewed
    grades: r.matches.map((m) => ({ known_good: "G", known_bad: "B", unreviewed: "?" })[m.grade]).join(""),
    firstReadyMs: r.firstReadyMs,
    totalLatencyMs: r.totalLatencyMs,
  })),
);
console.log(
  [
    `Scorecard (${replay ? "replay" : "live"}, ${results.length} items: ${metrics.counts.targets} no-model, ${metrics.counts.controls} controls, ${metrics.counts.errors} errors)`,
    `  Recall           overall ${pct(metrics.recall.overall)}  tier 1 ${pct(metrics.recall.tier1)}  tier-2 rescues ${metrics.recall.tier2Rescues}` +
      ("findable" in metrics.recall && metrics.recall.findable ? `  findable ${pct(metrics.recall.findable)}` : ""),
    `  Same-cut         ${metrics.recall.sameCut.length ? metrics.recall.sameCut.map((s) => `${s.id} (${s.colorwayPolicy ?? "unspecified"}${s.counted ? ", counted" : ", not counted"})`).join("  ") : "none"}`,
    `  By colorway      ${Object.entries(metrics.recall.byColorwayPolicy).map(([k, v]) => `${k} ${pct(v)}`).join("  ")}`,
    `  Controls         ${pct(metrics.controls.accuracy)}  false runs ${metrics.controls.falseRuns.length}  false skips ${metrics.controls.falseSkips.length}`,
    `  Multi-angle      avg ${metrics.multiAngle.avgMatchesPerReady?.toFixed(2) ?? "n/a"} photos/ready  single-photo ${metrics.multiAngle.singleMatchCount}  distinct views ${metrics.multiAngle.distinctViewsAvg?.toFixed(2) ?? "n/a"}  targets met ${pct(metrics.multiAngle.targets)}`,
    `  Style codes      ${pct(metrics.styleCode)}`,
    `  Precision        known-good ${metrics.precision.knownGoodMatches}  known-bad ${metrics.precision.knownBadMatches}  unreviewed ${metrics.precision.unreviewedMatches}`,
    `  First photo      ${ms(metrics.latency.firstReadyMs)}`,
    `  Pipeline         ${ms(metrics.latency.pipelineLatencyMs)}`,
    `  Discovery        ${ms(metrics.latency.discoveryMs)}`,
    `  Gallery check    ${ms(metrics.latency.galleryCheckMs)}`,
    `  Stockist fetch   ${ms(metrics.latency.stockistFetchMs)}`,
    `  Verification     ${ms(metrics.latency.verifyMs)}`,
    `  Cost             total $${metrics.cost.totalCostUsd?.toFixed(6) ?? "unknown"}  avg $${metrics.cost.avgCostUsd?.toFixed(6) ?? "unknown"}/item`,
    ...(replay
      ? [`  Replay           http misses ${replay.stats.httpMisses.length}  model misses ${replay.stats.modelMisses.length}  remapped ${replay.stats.remappedMatches}  dropped ${replay.stats.droppedMatches}`]
      : []),
    ...(fixtureSummary ? [`  Fixtures         ${fixtureSummary.httpResponses} HTTP responses, ${fixtureSummary.blobs} blobs -> ${out}/replay-fixtures.json`] : []),
    `  Results          ${out}/results.json`,
  ].join("\n"),
);
if (gateResult) {
  console.log(`Gate ${gateResult.passed ? "PASSED" : "FAILED"}\n${gateResult.checks.map((c) => `  ${c}`).join("\n")}`);
  if (!gateResult.passed) process.exitCode = 1;
}
