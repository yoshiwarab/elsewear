// Loads the built extension in headless Chromium against a synthetic product page and checks the overlay and popup.
// No network, no API key, no provider calls: the page, its photos and a cached "ready" result are all generated here.
// Usage: bun run verify:ui [--out <dir>] [--skip-build]
// Writes pill.png, gallery-resting.png, gallery-fit-open.png, popup-configured.png and popup-setup.png to --out.
import { chromium, type BrowserContext, type Page } from 'playwright-core';
import { existsSync, readdirSync } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import sharp from 'sharp';
import { typeScale } from '../extension/src/shared/tokens';
import type { LookupState } from '../extension/src/shared/types';

const { values: flags } = parseArgs({
  options: { out: { type: 'string', default: '/tmp/elsewear-verify-ui' }, 'skip-build': { type: 'boolean', default: false } },
  strict: true,
});
const root = resolve(import.meta.dir, '..');
const dist = resolve(root, 'extension/dist');
const out = resolve(flags.out!);
const allowedSizes = new Set<string>(Object.values(typeScale).map(step => step.size));
const RESTING_INK = 'rgb(10, 10, 10)', OPEN_RED = 'rgb(219, 9, 7)';

if (!flags['skip-build'] || !existsSync(resolve(dist, 'manifest.json'))) {
  const build = Bun.spawnSync(['bun', 'run', 'extension:build'], { cwd: root, stdio: ['inherit', 'inherit', 'inherit'] });
  if (build.exitCode !== 0) process.exit(build.exitCode || 1);
}
await mkdir(out, { recursive: true });

// Extensions need full Chromium (not the headless shell, and branded Chrome ignores --load-extension).
function findChromium(): string {
  const candidates = [process.env.CHROMIUM_PATH, chromium.executablePath()];
  const cache = process.env.PLAYWRIGHT_BROWSERS_PATH || join(homedir(), '.cache/ms-playwright');
  if (existsSync(cache)) {
    const revisions = readdirSync(cache).filter(name => /^chromium-\d+$/.test(name)).sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1]));
    candidates.push(...revisions.map(name => join(cache, name, 'chrome-linux64/chrome')));
  }
  candidates.push('/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome');
  const found = candidates.find(path => path && existsSync(path));
  if (!found) throw new Error('No Chromium found. Run "bunx playwright-core install chromium" or set CHROMIUM_PATH.');
  return found;
}

