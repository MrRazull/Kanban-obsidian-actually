import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const built = await build({
  entryPoints: [path.join(root, 'src/features/structurePresets.ts')],
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node20',
  write: false,
  logLevel: 'silent',
});
const moduleUrl = `data:text/javascript;base64,${Buffer.from(built.outputFiles[0].text).toString('base64')}`;
const { BoardStructurePresetStore, BoardStructurePresetDocumentError } = await import(moduleUrl);

const sharedPath = 'Kanban/presets.md';
const firstPreset = { id: 'standard', name: 'Standard', lanes: ['Inbox', 'Done'] };
const secondPreset = { id: 'review', name: 'Review', lanes: ['Todo', 'Review', 'Done'] };

function fence(presets, eol = '\n') {
  const marker = String.fromCharCode(96).repeat(3);
  return `${marker}kanban-presets${eol}${JSON.stringify({ version: 1, presets }, null, 2)}${eol}${marker}${eol}`;
}

function settings(overrides = {}) {
  return {
    'kanban-data-folder': 'Kanban',
    'kanban-presets-by-section': false,
    'kanban-presets-section-map': {},
    ...overrides,
  };
}

class MemoryVault {
  files = new Map();
  folders = new Set();
  writes = 0;
  processCalls = 0;

  getAbstractFileByPath(path) {
    if (this.files.has(path)) return { path, extension: path.split('.').pop() };
    if (this.folders.has(path)) return { path, children: [] };
    return null;
  }

  async read(file) {
    if (!this.files.has(file.path)) throw new Error(`Missing file: ${file.path}`);
    return this.files.get(file.path);
  }

  async create(path, content) {
    if (this.getAbstractFileByPath(path)) throw new Error(`Already exists: ${path}`);
    this.files.set(path, content);
    this.writes += 1;
    return { path, extension: path.split('.').pop() };
  }

  async createFolder(path) {
    if (this.files.has(path)) throw new Error(`File blocks folder: ${path}`);
    this.folders.add(path);
    return { path, children: [] };
  }

  async process(file, update) {
    this.processCalls += 1;
    const current = this.files.get(file.path);
    const next = update(current);
    if (next !== current) {
      this.files.set(file.path, next);
      this.writes += 1;
    }
    return next;
  }
}

function createStore(vault, { effectiveSettings, legacyPresets = [] } = {}) {
  const getEffectiveSettings = effectiveSettings || (() => settings());
  return new BoardStructurePresetStore({
    vault,
    getEffectiveSettings,
    getLegacyPresets: () => legacyPresets,
  });
}

test('default path uses the effective data folder and settings are returned synchronously after load', async () => {
  const vault = new MemoryVault();
  const store = createStore(vault, {
    effectiveSettings: () => settings({ 'kanban-data-folder': 'Boards/Shared' }),
  });
  assert.equal(store.getFilePath(), 'Boards/Shared/presets.md');

  vault.files.set('Boards/Shared/presets.md', fence([firstPreset]));
  await store.load();
  assert.deepEqual(store.getPresets(), [firstPreset]);
  const exposed = store.getPresets();
  exposed[0].lanes.push('mutated outside');
  assert.deepEqual(store.getPresets(), [firstPreset]);
});

test('section map paths are used only when effective per-section presets are enabled', async () => {
  const vault = new MemoryVault();
  const config = settings({
    'kanban-presets-by-section': true,
    'kanban-presets-section-map': { Projects: 'Projects/presets.md' },
  });
  const store = createStore(vault, { effectiveSettings: () => config });
  vault.files.set(sharedPath, fence([firstPreset]));
  vault.files.set('Projects/presets.md', fence([secondPreset]));

  await store.load();
  assert.equal(store.getFilePath('Projects'), 'Projects/presets.md');
  assert.deepEqual(store.getPresets('Projects'), [secondPreset]);
  assert.deepEqual(store.getPresets('Other'), [firstPreset]);

  const disabled = createStore(vault, {
    effectiveSettings: () => settings({ 'kanban-presets-section-map': { Projects: 'Projects/presets.md' } }),
  });
  await disabled.load();
  assert.equal(disabled.getFilePath('Projects'), sharedPath);
  assert.deepEqual(disabled.getPresets('Projects'), [firstPreset]);

  const boardEffective = createStore(vault, {
    effectiveSettings: (section) => settings(section === 'Projects'
      ? { 'kanban-presets-path': 'Projects/board-presets.md' }
      : {}),
  });
  vault.files.set('Projects/board-presets.md', fence([secondPreset]));
  await boardEffective.load('Projects');
  assert.equal(boardEffective.getFilePath('Projects'), 'Projects/board-presets.md');
  assert.deepEqual(boardEffective.getPresets('Projects'), [secondPreset]);
});

