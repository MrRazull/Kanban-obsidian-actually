/**
 * K01 — обвязка Obsidian вокруг чистого потока создания заметки.
 *
 * Здесь только явные зависимости (App, доска, карточка) и UI-побочные эффекты:
 * уведомление об ошибке и открытие уже созданного `TFile`. Ничего не читает и не
 * пишет через «активную» вкладку.
 */
import { App, Notice, TFile, TFolder, moment } from 'obsidian';
import { t } from 'src/lang/helpers';
import { getDefaultDateFormat, getDefaultTimeFormat } from 'src/components/helpers';
import type { BoardModifiers } from 'src/helpers/boardModifiers';
import type { StateManager } from 'src/StateManager';
import type { Board, Item } from 'src/components/types';
import type { Path } from 'src/dnd/types';

import {
  NoteCreationResult,
  findCardById,
  linkCardTitle,
  runNoteCreation,
} from './noteCreationFlow';

export interface CreateNoteFromCardOptions {
  app: App;
  stateManager: StateManager;
  boardModifiers: BoardModifiers;
  path: Path;
  item: Item;
}

export type { NoteCreationResult, NoteCreationStatus } from './noteCreationFlow';

export function resolveNewNoteFolder(app: App, stateManager: StateManager): TFolder {
  const configured = stateManager.getSetting('new-note-folder') as string | undefined;

  if (configured) {
    const resolved = app.vault.getAbstractFileByPath(configured);
    if (resolved instanceof TFolder) return resolved;
  }

  return app.fileManager.getNewFileParent(stateManager.file.path);
}

function openCreatedFile(app: App, file: TFile) {
  const workspace = app.workspace as any;
  const leaf =
    typeof workspace.getLeaf === 'function' ? workspace.getLeaf('split') : workspace.splitActiveLeaf();

  leaf.openFile(file).then(() => {
    app.workspace.setActiveLeaf(leaf, false, true);
  });
}

export async function createNoteFromCard(
  options: CreateNoteFromCardOptions
): Promise<NoteCreationResult> {
  const { app, stateManager, boardModifiers, item } = options;
  const boardFile = stateManager.file;
  const targetFolder = resolveNewNoteFolder(app, stateManager);

  const result = await runNoteCreation(
    { id: item.id, titleRaw: item.data.titleRaw },
    {
      boardKey: boardFile?.path || '',
      now: (format) => moment().format(format),
      defaultDateFormat: getDefaultDateFormat(app),
      defaultTimeFormat: getDefaultTimeFormat(app),
      templatePath: (stateManager.getSetting('new-note-template') as string) || undefined,
      isTemplateFile: (path) => app.vault.getAbstractFileByPath(path) instanceof TFile,
      readTemplate: async (path) => {
        const templateFile = app.vault.getAbstractFileByPath(path);

        if (!(templateFile instanceof TFile)) throw new Error(t('Template file not found'));

        return app.vault.read(templateFile);
      },
      targetFolderPath: targetFolder?.path || '',
      fileExists: (path) => app.vault.getAbstractFileByPath(path) !== null,
      createFile: async (path, content) => app.vault.create(path, content),
      generateLink: (file) => app.fileManager.generateMarkdownLink(file as TFile, boardFile.path),
      applyCardLink: (cardId, previousTitle, link) => {
        const located = findCardById<Item>(
          stateManager.state as unknown as Board,
          cardId
        );

        if (!located) return false;

        const nextTitleRaw = linkCardTitle(located.item.data.titleRaw, previousTitle, link);

        if (!nextTitleRaw) return false;

        const updated = stateManager.updateItemContent(located.item, nextTitleRaw);

        boardModifiers.updateItem(located.path as Path, updated);

        return true;
      },
      notify: (message) => new Notice(message),
      messages: {
        busy: t('Creating a note from this card is already in progress'),
        templateMissing: t('Template file not found'),
        templaterUnsupported: t(
          'This template uses Templater (<% %>), which is not supported here. Create the note manually and insert the template.'
        ),
        noFreeName: t('Could not find a free file name in the target folder'),
        unlinked: t('The card could not be linked automatically. The note was created: '),
      },
      fallbackTitle: 'Untitled',
    }
  );

  if (result.status === 'error') {
    // Ошибка конкретной операции, а не parser-error всей доски.
    new Notice(result.message || t('Could not find a free file name in the target folder'));
    console.error(result.message);
  }

  if (result.file) {
    const created = app.vault.getAbstractFileByPath(result.file.path);

    if (created instanceof TFile) openCreatedFile(app, created);
  }

  return result;
}
