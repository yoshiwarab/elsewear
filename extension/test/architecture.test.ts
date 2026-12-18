import { describe, expect, test } from 'bun:test';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';

// Static fitness checks for rules that review kept missing. ELSEWEAR_ARCH_ROOT points them at another checkout,
// which is how they were backtested against the commit before the type scale landed.
const root = resolve(process.env.ELSEWEAR_ARCH_ROOT ?? `${import.meta.dir}/../..`);
const read = (path: string) => readFileSync(resolve(root, path), 'utf8');
const lineOf = (text: string, index: number) => text.slice(0, index).split('\n').length;
const styled = ['extension/src/content/overlay.tsx', 'extension/src/popup/popup.css'];
// Every accent red that has drifted into the styles before. Only tokens.ts may spell one out.
const reds = ['#db0907', '#e8432f', '#ff3b30', '#ff453a', '#ff5a45'];

describe('design tokens', () => {
  test('font sizes come from the type scale, never raw values', () => {
    const raw = styled.flatMap(path => {
      const text = read(path);
      // Allowed: var(--ew-<step>) and the typeScale object itself (the overlay's host-page reset interpolates it).
      return [...text.matchAll(/font-size\s*:\s*(\$\{[^}]*\}[^;}"'`\n]*|[^;}"'`\n]+)/g)]
        .filter(([, value]) => !/^(?:var\(--ew-[a-z-]+\)|\$\{typeScale\.[a-z]+\.size\})(?:\s*!important)?\s*$/.test(value!.trim()))
        .map(match => `${path}:${lineOf(text, match.index!)} font-size:${match[1]!.trim()}`);
    });
    expect(raw).toEqual([]);
  });
  test('accent reds are only defined in tokens.ts', () => {
    const literals = styled.flatMap(path => {
      const text = read(path);
      return [...text.matchAll(new RegExp(reds.join('|'), 'gi'))].map(match => `${path}:${lineOf(text, match.index!)} ${match[0]}`);
    });
    expect(literals).toEqual([]);
  });
});

describe('repository hygiene', () => {
  test('every tsconfig include glob starts at an existing directory', () => {
    const { include } = JSON.parse(read('tsconfig.json')) as { include: string[] };
    const missing = include.filter(glob => {
      const base = glob.split('/').filter(part => !/[*?[{]/.test(part)).join('/');
      return !existsSync(resolve(root, base));
    });
    expect(missing).toEqual([]);
  });
  test('every web-accessible resource in the manifest has a source asset', () => {
    const manifest = JSON.parse(read('extension/manifest.json')) as { web_accessible_resources?: { resources: string[] }[] };
    const assets = resolve(root, 'extension/src/assets');
    const missing = (manifest.web_accessible_resources ?? []).flatMap(entry => entry.resources).filter(pattern => {
      const slash = pattern.lastIndexOf('/');
      const dir = resolve(assets, pattern.slice(0, slash + 1));
      const name = new RegExp(`^${pattern.slice(slash + 1).replace(/[.+^${}()|[\]\\]/g, '\\$&').replaceAll('*', '.*')}$`);
      return !existsSync(dir) || !statSync(dir).isDirectory() || !readdirSync(dir).some(file => name.test(file));
    });
    expect(missing).toEqual([]);
  });
});
