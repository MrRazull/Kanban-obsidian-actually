import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';

// Bundle the real lifecycle methods while keeping Obsidian and UI services headless.
const stubs = {
  'eventemitter3': `export default class EventEmitter {
    listeners = new Map();
    on(name, listener) { const listeners = this.listeners.get(name) ?? []; listeners.push(listener); this.listeners.set(name, listeners); return this; }
    once(name, listener) { const wrapped = (...args) => { this.listeners.set(name, (this.listeners.get(name) ?? []).filter(item => item !== wrapped)); listener(...args); }; return this.on(name, wrapped); }
    emit(name, ...args) { for (const listener of [...(this.listeners.get(name) ?? [])]) listener(...args); }
    removeAllListeners() { this.listeners.clear(); }
  }`,
  'immutability-helper': `export default function update(value) { return value; }`,
  './helpers/settingsBlock': `export const buildSettingsPatch = () => ({});`,
  'obsidian': `export class TextFileView {
    constructor(leaf) { this.leaf = leaf; this.app = leaf.app; this.file = null; this.data = ''; this.baseLoadCalls = 0; this.sameFileLoadSkips = 0; }
    async loadFile(file) {
      this.baseLoadCalls++;
      if (this.file === file) { this.sameFileLoadSkips++; return; }
      this.file = file;
      return this.onLoadFile(file);
    }
    async onLoadFile(file) {
      this.file = file;
      this.data = await this.app.vault.read(file);
      this.setViewData(this.data, false);
    }
    async setState(state, result) {
      this.baseSetState = { state, result };
      if (state.file) {
        const file = this.app.vault.getAbstractFileByPath(state.file);
        if (file) await this.loadFile(file);
      }
    }
    setEphemeralState(state) { this.ephemeralState = state; }
    onload() {}
    onunload() {}
  }
  export class Menu {}
  export class Notice {}
  export class Scope { register() {} }
  export const Platform = { isMobile: false, isPhone: false };
  export const debounce = callback => callback;`,
  './Settings': `export class SettingsModal {}`, 
  './components/Kanban': `export const Kanban = () => null;`,
  './components/MarkdownRenderer/MarkdownRenderer': `export class BasicMarkdownRenderer {}`, 
  './components/helpers': `export const c = value => value;`,
  './dnd/util/getWindow': `export const getParentWindow = () => globalThis;`,
  './helpers': `export const gotoNextDailyNote = () => {}; export const gotoPrevDailyNote = () => {}; export const hasFrontmatterKeyRaw = () => true;`,
  './helpers/cardReveal': `export const parseBlockSubpath = value => typeof value === 'string' && value.startsWith('#^') ? value.slice(2).trim() || null : null;`,
  './helpers/renderMarkdown': `export const bindMarkdownEvents = () => {};`,
  './helpers/util': `export class PromiseQueue { isRunning = false; clear() {} add() {} }`,
  './lang/helpers': `export const t = value => value;`,
  './parsers/common': `export const frontmatterKey = 'kanban-plugin';`,
  'preact/jsx-runtime': `export const Fragment = {}; export const jsx = () => null; export const jsxs = () => null;`,
};

const bundled = await build({
  entryPoints: ['src/KanbanView.tsx'],
  bundle: true,
  write: false,
  format: 'esm',
  platform: 'node',
  target: 'node20',
  jsx: 'automatic',
  jsxImportSource: 'preact',
  logLevel: 'silent',
  plugins: [{
    name: 'kanban-view-lifecycle-headless-services',
    setup(build) {
      build.onResolve({ filter: /.*/ }, args => {
        if (Object.hasOwn(stubs, args.path)) return { path: args.path, namespace: 'kanban-view-lifecycle-services' };
      });
      build.onLoad({ filter: /.*/, namespace: 'kanban-view-lifecycle-services' }, args => ({
        contents: stubs[args.path],
        loader: 'js',
      }));
    },
  }],
});

const { KanbanView } = await import(
  'data:text/javascript;base64,' + Buffer.from(bundled.outputFiles[0].text).toString('base64')
);

