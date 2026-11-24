import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

async function noteCaptureModule() {
  const obsidianStub = {
    name: 'obsidian-test-stub',
    setup(builder) {
      builder.onResolve({ filter: /^obsidian$/ }, () => ({ path: 'obsidian', namespace: 'obsidian-stub' }));
      builder.onLoad({ filter: /.*/, namespace: 'obsidian-stub' }, () => ({
        contents: 'export class Modal {} export class Notice {} export class TFile {}',
        loader: 'js',
      }));
    },
  };
  const result = await build({
    entryPoints: ['src/features/noteCapture.ts'],
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'node',
    logLevel: 'silent',
    plugins: [obsidianStub],
  });
  return import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`);
}

const { findNoteCaptureAnchor, getNoteCaptureInitialText } = await noteCaptureModule();

test('capture title strips a task marker and block ID while keeping source wording', () => {
  assert.equal(getNoteCaptureInitialText('- [ ] Review the rollout ^task-7', 'Meetings/Weekly.md'), 'Review the rollout');
  assert.equal(getNoteCaptureInitialText('- [>] Review the rollout ^task-7', 'Meetings/Weekly.md'), 'Review the rollout');
  assert.equal(getNoteCaptureInitialText('- [ ] Parent task ^parent-2\n    - [ ] Child task', 'Meetings/Weekly.md'), 'Parent task\n    - [ ] Child task');
  assert.equal(getNoteCaptureInitialText('', 'Meetings/Weekly.md'), 'Weekly');
});

test('a selected existing block ID is the preferred precise source anchor', () => {
  const markdown = '# Notes\n\n## Actions\n- [ ] Review the rollout ^task-7\n';
  const anchor = findNoteCaptureAnchor(markdown, { from: { line: 3, ch: 8 }, to: { line: 3, ch: 17 } }, 'Review the');
  assert.deepEqual(anchor, { precision: 'block', subpath: '#^task-7' });
});

test('a unique containing heading is used when no block ID is available', () => {
  const markdown = '# Notes\n\n## Actions\n- [ ] Review the rollout\n';
  const anchor = findNoteCaptureAnchor(markdown, { from: { line: 3, ch: 8 }, to: { line: 3, ch: 17 } }, 'Review the');
  assert.deepEqual(anchor, { precision: 'heading', subpath: '#Actions' });
});

test('duplicate headings and headings inside fenced code fall back conservatively', () => {
  const duplicate = '# Notes\n\n## Actions\nTask A\n\n## Actions\nTask B\n';
  assert.deepEqual(
    findNoteCaptureAnchor(duplicate, { from: { line: 2, ch: 0 }, to: { line: 2, ch: 4 } }, 'Task'),
    { precision: 'file' }
  );

  const fenced = '# Notes\n\n```md\n## Fake\n- [ ] Example ^fake\n```\n';
  assert.deepEqual(
    findNoteCaptureAnchor(fenced, { from: { line: 4, ch: 0 }, to: { line: 4, ch: 12 } }, '- [ ] Example ^fake'),
    { precision: 'file' }
  );
});

test('canonical anchors are reused only when still unique in the current snapshot', () => {
  const markdown = '## Actions\n- [ ] Review ^keep-me\n';
  assert.deepEqual(findNoteCaptureAnchor(markdown, undefined, '', '#^keep-me'), {
    precision: 'block',
    subpath: '#^keep-me',
  });
  assert.deepEqual(findNoteCaptureAnchor(markdown, undefined, '', '#^missing'), { precision: 'file' });
});

test('hidden Obsidian and HTML comments cannot supply the source anchor', () => {
  for (const [start, end] of [['%%', '%%'], ['<!--', '-->']]) {
    const markdown = `${start}\n## Hidden\nTask ^hidden\n${end}\n\n## Visible\nTask\n`;
    const position = { line: 2, ch: 2 };
    assert.deepEqual(findNoteCaptureAnchor(markdown, { from: position, to: position }, '', '#^hidden'), { precision: 'file' });
    assert.deepEqual(findNoteCaptureAnchor(markdown, undefined, '', '#Visible'), { precision: 'heading', subpath: '#Visible' });
  }
});
