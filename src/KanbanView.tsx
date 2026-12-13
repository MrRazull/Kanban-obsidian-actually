import EventEmitter from 'eventemitter3';
import { buildSettingsPatch } from './helpers/settingsBlock';
import {
  HoverParent,
  HoverPopover,
  Menu,
  Notice,
  Platform,
  Scope,
  TFile,
  TextFileView,
  ViewStateResult,
  WorkspaceLeaf,
  debounce,
} from 'obsidian';

import { KanbanFormat, KanbanSettings, KanbanViewSettings, SettingsModal } from './Settings';
import { Kanban } from './components/Kanban';
import { forgetBoardWorkspace } from './components/BoardWorkspace/useBoardWorkspace';
import { BasicMarkdownRenderer } from './components/MarkdownRenderer/MarkdownRenderer';
import { c } from './components/helpers';
import { Board } from './components/types';
import { getParentWindow } from './dnd/util/getWindow';
import { gotoNextDailyNote, gotoPrevDailyNote, hasFrontmatterKeyRaw } from './helpers';
import { CardFilterState, normalizeCardFilter } from './helpers/cardFilters';
import { parseBlockSubpath } from './helpers/cardReveal';
import { recallCardFilter, rememberCardFilter } from './helpers/cardFilterStore';
import { bindMarkdownEvents } from './helpers/renderMarkdown';
import { PromiseQueue } from './helpers/util';
import { t } from './lang/helpers';
import KanbanPlugin from './main';
import { frontmatterKey } from './parsers/common';

export const kanbanViewType = 'kanban';
export const kanbanIcon = 'lucide-trello';

export type CapturedCardRevealStatus =
  | 'opened'
  | 'revealed'
  | 'details-only'
  | 'archived'
  | 'missing'
  | 'superseded'
  | 'timeout';

export interface CapturedCardRevealResult {
  status: CapturedCardRevealStatus;
}

export interface CapturedCardRevealOptions {
  location?: { target: import('./helpers/cardReveal').LocatedCard; matchCount: number };
  detailsOnly?: boolean;
  returnToNote?: () => void | Promise<void>;
  createAnother?: () => void | Promise<void>;
}

export interface CapturedCardRevealRequest {
  id: number;
  blockId: string;
  options: CapturedCardRevealOptions;
}

interface PendingCapturedCardReveal extends CapturedCardRevealRequest {
  resolve: (result: CapturedCardRevealResult) => void;
  timeoutId: number;
  consumed: boolean;
}

export class KanbanView extends TextFileView implements HoverParent {
  plugin: KanbanPlugin;
  hoverPopover: HoverPopover | null;
  emitter: EventEmitter;
  actionButtons: Record<string, HTMLElement> = {};

  previewCache: Map<string, BasicMarkdownRenderer>;
  previewQueue: PromiseQueue;
  private deferredPreviews = new Set<string>();

  /** Called by the first mounted instance of a card. Collapsed/filtered cards need no work. */
  takeDeferredPreview(id: string): boolean {
    return this.deferredPreviews.delete(id);
  }

  activeEditor: any;
  viewSettings: KanbanViewSettings = {};
  /**
   * B6.4: выбранный пресет фильтра. Живёт в настройках view (layout Obsidian),
   * плюс запоминается на сессию по пути доски, чтобы вернуться при переоткрытии.
   * Файл доски при этом не переписывается.
   */
  private _cardFilter: CardFilterState | null = null;
  private pendingBlockReveal: string | null = null;
  private pendingCapturedCardReveal: PendingCapturedCardReveal | null = null;
  private capturedCardRevealSequence = 0;

  get isPrimary(): boolean {
    return this.plugin.getStateManager(this.file)?.getAView() === this;
  }

  get id(): string {
    return `${(this.leaf as any).id}:::${this.file?.path}`;
  }

  get isShiftPressed(): boolean {
    return this.plugin.isShiftPressed;
  }

