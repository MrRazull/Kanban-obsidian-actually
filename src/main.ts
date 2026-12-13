import { around } from 'monkey-around';
import {
  MarkdownView,
  Notice,
  Platform,
  Plugin,
  TAbstractFile,
  TFile,
  TFolder,
  ViewState,
  WorkspaceLeaf,
  debounce,
} from 'obsidian';
import { render, unmountComponentAtNode, useEffect, useState } from 'preact/compat';

import { createApp } from './DragDropApp';
import { KanbanView, kanbanIcon, kanbanViewType } from './KanbanView';
import { KanbanSettings, KanbanSettingsTab } from './Settings';
import { StateManager } from './StateManager';
import { DateSuggest, TimeSuggest } from './components/Editor/suggest';
import {
  BoardStructureChoice,
  KanbanBoardStructure,
  KanbanStructureModal,
  SaveBoardStructurePresetModal,
  getInitialBoardContent,
} from './components/KanbanStructureModal';
import {
  BoardStructurePreset,
  findPresetById,
  makePresetId,
  normalizeBoardStructurePresets,
  normalizeContextTemplate,
  normalizeLaneTitles,
  normalizePresetFolder,
} from './helpers/boardStructurePresets';
import { getParentWindow } from './dnd/util/getWindow';
import { getBoardModifiers } from './helpers/boardModifiers';
import { createNoteFromCard } from './helpers/createNoteFromCard';
import { addDatedEntryToLinkedNote, linkCardToNoteFile } from './helpers/linkCardToNote';
import { hasFrontmatterKey, hasFrontmatterKeyRaw } from './helpers';
import { t } from './lang/helpers';
import { basicFrontmatter, frontmatterKey } from './parsers/common';
import { KanbanRuntime } from './features/runtime';
import { getBoardWriteQueueState } from './helpers/boardWriteQueue';
import { createCardNavigation } from './features/cardNavigation';
import { TaskBindings } from './features/taskBindings';

interface WindowRegistry {
  viewMap: Map<string, KanbanView>;
  viewStateReceivers: Array<(views: KanbanView[]) => void>;
  appRoot: HTMLElement;
}

function getEditorClass(app: any) {
  const md = app.embedRegistry.embedByExtension.md(
    { app: app, containerEl: createDiv(), state: {} },
    null,
    ''
  );

  md.load();
  md.editable = true;
  md.showEditor();

  const MarkdownEditor = Object.getPrototypeOf(Object.getPrototypeOf(md.editMode)).constructor;

  md.unload();

  return MarkdownEditor;
}

export default class KanbanPlugin extends Plugin {
  settingsTab: KanbanSettingsTab;
  settings: KanbanSettings = {};
  appState: Record<string, unknown> = {};
  runtime: KanbanRuntime;
  readonly taskBindings = new TaskBindings(this);
  public readonly cardNavigation = createCardNavigation(this);
  private legacyPresetSerialized = '';

  // leafid => view mode
  kanbanFileModes: Record<string, string> = {};
  stateManagers: Map<TFile, StateManager> = new Map();
  private pendingBoardManagers = new Map<TFile, Promise<StateManager>>();

  /** Wait on the same per-file queue as the live writer, including across reloads.
   * A new write during the read invalidates this snapshot, even before its modify event.
   */
  async readIndexBoard(file: TFile, path: string) {
    const { vault } = this.app;
    const queue = getBoardWriteQueueState(vault, file);
    for (let attempt = 0; attempt < 2; attempt++) {
      const settled = queue.tail;
      await settled;
      this.runtime.assertActive();
      if (queue.tail !== settled) continue;
      const source = await vault.read(file);
      this.runtime.assertActive();
      if (queue.tail !== settled) continue;
      if (file.path !== path || vault.getAbstractFileByPath(path) !== file || !hasFrontmatterKeyRaw(source)) break;
      // Do not publish a search snapshot to a live manager or keep a writer for an unopened file.
      const snapshot = new StateManager(this.app, null, source, () => {}, () => this.settings, file);
      if (!snapshot.hasError() && snapshot.state.data.frontmatter?.[frontmatterKey]) return snapshot.state;
      break;
    }
    throw new Error('Доску не удалось прочитать. Повторите поиск.');
  }

  /** D63: reuse the same writer for a closed board without opening a leaf. */
  async getBoardManager(file: TFile): Promise<StateManager> {
    this.runtime?.assertActive();
    const existing = this.stateManagers.get(file);
    if (existing) {
      while (true) { const ready = existing.ready; await ready; if (ready === existing.ready) break; }
      this.runtime?.assertActive();
      if (this.stateManagers.get(file) !== existing) return this.getBoardManager(file);
      if (!existing.state) existing.setState(existing.getParsedBoard(await this.app.vault.read(file)), false);
      return existing;
    }
    const pending = this.pendingBoardManagers.get(file);
    if (pending) return pending;
    const creation = (async () => {
      const data = await this.app.vault.read(file);
      this.runtime?.assertActive();
      const opened = this.stateManagers.get(file);
      if (opened) { await opened.ready; return opened; }
      if (!hasFrontmatterKeyRaw(data)) throw new Error('The selected file is not a Kanban board');
      const manager = new StateManager(this.app, null, data, () => {}, () => this.settings, file);
      if (manager.hasError()) throw new Error('The selected board has parser errors');
      manager.onHistoryInvalidated = message => new Notice(message);
      this.runtime?.attachManager(manager);
      this.stateManagers.set(file, manager);
      return manager;
    })();
    this.pendingBoardManagers.set(file, creation);
    try { return await creation; }
    finally { if (this.pendingBoardManagers.get(file) === creation) this.pendingBoardManagers.delete(file); }
  }

  windowRegistry: Map<Window, WindowRegistry> = new Map();

  _loaded: boolean = false;

  isShiftPressed: boolean = false;

  async loadSettings() {
    // The vault object is a stable sentinel for this plugin's data.json queue,
    // distinct from every TFile key and shared across plugin reloads.
    await getBoardWriteQueueState(this.app.vault, this.app.vault).tail;
    const data = Object.assign({}, await this.loadData());
    this.appState = data._kanbanAppState && typeof data._kanbanAppState === 'object' ? data._kanbanAppState : {};
    delete data._kanbanAppState;
    this.settings = data;
    this.legacyPresetSerialized = JSON.stringify(this.settings['board-structure-presets'] || []);
  }

