// Pure scoring for eval/run.ts: no network, no production pipeline, safe to import from tests.
import { imageKey } from "../extension/src/shared/urls";
import type { DatasetItem } from "./dataset";

export type MatchGrade = "known_good" | "known_bad" | "unreviewed";
export type GradedMatch = {
  imageUrl: string;
  sourceDomain: string;
  view: string;
  grade: MatchGrade;
};
/** The fields of a per-item result that scoring reads. run.ts writes these and more. */
export type ScoredRow = {
  id: string;
  expectedHasModel: boolean;
  colorwayPolicy: DatasetItem["colorwayPolicy"] | null;
  minExpectedPhotos: number | null;
  resultStatus: string;
  tier1Matched: boolean;
  finalMatched: boolean;
  /** Kind of photos a ready result returned. Absent in results written before same-cut fallback: those were exact. */
  matchKind?: "exact" | "different_colorway" | null;
  matches: GradedMatch[];
  styleCode: { expected: string; extracted: string | null; hit: boolean } | null;
  firstReadyMs: number | null;
  totalLatencyMs: number;
  pipelineLatencyMs: number;
  stageMs: {
    discoveryMs: number | null;
    galleryCheckMs: number | null;
    stockistFetchMs: number | null;
    verifyMs: number | null;
  };
  totalCostUsd: number | null;
};

type HitFields = Pick<ScoredRow, "finalMatched" | "colorwayPolicy"> & { matchKind?: ScoredRow["matchKind"] };
/**
 * Whether a result counts as finding the product. A same-cut photo in another colorway counts only for items whose
 * ground truth allows it (colorwayPolicy same_cut_ok); for exact and unlabeled items it is surfaced, not scored.
 */
export function isHit(row: HitFields): boolean {
  if (!row.finalMatched) return false;
  return row.matchKind !== "different_colorway" || row.colorwayPolicy === "same_cut_ok";
}
function key(url: string) {
  try {
    return imageKey(url);
  } catch {
    return url;
  }
}
function domainOf(domain: string) {
  return domain.toLowerCase().replace(/^www\./, "");
}
export function gradeMatch(
  item: Pick<DatasetItem, "knownBadImages" | "knownGoodImages" | "knownGoodDomains">,
  match: { imageUrl: string; sourceDomain: string },
): MatchGrade {
  const k = key(match.imageUrl);
  if (item.knownBadImages?.some((u) => key(u) === k)) return "known_bad";
  if (item.knownGoodImages?.some((u) => key(u) === k)) return "known_good";
  const domain = domainOf(match.sourceDomain);
  if (
    item.knownGoodDomains?.some(
      (d) => domain === domainOf(d) || domain.endsWith("." + domainOf(d)),
    )
  )
    return "known_good";
  return "unreviewed";
}
/** Median is the middle value or middle pair; other percentiles use nearest rank. */
export function percentile(values: number[], p: number): number | null {
  const s = values.toSorted((a, b) => a - b);
  if (!s.length) return null;
  if (p === 0.5)
    return s.length % 2
      ? s[Math.floor(s.length / 2)]!
      : (s[s.length / 2 - 1]! + s[s.length / 2]!) / 2;
  return s[Math.max(0, Math.ceil(s.length * p) - 1)]!;
}
function stats(values: (number | null)[]) {
  const v = values.filter((x): x is number => x !== null);
  return { median: percentile(v, 0.5), p90: percentile(v, 0.9), n: v.length };
}
const ratio = (hits: number, total: number) => ({
  hits,
  total,
  rate: total ? hits / total : null,
});
// Model views are free text ("full-body", "Front", "side view"); compare them by their first word.
function normalizeView(view: string) {
  return view.toLowerCase().replace(/[^a-z]+/g, " ").trim().split(" ")[0] ?? "";
}