  constructor(leaf: WorkspaceLeaf, plugin: KanbanPlugin) {
    super(leaf);
    this.plugin = plugin;
    this.scope = new Scope(this.app.scope);
    this.registerHistoryHotkeys();
    this.emitter = new EventEmitter();
    this.previewCache = new Map();

    this.previewQueue = new PromiseQueue(() => this.emitter.emit('queueEmpty'), () => this.getWindow());

    this.emitter.on('hotkey', ({ commandId }) => {
      switch (commandId) {
        case 'daily-notes:goto-prev': {
          gotoPrevDailyNote(this.app, this.file);
          break;
        }
        case 'daily-notes:goto-next': {
          gotoNextDailyNote(this.app, this.file);
          break;
        }
      }
    });

    bindMarkdownEvents(this);
  }

  private registerHistoryHotkeys() {
    const scope = this.scope;
    if (!scope) return;

    const app = this.app as any;
    const registerDefault = (
      action: 'undo-board-change' | 'redo-board-change',
      modifiers: ('Mod' | 'Shift')[],
      keys: string[]
    ) => {
      const commandId = `${this.plugin.manifest.id}:${action}`;

      keys.forEach((key) => {
        scope.register(modifiers, key, (event, context) => {
          if (event.defaultPrevented || event.isComposing || (event as any).keyCode === 229) return;

          const configuredHotkeys = app.hotkeyManager?.getHotkeys?.(commandId);
          // Explicit user hotkeys stay attached to the global command. These
          // scoped defaults apply only while the command has no override.
          if (Array.isArray(configuredHotkeys)) return;

          const key = event.key.toLowerCase();
          const matchesZ = context.vkey.toLowerCase() === 'z';
          const matchesLayoutZ = (event as any).keyCode === 90 && (key === 'z' || key === 'я');
          if (!matchesZ && !matchesLayoutZ) return;

          const target = event.target as Element | null;
          if (target?.closest?.('input, textarea, select, [contenteditable="true"], .cm-editor')) return;
          if (this.app.workspace.getActiveViewOfType(KanbanView) !== this) return;

          const accepted = app.commands?.executeCommandById?.(commandId);
          return accepted ? false : undefined;
        });
      });
    };

    // Scope.register accepts KeyboardEvent.key. Keep the observed EN/RU key
    // values and check vkey/VK 90 so a layout remap does not turn Y into undo.
    registerDefault('undo-board-change', ['Mod'], ['z', 'я']);
    registerDefault('redo-board-change', ['Mod', 'Shift'], ['Z', 'Я']);
  }

  async prerender(board: Board): Promise<boolean> {
    const generation = this.previewQueue.generation;
    const file = this.file;
    const alreadyRunning = this.previewQueue.isRunning;
    const firstLoad = !this.previewCache.size && !alreadyRunning;
    const settings = board.data?.settings;
    const format = this.viewSettings?.[frontmatterKey] ?? settings?.[frontmatterKey] ?? 'board';
    const collapsed = this.viewSettings?.['list-collapse'] ?? settings?.['list-collapse'] ?? [];
    const width = Number(settings?.['lane-width']) || 280;
    const columns = Math.min(5, Math.max(1, Math.ceil((this.containerEl?.clientWidth || 900) / width)));
    const rows = Math.min(10, Math.max(3, Math.ceil((this.containerEl?.clientHeight || 560) / 80)));
    const target = this.pendingBlockReveal || this.pendingCapturedCardReveal?.blockId;
    let column = 0;
    let remaining = rows * 2;
    board.children.forEach((lane, index) => {
      const open = format === 'table' || !collapsed[index];
      const inFrame = open && column++ < columns;
      lane.children.forEach((item, row) => {
        if (this.previewCache.has(item.id) || this.deferredPreviews.has(item.id)) return;
        const priority = format === 'board' ? inFrame && row < rows : open && remaining-- > 0;
        if ((firstLoad || alreadyRunning) && !priority && !(target && item.data.blockId === target)) {
          this.deferredPreviews.add(item.id);
          return;
        }

        this.previewQueue.add(async () => {
          if (this.previewCache.has(item.id) || this.file !== file) return;
          const preview = this.addChild(new BasicMarkdownRenderer(this, item.data.title));
          this.previewCache.set(item.id, preview);
          const rendering = preview.renderCapability;
          try {
            await rendering.promise;
          } catch (e) {
            if (generation !== this.previewQueue.generation || this.previewCache.get(item.id) !== preview ||
                rendering !== preview.renderCapability) return;
            console.error(e);
            this.previewCache.delete(item.id);
            this.removeChild(preview);
          }
        });
      });
    });

    // Never block a later update behind a background queue from mounted cards.
    if (!alreadyRunning && this.previewQueue.isRunning) {
      const result = await this.previewQueue.whenIdle();
      if (result.outcome === 'cancelled') return false;
    }
    if (generation !== this.previewQueue.generation || file !== this.file) return false;
    this.initHeaderButtons();
    return true;
  }

