import { TFile } from 'obsidian';
import type KanbanPlugin from '../main';
import { TaskBindingIndex, refKey } from './taskBindingIndex';
import type { TaskBindingRef } from './taskBindingRef';
import { readSourceTasks, SourceTask } from './taskBindingSource';

type Listener = (row: SourceTask | null) => void;
type SourceView = {
  rows: Map<string, SourceTask | null>;
  listeners: Map<string, Set<Listener>>;
  revision: number;
  queued: boolean;
};

export class TaskBindingStore {
  readonly index = new TaskBindingIndex();
  private views = new Map<string, SourceView>();
  private lastStatus = new WeakMap<TaskBindingRef, string>();
  private active = true;
  private baseline?: Promise<void>;
  private changedBoards = new Map<string, Set<() => void>>();

  constructor(
    private plugin: KanbanPlugin,
    private onSource: (board: string, path: string, rows: Map<string, SourceTask | null>) => void
  ) {}

  install() {
    const { app } = this.plugin;
    this.plugin.registerEvent(app.metadataCache.on('changed', (file, data, cache) => {
      if (!this.active) return;
      if (cache.frontmatter?.['kanban-plugin']) {
        this.index.update(file.path, data);
        return;
      }
      this.index.remove(file.path);
      if (this.views.has(file.path) || this.index.ids(file.path)) this.update(file.path, data, true);
    }));
    this.plugin.registerEvent(app.vault.on('delete', file => this.forget(file.path)));
    this.plugin.registerEvent(app.vault.on('rename', (file, oldPath) => {
      this.forget(oldPath);
      if (file instanceof TFile && file.extension === 'md') {
        void this.seed(file).catch(() => undefined);
      }
    }));
    app.workspace.onLayoutReady(() => {
      if (this.active) void this.ready().catch(() => undefined);
    });
  }

  ready() {
    if (!this.baseline) this.baseline = this.bootstrap();
    return this.baseline;
  }

  private async bootstrap() {
    // Metadata only for ordinary files. Read at most one candidate board at a time.
    for (const board of this.plugin.runtime.boardFiles()) {
      if (!this.active) return;
      await this.seed(board);
    }
  }

  private async seed(board: TFile) {
    const { vault, metadataCache } = this.plugin.app;
    const cache = metadataCache.getFileCache(board);
    if (!cache?.frontmatter?.['kanban-plugin'] || !cache.links?.some(link => link.link.includes('#^'))) return;
    const path = board.path, time = board.stat.mtime;
    const data = await vault.cachedRead(board);
    if (this.active && time === board.stat.mtime && vault.getFileByPath(path) === board) this.index.update(path, data);
  }

  private forget(path: string) {
    this.index.remove(path);
    if (this.views.has(path)) this.update(path, '', false);
  }

  observeBoard(path: string, notify: () => void) {
    let watchers = this.changedBoards.get(path);
    if (!watchers) this.changedBoards.set(path, watchers = new Set());
    watchers.add(notify);
    return () => {
      watchers.delete(notify);
      if (!watchers.size) this.changedBoards.delete(path);
    };
  }

  current(ref: TaskBindingRef) {
    return this.views.get(ref.path)?.rows.get(ref.blockId);
  }

  watch(ref: TaskBindingRef, listener: Listener) {
    const { path, blockId } = ref;
    let view = this.views.get(path);
    if (!view) this.views.set(path, view = { rows: new Map(), listeners: new Map(), revision: 0, queued: false });
    let group = view.listeners.get(blockId);
    if (!group) view.listeners.set(blockId, group = new Set());
    group.add(listener);
    if (view.rows.has(blockId)) listener(view.rows.get(blockId));
    else if (!view.queued) {
      // Batch all cards from the same note mounted in one render.
      view.queued = true;
      queueMicrotask(() => {
        if (this.views.get(path) !== view) return;
        view.queued = false;
        const generation = ++view.revision;
        const file = this.plugin.app.vault.getFileByPath(path);
        const load = file ? this.plugin.app.vault.cachedRead(file) : Promise.resolve('');
        void load.catch(() => '').then(text => {
          if (this.views.get(path) === view && generation === view.revision) this.update(path, text, false);
        });
      });
    }
    return () => {
      group.delete(listener);
      if (!group.size) { view.listeners.delete(blockId); view.rows.delete(blockId); }
      if (!view.listeners.size) this.views.delete(path);
    };
  }

  update(path: string, text: string, changed: boolean) {
    const view = this.views.get(path);
    const settings = this.plugin.settings;
    const auto = changed && settings['task-link-auto'] && settings['task-link-board'];
    if (!view && !auto) return;
    const ids = new Set(view?.listeners.keys());
    if (auto) this.index.ids(path)?.forEach(blockId => {
      if (this.index.targets({path, blockId})?.has(auto)) ids.add(blockId);
    });
    if (!ids.size) return;
    const rows = readSourceTasks(text, ids);
    const touched = new Set<string>();
    const forAuto = new Map<string, SourceTask>();
    if (view) view.revision++;
    for (const blockId of ids) {
      const current = rows.get(blockId) || null;
      const previous = view?.rows.get(blockId);
      const boards = this.index.targets({path,blockId});
      if (auto && current && boards?.has(auto)) {
        const key = this.index.refs(auto)?.get(refKey({ path, blockId }));
        if (key) {
          const previousStatus = previous?.status ?? this.lastStatus.get(key);
          if (current.status !== previousStatus) forAuto.set(blockId, current);
          this.lastStatus.set(key, current.status);
        }
      }
      if (!view?.listeners.has(blockId) || (previous !== undefined && current?.line === previous?.line)) continue;
      view.rows.set(blockId, current);
      view.listeners.get(blockId).forEach(notify => notify(current));
      boards?.forEach(board => touched.add(board));
    }
    touched.forEach(board => this.changedBoards.get(board)?.forEach(notify => notify()));
    if (forAuto.size && auto) this.onSource(auto, path, forAuto);
  }

  dispose() {
    this.active = false;
    this.index.clear();
    this.views.clear();
    this.changedBoards.clear();
  }
}