  async saveSettings() {
    const queue = getBoardWriteQueueState(this.app.vault, this.app.vault);
    const result = queue.tail.then(async () => {
      const presets = JSON.stringify(this.settings['board-structure-presets'] || []);
      if (this.runtime && presets !== this.legacyPresetSerialized) {
        await this.runtime.presets.savePresets(this.settings['board-structure-presets'] || []);
        this.legacyPresetSerialized = presets;
      }
      await this.saveData({ ...this.settings, _kanbanAppState: this.appState });
    });
    queue.tail = result.then(() => undefined, () => undefined);
    return result;
  }

  unload(): void {
    super.unload();
    // Obsidian's unload() contract is synchronous (typings: `unload(): void`),
    // so this transition to Markdown cannot be awaited here. Keep it
    // fire-and-forget, but never let a rejection escape as an unhandled
    // promise rejection on shutdown (R-K001, QA 2026-11-26).
    Promise.all(
      this.app.workspace.getLeavesOfType(kanbanViewType).map((leaf) => {
        this.kanbanFileModes[(leaf as any).id] = 'markdown';
        return this.setMarkdownView(leaf);
      })
    ).catch((error) => {
      console.error('[obsidian-kanban] deferred markdown transition failed during unload', error);
    });
  }

  onunload() {
    this.taskBindings.store.dispose();
    this.runtime?.dispose();
    this.stateManagers.forEach(manager => manager.retire());
    this.pendingBoardManagers.clear();
    this.MarkdownEditor = null;
    this.windowRegistry.forEach((reg, win) => {
      reg.viewStateReceivers.forEach((fn) => fn([]));
      this.unmount(win);
    });

    this.unmount(window);

    this.stateManagers.clear();
    this.windowRegistry.clear();
    this.kanbanFileModes = {};

    (this.app.workspace as any).unregisterHoverLinkSource(frontmatterKey);
  }

  MarkdownEditor: any;

  async onload() {
    await this.loadSettings();
    this.runtime = new KanbanRuntime(this);
    await this.runtime.install();
    this.taskBindings.store.install();

    this.MarkdownEditor = getEditorClass(this.app);

    this.registerEditorSuggest(new TimeSuggest(this.app, this));
    this.registerEditorSuggest(new DateSuggest(this.app, this));

    this.registerEvent(
      this.app.workspace.on('window-open', (_: any, win: Window) => {
        this.mount(win);
      })
    );

    this.registerEvent(
      this.app.workspace.on('window-close', (_: any, win: Window) => {
        this.unmount(win);
      })
    );

    this.settingsTab = new KanbanSettingsTab(this, {
      onSettingsChange: async (newSettings) => {
        const previousSettings = this.settings;
        this.settings = newSettings;
        await this.saveSettings();
        await this.runtime.presets.load();
        await this.runtime.globalSettingsChanged(previousSettings, newSettings);

        // Force a complete re-render when settings change
        this.stateManagers.forEach((stateManager) => {
          stateManager.forceRefresh();
        });
      },
    });

    this.addSettingTab(this.settingsTab);

    this.registerView(kanbanViewType, (leaf) => new KanbanView(leaf, this));
    this.registerMonkeyPatches();
    this.registerCommands();
    this.registerEvents();
    this.registerAcceptanceHooks();

    // Mount an empty component to start; views will be added as we go
    this.mount(window);

    (this.app.workspace as any).floatingSplit?.children?.forEach((c: any) => {
      this.mount(c.win);
    });

    this.registerDomEvent(window, 'keydown', this.handleShift);
    this.registerDomEvent(window, 'keyup', this.handleShift);

    this.addRibbonIcon(kanbanIcon, t('Create new board'), () => {
      this.newKanban();
    });
  }

  handleShift = (e: KeyboardEvent) => {
    this.isShiftPressed = e.shiftKey;
  };

  getKanbanViews(win: Window) {
    const reg = this.windowRegistry.get(win);

    if (reg) {
      return Array.from(reg.viewMap.values());
    }

    return [];
  }

  getKanbanView(id: string, win: Window) {
    const reg = this.windowRegistry.get(win);

    if (reg?.viewMap.has(id)) {
      return reg.viewMap.get(id);
    }

    for (const reg of this.windowRegistry.values()) {
      if (reg.viewMap.has(id)) {
        return reg.viewMap.get(id);
      }
    }

    return null;
  }

  getStateManager(file: TFile) {
    return this.stateManagers.get(file);
  }

  getStateManagerFromViewID(id: string, win: Window) {
    const view = this.getKanbanView(id, win);

    if (!view) {
      return null;
    }

    return this.stateManagers.get(view.file);
  }

  useKanbanViews(win: Window): KanbanView[] {
    const [state, setState] = useState(this.getKanbanViews(win));

    useEffect(() => {
      const reg = this.windowRegistry.get(win);

      if (!reg) return;
      reg.viewStateReceivers.push(setState);
      // A board can register between the first render and this subscription.
      setState(this.getKanbanViews(win));

      return () => {
        reg.viewStateReceivers.remove(setState);
      };
    }, [win]);

    return state;
  }

  addView(view: KanbanView, data: string, shouldParseData: boolean) {
    const win = view.getWindow();
    const reg = this.windowRegistry.get(win);

    if (!reg) return;
    if (!reg.viewMap.has(view.id)) {
      reg.viewMap.set(view.id, view);
    }

    const file = view.file;

    if (this.stateManagers.has(file)) {
      const manager = this.stateManagers.get(file);
      manager.ready = manager.ready.then(() => manager.registerView(view, data, shouldParseData));
    } else {
      const manager = new StateManager(
        this.app,
        view,
        data,
        () => {}, // D64: retain one file writer/history; view DOM/subscriptions still unmount.
        () => this.settings
      );

      // B6.6: внешнее изменение доски сбрасывает историю отмены — предупреждаем.
      manager.onHistoryInvalidated = (message) => new Notice(message);
      this.runtime?.attachManager(manager);

      this.stateManagers.set(file, manager);
    }

    reg.viewStateReceivers.forEach((fn) => fn(this.getKanbanViews(win)));
  }