export function computeMetrics(
  rows: ScoredRow[],
  options: { unfindableIds?: string[] } = {},
) {
  const targets = rows.filter((r) => !r.expectedHasModel),
    controls = rows.filter((r) => r.expectedHasModel),
    ready = targets.filter(isHit);
  const unfindable = new Set(options.unfindableIds ?? []);
  const findable = targets.filter((r) => !unfindable.has(r.id));
  const byPolicy = Object.fromEntries(
    (["exact", "same_cut_ok", "unspecified"] as const).flatMap((policy) => {
      const group = targets.filter(
        (r) => (r.colorwayPolicy ?? "unspecified") === policy,
      );
      return group.length
        ? [[policy, ratio(group.filter(isHit).length, group.length)]]
        : [];
    }),
  );
  const multiTargets = targets.filter((r) => (r.minExpectedPhotos ?? 0) >= 2);
  const styled = rows.filter((r) => r.styleCode);
  const matches = rows.flatMap((r) => r.matches);
  const costs = rows.map((r) => r.totalCostUsd);
  const knownCosts = costs.filter((c): c is number => c !== null);
  return {
    recall: {
      overall: ratio(ready.length, targets.length),
      tier1: ratio(targets.filter((r) => isHit(r) && r.tier1Matched).length, targets.length),
      tier2Rescues: targets.filter((r) => isHit(r) && !r.tier1Matched).length,
      /** Ready results that are same-cut photos in another colorway, and whether the item's policy accepts them. */
      sameCut: targets
        .filter((r) => r.finalMatched && r.matchKind === "different_colorway")
        .map((r) => ({ id: r.id, colorwayPolicy: r.colorwayPolicy, counted: isHit(r) })),
      ...(unfindable.size
        ? {
            findable: ratio(
              findable.filter(isHit).length,
              findable.length,
            ),
            tier1Findable: ratio(
              findable.filter((r) => isHit(r) && r.tier1Matched).length,
              findable.length,
            ),
          }
        : {}),
      byColorwayPolicy: byPolicy,
    },
    controls: {
      accuracy: ratio(
        controls.filter((r) => r.resultStatus === "has_model_already").length,
        controls.length,
      ),
      /** Controls (already modeled) that the pipeline searched anyway. */
      falseRuns: controls
        .filter((r) => r.resultStatus !== "has_model_already")
        .map((r) => r.id),
      /** No-model products the gallery check skipped as already modeled. */
      falseSkips: targets
        .filter((r) => r.resultStatus === "has_model_already")
        .map((r) => r.id),
    },
    multiAngle: {
      avgMatchesPerReady: ready.length
        ? ready.reduce((n, r) => n + r.matches.length, 0) / ready.length
        : null,
      singleMatchCount: ready.filter((r) => r.matches.length === 1).length,
      distinctViewsAvg: ready.length
        ? ready.reduce(
            (n, r) => n + new Set(r.matches.map((m) => normalizeView(m.view))).size,
            0,
          ) / ready.length
        : null,
      targets: ratio(
        multiTargets.filter((r) => isHit(r) && r.matches.length >= (r.minExpectedPhotos ?? 0))
          .length,
        multiTargets.length,
      ),
    },
    styleCode: {
      ...ratio(styled.filter((r) => r.styleCode!.hit).length, styled.length),
      misses: styled
        .filter((r) => !r.styleCode!.hit)
        .map((r) => ({ id: r.id, ...r.styleCode! })),
    },
    precision: {
      knownGoodMatches: matches.filter((m) => m.grade === "known_good").length,
      knownBadMatches: matches.filter((m) => m.grade === "known_bad").length,
      unreviewedMatches: matches.filter((m) => m.grade === "unreviewed").length,
      knownBad: rows.flatMap((r) =>
        r.matches
          .filter((m) => m.grade === "known_bad")
          .map((m) => ({ id: r.id, imageUrl: m.imageUrl })),
      ),
    },
    latency: {
      // First photo covers ready no-model products; total covers all no-model products.
      firstReadyMs: stats(ready.map((r) => r.firstReadyMs)),
      totalLatencyMs: stats(targets.map((r) => r.totalLatencyMs)),
      pipelineLatencyMs: stats(targets.map((r) => r.pipelineLatencyMs)),
      discoveryMs: stats(rows.map((r) => r.stageMs.discoveryMs)),
      galleryCheckMs: stats(rows.map((r) => r.stageMs.galleryCheckMs)),
      stockistFetchMs: stats(targets.map((r) => r.stageMs.stockistFetchMs)),
      verifyMs: stats(targets.map((r) => r.stageMs.verifyMs)),
    },
    cost: {
      totalCostUsd: knownCosts.length === costs.length
        ? knownCosts.reduce((a, b) => a + b, 0)
        : null,
      avgCostUsd: knownCosts.length === costs.length && costs.length
        ? knownCosts.reduce((a, b) => a + b, 0) / costs.length
        : null,
      unknownCostItems: costs.length - knownCosts.length,
    },
    counts: {
      items: rows.length,
      targets: targets.length,
      controls: controls.length,
      ready: ready.length,
      errors: rows.filter((r) => r.resultStatus === "error").length,
    },
  };
}
export type Metrics = ReturnType<typeof computeMetrics>;

