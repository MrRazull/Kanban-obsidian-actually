/**
 * F1/F2 note-link actions. Board writes always resolve the current card inside
 * StateManager.transact; note writes use Vault.process and file identity checks.
 */
import { App, FuzzySuggestModal, Notice, SuggestModal, TFile, WorkspaceLeaf, moment } from 'obsidian';
import type { FuzzyMatch } from 'obsidian';
import { updateParentEntity } from 'src/dnd/util/data';
import { t } from 'src/lang/helpers';
import type { BoardModifiers } from 'src/helpers/boardModifiers';
import type { StateManager } from 'src/StateManager';
import type { Board, Item } from 'src/components/types';

import { findCardById } from './noteCreationFlow';
import {
  appendLinkToCardTitle,
  buildHeadingLink,
  buildHeadingLinkForOccurrence,
  findCardLinks,
  normalizeLinkForCompare,
  replaceCardLinkOccurrence,
  type CardLinkOccurrence,
} from './cardLinks';
import { appendDatedBlock } from './noteBlocks';
import { getWorkspaceNoteFiles, hasKanbanFrontmatter, readWorkspaceNote, writeWorkspaceNote } from './workspaceNotes';
import { splitLinkTarget } from './linkTargets';

/** F1 response lets callers distinguish a duplicate from a disappeared card. */
export interface F1Result {
  status: 'linked' | 'already-linked' | 'card-missing' | 'unavailable' | 'error';
  link?: string;
  path?: string;
  reason?: string;
}

/** Visible note editor state registered by the details panel for its own leaf. */
export interface WorkspaceNoteContext {
  file: TFile;
  path: string;
  isEditing: boolean;
}

export interface F2Result {
  status: 'added' | 'partial' | 'refused' | 'cancelled' | 'error';
  reason: string;
  file?: TFile;
  path?: string;
  heading?: string;
  link?: string;
  linkUpdated?: boolean;
}

interface LinkCardOptions {
  app?: App;
  stateManager: StateManager;
  cardId?: string;
  /** Deprecated input shape retained for acceptance callers; only `.id` is used. */
  item?: Item;
  boardModifiers?: BoardModifiers;
  targetPath: string;
  targetFile?: TFile;
  heading?: string;
}

interface StartLinkOptions {
  app: App;
  stateManager: StateManager;
  cardId?: string;
  item?: Item;
  boardModifiers?: BoardModifiers;
  boardLeaf?: WorkspaceLeaf;
}

interface AddDatedEntryOptions {
  app: App;
  stateManager: StateManager;
  cardId?: string;
  item?: Item;
  boardModifiers?: BoardModifiers;
  boardLeaf?: WorkspaceLeaf;
}

const f2InFlight = new Set<string>();

const noteContexts = new WeakMap<StateManager, Map<WorkspaceLeaf, Map<string, WorkspaceNoteContext>>>();
const noteDraftGuards = new WeakMap<App, WeakMap<TFile, Map<object, TFile>>>();

export function registerWorkspaceNoteContext(
  stateManager: StateManager,
  boardLeaf: WorkspaceLeaf,
  cardId: string,
  context: WorkspaceNoteContext | null
): void {
  let byLeaf = noteContexts.get(stateManager);
  if (!byLeaf) {
    byLeaf = new Map();
    noteContexts.set(stateManager, byLeaf);
  }
  let byCard = byLeaf.get(boardLeaf);
  if (!byCard) {
    byCard = new Map();
    byLeaf.set(boardLeaf, byCard);
  }
  if (context) byCard.set(cardId, context);
  else byCard.delete(cardId);
  if (byCard.size === 0) byLeaf.delete(boardLeaf);
  if (byLeaf.size === 0) noteContexts.delete(stateManager);
}

/**
 * A session draft guards its original file across board leaves and renames.
 */
export function registerWorkspaceNoteDraftGuard(
  app: App,
  board: TFile,
  file: TFile
): () => void {
  let byFile = noteDraftGuards.get(app);
  if (!byFile) {
    byFile = new WeakMap();
    noteDraftGuards.set(app, byFile);
  }
  let guards = byFile.get(file);
  if (!guards) {
    guards = new Map();
    byFile.set(file, guards);
  }
  const token = {};
  guards.set(token, board);
  return () => guards.delete(token);
}