  removeView(view: KanbanView) {
    const entry = Array.from(this.windowRegistry.entries()).find(([, reg]) => {
      return reg.viewMap.has(view.id);
    }, []);

    if (!entry) return;

    const [win, reg] = entry;
    const file = view.file;

    if (reg.viewMap.has(view.id)) {
      reg.viewMap.delete(view.id);
    }

    if (this.stateManagers.has(file)) {
      this.stateManagers.get(file).unregisterView(view);
      reg.viewStateReceivers.forEach((fn) => fn(this.getKanbanViews(win)));
    }
  }

  handleViewFileRename(view: KanbanView, oldPath: string) {
    const win = view.getWindow();
    if (!this.windowRegistry.has(win)) {
      return;
    }

    const reg = this.windowRegistry.get(win);
    const oldId = `${(view.leaf as any).id}:::${oldPath}`;

    if (reg.viewMap.has(oldId)) {
      reg.viewMap.delete(oldId);
    }

    if (!reg.viewMap.has(view.id)) {
      reg.viewMap.set(view.id, view);
    }

    if (view.isPrimary) {
      this.getStateManager(view.file).softRefresh();
    }
  }

  mount(win: Window) {
    if (this.windowRegistry.has(win)) {
      return;
    }

    const el = win.document.body.createDiv();

    this.windowRegistry.set(win, {
      viewMap: new Map(),
      viewStateReceivers: [],
      appRoot: el,
    });

    render(createApp(win, this), el);
  }

  unmount(win: Window) {
    if (!this.windowRegistry.has(win)) {
      return;
    }

    const reg = this.windowRegistry.get(win);

    for (const view of reg.viewMap.values()) {
      this.removeView(view);
    }

    unmountComponentAtNode(reg.appRoot);

    reg.appRoot.remove();
    reg.viewMap.clear();
    reg.viewStateReceivers.length = 0;
    reg.appRoot = null;

    this.windowRegistry.delete(win);
  }

  async setMarkdownView(leaf: WorkspaceLeaf, focus: boolean = true) {
    await leaf.setViewState(
      {
        type: 'markdown',
        state: leaf.view.getState(),
        popstate: true,
      } as ViewState,
      { focus }
    );
  }

  async setKanbanView(leaf: WorkspaceLeaf) {
    await leaf.setViewState({
      type: kanbanViewType,
      state: leaf.view.getState(),
      popstate: true,
    } as ViewState);
  }

  private isEmptyNoteForKanban(view: MarkdownView) {
    const content = view.editor.getValue();

    // When invoked from Obsidian's slash menu, the slash and the search query
    // temporarily live in the editor. They are not note content yet.
    return content.length === 0 || /^\/[^\r\n]*$/.test(content);
  }

  /** P1.4: cached file-backed presets, with read-only legacy fallback. */
  getBoardStructurePresets(section?: string): BoardStructurePreset[] {
    if (this.runtime) return this.runtime.presets.getPresets(section);
    return normalizeBoardStructurePresets(this.settings['board-structure-presets']);
  }

  getBoardStructureFolder(): string {
    return normalizePresetFolder(this.settings['board-structure-folder'] || '');
  }

  getBoardStructureContextTemplate(): string {
    return normalizeContextTemplate(this.settings['board-structure-template'] || '');
  }

  getDefaultBoardStructurePreset(section?: string): BoardStructurePreset | null {
    const id = this.settings['board-structure-default-preset'] || '';

    if (!id) return null;

    return findPresetById(this.getBoardStructurePresets(section), id);
  }

  boardStructureContent(structure: KanbanBoardStructure, preset: BoardStructurePreset | null) {
    return getInitialBoardContent(preset || structure, {
      presets: this.getBoardStructurePresets(),
      contextTemplate: this.getBoardStructureContextTemplate(),
    });
  }

  /** Добавляет или обновляет пресет структуры доски. */
  upsertBoardStructurePreset(name: string, lanes: string[]): BoardStructurePreset | null {
    const titles = normalizeLaneTitles(lanes);
    const cleanName = (name || '').replace(/\s+/g, ' ').trim();

    if (!titles.length || !cleanName) return null;

    const presets = this.getBoardStructurePresets();
    const existing = presets.find(
      (preset) => preset.name.toLocaleLowerCase() === cleanName.toLocaleLowerCase()
    );
    const preset: BoardStructurePreset = existing
      ? { ...existing, name: cleanName, lanes: titles }
      : {
          id: makePresetId(cleanName, presets.map((item) => item.id)),
          name: cleanName,
          lanes: titles,
        };

    const next = existing
      ? presets.map((item) => (item.id === existing.id ? preset : item))
      : [...presets, preset];

    this.settings['board-structure-presets'] = next;

    return preset;
  }

  /**
   * Создаёт отсутствующие папки на пути к файлу, начиная с корня vault.
   * Obsidian сам не создаёт промежуточные папки при `vault.create`, поэтому
   * путь из настроек (например, `Доски/B6.3/Работа.md`) падал с ENOENT.
   */
  private async ensureParentFolders(filePath: string) {
    const segments = filePath.split('/').filter(Boolean);
    segments.pop(); // последний сегмент — имя файла

    let current = '';

    for (const segment of segments) {
      current = current ? `${current}/${segment}` : segment;

      const existing = this.app.vault.getAbstractFileByPath(current);

      if (existing instanceof TFolder) continue;
      if (existing) throw new Error(`Path is not a folder: ${current}`);

      await this.app.vault.createFolder(current);
    }
  }

  /** Создаёт доску по пресету/встроенной структуре. Используется командой и приёмкой. */
  async createBoardFromStructure(
    boardPath: string,
    presetOrKind: BoardStructurePreset | BoardStructureChoice['kind'] | null
  ) {
    const preset =
      presetOrKind && typeof presetOrKind === 'object' ? presetOrKind : null;
    const structure: KanbanBoardStructure = presetOrKind === 'empty' ? 'empty' : 'standard';
    const content = this.boardStructureContent(structure, preset);

    try {
      const existing = this.app.vault.getAbstractFileByPath(boardPath);

      if (existing instanceof TFile) {
        await this.app.vault.modify(existing, content);
      } else if (existing instanceof TFolder) {
        return { ok: false, error: `Path is a folder: ${boardPath}` };
      } else {
        await this.ensureParentFolders(boardPath);
        await this.app.vault.create(boardPath, content);
      }

      return { ok: true, content };
    } catch (e) {
      console.error('Error creating board from preset:', e);
      return { ok: false, error: String(e) };
    }
  }

