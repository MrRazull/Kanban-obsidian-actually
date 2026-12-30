import { Notice, TFile } from 'obsidian';
import type { Board, Item } from '../components/types';
import type KanbanPlugin from '../main';
import { getTasksPlugin, isTaskCheckCharDone } from '../parsers/helpers/inlineMetadata';
import { TaskBindingStore } from './taskBindingStore';
import { bindingTitle, itemBinding, makeBindingItem, TaskBindingRef } from './taskBindingRef';
import {
  applyTaskEdit, autoLane, parseTaskLine, readSourceTasks, replaceLine, selectSourceTask,
  SourceProblem, sourceProblemText, SourceTask, taskId,
} from './taskBindingSource';
import { pickLinkedBoard, pickTaskBinding } from './taskBindingPicker';

function matches(item: Item, ref: TaskBindingRef) {
  const found = itemBinding(item);
  return found?.blockId === ref.blockId && found.path === ref.path;
}

function locate(board: Board, ref: TaskBindingRef) {
  let card: { lane: number; index: number; item: Item } | undefined;
  board.children.forEach((lane, i) => lane.children.forEach((item, index) => {
    if (!matches(item, ref)) return;
    if (card) throw new Error('В доске две ссылки на один блок. Проверьте Markdown доски.');
    card = { lane: i, index, item };
  }));
  return card;
}

function place(board: Board, from: {lane: number; index: number; item: Item}, lane?: number, position?: number) {
  const children = board.children.slice();
  const origin = children[from.lane];
  children[from.lane] = { ...origin, children: origin.children.filter((_, n) => n !== from.index) };
  if (lane !== undefined) {
    const target = children[lane];
    const cards = target.children.slice();
    cards.splice(position ?? cards.length, 0, from.item);
    children[lane] = { ...target, children: cards };
  }
  return { ...board, children };
}

function uniqueLane(board: Board, name: string) {
  const lane = board.children.findIndex(l => l.data.title === name);
  return lane >= 0 && !board.children.some((l, i) => i !== lane && l.data.title === name) ? lane : -1;
}

function warn(e: unknown) {
  new Notice(e instanceof Error ? e.message : 'Не удалось сохранить связь с задачей.');
}

export interface MeetingBinding {
  file: TFile;
  preferredBoard: string;
  beforeWrite(markdown: string): void;
  onAnchored(before: string, after: string): void;
}

export class TaskBindings {
  readonly store: TaskBindingStore;
  private linking = false;
  private queue = Promise.resolve();

  constructor(readonly plugin: KanbanPlugin) {
    this.store = new TaskBindingStore(plugin, (board, path, rows) => {
      void this.serial(() => this.synchronize(board, path, rows)).catch(warn);
    });
  }

  private serial<T>(work: () => Promise<T>): Promise<T> {
    const next = this.queue.then(() => {
      this.plugin.runtime.assertActive();
      return work();
    });
    this.queue = next.then(() => undefined, () => undefined);
    return next;
  }

  private file(path: string) {
    const file = this.plugin.app.vault.getFileByPath(path);
    if (!file || file.path !== path || file.extension !== 'md') throw new Error('Файл недоступен. Проверьте путь к заметке.');
    return file;
  }

  private check(file: TFile, path: string) {
    this.plugin.runtime.assertActive();
    if (this.file(path) !== file) throw new Error('Файл изменился. Откройте задачу заново.');
  }

  canLink(path: string, line: string) {
    if (!parseTaskLine(line)) return false;
    const { vault, metadataCache } = this.plugin.app;
    const file = vault.getFileByPath(path);
    if (!file || file.path !== path || file.extension !== 'md') return false;
    const cache = metadataCache.getFileCache(file);
    return !!cache && !cache.frontmatter?.['kanban-plugin'] && !this.canOpen(path, line);
  }

  canOpen(path: string, line: string) {
    const blockId = taskId(line);
    return !!blockId && !!this.store.index.targets({ path, blockId })?.size;
  }

  async open(path: string, line: string) {
    const blockId = taskId(line);
    if (!blockId) return false;
    return this.openRef({path, blockId}, line);
  }

