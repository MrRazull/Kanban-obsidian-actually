import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import { buildSettingsPatch, decideSettingsWrite, locateSettingsBlock } from './.build/settingsBlock.js';

// Exercise the actual StateManager with an in-memory vault. Only Obsidian,
// parsing and UI services are substituted; persistence and history are real.
const stubs = {
  obsidian: `export class Notice { constructor(message) { globalThis.__w2Notices.push(message); } }
    export const moment = () => ({format: () => '2026-11-17'});`,
  './components/helpers': `export const getDefaultDateFormat=()=> 'YYYY-MM-DD'; export const getDefaultTimeFormat=()=> 'HH:mm';`,
  './parsers/List': `export class ListFormat { constructor(sm) { this.sm=sm; } reparseBoard() { return this.sm.state; } }`,
  './parsers/common': `export const frontmatterKey='kanban-plugin'; export const shouldRefreshBoard=()=> false;`,
  './parsers/helpers/inlineMetadata': `export const isTaskCheckCharDone=(c)=> c==='x';`,
  './settingHelpers': `export const defaultDateTrigger='@', defaultTimeTrigger='@@', defaultMetadataPosition='bottom';`,
  './lang/helpers': `export const t=(s)=> s;`,
};
const bundled = await build({
  entryPoints: ['src/StateManager.ts'], bundle: true, write: false,
  format: 'esm', platform: 'node', logLevel: 'silent',
  plugins: [{ name: 'test-services', setup(b) {
    b.onResolve({ filter: /.*/ }, args => {
      if (args.path in stubs && (args.path === 'obsidian' || args.importer.endsWith('StateManager.ts')))
        return { path: args.path, namespace: 'services' };
    });
    b.onLoad({ filter: /.*/, namespace: 'services' }, args => ({ contents: stubs[args.path], loader: 'js' }));
  }}],
});
const { StateManager } = await import('data:text/javascript;base64,' + Buffer.from(bundled.outputFiles[0].text).toString('base64'));
StateManager.prototype.registerView = async function(view) { this.viewSet.add(view); };

const text = (settings = {}, marker = 'kanban:settings') =>
  `---\nkanban-plugin: board\n---\n\n## Work\n\n- [ ] Keep this text\n\n%% ${marker}\n\`\`\`\n${JSON.stringify(settings)}\n\`\`\`\n%%\n`;

function harness(initial = text({}), options = {}) {
  globalThis.__w2Notices = [];
  let disk = options.disk ?? initial;
  let processCalls = 0, writes = 0, fullWrites = 0;
  const file = { path: 'synthetic.md' };
  const vault = {
    read: async () => disk,
    cachedRead: async () => disk,
    process: async (_file, fn) => {
      processCalls++;
      await options.beforeProcess?.(disk, processCalls, next => { disk = next; });
      if (options.fail) throw new Error('simulated disk failure');
      const next = fn(disk);
      if (next !== disk) writes++;
      disk = next;
      return disk;
    },
    modify: async (_file, next) => { writes++; disk = next; },
  };
  const view = {
    file, data: initial, initHeaderButtons() {}, validatePreviewCache() {},
    populateViewState(settings) { this.viewSettings = settings; },
    requestSaveToDisk(next) { fullWrites++; disk = next; },
  };
  const sm = new StateManager({ vault }, view, initial, () => {}, () => ({}));
  const parsed = locateSettingsBlock(initial);
  sm.state = { id: file.path, children: [], data: {
    settings: parsed.ok ? parsed.settings : {}, archive: [], frontmatter: {}, errors: [],
  }};
  sm.compileSettings = () => {};
  sm.parser.boardToMd = () => { fullWrites++; return 'LOSSY FULL SERIALIZATION'; };
  const boardItems = board => board.children.flatMap(lane => lane.children);
  const boardItemLine = item => `- [${item.data.checkChar ?? ' '}] ${item.data.titleRaw}`;
  const parseItems = content => [...content.matchAll(/^- \[([ x])\] ([^\r\n]+)$/gm)].map((match, index) => ({
    id: `item-${index}-${match[2]}`,
    data: { titleRaw: match[2], checkChar: match[1] },
  }));
  sm.getParsedBoard = content => {
    const settings = locateSettingsBlock(content);
    return { ...sm.state,
      children: [{ id: 'test-lane', children: parseItems(content) }],
      data: { ...sm.state.data, settings: settings.ok ? settings.settings : {} },
    };
  };
  sm.state = sm.getParsedBoard(initial);
  sm.parser.applyBoardChange = (current, baseBoard, desiredBoard) => {
    const settingsWrite = decideSettingsWrite(
      current,
      buildSettingsPatch(baseBoard.data.settings, desiredBoard.data.settings)
    );
    if (settingsWrite.action === 'refuse') return { ok: false, reason: settingsWrite.reason };
    let next = settingsWrite.action === 'write' ? settingsWrite.text : current;
    const baseItems = boardItems(baseBoard);
    const desiredItems = boardItems(desiredBoard);
    const baseLines = baseItems.map(boardItemLine);
    const desiredLines = desiredItems.map(boardItemLine);

    for (const removed of baseLines.filter(line => !desiredLines.includes(line))) {
      const index = next.indexOf(removed);
      if (index === -1) return { ok: false, reason: `Missing source line: ${removed}` };
      next = next.slice(0, index) + next.slice(index + removed.length);
    }
    for (const added of desiredLines.filter(line => !baseLines.includes(line))) {
      if (next.includes(added)) continue;
      const marker = next.search(/%% kanban:[ \t]*settings\b/);
      const insertAt = marker === -1 ? next.length : marker;
      const before = next.slice(0, insertAt).replace(/\s*$/, '');
      const after = next.slice(insertAt);
      next = `${before}\n\n${added}\n\n${after}`;
    }
    return { ok: true, text: next, changed: next !== current };
  };
  return {
    sm, view, disk: () => disk,
    replaceDisk: next => { disk = next; },
    counters: () => ({ processCalls, writes, fullWrites }),
  };
}

