import { Modal, Platform } from 'obsidian';

import type KanbanPlugin from '../main';
import {
  type BindingLane,
  bindingBoardPaths,
  bindingLanes,
  bindingOption,
} from '../settings/taskBindingSettings';

type BindingTarget = { path: string; lane: string; laneIndex: number };

/** No source or board writes here. The caller rechecks the chosen column at commit time. */
export function pickTaskBinding(
  plugin: KanbanPlugin,
  title: string
): Promise<BindingTarget | null> {
  return new Promise((resolve) => new TaskBindingPicker(plugin, title, resolve).open());
}

class TaskBindingPicker extends Modal {
  private result: BindingTarget | null = null;
  private revision = 0;
  private lanes: BindingLane[] = [];
  private board: HTMLSelectElement;
  private lane: HTMLSelectElement;
  private status: HTMLElement;
  private retry: HTMLButtonElement;
  private confirm: HTMLButtonElement;

  constructor(
    private plugin: KanbanPlugin,
    private taskTitle: string,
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
    body.createDiv({
      cls: 'kanban-binding-title',
      text: this.taskTitle.trim() || 'Задача без названия',
    });
    body.createEl('p', {
      cls: 'kanban-binding-help',
      text: 'Задача останется в исходной заметке. На доске появится связанная карточка.',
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
    const saved = this.plugin.settings['task-link-board'];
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
    this.lane.empty();
    this.lane.disabled = true;
    bindingOption(this.lane, '', path ? 'Загрузка…' : 'Сначала выберите доску');
    this.status.setText('');
    if (!path) return;
    try {
      const loaded = await bindingLanes(this.plugin, path, true);
      if (token !== this.revision) return;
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
    if (this.confirm.disabled || !lane || !this.board.value) return;
    this.confirm.disabled = true;
    this.result = { path: this.board.value, lane: lane.name, laneIndex: lane.index };
    this.close();
  }

  onClose() {
    ++this.revision;
    this.contentEl.empty();
    this.finish(this.result);
  }
}