  private async readSource(ref: TaskBindingRef, file: TFile) {
    const { vault, metadataCache } = this.plugin.app;
    const text = await vault.read(file).catch(() => {
      throw new Error(sourceProblemText('unreadable', ref.blockId));
    });
    this.check(file, ref.path);
    if (metadataCache.getFileCache(file)?.frontmatter?.['kanban-plugin']) {
      throw new Error(sourceProblemText('board', ref.blockId));
    }
    const problems = new Map<string, SourceProblem>();
    const row = readSourceTasks(text, new Set([ref.blockId]), problems).get(ref.blockId);
    return { row, problem: problems.get(ref.blockId) ?? 'missing' };
  }

  private async openRef(ref: TaskBindingRef, expectedLine?: string): Promise<boolean | null> {
    const targets = this.store.index.targets(ref);
    if (!targets?.size) return false;
    const source = this.file(ref.path);
    const files = new Map([...targets].map(path => [path, this.file(path)] as const));
    const multiple = files.size > 1;
    let path = files.keys().next().value;
    if (multiple) {
      const { row } = await this.readSource(ref, source);
      if (!row || (expectedLine !== undefined && row.line !== expectedLine)) return false;
      path = await pickLinkedBoard(this.plugin, { path: ref.path, task: row }, [...files.keys()]);
      if (path === null) return null;
      expectedLine = row.line;
    }
    const file = files.get(path);
    // Both the chosen file and its binding may have changed while the picker was open.
    const valid = () => {
      this.check(source, ref.path);
      this.check(file, path);
      const current = this.store.index.targets(ref);
      return current?.has(path) && (multiple || current.size === 1);
    };
    if (!file || !valid()) return false;
    const { board } = await this.plugin.runtime.readBoard(file);
    const card = locate(board, ref);
    if (!card || !valid()) return false;
    const { row } = await this.readSource(ref, source);
    if (!row || (expectedLine !== undefined && row.line !== expectedLine) || !valid()) return false;
    return this.plugin.runtime.openLocatedCard(file, card.item.id,
      current => valid() && locate(current, ref)?.item.id === card.item.id);
  }

  async link(path: string, line: string, lineNumber: number, meeting?: MeetingBinding) {
    if (this.linking) return false;
    this.linking = true;
    try {
      await this.store.ready();
      if (meeting) this.check(meeting.file, path);
      if (this.canOpen(path, line)) return (await this.open(path, line)) === true;
      if (!this.canLink(path, line)) throw new Error('Выберите задачу в обычной заметке.');
      const source = this.file(path);
      const { vault } = this.plugin.app;
      const snapshot = await vault.read(source);
      this.check(source, path);
      meeting?.beforeWrite(snapshot);
      const task = selectSourceTask(snapshot, line, lineNumber);
      const ref = { path, blockId: task.blockId || 'kt-' + crypto.randomUUID().replace(/-/g, '').slice(0, 16) };
      try { bindingTitle(ref); }
      catch { throw new Error('В пути заметки есть символы, несовместимые со ссылкой Obsidian. Проверьте имя файла.'); }
      const target = await pickTaskBinding(this.plugin, { path, task, preferredBoard: meeting?.preferredBoard });
      if (!target) return false;
      const destination = target.file;
      this.check(destination, target.path);
      this.check(source, path);
      const manager = await this.plugin.getBoardManager(destination);
      this.check(source, path);
      if (meeting) meeting.beforeWrite(snapshot);
      if (this.canOpen(path, line)) return (await this.open(path, line)) === true;
      const validate = (board: Board) => {
        this.check(destination, target.path);
        this.check(source, path);
        if (board.children[target.laneIndex]?.data.title !== target.lane) {
          throw new Error('Колонка изменилась. Выберите её заново.');
        }
        if (board.data.archive.some(item => matches(item, ref))) {
          throw new Error('Задача уже связана с карточкой в архиве. Сначала восстановите её.');
        }
        if (locate(board, ref)) throw new Error('Эта задача уже есть на доске.');
      };
      validate(manager.state);
      const updatedLine = task.line.trimEnd() + ' ^' + ref.blockId + task.line.slice(task.line.trimEnd().length);
      let anchored: string | undefined;
      try {
        if (!task.blockId) {
          anchored = await vault.process(source, text => {
            this.check(source, path);
            if (text !== snapshot || text.includes('^' + ref.blockId)) {
              throw new Error('Заметка изменилась. Повторите привязку.');
            }
            meeting?.beforeWrite(text);
            return replaceLine(text, task, updatedLine);
          });
        } else {
          const current = await vault.read(source);
          this.check(source, path);
          if (meeting && current !== snapshot) throw new Error('Заметка изменилась. Повторите привязку.');
          selectSourceTask(current, task.line, task.number);
        }
        const saved = await manager.transact(board => {
          validate(board);
          const children = board.children.slice();
          const lane = children[target.laneIndex];
          children[target.laneIndex] = { ...lane, children: [...lane.children, makeBindingItem(manager, ref)] };
          return { ...board, children };
        }, 'Связать задачу с доской');
        if (!saved) throw new Error('Доска не сохранилась. Связь не создана.');
      } catch (e) {
        // Only undo the marker we just added when no other edit intervened.
        if (anchored) {
          try {
            await vault.process(source, text => {
              this.check(source, path);
              if (text !== anchored) throw new Error('changed');
              return snapshot;
            });
          } catch { new Notice('Доска не сохранилась. Изменения в заметке сохранены, проверьте идентификатор блока.'); }
        }
        throw e;
      }
      if (meeting && anchored) {
        try { meeting.onAnchored(snapshot, anchored); }
        catch { new Notice('Связь создана. Откройте заметку заново, чтобы увидеть изменения.'); }
      }
      new Notice('Задача связана с доской «' + destination.basename + '» · ' + target.lane);
      try {
        if (!await this.openRef(ref)) new Notice('Откройте доску, чтобы увидеть привязанную задачу.');
      } catch { new Notice('Задача сохранена. Откройте доску вручную.'); }
      return true;
    } catch (e) { warn(e); return false; }
    finally { this.linking = false; }
  }

