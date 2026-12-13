import { Setting, type ToggleComponent } from 'obsidian';

import type { SettingsManager } from '../Settings';
import type KanbanPlugin from '../main';

export function bindingBoardPaths(plugin: KanbanPlugin): string[] {
  const { compare } = new Intl.Collator('ru', { numeric: true });
  return plugin.runtime
    .boardFiles()
    .map((file) => file.path)
    .sort(compare);
}

export interface BindingLane {
  name: string;
  index: number;
  unique: boolean;
}

export async function bindingLanes(
  plugin: KanbanPlugin,
  path: string,
  preview = false
): Promise<BindingLane[]> {
  const file = plugin.app.vault.getFileByPath(path);
  if (!file) throw new Error('Доска не найдена.');
  // The settings tab only needs the snapshot, not an active board view.
  const board = preview
    ? await plugin.readIndexBoard(file, path)
    : (await plugin.runtime.readBoard(file)).board;
  const names = board.children.map((lane) => lane.data.title);
  const counts = new Map<string, number>();
  for (const name of names) counts.set(name, (counts.get(name) || 0) + 1);
  return names
    .map((name, index) => ({ name, index, unique: counts.get(name) === 1 }))
    .filter((lane) => lane.name.trim());
}

export function bindingOption(
  select: HTMLSelectElement,
  value: string,
  text: string,
  disabled = false
) {
  const option = select.createEl('option', { text });
  option.value = value;
  option.disabled = disabled;
}

type Key = 'task-link-board' | 'task-link-open' | 'task-link-done' | 'task-link-auto';