  private openConvertEmptyNoteModal(view: MarkdownView) {
    const { file, leaf } = view;

    new KanbanStructureModal(this.app, this.getBoardStructurePresets(file.parent?.path), (structure, preset) => {
      void this.convertEmptyNoteToKanban(file, leaf, structure, preset);
    }).open();
  }

  private async convertEmptyNoteToKanban(
    file: TFile,
    leaf: WorkspaceLeaf,
    structure: KanbanBoardStructure,
    preset: BoardStructurePreset | null = null
  ) {
    const view = leaf.view instanceof MarkdownView ? leaf.view : null;

    if (!view || view.file !== file || !this.isEmptyNoteForKanban(view)) {
      new Notice(t('Error: cannot create Kanban, the current note is not empty'));
      return;
    }

    try {
      await this.app.vault.modify(file, this.boardStructureContent(structure, preset));
      await this.setKanbanView(leaf);
    } catch (e) {
      console.error('Error creating Kanban board:', e);
      new Notice(t('Error: unable to create Kanban board'));
    }
  }

  private async openSaveBoardStructurePresetModal(view: KanbanView) {
    try {
    const manager = await this.getBoardManager(view.file);
    const store = this.runtime.presetsFor(manager);
    const section = view.file.parent?.path;
    await store.load(section);
    if (store.getError(section)) { new Notice(`Пресеты недоступны: ${store.getError(section)}`); return; }
    const lanes = view.getBoard().children.map((lane) => lane.data.title);

    new SaveBoardStructurePresetModal(
      this.app,
      lanes,
      store.getPresets(section),
      (result) => {
        if (!result) return;

        const presets = store.getPresets(section).filter(
          (preset) => preset.name.toLocaleLowerCase() !== result.name.toLocaleLowerCase()
        );

        void store.savePresets([...presets, result.preset], section)
          .then(() => new Notice(t('Board structure preset saved')))
          .catch(error => new Notice(`Пресет не сохранён: ${String(error)}`));
      },
      this.getBoardStructureContextTemplate()
    ).open();
    } catch (error) { new Notice(`Пресеты недоступны: ${String(error)}`); }
  }

  async newKanban(folder?: TFolder) {
    const presetFolder = this.getBoardStructureFolder();
    const baseFolder = folder
      ? folder
      : this.app.fileManager.getNewFileParent(app.workspace.getActiveFile()?.path || '');
    const targetFolder =
      !folder && presetFolder
        ? this.app.vault.getAbstractFileByPath(presetFolder) instanceof TFolder
          ? (this.app.vault.getAbstractFileByPath(presetFolder) as TFolder)
          : baseFolder
        : baseFolder;

    try {
      await this.runtime.presets.load(targetFolder.path);
      const preset = this.getDefaultBoardStructurePreset(targetFolder.path);
      const kanban: TFile = await (app.fileManager as any).createNewMarkdownFile(
        targetFolder,
        t('Untitled Kanban')
      );

      await this.app.vault.modify(
        kanban,
        this.boardStructureContent(preset ? 'standard' : 'empty', preset)
      );
      await this.app.workspace.getLeaf().setViewState({
        type: kanbanViewType,
        state: { file: kanban.path },
      });
    } catch (e) {
      console.error('Error creating kanban board:', e);
    }
  }