function hasWorkspaceNoteDraft(app: App, file: TFile): boolean {
  const guards = noteDraftGuards.get(app)?.get(file);
  if (!guards) return false;
  for (const [token, board] of guards) {
    if (app.vault.getAbstractFileByPath(board.path) === board) return true;
    guards.delete(token);
  }
  return false;
}

function visibleNoteContext(
  stateManager: StateManager,
  boardLeaf: WorkspaceLeaf | undefined,
  cardId: string
): WorkspaceNoteContext | undefined {
  return boardLeaf ? noteContexts.get(stateManager)?.get(boardLeaf)?.get(cardId) : undefined;
}

/** Service locations are not offered by F1 and are not valid F2 working notes. */
export function isSuggestableNote(file: TFile): boolean {
  if (!(file instanceof TFile) || file.extension.toLowerCase() !== 'md') return false;
  const excluded = ['_Шаблоны', '_Архив', '90 Архив'];
  if (file.path.split('/').some((part) => excluded.includes(part))) return false;
  if (file.name.endsWith('.excalidraw.md') || file.path.includes('.obsidian/')) return false;
  return true;
}

class NotePickerModal extends FuzzySuggestModal<TFile> {
  private readonly onPick: (file: TFile) => void;
  private readonly candidates?: TFile[];
  private readonly onCancel?: () => void;
  private chosen = false;

  constructor(
    app: App,
    onPick: (file: TFile) => void,
    candidates?: TFile[],
    onCancel?: () => void
  ) {
    super(app);
    this.onPick = onPick;
    this.candidates = candidates;
    this.onCancel = onCancel;
    this.setPlaceholder(t('Choose a note'));
    this.limit = 40;
  }

  getItems(): TFile[] {
    return this.candidates || this.app.vault.getMarkdownFiles().filter((file) =>
      isSuggestableNote(file) && !isKanbanBoard(this.app, file)
    );
  }

  getItemText(file: TFile): string {
    return file.path;
  }

  onChooseSuggestion(item: FuzzyMatch<TFile>, evt: MouseEvent | KeyboardEvent): void {
    this.chosen = true;
    super.onChooseSuggestion(item, evt);
  }

  onChooseItem(file: TFile): void {
    this.chosen = true;
    this.onPick(file);
  }

  onClose(): void {
    super.onClose();
    // Obsidian closes suggestions before delivering the selected item.
    queueMicrotask(() => {
      if (!this.chosen) this.onCancel?.();
    });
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
    return this.choices.filter((choice) => !q || choice.label.toLowerCase().includes(q));
  }

  renderSuggestion(choice: HeadingChoice, el: HTMLElement): void {
    el.setText(choice.label);
  }

  onChooseSuggestion(choice: HeadingChoice): void {
    this.onPick(choice.heading);
  }
}

function itemIdFrom(options: { cardId?: string; item?: Item }): string {
  return options.cardId || options.item?.id || '';
}

function currentTargetFile(app: App, targetPath: string, sourcePath: string): TFile | null {
  const direct = app.vault.getAbstractFileByPath(targetPath);
  if (direct instanceof TFile) return direct;
  const resolved = app.metadataCache.getFirstLinkpathDest(targetPath, sourcePath);
  return resolved instanceof TFile ? resolved : null;
}

function linkOccurrencesForFile(
  app: App,
  boardPath: string,
  titleRaw: string,
  targetPath: string,
  dateTrigger: string
): CardLinkOccurrence[] {
  return findCardLinks(titleRaw, dateTrigger).filter((link) => {
    const file = currentTargetFile(app, link.target, boardPath);
    return !!file && file.path === targetPath;
  });
}

function showF1Result(app: App, result: F1Result): void {
  if (result.status === 'linked') return;
  if (result.status === 'already-linked') new Notice(t('This card is already linked to that note'));
  else if (result.status === 'card-missing') new Notice(t('Card no longer available'));
  else if (result.status === 'unavailable') new Notice(t('Linked note was not found or is not a regular note'));
  else if (result.reason) new Notice(result.reason);
  void app;
}

