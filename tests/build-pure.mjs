/**
 * Собирает чистые (не зависящие от `obsidian`) модули в ESM для `node --test`.
 * Тесты проверяют контракт публичных helpers, а не расположение функций в файле.
 */
import { build } from 'esbuild';
import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const outdir = path.join(here, '.build');

await rm(outdir, { recursive: true, force: true });
await mkdir(outdir, { recursive: true });

// Плоские имена: тесты импортируют `./.build/<name>.js`, поэтому outbase
// общий (src) не подходит — набор файлов из разных подкаталогов ломал пути.
const entries = {
  templateVariables: 'src/helpers/templateVariables.ts',
  notePaths: 'src/helpers/notePaths.ts',
  boardLookup: 'src/helpers/boardLookup.ts',
  noteCreationFlow: 'src/helpers/noteCreationFlow.ts',
  archiveLimit: 'src/helpers/archiveLimit.ts',
  cardSource: 'src/helpers/cardSource.ts',
  cardLinks: 'src/helpers/cardLinks.ts',
  noteBlocks: 'src/helpers/noteBlocks.ts',
  workspaceNotePreview: 'src/helpers/workspaceNotePreview.ts',
  workspaceNoteAutosave: 'src/components/BoardWorkspace/workspaceNoteAutosave.ts',
  entityClone: 'src/helpers/entityClone.ts',
  linkTargets: 'src/helpers/linkTargets.ts',
  promiseQueue: 'src/helpers/promiseQueue.ts',
  util: 'src/helpers/util.ts',
  uiYield: 'src/helpers/uiYield.ts',
  taskStatus: 'src/helpers/taskStatus.ts',
  tasksPluginSettings: 'src/helpers/tasksPluginSettings.ts',
  cardNavigation: 'src/helpers/cardNavigation.ts',
  cardFilters: 'src/helpers/cardFilters.ts',
  cardReveal: 'src/helpers/cardReveal.ts',
  namedCardViews: 'src/helpers/namedCardViews.ts',
  boardStructurePresets: 'src/helpers/boardStructurePresets.ts',
  settingsSearch: 'src/helpers/settingsSearch.ts',
  boardHistory: 'src/helpers/boardHistory.ts',
  settingsBlock: 'src/helpers/settingsBlock.ts',
  w2SettingsSchema: 'src/settings/w2Settings.ts',
  subtasks: 'src/components/Item/subtasks.ts',
  swimlanes: 'src/components/Lane/swimlanes.ts',
  laneVisibility: 'src/components/Lane/laneVisibility.ts',
  ScrollStateManager: 'src/dnd/managers/ScrollStateManager.ts',
  sourceDocument: 'src/parsers/sourceDocument.ts',
  agendaOrder: 'src/components/BoardWorkspace/agendaOrder.ts',
  discussionSummaryMarkdown: 'src/components/BoardWorkspace/discussionSummaryMarkdown.ts',
  boardTaskNavigation: 'src/features/cardNavigation.ts',
  taskBindingSource: 'src/features/taskBindingSource.ts',
  taskBindingIndex: 'src/features/taskBindingIndex.ts',
  meetingActions: 'src/components/BoardWorkspace/meetingActions.ts',
};

await build({
  entryPoints: Object.fromEntries(
    Object.entries(entries).map(([name, rel]) => [name, path.join(root, rel)])
  ),
  outdir,
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node20',
  logLevel: 'warning',
});

console.log('pure modules built into', outdir);