test('legacy spaced settings marker is patched once without discarding existing settings', () => {
  const input = text({ existing: 1 }, 'kanban: settings');
  const decision = decideSettingsWrite(input, { added: true });
  assert.equal(decision.action, 'write');
  assert.equal((decision.text.match(/%% kanban:/g) ?? []).length, 1);
  assert.match(decision.text, /"existing":1,"added":true/);
  assert.match(decision.text, /%% kanban: settings/);
});

test('a non-tail legacy block is refused, never duplicated', () => {
  assert.equal(decideSettingsWrite(text({}, 'kanban: settings') + '\n## Related\n', { x: 1 }).action, 'refuse');
});

test('unset and empty patches do not create a settings block', () => {
  assert.equal(decideSettingsWrite('## Work\n', {}).action, 'noop');
  assert.equal(decideSettingsWrite('## Work\n', { unused: undefined }).action, 'noop');
});

test('settings update merges against the text passed by vault.process, not stale view.data', async () => {
  const fresh = text({ external: true }).replace('Keep this text', 'Externally edited text');
  const h = harness(text({}), { disk: fresh });
  assert.equal(await h.sm.updateViewSettings({ local: true }), true);
  assert.match(h.disk(), /Externally edited text/);
  assert.deepEqual(locateSettingsBlock(h.disk()).settings, { external: true, local: true });
  assert.deepEqual(h.sm.state.data.settings, { external: true, local: true });
  assert.equal(h.counters().fullWrites, 0);
});

test('two concurrent patches preserve both keys and do not overwrite each other', async () => {
  const h = harness();
  await Promise.all([h.sm.updateViewSettings({ a: 1 }), h.sm.updateViewSettings({ b: 2 })]);
  assert.deepEqual(locateSettingsBlock(h.disk()).settings, { a: 1, b: 2 });
  assert.deepEqual(h.sm.state.data.settings, { a: 1, b: 2 });
});

test('disk failure reports failure, preserves state, and never falls back to boardToMd', async () => {
  const h = harness(text({ before: true }), { fail: true });
  assert.equal(await h.sm.updateViewSettings({ after: true }), false);
  assert.deepEqual(h.sm.state.data.settings, { before: true });
  assert.equal(h.counters().fullWrites, 0);
  assert.ok(globalThis.__w2Notices.length > 0);
});

test('refused setState settings change leaves both in-memory state and file unchanged', async () => {
  const original = text({ before: true }) + '\n## Related\n';
  const h = harness(original);
  const before = h.sm.state;
  h.sm.setState({ ...before, data: { ...before.data, settings: { ...before.data.settings, after: true } } });
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.deepEqual(h.sm.state.data.settings, before.data.settings);
  assert.equal(h.disk(), original);
});