  async goToSource(ref: TaskBindingRef) {
    try {
      const file = this.file(ref.path);
      const { row, problem } = await this.readSource(ref, file);
      // The metadata cache can point at an earlier row or one of several duplicate IDs.
      // Open the file alone for manual inspection when there is no unique checkbox.
      await this.plugin.app.workspace.getLeaf('tab').openFile(file,
        row ? { active: true, eState: { line: row.number } } : { active: true });
      if (!row) new Notice(sourceProblemText(problem, ref.blockId));
    } catch (e) { warn(e); }
  }

  async unlink(file: TFile, ref: TaskBindingRef) {
    try {
      const manager = await this.plugin.getBoardManager(file);
      const saved = await manager.transact(board => {
        const card = locate(board, ref);
        return card ? place(board, card) : null;
      }, 'Отвязать задачу от доски');
      if (saved) new Notice('Связь снята. Задача осталась в заметке.');
    } catch (e) { warn(e); }
  }

  private async write(ref: TaskBindingRef, before: SourceTask, value: string, board: TFile, origin: TFile) {
    this.check(origin, ref.path);
    if (!this.store.index.targets(ref)?.has(board.path)) throw new Error('Связь уже снята.');
    const { vault, metadataCache } = this.plugin.app;
    const updated = await vault.process(origin, text => {
      this.check(origin, ref.path);
      if (metadataCache.getFileCache(origin)?.frontmatter?.['kanban-plugin']) throw new Error('Источник уже стал доской.');
      return applyTaskEdit(text, before, value);
    });
    this.store.update(ref.path, updated, true);
  }

  private toggleValue(task: SourceTask, ref: TaskBindingRef): string {
    const value = getTasksPlugin()?.apiV1?.executeToggleTaskDoneCommand?.(task.line, ref.path);
    if (!value) throw new Error('Для изменения статуса включите плагин Tasks.');
    return value;
  }

  async change(board: TFile, ref: TaskBindingRef, task: SourceTask, mode: 'edit'|'toggle') {
    try {
      const file = this.file(ref.path);
      const api = getTasksPlugin()?.apiV1;
      if (!api) throw new Error('Включите Tasks или откройте исходную заметку.');
      const value = mode === 'edit' ? await api.editTaskLineModal(task.line, { sourcePath: ref.path })
        : this.toggleValue(task, ref);
      if (!value || value === task.line) return;
      await this.serial(() => this.write(ref, task, value, board, file));
    } catch (e) { warn(e); }
  }

  private auto(board: string) {
    const cfg = this.plugin.settings;
    const open = cfg['task-link-open'], done = cfg['task-link-done'];
    return cfg['task-link-auto'] && board === cfg['task-link-board'] && open && done && open !== done
      ? {open, done} : undefined;
  }

