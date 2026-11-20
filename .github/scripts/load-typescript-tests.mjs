import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { transform } from 'esbuild';

const testsDirectory = new URL('../../tests/', import.meta.url).href;

// Node 20 needs a transform for TypeScript fixtures imported by the test suite.
export async function load(url, context, nextLoad) {
  if (!url.startsWith(testsDirectory) || !url.endsWith('.ts')) {
    return nextLoad(url, context);
  }

  const sourcefile = fileURLToPath(url);
  const text = await readFile(sourcefile, 'utf8');
  const { code } = await transform(text, {
    loader: 'ts',
    format: 'esm',
    target: 'node20',
    sourcefile,
    sourcemap: 'inline',
  });
  return { format: 'module', source: code, shortCircuit: true };
}
