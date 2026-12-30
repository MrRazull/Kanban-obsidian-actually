import { Modal, Platform, type TFile } from 'obsidian';

import type KanbanPlugin from '../main';
import {
  type BindingLane,
  bindingBoardPaths,
  bindingLanes,
  bindingOption,
} from '../settings/taskBindingSettings';
import type { SourceTask } from './taskBindingSource';

type BindingTarget = { path: string; file: TFile; lane: string; laneIndex: number };
type BindingSource = { path: string; task: SourceTask; preferredBoard?: string };

function showSource(body: HTMLElement, { path, task }: BindingSource) {
  const preview = body.createDiv({ cls: 'kanban-binding-preview' });
  preview.createDiv({ cls: 'kanban-binding-title', text: task.title.trim() || 'Задача без названия' });
  const source = preview.createDiv({ cls: 'kanban-binding-source' });
  source.createSpan({ text: path });
  source.createSpan({ text: 'строка ' + (task.number + 1) });
}

/** No source or board writes here. The caller rechecks the chosen column at commit time. */
export function pickTaskBinding(
  plugin: KanbanPlugin,
  source: BindingSource
): Promise<BindingTarget | null> {
  return new Promise((resolve) => new TaskBindingPicker(plugin, source, resolve).open());
}

class TaskBindingPicker extends Modal {
  private result: BindingTarget | null = null;
  private revision = 0;
  private boardFile: TFile | null = null;
  private lanes: BindingLane[] = [];
  private board: HTMLSelectElement;
  private lane: HTMLSelectElement;
  private status: HTMLElement;
  private retry: HTMLButtonElement;
  private confirm: HTMLButtonElement;

  constructor(
    private plugin: KanbanPlugin,
    private source: BindingSource,
    private finish: (result: BindingTarget | null) => void
  ) {
    super(plugin.app);
    this.shouldRestoreSelection = true;
    this.modalEl.addClass('kanban-task-binding-modal');
  }

  private field(label: string) {
    const field = this.contentEl.createEl('label', { cls: 'kanban-binding-field' });
    field.createSpan({ text: label });
    return field.createEl('select', { cls: 'dropdown', attr: { 'aria-label': label } });
  }

  onOpen() {
    this.setTitle('Привязать задачу к доске');
    const body = this.contentEl;
    showSource(body, this.source);
    const help = body.createDiv({ cls: 'kanban-binding-help' });
    const id = this.source.task.blockId;
    help.createEl('p', {
      text: id
        ? 'В заметке уже есть идентификатор ^' + id + '. Строка останется без изменений.'
        : 'К исходной строке добавится идентификатор блока ^kt-… для связи с доской.',
    });
    help.createEl('p', {
      text: 'На доске появится карточка. Галочка в карточке и в заметке меняет одну и ту же задачу.',
    });
    this.board = this.field('Доска');
    this.lane = this.field('Колонка');
    this.status = body.createDiv({
      cls: 'kanban-binding-status',
      attr: { role: 'status', 'aria-live': 'polite' },
    });
    this.retry = body.createEl('button', { text: 'Повторить загрузку', attr: { type: 'button' } });
    this.retry.hidden = true;
    this.retry.addEventListener('click', () => void this.load());
    const footer = body.createDiv({ cls: 'kanban-binding-actions' });
    const shortcut = Platform.isMacOS ? '⌘ Enter' : 'Ctrl + Enter';
    const cancel = footer.createEl('button', { text: 'Отмена', attr: { type: 'button' } });
    cancel.addEventListener('click', () => this.close());
    this.confirm = footer.createEl('button', {
      cls: 'mod-cta',
      attr: {
        type: 'button',
        'aria-keyshortcuts': Platform.isMacOS ? 'Meta+Enter' : 'Control+Enter',
      },
    });
    this.confirm.createSpan({ text: 'Привязать' });
    this.confirm.createEl('kbd', { text: shortcut, attr: { 'aria-hidden': 'true' } });
    this.confirm.addEventListener('click', () => this.submit());
    this.scope.register(['Mod'], 'Enter', (event) => {
      if (!event.isComposing && !event.repeat) this.submit();
      return false;
    });
    this.scope.register([], 'Escape', () => {
      this.close();
      return false;
    });
    this.board.addEventListener('change', () => void this.load());
    this.lane.addEventListener('change', () => {
      this.confirm.disabled = !this.selected();
      if (!this.confirm.disabled) this.status.setText('');
    });

    const paths = bindingBoardPaths(this.plugin);
    const saved = this.source.preferredBoard || this.plugin.settings['task-link-board'];
    const initial = paths.includes(saved) ? saved : !saved && paths.length === 1 ? paths[0] : '';
    bindingOption(this.board, '', paths.length ? 'Выберите доску' : 'Нет доступных досок', true);
    for (const path of paths) bindingOption(this.board, path, path.replace(/\.md$/i, ''));
    this.board.value = initial;
    this.board.disabled = paths.length === 0;
    void this.load();
    if (!paths.length) this.status.setText('Сначала создайте доску Kanban.');
    else if (saved && !initial)
      this.status.setText('Доска по умолчанию не найдена. Выберите другую.');
    if (paths.length) this.board.focus();
    else cancel.focus();
  }

