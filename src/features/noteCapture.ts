import { Modal, Notice, TFile } from 'obsidian';
import type { App, Editor, EditorPosition, MarkdownView, WorkspaceLeaf } from 'obsidian';

export type NoteCaptureSourcePrecision = 'block' | 'heading' | 'file';
export type CaptureOutcome = 'stay' | 'details' | 'beside';

export interface CaptureTarget {
  path: string;
  lane: string;
  occurrence: number;
  laneSnapshot?: readonly string[];
}

export interface CaptureTargetOption extends CaptureTarget {
  label: string;
  detailsEnabled?: boolean;
}

export interface NoteCaptureSourceContext {
  sourceFile: TFile;
  sourcePath: string;
  sourcePrecision: NoteCaptureSourcePrecision;
  /** Obsidian subpath (`#Heading` or `#^block-id`) selected at capture time. */
  sourceSubpath?: string;
  selectionText: string;
  initialText: string;
  originLeaf?: WorkspaceLeaf;
  originEditor?: Editor;
  originView?: MarkdownView;
  originSelection?: { from: EditorPosition; to: EditorPosition };
  /** In-memory only: selection restoration is skipped if the editor changed. */
  originMarkdownSnapshot?: string;
  /** Restore only while the original leaf still shows this note. Never switches leaves. */
  restoreOrigin(): boolean;
}

export interface CreateNoteCaptureContextOptions {
  sourceFile: TFile;
  markdownView?: MarkdownView;
  originLeaf?: WorkspaceLeaf;
  /** Optional `#Heading` or `#^block-id` from an existing card/reference. */
  canonicalSubpath?: string;
}

export interface NoteCaptureSubmitResult {
  text: string;
  target: CaptureTarget;
  includeSource: boolean;
  outcome: CaptureOutcome;
}

export interface NoteCaptureSubmissionEffect {
  /** Runs only after a successful write and after the modal has closed. */
  afterClose?: () => void | Promise<void>;
}

export interface NoteCaptureModalOptions {
  context: NoteCaptureSourceContext;
  boards: readonly { path: string; label: string }[];
  loadTargets(path: string): Promise<readonly CaptureTargetOption[]>;
  initialTarget?: CaptureTarget;
  allowBeside?: (boardPath: string) => boolean;
  onSubmit(result: NoteCaptureSubmitResult): Promise<NoteCaptureSubmissionEffect | void>;
  onCancel?: () => void;
}

interface SourceAnchor {
  precision: NoteCaptureSourcePrecision;
  subpath?: string;
}

interface HeadingLine {
  line: number;
  heading: string;
}

const blockIdPattern = /(?:^|\s)\^([A-Za-z0-9-]+)\s*$/;
const taskPrefixPattern = /^[ \t]*(?:[-+*]|\d+[.)])[ \t]+\[[^\]\r\n]\](?:[ \t]+|$)/u;
let modalSequence = 0;

function normalizeHeading(value: string): string {
  return value.trim().replace(/\s+/g, ' ').toLocaleLowerCase();
}

function normalizeSubpath(value?: string): string | undefined {
  const subpath = value?.trim();
  if (!subpath) return undefined;
  return subpath.startsWith('#') ? subpath : `#${subpath}`;
}

