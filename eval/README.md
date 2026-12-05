# Frozen Tier 1 eval reference

`dataset.json` freezes 18 HTTP-200 products and visual labels at commit `7d1ea80`: 15 flat-lay or hanger products and 3 already-modeled controls. The sample is purposive. It does not estimate the distribution of a boutique's inventory.

## Run

```bash
set -a
source ~/.config/1password/service-account.env
set +a
op run --env-file .env.tpl -- bun run eval/run.ts --out eval/out/baseline
```

Use a fresh `--out` directory for each trial. Existing `results.json` files cannot be overwritten. `--tier2` enables an experimental broad-page discovery retry after `no_matches`; the baseline run leaves that flag off. No Tier 2 effectiveness claim follows from this baseline.

`bun run eval/selfcheck.ts` exercises the actual pipeline with synthetic HTTP responses and no API spend. It checks observer registration, speculative search, stockist parsing, candidate verification, and the ready result. Run `bunx tsc --noEmit --strict --module Preserve --moduleResolution bundler --target ESNext --types bun,chrome --esModuleInterop --lib ESNext,DOM,DOM.Iterable eval/run.ts eval/selfcheck.ts eval/audit-rescue.ts` to check the eval code.

## Execution

`register.ts` reads production source in memory and wraps `callModel` and `fetchStockistGallery` for observation. It changes neither their request logic nor their responses. The unmodified `runPipeline` owns prompts, parallel discovery and gallery checking, stream publication, sampling, two verification waves, and result assembly. All extension files stay unchanged.

`images.ts` replaces the browser image decoder and canvas with Sharp. It preserves the 8-second image deadline, minimum dimensions, 640-pixel decode cap, 360-pixel target thumbnails, 480-pixel candidate thumbnails, 256-by-336 tiles, image placement, and JPEG quality 78. Sharp and browser canvas have different image resamplers, text metrics, and JPEG encoders. This is pipeline parity, not byte-identical browser rendering or a browser startup benchmark.

`extract.ts` passes JSON-LD, the first matching gallery's DOM images, and Open Graph metadata to production `productFromMetadata`. It mirrors the content script selectors with `node-html-parser`. Target pages are fetched live each run. Curation proof PNGs freeze the original labels; changing live pages can invalidate those labels and requires a new dataset version.

The runner uses three concurrent product workers. Stockist fetches inside a product follow production concurrency. It bypasses the extension's 24-hour cache and lookup coordinator. Dataset SHA-256, extension source hashes, commit, models, timing boundaries, and concurrency appear in `results.json`.

## Metrics and files

Per-item latency starts before target HTML extraction and stops at the production result. `pipelineLatencyMs` excludes target extraction. `firstReadyMs` measures the first ready update, including extraction. It is null for controls and misses. Proof-file rendering happens after the timed work. A skipped control's speculative discovery can finish after the control latency stops; its request cost is still counted.

First-photo percentiles cover successful no-model products. Total-latency percentiles cover all 15 no-model products. Median uses the middle value or middle pair. P90 uses nearest rank. A single live trial describes observed latency and cannot establish a speedup or repeatability across network and model variation.

Every searched item has a candidate sheet. Empty candidate sets produce a blank sheet. Verification waves stack vertically, and tile indices restart within each wave. Every ready item has a target-versus-matches strip. Per-item JSON records full stockist image lists; trace JSON records prompts, output, stage costs, and stage timings without credentials.

All model requests use production `MODELS`, temperature, and token limits. Costs come from provider usage, including speculative control searches. A $0.27 completed-spend guard leaves headroom under the requested approximate $0.30 budget. Provider costs that are absent remain unknown. The baseline spent $0.034921; the separate three-product rescue audit spent $0.002093.

`taxonomy.json` uses all seven explicitly named buckets from the task, including `truly_unfindable` despite the task's six-bucket heading. Each miss has one primary cause. `truly_unfindable` means no same-colorway on-model evidence found in the documented bounded search, not proof of absence across the internet.

## Baseline audit

The baseline contains 11 ready products, 4 misses, and 3 correct control skips. All 60 accepted images were visually reviewed for real-human evidence, garment identity, and colorway. No identity false positives were found. Crop and pose duplication is a separate quality issue and does not count as a wrong garment.

Manual search found three omitted product pages. `audit-rescue.ts` replaces only discovery HTTP responses with these known URLs, then runs the actual forced pipeline. All three recover, with eight accepted photos total. Those results and costs are separate from the baseline score and timing.

+81 was excluded because the tested HTTP-200 pages have no supported Product metadata. This is an explicit deviation from the task's 403/429-only substitution condition. `plus81.store` separately failed certificate validation. Dataset notes retain both facts. Substitution preserves the valid-extraction prerequisite and avoids adding artificial metadata to the baseline.
