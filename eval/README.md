# Eval and regression gate

`dataset.json` (schema v2) holds 20 products: 17 flat-lay or hanger products and 3 already-modeled controls. Schema v1 froze the first 18 at commit `7d1ea80`; v2 adds two Cottle jackets from Canoe Club. The sample is purposive. It does not estimate the distribution of a boutique's inventory. Every count in the runner and scorecard comes from the dataset, so adding items needs no code change.

## Commands

```bash
bun run eval/selfcheck.ts          # synthetic pipeline check, no network, no spend (also runs in `bun test`)

set -a; source ~/.config/1password/service-account.env; set +a
op run --env-file .env.tpl -- bun run eval/run.ts --out eval/out/<name>             # full live run
op run --env-file .env.tpl -- bun run eval/run.ts --filter cottle --out /tmp/cottle  # just matching items

bun run eval/run.ts --replay eval/out/<name> --out eval/out/<name>-replay          # no key, no spend
```

| Flag | Effect |
| --- | --- |
| `--out <dir>` | Output directory. Defaults to `eval/out/run-<timestamp>`. An existing `results.json` is never overwritten. |
| `--filter <a,b>` | Run only items whose id, URL, boutique or category contains any comma-separated term (case-insensitive). |
| `--no-tier2` | Skip the broad Tier 2 search after a Tier 1 miss. Tier 2 is on by default, matching production. |
| `--no-record` | Don't write replay fixtures. Live runs record by default. |
| `--replay <dir>` | Re-run the unmodified pipeline from a recorded run's fixtures. Only recorded items run. |
| `--live-verify` | With `--replay`: photo verification calls the real provider, while everything else stays recorded. Needs `FAL_KEY`. |
| `--gate` | Exit 1 when a regression check fails (see below). |
| `--baseline <results.json>` | With `--gate`: compare recall, first-photo latency and cost to an earlier run, on the items both runs scored. |
| `--min-recall <0..1>` | With `--gate`: minimum overall recall. |
| `--max-first-ready-ms <ms>` | With `--gate`: budget for median first-photo latency. Overrides the baseline-derived budget. |
| `--max-avg-cost <usd>` | With `--gate`: budget for mean cost per item. Overrides the baseline-derived budget. |
| `--tolerance <fraction>` | Allowed latency and cost growth over the baseline. Default `0.25`. |
| `--taxonomy <path>` | Optional baseline failure taxonomy, used for findable recall. Default `eval/out/baseline/taxonomy.json`; ignored if missing. |
| `--concurrency <n>` | Product workers. Default 3. |

## Dataset fields

Each item needs `id`, `url`, `boutique`, `category`, `expectedHasModel` and `groundTruth.notes`. These schema v2 fields are optional:

- `expectedStyleCode`: what production `extractStyleCode` must return for the page.
- `minExpectedPhotos`: the number of accepted photos that counts as multi-angle coverage.
- `colorwayPolicy`: `exact` (only the same colorway counts) or `same_cut_ok` (a same-cut, different-colorway photo is acceptable; the Dear Denim jacket is the test case for that future fallback).
- `knownGoodDomains`, `knownGoodImages`, `knownBadImages`: grade each accepted match as `known_good`, `known_bad` or `unreviewed`. Images compare by `imageKey`, so Shopify size suffixes and query strings don't matter.

## Metrics

`results.json` has `metrics`, the per-item `results`, a `manifest` (mode, commit, dataset hash, source hashes, models, filter, replay stats) and `gate` when `--gate` is on. stdout prints the same metrics as a scorecard.

