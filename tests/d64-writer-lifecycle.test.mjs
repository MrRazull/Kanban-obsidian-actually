import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';

// Keep StateManager, its queue, and persistence/history real. Substitute only
// Obsidian/UI services and the parser boundary so tests remain headless.
const stubs = {
  obsidian: `export class Notice { constructor(message) { globalThis.__d64Notices.push(message); } }
    export const moment = () => ({format: () => '2026-11-18'});`,
  'preact/compat': `export const useEffect=()=>{}, useState=()=>[];`,
  './components/helpers': `export const getDefaultDateFormat=()=> 'YYYY-MM-DD'; export const getDefaultTimeFormat=()=> 'HH:mm';`,
  './components/types': `export const BoardTemplate={id:'',children:[],data:{settings:{},frontmatter:{},archive:[],errors:[]}};`,
  './parsers/List': `export class ListFormat {
    constructor(stateManager) { this.stateManager=stateManager; }
    mdToBoard(markdown) { return globalThis.__d64ParseBoard(this.stateManager, markdown); }
    applyBoardChange(current, base, desired) { return globalThis.__d64ApplyBoardChange(current, base, desired); }
    reparseBoard() { return this.stateManager.state; }
  }`,
  './parsers/common': `export const frontmatterKey='kanban-plugin'; export const shouldRefreshBoard=()=>false;`,
  './parsers/helpers/inlineMetadata': `export const isTaskCheckCharDone=(c)=>c==='x';`,
  './settingHelpers': `export const defaultDateTrigger='@', defaultTimeTrigger='@@', defaultMetadataPosition='bottom';`,
  './lang/helpers': `export const t=(s)=>s;`,
  './features/cardTemplates': `export const withCreationDate=(content)=>content;`,
};

const bundled = await build({
  entryPoints: ['src/StateManager.ts'], bundle: true, write: false,
  format: 'esm', platform: 'node', target: 'node20', logLevel: 'silent',
  plugins: [{ name: 'd64-headless-services', setup(build) {
    build.onResolve({ filter: /.*/ }, args => {
      if (args.path in stubs && (args.path === 'obsidian' || args.importer.endsWith('StateManager.ts'))) {
        return { path: args.path, namespace: 'd64-services' };
      }
    });
    build.onLoad({ filter: /.*/, namespace: 'd64-services' }, args => ({ contents: stubs[args.path], loader: 'js' }));
  }}],
});
const { StateManager } = await import('data:text/javascript;base64,' + Buffer.from(bundled.outputFiles[0].text).toString('base64'));

function settingsFrom(markdown) {
  const match = /%% kanban:[ \t]*settings\b\s*\r?\n```[^\r\n]*\r?\n([\s\S]*?)\r?\n```[ \t]*\r?\n%%/.exec(markdown);
  return match ? JSON.parse(match[1]) : {};
}