  validatePreviewCache(board: Board) {
    const seenKeys = new Set<string>();
    board.children.forEach((lane) => {
      seenKeys.add(lane.id);
      lane.children.forEach((item) => {
        seenKeys.add(item.id);
      });
    });

    for (const id of this.deferredPreviews) if (!seenKeys.has(id)) this.deferredPreviews.delete(id);

    for (const k of this.previewCache.keys()) {
      if (!seenKeys.has(k)) {
        this.removeChild(this.previewCache.get(k));
        this.previewCache.delete(k);
      }
    }
  }

  setView(view: KanbanFormat) {
    this.setViewState(frontmatterKey, view);
    this.app.fileManager.processFrontMatter(this.file, (frontmatter) => {
      frontmatter[frontmatterKey] = view;
    });
  }

  setBoard(board: Board, shouldSave: boolean = true) {
    const stateManager = this.plugin.stateManagers.get(this.file);
    stateManager.setState(board, shouldSave);
  }

  getBoard(): Board {
    const stateManager = this.plugin.stateManagers.get(this.file);
    return stateManager.state;
  }

  getViewType() {
    return kanbanViewType;
  }

  getIcon() {
    return kanbanIcon;
  }

  getDisplayText() {
    return this.file?.basename || 'Kanban';
  }

  getWindow() {
    return getParentWindow(this.containerEl) as Window & typeof globalThis;
  }

  async loadFile(file: TFile) {
    // TextFileView skips onLoadFile for the same TFile. Keep its live portal
    // registered so an in-board block link can reach the current component.
    if (this.file !== file) this.plugin.removeView(this);
    // eslint-disable-next-line @typescript-eslint/ban-ts-comment
    // @ts-ignore
    return super.loadFile(file);
  }

  async onLoadFile(file: TFile) {
    try {
      return await super.onLoadFile(file);
    } catch (e) {
      const stateManager = this.plugin.stateManagers.get(this.file);
      stateManager?.setError(e);
      throw e;
    }
  }

  onload() {
    super.onload();
    if (Platform.isMobile) {
      this.containerEl.setCssProps({
        '--mobile-navbar-height': (this.app as any).mobileNavbar.containerEl.clientHeight + 'px',
      });
    }

    this.register(
      this.containerEl.onWindowMigrated(() => {
        this.plugin.removeView(this);
        this.plugin.addView(this, this.data, this.isPrimary);
      })
    );
  }

  onunload(): void {
    this.finishCapturedCardReveal('superseded');
    forgetBoardWorkspace(this);
    super.onunload();

    this.previewQueue.clear();
    this.deferredPreviews.clear();
    this.previewCache.clear();
    this.emitter.emit('queueEmpty');

    // Remove draggables from render, as the DOM has already detached
    this.plugin.removeView(this);
    this.emitter.removeAllListeners();
    const activeEditor = this.activeEditor;
    if (activeEditor && (this.app.workspace as any).activeEditor === activeEditor) {
      (this.app.workspace as any).activeEditor = null;
    }
    this.activeEditor = null;
    this.actionButtons = {};
  }

  handleRename(newPath: string, oldPath: string) {
    if (this.file.path === newPath) {
      this.plugin.handleViewFileRename(this, oldPath);
    }
  }

