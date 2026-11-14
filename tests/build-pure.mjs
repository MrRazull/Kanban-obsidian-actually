/**
 * Собирает чистые (не зависящие от `obsidian`) модули в ESM для `node --test`.
 * Тесты проверяют контракт публичных helpers, а не расположение функций в файле.
 */
import { build } from 'esbuild';
import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const outdir = path.join(here, '.build');

await rm(outdir, { recursive: true, force: true });
await mkdir(outdir, { recursive: true });

await build({
  entryPoints: [
    path.join(root, 'src/helpers/templateVariables.ts'),
    path.join(root, 'src/helpers/notePaths.ts'),
    path.join(root, 'src/helpers/boardLookup.ts'),
    path.join(root, 'src/helpers/noteCreationFlow.ts'),
    path.join(root, 'src/helpers/archiveLimit.ts'),
    path.join(root, 'src/helpers/cardLinks.ts'),
    path.join(root, 'src/helpers/noteBlocks.ts'),
    path.join(root, 'src/helpers/entityClone.ts'),
    path.join(root, 'src/helpers/linkTargets.ts'),
  ],
  outdir,
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node20',
  logLevel: 'warning',
});

console.log('pure modules built into', outdir);