function markdownLines(markdown: string): { lines: string[]; visible: boolean[]; headings: HeadingLine[] } {
  const lines = markdown.split(/\r?\n/);
  const visible = lines.map(() => true);
  const headings: HeadingLine[] = [];
  let frontmatter = lines[0]?.trim() === '---';
  let fence: { marker: '`' | '~'; length: number } | null = null;
  let commentEnd: '%%' | '-->' | null = null;

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const trimmed = line.trim();

    if (frontmatter) {
      visible[index] = false;
      if (index > 0 && (trimmed === '---' || trimmed === '...')) frontmatter = false;
      continue;
    }

    if (commentEnd) {
      visible[index] = false;
      if (line.includes(commentEnd)) commentEnd = null;
      continue;
    }

    const fenceMatch = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
    if (fence) {
      visible[index] = false;
      const close = fenceMatch?.[1];
      if (close && close[0] === fence.marker && close.length >= fence.length) fence = null;
      continue;
    }
    if (fenceMatch) {
      visible[index] = false;
      fence = { marker: fenceMatch[1][0] as '`' | '~', length: fenceMatch[1].length };
      continue;
    }

    const comment = /%%|<!--/.exec(line);
    if (comment) {
      visible[index] = false;
      const end = comment[0] === '%%' ? '%%' : '-->';
      if (!line.includes(end, comment.index + comment[0].length)) commentEnd = end;
      continue;
    }

    const atx = /^ {0,3}#{1,6}\s+(.+?)\s*#*\s*$/.exec(line);
    if (atx) {
      headings.push({ line: index, heading: atx[1].trim() });
      continue;
    }

    const setext = /^ {0,3}(=+|-+)\s*$/.exec(line);
    const previous = lines[index - 1];
    if (setext && visible[index - 1] && previous?.trim() && !/^\s*(?:[-+*]|\d+[.)])\s+/.test(previous)) {
      headings.push({ line: index - 1, heading: previous.trim() });
    }
  }

  return { lines, visible, headings };
}

function uniqueBlockAnchor(lines: string[], visible: boolean[], candidateLines: number[]): string | undefined {
  const candidates = new Set<string>();
  for (const lineNumber of candidateLines) {
    if (lineNumber < 0 || lineNumber >= lines.length || !visible[lineNumber]) continue;
    const match = blockIdPattern.exec(lines[lineNumber]);
    if (match) candidates.add(match[1]);
  }

  const unique: string[] = [];
  for (const id of candidates) {
    const escaped = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const pattern = new RegExp(`(?:^|\\s)\\^${escaped}\\s*$`);
    const count = lines.reduce((total, line, index) => total + (visible[index] && pattern.test(line) ? 1 : 0), 0);
    if (count === 1) unique.push(id);
  }

  return unique.length === 1 ? `#^${unique[0]}` : undefined;
}

function validAnchor(markdown: string, subpath?: string): SourceAnchor | null {
  const normalized = normalizeSubpath(subpath);
  if (!normalized) return null;
  const structure = markdownLines(markdown);

  if (normalized.startsWith('#^')) {
    const id = normalized.slice(2);
    if (!/^[A-Za-z0-9-]+$/.test(id)) return null;
    const escaped = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const pattern = new RegExp(`(?:^|\\s)\\^${escaped}\\s*$`);
    const count = structure.lines.reduce(
      (total, line, index) => total + (structure.visible[index] && pattern.test(line) ? 1 : 0),
      0
    );
    return count === 1 ? { precision: 'block', subpath: normalized } : null;
  }

  const heading = normalized.slice(1);
  const matching = structure.headings.filter((entry) => normalizeHeading(entry.heading) === normalizeHeading(heading));
  return matching.length === 1 ? { precision: 'heading', subpath: normalized } : null;
}

function isIndexedAnchor(app: App, file: TFile, anchor: SourceAnchor): boolean {
  if (!anchor.subpath) return true;
  const cache = app.metadataCache.getFileCache(file);
  if (anchor.precision === 'block') return !!cache?.blocks?.[anchor.subpath.slice(2)];
  const heading = normalizeHeading(anchor.subpath.slice(1));
  return cache?.headings?.filter(value => normalizeHeading(value.heading) === heading).length === 1;
}

