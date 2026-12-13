import { SearchComponent } from 'obsidian';

import { c } from '../components/helpers';
import {
  type SettingsScope,
  type SettingsSearchEntry,
  filterSettingsEntries,
  normalizeSettingsQuery,
} from '../helpers/settingsSearch';
import { t } from '../lang/helpers';

const labels = {
  main: 'Quick settings',
  board: 'Board',
  cards: 'Card settings',
  dates: 'Board dates',
  archive: 'Board archive',
  templates: 'Board templates',
  system: 'System settings',
} as const;
type Section = keyof typeof labels;

export type SettingsGroup = (section: Section, title: string) => HTMLElement;

// Only the initial four settings are mounted when the panel opens. On first
// navigation, mount the other controls once and keep their input state intact.
export function createSettingsPanel(
  host: HTMLElement,
  local: boolean,
  onShow: Map<HTMLElement, () => void>,
  scopeOf: (key: string) => SettingsScope,
  render: (group: SettingsGroup) => void
) {
  const toolbar = host.createDiv({ cls: c('settings-search') });
  const line = toolbar.createDiv({ cls: c('settings-search-line') });
  const search = new SearchComponent(line).setPlaceholder(t('Search settings'));
  search.inputEl.addClass(c('settings-search-input'));
  search.inputEl.setAttribute('aria-label', t('Search settings'));
  const filters = line.createEl('details', { cls: c('settings-search-filters') });
  const summary = filters.createEl('summary', { text: t('Search filters') });
  const filterList = filters.createDiv({ cls: c('settings-filter-list') });
  const actions = toolbar.createDiv({ cls: c('settings-results') });
  const notice = actions.createEl('span', {
    cls: c('settings-search-notice'),
    attr: { role: 'status' },
  });
  const clear = actions.createEl('button', {
    cls: c('settings-clear'),
    text: t('Clear search and filters'),
    attr: { type: 'button' },
  });
  actions.hidden = true;
  const nav = toolbar.createEl('nav', {
    cls: c('settings-nav'),
    attr: { 'aria-label': t('Settings sections') },
  });
  const groups: { section: Section; el: HTMLElement; title: string }[] = [];
  const sections = new Map<Section, { button: HTMLButtonElement; el: HTMLElement }>();
  const options = { onlyLocal: false, wipOnly: false, completedOnly: false };
  const filterButtons = new Map<keyof typeof options, HTMLButtonElement>();
  let current: Section = 'main';
  let query = '';
  let mounted = false;

  const group: SettingsGroup = (section, title) => {
    const el = sections.get(section).el.createDiv({ cls: c('settings-group') });
    el.createEl('h4', { text: title });
    groups.push({ el, title, section });
    return el;
  };

  function show() {
    const filtering =
      Boolean(normalizeSettingsQuery(query)) || Object.values(options).some(Boolean);
    if (!mounted && (filtering || current !== 'main')) {
      render(group);
      mounted = true;
    }
    for (const [section, { button, el }] of sections) {
      button.setAttribute('aria-pressed', String(current === section && !filtering));
      el.hidden = !filtering && current !== section;
    }
    actions.hidden = !filtering;
    if (!mounted) return;
    const rows: Array<SettingsSearchEntry & { row: HTMLElement }> = [];
    for (const { el, title, section } of groups) {
      const entries = Array.from(el.querySelectorAll<HTMLElement>('[data-kanban-setting]'));
      for (const row of entries) {
        const key = row.dataset.kanbanSetting;
        rows.push({
          key,
          row,
          scope: scopeOf(key),
          label: [
            row.dataset.searchLabel,
            row.querySelector('.setting-item-name')?.textContent,
          ].join(' '),
          description: [
            ...Array.from(
              row.querySelectorAll('.setting-item-description'),
              (node) => node.textContent
            ),
            ...(key === 'metadata-keys'
              ? Array.from(el.querySelectorAll('p'), (p) => p.textContent)
              : []),
          ].join(' '),
          tags: [
            title,
            t(labels[section]),
            ...(section === 'archive' ? ['completed'] : []),
            ...Array.from(
              row.querySelectorAll('.kanban-plugin__w2-subtask-label'),
              (item) => item.textContent
            ),
          ],
        });
      }
    }
    const result = filterSettingsEntries(rows, query, options);
    const matches = new Set(result.matched);
    for (const entry of rows) entry.row.hidden = !matches.has(entry);
    for (const { el } of groups) {
      el.hidden = filtering && !el.querySelector('[data-kanban-setting]:not([hidden])');
    }
    if (filtering) {
      for (const { el } of sections.values()) {
        el.hidden = !el.querySelector('[data-kanban-setting]:not([hidden])');
      }
    }
    for (const [el, mount] of onShow) {
      if (!el.closest('[hidden]')) {
        onShow.delete(el);
        mount();
      }
    }
    notice.setText(
      !filtering
        ? ''
        : matches.size
          ? `${t('Shown matches')}: ${matches.size} / ${result.total}`
          : t('No matching settings. Try another word or clear the filters.')
    );
  }

  function reset() {
    query = '';
    for (const [key, button] of filterButtons) {
      options[key] = false;
      button.setAttribute('aria-pressed', 'false');
    }
    filters.open = false;
    summary.setText(t('Search filters'));
    search.setValue('');
    show();
  }

  function addFilter(key: keyof typeof options, text: string) {
    const button = filterList.createEl('button', {
      text,
      attr: { type: 'button', 'aria-pressed': 'false', 'data-kanban-filter': key },
    });
    filterButtons.set(key, button);
    button.addEventListener('click', () => {
      options[key] = !options[key];
      button.setAttribute('aria-pressed', String(options[key]));
      const count = Object.values(options).filter(Boolean).length;
      summary.setText(count ? `${t('Search filters')} (${count})` : t('Search filters'));
      show();
    });
  }
  if (local) addFilter('onlyLocal', t('Only board overrides'));
  addFilter('wipOnly', t('Only WIP settings'));
  addFilter('completedOnly', t('Only completed settings'));

  for (const id of Object.keys(labels) as Section[]) {
    const title = t(labels[id]);
    const button = nav.createEl('button', {
      text: title,
      attr: { type: 'button', 'aria-pressed': String(id === current), 'data-kanban-section': id },
    });
    const el = host.createEl('section', {
      cls: c(id === 'main' ? 'settings-primary' : 'settings-section'),
      attr: { 'aria-label': title, 'data-kanban-page': id },
    });
    el.hidden = id !== current;
    sections.set(id, { button, el });
    button.addEventListener('click', () => {
      current = id;
      reset();
    });
  }
  clear.addEventListener('click', () => {
    reset();
    search.inputEl.focus();
  });
  search.onChange((value) => {
    query = value;
    show();
  });
  return {
    group,
    refreshOverrides: () => {
      if (options.onlyLocal) show();
    },
  };
}