  private selected() {
    const index = this.lane.value;
    return index !== '' ? this.lanes.find((l) => String(l.index) === index) : undefined;
  }

  private async load() {
    const token = ++this.revision;
    const path = this.board.value;
    this.confirm.disabled = true;
    this.retry.hidden = true;
    this.lanes = [];
    this.boardFile = null;
    this.lane.empty();
    this.lane.disabled = true;
    bindingOption(this.lane, '', path ? 'Загрузка…' : 'Сначала выберите доску');
    this.status.setText('');
    if (!path) return;
    try {
      const { vault } = this.plugin.app;
      const file = vault.getFileByPath(path);
      const loaded = await bindingLanes(this.plugin, path, true);
      if (token !== this.revision) return;
      if (!file || file.path !== path || vault.getFileByPath(path) !== file) {
        throw new Error('Доска изменилась.');
      }
      this.boardFile = file;
      this.lanes = loaded;
      this.lane.empty();
      const saved =
        path === this.plugin.settings['task-link-board']
          ? this.plugin.settings['task-link-open']
          : '';
      const initial = saved
        ? loaded.find((l) => l.unique && l.name === saved)
        : loaded.length === 1
          ? loaded[0]
          : undefined;
      bindingOption(this.lane, '', loaded.length ? 'Выберите колонку' : 'Нет колонок', true);
      for (const lane of loaded) {
        const label = lane.unique ? lane.name : lane.name + ' · колонка ' + (lane.index + 1);
        bindingOption(this.lane, String(lane.index), label);
      }
      this.lane.value = initial ? String(initial.index) : '';
      this.lane.disabled = !loaded.length;
      this.confirm.disabled = !initial;
      if (!loaded.length)
        this.status.setText('Добавьте колонку на доску или выберите другую доску.');
      else if (saved && !initial)
        this.status.setText('Начальная колонка не найдена однозначно. Выберите колонку.');
    } catch {
      if (token !== this.revision) return;
      this.lane.empty();
      bindingOption(this.lane, '', 'Колонки недоступны');
      this.status.setText(
        'Не удалось прочитать доску. Повторите загрузку или выберите другую доску.'
      );
      this.retry.hidden = false;
    }
  }

  private submit() {
    const lane = this.selected();
    if (this.confirm.disabled || !lane || !this.board.value || !this.boardFile) return;
    this.confirm.disabled = true;
    this.result = { path: this.board.value, file: this.boardFile, lane: lane.name, laneIndex: lane.index };
    this.close();
  }

  onClose() {
    ++this.revision;
    this.contentEl.empty();
    this.finish(this.result);
  }
}

/** Navigation only. A path is selected exclusively by activating its own button. */
export function pickLinkedBoard(
  plugin: KanbanPlugin,
  source: BindingSource,
  paths: string[]
): Promise<string | null> {
  return new Promise((resolve) => {
    class LinkedBoards extends Modal {
      private picked: string | null = null;

      onOpen() {
        this.modalEl.addClass('kanban-linked-boards-modal');
        this.setTitle('На какой доске открыть задачу?');
        showSource(this.contentEl, source);
        const list = this.contentEl.createDiv({
          cls: 'kanban-linked-boards',
          attr: { role: 'group', 'aria-label': 'Связанные доски' },
        });
        const { compare } = new Intl.Collator('ru', { numeric: true });
        for (const path of paths.slice().sort(compare)) {
          const button = list.createEl('button', {
            cls: 'kanban-linked-board',
            attr: { type: 'button', 'data-path': path },
            text: path,
          });
          button.addEventListener('click', () => {
            this.picked = path;
            this.close();
          });
        }
        const footer = this.contentEl.createDiv({ cls: 'kanban-binding-actions' });
        const cancel = footer.createEl('button', { text: 'Отмена', attr: { type: 'button' } });
        cancel.addEventListener('click', () => this.close());
        this.scope.register([], 'Escape', () => {
          this.close();
          return false;
        });
        list.querySelector('button')?.focus();
      }

      onClose() {
        this.contentEl.empty();
        resolve(this.picked);
      }
    }

    new LinkedBoards(plugin.app).open();
  });
}