/** F1: link the live card to a note/heading as one undoable transaction. */
export async function linkCardToNoteFile(options: LinkCardOptions): Promise<F1Result> {
  const app = options.app || options.stateManager.app;
  const stateManager = options.stateManager;
  const cardId = itemIdFrom(options);
  const parsedTarget = splitLinkTarget(options.targetPath);
  const targetPath = parsedTarget?.path || options.targetPath;
  const heading = options.heading || parsedTarget?.heading || undefined;
  const boardFile = stateManager.file;

  if (!cardId || !boardFile?.path || !targetPath) return { status: 'error', reason: 'A card and note path are required.' };
  const target = currentTargetFile(app, targetPath, boardFile.path);
  if (!(target instanceof TFile) || !isWorkspaceNote(app, boardFile, target) ||
      (options.targetFile && options.targetFile !== target)) {
    return { status: 'unavailable', path: targetPath };
  }
  if (app.vault.getAbstractFileByPath(target.path) !== target) return { status: 'unavailable', path: target.path };
  const chosenPath = target.path;
  const link = buildHeadingLink(chosenPath, heading);
  let outcome: F1Result['status'] | undefined;
  try {
    if (hasKanbanFrontmatter(await app.vault.read(target))) return { status: 'unavailable', path: chosenPath };
    const committed = await stateManager.transact((board) => {
      if (target.path !== chosenPath || app.vault.getAbstractFileByPath(chosenPath) !== target ||
          !isWorkspaceNote(app, boardFile, target)) {
        outcome = 'unavailable';
        return null;
      }
      const located = findCardById<Item>(board, cardId);
      if (!located) {
        outcome = 'card-missing';
        return null;
      }

      const dateTrigger = String(stateManager.getSetting('date-trigger') || '@');
      if (linkOccurrencesForFile(app, boardFile.path, located.item.data.titleRaw, target.path, dateTrigger).length) {
        outcome = 'already-linked';
        return null;
      }

      const nextTitleRaw = appendLinkToCardTitle(located.item.data.titleRaw, link, dateTrigger);
      if (!nextTitleRaw) {
        outcome = 'already-linked';
        return null;
      }

      const updated = stateManager.updateItemContent(located.item, nextTitleRaw);
      outcome = 'linked';
      const childIndex = located.path[located.path.length - 1];
      return updateParentEntity(board, located.path, {
        children: { [childIndex]: { $set: updated } },
      }) as Board;
    }, t('Link card to existing note'));

    if (outcome === 'card-missing') return { status: 'card-missing', path: target.path };
    if (outcome === 'unavailable') return { status: 'unavailable', path: chosenPath };
    if (outcome === 'already-linked') return { status: 'already-linked', link, path: target.path };
    if (outcome === 'linked' && committed) return { status: 'linked', link, path: target.path };
    return { status: 'error', path: target.path, reason: 'The card link was not saved.' };
  } catch (error) {
    return { status: 'error', path: target.path, reason: error instanceof Error ? error.message : String(error) };
  }
}

/** F1: choose an existing note and optional heading, then write by current id. */
export function startLinkCardToNote(options: StartLinkOptions): void {
  const { app, stateManager } = options;
  const cardId = itemIdFrom(options);
  const candidates = app.vault.getMarkdownFiles().filter((file) => isWorkspaceNote(app, stateManager.file, file));
  new NotePickerModal(app, (file) => {
    const headings = (app.metadataCache.getFileCache(file)?.headings || [])
      .filter((heading: { level: number }) => heading.level >= 2 && heading.level <= 4)
      .map((heading: { heading: string }) => heading.heading);
    const choices: HeadingChoice[] = [
      { label: t('No section'), heading: null },
      ...headings.map((heading: string) => ({ label: heading, heading })),
    ];

    new HeadingPickerModal(app, choices, (heading) => {
      void linkCardToNoteFile({ app, stateManager, cardId, targetPath: file.path, targetFile: file, heading: heading || undefined })
        .then((result) => showF1Result(app, result));
    }).open();
  }, candidates).open();
}

function readLiveCardTitleRaw(stateManager: StateManager, cardId: string): Promise<string | null> {
  return new Promise((resolve, reject) => {
    let titleRaw: string | null = null;
    void stateManager.transact((board) => {
      const located = findCardById<Item>(board, cardId);
      titleRaw = located?.item.data.titleRaw ?? null;
      return null;
    }, t('Add dated entry to linked note')).then(() => resolve(titleRaw), reject);
  });
}

