import { describe, expect, test } from 'bun:test';
import { filterItems, loadDataset } from '../../eval/dataset';
import { computeMetrics, gate, gradeMatch, isHit, type ScoredRow } from '../../eval/metrics';
import { evalSourceFiles } from '../../eval/sources';
import { existsSync } from 'node:fs';

// eval/selfcheck.ts registers a Bun loader plugin that swaps production modules (contact sheet, provider and
// stockist observers). bun test shares one module registry across files, so run it in its own process to keep
// those swaps out of the other suites. No network and no API spend.
test('eval selfcheck runs the production pipeline end to end on synthetic responses', async () => {
  const child = Bun.spawn([process.execPath, '-e', 'const { selfcheck } = await import("./eval/selfcheck.ts"); console.log(JSON.stringify(await selfcheck()));'], {
    cwd: `${import.meta.dir}/../..`, stdout: 'pipe', stderr: 'pipe', env: { ...process.env, FAL_KEY: '' },
  });
  const [code, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
  expect(stderr.trim()).toBe('');
  expect(code).toBe(0);
  expect(JSON.parse(stdout.trim().split('\n').at(-1) ?? '{}')).toEqual({ status: 'ready', providerCalls: 3 });
}, 30_000);

describe('eval source manifest', () => {
  // results.json hashes these files. A hand-kept list missed prompts.ts and fit-note.ts when they were added.
  const root = `${import.meta.dir}/../..`;
  const sources = evalSourceFiles();
  test('covers the pipeline modules, including ones added after the list was first written', () => {
    for (const path of ['extension/src/shared/fit-note.ts', 'extension/src/shared/prompts.ts', 'extension/src/background/pipeline.ts', 'extension/src/content/extract.ts', 'eval/run.ts']) expect(sources).toContain(path);
  });
  test('lists only existing, non-test source files, sorted', () => {
    expect(sources.filter(path => !existsSync(`${root}/${path}`))).toEqual([]);
    expect(sources.filter(path => path.endsWith('.test.ts') || path.startsWith('eval/audit-'))).toEqual([]);
    expect(sources).toEqual([...sources].sort());
  });
});

describe('eval dataset', () => {
  test('parses schema v2 and filters by substring', async () => {
    const { dataset } = await loadDataset(`${import.meta.dir}/../../eval/dataset.json`);
    expect(dataset.schemaVersion).toBe(2);
    expect(dataset.items.filter(item => item.expectedHasModel).length).toBeGreaterThan(0);
    expect(filterItems(dataset.items, 'cottle').map(item => item.expectedStyleCode)).toEqual(['JK-014', 'JK-040']);
    expect(filterItems(dataset.items, 'COTTLE, mfpen')).toHaveLength(3);
    expect(filterItems(dataset.items, '')).toHaveLength(dataset.items.length);
  });
});

const row = (overrides: Partial<ScoredRow> = {}): ScoredRow => ({
  id: 'item', expectedHasModel: false, colorwayPolicy: null, minExpectedPhotos: null, resultStatus: 'no_matches', tier1Matched: false,
  finalMatched: false, matches: [], styleCode: null, firstReadyMs: null, totalLatencyMs: 10_000, pipelineLatencyMs: 9_000,
  stageMs: { discoveryMs: 3_000, galleryCheckMs: 1_500, stockistFetchMs: 2_000, verifyMs: 4_000 }, totalCostUsd: 0.002, ...overrides,
});
const match = (imageUrl: string, grade: 'known_good' | 'known_bad' | 'unreviewed', view = 'front') => ({ imageUrl, sourceDomain: new URL(imageUrl).hostname, view, grade });

describe('eval metrics and gate', () => {
  test('grades matches: known-bad wins, then known-good images, then known-good domains', () => {
    const item = { knownBadImages: ['https://cdn.test/bad.jpg'], knownGoodImages: ['https://cdn.test/good_640x.jpg'], knownGoodDomains: ['cottle.shop'] };
    expect(gradeMatch(item, { imageUrl: 'https://cdn.test/bad.jpg?width=480', sourceDomain: 'cottle.shop' })).toBe('known_bad');
    expect(gradeMatch(item, { imageUrl: 'https://cdn.test/good.jpg', sourceDomain: 'other.test' })).toBe('known_good');
    expect(gradeMatch(item, { imageUrl: 'https://cdn.test/x.jpg', sourceDomain: 'www.cottle.shop' })).toBe('known_good');
    expect(gradeMatch(item, { imageUrl: 'https://cdn.test/x.jpg', sourceDomain: 'notcottle.shop' })).toBe('unreviewed');
    expect(gradeMatch({}, { imageUrl: 'https://cdn.test/x.jpg', sourceDomain: 'cottle.shop' })).toBe('unreviewed');
  });
  test('computes recall, controls, multi-angle, style-code, precision, latency and cost', () => {
    const rows = [
      row({ id: 'a', colorwayPolicy: 'exact', minExpectedPhotos: 2, resultStatus: 'ready', tier1Matched: true, finalMatched: true, firstReadyMs: 8_000,
        matches: [match('https://cottle.shop/1.jpg', 'known_good', 'Front'), match('https://x.test/2.jpg', 'unreviewed', 'back view')],
        styleCode: { expected: 'JK-014', extracted: 'JK-014', hit: true } }),
      row({ id: 'b', resultStatus: 'ready', finalMatched: true, firstReadyMs: 20_000, matches: [match('https://x.test/3.jpg', 'known_bad', 'front')] }),
      row({ id: 'c', colorwayPolicy: 'same_cut_ok', styleCode: { expected: 'JK-040', extracted: null, hit: false } }),
      row({ id: 'd', resultStatus: 'has_model_already' }),
      row({ id: 'ctl', expectedHasModel: true, resultStatus: 'has_model_already', totalCostUsd: 0.001 }),
    ];
    const m = computeMetrics(rows, { unfindableIds: ['c'] });
    expect(m.recall.overall).toEqual({ hits: 2, total: 4, rate: 0.5 });
    expect(m.recall.tier1.hits).toBe(1);
    expect(m.recall.tier2Rescues).toBe(1);
    expect('findable' in m.recall && m.recall.findable).toEqual({ hits: 2, total: 3, rate: 2 / 3 });
    expect(m.recall.byColorwayPolicy).toEqual({ exact: { hits: 1, total: 1, rate: 1 }, same_cut_ok: { hits: 0, total: 1, rate: 0 }, unspecified: { hits: 1, total: 2, rate: 0.5 } });
    expect(m.controls).toEqual({ accuracy: { hits: 1, total: 1, rate: 1 }, falseRuns: [], falseSkips: ['d'] });
    expect(m.multiAngle).toEqual({ avgMatchesPerReady: 1.5, singleMatchCount: 1, distinctViewsAvg: 1.5, targets: { hits: 1, total: 1, rate: 1 } });
    expect(m.styleCode).toMatchObject({ hits: 1, total: 2, misses: [{ id: 'c', expected: 'JK-040', extracted: null, hit: false }] });
    expect(m.precision).toMatchObject({ knownGoodMatches: 1, knownBadMatches: 1, unreviewedMatches: 1 });
    expect(m.latency.firstReadyMs).toEqual({ median: 14_000, p90: 20_000, n: 2 });
    expect(m.cost.totalCostUsd).toBeCloseTo(0.009);
    expect(m.cost.avgCostUsd).toBeCloseTo(0.0018);
  });
  test('gate fails on control errors, known-bad matches, style codes, recall loss, latency and cost budgets', () => {
    const good = [row({ id: 'a', resultStatus: 'ready', finalMatched: true, tier1Matched: true, firstReadyMs: 10_000, matches: [match('https://x.test/1.jpg', 'unreviewed')] }), row({ id: 'ctl', expectedHasModel: true, resultStatus: 'has_model_already' })];
    const options = { tolerance: 0.25, checkLatency: true };
    expect(gate(computeMetrics(good), good, options, { results: good }).passed).toBe(true);
    const bad = [
      row({ id: 'a', firstReadyMs: null, totalCostUsd: 0.01 }),
      row({ id: 'b', resultStatus: 'ready', finalMatched: true, firstReadyMs: 60_000, matches: [match('https://x.test/2.jpg', 'known_bad')], styleCode: { expected: 'A1-23', extracted: 'B1-23', hit: false } }),
      row({ id: 'ctl', expectedHasModel: true, resultStatus: 'ready' }),
    ];
    const result = gate(computeMetrics(bad), bad, { ...options, minRecall: 0.75 }, { results: good });
    expect(result.passed).toBe(false);
    expect(result.failures.map(failure => failure.split(':')[0])).toEqual(['controls', 'known-bad matches', 'style codes', 'recall threshold', 'recall vs baseline', 'first-photo latency', 'cost']);
    expect(result.failures.find(failure => failure.startsWith('recall vs baseline'))).toContain('lost a');
    // Replay skips the latency budget but still checks everything else.
    expect(gate(computeMetrics(bad), bad, { ...options, checkLatency: false, maxFirstReadyMs: 1 }).checks).toContain('SKIP first-photo latency: replay timings are not live latency');
  });
  test('counts same-cut results only for items whose colorway policy allows them', () => {
    const sameCut = { resultStatus: 'ready', finalMatched: true, tier1Matched: true, matchKind: 'different_colorway' as const, firstReadyMs: 12_000, matches: [match('https://x.test/sc.jpg', 'unreviewed')] };
    const rows = [
      row({ id: 'exact-item', colorwayPolicy: 'exact', minExpectedPhotos: 2, ...sameCut, matches: [match('https://x.test/sc1.jpg', 'unreviewed'), match('https://x.test/sc2.jpg', 'unreviewed')] }),
      row({ id: 'same-cut-item', colorwayPolicy: 'same_cut_ok', ...sameCut }),
      row({ id: 'unlabeled', ...sameCut }),
      // Results written before matchKind existed are exact.
      row({ id: 'legacy', colorwayPolicy: 'exact', resultStatus: 'ready', finalMatched: true, tier1Matched: true, firstReadyMs: 6_000, matches: [match('https://x.test/e.jpg', 'known_good')] }),
    ];
    expect(rows.map(isHit)).toEqual([false, true, false, true]);
    const m = computeMetrics(rows);
    expect(m.recall.overall).toEqual({ hits: 2, total: 4, rate: 0.5 });
    expect(m.recall.tier1.hits).toBe(2);
    expect(m.recall.byColorwayPolicy).toEqual({ exact: { hits: 1, total: 2, rate: 0.5 }, same_cut_ok: { hits: 1, total: 1, rate: 1 }, unspecified: { hits: 0, total: 1, rate: 0 } });
    expect(m.recall.sameCut).toEqual([
      { id: 'exact-item', colorwayPolicy: 'exact', counted: false },
      { id: 'same-cut-item', colorwayPolicy: 'same_cut_ok', counted: true },
      { id: 'unlabeled', colorwayPolicy: null, counted: false },
    ]);
    expect(m.multiAngle.targets).toEqual({ hits: 0, total: 1, rate: 0 });
    expect(m.latency.firstReadyMs).toEqual({ median: 9_000, p90: 12_000, n: 2 });
  });
  test('the baseline gate treats an exact item that now returns only a different colorway as lost', () => {
    const baseline = { results: [{ id: 'a', expectedHasModel: false, finalMatched: true, colorwayPolicy: 'exact' as const, firstReadyMs: 6_000, totalCostUsd: 0.002 }] };
    const now = [row({ id: 'a', colorwayPolicy: 'exact', resultStatus: 'ready', finalMatched: true, matchKind: 'different_colorway', firstReadyMs: 6_000, matches: [match('https://x.test/1.jpg', 'unreviewed')] })];
    const result = gate(computeMetrics(now), now, { tolerance: 0.25, checkLatency: true }, baseline);
    expect(result.failures.find(failure => failure.startsWith('recall vs baseline'))).toContain('lost a');
    const sameCutOk = [row({ ...now[0]!, colorwayPolicy: 'same_cut_ok' })];
    expect(gate(computeMetrics(sameCutOk), sameCutOk, { tolerance: 0.25, checkLatency: true }, { results: [{ ...baseline.results[0]!, colorwayPolicy: 'same_cut_ok', finalMatched: false }] }).passed).toBe(true);
  });
});
