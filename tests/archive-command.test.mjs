import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const testsDir = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(testsDir, '..');
const repoRequire = createRequire(path.join(root, 'package.json'));
const ts = repoRequire('typescript');
const sourcePath = path.join(root, 'src/StateManager.ts');
const source = fs.readFileSync(sourcePath, 'utf8');
const ast = ts.createSourceFile(sourcePath, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
const stateManager = ast.statements.find(node => ts.isClassDeclaration(node) && node.name?.text === 'StateManager');
const method = stateManager?.members.find(node => ts.isMethodDeclaration(node) && node.name?.getText(ast) === 'archiveCompletedCards');
assert.ok(method, 'production archiveCompletedCards() exists');

const compiled = await repoRequire('esbuild').build({
  stdin: {
    contents: `import update from 'immutability-helper';
import { appendAndLimitArchive } from './src/helpers/archiveLimit';
const isTaskCheckCharDone=(value,targetApp)=>['x','X',targetApp?.doneSymbol].includes(value||' ');
const moment=()=>({format:()=> '2026-11-29'});
class ProbeManager{constructor(state,settings,app={}){this.state=state;this.settings=settings;this.app=app;this.saved=[];this.parser={updateItemContent:(item,titleRaw)=>({...item,data:{...item.data,titleRaw}})}}
getSetting(key){return this.settings[key]}
setState(state,shouldSave,label){this.state=state;this.saved.push({shouldSave,label})}
setError(error){throw error}
${method.getText(ast)}
}
export { ProbeManager };`,
    resolveDir: root,
    sourcefile: 'archive-command-test.ts',
    loader: 'ts',
  },
  bundle: true,
  write: false,
  format: 'esm',
  platform: 'node',
  target: 'node20',
  logLevel: 'silent',
  nodePaths: [path.join(root, 'node_modules')],
  tsconfig: path.join(root, 'tsconfig.json'),
});
const { ProbeManager } = await import('data:text/javascript;base64,' + Buffer.from(compiled.outputFiles[0].text).toString('base64'));

const card = (id, checkChar = ' ', checked = false) => ({ id, data: { titleRaw: id, checkChar, checked } });
const lane = (id, children, shouldMarkItemsComplete = false) => ({ id, data: { shouldMarkItemsComplete }, children });
const board = (archive, children) => ({ id: 'synthetic.md', children, data: { archive, settings: {} } });
const settings = (limit, withDate = false) => ({
  'max-archive-size': limit,
  'archive-with-date': withDate,
  'archive-date-separator': '—',
  'archive-date-format': 'YYYY-MM-DD',
  'append-archive-date': false,
});

test('archive command applies positive cap, preserves batch order, and performs one saved change', () => {
  const manager = new ProbeManager(board(
    [card('old-1'), card('old-2')],
    [lane('one', [card('done-1', 'x', true), card('open')]), lane('two', [card('done-2', 'X', true)])],
  ), settings(2));

  manager.archiveCompletedCards();

  assert.deepEqual(manager.state.data.archive.map(item => item.id), ['done-1', 'done-2']);
  assert.deepEqual(manager.state.children.flatMap(group => group.children.map(item => item.id)), ['open']);
  assert.deepEqual(manager.saved, [{ shouldSave: true, label: 'Архив завершённых карточек' }]);
});

test('archive limit zero applies to newly archived cards', () => {
  const manager = new ProbeManager(board(
    [card('old-1')],
    [lane('one', [card('done', 'x', true), card('open')])],
  ), settings(0));

  manager.archiveCompletedCards();

  assert.deepEqual(manager.state.data.archive, []);
  assert.deepEqual(manager.state.children.flatMap(group => group.children.map(item => item.id)), ['open']);
  assert.equal(manager.saved.length, 1);
});

test('archive limit -1 retains existing and incoming cards in source order', () => {
  const manager = new ProbeManager(board(
    [card('old-1'), card('old-2')],
    [lane('one', [card('done-1', 'x', true), card('done-2', 'X', true)])],
  ), settings(-1));

  manager.archiveCompletedCards();

  assert.deepEqual(manager.state.data.archive.map(item => item.id), ['old-1', 'old-2', 'done-1', 'done-2']);
});

test('archive command with no completed cards does not trim an existing archive', () => {
  const manager = new ProbeManager(board(
    [card('old-1'), card('old-2')],
    [lane('one', [card('open')])],
  ), settings(0));

  manager.archiveCompletedCards();

  assert.deepEqual(manager.state.data.archive.map(item => item.id), ['old-1', 'old-2']);
  assert.deepEqual(manager.saved, []);
});

test('archive-with-date is synchronous and still commits one undoable state change', () => {
  const manager = new ProbeManager(board(
    [],
    [lane('one', [card('done', 'x', true)])],
  ), settings(-1, true));

  const result = manager.archiveCompletedCards();

  assert.equal(result, undefined, 'the production method has no asynchronous gap');
  assert.equal(manager.state.data.archive[0].data.titleRaw, '2026-11-29 — done');
  assert.deepEqual(manager.saved, [{ shouldSave: true, label: 'Архив завершённых карточек' }]);
});