  requestSaveToDisk(data: string) {
    if (this.data !== data && this.isPrimary) {
      this.data = data;
      this.requestSave();
    } else {
      this.data = data;
    }
  }

  getViewData() {
    // In theory, we could unparse the board here.  In practice, the board can be
    // in an error state, so we return the last good data here.  (In addition,
    // unparsing is slow, and getViewData() can be called more often than the
    // data actually changes.)
    return this.data;
  }

  setViewData(data: string, clear?: boolean) {
    // B6.6: Obsidian передаёт сюда свежее содержимое файла, в том числе когда
    // доска изменилась не плагином. Сравниваем с последним «своим» снимком и,
    // если файл правили извне, сбрасываем историю отмены.
    this.plugin.getStateManager(this.file)?.handleExternalContent(data);

    if (!hasFrontmatterKeyRaw(data)) {
      this.plugin.kanbanFileModes[(this.leaf as any).id || this.file.path] = 'markdown';
      this.plugin.removeView(this);
      this.plugin.setMarkdownView(this.leaf, false);

      return;
    }

    if (clear) {
      this.activeEditor = null;
      this.previewQueue.clear();
      this.deferredPreviews.clear();
      for (const preview of this.previewCache.values()) this.removeChild(preview);
      this.previewCache.clear();
      this.emitter.emit('queueEmpty');
      Object.values(this.actionButtons).forEach((b) => b.remove());
      this.actionButtons = {};
    }

    this.plugin.addView(this, data, !clear && this.isPrimary);
  }

  async setState(state: any, result: ViewStateResult): Promise<void> {
    const sameFile = this.file?.path === state.file;
    if (!sameFile || state.kanbanViewState !== undefined) {
      this.viewSettings = { ...state.kanbanViewState };
    }
    if (!sameFile) {
      this._cardFilter = null;
      this.pendingBlockReveal = null;
      this.finishCapturedCardReveal('superseded');
      this.emitter.emit('clear-card-reveals');
    }
    await super.setState(state, result);
  }

  setEphemeralState(state: unknown): void {
    super.setEphemeralState(state);

    const blockId = parseBlockSubpath((state as { subpath?: unknown } | null)?.subpath);
    if (blockId) this.revealCardBlock(blockId);
    else {
      this.pendingBlockReveal = null;
      this.finishCapturedCardReveal('superseded');
      this.emitter.emit('clear-card-reveals');
    }
  }

  /** Transient entry point for native `[[board#^blockId]]` navigation. */
  revealCardBlock(blockId: string): boolean {
    const normalized = blockId.startsWith('#^') ? parseBlockSubpath(blockId) : blockId.trim();
    if (!normalized) return false;

    this.finishCapturedCardReveal('superseded');
    this.pendingBlockReveal = normalized;
    this.emitter.emit('reveal-card-block', normalized);
    return true;
  }

  /** Opens a captured card and waits for the board view to reveal or open it. */
  revealCapturedCard(
    blockId: string,
    options: CapturedCardRevealOptions = {}
  ): Promise<CapturedCardRevealResult> {
    const normalized = blockId.startsWith('#^') ? parseBlockSubpath(blockId) : blockId.trim();
    this.finishCapturedCardReveal('superseded');
    this.pendingBlockReveal = null;
    if (!normalized && !options.location) {
      this.emitter.emit('reveal-captured-card');
      return Promise.resolve({ status: 'missing' });
    }

    return new Promise((resolve) => {
      const id = ++this.capturedCardRevealSequence;
      const timeoutId = this.getWindow().setTimeout(() => {
        this.completeCapturedCardReveal(id, { status: 'timeout' });
      }, 12000);
      this.pendingCapturedCardReveal = {
        id,
        blockId: normalized,
        options: { ...options },
        resolve,
        timeoutId,
        consumed: false,
      };
      this.emitter.emit('reveal-captured-card');
    });
  }

  /** Returns one outstanding capture request to the mounted board component. */
  consumePendingCapturedCardReveal(): CapturedCardRevealRequest | null {
    const request = this.pendingCapturedCardReveal;
    if (!request || request.consumed) return null;
    request.consumed = true;
    return { id: request.id, blockId: request.blockId, options: request.options };
  }

