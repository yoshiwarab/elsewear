import { mkdir, rm, copyFile, readdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import sharp from 'sharp';
import { transform } from '@solidjs/compiler';
import type { BunPlugin } from 'bun';
import { tokenCss } from './src/shared/tokens';
const root = import.meta.dir, out = resolve(root, 'dist');
const solid: BunPlugin = {
  name: 'solid',
  setup(build) {
    build.onLoad({ filter: /\.tsx$/ }, async ({ path }) => ({
      contents: transform(await Bun.file(path).text(), { filename: path, delegateEvents: false }).code,
      loader: 'ts',
    }));
  },
};
await rm(out, { recursive: true, force: true }); await mkdir(resolve(out, 'icons'), { recursive: true }); await mkdir(resolve(out, 'fonts'), { recursive: true });
const fonts = (await readdir(resolve(root, 'src/assets/fonts'))).filter(name => name.endsWith('.woff2'));
for (const entry of [
  { source: 'src/background/index.ts', name: 'background.js', format: 'esm' },
  { source: 'src/content/index.ts', name: 'content.js', format: 'iife' },
  { source: 'src/popup/popup.tsx', name: 'popup.js', format: 'esm' },
] satisfies { source: string; name: string; format: 'esm' | 'iife' }[]) {
  const result = await Bun.build({
    entrypoints: [resolve(root, entry.source)],
    outdir: out,
    naming: entry.name,
    target: 'browser',
    format: entry.format,
    minify: true,
    plugins: [solid],
    define: { 'process.env.NODE_ENV': '"production"', __ELSEWEAR_DEV_TELEMETRY__: JSON.stringify(process.env.ELSEWEAR_DEV_TELEMETRY === '1') },
  });
  if (!result.success) throw new AggregateError(result.logs, `Could not bundle ${entry.name}`);
}
await Promise.all([
  copyFile(resolve(root, 'manifest.json'), resolve(out, 'manifest.json')),
  copyFile(resolve(root, 'src/popup/popup.html'), resolve(out, 'popup.html')),
  copyFile(resolve(root, 'src/popup/popup.css'), resolve(out, 'popup.css')),
  // The popup reads the same tokens the overlay injects into its shadow root.
  Bun.write(resolve(out, 'tokens.css'), tokenCss),
  ...fonts.map(name => copyFile(resolve(root, 'src/assets/fonts', name), resolve(out, 'fonts', name))),
  ...[16, 48, 128].map(size => sharp(Buffer.from(`<svg width="128" height="128" xmlns="http://www.w3.org/2000/svg"><rect width="128" height="128" rx="28" fill="#24261f"/><path d="M37 64H91A27 27 0 1 0 83.1 83.1" fill="none" stroke="#f8f8ef" stroke-width="12" stroke-linecap="round" stroke-linejoin="round"/></svg>`)).resize(size, size).png().toFile(resolve(out, `icons/${size}.png`))),
]);
console.log(`Elsewear unpacked extension: ${out}`);