test('noop makes no process call and successful targeted writes participate in undo history', async () => {
  const h = harness(text({ value: 1 }));
  assert.equal(await h.sm.updateViewSettings({ value: 1 }), false);
  assert.equal(h.counters().processCalls, 0);
  assert.equal(await h.sm.updateViewSettings({ value: 2 }), true);
  assert.equal(h.sm.canUndo(), true);
  const written = h.disk();
  assert.equal(h.sm.handleExternalContent(written), false, 'own write must not invalidate history');
  assert.equal(await h.sm.undoBoardChange(), true);
  assert.equal(h.disk(), text({ value: 1 }));
  assert.equal(await h.sm.redoBoardChange(), true);
  assert.equal(h.disk(), written);
});

test('immediate structural save and settings update share queue order without losing either change', async () => {
  let releaseFirstProcess;
  let firstProcessStarted;
  const firstProcessGate = new Promise(resolve => { releaseFirstProcess = resolve; });
  const firstStarted = new Promise(resolve => { firstProcessStarted = resolve; });
  const h = harness(text({}), {
    beforeProcess: async (_current, call) => {
      if (call === 1) {
        firstProcessStarted();
        await firstProcessGate;
      }
    },
  });
  const base = h.sm.state;
  const desired = {
    ...base,
    children: base.children.map((lane, index) => index === 0
      ? { ...lane, children: [...lane.children, { id: 'pending', data: { titleRaw: 'W2_PENDING_CARD', checkChar: ' ' } }] }
      : lane),
  };

  h.sm.setState(desired);
  assert.equal(h.sm.state.children[0].children.some(item => item.data.titleRaw === 'W2_PENDING_CARD'), true,
    'the optimistic model should reflect the pending card immediately');
  assert.equal(h.view.data.includes('W2_PENDING_CARD'), false,
    'the TextFileView snapshot advances only after the transaction commits');

  const settingsWrite = h.sm.updateViewSettings({ 'lane-overdue-counter': true });
  await firstStarted;
  assert.equal(h.counters().processCalls, 1, 'settings must wait behind the structural transaction');
  releaseFirstProcess();

  assert.equal(await settingsWrite, true);
  await h.sm.flushPendingWrites();
  assert.match(h.disk(), /W2_PENDING_CARD/);
  assert.deepEqual(locateSettingsBlock(h.disk()).settings, { 'lane-overdue-counter': true });
  assert.equal(h.view.data, h.disk());
  assert.equal(h.counters().processCalls, 2);
  assert.equal(h.counters().fullWrites, 0);
});

test('structural transaction rebases on the latest text and keeps external prose', async () => {
  const original = text({ before: true });
  const external = original.replace('Keep this text', 'Keep this text\n\nExternal prose to preserve');
  const h = harness(original, {
    beforeProcess: async (_current, call, replaceDisk) => {
      if (call === 1) replaceDisk(external);
    },
  });
  const base = h.sm.state;
  h.sm.setState({
    ...base,
    children: base.children.map((lane, index) => index === 0
      ? { ...lane, children: [...lane.children, { id: 'pending', data: { titleRaw: 'W2_PENDING_CARD', checkChar: ' ' } }] }
      : lane),
  });

  await h.sm.flushPendingWrites();
  assert.match(h.disk(), /External prose to preserve/);
  assert.match(h.disk(), /W2_PENDING_CARD/);
  assert.deepEqual(locateSettingsBlock(h.disk()).settings, { before: true });
  assert.equal(h.view.data, h.disk());
  assert.equal(h.sm.historySize(), 1);
});

