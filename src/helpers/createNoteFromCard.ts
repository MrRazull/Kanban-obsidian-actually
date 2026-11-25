/**
 * K01 — обвязка Obsidian вокруг чистого потока создания заметки.
 *
 * Здесь только явные зависимости (App, доска, карточка) и UI-побочные эффекты:
 * уведомление об ошибке и открытие уже созданного `TFile`. Ничего не читает и не
 * пишет через «активную» вкладку.
 */
import { App, Notice, TFile, TFolder, moment } from 'obsidian';
import type { WorkspaceLeaf } from 'obsidian';
import { t } from 'src/lang/helpers';
import { getDefaultDateFormat, getDefaultTimeFormat } from 'src/components/helpers';
import { updateParentEntity } from 'src/dnd/util/data';
import type { BoardModifiers } from 'src/helpers/boardModifiers';
import type { StateManager } from 'src/StateManager';
import type { Board, Item } from 'src/components/types';
import type { Path } from 'src/dnd/types';

import { appendLinkToCardTitle, cardHasLink } from './cardLinks';
import { getWorkspaceNoteFiles, hasKanbanFrontmatter } from './workspaceNotes';
import {
  NoteCreationResult,
  findCardById,
  noteNameFromCardTitle,
  runNoteCreation,
} from './noteCreationFlow';

interface NoteCardContext {
  app: App;
  stateManager: StateManager;
  item: Item;
}

export interface CreateNoteFromCardOptions extends NoteCardContext {
  boardModifiers: BoardModifiers;
  path: Path;
  boardLeaf?: WorkspaceLeaf;
}

interface InlineNoteFromCardOptions extends NoteCardContext {
  inlineTitle: string;
  boardLeaf?: WorkspaceLeaf;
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

function openCreatedFile(app: App, file: TFile, boardLeaf?: WorkspaceLeaf) {
  const workspace = app.workspace as any;
  let boardLeafIsOpen = false;
  if (boardLeaf && typeof workspace.iterateAllLeaves === 'function') {
    workspace.iterateAllLeaves((leaf: WorkspaceLeaf) => {
      if (leaf === boardLeaf) boardLeafIsOpen = true;
    });
  }
  const leaf: WorkspaceLeaf = boardLeafIsOpen
    ? (() => {
        workspace.setActiveLeaf(boardLeaf, false, true);
        const split = workspace.getLeaf('split');
        return split === boardLeaf ? workspace.getLeaf('tab') : split;
      })()
    : workspace.getLeaf('tab');
  return leaf.openFile(file);
}

async function linkCreatedNote(
  stateManager: StateManager,
  app: App,
  cardId: string,
  link: string,
  notePath: string
): Promise<boolean> {
  let alreadyLinked = false;
  try {
    const written = await stateManager.transact((board) => {
      const located = findCardById<Item>(board, cardId);
      if (!located) return null;

      const dateTrigger = String(stateManager.getSetting('date-trigger') || '@');
      alreadyLinked = cardHasLink(located.item.data.titleRaw, link, dateTrigger) ||
        getWorkspaceNoteFiles(
          app,
          stateManager.file,
          located.item.data.titleRaw,
          dateTrigger
        ).some((file) => file.path === notePath);
      if (alreadyLinked) return null;

      const nextTitleRaw = appendLinkToCardTitle(located.item.data.titleRaw, link, dateTrigger);
      if (nextTitleRaw === null) {
        return null;
      }

      const updated = stateManager.updateItemContent(located.item, nextTitleRaw);
      const childIndex = located.path[located.path.length - 1];
      return updateParentEntity(board, located.path, {
        children: { [childIndex]: { $set: updated } },
      }) as Board;
    }, t('Link card to existing note'));
    return written || alreadyLinked;
  } catch (error) {
    console.error('[kanban] Could not link the new note', error);
    return false;
  }
}

export async function createNoteFromCard(
  options: CreateNoteFromCardOptions | InlineNoteFromCardOptions
): Promise<NoteCreationResult> {
  const { app, stateManager, item } = options;
  const inline = 'inlineTitle' in options;
  const boardFile = stateManager.file;
  const targetFolder = resolveNewNoteFolder(app, stateManager);
  const noteTitle = noteNameFromCardTitle(inline ? options.inlineTitle : item.data.titleRaw);

  const result = await runNoteCreation(
    { id: item.id, titleRaw: item.data.titleRaw, noteTitle },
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
      createFile: async (path, content) => {
        if (inline && hasKanbanFrontmatter(content)) {
          throw new Error(t('This template creates a Kanban board.'));
        }
        return app.vault.create(path, content);
      },
      generateLink: (file) => app.fileManager.generateMarkdownLink(
        file as TFile, boardFile.path, undefined, inline ? t('Card note') : undefined
      ),
      applyCardLink: (cardId, _previousTitle, link, file) => linkCreatedNote(
        stateManager,
        app,
        cardId,
        link,
        file.path
      ),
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

  if (result.file && !inline) {
    const created = app.vault.getAbstractFileByPath(result.file.path);

    if (created instanceof TFile) {
      try {
        await openCreatedFile(app, created, options.boardLeaf);
      } catch {
        new Notice(`${t('Could not load the note.')} ${created.path}`);
      }
    }
  }

  return result;
}