test('section maps use the longest ancestor and prefer an exact section match', () => {
  const vault = new MemoryVault();
  const store = createStore(vault, {
    effectiveSettings: () => settings({
      'kanban-presets-by-section': true,
      'kanban-presets-section-map': {
        Work: 'Work/presets.md',
        'Work/Team': 'Work/Team/presets.md',
      },
    }),
  });

  assert.equal(store.getFilePath('Work'), 'Work/presets.md');
  assert.equal(store.getFilePath('Work/Team'), 'Work/Team/presets.md');
  assert.equal(store.getFilePath('Work/Team/Design'), 'Work/Team/presets.md');
  assert.equal(store.getFilePath('Work/Elsewhere'), 'Work/presets.md');
  assert.equal(store.getFilePath('Workspace/Team'), sharedPath);
});

test('save replaces only the fenced JSON body and preserves CRLF Markdown around it', async () => {
  const vault = new MemoryVault();
  const store = createStore(vault);
  const prefix = '# Presets\r\nKeep this paragraph byte for byte.\r\n\r\n';
  const suffix = '\r\n## Other content\r\nDo not change.\r\n';
  vault.files.set(sharedPath, `${prefix}${fence([firstPreset], '\r\n')}${suffix}`);
  await store.load();

  assert.equal(await store.savePresets([secondPreset]), true);
  const updated = vault.files.get(sharedPath);
  assert.ok(updated.startsWith(prefix));
  assert.ok(updated.endsWith(suffix));
  assert.ok(updated.includes(fence([secondPreset], '\r\n')));
  assert.equal(vault.writes, 1);

  const writeCount = vault.writes;
  assert.equal(await store.savePresets([secondPreset]), false);
  assert.equal(vault.writes, writeCount);
  assert.equal(vault.processCalls, 2);
});

test('load does not migrate legacy data automatically; explicit migration writes once and keeps legacy values', async () => {
  const vault = new MemoryVault();
  const legacy = [firstPreset];
  const store = createStore(vault, { legacyPresets: legacy });

  await store.load();
  assert.deepEqual(store.getPresets(), [firstPreset]);
  assert.equal(vault.files.has(sharedPath), false);
  assert.equal(vault.writes, 0);

  assert.equal(await store.migrateLegacy(), true);
  assert.equal(vault.files.get(sharedPath), fence([firstPreset]));
  assert.equal(vault.writes, 1);
  assert.deepEqual(legacy, [firstPreset]);
  assert.equal(await store.migrateLegacy(), false);
  assert.equal(vault.writes, 1);
});

test('explicit migration appends a fence to an existing Markdown file without changing its text', async () => {
  const vault = new MemoryVault();
  const prefix = '# Existing note\nKeep this prose.\n';
  vault.files.set(sharedPath, prefix);
  const store = createStore(vault, { legacyPresets: [firstPreset] });

  await store.load();
  assert.equal(vault.writes, 0);
  assert.equal(await store.migrateLegacy(), true);
  assert.ok(vault.files.get(sharedPath).startsWith(prefix));
  assert.ok(vault.files.get(sharedPath).endsWith(fence([firstPreset])));
  assert.equal(vault.writes, 1);
});

test('an empty legacy key or empty explicit save creates no file', async () => {
  const vault = new MemoryVault();
  const store = createStore(vault);
  await store.load();
  assert.equal(await store.migrateLegacy(), false);
  assert.equal(await store.savePresets([]), false);
  assert.equal(vault.files.has(sharedPath), false);
  assert.equal(vault.writes, 0);
});

test('malformed existing preset blocks are reported and never overwritten', async () => {
  const vault = new MemoryVault();
  const malformed = '# keep\n```kanban-presets\n{broken json\n```\n';
  vault.files.set(sharedPath, malformed);
  const store = createStore(vault, { legacyPresets: [firstPreset] });

  await store.load();
  assert.match(store.getError(), /Malformed kanban-presets JSON/);
  await assert.rejects(store.savePresets([secondPreset]), BoardStructurePresetDocumentError);
  await assert.rejects(store.migrateLegacy(), BoardStructurePresetDocumentError);
  assert.equal(vault.files.get(sharedPath), malformed);
  assert.equal(vault.writes, 0);
});

test('modify events refresh only the cached path and never write', async () => {
  const vault = new MemoryVault();
  const store = createStore(vault);
  vault.files.set(sharedPath, fence([firstPreset]));
  await store.load();
  const writes = vault.writes;

  vault.files.set(sharedPath, fence([secondPreset]));
  assert.equal(await store.handleModify(sharedPath), true);
  assert.deepEqual(store.getPresets(), [secondPreset]);
  assert.equal(await store.handleModify('Other/presets.md'), false);
  assert.equal(vault.writes, writes);
});

test('invalid section paths fall back to the safe shared markdown path', () => {
  const vault = new MemoryVault();
  const store = createStore(vault, {
    effectiveSettings: () => settings({
      'kanban-presets-by-section': true,
      'kanban-presets-section-map': { Projects: '../outside.md' },
    }),
  });
  assert.equal(store.getFilePath('Projects'), sharedPath);
});
