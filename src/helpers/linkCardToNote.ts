/**
 * F1/F2 — слой Obsidian: привязка карточки к существующей заметке и добавление
 * датированного блока. Чистые правила — в `cardLinks.ts` и `noteBlocks.ts`.
 */
import { App, FuzzySuggestModal, Notice, SuggestModal, TFile, moment } from 'obsidian';
import { t } from 'src/lang/helpers';
import type { BoardModifiers } from 'src/helpers/boardModifiers';
import type { StateManager } from 'src/StateManager';
import type { Board, Item } from 'src/components/types';
import type { Path } from 'src/dnd/types';

import { buildHeadingLink, findFirstInternalLink, appendLinkToCardTitle } from './cardLinks';
import { appendDatedBlock } from './noteBlocks';

const inFlight = new Set<string>();

export function resetCardLinkInFlight(): void {
  inFlight.clear();
}

/** Служебные области, которые не предлагаются как цель привязки. */
const EXCLUDED_PATH_PARTS = ['_Шаблоны', '_Архив', '90 Архив'];

export function isSuggestableNote(file: TFile): boolean {
  if (!(file instanceof TFile) || file.extension !== 'md') return false;
  if (file.path.split('/').some((part) => EXCLUDED_PATH_PARTS.includes(part))) return false;
  if (file.name.endsWith('.excalidraw.md')) return false;
  if (file.path.includes('.obsidian/')) return false;

  return true;
}

class NotePickerModal extends FuzzySuggestModal<TFile> {
  private readonly onPick: (file: TFile) => void;

  constructor(app: App, onPick: (file: TFile) => void) {
    super(app);
    this.onPick = onPick;
    this.setPlaceholder(t('Choose a note'));
    this.limit = 40;
  }

  getItems(): TFile[] {
    return this.app.vault.getMarkdownFiles().filter(isSuggestableNote);
  }

  getItemText(file: TFile): string {
    return file.path;
  }

  onChooseItem(file: TFile): void {
    this.onPick(file);
  }
}

interface HeadingChoice {
  label: string;
  heading: string | null;
}

class HeadingPickerModal extends SuggestModal<HeadingChoice> {
  private readonly choices: HeadingChoice[];
  private readonly onPick: (heading: string | null) => void;

  constructor(app: App, choices: HeadingChoice[], onPick: (heading: string | null) => void) {
    super(app);
    this.choices = choices;
    this.onPick = onPick;
    this.setPlaceholder(t('Choose a section (optional)'));
    this.limit = 40;
  }

  getSuggestions(query: string): HeadingChoice[] {
    const q = (query || '').toLowerCase();

    return this.choices.filter((c) => !q || c.label.toLowerCase().includes(q));
  }

  renderSuggestion(choice: HeadingChoice, el: HTMLElement): void {
    el.setText(choice.label);
  }

  onChooseSuggestion(choice: HeadingChoice): void {
    this.onPick(choice.heading);
  }
}

function updateCard(
  stateManager: StateManager,
  boardModifiers: BoardModifiers,
  item: Item,
  nextTitleRaw: string
) {
  const updated = stateManager.updateItemContent(item, nextTitleRaw);
  const located = stateManager.state.children
    ? findItemPath(stateManager.state, item.id)
    : null;

  boardModifiers.updateItem((located || [0, 0]) as Path, updated);
}

function findItemPath(board: Board, itemId: string): number[] | null {
  for (let laneIndex = 0; laneIndex < board.children.length; laneIndex++) {
    const lane = board.children[laneIndex];

    for (let itemIndex = 0; itemIndex < lane.children.length; itemIndex++) {
      const item = lane.children[itemIndex];

      if (item.id === itemId) return [laneIndex, itemIndex];

      for (let childIndex = 0; childIndex < (item.children || []).length; childIndex++) {
        if (item.children[childIndex].id === itemId) return [laneIndex, itemIndex, childIndex];
      }
    }
  }

  return null;
}