function harness() {
  const files = new Map();
  const registrations = new Map();
  const removedViews = [];
  const addedViews = [];
  const app = {
    vault: {
      getAbstractFileByPath: path => files.get(path) ?? null,
      read: async file => file.data,
    },
    workspace: { requestSaveLayout() {} },
  };
  let view;
  const stateManager = {
    getAView: () => view,
    handleExternalContent() {},
  };
  const plugin = {
    manifest: { id: 'obsidian-kanban' },
    stateManagers: new Map(),
    getStateManager: () => stateManager,
    removeView(target) {
      removedViews.push(target);
      registrations.delete(target);
    },
    addView(target) {
      addedViews.push(target);
      registrations.set(target, target.file.path);
    },
  };
  view = new KanbanView({ id: 'leaf-1', app }, plugin);

  const addFile = path => {
    const file = { path, basename: path.split('/').at(-1).replace(/\.md$/, ''), data: `board:${path}` };
    files.set(path, file);
    return file;
  };

  return { addFile, addedViews, plugin, registrations, removedViews, view };
}

test('loading the same file keeps its plugin registration', async () => {
  const h = harness();
  const file = h.addFile('Boards/work.md');

  await h.view.loadFile(file);
  h.removedViews.length = 0;
  const additionsBefore = h.addedViews.length;
  assert.equal(h.registrations.get(h.view), file.path);

  await h.view.loadFile(file);

  assert.equal(h.view.sameFileLoadSkips, 1, 'the base view skips onLoadFile for the same file');
  assert.equal(h.removedViews.length, 0);
  assert.equal(h.registrations.get(h.view), file.path);
  assert.equal(h.addedViews.length, additionsBefore);
});

test('same-file setState preserves table, collapse, and card-filter settings', async () => {
  const h = harness();
  const file = h.addFile('Boards/work.md');
  await h.view.loadFile(file);
  h.removedViews.length = 0;

  const cardFilter = { preset: 'tag', tag: 'docs' };
  h.view.viewSettings = {
    'kanban-plugin': 'table',
    'list-collapse': ['lane-doing'],
    'card-filter': cardFilter,
  };
  h.view._cardFilter = cardFilter;

  await h.view.setState({ file: file.path }, {});

  assert.deepEqual(h.view.viewSettings, {
    'kanban-plugin': 'table',
    'list-collapse': ['lane-doing'],
    'card-filter': cardFilter,
  });
  assert.deepEqual(h.view.getCardFilter(), cardFilter);
  assert.equal(h.view.sameFileLoadSkips, 1);
  assert.equal(h.removedViews.length, 0);
  assert.equal(h.registrations.get(h.view), file.path);
});

test('switching files clears filter and reveal state, then registers the new file', async () => {
  const h = harness();
  const oldFile = h.addFile('Boards/old.md');
  const newFile = h.addFile('Boards/new.md');
  await h.view.loadFile(oldFile);
  h.removedViews.length = 0;

  const oldFilter = { preset: 'status', status: 'open' };
  h.view.viewSettings = { 'kanban-plugin': 'table', 'card-filter': oldFilter };
  h.view._cardFilter = oldFilter;
  assert.equal(h.view.revealCardBlock('old-block'), true);

  await h.view.setState({ file: newFile.path }, {});

  assert.equal(h.view._cardFilter, null);
  assert.equal(h.view.consumePendingBlockReveal(), null);
  assert.deepEqual(h.view.viewSettings, {});
  assert.equal(h.view.file, newFile);
  assert.equal(h.removedViews.length, 1);
  assert.equal(h.removedViews[0], h.view);
  assert.equal(h.registrations.get(h.view), newFile.path);
  assert.equal(h.addedViews.at(-1), h.view);
});

test('setState applies an explicitly supplied kanbanViewState', async () => {
  const h = harness();
  const file = h.addFile('Boards/work.md');
  await h.view.loadFile(file);
  const explicitSettings = {
    'kanban-plugin': 'list',
    'list-collapse': ['lane-backlog'],
    'card-filter': { preset: 'overdue' },
  };

  await h.view.setState({ file: file.path, kanbanViewState: explicitSettings }, {});

  assert.deepEqual(h.view.viewSettings, explicitSettings);
  assert.equal(h.view.getCardFilter().preset, 'overdue');
});