export function renderTaskBindingSettings(group: HTMLElement, manager: SettingsManager) {
  const { plugin } = manager;
  group.addClass('kanban-task-link-settings');
  const container = group.createEl('details');
  const summary = container.createEl('summary');
  summary.createSpan({ text: 'Доска и перемещение по статусу' });
  const state = summary.createSpan({ cls: 'kanban-binding-summary' });
  const updateSummary = () => {
    const path = manager.settings['task-link-board'];
    const mode = manager.settings['task-link-auto'] === true ? 'Автоматически' : 'Вручную';
    state.setText(path ? path.replace(/\.md$/i, '') + ' · ' + mode : 'Выбор при привязке');
  };
  updateSummary();
  const row = (key: Key, label: string) => {
    const field = new Setting(container).setName(label);
    field.settingEl.dataset.kanbanSetting = key;
    field.settingEl.dataset.searchLabel =
      'Привязка Tasks доска по умолчанию начальная колонка для завершённых автоперемещение перемещать при смене статуса';
    return field;
  };
  const dropdown = (setting: Setting) =>
    setting.controlEl.createEl('select', {
      cls: 'dropdown',
      attr: { 'aria-label': setting.nameEl.textContent },
    });
  const board = dropdown(
    row('task-link-board', 'Доска по умолчанию').setDesc(
      'При привязке можно выбрать другую доску. Задача останется в своей заметке.'
    )
  );
  const open = dropdown(row('task-link-open', 'Начальная колонка'));
  const done = dropdown(row('task-link-done', 'Колонка для завершённых'));
  const autoRow = row('task-link-auto', 'Перемещать при смене статуса');
  const status = container.createEl('p', {
    cls: 'setting-item-description',
    attr: { role: 'status' },
  });
  const retry = container.createEl('button', {
    text: 'Повторить загрузку',
    attr: { type: 'button' },
  });
  retry.hidden = true;
  let auto: ToggleComponent;
  let syncing = false;
  let revision = 0;
  let lanes: BindingLane[] = [];
  const valid = () =>
    !!board.value &&
    !!open.value &&
    !!done.value &&
    open.value !== done.value &&
    [open.value, done.value].every((name) => lanes.some((l) => l.unique && l.name === name));

  function refresh() {
    updateSummary();
    const ready = valid();
    const enabled = manager.settings['task-link-auto'] === true;
    syncing = true;
    auto.setValue(enabled);
    auto.setDisabled(!ready && !enabled);
    syncing = false;
    autoRow.setDesc(
      ready
        ? 'Только на выбранной доске. Завершённые задачи перейдут в колонку для завершённых, открытые повторно вернутся в начальную.'
        : 'Для автоперемещения выберите доску и две разные колонки с уникальными названиями.'
    );
  }

  autoRow.addToggle((toggle) => {
    auto = toggle;
    toggle.toggleEl.setAttribute('aria-label', 'Перемещать при смене статуса');
    toggle.onChange((value) => {
      if (syncing) return;
      if (!value || valid()) manager.applySettingsUpdate({ 'task-link-auto': { $set: value } });
      refresh();
    });
  });
  let paths: string[] | undefined;
  // Keep the labels searchable without enumerating the vault or reading a board on tab open.
  const expand = () => {
    if (!container.open || paths) return;
    paths = bindingBoardPaths(plugin);
    const initial = manager.settings['task-link-board'] || '';
    bindingOption(board, '', 'Спрашивать при привязке');
    for (const path of paths) bindingOption(board, path, path.replace(/\.md$/i, ''));
    if (initial && !paths.includes(initial))
      bindingOption(board, initial, initial + ' · не найдена', true);
    board.value = initial;
    void load();
  };
  container.addEventListener('toggle', expand);

  function fill(select: HTMLSelectElement, empty: string, name: string) {
    select.empty();
    bindingOption(select, '', empty);
    for (const lane of lanes) {
      bindingOption(
        select,
        lane.unique ? lane.name : '',
        lane.unique ? lane.name : lane.name + ' · повторяется',
        !lane.unique
      );
    }
    const matched = name && lanes.some((l) => l.unique && l.name === name);
    select.value = matched ? name : '';
    select.disabled = !lanes.some((lane) => lane.unique);
    return !!name && !matched;
  }

  async function load() {
    const path = board.value;
    const token = ++revision;
    lanes = [];
    retry.hidden = true;
    status.setText(
      !paths.length ? 'В хранилище пока нет досок Kanban.' : path ? 'Загружаю колонки…' : ''
    );
    fill(open, 'Выберите доску', '');
    fill(done, 'Выберите доску', '');
    refresh();
    if (!path) return;
    try {
      const loaded = await bindingLanes(plugin, path, true);
      if (token !== revision) return;
      lanes = loaded;
      const lostOpen = fill(open, 'Выбирать при привязке', manager.settings['task-link-open']);
      const lostDone = fill(done, 'Не выбрана', manager.settings['task-link-done']);
      status.setText(
        !lanes.length
          ? 'Сначала добавьте колонку на доску.'
          : lostOpen || lostDone
            ? 'Колонка переименована или повторяется. Выберите её заново.'
            : lanes.some((l) => !l.unique)
              ? 'Для настроек переименуйте одноимённые колонки на доске.'
              : ''
      );
      refresh();
    } catch {
      if (token !== revision) return;
      status.setText('Не удалось прочитать доску. Проверьте файл или выберите другую доску.');
      retry.hidden = false;
    }
  }
  retry.addEventListener('click', () => void load());
  board.addEventListener('change', () => {
    manager.applySettingsUpdate({
      'task-link-board': { $set: board.value },
      'task-link-auto': { $set: false },
      'task-link-open': { $set: '' },
      'task-link-done': { $set: '' },
    });
    void load();
  });
  for (const select of [open, done])
    select.addEventListener('change', () => {
      manager.applySettingsUpdate({
        'task-link-open': { $set: open.value },
        'task-link-done': { $set: done.value },
        'task-link-auto': { $set: valid() && manager.settings['task-link-auto'] === true },
      });
      status.setText(
        open.value && open.value === done.value ? 'Для автоперемещения нужны разные колонки.' : ''
      );
      refresh();
    });
  return () => {
    container.removeEventListener('toggle', expand);
    revision++;
  };
}