// Synthetic shop and stockists. Every request to *.elsewear.test is answered here; anything else is aborted.
const SHOP = 'https://shop.elsewear.test';
const PRODUCT_URL = `${SHOP}/products/pleated-wool-trouser`;
const stockists = ['north-supply.elsewear.test', 'atelier-row.elsewear.test', 'field-goods.elsewear.test', 'harbor-store.elsewear.test', 'linen-house.elsewear.test', 'common-cloth.elsewear.test'];
const views = ['Front', 'Three-quarter', 'Back', 'Side', 'Detail', 'Full length'];
const tones = ['#c9c4b8', '#b7c0c4', '#c8bcb4', '#bcc4b5', '#c4b9c4', '#c2c2bb'];
const svgPhoto = (background: string, figure: boolean) => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="600" height="800">
  <rect width="600" height="800" fill="${background}"/>
  ${figure ? '<circle cx="300" cy="150" r="56" fill="#e4d2c2"/><path d="M220 230h160l20 220h-200z" fill="#f4f1ea"/>' : ''}
  <path d="M215 ${figure ? 440 : 160}h170l25 ${figure ? 330 : 560}h-80l-35-${figure ? 250 : 420}-35 ${figure ? 250 : 420}h-80z" fill="#2e3136"/></svg>`);
const images = new Map<string, Buffer>();
images.set('/cdn/trouser-flat.jpg', await sharp(svgPhoto('#efeeea', false)).jpeg({ quality: 80 }).toBuffer());
for (const [index, tone] of tones.entries()) images.set(`/media/model-${index + 1}.jpg`, await sharp(svgPhoto(tone, true)).jpeg({ quality: 80 }).toBuffer());
const productPage = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Pleated Wool Trouser</title>
<link rel="canonical" href="${PRODUCT_URL}">
<meta property="og:type" content="product"><meta property="og:title" content="Pleated Wool Trouser">
<script type="application/ld+json">${JSON.stringify({ '@context': 'https://schema.org', '@type': 'Product', name: 'Pleated Wool Trouser', brand: { '@type': 'Brand', name: 'Verify Studio' }, category: 'Trousers', sku: 'VS-101', image: [`${SHOP}/cdn/trouser-flat.jpg`] })}</script>
<style>body{margin:0;font:16px/1.5 Georgia,serif;color:#222;background:#fbfbf9}header{height:64px;border-bottom:1px solid #e5e5e0;display:flex;align-items:center;padding:0 32px;letter-spacing:.2em}main{display:grid;grid-template-columns:1fr 380px;gap:48px;padding:40px 64px}.product-gallery img{width:100%;max-width:600px;display:block}h1{font-weight:400;margin:0 0 8px}</style></head>
<body><header>VERIFY STUDIO</header><main><div class="product-gallery"><img src="${SHOP}/cdn/trouser-flat.jpg" alt="Pleated Wool Trouser, flat"></div>
<section><h1>Pleated Wool Trouser</h1><p>$240</p><p>Double-pleated trouser in mid-weight wool with a straight leg.</p></section></main></body></html>`;
const ready: LookupState = {
  status: 'ready', tierUsed: 2, searchedStockists: 6, totalCostUsd: 0.004, cachedAt: Date.now(),
  matches: stockists.map((domain, index) => ({
    imageUrl: `https://${domain}/media/model-${index + 1}.jpg`, sourcePageUrl: `https://${domain}/products/pleated-wool-trouser`, sourceDomain: domain,
    confidence: 0.93, view: views[index]!, reason: 'Same double pleats, waistband and hem.', matchKind: 'exact' as const,
    ...(index === 0 ? { modelNote: 'Model is 185 cm and wears size 32.' } : {}),
  })),
};

const failures: string[] = [];
const check = (ok: boolean, message: string) => { console.log(`${ok ? '✔' : '✖'} ${message}`); if (!ok) failures.push(message); };
const errors: string[] = [];
const watch = (page: Page, label: string) => {
  page.on('pageerror', error => errors.push(`${label}: ${error.message}`));
  page.on('console', message => { if (message.type() === 'error') errors.push(`${label}: ${message.text()}`); });
};

// Every visible element that renders its own text must use one of the four type-scale sizes.
async function offScaleText(page: Page, inOverlay: boolean): Promise<string[]> {
  const sizes = await page.evaluate(inOverlay => {
    const scope: ParentNode | null | undefined = inOverlay ? document.getElementById('elsewear-extension')?.shadowRoot : document;
    if (!scope) return ['(overlay shadow root missing)'];
    return [...scope.querySelectorAll('*')].flatMap(element => {
      const ownText = [...element.childNodes].some(node => node.nodeType === Node.TEXT_NODE && node.textContent?.trim());
      const style = getComputedStyle(element), box = element.getBoundingClientRect();
      if (!ownText || style.visibility === 'hidden' || style.display === 'none' || box.width === 0 || box.height === 0) return [];
      const label = `${element.tagName.toLowerCase()}${element.className && typeof element.className === 'string' ? '.' + element.className.trim().split(/\s+/).join('.') : ''}`;
      return [`${style.fontSize}|${label} "${element.textContent!.trim().slice(0, 30)}"`];
    });
  }, inOverlay);
  return sizes.filter(entry => !allowedSizes.has(entry.split('|')[0]!)).map(entry => entry.replace('|', ' '));
}