  isCapturedCardRevealPending(id: number): boolean {
    return this.pendingCapturedCardReveal?.id === id;
  }

  /** Resolves a request only if it is still the current navigation context. */
  completeCapturedCardReveal(id: number, result: CapturedCardRevealResult): boolean {
    const request = this.pendingCapturedCardReveal;
    if (!request || request.id !== id) return false;

    this.pendingCapturedCardReveal = null;
    this.getWindow().clearTimeout(request.timeoutId);
    request.resolve(result);
    this.emitter.emit('captured-card-reveal-complete', id, result);
    return true;
  }

  private finishCapturedCardReveal(status: CapturedCardRevealStatus): void {
    const request = this.pendingCapturedCardReveal;
    if (request) this.completeCapturedCardReveal(request.id, { status });
  }

  /** Keeps a native reveal request until the board component is ready to consume it. */
  consumePendingBlockReveal(): string | null {
    const pending = this.pendingBlockReveal;
    this.pendingBlockReveal = null;
    return pending;
  }

  getState() {
    const state = super.getState();
    state.kanbanViewState = { ...this.viewSettings };
    return state;
  }

  setViewState<K extends keyof KanbanViewSettings>(
    key: K,
    val?: KanbanViewSettings[K],
    globalUpdater?: (old: KanbanViewSettings[K]) => KanbanViewSettings[K]
  ) {
    if (globalUpdater) {
      const stateManager = this.plugin.getStateManager(this.file);
      stateManager.viewSet.forEach((view) => {
        view.viewSettings[key] = globalUpdater(view.viewSettings[key]);
      });
    } else if (val) {
      this.viewSettings[key] = val;
    }

    this.app.workspace.requestSaveLayout();
  }

  populateViewState(settings: KanbanSettings) {
    this.viewSettings['kanban-plugin'] ??= settings['kanban-plugin'] || 'board';
    this.viewSettings['list-collapse'] ??= settings['list-collapse'] || [];
  }

  /** B6.4: текущий пресет фильтра (view-настройки → память сессии → none). */
  getCardFilter(): CardFilterState {
    if (!this._cardFilter) {
      this._cardFilter = normalizeCardFilter(
        this.viewSettings['card-filter'] ?? recallCardFilter(this.file?.path)
      );
    }

    return this._cardFilter;
  }

  /**
   * B6.4: применить пресет. Пишет только view-настройки (layout) и память
   * сессии — файл доски и текст карточек не меняются.
   */
  setCardFilter(filter: CardFilterState) {
    const normalized = normalizeCardFilter(filter);

    this._cardFilter = normalized;
    this.setViewState('card-filter', normalized);
    rememberCardFilter(this.file?.path, normalized);
    this.emitter.emit('card-filter', normalized);
  }

  getViewState<K extends keyof KanbanViewSettings>(key: K) {
    const stateManager = this.plugin.stateManagers.get(this.file);
    // `card-filter` живёт только в настройках view, в настройках доски его нет —
    // поэтому для него fallback-значение всегда undefined.
    const settingVal =
      key === 'card-filter'
        ? undefined
        : stateManager.getSetting(key as keyof KanbanSettings);

    return this.viewSettings[key] ?? (settingVal as KanbanViewSettings[K]);
  }

  useViewState<K extends keyof KanbanViewSettings>(key: K) {
    const stateManager = this.plugin.stateManagers.get(this.file);
    const settingVal =
      key === 'card-filter'
        ? undefined
        : stateManager.useSetting(key as keyof KanbanSettings);

    return this.viewSettings[key] ?? (settingVal as KanbanViewSettings[K]);
  }

  getPortal() {
    const stateManager = this.plugin.stateManagers.get(this.file);
    return <Kanban stateManager={stateManager} view={this} />;
  }