export type GateOptions = {
  minRecall?: number;
  maxFirstReadyMs?: number;
  maxAvgCostUsd?: number;
  /** Allowed fractional growth over the baseline for latency and cost. */
  tolerance: number;
  /** Replay latency is not real latency; skip timing budgets. */
  checkLatency: boolean;
};
type BaselineRow = { id: string; expectedHasModel: boolean; finalMatched?: boolean; colorwayPolicy?: ScoredRow["colorwayPolicy"]; matchKind?: ScoredRow["matchKind"]; firstReadyMs?: number | null; totalCostUsd?: number | null };
const baselineHit = (row?: BaselineRow) =>
  !!row && isHit({ finalMatched: !!row.finalMatched, colorwayPolicy: row.colorwayPolicy ?? null, matchKind: row.matchKind });
export function gate(
  metrics: Metrics,
  rows: ScoredRow[],
  options: GateOptions,
  baseline?: { results: BaselineRow[] },
) {
  const failures: string[] = [],
    checks: string[] = [];
  const check = (name: string, ok: boolean, detail: string) => {
    checks.push(`${ok ? "PASS" : "FAIL"} ${name}: ${detail}`);
    if (!ok) failures.push(`${name}: ${detail}`);
  };
  const { falseRuns, falseSkips } = metrics.controls;
  check(
    "controls",
    !falseRuns.length && !falseSkips.length,
    `${metrics.controls.accuracy.hits}/${metrics.controls.accuracy.total} controls skipped` +
      (falseRuns.length ? `; false runs ${falseRuns.join(", ")}` : "") +
      (falseSkips.length ? `; false skips ${falseSkips.join(", ")}` : ""),
  );
  check(
    "known-bad matches",
    metrics.precision.knownBadMatches === 0,
    metrics.precision.knownBad.length
      ? metrics.precision.knownBad.map((m) => `${m.id} ${m.imageUrl}`).join("; ")
      : "none accepted",
  );
  check(
    "style codes",
    metrics.styleCode.misses.length === 0,
    `${metrics.styleCode.hits}/${metrics.styleCode.total}` +
      metrics.styleCode.misses
        .map((m) => `; ${m.id} expected ${m.expected} got ${m.extracted ?? "none"}`)
        .join(""),
  );
  if (options.minRecall !== undefined) {
    const rate = metrics.recall.overall.rate ?? 0;
    check(
      "recall threshold",
      rate >= options.minRecall,
      `${metrics.recall.overall.hits}/${metrics.recall.overall.total} (${(rate * 100).toFixed(1)}%) vs minimum ${(options.minRecall * 100).toFixed(1)}%`,
    );
  }
  const baselineRows = new Map(baseline?.results.map((r) => [r.id, r]));
  if (baseline) {
    // Compare on the products both runs scored, so --filter runs compare like with like.
    const shared = rows.filter((r) => !r.expectedHasModel && baselineRows.has(r.id));
    const now = shared.filter(isHit).length,
      before = shared.filter((r) => baselineHit(baselineRows.get(r.id))).length;
    const lost = shared
      .filter((r) => baselineHit(baselineRows.get(r.id)) && !isHit(r))
      .map((r) => r.id);
    check(
      "recall vs baseline",
      now >= before,
      `${now}/${shared.length} now vs ${before}/${shared.length} baseline` +
        (lost.length ? `; lost ${lost.join(", ")}` : ""),
    );
  }
  const baselineFirst = baseline
    ? percentile(
        rows.flatMap((r) => {
          const b = baselineRows.get(r.id);
          return !r.expectedHasModel && baselineHit(b) && typeof b?.firstReadyMs === "number"
            ? [b.firstReadyMs]
            : [];
        }),
        0.5,
      )
    : null;
  const firstBudget =
    options.maxFirstReadyMs ??
    (baselineFirst !== null ? baselineFirst * (1 + options.tolerance) : undefined);
  const medianFirst = metrics.latency.firstReadyMs.median;
  if (!options.checkLatency) checks.push("SKIP first-photo latency: replay timings are not live latency");
  else if (firstBudget !== undefined && medianFirst !== null)
    check(
      "first-photo latency",
      medianFirst <= firstBudget,
      `median ${Math.round(medianFirst)}ms vs budget ${Math.round(firstBudget)}ms`,
    );
  const baselineCosts = rows.flatMap((r) => {
    const c = baselineRows.get(r.id)?.totalCostUsd;
    return typeof c === "number" ? [c] : [];
  });
  const costBudget =
    options.maxAvgCostUsd ??
    (baselineCosts.length
      ? (baselineCosts.reduce((a, b) => a + b, 0) / baselineCosts.length) * (1 + options.tolerance)
      : undefined);
  const avgCost = metrics.cost.avgCostUsd;
  if (costBudget !== undefined)
    check(
      "cost",
      avgCost !== null && avgCost <= costBudget,
      `avg $${avgCost?.toFixed(6) ?? "unknown"} per item vs budget $${costBudget.toFixed(6)}`,
    );
  return { passed: failures.length === 0, failures, checks };
}