function isWorkspaceNote(app: App, boardFile: TFile, file: TFile): boolean {
  if (!isSuggestableNote(file) || file.path === boardFile.path) return false;
  return !isKanbanBoard(app, file);
}

function isKanbanBoard(app: App, file: TFile): boolean {
  const marker = app.metadataCache.getFileCache(file)?.frontmatter;
  return !!marker && Object.prototype.hasOwnProperty.call(marker, 'kanban-plugin');
}

function linkedCandidates(app: App, stateManager: StateManager, titleRaw: string): TFile[] {
  const boardFile = stateManager.file;
  const dateTrigger = String(stateManager.getSetting('date-trigger') || '@');
  return getWorkspaceNoteFiles(app, boardFile, titleRaw, dateTrigger)
    .filter((file) => isWorkspaceNote(app, boardFile, file));
}

type TargetChoice =
  | { status: 'chosen'; file: TFile; titleRaw: string }
  | { status: 'refused' | 'cancelled'; reason: string };

async function chooseDatedEntryTarget(
  app: App,
  stateManager: StateManager,
  cardId: string,
  boardLeaf?: WorkspaceLeaf
): Promise<TargetChoice> {
  let titleRaw: string | null;
  try {
    titleRaw = await readLiveCardTitleRaw(stateManager, cardId);
  } catch (error) {
    return { status: 'refused', reason: error instanceof Error ? error.message : String(error) };
  }
  if (titleRaw === null) return { status: 'refused', reason: 'card-missing' };

  const candidates = linkedCandidates(app, stateManager, titleRaw);
  const context = visibleNoteContext(stateManager, boardLeaf, cardId);
  if (context) {
    const selected = candidates.find((file) => file.path === context.path);
    if (!selected || context.file.path !== context.path || app.vault.getAbstractFileByPath(context.path) !== context.file) {
      return { status: 'refused', reason: 'selected-target-is-not-a-live-card-link' };
    }
    if (context.isEditing || hasWorkspaceNoteDraft(app, context.file)) {
      return { status: 'refused', reason: 'workspace-draft-open' };
    }
    return { status: 'chosen', file: selected, titleRaw };
  }

  if (candidates.length === 0) {
    return {
      status: 'refused',
      reason: findCardLinks(titleRaw, String(stateManager.getSetting('date-trigger') || '@')).length
        ? 'no-regular-linked-note'
        : 'no-linked-note',
    };
  }
  if (candidates.length === 1) {
    const file = candidates[0];
    if (hasWorkspaceNoteDraft(app, file)) return { status: 'refused', reason: 'workspace-draft-open' };
    return { status: 'chosen', file, titleRaw };
  }

  return new Promise((resolve) => {
    let didResolve = false;
    const finish = (choice: TargetChoice) => {
      if (didResolve) return;
      didResolve = true;
      resolve(choice);
    };
    new NotePickerModal(
      app,
      (file) => {
        if (hasWorkspaceNoteDraft(app, file)) {
          finish({ status: 'refused', reason: 'workspace-draft-open' });
          return;
        }
        finish({ status: 'chosen', file, titleRaw: titleRaw || '' });
      },
      candidates,
      () => finish({ status: 'cancelled', reason: 'selection-cancelled' })
    ).open();
  });
}

class F2ActionError extends Error {
  readonly reason: string;

  constructor(reason: string, message: string) {
    super(message);
    this.name = 'F2ActionError';
    this.reason = reason;
  }
}

function findLiveOccurrence(
  app: App,
  stateManager: StateManager,
  cardId: string,
  targetPath: string
): Promise<CardLinkOccurrence | null> {
  return new Promise((resolve, reject) => {
    let occurrence: CardLinkOccurrence | null = null;
    void stateManager.transact((board) => {
      const located = findCardById<Item>(board, cardId);
      if (!located) return null;
      const dateTrigger = String(stateManager.getSetting('date-trigger') || '@');
      occurrence = linkOccurrencesForFile(
        app,
        stateManager.file.path,
        located.item.data.titleRaw,
        targetPath,
        dateTrigger
      )[0] || null;
      return null;
    }, t('Add dated entry to linked note')).then(() => resolve(occurrence), reject);
  });
}