  getBoardSettings() {
    const stateManager = this.plugin.stateManagers.get(this.file);
    const board = stateManager.state;
    let previousSettings = board.data.settings;

    new SettingsModal(
      this,
      {
        onSettingsChange: async (settings) => {
          const patch = buildSettingsPatch(
            previousSettings as unknown as Record<string, unknown>,
            settings as unknown as Record<string, unknown>
          );
          if (!Object.keys(patch).length) return true;
          const saved = await stateManager.updateViewSettings(patch);
          if (saved) previousSettings = settings;
          return saved;
        },
      },
      board.data.settings
    ).open();
  }

  onPaneMenu(menu: Menu, source: string, callSuper: boolean = true) {
    if (source !== 'more-options') {
      super.onPaneMenu(menu, source);
      return;
    }
    // Add a menu item to force the board to markdown view
    menu
      .addItem((item) => {
        item
          .setTitle(t('Open as markdown'))
          .setIcon('lucide-file-text')
          .setSection('pane')
          .onClick(() => {
            this.plugin.kanbanFileModes[(this.leaf as any).id || this.file.path] = 'markdown';
            this.plugin.setMarkdownView(this.leaf);
          });
      })
      .addItem((item) => {
        item
          .setTitle(t('Open board settings'))
          .setIcon('lucide-settings')
          .setSection('pane')
          .onClick(() => {
            this.getBoardSettings();
          });
      });
    // B6.6: undo/redo изменений доски прямо из меню доски.
    const historyManager = this.plugin.getStateManager(this.file);

    menu
      .addItem((item) => {
        item
          .setTitle(t('Undo board change'))
          .setIcon('lucide-undo')
          .setSection('pane')
          .setDisabled(!historyManager?.canUndo())
          .onClick(() => {
            const manager = this.plugin.getStateManager(this.file);

            if (!manager?.canUndo()) {
              new Notice(t('Nothing to undo'));

              return;
            }

            const label = manager.lastChangeLabel('undo');

            manager.undoBoardChange().then((ok) => {
              if (ok) new Notice(t('Undone: {{label}}').replace('{{label}}', label ?? ''));
            });
          });
      })
      .addItem((item) => {
        item
          .setTitle(t('Redo board change'))
          .setIcon('lucide-redo')
          .setSection('pane')
          .setDisabled(!historyManager?.canRedo())
          .onClick(() => {
            const manager = this.plugin.getStateManager(this.file);

            if (!manager?.canRedo()) {
              new Notice(t('Nothing to redo'));

              return;
            }

            const label = manager.lastChangeLabel('redo');

            manager.redoBoardChange().then((ok) => {
              if (ok) new Notice(t('Redone: {{label}}').replace('{{label}}', label ?? ''));
            });
          });
      })
      .addItem((item) => {
        item
          .setTitle(t('Archive completed cards'))
          .setIcon('lucide-archive')
          .setSection('pane')
          .onClick(() => {
            const stateManager = this.plugin.stateManagers.get(this.file);
            stateManager.archiveCompletedCards();
          });
      });

    if (callSuper) {
      super.onPaneMenu(menu, source);
    }
  }

  initHeaderButtons = debounce(() => this._initHeaderButtons(), 10, true);