test('failed structural write reconciles optimistic state and commits no history entry', async () => {
  const original = text({ before: true });
  const external = original.replace('Keep this text', 'External edit made during the failed save');
  const h = harness(original, {
    fail: true,
    beforeProcess: async (_current, call, replaceDisk) => {
      if (call === 1) replaceDisk(external);
    },
  });
  const base = h.sm.state;
  h.sm.setState({
    ...base,
    children: base.children.map((lane, index) => index === 0
      ? { ...lane, children: [...lane.children, { id: 'pending', data: { titleRaw: 'W2_PENDING_CARD', checkChar: ' ' } }] }
      : lane),
  });
  assert.equal(h.sm.state.children[0].children.some(item => item.data.titleRaw === 'W2_PENDING_CARD'), true);

  await h.sm.flushPendingWrites();
  assert.equal(h.disk(), external);
  assert.match(h.view.data, /External edit made during the failed save/);
  assert.equal(h.view.data.includes('W2_PENDING_CARD'), false);
  assert.equal(h.sm.state.children[0].children.some(item => item.data.titleRaw === 'W2_PENDING_CARD'), false);
  assert.equal(h.sm.historySize(), 0);
  assert.equal(h.sm.canUndo(), false);
  assert.ok(globalThis.__w2Notices.length > 0);
});

test('settings no-op and canceled process writes attribute external text before reconciling', async () => {
  let nextProcessText;
  const h = harness(text({ value: 0 }), {
    beforeProcess: async (_current, _call, replaceDisk) => {
      if (nextProcessText !== undefined) {
        replaceDisk(nextProcessText);
        nextProcessText = undefined;
      }
    },
  });

  assert.equal(await h.sm.updateViewSettings({ value: 1 }), true);
  assert.equal(h.sm.historySize(), 1);

  const preflightExternal = text({ value: 1 }).replace('Keep this text', 'External preflight edit');
  h.replaceDisk(preflightExternal);
  assert.equal(await h.sm.updateViewSettings({ value: 1 }), false,
    'a preflight no-op should not perform a disk write');
  assert.equal(h.sm.historySize(), 0, 'the no-op must still invalidate stale history');
  assert.equal(h.view.data, preflightExternal);

  assert.equal(await h.sm.updateViewSettings({ value: 2 }), true);
  assert.equal(h.sm.historySize(), 1);
  const racedNoop = text({ value: 3 }).replace('Keep this text', 'External edit during process');
  nextProcessText = racedNoop;
  assert.equal(await h.sm.updateViewSettings({ value: 3 }), false,
    'a process-time no-op should abort without a write');
  assert.equal(h.sm.historySize(), 0, 'the canceled no-op must invalidate stale history');
  assert.equal(h.view.data, racedNoop);
  assert.deepEqual(h.sm.state.data.settings, { value: 3 });

  assert.equal(await h.sm.updateViewSettings({ value: 4 }), true);
  assert.equal(h.sm.historySize(), 1);
  const racedRefusal = text({ value: 4 }) + '\n## External section\n';
  nextProcessText = racedRefusal;
  assert.equal(await h.sm.updateViewSettings({ value: 5 }), false,
    'a process-time refusal must leave the external document untouched');
  assert.equal(h.disk(), racedRefusal);
  assert.equal(h.view.data, racedRefusal);
  assert.equal(h.sm.historySize(), 0, 'the canceled refusal must invalidate stale history');
});

test('targeted-settings-disabled update awaits the shared transaction and propagates failure', async () => {
  let releaseFirstProcess;
  let firstProcessStarted;
  const firstProcessGate = new Promise(resolve => { releaseFirstProcess = resolve; });
  const firstStarted = new Promise(resolve => { firstProcessStarted = resolve; });
  const initial = text({ 'targeted-settings-write': false });
  const h = harness(initial, {
    beforeProcess: async (_current, call) => {
      if (call === 1) {
        firstProcessStarted();
        await firstProcessGate;
      }
    },
  });
  let settled = false;
  const pending = h.sm.updateViewSettings({ legacy: true }).then(result => {
    settled = true;
    return result;
  });

  await firstStarted;
  assert.equal(settled, false, 'the API must wait for the transaction it queued');
  assert.equal(h.disk(), initial);
  releaseFirstProcess();
  assert.equal(await pending, true);
  await h.sm.flushPendingWrites();
  assert.deepEqual(locateSettingsBlock(h.disk()).settings, {
    'targeted-settings-write': false,
    legacy: true,
  });
  assert.equal(h.counters().processCalls, 1, 'the fallback should not enqueue a nested write');
  assert.equal(h.counters().fullWrites, 0);

  const failed = harness(initial, { fail: true });
  assert.equal(await failed.sm.updateViewSettings({ legacy: true }), false,
    'the fallback must report the actual transaction failure');
  assert.equal(failed.disk(), initial);
});