  private async synchronize(boardPath: string, path: string, rows: Map<string, SourceTask>) {
    const settings = this.auto(boardPath);
    if (!settings || !rows.size) return;
    const manager = await this.plugin.getBoardManager(this.file(boardPath));
    const latest = readSourceTasks(await this.plugin.app.vault.cachedRead(this.file(path)), new Set(rows.keys()));
    const done = new Map<string, boolean>();
    rows.forEach((row, id) => {
      if (row.line === latest.get(id)?.line) done.set(id, isTaskCheckCharDone(row.status, this.plugin.app));
    });
    if (!done.size) return;
    const route = (board: Board) => {
      const start = uniqueLane(board, settings.open), end = uniqueLane(board, settings.done);
      if (start < 0 || end < 0) throw new Error('Проверьте начальную и завершённую колонки в настройках Kanban.');
      const moved = new Map<number, Item[]>();
      const children = board.children.map(lane => {
        let keep: Item[];
        lane.children.forEach((card, i) => {
          const ref = itemBinding(card);
          const target = ref?.path === path && done.has(ref.blockId) &&
            autoLane(done.get(ref.blockId), lane.data.title, settings.open, settings.done);
          if (!target) { keep?.push(card); return; }
          if (!keep) keep = lane.children.slice(0, i);
          const index = target === settings.done ? end : start;
          if (!moved.has(index)) moved.set(index, []);
          moved.get(index).push(card);
        });
        return keep ? { ...lane, children: keep } : lane;
      });
      if (!moved.size) return null;
      moved.forEach((cards, i) => {
        children[i] = { ...children[i], children: children[i].children.concat(cards) };
      });
      return { ...board, children };
    };
    if (manager.state && !route(manager.state) && manager.getAView()) return;
    await manager.transact(board => this.auto(boardPath) ? route(board) : null, 'Переместить связанные задачи');
  }

  async move(file: TFile, ref: TaskBindingRef, lane: number, title: string, position?: number) {
    try {
      await this.serial(async () => {
        const {manager, board} = await this.plugin.runtime.readBoard(file);
        const card = locate(board, ref);
        if (!card || board.children[lane]?.data.title !== title) throw new Error('Доска изменилась. Выберите колонку заново.');
        if (card.lane === lane) return;
        const settings = this.auto(file.path);
        let source: TFile, previous: SourceTask, next: string;
        if (settings && (title === settings.done || board.children[card.lane].data.title === settings.done)) {
          if (uniqueLane(board, settings.done) < 0 || uniqueLane(board, settings.open) < 0) {
            throw new Error('Проверьте названия колонок в настройках Kanban.');
          }
          source = this.file(ref.path);
          const raw = await this.plugin.app.vault.read(source);
          previous = readSourceTasks(raw, new Set([ref.blockId])).get(ref.blockId);
          if (!previous) throw new Error('Не удалось найти исходную задачу.');
          const shouldComplete = title === settings.done;
          if (isTaskCheckCharDone(previous.status, this.plugin.app) !== shouldComplete) {
            next = this.toggleValue(previous, ref);
            const result = parseTaskLine(next);
            if (!result || isTaskCheckCharDone(result.status, this.plugin.app) !== shouldComplete) {
              throw new Error('Для этого статуса или повтора измените задачу через Tasks.');
            }
            applyTaskEdit(raw, previous, next);
          }
        }
        const saved = await manager.transact(current => {
          const found = locate(current, ref);
          if (found?.lane !== card.lane || current.children[lane]?.data.title !== title) {
            throw new Error('Доска изменилась. Повторите перенос.');
          }
          return place(current, found, lane, position);
        }, 'Переместить связанную задачу');
        if (saved && next) {
          try { await this.write(ref, previous, next, file, source); }
          catch (error) {
            const restored = await manager.transact(current => {
              const found = locate(current, ref);
              if (found?.lane !== lane || current.children[card.lane]?.data.title !== board.children[card.lane].data.title) return null;
              return place(current, found, card.lane, card.index);
            }, 'Вернуть задачу после конфликта');
            if (!restored) new Notice('Статус не сохранился. Проверьте колонку карточки.');
            throw error;
          }
        }
      });
    } catch (e) { warn(e); }
  }
}
