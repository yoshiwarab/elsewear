import { readdirSync } from "node:fs";
import { relative, resolve } from "node:path";

const repoRoot = resolve(import.meta.dir, "..");

// Everything that can change what an eval run measures. Directories are scanned so a new pipeline module is hashed
// into results.json without anyone remembering to list it; single files are pipeline inputs that live beside
// unrelated code.
const SOURCE_DIRS = ["extension/src/background", "extension/src/shared", "eval"];
const SOURCE_FILES = ["extension/src/content/extract.ts"];
const isSource = (name: string) => /\.tsx?$/.test(name) && !name.endsWith(".test.ts") && !name.endsWith(".d.ts");
// One-off investigation scripts in eval/ that never run as part of an eval.
const isScratch = (path: string) => /^eval\/audit-[^/]+\.ts$/.test(path);

/** Repo-relative source paths hashed into an eval run's manifest, sorted. */
export function evalSourceFiles(root = repoRoot): string[] {
  const files = new Set(SOURCE_FILES);
  for (const dir of SOURCE_DIRS) {
    for (const entry of readdirSync(resolve(root, dir), { recursive: true, withFileTypes: true })) {
      if (!entry.isFile() || !isSource(entry.name)) continue;
      const path = relative(root, resolve(entry.parentPath, entry.name)).split("\\").join("/");
      if (!isScratch(path)) files.add(path);
    }
  }
  return [...files].sort();
}
