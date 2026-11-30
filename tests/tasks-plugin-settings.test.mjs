import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveTasksPluginSettings } from './.build/tasksPluginSettings.js';
import { collectDoneSymbols } from './.build/taskStatus.js';

test('canonical Tasks EditorSuggestor settings take precedence over legacy plugin settings', () => {
  const canonical = {
    taskFormat: 'tasksPluginEmoji',
    statusSettings: { coreStatuses: [{ symbol: 'D', type: 'DONE' }], customStatuses: [] },
  };
  const legacy = { statusSettings: { coreStatuses: [{ symbol: 'x', type: 'DONE' }] } };
  const app = {
    workspace: { editorSuggest: { suggests: [{ settings: canonical }] } },
    plugins: { plugins: { 'obsidian-tasks-plugin': { settings: legacy } } },
  };

  const settings = resolveTasksPluginSettings(app);
  assert.equal(settings, canonical);
  assert.deepEqual(collectDoneSymbols(settings.statusSettings), ['D', 'x', 'X']);
});

test('legacy direct Tasks plugin settings remain a supported fallback', () => {
  const legacy = { statusSettings: { customStatuses: [{ symbol: 'v', type: 'DONE' }] } };

  assert.equal(resolveTasksPluginSettings({
    workspace: { editorSuggest: { suggests: [] } },
    plugins: { plugins: { 'obsidian-tasks-plugin': { settings: legacy } } },
  }), legacy);
});

test('missing Tasks settings preserve the x/X completion fallback', () => {
  assert.equal(resolveTasksPluginSettings({}), null);
  assert.deepEqual(collectDoneSymbols(resolveTasksPluginSettings({})?.statusSettings), ['x', 'X']);
});
