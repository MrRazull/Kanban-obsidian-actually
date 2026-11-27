import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const compiled = await build({
  entryPoints: [path.join(root, 'src/components/Editor/tasksCommandPriority.ts')],
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node20',
  write: false,
  logLevel: 'silent',
});
const helperUrl = 'data:text/javascript;base64,' + Buffer.from(compiled.outputFiles[0].text).toString('base64');
const { shouldYieldToTasksCapture } = await import(helperUrl);
const commandId = 'obsidian-tasks-plugin:insert-task-line';

function makeApp({ enabled = true, registered = true, registeredId = commandId } = {}) {
  return {
    plugins: { plugins: enabled ? { 'obsidian-tasks-plugin': {} } : {} },
    commands: { findCommand: (id) => registered && id === registeredId ? { id } : undefined },
  };
}

function shouldYield(line, options, ch = line.length) {
  return shouldYieldToTasksCapture(makeApp(options), { getLine: () => line }, { line: 0, ch });
}

test('yields only complete registered Tasks capture tokens at line start or after whitespace', () => {
  for (const token of ['@/task', '@@/task', '@/задача', '@@/задача']) {
    assert.equal(shouldYield(token), true, token + ' at line start');
    assert.equal(shouldYield('prefix ' + token), true, token + ' after whitespace');
    assert.equal(shouldYield('\t' + token), true, token + ' after tab');
  }
});

test('standalone @ and @@ plus unrelated custom triggers remain available to Kanban', () => {
  for (const trigger of ['@', '@@', '!', '%%', '@custom', '@@custom']) {
    assert.equal(shouldYield(trigger), false, trigger);
  }
});

test('embedded, triple-at, partial and suffixed tokens do not yield', () => {
  for (const text of [
    'word@/task',
    'word@@/задача',
    '@@@/task',
    ' @@@/задача',
    '@/tas',
    '@@/taskx',
    '@/задача extra',
    'x:@@/task',
  ]) {
    assert.equal(shouldYield(text), false, text);
  }
});

test('active Tasks without the capture command and inactive Tasks do not suppress Kanban', () => {
  assert.equal(shouldYield('@/task', { enabled: true, registered: false }), false);
  assert.equal(shouldYield('@/task', { enabled: false, registered: true }), false);
  assert.equal(shouldYield('@/task', { enabled: true, registered: true, registeredId: 'obsidian-tasks-plugin:other' }), false);
  assert.equal(shouldYieldToTasksCapture({ plugins: { plugins: { 'obsidian-tasks-plugin': {} } } }, { getLine: () => '@/task' }, { line: 0, ch: 6 }), false);
});

test('registered command map is accepted and invalid editor positions fail closed', () => {
  const app = {
    plugins: { plugins: { 'obsidian-tasks-plugin': {} } },
    commands: { commands: { [commandId]: { id: commandId } } },
  };
  assert.equal(shouldYieldToTasksCapture(app, { getLine: () => '@@/задача' }, { line: 0, ch: 9 }), true);
  assert.equal(shouldYieldToTasksCapture(app, { getLine: () => '@/task' }, { line: 0, ch: 90 }), false);
  assert.equal(shouldYieldToTasksCapture(app, { getLine: () => { throw new Error('editor unavailable'); } }, { line: 0, ch: 6 }), false);
});

test('suggestors keep their existing matchers after an unmatched token', async () => {
  const source = await readFile(path.join(root, 'src/components/Editor/suggest.ts'), 'utf8');
  const dateBody = source.slice(source.indexOf('export class DateSuggest'), source.indexOf('export class TimeSuggest'));
  const timeBody = source.slice(source.indexOf('export class TimeSuggest'));
  assert.ok(dateBody.indexOf('shouldYieldToTasksCapture') < dateBody.indexOf('matchDateTrigger'));
  assert.ok(timeBody.indexOf('shouldYieldToTasksCapture') < timeBody.indexOf('matchTimeTrigger'));
  assert.ok(dateBody.includes('matchDateTrigger(dateTrigger, editor, cursor)'));
  assert.ok(timeBody.includes('matchTimeTrigger(timeTrigger, editor, cursor)'));
});

test('light card-title tags use a scoped dark fallback and preserve explicit custom colors', async () => {
  const source = await readFile(path.join(root, 'src/styles.less'), 'utf8');
  const selector = "body.theme-light .kanban-plugin__item-title a.tag:not([style*='--tag-color']) {";
  const start = source.indexOf(selector);
  assert.notEqual(start, -1, 'expected scoped light-theme title-tag selector');
  const end = source.indexOf('}', start);
  const rule = source.slice(start, end + 1);
  assert.match(rule, /color:\s*#6841c1;/i);
  assert.match(rule, /color:\s*color-mix\(in srgb,\s*var\(--tag-color,[^)]+\)\s*72%,\s*var\(--text-normal,[^)]+\)\);/i);
  assert.doesNotMatch(rule, /!important/i, 'inline user colors must keep precedence');
  const luminance = (hex) => {
    const channels = hex.match(/[0-9a-f]{2}/gi).map((part) => parseInt(part, 16) / 255);
    const linear = channels.map((c) => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
    return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
  };
  const foreground = luminance('6841c1');
  for (const backgroundHex of ['ffffff', 'f6f6f6']) {
    const background = luminance(backgroundHex);
    const ratio = (Math.max(foreground, background) + 0.05) / (Math.min(foreground, background) + 0.05);
    assert.ok(ratio >= 4.5, 'contrast against #' + backgroundHex + ' was ' + ratio.toFixed(2));
  }
});
