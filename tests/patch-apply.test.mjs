import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';

const stubs = {
  moment: 'export default { isMoment: () => false };',
  'obsidian-dataview': 'export const getAPI = () => null;',
};
const bundled = await build({
  entryPoints: ['src/helpers/patch.ts'],
  bundle: true,
  write: false,
  format: 'esm',
  platform: 'node',
  target: 'node20',
  logLevel: 'silent',
  plugins: [{
    name: 'patch-test-runtime-stubs',
    setup(buildContext) {
      buildContext.onResolve({ filter: /^(moment|obsidian-dataview)$/ }, (args) => ({
        path: args.path,
        namespace: 'patch-test-stub',
      }));
      buildContext.onLoad({ filter: /.*/, namespace: 'patch-test-stub' }, (args) => ({
        contents: stubs[args.path],
        loader: 'js',
      }));
    },
  }],
});
const { diff, diffApply } = await import(
  `data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString('base64')}`
);

test('diffApply removes nested object keys without mutating the source snapshot', () => {
  const before = {
    data: {
      settings: {
        'board-style': 'lines',
        'targeted-settings-write': true,
      },
    },
    children: [{ id: 'lane-a' }],
  };
  const expected = {
    data: {
      settings: {
        'targeted-settings-write': true,
      },
    },
    children: [{ id: 'lane-a' }],
  };
  const originalSnapshot = structuredClone(before);
  const operations = diff(before, expected);

  assert.deepEqual(operations, [{
    op: 'remove',
    path: ['data', 'settings', 'board-style'],
  }]);
  const applied = diffApply(before, operations);

  assert.deepEqual(applied, expected);
  assert.deepEqual(before, originalSnapshot, 'applying a nested REMOVE leaves history snapshots unchanged');
  assert.notEqual(applied, before);
  assert.notEqual(applied.data, before.data);
  assert.notEqual(applied.data.settings, before.data.settings);
});

test('diffApply splices numeric array removals and preserves remaining order', () => {
  const before = { selected: ['first', 'drop-a', 'middle', 'drop-b', 'last'] };
  const expected = { selected: ['first', 'middle', 'last'] };
  const originalSnapshot = structuredClone(before);
  const operations = [
    { op: 'remove', path: ['selected', 3] },
    { op: 'remove', path: ['selected', 1] },
  ];

  const applied = diffApply(before, operations);

  assert.deepEqual(applied, expected);
  assert.deepEqual(before, originalSnapshot, 'array splices must not mutate the source snapshot');
});