- **Recall**: ready products divided by no-model products, overall and Tier 1 only, plus Tier 2 rescues, findable recall when a taxonomy is present, and recall by `colorwayPolicy`.
- **Controls**: accuracy, false runs (controls that were searched) and false skips (no-model products the gallery check skipped). Both must stay at zero.
- **Multi-angle**: mean photos per ready product, single-photo products, mean distinct views (by the first word of the verifier's `view`), and how many `minExpectedPhotos >= 2` items met their target.
- **Style codes**: extraction hits out of items with `expectedStyleCode`.
- **Precision**: known-good, known-bad and unreviewed accepted matches. The scorecard table prints each item's grades as `G`, `B` or `?`.
- **Latency**: median and p90 of `firstReadyMs` (ready products), total and pipeline latency (no-model products), and per stage: discovery, gallery check, Tier 1 stockist fetch wall time, and summed verification time. Median uses the middle value or middle pair; p90 uses nearest rank.
- **Cost**: total and mean provider cost per item, including speculative searches started for controls.

A single live trial describes observed latency. It cannot establish a speedup or repeatability across network and model variation.

## Gate

`--gate` fails when any of these happens:

- a control is not detected as already modeled, or a no-model product is skipped;
- a `knownBadImages` match is accepted;
- an `expectedStyleCode` is not extracted;
- recall falls below `--min-recall`, or below the `--baseline` recall on the items both runs scored;
- median first-photo latency or mean cost exceeds its budget. A budget is the explicit flag if given, otherwise the baseline value times `1 + tolerance`. Replay skips the latency check, because replay timings aren't live latency.

## Record and replay

Live runs write `replay-fixtures.json` and `replay-blobs/` to `--out`. Fixtures hold every non-provider HTTP response: target pages, Shopify JSON, stockist HTML and images. They also hold each model call's parsed result and cost, keyed by item and stage. They hold no credentials, because provider requests are never recorded.

`--replay` runs the same pipeline code on those fixtures, so a change to extraction, parsing, sampling or batching can be checked in seconds for free. Text responses wait their recorded live latency, so stockist pages settle in live order. Production batching (the 2-second first-batch window) and candidate sampling depend on that order. Recorded verifier answers are remapped by tile image URL. If the sampler reorders candidates, a recorded match follows its image. If the sampler drops a candidate, its match is dropped. If the sampler adds a new candidate, it is unjudged, which counts as rejected; use `--live-verify` to judge it for real. `manifest.replay` reports HTTP misses, model misses, and remapped and dropped matches.

## Execution

`register.ts` reads production source in memory and wraps `callModel` and `fetchStockistGallery` for observation. It changes neither their request logic nor their responses. `hooks.ts` records each model call under its production stage name (`Gallery check`, `Stockist search`, `Stockist search (tier 2)`, `Photo verification (wave N)`, `Photo verification (tier 2)`) and exposes that stage to fetch stubs, so the selfcheck and audits never inspect prompt text. The unmodified `runPipeline` owns prompts, parallel discovery and gallery checking, stream publication, sampling, two verification waves, and result assembly.

`images.ts` replaces the browser image decoder and canvas with Sharp, and tags each contact sheet with the image URL of every tile. It preserves the 8-second image deadline, minimum dimensions, 640-pixel decode cap, 360-pixel target thumbnails, 480-pixel candidate thumbnails, 256-by-336 tiles, image placement, and JPEG quality 78. Sharp and browser canvas have different resamplers, text metrics and JPEG encoders. This is pipeline parity, not byte-identical browser rendering or a browser startup benchmark.

`extract.ts` passes JSON-LD, the first matching gallery's DOM images, and Open Graph metadata to production `productFromMetadata`. It mirrors the content script selectors with `node-html-parser`. Live runs fetch target pages each time. Changing live pages can invalidate frozen labels, which requires a new dataset version.

The runner bypasses the extension's 24-hour cache and lookup coordinator. Stockist fetches inside a product follow production concurrency. All model requests use production `MODELS`, temperature and token limits. Costs come from provider usage. A $0.27 completed-spend guard stops a run that grows past budget; provider costs that are absent remain unknown.

## Files

Every searched item gets `<id>-sheet.png` (verification sheets stacked, or a blank sheet). Every ready item gets `<id>-matches.jpg`, which shows the target against its matches, each labelled with its grade. `<id>.json` holds the full per-item result. `<id>-trace.json` holds prompts, outputs, stage costs, stage timings and tile URLs, without credentials.

## 2026-12 baseline audit (schema v1)

The v1 baseline had 11 ready products, 4 misses and 3 correct control skips; it spent $0.034921. All 60 accepted images were visually reviewed for real-human evidence, garment identity and colorway. No identity false positives were found. `taxonomy.json` from that audit puts each miss in one of the seven named buckets. `truly_unfindable` means no same-colorway on-model evidence turned up in the documented bounded search; it is not proof that none exists.

Manual search found three omitted product pages. `audit-rescue.ts` replaces only the `Stockist search` response with these known URLs, then runs the actual forced pipeline. All three recover, with eight accepted photos in total ($0.002093, separate from the baseline score).

+81 was excluded because its HTTP-200 pages have no supported Product metadata. `plus81.store` failed certificate validation. Dataset notes keep both facts.