const profile = await mkdtemp(join(existsSync('/dev/shm') ? '/dev/shm' : tmpdir(), 'elsewear-verify-ui-'));
let context: BrowserContext | undefined;
try {
  const executablePath = findChromium();
  console.log(`Chromium: ${executablePath}\nOutput:   ${out}\n`);
  context = await chromium.launchPersistentContext(profile, {
    executablePath, headless: true, viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2,
    args: ['--headless=new', `--disable-extensions-except=${dist}`, `--load-extension=${dist}`, '--no-sandbox', '--disable-dev-shm-usage'],
  });
  context.on('weberror', error => errors.push(`web: ${error.error().message}`));
  await context.route(/^https?:\/\//, async route => {
    const url = new URL(route.request().url());
    if (!url.hostname.endsWith('.elsewear.test')) return route.abort();
    if (url.href.split('?')[0] === PRODUCT_URL) return route.fulfill({ body: productPage, contentType: 'text/html' });
    const image = images.get(url.pathname);
    return image ? route.fulfill({ body: image, contentType: 'image/jpeg' }) : route.fulfill({ status: 204 });
  });
  const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker', { timeout: 20_000 });
  const extensionId = new URL(worker.url()).host;
  const seed = async (apiKey: string) => worker.evaluate(async ({ apiKey, key, state }) => {
    await chrome.storage.local.set({ settings: { provider: 'fal', apiKey, autoDetect: true }, [key]: state });
  }, { apiKey, key: `elsewear:cache:${PRODUCT_URL}`, state: ready });
  await seed('fal-verify-ui-0000000000004f2a');

  // Overlay: pill, then the gallery at rest and with the fit chip hovered.
  const page = await context.newPage();
  watch(page, 'page');
  await page.goto(PRODUCT_URL);
  const host = page.locator('#elsewear-extension');
  await page.waitForFunction(() => document.getElementById('elsewear-extension')?.shadowRoot?.querySelector('.pill-wrap.ready:not([hidden])'), undefined, { timeout: 20_000 });
  await page.evaluate(() => document.fonts.ready);
  await page.waitForFunction(() => [...(document.getElementById('elsewear-extension')?.shadowRoot?.querySelectorAll('.minis img') ?? [])].every(image => (image as HTMLImageElement).complete));
  await page.waitForTimeout(500);
  const pill = host.locator('.pill-wrap');
  const pillBox = (await pill.boundingBox())!;
  check((await pill.textContent())?.includes(`On-model (${ready.matches.length})`) ?? false, `pill shows On-model (${ready.matches.length})`);
  await page.screenshot({ path: resolve(out, 'pill.png'), clip: { x: Math.max(0, pillBox.x - 320), y: Math.max(0, pillBox.y - 120), width: Math.min(pillBox.width + 360, 1280), height: pillBox.height + 160 } });
  const pillText = await offScaleText(page, true);
  check(pillText.length === 0, `pill text on the type scale${pillText.length ? `: ${pillText.join('; ')}` : ''}`);

  await host.locator('.pill').click();
  await page.getByRole('dialog', { name: 'On-model gallery' }).waitFor({ state: 'visible' });
  await page.waitForFunction(() => {
    const images = [...(document.getElementById('elsewear-extension')?.shadowRoot?.querySelectorAll('.model img, .thumb img') ?? [])] as HTMLImageElement[];
    return images.length > 1 && images.every(image => image.complete && image.naturalWidth > 0);
  }, undefined, { timeout: 20_000 });
  await page.mouse.move(640, 780);
  await page.waitForTimeout(600);
  const fit = host.locator('.fit-trigger');
  const resting = await page.evaluate(() => {
    const shadow = document.getElementById('elsewear-extension')!.shadowRoot!;
    const list = shadow.querySelector('.list')!;
    return {
      thumbs: shadow.querySelectorAll('.thumb').length, scrolls: list.scrollHeight > list.clientHeight + 1,
      fitColor: getComputedStyle(shadow.querySelector('.fit-trigger')!).color, popoverHidden: (shadow.querySelector('.fit-popover') as HTMLElement).hidden,
    };
  });
  check(resting.thumbs === ready.matches.length, `gallery lists ${ready.matches.length} photos (found ${resting.thumbs})`);
  check(!resting.scrolls, 'gallery list fits without a scrollbar');
  check(resting.fitColor === RESTING_INK, `resting fit chip is ${RESTING_INK} (found ${resting.fitColor})`);
  check(resting.popoverHidden, 'fit popover is closed at rest');
  const galleryText = await offScaleText(page, true);
  check(galleryText.length === 0, `gallery text on the type scale${galleryText.length ? `: ${galleryText.join('; ')}` : ''}`);
  await page.screenshot({ path: resolve(out, 'gallery-resting.png') });

  await fit.hover();
  await page.waitForTimeout(400);
  const open = await page.evaluate(() => {
    const shadow = document.getElementById('elsewear-extension')!.shadowRoot!;
    const popover = shadow.querySelector('.fit-popover') as HTMLElement;
    return { fitColor: getComputedStyle(shadow.querySelector('.fit-trigger')!).color, visible: !popover.hidden && popover.getBoundingClientRect().height > 0, frost: getComputedStyle(popover).backdropFilter };
  });
  check(open.fitColor === OPEN_RED, `open fit chip is ${OPEN_RED} (found ${open.fitColor})`);
  check(open.visible, 'fit popover is visible while the chip is hovered');
  check(open.frost !== 'none' && open.frost !== '', `fit popover is frosted (backdrop-filter: ${open.frost})`);
  const openText = await offScaleText(page, true);
  check(openText.length === 0, `fit popover text on the type scale${openText.length ? `: ${openText.join('; ')}` : ''}`);
  await page.screenshot({ path: resolve(out, 'gallery-fit-open.png') });

  // Popup at toolbar width: configured (key saved, form folded), then setup (no key, form open).
  const popupShot = async (name: string, expectExpanded: boolean) => {
    const popup = await context!.newPage();
    watch(popup, name);
    await popup.setViewportSize({ width: 320, height: 640 });
    await popup.goto(`chrome-extension://${extensionId}/popup.html`);
    // The popup reads the product from the shop tab; wait until it has, so the screenshot shows the ready state.
    await popup.locator('h1', { hasText: 'Pleated Wool Trouser' }).waitFor({ timeout: 10_000 });
    await popup.evaluate(() => document.fonts.ready);
    await popup.waitForTimeout(800);
    const status = await popup.locator('.status').textContent();
    check(status === `${ready.matches.length} verified on-model photos found.`, `${name}: status reads "${status}"`);
    const form = await popup.evaluate(() => ({ expanded: document.querySelector('.disclosure')?.getAttribute('aria-expanded'), hidden: (document.getElementById('api-settings') as HTMLFormElement | null)?.hidden }));
    check(form.expanded === String(expectExpanded) && form.hidden === !expectExpanded, `${name}: API key section ${expectExpanded ? 'expanded' : 'folded'} (aria-expanded=${form.expanded})`);
    const text = await offScaleText(popup, false);
    check(text.length === 0, `${name}: text on the type scale${text.length ? `: ${text.join('; ')}` : ''}`);
    await popup.screenshot({ path: resolve(out, `${name}.png`), fullPage: true });
    await popup.close();
  };
  await page.bringToFront();
  await popupShot('popup-configured', false);
  await seed('');
  await popupShot('popup-setup', true);

  check(errors.length === 0, `no page or extension errors${errors.length ? `:\n  ${errors.join('\n  ')}` : ''}`);
} catch (error) {
  failures.push(error instanceof Error ? error.stack ?? error.message : String(error));
  console.error(error);
} finally {
  await context?.close();
  await rm(profile, { recursive: true, force: true });
}

console.log(`\nScreenshots: ${['pill', 'gallery-resting', 'gallery-fit-open', 'popup-configured', 'popup-setup'].map(name => resolve(out, `${name}.png`)).join('\n             ')}`);
if (failures.length) {
  console.error(`\n${failures.length} check(s) failed.`);
  process.exit(1);
}
console.log('\nAll UI checks passed.');