/** F1 без модалок: привязка карточки к уже известной заметке и разделу. */
export function linkCardToNoteFile(options: {
  stateManager: StateManager;
  boardModifiers: BoardModifiers;
  item: Item;
  targetPath: string;
  heading?: string;
}): boolean {
  const { stateManager, boardModifiers, item, targetPath, heading } = options;
  const link = buildHeadingLink(targetPath, heading || undefined);
  const nextTitleRaw = appendLinkToCardTitle(item.data.titleRaw, link);

  if (!nextTitleRaw) return false;

  updateCard(stateManager, boardModifiers, item, nextTitleRaw);

  return true;
}

/** F1: выбрать существующую заметку (и при желании раздел) и привязать карточку. */
export function startLinkCardToNote(options: {
  app: App;
  stateManager: StateManager;
  boardModifiers: BoardModifiers;
  item: Item;
}): void {
  const { app, stateManager, boardModifiers, item } = options;

  new NotePickerModal(app, (file) => {
    const headings = (app.metadataCache.getFileCache(file)?.headings || [])
      .filter((h: { level: number }) => h.level >= 2 && h.level <= 4)
      .map((h: { heading: string }) => h.heading);

    const choices: HeadingChoice[] = [
      { label: t('No section'), heading: null },
      ...headings.map((heading: string) => ({ label: heading, heading })),
    ];

    new HeadingPickerModal(app, choices, (heading) => {
      const applied = linkCardToNoteFile({
        stateManager,
        boardModifiers,
        item,
        targetPath: file.path,
        heading: heading || undefined,
      });

      if (!applied) new Notice(t('This card is already linked to that note'));
    }).open();
  }).open();
}

/** F2: добавить датированный блок в заметку, к которой привязана карточка. */
export async function addDatedEntryToLinkedNote(options: {
  app: App;
  stateManager: StateManager;
  boardModifiers: BoardModifiers;
  item: Item;
}): Promise<void> {
  const { app, stateManager, boardModifiers, item } = options;
  const boardFile = stateManager.file;
  const guardKey = `${boardFile.path}::${item.id}`;

  if (inFlight.has(guardKey)) {
    new Notice(t('Adding a dated entry is already in progress'));
    return;
  }

  const parsed = findFirstInternalLink(item.data.titleRaw);

  if (!parsed) {
    new Notice(t('This card has no linked note yet'));
    return;
  }

  const target = app.metadataCache.getFirstLinkpathDest(parsed.target, boardFile.path);

  if (!target || !(target instanceof TFile) || !isSuggestableNote(target)) {
    new Notice(t('Linked note was not found or is not a regular note'));
    return;
  }

  inFlight.add(guardKey);

  try {
    const now = moment();
    const dateLabel = now.format('YYYY-MM-DD');
    const timeLabel = now.format('HH:mm');

    let heading = '';
    let failed = false;

    const applyToContent = (data: string): string => {
      const result = appendDatedBlock({ markdown: data, dateLabel, timeLabel });

      if (!result.ok || typeof result.markdown !== 'string') {
        failed = true;
        return data;
      }

      heading = result.heading || '';
      return result.markdown;
    };

    const vault = app.vault as any;

    if (typeof vault.process === 'function') {
      await vault.process(target, applyToContent);
    } else {
      const current = await app.vault.read(target);
      const next = applyToContent(current);

      if (!failed) await app.vault.modify(target, next);
    }

    if (failed || !heading) {
      new Notice(t('Automatic insert is unsafe here: the file ends inside code or comment'));
      return;
    }

    // Ссылка карточки указывает на фактически созданный уникальный заголовок.
    const nextLink = buildHeadingLink(target.path, heading);
    const currentLink = findFirstInternalLink(item.data.titleRaw);

    if (currentLink) {
      const nextTitleRaw = item.data.titleRaw.replace(
        currentLink.raw,
        nextLink
      );

      if (nextTitleRaw !== item.data.titleRaw) {
        updateCard(stateManager, boardModifiers, item, nextTitleRaw);
      }
    }

    await app.workspace.getLeaf(false).openFile(target);
  } catch (e) {
    new Notice(e instanceof Error ? e.message : String(e));
    console.error(e);
  } finally {
    inFlight.delete(guardKey);
  }
}