async function updateFreshCardLink(
  app: App,
  stateManager: StateManager,
  cardId: string,
  target: TFile,
  heading: string
): Promise<{ updated: boolean; link?: string; reason?: string }> {
  let outcome: 'updated' | 'card-missing' | 'link-missing' | 'unsafe-link' | undefined;
  let generatedLink: string | undefined;
  const boardFile = stateManager.file;
  try {
    const committed = await stateManager.transact((board) => {
      const located = findCardById<Item>(board, cardId);
      if (!located) {
        outcome = 'card-missing';
        return null;
      }
      const dateTrigger = String(stateManager.getSetting('date-trigger') || '@');
      const link = linkOccurrencesForFile(
        app,
        boardFile.path,
        located.item.data.titleRaw,
        target.path,
        dateTrigger
      )[0];
      if (!link) {
        outcome = 'link-missing';
        return null;
      }
      const replacement = buildHeadingLinkForOccurrence(link, target.path, heading);
      if (!replacement) {
        outcome = 'unsafe-link';
        return null;
      }
      generatedLink = replacement;
      const nextTitleRaw = replaceCardLinkOccurrence(located.item.data.titleRaw, link, replacement);
      if (!nextTitleRaw || nextTitleRaw === located.item.data.titleRaw) {
        outcome = 'unsafe-link';
        return null;
      }
      const updated = stateManager.updateItemContent(located.item, nextTitleRaw);
      outcome = 'updated';
      const childIndex = located.path[located.path.length - 1];
      return updateParentEntity(board, located.path, {
        children: { [childIndex]: { $set: updated } },
      }) as Board;
    }, t('Add dated entry to linked note'));
    if (outcome === 'updated' && committed) return { updated: true, link: generatedLink };
    return { updated: false, link: generatedLink, reason: outcome || 'board-write-failed' };
  } catch (error) {
    return { updated: false, link: generatedLink, reason: error instanceof Error ? error.message : String(error) };
  }
}

function openBesideBoard(app: App, boardLeaf: WorkspaceLeaf | undefined, file: TFile): Promise<void> {
  const workspace = app.workspace as any;
  let boardLeafIsOpen = false;
  if (boardLeaf && typeof workspace.iterateAllLeaves === 'function') {
    workspace.iterateAllLeaves((leaf: WorkspaceLeaf) => {
      if (leaf === boardLeaf) boardLeafIsOpen = true;
    });
  }

  if (boardLeaf && boardLeafIsOpen) {
    workspace.setActiveLeaf(boardLeaf, false, true);
    let split: WorkspaceLeaf = workspace.getLeaf('split');
    if (split === boardLeaf) split = workspace.getLeaf('tab');
    return split.openFile(file);
  }

  // Without a live source leaf, open a new tab rather than replacing whichever
  // pane happens to be active when an asynchronous action completes.
  return workspace.getLeaf('tab').openFile(file);
}

function showF2Refusal(app: App, choice: TargetChoice | F2Result): void {
  if (choice.status === 'cancelled') return;
  const reason = 'reason' in choice ? choice.reason : '';
  if (reason === 'card-missing') new Notice(t('Card no longer available'));
  else if (reason === 'no-linked-note') new Notice(t('This card has no linked note yet'));
  else if (reason === 'no-regular-linked-note' || reason === 'selected-target-is-not-a-live-card-link') {
    new Notice(t('Linked note was not found or is not a regular note'));
  } else if (reason === 'workspace-draft-open') {
    new Notice(t('The selected note has an open draft. Save or cancel editing before adding a dated entry.'));
  } else if (reason === 'native-editor-conflict') {
    new Notice(t('The note changed in the native editor while this draft was open.'));
  } else if (reason === 'unsafe-location') {
    new Notice(t('Automatic insert is unsafe here: the file ends inside code or comment'));
  } else if (reason && reason !== 'selection-cancelled') {
    new Notice(reason);
  }
  void app;
}

/**
 * F2: append a dated block to the visible selected ordinary note, the sole
 * linked note, or an explicitly chosen linked note. Never edits board/source
 * links or overwrites an open native/editor buffer.
 */