  _initHeaderButtons = async () => {
    if (Platform.isPhone) return;
    const stateManager = this.plugin.getStateManager(this.file);

    if (!stateManager) return;

    if (
      stateManager.getSetting('show-board-settings') &&
      !this.actionButtons['show-board-settings']
    ) {
      this.actionButtons['show-board-settings'] = this.addAction(
        'lucide-settings',
        t('Open board settings'),
        () => {
          this.getBoardSettings();
        }
      );
    } else if (
      !stateManager.getSetting('show-board-settings') &&
      this.actionButtons['show-board-settings']
    ) {
      this.actionButtons['show-board-settings'].remove();
      delete this.actionButtons['show-board-settings'];
    }

    if (stateManager.getSetting('show-set-view') && !this.actionButtons['show-set-view']) {
      this.actionButtons['show-set-view'] = this.addAction(
        'lucide-view',
        t('Board view'),
        (evt) => {
          const view = this.viewSettings[frontmatterKey] || stateManager.getSetting(frontmatterKey);
          new Menu()
            .addItem((item) =>
              item
                .setTitle(t('View as board'))
                .setIcon('lucide-trello')
                .setChecked(view === 'basic' || view === 'board')
                .onClick(() => this.setView('board'))
            )
            .addItem((item) =>
              item
                .setTitle(t('View as table'))
                .setIcon('lucide-table')
                .setChecked(view === 'table')
                .onClick(() => this.setView('table'))
            )
            .addItem((item) =>
              item
                .setTitle(t('View as list'))
                .setIcon('lucide-server')
                .setChecked(view === 'list')
                .onClick(() => this.setView('list'))
            )
            .showAtMouseEvent(evt);
        }
      );
    } else if (!stateManager.getSetting('show-set-view') && this.actionButtons['show-set-view']) {
      this.actionButtons['show-set-view'].remove();
      delete this.actionButtons['show-set-view'];
    }

    if (stateManager.getSetting('show-search') && !this.actionButtons['show-search']) {
      this.actionButtons['show-search'] = this.addAction('lucide-search', t('Search...'), () => {
        this.emitter.emit('hotkey', { commandId: 'editor:open-search' });
      });
    } else if (!stateManager.getSetting('show-search') && this.actionButtons['show-search']) {
      this.actionButtons['show-search'].remove();
      delete this.actionButtons['show-search'];
    }

    if (
      stateManager.getSetting('show-view-as-markdown') &&
      !this.actionButtons['show-view-as-markdown']
    ) {
      this.actionButtons['show-view-as-markdown'] = this.addAction(
        'lucide-file-text',
        t('Open as markdown'),
        () => {
          this.plugin.kanbanFileModes[(this.leaf as any).id || this.file.path] = 'markdown';
          this.plugin.setMarkdownView(this.leaf);
        }
      );
    } else if (
      !stateManager.getSetting('show-view-as-markdown') &&
      this.actionButtons['show-view-as-markdown']
    ) {
      this.actionButtons['show-view-as-markdown'].remove();
      delete this.actionButtons['show-view-as-markdown'];
    }

    if (stateManager.getSetting('show-archive-all') && !this.actionButtons['show-archive-all']) {
      this.actionButtons['show-archive-all'] = this.addAction(
        'lucide-archive',
        t('Archive completed cards'),
        () => {
          const stateManager = this.plugin.stateManagers.get(this.file);
          stateManager.archiveCompletedCards();
        }
      );
    } else if (
      !stateManager.getSetting('show-archive-all') &&
      this.actionButtons['show-archive-all']
    ) {
      this.actionButtons['show-archive-all'].remove();
      delete this.actionButtons['show-archive-all'];
    }

    if (stateManager.getSetting('show-add-list') && !this.actionButtons['show-add-list']) {
      const btn = this.addAction('lucide-plus-circle', t('Add a list'), () => {
        this.emitter.emit('showLaneForm', undefined);
      });

      btn.addClass(c('ignore-click-outside'));

      this.actionButtons['show-add-list'] = btn;
    } else if (!stateManager.getSetting('show-add-list') && this.actionButtons['show-add-list']) {
      this.actionButtons['show-add-list'].remove();
      delete this.actionButtons['show-add-list'];
    }
  };

  clear() {
    /*
      Obsidian *only* calls this after unloading a file, before loading the next.
      Specifically, from onUnloadFile, which calls save(true), and then optionally
      calls clear, if and only if this.file is still non-empty.  That means that
      in this function, this.file is still the *old* file, so we should not do
      anything here that might try to use the file (including its path), so we
      should avoid doing anything that refreshes the display.  (Since that could
      use the file, and would also flash an empty pane during navigation, depending
      on how long the next file load takes.)

      Given all that, it makes more sense to clean up our state from onLoadFile, as
      following a clear there are only two possible states: a successful onLoadFile
      updates our full state via setViewData(), or else it aborts with an error
      first.  So as long as setViewData() and the error handler for onLoadFile()
      fully reset the state (to a valid load state or a valid error state),
      there's nothing to do in this method.  (We can't omit it, since it's
      abstract.)
    */
  }
}
