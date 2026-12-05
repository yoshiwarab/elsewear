import { chromium, type BrowserContext } from 'playwright-core';
import { strict as assert } from 'node:assert';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve, dirname } from 'node:path';
import { z } from 'zod';
import { lookupStateSchema } from '../src/shared/types';

const extensionRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const artifacts = resolve(extensionRoot, 'test-artifacts');
const telemetrySchema = z.array(z.object({ step: z.string(), path: z.string().optional(), runId: z.string().optional(), firstReadyMs: z.number().optional(), latencyMs: z.number().nullish(), costUsd: z.number().nullish(), resultStatus: z.string() }).passthrough());
const historySchema = z.array(z.object({ status: z.string(), at: z.number(), count: z.number() }));
const products = ['lemaire-light-trench-coat', 'mfpen-service-trouser', 'satisfy-running-rippy-cordura-5-short', 'amomento-straight-tuck-pant'];

export async function runLiveE2E() {
  const apiKey = process.env.FAL_KEY;
  if (!apiKey) throw new Error('FAL_KEY is required. Run through op run --env-file .env.tpl.');
  const baseline = process.env.E2E_BASELINE === '1';
  await mkdir(artifacts, { recursive: true });
  const profile = await mkdtemp('/dev/shm/elsewear-e2e-');
  let context: BrowserContext | undefined;
  const extensionErrors: string[] = [];
  const report: { browser: string; results: unknown[]; extensionErrors: string[]; screenshots: string[] } = { browser: '/home/dev/.cache/ms-playwright/chromium-1254/chrome-linux64/chrome', results: [], extensionErrors, screenshots: [] };
  try {
    context = await chromium.launchPersistentContext(profile, {
      executablePath: report.browser, headless: true, viewport: { width: 1440, height: 1050 },
      args: ['--headless=new', `--disable-extensions-except=${resolve(extensionRoot, 'dist')}`, `--load-extension=${resolve(extensionRoot, 'dist')}`, '--no-sandbox', '--disable-dev-shm-usage'],
    });
    context.on('weberror', error => {
      const text = error.error().stack || error.error().message;
      if (text.includes('chrome-extension://') || text.includes('content.js') || text.includes('background.js')) extensionErrors.push(text.replaceAll(apiKey, '[REDACTED]'));
    });
    const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker', { timeout: 20_000 });
    const extensionId = new URL(worker.url()).host;
    await worker.evaluate(async key => {
      const errors: string[] = [];
      Reflect.set(globalThis, '__elsewearErrors', errors);
      addEventListener('error', event => { errors.push(event instanceof ErrorEvent ? event.message : 'Service worker error'); });
      addEventListener('unhandledrejection', () => { errors.push('Unhandled promise rejection in service worker'); });
      await chrome.storage.local.set({ settings: { provider: 'fal', apiKey: key, autoDetect: true } });
    }, apiKey);
    const page = await context.newPage();
    await page.addInitScript(() => {
      const history: { status: string; at: number; count: number }[] = [];
      Reflect.set(window, '__elsewearHistory', history);
      new MutationObserver(() => {
        const host = document.getElementById('elsewear-extension');
        const status = host?.dataset.status;
        const count = host?.shadowRoot?.querySelectorAll('.thumb').length || 0;
        if (status && (history.at(-1)?.status !== status || history.at(-1)?.count !== count)) history.push({ status, at: Date.now(), count });
      }).observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-status'] });
    });
    async function screenshot(name: string) {
      const path = resolve(artifacts, name);
      await page.screenshot({ path }); report.screenshots.push(path);
    }
    async function telemetry() {
      return telemetrySchema.parse(await worker.evaluate(async () => (await chrome.storage.local.get('elsewear:telemetry'))['elsewear:telemetry'] || []));
    }
    for (const slug of (process.env.E2E_PRODUCTS?.split(',') ?? products)) {
      const name = slug.split('-')[0];
      const url = `https://www.mohawkgeneralstore.com/products/${slug}`;
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60_000 });
      await page.waitForFunction(() => ['ready', 'has_model_already', 'no_matches', 'error'].includes(document.getElementById('elsewear-extension')?.dataset.status || ''), undefined, { timeout: 180_000 });
      const firstStatus = await page.locator('#elsewear-extension').getAttribute('data-status');
      if (firstStatus === 'error') throw new Error(`${slug}: ${await page.locator('#elsewear-extension .pill').getAttribute('title')}`);
      const canonical = await page.locator('link[rel=canonical]').getAttribute('href') || url;
      let selectedBefore: string | null = null;
      if (firstStatus === 'ready' && !baseline) {
        await page.getByRole('button', { name: 'On-model (' }).click();
        await page.getByRole('dialog', { name: 'On-model gallery' }).waitFor({ state: 'visible' });
        const next = page.getByRole('button', { name: 'Next photo', exact: true });
        if (await next.isVisible()) await next.click();
        selectedBefore = await page.getByRole('img', { name: 'Verified on-model photo', exact: true }).getAttribute('src');
      }
      const deadline = Date.now() + 180_000;
      let raw: unknown;
      do {
        raw = await worker.evaluate(async target => (await chrome.storage.local.get('elsewear:cache:' + target))['elsewear:cache:' + target], canonical);
        if (raw) break;
        if (Date.now() > deadline) throw new Error(`${slug}: final cache write timed out`);
        await new Promise(resolve => setTimeout(resolve, 100));
      } while (!raw);
      const state = lookupStateSchema.parse(raw);
      const transitions = historySchema.parse(await page.evaluate(() => Reflect.get(window, '__elsewearHistory')));
      if (state.status === 'has_model_already' && !baseline) {
        const deadline = Date.now() + 125_000;
        while (!(await telemetry()).some(event => event.path === new URL(url).pathname && event.step === 'Stockist search')) {
          if (Date.now() > deadline) throw new Error('Speculative search did not settle');
          await new Promise(resolve => setTimeout(resolve, 100));
        }
      }
      const events = (await telemetry()).filter(event => event.path === new URL(url).pathname);
      const pipeline = events.findLast(event => event.step === 'pipeline');
      assert(pipeline, `${slug}: pipeline telemetry missing`);
      const modelEvents = events.filter(event => event.step !== 'pipeline');
      const totalCostUsd = !baseline && modelEvents.every(event => event.costUsd != null) ? modelEvents.reduce((sum, event) => sum + (event.costUsd ?? 0), 0) : state.status === 'has_model_already' ? state.costUsd : state.status === 'ready' || state.status === 'no_matches' ? state.totalCostUsd : null;
      report.results.push({ totalCostUsd, product: name, url, firstReadyMs: pipeline.firstReadyMs ?? (state.status === 'ready' ? pipeline.latencyMs : null), latencyMs: pipeline.latencyMs, runId: pipeline.runId, state, transitions, telemetry: events });
      if (!baseline) {
        assert.equal(state.status, name === 'amomento' ? 'has_model_already' : 'ready', `${slug}: unexpected result`);
        assert(pipeline.runId, `${slug}: missing runId`);
        assert(events.every(event => event.runId === pipeline.runId), `${slug}: inconsistent runId`);
      }
      if (state.status === 'ready' && !baseline) {
        const dialog = page.getByRole('dialog', { name: 'On-model gallery' });
        assert(await dialog.isVisible(), 'Progressive update closed the open lightbox');
        assert.equal(await page.getByRole('img', { name: 'Verified on-model photo', exact: true }).getAttribute('src'), selectedBefore, 'Progressive update changed the selected photo');
        assert.equal(await page.getByRole('button', { name: /^View photo \d+$/ }).count(), state.matches.length);
        const count = await page.locator('#elsewear-extension .count').textContent();
        assert(count?.endsWith(`/ ${String(state.matches.length).padStart(2, '0')}`));
        await page.waitForFunction(() => {
          const image = document.getElementById('elsewear-extension')?.shadowRoot?.querySelector('.model img');
          return image instanceof HTMLImageElement && image.complete && image.naturalWidth > 0;
        }, undefined, { timeout: 30_000 });
        await page.waitForFunction(() => {
          const images = document.getElementById('elsewear-extension')?.shadowRoot?.querySelectorAll('.thumb img');
          return images?.length && [...images].every(image => image instanceof HTMLImageElement && image.complete && image.naturalWidth > 0);
        }, undefined, { timeout: 30_000 });
        await screenshot(`e2e-${name}-lightbox.png`);
        await writeFile(resolve(artifacts, `e2e-${name}-aria.yml`), await dialog.ariaSnapshot());
        if (name === 'lemaire') {
          await screenshot('e2e-lightbox.png');
          await page.getByRole('button', { name: 'Compare', exact: true }).click();
          assert.equal(await page.getByRole('button', { name: 'Compare', exact: true }).getAttribute('aria-pressed'), 'true');
          await page.waitForFunction(() => {
            const image = document.getElementById('elsewear-extension')?.shadowRoot?.querySelector('.flat img');
            return image instanceof HTMLImageElement && image.complete && image.naturalWidth > 0;
          });
          await screenshot('e2e-compare.png');
        }
        await page.keyboard.press('Escape');
        assert.equal(await dialog.isVisible(), false);
      } else if (state.status === 'has_model_already') {
        assert.equal(await page.locator('#elsewear-extension .pill-wrap').isVisible(), false);
        await screenshot('e2e-already-modeled.png');
      }
      const firstReadyMs = pipeline.firstReadyMs ?? (state.status === 'ready' ? pipeline.latencyMs : null);
      console.log(JSON.stringify({ product: name, status: state.status, firstReadyMs, latencyMs: pipeline.latencyMs, runId: pipeline.runId, totalCostUsd, matchCount: state.status === 'ready' ? state.matches.length : 0 }));
    }
    const popup = await context.newPage();
    await popup.setViewportSize({ width: 320, height: 740 });
    await popup.goto(`chrome-extension://${extensionId}/popup.html`);
    await popup.getByRole('button', { name: 'Save settings', exact: true }).waitFor();
    assert.equal(await popup.getByLabel('API key', { exact: false }).getAttribute('type'), 'password');
    assert(await popup.getByLabel('API key', { exact: false }).evaluate(input => input instanceof HTMLInputElement && input.value.length > 0));
    const popupPath = resolve(artifacts, 'e2e-popup.png'); await popup.screenshot({ path: popupPath }); report.screenshots.push(popupPath);
    await writeFile(resolve(artifacts, 'e2e-popup-aria.yml'), (await popup.locator('body').ariaSnapshot()).replaceAll(apiKey, '[REDACTED]'));
    report.results.push({ popup: `chrome-extension://${extensionId}/popup.html`, passwordMasked: true });
    extensionErrors.push(...z.array(z.string()).parse(await worker.evaluate(() => Reflect.get(globalThis, '__elsewearErrors'))).map(error => error.replaceAll(apiKey, '[REDACTED]')));
    assert.deepEqual(extensionErrors, []);
    const reportPath = resolve(artifacts, baseline ? 'e2e-before-report.json' : 'e2e-report.json');
    await writeFile(reportPath, JSON.stringify(report, null, 2));
    await Promise.all(['e2e-failure.json', 'e2e-failure.png'].map(name => rm(resolve(artifacts, name), { force: true })));
    console.log(JSON.stringify({ result: 'PASS', extensionErrors: extensionErrors.length, report: reportPath }));
    return report;
  } catch (error) {
    const page = context?.pages().find(page => page.url().includes('mohawkgeneralstore.com'));
    if (page) await page.screenshot({ path: resolve(artifacts, 'e2e-failure.png') }).catch(() => {});
    const message = error instanceof Error ? error.message : 'Unknown E2E failure';
    await writeFile(resolve(artifacts, 'e2e-failure.json'), JSON.stringify({ message: message.replaceAll(apiKey, '[REDACTED]'), report }, null, 2));
    throw new Error(message.replaceAll(apiKey, '[REDACTED]'));
  } finally {
    await context?.close(); await rm(profile, { recursive: true, force: true });
  }
}
if (import.meta.main) await runLiveE2E();