function parseBoard(stateManager, markdown) {
  globalThis.__d64ParsedMarkdown = markdown;
  const frontmatterBlock = /^---\r?\n([\s\S]*?)\r?\n---/m.exec(markdown)?.[1] ?? '';
  const frontmatter = {};
  for (const line of frontmatterBlock.split(/\r?\n/)) {
    const entry = /^([^:#]+):[ \t]*(.*)$/.exec(line);
    if (entry) frontmatter[entry[1].trim()] = entry[2].trim();
  }
  const title = /^##[ \t]+(.+?)\s*$/m.exec(markdown)?.[1] ?? 'Work';
  const children = [...markdown.matchAll(/^- \[([ x])\] ([^\r\n]+)$/gm)].map((match, index) => ({
    id: `card-${index}-${match[2]}`,
    children: [],
    data: { titleRaw: match[2], checkChar: match[1] },
  }));
  return {
    id: stateManager.file.path,
    children: [{ id: 'lane-work', children, data: { title, maxItems: 0, shouldMarkItemsComplete: false } }],
    data: {
      settings: settingsFrom(markdown), frontmatter, archive: [], errors: [], isSearching: false,
    },
  };
}

function boardItems(board) {
  return board.children.flatMap(lane => lane.children);
}

function cardLine(item) {
  return `- [${item.data.checkChar ?? ' '}] ${item.data.titleRaw}`;
}

function applyBoardChange(current, base, desired) {
  let next = current;
  const baseLines = boardItems(base).map(cardLine);
  const desiredLines = boardItems(desired).map(cardLine);

  for (const removed of baseLines.filter(line => !desiredLines.includes(line))) {
    const index = next.indexOf(removed);
    if (index < 0) return { ok: false, reason: `Missing source line: ${removed}` };
    next = next.slice(0, index) + next.slice(index + removed.length);
  }
  for (const added of desiredLines.filter(line => !baseLines.includes(line))) {
    if (next.includes(added)) continue;
    const marker = next.search(/%% kanban:[ \t]*settings\b/);
    const insertAt = marker < 0 ? next.length : marker;
    const before = next.slice(0, insertAt).replace(/\s*$/, '');
    const after = next.slice(insertAt);
    next = `${before}\n\n${added}\n\n${after}`;
  }
  return { ok: true, text: next, changed: next !== current };
}

globalThis.__d64ParseBoard = parseBoard;
globalThis.__d64ApplyBoardChange = applyBoardChange;
globalThis.__d64Notices = [];
const previousActiveWindow = globalThis.activeWindow;
globalThis.activeWindow = { setTimeout: (callback, delay) => setTimeout(callback, delay) };
test.after(() => {
  if (previousActiveWindow === undefined) delete globalThis.activeWindow;
  else globalThis.activeWindow = previousActiveWindow;
  delete globalThis.__d64ParseBoard;
  delete globalThis.__d64ApplyBoardChange;
  delete globalThis.__d64ParsedMarkdown;
  delete globalThis.__d64Notices;
});

const text = (titles = ['Seed'], settings = {}) =>
  `---\nkanban-plugin: board\n---\n\n## Work\n\n${titles.map(title => `- [ ] ${title}`).join('\n')}\n\n%% kanban:settings\n\`\`\`\n${JSON.stringify(settings)}\n\`\`\`\n%%\n`;

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

function harness(initial = text(), options = {}) {
  let disk = options.disk ?? initial;
  let processCalls = 0, writes = 0, readCalls = 0;
  const file = { path: 'Boards/work.md' };
  let currentFile = file;
  const vault = {
    read: async () => { readCalls++; return disk; },
    cachedRead: async () => { readCalls++; return disk; },
    getAbstractFileByPath: path => path === file.path ? currentFile : null,
    process: async (_file, transform) => {
      processCalls++;
      const call = processCalls;
      await options.beforeProcess?.(disk, call, next => { disk = next; });
      const next = transform(disk);
      if (next !== disk) writes++;
      disk = next;
      return disk;
    },
    modify: async (_file, next) => { writes++; disk = next; },
  };
  const app = { vault };
  const manager = (view = null, source = initial, exactFile = file) => {
    const stateManager = new StateManager(app, view, source, () => {}, () => ({}), exactFile);
    stateManager.compileSettings = () => {};
    return stateManager;
  };
  return {
    app, file, vault, manager,
    disk: () => disk,
    replaceDisk: next => { disk = next; },
    replaceFile: next => { currentFile = next; },
    counters: () => ({ processCalls, writes, readCalls }),
  };
}

function view(file, data = '') {
  return {
    file, data,
    initHeaderButtons() {},
    validatePreviewCache() {},
    populateViewState(settings) { this.viewSettings = settings; },
    async prerender(board) { this.renderedBoard = board; },
  };
}

function addNextCounter(board) {
  const lane = board.children[0];
  const next = lane.children.length + 1;
  return {
    ...board,
    children: board.children.map((item, index) => index === 0
      ? { ...item, children: [...item.children, { id: `counter-${next}`, children: [], data: { titleRaw: `Counter ${next}`, checkChar: ' ' } }] }
      : item),
  };
}

test('two explicit transactions with the same label keep separate undo boundaries', async () => {
  const h = harness(text(['Seed']));
  const sm = h.manager();
  assert.deepEqual(await Promise.all([
    sm.transact(addNextCounter, 'Capture'),
    sm.transact(addNextCounter, 'Capture'),
  ]), [true, true]);
  assert.equal(sm.historySize(), 2);
  assert.equal(await sm.undoBoardChange(), true);
  assert.match(h.disk(), /Counter 2/);
  assert.doesNotMatch(h.disk(), /Counter 3/);
  assert.equal(await sm.redoBoardChange(), true);
  assert.match(h.disk(), /Counter 3/);
});

test('manager copies on the same vault/file serialize transactions against the latest board', async () => {
  const enteredFirstProcess = deferred(), releaseFirstProcess = deferred();
  const h = harness(text(['Seed']), {
    beforeProcess: async (_current, call) => {
      if (call === 1) { enteredFirstProcess.resolve(); await releaseFirstProcess.promise; }
    },
  });
  const first = h.manager(view(h.file));
  const second = h.manager(view(h.file));
  await Promise.all([first.ready, second.ready]);

  const firstWrite = first.transact(addNextCounter, 'first counter');
  await enteredFirstProcess.promise;
  let secondMutatorCalled = false;
  const secondWrite = second.transact(board => { secondMutatorCalled = true; return addNextCounter(board); }, 'second counter');
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(secondMutatorCalled, false, 'the second manager must wait on the shared per-file queue');
  assert.equal(h.counters().processCalls, 1);

  releaseFirstProcess.resolve();
  assert.equal(await firstWrite, true);
  assert.equal(await secondWrite, true);
  await Promise.all([first.flushPendingWrites(), second.flushPendingWrites()]);
  assert.match(h.disk(), /Counter 2/);
  assert.match(h.disk(), /Counter 3/);
  assert.deepEqual(boardItems(parseBoard(first, h.disk())).map(item => item.data.titleRaw), ['Seed', 'Counter 2', 'Counter 3']);
  assert.equal(h.counters().writes, 2);
});

test('retire drains an accepted write and rejects later structural, settings, and undo requests', async () => {
  const enteredPendingProcess = deferred(), releasePendingProcess = deferred();
  const h = harness(text(['Seed']), {
    beforeProcess: async (_current, call) => {
      if (call === 2) { enteredPendingProcess.resolve(); await releasePendingProcess.promise; }
    },
  });
  const sm = h.manager(view(h.file));
  await sm.ready;
  assert.equal(await sm.transact(addNextCounter, 'history seed'), true);
  assert.equal(sm.canUndo(), true);
  const writesBeforeRetire = h.counters().writes;

  const accepted = sm.transact(addNextCounter, 'accepted before retire');
  await enteredPendingProcess.promise;
  sm.retire();

  await assert.rejects(sm.transact(addNextCounter, 'late structural write'));
  assert.equal(await sm.updateViewSettings({ afterRetire: true }), false);
  assert.equal(await sm.undoBoardChange(), false);
  assert.equal(h.counters().writes, writesBeforeRetire, 'rejected requests must not write while the accepted one is pending');

  releasePendingProcess.resolve();
  assert.equal(await accepted, true, 'retirement must let the already accepted transaction drain');
  await sm.flushPendingWrites();
  assert.match(h.disk(), /Counter 3/);
  assert.equal(h.counters().writes, writesBeforeRetire + 1);
  assert.deepEqual(await sm.updateViewSettings({ afterRetire: true }), false);
  assert.equal(await sm.undoBoardChange(), false);
  assert.equal(h.counters().writes, writesBeforeRetire + 1, 'later requests remain rejected after drain');
});

test('a manager holding a deleted file object cannot write through its replacement', async () => {
  const h = harness(text(['Seed']));
  const stale = h.manager(null, h.disk(), h.file);
  const replacement = { path: h.file.path };
  h.replaceFile(replacement);

  await assert.rejects(stale.transact(addNextCounter));
  assert.equal(h.disk(), text(['Seed']));
  assert.deepEqual(h.counters(), { processCalls: 0, writes: 0, readCalls: 0 });
});

test('first reopened view waits for pending writes and renders fresh disk content', async () => {
  const enteredProcess = deferred(), releaseProcess = deferred();
  const initial = text(['Seed']);
  const h = harness(initial, {
    beforeProcess: async (current, call) => {
      if (call === 1) { enteredProcess.resolve(); await releaseProcess.promise; }
    },
  });
  const firstView = view(h.file, initial);
  const sm = h.manager(firstView, initial);
  await sm.ready;
  sm.unregisterView(firstView);

  const external = initial.replace('Seed', 'External edit');
  h.replaceDisk(external);
  const accepted = sm.transact(addNextCounter, 'headless transaction');
  await enteredProcess.promise;

  const reopened = view(h.file, initial);
  let registrationDone = false;
  const registration = sm.registerView(reopened, initial, false).then(() => { registrationDone = true; });
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(registrationDone, false, 'first reopened view waits for the queued transaction to settle');
  assert.equal(h.counters().readCalls, 1, 'it must not read before the accepted writer finishes');

  releaseProcess.resolve();
  assert.equal(await accepted, true);
  await registration;
  assert.equal(globalThis.__d64ParsedMarkdown, h.disk(), 'registration must parse the fresh text read after the queue drains');
  assert.deepEqual(boardItems(reopened.renderedBoard).map(item => item.data.titleRaw), ['External edit', 'Counter 2']);
  assert.deepEqual(boardItems(sm.state).map(item => item.data.titleRaw), ['External edit', 'Counter 2']);
  assert.equal(h.counters().readCalls, 2, 'reopen performs a fresh read after the queue drains');
});
