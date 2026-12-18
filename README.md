# Elsewear

See how a garment fits when a retailer only shows it flat or on a hanger. Elsewear finds photos at other stockists, checks the garment and colorway, and adds a small gallery pill to the product page.

## Install in Chrome

1. Install [Bun](https://bun.sh), then run `bun install` in this folder.
2. Run `bun run extension:build`.
3. Open `chrome://extensions` and enable **Developer mode**.
4. Choose **Load unpacked** and select `extension/dist`.
5. Open Elsewear from the Chrome toolbar.
6. Choose **fal.ai** or **OpenRouter**, paste your API key, and select **Save settings**. Get a key from [fal.ai](https://fal.ai/dashboard/keys) or [OpenRouter](https://openrouter.ai/settings/keys).
7. Open a clothing product page. Elsewear checks its gallery and searches other stockists if it has no model photos.

Select **On-model** to open the gallery. Arrow keys change photos. Escape closes the gallery. Each photo links to its stockist.

Turn off **Auto-check product pages** to search only when you click **Find on-model**. If the retailer already has model photos, use **Search anyway** in the toolbar popup. **Refresh** bypasses the 24-hour cache.

## Privacy and costs

Your key and cached results stay in `chrome.storage.local`, never Chrome Sync. Each browser profile needs its own key. Share `extension/dist` or the source, without your browser profile or key.

When auto-check is enabled, detected clothing pages send a stitched product gallery and product details to your chosen provider. A missing model photo triggers online stockist discovery and a second image comparison. Background stockist and image fetches omit browser cookies. Displayed photos load directly from stockists. There is no Elsewear server or analytics.

The extension requests access to websites so it can detect products, fetch stockist pages, and load images across retailers. Only detected clothing product pages trigger model calls. Disable auto-check to control each request.

Usage is billed by your provider. Early measurements put the gallery check at about $0.00005 per page. Online search and verification add cost. Prices and retailer availability vary. AI verification can miss differences, so inspect the photos before buying. Protected stockists may block image retrieval.

## Develop and verify

```sh
bun run check       # typecheck, unit tests and extension build, as CI runs them (--install in a fresh worktree)
bun run verify:ui   # headless Chromium screenshots and type/colour assertions on the built extension; no key needed
bun run eval -- --replay <dir>   # eval from recorded fixtures; without --replay it fetches FAL_KEY through 1Password
```

The extension uses Manifest V3, native OffscreenCanvas contact sheets, and Shadow DOM. Build-only icon generation uses Sharp. No Node image code ships in the extension.

Builds record no telemetry by default. For local debugging, build with `ELSEWEAR_DEV_TELEMETRY=1`. That build keeps the last 50 pipeline events in `chrome.storage.local` under `elsewear:telemetry` and posts each event to a collector on `127.0.0.1:4789`. Run `node scripts/telemetry-collector.mjs` to write them to `.debug/events.ndjson`. Events hold step names, models, timings, costs, status codes, redacted errors, and product domains and paths. They never hold API keys or images. **Clear cache** in the popup also clears stored events. Never share a dev-telemetry build.

```sh
ELSEWEAR_DEV_TELEMETRY=1 bun run extension:build
node scripts/telemetry-collector.mjs
```

Run the live Chromium test with `FAL_KEY` injected into its environment. It reads the stored events, so it needs a dev-telemetry build. It uses the installed Chromium binary named in `extension/test/e2e.ts`. The disposable test profile stays in RAM and is removed when the run ends.

```sh
ELSEWEAR_DEV_TELEMETRY=1 bun run extension:build
op run --env-file .env.tpl -- bun run extension:e2e
```

The test visits real Mohawk General Store product pages, runs paid provider calls, checks loaded gallery images and the hidden pill for an already-modeled garment, and saves screenshots plus a JSON report under `extension/test-artifacts/`. API keys are masked in the popup and excluded from reports. After rebuilding, reload Elsewear in `chrome://extensions` and reload the product tab.