/** Resolve the tightest safe locator without writing or adding anchors to the note. */
export function findNoteCaptureAnchor(
  markdown: string,
  selection?: { from: EditorPosition; to: EditorPosition },
  selectionText = '',
  canonicalSubpath?: string
): SourceAnchor {
  const canonical = validAnchor(markdown, canonicalSubpath);
  if (canonical) return canonical;

  const structure = markdownLines(markdown);
  const startLine = selection?.from.line;
  const endLine = selection?.to.line ?? startLine;
  if (startLine === undefined) return { precision: 'file' };

  const selectedLines = new Set<number>();
  if (endLine !== undefined && endLine >= startLine) {
    for (let line = startLine; line <= endLine; line += 1) selectedLines.add(line);
  }
  if (!selectedLines.size) selectedLines.add(startLine);
  if ([...selectedLines].some((line) => line < 0 || line >= structure.visible.length || !structure.visible[line])) {
    return { precision: 'file' };
  }

  const end = endLine ?? startLine;
  const crossesHeading = structure.headings.some((entry) => entry.line > startLine && entry.line <= end);
  if (crossesHeading) return { precision: 'file' };

  const selectionBlock = uniqueBlockAnchor(structure.lines, structure.visible, [...selectedLines]);
  if (selectionBlock) return { precision: 'block', subpath: selectionBlock };

  const selectedHeading = structure.headings
    .filter((entry) => entry.line <= startLine)
    .sort((a, b) => b.line - a.line)[0];
  if (!selectedHeading) return { precision: 'file' };

  const matches = structure.headings.filter(
    (entry) => normalizeHeading(entry.heading) === normalizeHeading(selectedHeading.heading)
  );
  if (matches.length !== 1) return { precision: 'file' };

  // A selected markdown block that contains an explicit block ID would have
  // returned above. Do not infer a block target from text that only resembles one.
  if (selectionText.trim() && /(?:^|\n)\s*```|(?:^|\n)\s*~~~/.test(selectionText)) {
    return { precision: 'file' };
  }

  return { precision: 'heading', subpath: `#${selectedHeading.heading}` };
}

function stripTaskSyntax(value: string): string {
  const lines = value.trim().split(/\r?\n/);
  const startsWithTask = lines.length > 0 && taskPrefixPattern.test(lines[0]);
  if (startsWithTask) {
    lines[0] = lines[0].replace(taskPrefixPattern, '').replace(/\s+\^[A-Za-z0-9-]+\s*$/, '');
  } else if (lines.length) {
    lines[lines.length - 1] = lines[lines.length - 1].replace(/\s+\^[A-Za-z0-9-]+\s*$/, '');
  }
  return lines.join('\n').trim();
}

export function getNoteCaptureInitialText(selectionText: string, sourcePath: string): string {
  const selected = stripTaskSyntax(selectionText);
  if (selected) return selected;
  const basename = sourcePath.replace(/\\/g, '/').split('/').pop() || sourcePath;
  return basename.replace(/\.md$/i, '') || sourcePath;
}

/**
 * Capture selection and source context from the actual Markdown editor when it
 * is available. A supplied canonical subpath is reused only while it resolves
 * uniquely in the current snapshot; otherwise a fresh safe anchor is derived.
 */
export async function createNoteCaptureContext(
  app: App,
  options: CreateNoteCaptureContextOptions
): Promise<NoteCaptureSourceContext> {
  const { sourceFile } = options;
  const view = options.markdownView?.file === sourceFile ? options.markdownView : undefined;
  const snapshotEditor = view?.editor;
  const editor = view?.getMode() === 'source' ? snapshotEditor : undefined;
  const originLeaf = options.originLeaf || (view
    ? app.workspace.getLeavesOfType('markdown').find((leaf) => leaf.view === view)
    : undefined) || undefined;
  const originSelection = editor
    ? { from: editor.getCursor('from'), to: editor.getCursor('to') }
    : undefined;
  const selectionText = editor && originSelection?.from && originSelection?.to
    ? editor.getRange(originSelection.from, originSelection.to)
    : '';
  const markdown = snapshotEditor ? snapshotEditor.getValue() : await app.vault.cachedRead(sourceFile);
  const candidate = findNoteCaptureAnchor(markdown, originSelection, selectionText, options.canonicalSubpath);
  const anchor: SourceAnchor = isIndexedAnchor(app, sourceFile, candidate) ? candidate : { precision: 'file' };
  const savedSelection = originSelection
    ? { from: { ...originSelection.from }, to: { ...originSelection.to } }
    : undefined;
  const originMarkdownSnapshot = editor ? markdown : undefined;

  const restoreOrigin = (): boolean => {
    if (!originLeaf || !view || originLeaf.view !== view || view.file !== sourceFile) return false;
    if (app.workspace.activeLeaf !== originLeaf) return false;
    if (!editor) return true;
    if (originMarkdownSnapshot !== undefined && editor.getValue() !== originMarkdownSnapshot) return false;
    if (savedSelection) editor.setSelection(savedSelection.from, savedSelection.to);
    editor.focus();
    return true;
  };

  return {
    sourceFile,
    sourcePath: sourceFile.path,
    sourcePrecision: anchor.precision,
    sourceSubpath: anchor.subpath,
    selectionText,
    initialText: getNoteCaptureInitialText(selectionText, sourceFile.path),
    originLeaf,
    originEditor: editor,
    originView: view,
    originSelection: savedSelection,
    originMarkdownSnapshot,
    restoreOrigin,
  };
}

/** Revalidate the note and anchor immediately before a board write. */
export async function resolveNoteCaptureSource(
  app: App,
  context: NoteCaptureSourceContext,
  boardPath: string
): Promise<string> {
  const file = app.vault.getAbstractFileByPath(context.sourceFile.path);
  if (!(file instanceof TFile) || file !== context.sourceFile) {
    throw new Error('Исходная заметка больше недоступна. Выберите источник снова или создайте без ссылки.');
  }

  const editor = context.originLeaf?.view === context.originView && context.originView?.file === file
    ? context.originEditor
    : undefined;
  const diskMarkdown = await app.vault.read(file);
  const editorMarkdown = editor ? editor.getValue() : diskMarkdown;
  const anchorInEditor = validAnchor(editorMarkdown, context.sourceSubpath);
  const anchorOnDisk = validAnchor(diskMarkdown, context.sourceSubpath);
  const anchor = anchorInEditor && anchorOnDisk && isIndexedAnchor(app, file, anchorOnDisk) ? anchorOnDisk : null;
  return app.fileManager.generateMarkdownLink(file, boardPath, anchor?.subpath);
}

function targetKey(target: CaptureTarget): string {
  return JSON.stringify([target.path, target.lane, target.occurrence]);
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error && error.message.trim()
    ? error.message
    : 'Не удалось создать карточку. Проверьте цель и повторите.';
}

export class NoteCaptureModal extends Modal {
  private readonly options: NoteCaptureModalOptions;
  private textInput!: HTMLTextAreaElement;
  private boardInput!: HTMLSelectElement;
  private laneInput!: HTMLSelectElement;
  private sourceInput!: HTMLInputElement;
  private statusEl!: HTMLElement;
  private refreshButton!: HTMLButtonElement;
  private actionButtons: HTMLButtonElement[] = [];
  private targets: readonly CaptureTargetOption[] = [];
  private selectedTarget: CaptureTargetOption | null = null;
  private selectedBoardPath = '';
  private loading = false;
  private processing = false;
  private loadSequence = 0;
  private wasSubmitted = false;
  private modalClosed = false;
  private closeEffect?: () => void | Promise<void>;
  private keyHandler = (event: KeyboardEvent) => this.handleKeydown(event);

  constructor(app: App, options: NoteCaptureModalOptions) {
    super(app);
    this.options = options;
    this.modalEl.addClass('kanban-note-capture-modal');
    this.shouldRestoreSelection = true;
  }

  private onNextFrame(callback: () => void): void {
    const win = this.modalEl.ownerDocument.defaultView;
    if (win) win.requestAnimationFrame(callback);
    else setTimeout(callback, 0);
  }

  onOpen(): void {
    this.modalClosed = false;
    this.titleEl.setText('Карточка из заметки');
    this.contentEl.empty();
    this.contentEl.addClass('kanban-note-capture');
    this.buildForm();
    this.modalEl.addEventListener('keydown', this.keyHandler, true);

    const boardPath = this.options.boards.some((board) => board.path === this.options.initialTarget?.path)
      ? this.options.initialTarget!.path
      : this.options.boards[0]?.path || '';
    if (boardPath) {
      this.boardInput.value = boardPath;
      void this.loadBoard(boardPath, this.options.initialTarget, true);
    }
    else this.setStatus('В vault нет доступных досок.', true);

    this.onNextFrame(() => this.textInput?.focus({ preventScroll: true }));
  }

  close(): void {
    if (!this.processing || this.wasSubmitted) super.close();
  }

  onClose(): void {
    this.modalClosed = true;
    this.loadSequence += 1;
    this.modalEl.removeEventListener('keydown', this.keyHandler, true);
    this.contentEl.removeClass('kanban-note-capture');
    this.contentEl.empty();
    if (this.wasSubmitted) {
      const effect = this.closeEffect;
      if (effect) {
        this.onNextFrame(() => void (async () => {
          try {
            await effect();
          } catch (error) {
            new Notice(getErrorMessage(error));
          }
        })());
      } else if (this.selectedOutcome === 'stay') {
        this.onNextFrame(() => this.options.context.restoreOrigin());
      }
    } else {
      this.options.onCancel?.();
      this.onNextFrame(() => this.options.context.restoreOrigin());
    }
  }

  private selectedOutcome?: CaptureOutcome;

  private buildForm(): void {
    const form = this.contentEl.createDiv({ cls: 'kanban-note-capture__form' });

    const textField = form.createDiv({ cls: 'kanban-note-capture__field' });
    const textLabel = textField.createEl('label', { text: 'Название карточки' });
    this.textInput = textField.createEl('textarea', { attr: { rows: '3', 'aria-label': 'Название карточки' } });
    this.textInput.value = this.options.context.initialText;
    textLabel.appendChild(this.textInput);
    this.textInput.addEventListener('input', () => this.refreshActions());

    const targetFields = form.createDiv({ cls: 'kanban-note-capture__target-fields' });
    this.boardInput = this.createSelectField(targetFields, 'Доска');
    for (const board of this.options.boards) {
      const option = document.createElement('option');
      option.value = board.path;
      option.textContent = board.label;
      this.boardInput.appendChild(option);
    }
    this.laneInput = this.createSelectField(targetFields, 'Колонка');
    this.boardInput.addEventListener('change', () => {
      const path = this.boardInput.value;
      if (path) void this.loadBoard(path, undefined, false);
    });
    this.laneInput.addEventListener('change', () => {
      this.selectedTarget = this.targets.find((target) => targetKey(target) === this.laneInput.value) || null;
      this.refreshActions();
    });

    const source = form.createDiv({ cls: 'kanban-note-capture__source' });
    const sourceLabel = source.createEl('label', { cls: 'kanban-note-capture__source-toggle' });
    this.sourceInput = sourceLabel.createEl('input', { attr: { type: 'checkbox' } });
    this.sourceInput.checked = true;
    sourceLabel.createSpan({ text: 'Добавить ссылку на заметку' });
    source.createDiv({
      cls: 'setting-item-description',
      text: 'Создаётся отдельная карточка. Для общей задачи выберите в Tasks «Связать с доской».',
    });
    this.sourceInput.addEventListener('change', () => this.refreshActions());
    const sourceSubpath = this.options.context.sourceSubpath?.replace(/^#/, '');
    const sourcePreview = source.createDiv({
      cls: 'kanban-note-capture__source-preview',
      text: [this.options.context.sourcePath, sourceSubpath, this.precisionLabel(this.options.context.sourcePrecision)]
        .filter(Boolean).join(' · '),
    });
    sourcePreview.id = `kanban-note-capture-source-${++modalSequence}`;
    this.sourceInput.setAttribute('aria-describedby', sourcePreview.id);

    this.statusEl = form.createDiv({ cls: 'kanban-note-capture__status', attr: { role: 'status', 'aria-live': 'polite' } });
    this.statusEl.hidden = true;

    this.refreshButton = form.createEl('button', {
      cls: 'kanban-note-capture__refresh',
      text: 'Обновить колонки',
      attr: { type: 'button' },
    });
    this.refreshButton.hidden = true;
    this.refreshButton.addEventListener('click', () => {
      if (this.selectedBoardPath) void this.loadBoard(this.selectedBoardPath, this.selectedTarget || undefined, false, true);
    });

    const actions = form.createDiv({ cls: 'kanban-note-capture__actions' });
    const cancel = actions.createEl('button', { text: 'Отмена', attr: { type: 'button' } });
    cancel.addEventListener('click', () => this.close());

    const create = actions.createEl('button', { text: 'Создать', attr: { type: 'button' } });
    create.addClass('mod-cta');
    create.addEventListener('click', () => void this.submit('stay'));
    const details = actions.createEl('button', { text: 'Создать и открыть', attr: { type: 'button' } });
    details.addEventListener('click', () => void this.submit('details'));
    this.actionButtons = [cancel, create, details];

    const beside = actions.createEl('button', { text: 'Работа рядом', attr: { type: 'button' } });
    beside.addEventListener('click', () => void this.submit('beside'));
    this.actionButtons.push(beside);
    this.refreshActions();
  }

  private createSelectField(parent: HTMLElement, label: string): HTMLSelectElement {
    const field = parent.createDiv({ cls: 'kanban-note-capture__field' });
    const id = `kanban-note-capture-${label === 'Доска' ? 'board' : 'lane'}-${++modalSequence}`;
    field.createEl('label', { text: label, attr: { for: id } });
    const select = field.createEl('select', { cls: 'dropdown', attr: { id, 'aria-label': label } });
    return select;
  }

  private precisionLabel(precision: NoteCaptureSourcePrecision): string {
    if (precision === 'block') return 'точный блок';
    if (precision === 'heading') return 'раздел';
    return 'заметка';
  }

  private canWorkBeside(): boolean {
    const target = this.selectedTarget;
    if (!target || target.detailsEnabled === false || !this.options.allowBeside) return false;
    try {
      return this.options.allowBeside(target.path);
    } catch {
      return false;
    }
  }

  private setStatus(message: string, isError = false): void {
    if (!this.statusEl) return;
    this.statusEl.textContent = message;
    this.statusEl.hidden = !message;
    this.statusEl.classList.toggle('is-error', isError);
  }

  private async loadBoard(
    path: string,
    preferred?: CaptureTarget,
    allowFirst = false,
    isRefresh = false
  ): Promise<void> {
    const sequence = ++this.loadSequence;
    this.selectedBoardPath = path;
    this.loading = true;
    this.targets = [];
    this.selectedTarget = null;
    this.populateSelect(this.laneInput, [], 'Загружаю колонки…');
    this.refreshButton.hidden = true;
    this.setStatus(isRefresh ? 'Обновляю колонки…' : 'Загружаю колонки…');
    if (this.boardInput) this.boardInput.value = path;
    this.refreshActions();

    try {
      const targets = await this.options.loadTargets(path);
      if (this.modalClosed || sequence !== this.loadSequence || this.selectedBoardPath !== path) return;
      this.targets = targets.filter((target) => target.path === path);
      const found = preferred && this.targets.find((target) => targetKey(target) === targetKey(preferred));
      const duplicatePositionChanged = !!(
        isRefresh && preferred?.laneSnapshot && found?.laneSnapshot &&
        this.targets.filter((target) => target.lane === preferred.lane).length > 1 &&
        JSON.stringify(preferred.laneSnapshot) !== JSON.stringify(found.laneSnapshot)
      );
      if (found && !duplicatePositionChanged) this.selectedTarget = found;
      else if (allowFirst) this.selectedTarget = this.targets[0] || null;
      this.populateSelect(this.laneInput, this.targets, this.selectedTarget ? undefined : 'Выберите колонку');
      this.laneInput.value = this.selectedTarget ? targetKey(this.selectedTarget) : '';
      this.loading = false;
      this.setStatus(duplicatePositionChanged
        ? 'Позиция в одноимённых колонках изменилась. Выберите колонку снова.'
        : this.targets.length ? '' : 'На доске пока нет колонок.');
      this.refreshButton.hidden = this.targets.length > 0;
      this.refreshActions();
    } catch (error) {
      if (this.modalClosed || sequence !== this.loadSequence || this.selectedBoardPath !== path) return;
      this.loading = false;
      this.selectedTarget = null;
      this.populateSelect(this.laneInput, [], 'Не удалось загрузить колонки');
      this.setStatus(getErrorMessage(error), true);
      this.refreshButton.hidden = false;
      this.refreshActions();
    }
  }

  private populateSelect(
    select: HTMLSelectElement,
    items: readonly CaptureTargetOption[],
    placeholder?: string
  ): void {
    select.replaceChildren();
    if (placeholder) {
      const option = document.createElement('option');
      option.value = '';
      option.textContent = placeholder;
      option.disabled = true;
      option.selected = true;
      select.appendChild(option);
    }
    for (const item of items) {
      const option = document.createElement('option');
      option.value = targetKey(item);
      option.textContent = item.label;
      select.appendChild(option);
    }
  }

  private refreshActions(): void {
    if (!this.boardInput || !this.laneInput) return;
    const canSubmit = !this.processing && !this.loading && !!this.selectedTarget && !!this.textInput?.value.trim();
    this.actionButtons.forEach((button, index) => {
      const isBeside = index === 3;
      button.hidden = isBeside && !this.canWorkBeside();
      button.disabled = index === 0 ? this.processing : !canSubmit;
    });
    this.boardInput.disabled = this.processing || this.options.boards.length === 0;
    this.laneInput.disabled = this.processing || this.loading || this.targets.length === 0;
    this.textInput.disabled = this.processing;
    this.sourceInput.disabled = this.processing;
    this.refreshButton.disabled = this.processing || this.loading || !this.selectedBoardPath;

    const detailsButton = this.actionButtons[2];
    if (detailsButton && this.selectedTarget?.detailsEnabled === false) {
      detailsButton.textContent = 'Создать и показать';
    } else if (detailsButton) {
      detailsButton.textContent = 'Создать и открыть';
    }
  }

  private async submit(outcome: CaptureOutcome): Promise<void> {
    if (this.processing || this.loading || !this.selectedTarget || !this.textInput.value.trim()) return;
    if (outcome === 'beside' && !this.canWorkBeside()) return;

    const target = this.selectedTarget;
    const result: NoteCaptureSubmitResult = {
      text: this.textInput.value.trim(),
      target: {
        path: target.path,
        lane: target.lane,
        occurrence: target.occurrence,
        laneSnapshot: target.laneSnapshot,
      },
      includeSource: this.sourceInput.checked,
      outcome,
    };

    this.processing = true;
    this.refreshButton.hidden = true;
    this.setStatus('Сохраняю карточку…');
    this.refreshActions();

    try {
      const effect = await this.options.onSubmit(result);
      this.wasSubmitted = true;
      this.selectedOutcome = outcome;
      if (effect) this.closeEffect = effect.afterClose;
      this.close();
    } catch (error) {
      this.processing = false;
      this.setStatus(getErrorMessage(error), true);
      this.refreshButton.hidden = false;
      this.refreshActions();
      this.textInput.focus({ preventScroll: true });
    }
  }

  private handleKeydown(event: KeyboardEvent): void {
    if (event.key === 'Escape' && this.processing) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (event.key !== 'Enter' || !(event.ctrlKey || event.metaKey)) return;
    if (event.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    event.stopPropagation();
    void this.submit(event.shiftKey ? 'details' : 'stay');
  }
}