  registerEvents() {
    this.registerEvent(
      this.app.workspace.on('file-menu', (menu, file, source, leaf) => {
        if (source === 'link-context-menu') return;

        const fileIsFile = file instanceof TFile;
        const fileIsFolder = file instanceof TFolder;
        const leafIsMarkdown = leaf?.view instanceof MarkdownView;
        const leafIsKanban = leaf?.view instanceof KanbanView;

        // Add a menu item to the folder context menu to create a board
        if (fileIsFolder) {
          menu.addItem((item) => {
            item
              .setSection('action-primary')
              .setTitle(t('New kanban board'))
              .setIcon(kanbanIcon)
              .onClick(() => this.newKanban(file));
          });
          return;
        }

        if (
          !Platform.isMobile &&
          fileIsFile &&
          leaf &&
          source === 'sidebar-context-menu' &&
          hasFrontmatterKey(file)
        ) {
          const views = this.getKanbanViews(getParentWindow(leaf.view.containerEl));
          let haveKanbanView = false;

          for (const view of views) {
            if (view.file === file) {
              view.onPaneMenu(menu, 'more-options', false);
              haveKanbanView = true;
              break;
            }
          }

          if (!haveKanbanView) {
            menu.addItem((item) => {
              item
                .setTitle(t('Open as kanban board'))
                .setIcon(kanbanIcon)
                .setSection('pane')
                .onClick(() => {
                  this.kanbanFileModes[(leaf as any).id || file.path] = kanbanViewType;
                  this.setKanbanView(leaf);
                });
            });

            return;
          }
        }

        if (
          leafIsMarkdown &&
          fileIsFile &&
          ['more-options', 'pane-more-options', 'tab-header'].includes(source) &&
          hasFrontmatterKey(file)
        ) {
          menu.addItem((item) => {
            item
              .setTitle(t('Open as kanban board'))
              .setIcon(kanbanIcon)
              .setSection('pane')
              .onClick(() => {
                this.kanbanFileModes[(leaf as any).id || file.path] = kanbanViewType;
                this.setKanbanView(leaf);
              });
          });
        }

        if (fileIsFile && leafIsKanban) {
          if (['pane-more-options', 'tab-header'].includes(source)) {
            menu.addItem((item) => {
              item
                .setTitle(t('Open as markdown'))
                .setIcon(kanbanIcon)
                .setSection('pane')
                .onClick(() => {
                  this.kanbanFileModes[(leaf as any).id || file.path] = 'markdown';
                  this.setMarkdownView(leaf);
                });
            });
          }

          if (Platform.isMobile) {
            const stateManager = this.stateManagers.get(file);
            const kanbanView = leaf.view as KanbanView;
            const boardView =
              kanbanView.viewSettings[frontmatterKey] || stateManager.getSetting(frontmatterKey);

            menu
              .addItem((item) => {
                item
                  .setTitle(t('Add a list'))
                  .setIcon('lucide-plus-circle')
                  .setSection('pane')
                  .onClick(() => {
                    kanbanView.emitter.emit('showLaneForm', undefined);
                  });
              })
              .addItem((item) => {
                item
                  .setTitle(t('Archive completed cards'))
                  .setIcon('lucide-archive')
                  .setSection('pane')
                  .onClick(() => {
                    stateManager.archiveCompletedCards();
                  });
              })
              .addItem((item) =>
                item
                  .setTitle(t('View as board'))
                  .setSection('pane')
                  .setIcon('lucide-trello')
                  .setChecked(boardView === 'basic' || boardView === 'board')
                  .onClick(() => kanbanView.setView('board'))
              )
              .addItem((item) =>
                item
                  .setTitle(t('View as table'))
                  .setSection('pane')
                  .setIcon('lucide-table')
                  .setChecked(boardView === 'table')
                  .onClick(() => kanbanView.setView('table'))
              )
              .addItem((item) =>
                item
                  .setTitle(t('View as list'))
                  .setSection('pane')
                  .setIcon('lucide-server')
                  .setChecked(boardView === 'list')
                  .onClick(() => kanbanView.setView('list'))
              )
              .addItem((item) =>
                item
                  .setTitle(t('Open board settings'))
                  .setSection('pane')
                  .setIcon('lucide-settings')
                  .onClick(() => kanbanView.getBoardSettings())
              );
          }
        }
      })
    );

    // B5.3: keep every event in a debounce batch, including changes to two
    // open boards. A single debounced file argument used to lose the first one.
    const changedFiles = new Set<TFile>();
    let refreshAll = false;
    const mayDependOn = (manager: StateManager, files: TFile[]): boolean => {
      try {
        // Direct Dataview page fields belong to the linked note. Computed
        // file fields (notably incoming links) have wider dependencies.
        if ((this.app as any).plugins?.enabledPlugins?.has('dataview')) {
          const keys = manager.getSetting('metadata-keys');
          if (!Array.isArray(keys) || keys.some((key) =>
            typeof key?.metadataKey !== 'string' || /^file(?:\.|$)/i.test(key.metadataKey))) {
            return true;
          }
        }
        const source = manager.getAView()?.data;
        if (typeof source !== 'string' || !this.app.metadataCache.getFileCache(manager.file)) {
          return true;
        }
        if (manager.hasError()) return true;
        if (Array.from(manager.viewSet).some((view) => view.data !== source)) return true;
        const body = source.replace(/%%\s*kanban:\s*settings\s*```[\s\S]*?```\s*%%/g, '');
        if (/!\[|`|~~~|<[a-z!/]|&(?:#\d+|#x[0-9a-f]+|[a-z][a-z0-9]+);/i.test(body)) {
          return true;
        }
        // A conservative text test also covers unresolved and unsaved links.
        // Decode Markdown escapes and URL segments; an invalid segment falls
        // through the catch to a full refresh instead of hiding a dependency.
        const rawText = source.replace(/\\([!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~])/g, '$1');
        const text = (rawText + '\n' + rawText
          .replace(/(?:%[0-9a-f]{2})+/gi, (part) => decodeURIComponent(part))
        )
          .normalize('NFC')
          .toLowerCase();
        const resolved = this.app.metadataCache.resolvedLinks?.[manager.file.path] || {};
        const targets = Object.keys(resolved).map((path) => path.normalize('NFC').toLowerCase());
        return files.some((file) => {
          const basename = file.basename.normalize('NFC').toLowerCase();
          return !basename || targets.includes(file.path.normalize('NFC').toLowerCase()) || text.includes(basename);
        });
      } catch {
        // Missing/unknown source or cache: preserve the previous safe behavior.
        return true;
      }
    };
    const notifyFileChange = debounce(() => {
      const files = Array.from(changedFiles);
      const full = refreshAll;
      changedFiles.clear();
      refreshAll = false;
      this.stateManagers.forEach((manager) => {
        // A retained D64 writer reloads fresh bytes via registerView or transact on next use.
        if (manager.viewSet.size === 0 && !manager.stateReceivers?.length) return;
        const otherFiles = files.filter((file) => file !== manager.file);
        if (full || (otherFiles.length > 0 && mayDependOn(manager, otherFiles))) {
          manager.onFileMetadataChange();
        }
      });
    }, 2000, true);
    const queueFileChange = (file?: TAbstractFile, full = false) => {
      if (file instanceof TFile) changedFiles.add(file);
      else refreshAll = true;
      refreshAll = refreshAll || full;
      notifyFileChange();
    };
    this.register(() => {
      notifyFileChange.cancel();
      changedFiles.clear();
      refreshAll = false;
    });

    this.registerEvent(
      app.vault.on('rename', (file, oldPath) => {
        const kanbanLeaves = app.workspace.getLeavesOfType(kanbanViewType);
        kanbanLeaves.forEach((leaf) => {
          (leaf.view as KanbanView).handleRename(file.path, oldPath);
        });
        // Resolution can change for old/new names, folders, and ambiguous links.
        queueFileChange(file, true);
      })
    );
    this.registerEvent(app.vault.on('create', (file) => queueFileChange(file, true)));
    this.registerEvent(app.vault.on('delete', (file) => queueFileChange(file, true)));

    this.registerEvent(
      app.vault.on('modify', (file) => {
        if (file instanceof TFile) {
          queueFileChange(file);
        }
      })
    );

    this.registerEvent(
      app.metadataCache.on('changed', (file) => {
        queueFileChange(file);
      })
    );

    this.registerEvent(
      (app as any).metadataCache.on('dataview:metadata-change', (type: string, file: TFile) => {
        queueFileChange(file, type !== 'update');
      })
    );

    this.registerEvent(
      (app as any).metadataCache.on('dataview:api-ready', () => {
        this.stateManagers.forEach((manager) => {
          if (manager.viewSet.size || manager.stateReceivers?.length) manager.forceRefresh();
        });
      })
    );

    (app.workspace as any).registerHoverLinkSource(frontmatterKey, {
      display: 'Kanban',
      defaultMod: true,
    });
  }

  registerCommands() {
    this.addCommand({
      id: 'create-new-kanban-board',
      name: t('Create new board'),
      callback: () => this.newKanban(),
    });

    this.addCommand({
      id: 'save-board-structure-preset',
      name: t('Save board structure as preset'),
      checkCallback: (checking) => {
        const activeView = app.workspace.getActiveViewOfType(KanbanView);

        if (!activeView) return false;
        if (checking) return true;

        this.openSaveBoardStructurePresetModal(activeView);
      },
    });

    this.addCommand({
      id: 'archive-completed-cards',
      name: t('Archive completed cards in active board'),
      checkCallback: (checking) => {
        const activeView = app.workspace.getActiveViewOfType(KanbanView);

        if (!activeView) return false;
        if (checking) return true;

        this.stateManagers.get(activeView.file).archiveCompletedCards();
      },
    });

    this.addCommand({
      id: 'toggle-kanban-view',
      name: t('Toggle between Kanban and markdown mode'),
      checkCallback: (checking) => {
        const activeFile = app.workspace.getActiveFile();

        if (!activeFile) return false;

        const fileCache = app.metadataCache.getFileCache(activeFile);
        const fileIsKanban = !!fileCache?.frontmatter && !!fileCache.frontmatter[frontmatterKey];

        if (checking) {
          return fileIsKanban;
        }

        const activeView = app.workspace.getActiveViewOfType(KanbanView);

        if (activeView) {
          this.kanbanFileModes[(activeView.leaf as any).id || activeFile.path] = 'markdown';
          this.setMarkdownView(activeView.leaf);
        } else if (fileIsKanban) {
          const activeView = app.workspace.getActiveViewOfType(MarkdownView);

          if (activeView) {
            this.kanbanFileModes[(activeView.leaf as any).id || activeFile.path] = kanbanViewType;
            this.setKanbanView(activeView.leaf);
          }
        }
      },
    });

    this.addCommand({
      id: 'convert-to-kanban',
      name: t('Convert empty note to Kanban'),
      checkCallback: (checking) => {
        const activeView = app.workspace.getActiveViewOfType(MarkdownView);

        if (!activeView) return false;

        const isFileEmpty = this.isEmptyNoteForKanban(activeView);

        if (checking) return isFileEmpty;
        if (isFileEmpty) {
          this.openConvertEmptyNoteModal(activeView);
        }
      },
    });

    this.addCommand({
      id: 'add-kanban-lane',
      name: t('Add a list'),
      checkCallback: (checking) => {
        const view = app.workspace.getActiveViewOfType(KanbanView);

        if (checking) {
          return view && view instanceof KanbanView;
        }

        if (view && view instanceof KanbanView) {
          view.emitter.emit('showLaneForm', undefined);
        }
      },
    });

    this.addCommand({
      id: 'view-board',
      name: t('View as board'),
      checkCallback: (checking) => {
        const view = app.workspace.getActiveViewOfType(KanbanView);

        if (checking) {
          return view && view instanceof KanbanView;
        }

        if (view && view instanceof KanbanView) {
          view.setView('board');
        }
      },
    });

    this.addCommand({
      id: 'view-table',
      name: t('View as table'),
      checkCallback: (checking) => {
        const view = app.workspace.getActiveViewOfType(KanbanView);

        if (checking) {
          return view && view instanceof KanbanView;
        }

        if (view && view instanceof KanbanView) {
          view.setView('table');
        }
      },
    });

    this.addCommand({
      id: 'view-list',
      name: t('View as list'),
      checkCallback: (checking) => {
        const view = app.workspace.getActiveViewOfType(KanbanView);

        if (checking) {
          return view && view instanceof KanbanView;
        }

        if (view && view instanceof KanbanView) {
          view.setView('list');
        }
      },
    });

    this.addCommand({
      id: 'open-board-settings',
      name: t('Open board settings'),
      checkCallback: (checking) => {
        const view = app.workspace.getActiveViewOfType(KanbanView);

        if (!view) return false;
        if (checking) return true;

        view.getBoardSettings();
      },
    });

    // B6.6: undo/redo изменений доски. Пока открыт редактор карточки,
    // комбинация отдаётся редактору, чтобы не ломать отмену ввода текста.
    this.addCommand({
      id: 'undo-board-change',
      name: t('Undo board change'),
      checkCallback: (checking) => {
        const view = app.workspace.getActiveViewOfType(KanbanView);

        if (!view || view.activeEditor) return false;

        const manager = this.stateManagers.get(view.file);

        if (!manager?.canUndo()) return false;
        if (checking) return true;

        const label = manager.lastChangeLabel('undo');
        manager.undoBoardChange().then((ok) => {
          if (ok) {
            new Notice(t('Undone: {{label}}').replace('{{label}}', label ?? ''));
          } else {
            new Notice(t('Nothing to undo'));
          }
        });
      },
    });

    this.addCommand({
      id: 'redo-board-change',
      name: t('Redo board change'),
      checkCallback: (checking) => {
        const view = app.workspace.getActiveViewOfType(KanbanView);

        if (!view || view.activeEditor) return false;

        const manager = this.stateManagers.get(view.file);

        if (!manager?.canRedo()) return false;
        if (checking) return true;

        const label = manager.lastChangeLabel('redo');
        manager.redoBoardChange().then((ok) => {
          if (ok) {
            new Notice(t('Redone: {{label}}').replace('{{label}}', label ?? ''));
          } else {
            new Notice(t('Nothing to redo'));
          }
        });
      },
    });
  }

  /**
   * Внутренний API для нативной приёмки (см. `tools/native_acceptance.py`).
   * Вызывает ровно те же функции, что и пункты меню карточки, но без модалок,
   * чтобы сценарий можно было воспроизвести из Obsidian CLI и проверить
   * наблюдаемый результат (файлы на диске), а не внутренние моки.
   */
  registerAcceptanceHooks() {
    const plugin = this;
    const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

    const boardContext = (boardPath: string) => {
      const file = plugin.app.vault.getAbstractFileByPath(boardPath);

      if (!(file instanceof TFile)) return null;

      const stateManager = plugin.stateManagers.get(file);

      if (!stateManager) return null;

      const view = plugin.getKanbanViews(window).find((v) => v.file === file) || null;

      return { file, stateManager, view };
    };

    const locate = (board: any, itemId: string): { item: any; path: number[] } | null => {
      const lanes = board?.children || [];

      for (let laneIndex = 0; laneIndex < lanes.length; laneIndex++) {
        const items = lanes[laneIndex].children || [];

        for (let itemIndex = 0; itemIndex < items.length; itemIndex++) {
          if (items[itemIndex].id === itemId) {
            return { item: items[itemIndex], path: [laneIndex, itemIndex] };
          }

          const children = items[itemIndex].children || [];

          for (let childIndex = 0; childIndex < children.length; childIndex++) {
            if (children[childIndex].id === itemId) {
              return { item: children[childIndex], path: [laneIndex, itemIndex, childIndex] };
            }
          }
        }
      }

      return null;
    };

    const summary = (boardPath: string) => {
      const ctx = boardContext(boardPath);

      if (!ctx) return null;

      const board: any = ctx.stateManager.state;

      return {
        archive: (board.data.archive || []).map((item: any) => item.data.titleRaw),
        lanes: (board.children || []).map((lane: any) => ({
          // У дорожки название лежит в `title`; `titleRaw` есть только у карточек.
          title: lane.data.title ?? lane.data.titleRaw,
          items: (lane.children || []).map((item: any) => ({
            id: item.id,
            title: item.data.titleRaw,
            // K04: видно, распознана ли ссылка на заметку и как записана её цель.
            linked: !!item.data.metadata?.fileAccessor,
            target: item.data.metadata?.fileAccessor?.target ?? null,
          })),
        })),
        maxArchiveSize: ctx.stateManager.getSetting('max-archive-size'),
      };
    };

    const withItem = (
      boardPath: string,
      itemId: string,
      run: (ctx: any, found: { item: any; path: number[] }) => any
    ) => {
      const ctx = boardContext(boardPath);

      if (!ctx) return { ok: false, error: 'board-not-open' };
      if (!ctx.view) return { ok: false, error: 'board-view-not-found' };

      const found = locate(ctx.stateManager.state, itemId);

      if (!found) return { ok: false, error: 'item-not-found' };

      return run(ctx, found);
    };

    (this as any).__acceptance = {
      version: 1,
      boards: () =>
        plugin.app.vault
          .getMarkdownFiles()
          .filter((f) => !!plugin.app.metadataCache.getFileCache(f)?.frontmatter?.[frontmatterKey])
          .map((f) => f.path),
      async openBoard(boardPath: string) {
        const file = plugin.app.vault.getAbstractFileByPath(boardPath);

        if (!(file instanceof TFile)) return false;

        const leaf = plugin.app.workspace.getLeaf(true);

        await leaf.setViewState({ type: kanbanViewType, state: { file: boardPath } } as ViewState);

        for (let attempt = 0; attempt < 60; attempt++) {
          if (plugin.stateManagers.has(file)) {
            await wait(400);
            return true;
          }
          await wait(100);
        }

        return false;
      },
      summary,
      /** B6.3: состояние настроек структуры доски. */
      boardStructureState() {
        return {
          presets: plugin.getBoardStructurePresets(),
          folder: plugin.getBoardStructureFolder(),
          template: plugin.getBoardStructureContextTemplate(),
          defaultPreset: plugin.settings['board-structure-default-preset'] || '',
        };
      },
      /** B6.3: записать настройки структуры и сохранить их как плагин. */
      async setBoardStructureSettings(next: any) {
        plugin.settings['board-structure-presets'] = normalizeBoardStructurePresets(next?.presets);
        plugin.settings['board-structure-folder'] = next?.folder ?? '';
        plugin.settings['board-structure-template'] = next?.template ?? '';
        plugin.settings['board-structure-default-preset'] = next?.defaultPreset ?? '';
        await plugin.saveSettings();

        return {
          presets: plugin.getBoardStructurePresets(),
          folder: plugin.getBoardStructureFolder(),
          template: plugin.getBoardStructureContextTemplate(),
          defaultPreset: plugin.settings['board-structure-default-preset'] || '',
        };
      },
      /** B6.3: сохранить пресет из набора дорожек. */
      async saveBoardStructurePreset(name: string, lanes: string[]) {
        const preset = plugin.upsertBoardStructurePreset(name, lanes);
        await plugin.saveSettings();

        return { preset, presets: plugin.getBoardStructurePresets() };
      },
      /** B6.3: создать доску по пресету (или по встроенной структуре). */
      async createBoardFromStructure(boardPath: string, presetIdOrStructure: any) {
        const preset =
          typeof presetIdOrStructure === 'string'
            ? findPresetById(plugin.getBoardStructurePresets(), presetIdOrStructure)
            : presetIdOrStructure;

        // `empty`/`standard` — это встроенные виды структуры, а не id пресета:
        // их нельзя терять при фолбэке, иначе пустая доска получает дорожки.
        const kind =
          typeof presetIdOrStructure === 'string'
            ? presetIdOrStructure === 'empty'
              ? 'empty'
              : 'standard'
            : 'empty';

        const result = await plugin.createBoardFromStructure(boardPath, preset || kind);

        await wait(250);

        return result;
      },
      /**
       * B6.4: выставить пресет фильтра тем же путём, что и панель фильтров.
       * Ничего не пишет в файл доски — только view-настройки и память сессии.
       */
      setCardFilter(boardPath: string, filter: any) {
        const ctx = boardContext(boardPath);

        if (!ctx || !ctx.view) return { ok: false, reason: 'board-not-open' };

        ctx.view.setCardFilter(filter);

        return { ok: true, filter: ctx.view.getCardFilter() };
      },
      cardFilterState(boardPath: string) {
        const ctx = boardContext(boardPath);

        if (!ctx || !ctx.view) return null;

        return ctx.view.getCardFilter();
      },
      /** B6.4: что реально видно в DOM — карточки и списки колонок. */
      visibleCards(boardPath: string) {
        const ctx = boardContext(boardPath);

        if (!ctx || !ctx.view) return { ok: false, reasons: 'board-not-open' };

        const container = (ctx.view as any).containerEl as HTMLElement;
        const cards = Array.from(container.querySelectorAll('[role="listitem"][data-item-id]')).map(
          (el: any) => ({
            id: el.dataset.itemId,
            title: (el.querySelector('.kanban-plugin__item-title')?.textContent || '')
              .trim()
              .slice(0, 80),
          })
        );
        const lanes = Array.from(container.querySelectorAll('[role="list"][aria-label]')).map(
          (el: any) => el.getAttribute('aria-label')
        );

        return { ok: true, cards, lanes };
      },
      /** B6.4: исходные данные карточек — для независимого расчёта ожидания. */
      cardFacts(boardPath: string) {
        const ctx = boardContext(boardPath);

        if (!ctx) return null;

        const items: any[] = [];

        (ctx.stateManager.state?.children || []).forEach((lane: any) => {
          (lane.children || []).forEach((item: any) => {
            items.push({
              id: item.id,
              title: item.data.titleRaw,
              dateISO: item.data.metadata?.date
                ? item.data.metadata.date.format('YYYY-MM-DD')
                : null,
              tags: item.data.metadata?.tags || [],
              checkChar: item.data.checkChar,
              checked: item.data.checked,
            });
          });
        });

        return {
          items,
          dateFormat: ctx.stateManager.getSetting('date-format'),
          dateDisplayFormat: ctx.stateManager.getSetting('date-display-format'),
          dateTrigger: ctx.stateManager.getSetting('date-trigger'),
        };
      },
      /** K02: число живых подписок на состояние — для проверки cleanup. */
      receivers(boardPath: string) {
        const ctx = boardContext(boardPath);

        return ctx ? (ctx.stateManager as any).stateReceivers.length : -1;
      },
      notifiers(key: string) {
        let total = 0;

        plugin.stateManagers.forEach((stateManager: any) => {
          total += (stateManager.settingsNotifiers.get(key) || []).length;
        });

        return total;
      },
      /** K03: копия карточки через тот же путь, что и пункт меню. */
      /** K05: состояние очереди превью — поколение и исход ожидания. */
      queueState(boardPath: string) {
        const ctx = boardContext(boardPath);
        const queue = (ctx?.view as any)?.previewQueue;

        if (!queue) {
          return null;
        }

        return {
          generation: queue.generation,
          isRunning: queue.isRunning,
          pending: queue.queue.length,
          outcome: queue.outcome,
        };
      },
      async duplicateItem(boardPath: string, itemId: string) {
        const ctx = boardContext(boardPath);

        if (!ctx) {
          return { ok: false, reason: 'board-not-open' };
        }

        const location = locate(ctx.stateManager.state, itemId);

        if (!location) {
          return { ok: false, reason: 'item-not-found' };
        }

        getBoardModifiers(ctx.view, ctx.stateManager).duplicateEntity(location.path as any);
        await wait(500);

        const summary = this.summary(boardPath);

        return { ok: true, summary };
      },
      async closeBoards() {
        app.workspace.detachLeavesOfType(kanbanViewType);
        await wait(600);

        return true;
      },
      async createNoteFromCard(boardPath: string, itemId: string) {
        const result = await withItem(boardPath, itemId, (ctx, found) =>
          createNoteFromCard({
            app: plugin.app,
            stateManager: ctx.stateManager,
            boardModifiers: getBoardModifiers(ctx.view, ctx.stateManager),
            path: found.path as any,
            item: found.item,
            boardLeaf: ctx.view.leaf,
          })
        );

        if (result.ok === false) return result;
        const { status, file, link, message } = result;
        return { ok: status === 'created', status, path: file?.path, link, message, summary: summary(boardPath) };
      },
      async linkCard(boardPath: string, itemId: string, targetPath: string, heading?: string) {
        const result = await withItem(boardPath, itemId, (ctx) =>
          linkCardToNoteFile({
            stateManager: ctx.stateManager,
            cardId: itemId,
            targetPath,
            heading,
          })
        );

        if (result.ok === false) return result;
        return { ok: result.status === 'linked', status: result.status, summary: summary(boardPath) };
      },
      async addDatedEntry(boardPath: string, itemId: string) {
        const result = await withItem(boardPath, itemId, (ctx) =>
          addDatedEntryToLinkedNote({
            app: plugin.app,
            stateManager: ctx.stateManager,
            cardId: itemId,
            boardLeaf: ctx.view.leaf,
          })
        );

        if (result.ok === false) return result;
        const { status, path, heading, link, reason } = result;
        return { ok: status === 'added', status, path, heading, link, reason, summary: summary(boardPath) };
      },
      async archiveItem(boardPath: string, itemId: string) {
        const result = withItem(boardPath, itemId, (ctx: any, found: any) => {
          getBoardModifiers(ctx.view, ctx.stateManager).archiveItem(found.path as any);

          return true;
        });

        if (result && (result as any).ok === false) return result;

        await wait(700);

        return { ok: true, summary: summary(boardPath) };
      },
      async setSetting(key: string, value: any) {
        (plugin.settings as any)[key] = value;
        await plugin.saveSettings();
        plugin.stateManagers.forEach((stateManager) => stateManager.forceRefresh());
        await wait(500);

        return true;
      },
    };
  }

  registerMonkeyPatches() {
    const self = this;

    this.app.workspace.onLayoutReady(() => {
      this.register(
        around((app as any).commands, {
          executeCommand(next) {
            return function (command: any) {
              const view = app.workspace.getActiveViewOfType(KanbanView);

              if (view && command?.id) {
                view.emitter.emit('hotkey', { commandId: command.id });
              }

              return next.call(this, command);
            };
          },
        })
      );
    });

    this.register(
      around(this.app.workspace, {
        // eslint-disable-next-line @typescript-eslint/ban-ts-comment
        // @ts-ignore
        setActiveLeaf(next) {
          return function (...args) {
            next.apply(this, args);
            const view = this.getActiveViewOfType(KanbanView);
            if (view?.activeEditor) {
              this.activeEditor = view.activeEditor;
            }
          };
        },
      })
    );

    // Monkey patch WorkspaceLeaf to open Kanbans with KanbanView by default
    this.register(
      around(WorkspaceLeaf.prototype, {
        // Kanbans can be viewed as markdown or kanban, and we keep track of the mode
        // while the file is open. When the file closes, we no longer need to keep track of it.
        detach(next) {
          return function () {
            const state = this.view?.getState();

            if (state?.file && self.kanbanFileModes[this.id || state.file]) {
              delete self.kanbanFileModes[this.id || state.file];
            }

            return next.apply(this);
          };
        },

        setViewState(next) {
          return function (state: ViewState, ...rest: any[]) {
            if (
              // Don't force kanban mode during shutdown
              self._loaded &&
              // If we have a markdown file
              state.type === 'markdown' &&
              state.state?.file &&
              // And the current mode of the file is not set to markdown
              self.kanbanFileModes[(this.id || state.state.file) as string] !== 'markdown'
            ) {
              // Then check for the kanban frontMatterKey
              const cache = self.app.metadataCache.getCache(state.state.file as string);

              if (cache?.frontmatter && cache.frontmatter[frontmatterKey]) {
                // If we have it, force the view type to kanban
                const newState = {
                  ...state,
                  type: kanbanViewType,
                };

                self.kanbanFileModes[state.state.file as string] = kanbanViewType;

                return next.apply(this, [newState, ...rest]);
              }
            }

            return next.apply(this, [state, ...rest]);
          };
        },
      })
    );
  }
}