export async function addDatedEntryToLinkedNote(options: AddDatedEntryOptions): Promise<F2Result> {
  const { app, stateManager, boardLeaf } = options;
  const cardId = itemIdFrom(options);
  const boardFile = stateManager.file;
  const guardKey = `${boardFile.path}::${cardId}`;
  if (!cardId) return { status: 'error', reason: 'A card ID is required.' };
  if (f2InFlight.has(guardKey)) {
    const result: F2Result = { status: 'refused', reason: 'already-in-progress' };
    new Notice(t('Adding a dated entry is already in progress'));
    return result;
  }
  f2InFlight.add(guardKey);

  try {
    const choice = await chooseDatedEntryTarget(app, stateManager, cardId, boardLeaf);
    if (choice.status !== 'chosen') {
      showF2Refusal(app, choice);
      return choice.status === 'cancelled'
        ? { status: 'cancelled', reason: choice.reason }
        : { status: 'refused', reason: choice.reason };
    }

    const { file: target } = choice;
    if (hasWorkspaceNoteDraft(app, target)) {
      const refused: F2Result = { status: 'refused', reason: 'workspace-draft-open', file: target, path: target.path };
      showF2Refusal(app, refused);
      return refused;
    }

    const liveOccurrence = await findLiveOccurrence(app, stateManager, cardId, target.path);
    if (!liveOccurrence) {
      const refused: F2Result = { status: 'refused', reason: 'selected-target-is-not-a-live-card-link', file: target, path: target.path };
      showF2Refusal(app, refused);
      return refused;
    }

    const path = target.path;
    if (app.vault.getAbstractFileByPath(path) !== target || target.path !== path) {
      const refused: F2Result = { status: 'refused', reason: 'target-unavailable', file: target, path };
      showF2Refusal(app, refused);
      return refused;
    }

    const now = moment();
    const dateLabel = now.format('YYYY-MM-DD');
    const timeLabel = now.format('HH:mm');
    let heading = '';
    try {
      const assertNoDraft = () => {
        if (!hasWorkspaceNoteDraft(app, target)) return;
        throw new F2ActionError('workspace-draft-open', t('The selected note has an open draft. Save or cancel editing before adding a dated entry.'));
      };
      assertNoDraft();
      const snapshot = await readWorkspaceNote(app, target);
      if (snapshot.path !== path || snapshot.file !== target) {
        throw new F2ActionError('target-unavailable', t('Linked note was not found or is not a regular note'));
      }
      const result = appendDatedBlock({ markdown: snapshot.markdown, dateLabel, timeLabel });
      if (!result.ok || typeof result.markdown !== 'string') {
        throw new F2ActionError('unsafe-location', t('Automatic insert is unsafe here: the file ends inside code or comment'));
      }
      heading = result.heading || '';
      if (!heading) throw new F2ActionError('unsafe-location', t('Automatic insert is unsafe here: the file ends inside code or comment'));
      await writeWorkspaceNote(app, snapshot, result.markdown, assertNoDraft);
    } catch (error) {
      const code = (error as { code?: string })?.code;
      const reason = error instanceof F2ActionError
        ? error.reason
        : code === 'conflict' || code === 'native-editor'
          ? 'native-editor-conflict'
          : error instanceof Error ? error.message : String(error);
      const refused: F2Result = { status: 'refused', reason, file: target, path };
      showF2Refusal(app, refused);
      return refused;
    }

    const updated = await updateFreshCardLink(app, stateManager, cardId, target, heading);
    const finalLink = updated.link || buildHeadingLink(target.path, heading);
    if (!updated.updated) {
      const partial: F2Result = {
        status: 'partial',
        reason: updated.reason || 'card-link-not-updated',
        file: target,
        path,
        heading,
        link: finalLink,
        linkUpdated: false,
      };
      new Notice(`${t('The note was updated, but its card link could not be refreshed: ')}${finalLink}`);
      return partial;
    }

    try {
      await openBesideBoard(app, boardLeaf, target);
    } catch {
      new Notice(`${t('Could not load the note.')} ${path}`);
      return { status: 'partial', reason: 'note-open-failed', file: target, path, heading,
        link: finalLink, linkUpdated: true };
    }
    const result: F2Result = {
      status: 'added',
      reason: 'added',
      file: target,
      path,
      heading,
      link: finalLink,
      linkUpdated: true,
    };
    return result;
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    const result: F2Result = { status: 'error', reason };
    showF2Refusal(app, result);
    return result;
  } finally {
    f2InFlight.delete(guardKey);
  }
}
