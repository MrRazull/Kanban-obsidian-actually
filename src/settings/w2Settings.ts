/**
 * Волна 2 — схема настроек (поток B).
 *
 * Единственный источник правды по новым ключам: типы, документированные
 * дефолты, валидация путей, сериализация `subtask-display` и каталог строк UI.
 * Каталог `W2_SETTINGS_CATALOG` одновременно кормит панель настроек и таблицу
 * в README, поэтому подписи и описания не расходятся.
 *
 * Правила:
 *  - модуль чистый (без импортов `obsidian`), чтобы его можно было тестировать
 *    в `node --test`;
 *  - новые ключи по умолчанию поведение не меняют (D31): дефолты ниже — это то,
 *    что видит код, когда ключа нет ни в `data.json`, ни в блоке доски;
 *  - каждый ключ существует глобально и переопределяется на доске (D36).
 *
 * Контракт: `design/W2-CONTRACT.md` §1. Решения: D31, D36–D42.
 */

import type { Lang } from '../lang/locale/en';
import type { NamedCardView } from '../helpers/namedCardViews';

export type CardCreationDateMode = 'off' | 'on';
export type FocusMode = 'off' | 'collapse' | 'hide';
export type SwimlaneGroupBy = 'none' | 'tag' | 'date' | 'assignee' | 'priority' | 'tag+date';
export type BoardStyle = 'classic' | 'refined' | 'lines' | 'panels';

/** Четыре независимых переключателя подзадач (D42). Дефолт — всё выключено. */
export interface SubtaskDisplay {
  indicator: boolean;
  cardCheckbox: boolean;
  subtaskText: boolean;
  subtaskCheckbox: boolean;
}

export interface KanbanCardTemplate {
  id: string;
  name: string;
  body: string;
}

/** Новые ключи в глобальных настройках (`data.json`) и в блоке настроек доски. */
export interface W2KanbanSettings {
  'kanban-data-folder'?: string;
  'kanban-journal-enabled'?: boolean;
  'kanban-journal-path'?: string;
  'kanban-reports-folder'?: string;
  'kanban-snapshots-folder'?: string;
  'kanban-presets-path'?: string;
  'kanban-presets-by-section'?: boolean;
  'kanban-presets-section-map'?: Record<string, string>;
  'kanban-card-templates'?: KanbanCardTemplate[];
  'kanban-saved-views'?: NamedCardView[];
  'board-style'?: BoardStyle;
  'board-workflow-ui'?: boolean;
  'targeted-settings-write'?: boolean;
  'card-creation-date'?: CardCreationDateMode;
  'card-creation-date-format'?: string;
  'archive-done-after-days'?: number;
  'archive-done-auto'?: boolean;
  'lane-overdue-counter'?: boolean;
  'lane-overdue-threshold-days'?: number;
  'focus-mode'?: FocusMode;
  'focus-mode-manual-list'?: string[];
  'swimlane-group-by'?: SwimlaneGroupBy;
  'card-color-by-priority'?: boolean;
  'subtask-display'?: SubtaskDisplay;
}

/**
 * Подмножество новых ключей, которое является состоянием отображения (D31):
 * живёт в layout Obsidian (`KanbanViewSettings`), а не в файле доски.
 */
export interface W2ViewSettings {
  'focus-mode'?: FocusMode;
  'focus-mode-manual-list'?: string[];
  'swimlane-group-by'?: SwimlaneGroupBy;
  'lane-overdue-counter'?: boolean;
  'lane-overdue-threshold-days'?: number;
  'card-color-by-priority'?: boolean;
  'subtask-display'?: SubtaskDisplay;
}

export const W2_SETTING_KEYS = [
  'kanban-data-folder',
  'kanban-journal-enabled',
  'kanban-journal-path',
  'kanban-reports-folder',
  'kanban-snapshots-folder',
  'kanban-presets-path',
  'kanban-presets-by-section',
  'kanban-presets-section-map',
  'kanban-card-templates',
  'kanban-saved-views',
  'board-style',
  'board-workflow-ui',
  'targeted-settings-write',
  'card-creation-date',
  'card-creation-date-format',
  'archive-done-auto',
  'archive-done-after-days',
  'lane-overdue-counter',
  'lane-overdue-threshold-days',
  'focus-mode',
  'focus-mode-manual-list',
  'swimlane-group-by',
  'card-color-by-priority',
  'subtask-display',
] as const;

export type W2SettingKey = (typeof W2_SETTING_KEYS)[number];

/** Only controls with an implemented consumer are actionable. Reserved schema
 * keys remain compatible with saved JSON until their features are delivered. */
export const W2_IMPLEMENTED_SETTING_KEYS: readonly W2SettingKey[] = [
  'kanban-data-folder',
  'kanban-journal-enabled',
  'kanban-journal-path',
  'kanban-reports-folder',
  'kanban-snapshots-folder',
  'kanban-presets-path',
  'kanban-presets-by-section',
  'kanban-presets-section-map',
  'kanban-card-templates',
  'kanban-saved-views',
  'board-style',
  'board-workflow-ui',
  'targeted-settings-write',
  'card-creation-date',
  'card-creation-date-format',
  'archive-done-after-days',
  'archive-done-auto',
  'lane-overdue-counter',
  'lane-overdue-threshold-days',
  'focus-mode',
  'focus-mode-manual-list',
  'swimlane-group-by',
  'card-color-by-priority',
  'subtask-display',
];

export const W2_VIEW_SETTING_KEYS = [
  'focus-mode',
  'focus-mode-manual-list',
  'swimlane-group-by',
  'lane-overdue-counter',
  'lane-overdue-threshold-days',
  'card-color-by-priority',
  'subtask-display',
] as const;

export type W2ViewSettingKey = (typeof W2_VIEW_SETTING_KEYS)[number];

export const W2_DEFAULT_DATA_FOLDER = 'Kanban';
export const W2_DEFAULT_JOURNAL_FILE = 'board-history.jsonl';
export const W2_DEFAULT_JOURNAL_ENABLED = false;
export const W2_DEFAULT_REPORTS_FOLDER = 'reports';
export const W2_DEFAULT_SNAPSHOTS_FOLDER = 'snapshots';
export const W2_DEFAULT_PRESETS_FILE = 'presets.md';
export const W2_DEFAULT_CARD_CREATION_DATE: CardCreationDateMode = 'off';
export const W2_DEFAULT_CARD_CREATION_DATE_FORMAT = '➕ YYYY-MM-DD';
export const W2_DEFAULT_BOARD_STYLE: BoardStyle = 'classic';
export const W2_DEFAULT_ARCHIVE_DONE_AFTER_DAYS = 30;
export const W2_DEFAULT_ARCHIVE_DONE_AUTO = false;
export const W2_DEFAULT_LANE_OVERDUE_THRESHOLD_DAYS = 0;
export const W2_DEFAULT_FOCUS_MODE: FocusMode = 'off';
export const W2_DEFAULT_SWIMLANE_GROUP_BY: SwimlaneGroupBy = 'none';

export const W2_EMPTY_SUBTASK_DISPLAY: SubtaskDisplay = {
  indicator: false,
  cardCheckbox: false,
  subtaskText: false,
  subtaskCheckbox: false,
};

/**
 * Документированные дефолты всех новых ключей. Значения для пяти
 * необязательных путей — `undefined`: путь по умолчанию вычисляется от
 * `kanban-data-folder` (см. `getDefaultW2KanbanSettings`).
 */
export function getDefaultW2KanbanSettings(): W2KanbanSettings {
  return {
    'kanban-data-folder': W2_DEFAULT_DATA_FOLDER,
    'kanban-journal-enabled': W2_DEFAULT_JOURNAL_ENABLED,
    'kanban-journal-path': undefined,
    'kanban-reports-folder': undefined,
    'kanban-snapshots-folder': undefined,
    'kanban-presets-path': undefined,
    'kanban-presets-by-section': false,
    'kanban-presets-section-map': {},
    // Omitted intentionally: absence selects the four built-in templates.
    'kanban-saved-views': [],
    'board-style': W2_DEFAULT_BOARD_STYLE,
    'board-workflow-ui': false,
    'targeted-settings-write': true,
    'card-creation-date': W2_DEFAULT_CARD_CREATION_DATE,
    'card-creation-date-format': W2_DEFAULT_CARD_CREATION_DATE_FORMAT,
    'archive-done-auto': W2_DEFAULT_ARCHIVE_DONE_AUTO,
    'archive-done-after-days': W2_DEFAULT_ARCHIVE_DONE_AFTER_DAYS,
    'lane-overdue-counter': false,
    'lane-overdue-threshold-days': W2_DEFAULT_LANE_OVERDUE_THRESHOLD_DAYS,
    'focus-mode': W2_DEFAULT_FOCUS_MODE,
    'focus-mode-manual-list': [],
    'swimlane-group-by': W2_DEFAULT_SWIMLANE_GROUP_BY,
    'card-color-by-priority': false,
    'subtask-display': { ...W2_EMPTY_SUBTASK_DISPLAY },
  };
}

export function getDefaultW2Setting<K extends W2SettingKey>(key: K): W2KanbanSettings[K] {
  return getDefaultW2KanbanSettings()[key];
}

/**
 * Дефолтные пути плагина считаются от `kanban-data-folder` (D37), поэтому
 * переопределять их не обязательно.
 */
export function getDefaultW2Paths(dataFolder?: unknown) {
  const base = normalizeVaultPath(dataFolder).value || W2_DEFAULT_DATA_FOLDER;

  return {
    dataFolder: base,
    journalPath: joinVaultPath(base, W2_DEFAULT_JOURNAL_FILE),
    reportsFolder: joinVaultPath(base, W2_DEFAULT_REPORTS_FOLDER),
    snapshotsFolder: joinVaultPath(base, W2_DEFAULT_SNAPSHOTS_FOLDER),
    presetsPath: joinVaultPath(base, W2_DEFAULT_PRESETS_FILE),
  };
}

function joinVaultPath(base: string, child: string): string {
  return base ? `${base}/${child}` : child;
}

// ─── Валидация путей ────────────────────────────────────────────────────────

export type W2PathProblem =
  | 'not-a-string'
  | 'empty'
  | 'absolute'
  | 'backslash'
  | 'parent-segment'
  | 'home-shorthand'
  | 'nul-byte';

export interface W2PathCheck {
  ok: boolean;
  /** Нормализованный путь при `ok === true`, иначе `''`. */
  value: string;
  reason?: W2PathProblem;
}

/**
 * Нормализация пути к папке/файлу плагина.
 *
 * Разрешён только относительный путь от корня vault: `/`, без `..`,
 * без буквы диска и без обратных слэшей (контракт §1). Лишние `./`,
 * повторные и хвостовые слэши убираются. Невалидный ввод не бросает
 * исключение — вызывающий код игнорирует значение и берёт дефолт.
 */
export function normalizeVaultPath(raw: unknown): W2PathCheck {
  if (typeof raw !== 'string') return { ok: false, value: '', reason: 'not-a-string' };

  const trimmed = raw.trim();

  if (!trimmed) return { ok: false, value: '', reason: 'empty' };
  if (trimmed.includes('\0')) return { ok: false, value: '', reason: 'nul-byte' };
  if (trimmed.includes('\\')) return { ok: false, value: '', reason: 'backslash' };
  if (trimmed.startsWith('~')) return { ok: false, value: '', reason: 'home-shorthand' };
  if (trimmed.startsWith('/') || trimmed.startsWith('\\')) {
    return { ok: false, value: '', reason: 'absolute' };
  }
  // `C:/foo`, `C:foo` — тоже абсолютный путь.
  if (/^[a-zA-Z]:/.test(trimmed)) return { ok: false, value: '', reason: 'absolute' };

  const segments = trimmed
    .split('/')
    .map((segment) => segment.trim())
    .filter((segment) => segment.length > 0 && segment !== '.');

  if (segments.some((segment) => segment === '..')) {
    return { ok: false, value: '', reason: 'parent-segment' };
  }

  if (!segments.length) return { ok: false, value: '', reason: 'empty' };

  return { ok: true, value: segments.join('/') };
}

export function isValidW2Path(raw: unknown): boolean {
  return normalizeVaultPath(raw).ok;
}

/**
 * Нормализовать пользовательский путь или взять дефолт. Невалидное значение
 * игнорируется и пишется в консоль один раз на пару «ключ + причина» (§1).
 */
export function resolveW2Path(raw: unknown, fallback: string, key?: W2SettingKey): string {
  const checked = normalizeVaultPath(raw);

  if (checked.ok) return checked.value;
  if (raw === undefined || raw === null || raw === '') return fallback;

  if (key) reportW2SettingProblem(key, `invalid-path:${checked.reason}`);
  return fallback;
}

/** Сообщение о невалидном значении — не чаще одного раза на пару «ключ + причина». */
const warnedSettings = new Set<string>();

export function reportW2SettingProblem(key: string, reason: string): boolean {
  const id = `${key}|${reason}`;

  if (warnedSettings.has(id)) return false;

  warnedSettings.add(id);
  try {
    console.warn(`[Kanban] Настройка «${key}»: значение проигнорировано (${reason}).`);
  } catch (_) {
    // Консоль может быть недоступна в тестах — сам учёт предупреждений важнее.
  }

  return true;
}

export function getW2WarningCount(): number {
  return warnedSettings.size;
}

export function resetW2Warnings(): void {
  warnedSettings.clear();
}

export type KanbanCardTemplatesParseResult =
  | { ok: true; value: KanbanCardTemplate[] }
  | { ok: false; reason: 'invalid-json' | 'not-an-array' | 'invalid-template' | 'duplicate-id' };

/** Validate the hidden P2.5 JSON field before it is enabled in the Settings UI. */
export function parseKanbanCardTemplates(raw: unknown): KanbanCardTemplatesParseResult {
  let parsed = raw;

  if (typeof raw === 'string') {
    try {
      parsed = JSON.parse(raw);
    } catch (_) {
      return { ok: false, reason: 'invalid-json' };
    }
  }

  if (!Array.isArray(parsed)) return { ok: false, reason: 'not-an-array' };

  const ids = new Set<string>();
  const templates: KanbanCardTemplate[] = [];

  for (const item of parsed) {
    if (!isPlainObject(item)) return { ok: false, reason: 'invalid-template' };

    const id = typeof item.id === 'string' ? item.id.trim() : '';
    const name = typeof item.name === 'string' ? item.name.trim() : '';
    const body = typeof item.body === 'string' ? item.body : '';

    if (!id || !name || !body.trim()) return { ok: false, reason: 'invalid-template' };
    if (ids.has(id)) return { ok: false, reason: 'duplicate-id' };

    ids.add(id);
    templates.push({ id, name, body });
  }

  return { ok: true, value: templates };
}

export function formatKanbanCardTemplatesText(raw: unknown): string {
  return Array.isArray(raw) ? JSON.stringify(raw, null, 2) : '';
}

// ─── subtask-display ────────────────────────────────────────────────────────

const SUBTASK_FIELDS: (keyof SubtaskDisplay)[] = [
  'indicator',
  'cardCheckbox',
  'subtaskText',
  'subtaskCheckbox',
];

/** Привести произвольное значение к полному объекту из четырёх булевых полей. */
export function normalizeSubtaskDisplay(input: unknown): SubtaskDisplay {
  const source = isPlainObject(input) ? (input as Record<string, unknown>) : {};
  const result = { ...W2_EMPTY_SUBTASK_DISPLAY };

  SUBTASK_FIELDS.forEach((field) => {
    result[field] = source[field] === true;
  });

  return result;
}

/** Значение для записи в настройки: всегда все четыре поля, всегда boolean. */
export function serializeSubtaskDisplay(input: unknown): SubtaskDisplay {
  return normalizeSubtaskDisplay(input);
}

/**
 * Разобрать значение из файла настроек или из строки JSON. Мусор (битый JSON,
 * массив, число) даёт дефолт — «всё выключено» — и не ломает доску.
 */
export function parseSubtaskDisplay(raw: unknown): SubtaskDisplay {
  if (typeof raw === 'string') {
    const trimmed = raw.trim();

    if (!trimmed) return { ...W2_EMPTY_SUBTASK_DISPLAY };

    try {
      return normalizeSubtaskDisplay(JSON.parse(trimmed));
    } catch (_) {
      return { ...W2_EMPTY_SUBTASK_DISPLAY };
    }
  }

  return normalizeSubtaskDisplay(raw);
}

export function isSubtaskDisplayEnabled(value: unknown): boolean {
  const normalized = normalizeSubtaskDisplay(value);

  return SUBTASK_FIELDS.some((field) => normalized[field]);
}

// ─── числа, перечисления, карта разделов ────────────────────────────────────

/** Целое неотрицательное число; мусор и отрицательные значения → дефолт. */
export function normalizeNonNegativeInt(raw: unknown, fallback: number): number {
  const parsed =
    typeof raw === 'number' ? raw : typeof raw === 'string' ? Number.parseInt(raw.trim(), 10) : NaN;

  if (!Number.isFinite(parsed) || parsed < 0) return fallback;

  return Math.trunc(parsed);
}

export function normalizeArchiveDoneAfterDays(raw: unknown): number {
  return normalizeNonNegativeInt(raw, W2_DEFAULT_ARCHIVE_DONE_AFTER_DAYS);
}

export function normalizeLaneOverdueThresholdDays(raw: unknown): number {
  return normalizeNonNegativeInt(raw, W2_DEFAULT_LANE_OVERDUE_THRESHOLD_DAYS);
}

export function normalizeCardCreationDate(raw: unknown): CardCreationDateMode {
  return raw === 'on' ? 'on' : W2_DEFAULT_CARD_CREATION_DATE;
}

export function normalizeFocusMode(raw: unknown): FocusMode {
  return raw === 'collapse' || raw === 'hide' ? raw : W2_DEFAULT_FOCUS_MODE;
}

export function normalizeBoardStyle(raw: unknown): BoardStyle {
  return raw === 'refined' || raw === 'lines' || raw === 'panels'
    ? raw
    : W2_DEFAULT_BOARD_STYLE;
}

export function normalizeSwimlaneGroupBy(raw: unknown): SwimlaneGroupBy {
  const allowed: SwimlaneGroupBy[] = ['tag', 'date', 'assignee', 'priority', 'tag+date'];

  return allowed.includes(raw as SwimlaneGroupBy) ? (raw as SwimlaneGroupBy) : W2_DEFAULT_SWIMLANE_GROUP_BY;
}

/** Список лейнов для ручного закрепления (только после P0.1, D41). */
export function normalizeLaneList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];

  return raw
    .filter((item): item is string => typeof item === 'string')
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

/**
 * `kanban-presets-section-map` — раздел vault → путь к файлу пресетов.
 * В UI редактируется строками `раздел = путь`. Невалидные пути отбрасываются.
 */
export function parseSectionMapText(raw: unknown): Record<string, string> {
  const result: Record<string, string> = {};

  if (typeof raw !== 'string') return result;

  raw.split(/\r?\n/).forEach((line) => {
    const trimmed = line.trim();

    if (!trimmed || trimmed.startsWith('#')) return;

    const separator = trimmed.indexOf('=');

    if (separator < 0) return;

    const section = normalizeVaultPath(trimmed.slice(0, separator));
    const target = normalizeVaultPath(trimmed.slice(separator + 1));

    if (!section.ok || !target.ok) return;

    result[section.value] = target.value;
  });

  return result;
}

export function formatSectionMapText(raw: unknown): string {
  if (!isPlainObject(raw)) return '';

  return Object.keys(raw as Record<string, unknown>)
    .sort()
    .map((section) => `${section} = ${String((raw as Record<string, unknown>)[section])}`)
    .join('\n');
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// ─── каталог строк UI и README ──────────────────────────────

export type W2RowKind = 'toggle' | 'select' | 'text' | 'number' | 'subtasks' | 'json' | 'saved-views';

export type W2Group = 'storage' | 'presets' | 'dates' | 'display';

/**
 * Ключ перевода. Текст английского UI == ключ в `en.ts` (конвенция проекта),
 * тип `Lang` не даёт добавить строку без записи в локали.
 */
export type W2TextKey = keyof Lang;

export interface W2SelectOption {
  value: string;
  labelKey: W2TextKey;
}

export interface W2SettingDescriptor {
  key: W2SettingKey;
  group: W2Group;
  rowKind: W2RowKind;
  /** Название строки (ключ перевода). */
  labelKey: W2TextKey;
  /** Короткое описание под заголовком — обязательное требование D36. */
  descKey: W2TextKey;
  /** Русский текст названия: README и проверка полноты описаний. */
  labelRu: string;
  descRu: string;
  defaultValue: string;
  options?: W2SelectOption[];
  /** Пишется ли значение в файл доски и при каких условиях. */
  boardFileNoteRu: string;
  min?: number;
}

export const CARD_CREATION_DATE_OPTIONS: W2SelectOption[] = [
  { value: 'off', labelKey: 'Off' },
  { value: 'on', labelKey: 'On' },
];

export const FOCUS_MODE_OPTIONS: W2SelectOption[] = [
  { value: 'off', labelKey: 'Focus mode is off' },
  { value: 'collapse', labelKey: 'Collapse empty lanes' },
  { value: 'hide', labelKey: 'Hide empty lanes' },
];

export const SWIMLANE_GROUP_BY_OPTIONS: W2SelectOption[] = [
  { value: 'none', labelKey: 'No grouping' },
  { value: 'tag', labelKey: 'By tag' },
  { value: 'date', labelKey: 'By date' },
  { value: 'assignee', labelKey: 'By assignee' },
  { value: 'priority', labelKey: 'By priority' },
  { value: 'tag+date', labelKey: 'Tag + date' },
];

export const BOARD_STYLE_OPTIONS: W2SelectOption[] = [
  { value: 'classic', labelKey: 'Current' },
  { value: 'refined', labelKey: 'Quiet cards' },
  { value: 'lines', labelKey: 'Thin lines' },
  { value: 'panels', labelKey: 'Light panels' },
];

export const W2_GROUP_LABELS: Record<W2Group, { key: W2TextKey; ru: string }> = {
  storage: { key: 'Storage and paths', ru: 'Хранилище и пути' },
  presets: { key: 'Structure presets', ru: 'Пресеты структуры' },
  dates: { key: 'Dates and archive', ru: 'Даты и архив' },
  display: { key: 'Board display', ru: 'Отображение доски' },
};

/** Каталог всех новых настроек: используется панелью UI и таблицей в README. */
export const W2_SETTINGS_CATALOG: W2SettingDescriptor[] = [
  {
    key: 'kanban-data-folder',
    group: 'storage',
    rowKind: 'text',
    labelKey: 'Plugin data folder',
    descKey: 'Base folder for the journal, reports and snapshots. Path relative to the vault root.',
    labelRu: 'Папка данных плагина',
    descRu: 'Базовая папка для журнала, отчётов и снимков. Путь от корня vault.',
    defaultValue: 'Kanban',
    boardFileNoteRu: 'Да — только если значение переопределено на доске',
  },
  {
    key: 'kanban-journal-path',
    group: 'storage',
    rowKind: 'text',
    labelKey: 'Journal path',
    descKey: 'Append-only journal file. Empty means data folder + board-history.jsonl.',
    labelRu: 'Путь журнала',
    descRu: 'Файл append-only журнала. Пусто — папка данных + board-history.jsonl.',
    defaultValue: 'Kanban/board-history.jsonl',
    boardFileNoteRu: 'Да — только если значение переопределено на доске',
  },
  {
    key: 'kanban-journal-enabled',
    group: 'storage',
    rowKind: 'toggle',
    labelKey: 'Enable board history journal',
    descKey: 'Start recording board history when enabled. Coverage starts with a baseline; earlier history is unknown.',
    labelRu: 'Включить журнал истории досок',
    descRu: 'Записывать историю досок после включения. Покрытие начинается с baseline; прежняя история неизвестна.',
    defaultValue: 'Выключено',
    boardFileNoteRu: 'Да — только если значение переопределено на доске',
  },
  {
    key: 'kanban-reports-folder',
    group: 'storage',
    rowKind: 'text',
    labelKey: 'Reports folder',
    descKey: 'Where reports are written. Empty means data folder + reports.',
    labelRu: 'Папка отчётов',
    descRu: 'Куда складывать отчёты. Пусто — папка данных + reports.',
    defaultValue: 'Kanban/reports',
    boardFileNoteRu: 'Да — только если значение переопределено на доске',
  },
  {
    key: 'kanban-snapshots-folder',
    group: 'storage',
    rowKind: 'text',
    labelKey: 'Snapshots folder',
    descKey: 'Where board snapshots are written. Empty means data folder + snapshots.',
    labelRu: 'Папка снимков доски',
    descRu: 'Куда складывать снимки доски. Пусто — папка данных + snapshots.',
    defaultValue: 'Kanban/snapshots',
    boardFileNoteRu: 'Да — только если значение переопределено на доске',
  },
  {
    key: 'kanban-presets-path',
    group: 'presets',
    rowKind: 'text',
    labelKey: 'Shared presets file',
    descKey: 'Shared board structure presets file. Empty means data folder + presets.md.',
    labelRu: 'Общий файл пресетов',
    descRu: 'Общий файл пресетов структуры. Пусто — папка данных + presets.md.',
    defaultValue: 'Kanban/presets.md',
    boardFileNoteRu: 'Да — только если значение переопределено на доске',
  },
  {
    key: 'kanban-presets-by-section',
    group: 'presets',
    rowKind: 'toggle',
    labelKey: 'Presets per section',
    descKey: 'Allow overriding the presets file for individual vault sections.',
    labelRu: 'Пресеты по разделам',
    descRu: 'Разрешить переопределять файл пресетов для отдельных разделов vault.',
    defaultValue: 'Выключено',
    boardFileNoteRu: 'Да — только если значение переопределено на доске',
  },
  {
    key: 'kanban-presets-section-map',
    group: 'presets',
    rowKind: 'text',
    labelKey: 'Section presets map',
    descKey: 'One line per rule: section = path. Used only when presets per section are on.',
    labelRu: 'Раздел → файл пресетов',
    descRu: 'Построчно «раздел = путь». Работает только при включённых пресетах по разделам.',
    defaultValue: 'Пусто',
    boardFileNoteRu: 'Да — только если значение переопределено на доске',
  },
  {
    key: 'kanban-card-templates',
    group: 'presets',
    rowKind: 'json',
    labelKey: 'Card templates',
    descKey: 'JSON array of templates. Each needs a non-empty unique id, name and body. Leave empty to use the built-in templates.',
    labelRu: 'Шаблоны карточек',
    descRu: 'Массив шаблонов в JSON. У каждого нужны непустые уникальный id, name и body. Пустое поле использует встроенные шаблоны.',
    defaultValue: 'Встроенные шаблоны (значение не задано)',
    boardFileNoteRu: 'Да — только если значение переопределено на доске',
  },
  {
    key: 'kanban-saved-views',
    group: 'display',
    rowKind: 'saved-views',
    labelKey: 'Saved named views',
    descKey: 'Create and edit saved view definitions in the board view toolbar. Choose global settings or this board when saving. The active view is temporary.',
    labelRu: 'Сохранённые именованные виды',
    descRu: 'Создавайте и изменяйте определения в панели вида доски. При сохранении выберите глобальные настройки или эту доску. Активный вид временный.',
    defaultValue: 'Нет сохранённых видов',
    boardFileNoteRu: 'Да — только если значение переопределено на доске',
  },
  {
    key: 'board-style',
    group: 'display',
    rowKind: 'select',
    labelKey: 'Board appearance',
    descKey: 'Choose the visual style for this board. It changes presentation only, not board content or interactions.',
    labelRu: 'Оформление доски',
    descRu: 'Четыре стиля. В трёх новых — компактные кнопки с подсказками; содержимое доски и действия с задачами сохраняются.',
    defaultValue: 'Текущий',
    options: BOARD_STYLE_OPTIONS,
    boardFileNoteRu: 'Да — только если значение переопределено на доске',
  },
  {
    key: 'board-workflow-ui',
    group: 'display',
    rowKind: 'toggle',
    labelKey: 'Enhanced board interface',
    descKey: 'Show clearer cards, task dates, column navigation, card details and meeting discussion.',
    labelRu: 'Расширенный интерфейс доски',
    descRu: 'Более читаемые карточки, пояснения дат Tasks, переходы по колонкам, детали и обсуждение.',
    defaultValue: 'Выключено',
    boardFileNoteRu: 'Да — только если значение переопределено на доске',
  },
  {
    key: 'targeted-settings-write',
    group: 'storage',
    rowKind: 'toggle',
    labelKey: 'Targeted board settings write',
    descKey: 'Rewrite only the settings block instead of the whole board. P0.1 kill switch.',
    labelRu: 'Точечная запись настроек доски',
    descRu: 'Править только блок настроек, не переписывая доску. Аварийный выключатель P0.1.',
    defaultValue: 'Включено',
    boardFileNoteRu: 'Да, если ключ попадает в блок настроек доски',
  },
  {
    key: 'card-creation-date',
    group: 'dates',
    rowKind: 'select',
    labelKey: 'Card creation date',
    descKey: 'Add the creation date to a card once, at creation time. Existing cards are untouched.',
    labelRu: 'Дата создания карточки',
    descRu: 'Дописывать дату создания в карточку один раз, при создании. Старые карточки не трогаются.',
    defaultValue: 'Выключено',
    options: CARD_CREATION_DATE_OPTIONS,
    boardFileNoteRu: 'Да — только если значение переопределено на доске',
  },
  {
    key: 'card-creation-date-format',
    group: 'dates',
    rowKind: 'text',
    labelKey: 'Creation date format',
    descKey: 'moment.js format compatible with Tasks. Defaults to the plus-prefixed ISO date.',
    labelRu: 'Формат даты создания',
    descRu: 'Формат moment.js, совместимый с Tasks. По умолчанию «➕ YYYY-MM-DD».',
    defaultValue: '➕ YYYY-MM-DD',
    boardFileNoteRu: 'Да — только если значение переопределено на доске',
  },
  {
    key: 'archive-done-after-days',
    group: 'dates',
    rowKind: 'number',
    labelKey: 'Auto-archive threshold, days',
    descKey: 'How many days old a completed card must be before it can be archived.',
    labelRu: 'Порог автоархива, дней',
    descRu: 'Старше скольких дней выполненные карточки считаются готовыми к архиву.',
    defaultValue: '30',
    min: 0,
    boardFileNoteRu: 'Да — только если значение переопределено на доске',
  },
  {
    key: 'archive-done-auto',
    group: 'dates',
    rowKind: 'toggle',
    labelKey: 'Enable archive completed cards command',
    descKey: 'Allow the archive completed cards command. It runs only on demand, with a preview and confirmation; there is no timer.',
    labelRu: 'Разрешить команду автоархива',
    descRu: 'Разрешить команду архивации выполненных карточек. Она запускается вручную, с предпросмотром и подтверждением; таймера нет.',
    defaultValue: 'Выключено',
    boardFileNoteRu: 'Да — только если значение переопределено на доске',
  },
  {
    key: 'lane-overdue-counter',
    group: 'display',
    rowKind: 'toggle',
    labelKey: 'Overdue counter',
    descKey: 'Show the overdue count in the lane header. Off by default.',
    labelRu: 'Счётчик просроченных',
    descRu: 'Показывать в шапке колонки «просрочено N». По умолчанию выключено.',
    defaultValue: 'Выключено',
    boardFileNoteRu: 'Да — только если значение переопределено на доске',
  },
  {
    key: 'lane-overdue-threshold-days',
    group: 'display',
    rowKind: 'number',
    labelKey: 'Overdue threshold, days',
    descKey: 'A card is overdue when its due date is earlier than today minus N days. 0 means today.',
    labelRu: 'Порог «просрочено», дней',
    descRu: 'Карточка просрочена, если срок раньше (сегодня − N дней). 0 — считать с сегодняшнего дня.',
    defaultValue: '0',
    min: 0,
    boardFileNoteRu: 'Да — только если значение переопределено на доске',
  },
  {
    key: 'focus-mode',
    group: 'display',
    rowKind: 'select',
    labelKey: 'Focus mode',
    descKey: 'Saved focus-mode default for a new view. Toolbar changes to focus are temporary for the current view.',
    labelRu: 'Фокус-режим',
    descRu: 'Сохранённый фокус-режим по умолчанию для нового вида. Изменения фокуса в панели инструментов временны для текущего вида.',
    defaultValue: 'Выключен',
    options: FOCUS_MODE_OPTIONS,
    boardFileNoteRu: 'Нет — значение читается из data.json, доска не пишется',
  },
  {
    key: 'focus-mode-manual-list',
    group: 'display',
    rowKind: 'text',
    labelKey: 'Pinned lanes',
    descKey: 'Saved list of lanes that focus mode should preserve. Temporary expansion from the toolbar is not saved.',
    labelRu: 'Закреплённые колонки',
    descRu: 'Сохранённый список колонок, которые фокус-режим должен оставить открытыми. Временное раскрытие из панели инструментов не сохраняется.',
    defaultValue: 'Пусто',
    boardFileNoteRu: 'Нет — значение читается из data.json, доска не пишется',
  },
  {
    key: 'swimlane-group-by',
    group: 'display',
    rowKind: 'select',
    labelKey: 'Group cards within a lane',
    descKey: 'Saved default grouping inside lanes. Toolbar grouping changes are temporary for the current view.',
    labelRu: 'Группировка внутри колонки',
    descRu: 'Сохранённая группировка по умолчанию внутри колонок. Изменение группировки в панели инструментов временно для текущего вида.',
    defaultValue: 'Без группировки',
    options: SWIMLANE_GROUP_BY_OPTIONS,
    boardFileNoteRu: 'Нет — значение читается из data.json, доска не пишется',
  },
  {
    key: 'card-color-by-priority',
    group: 'display',
    rowKind: 'toggle',
    labelKey: 'Card color by priority',
    descKey: 'Color a card by priority tag or metadata. Card text is untouched.',
    labelRu: 'Цвет карточки по приоритету',
    descRu: 'Красить карточку по #p1/#p2/#p3 или метаданным. Текст карточки не меняется.',
    defaultValue: 'Выключено',
    boardFileNoteRu: 'Нет — значение читается из data.json, доска не пишется',
  },
  {
    key: 'subtask-display',
    group: 'display',
    rowKind: 'subtasks',
    labelKey: 'Subtask display',
    descKey: 'Four independent switches: indicator, card checkbox, subtask text and subtask checkbox.',
    labelRu: 'Отображение подзадач',
    descRu: 'Четыре независимых переключателя: индикатор, чекбокс карточки, текст и чекбокс подзадач.',
    defaultValue: 'Все выключены',
    boardFileNoteRu: 'Нет — значение читается из data.json, доска не пишется',
  },
];

/** Тексты, которые панель берёт напрямую, а не из дескрипторов. */
export const W2_UI_KEYS = {
  sectionTitle: 'Second-wave settings',
  boardIntro:
    'Values on this board override the saved global settings. The reset to global button removes the override. Toolbar choices for focus, grouping, show-all, reveal, expansion, selection and active named view are temporary for this view; named-view definitions are saved settings.',
  globalIntro:
    'These are saved defaults for all boards. Every setting can be overridden on a specific board. Toolbar choices for focus, grouping, show-all, reveal, expansion, selection and active named view are temporary for this view; named-view definitions are saved settings.',
  currentValue: 'Current value',
  globalValue: 'global value',
  overriddenOnBoard: 'overridden on this board',
  valueDefault: 'default value',
  valueEnabled: 'enabled',
  valueDisabled: 'disabled',
  valueEmpty: 'empty',
  sectionMapPlaceholder: 'Section = Kanban/presets-section.md',
  laneListPlaceholder: 'Lane 1, Lane 2',
} as const;

export const W2_SUBTASK_LABEL_KEYS: Record<keyof SubtaskDisplay, W2TextKey> = {
  indicator: 'Indicator 2/5',
  cardCheckbox: 'Card checkbox',
  subtaskText: 'Subtask text',
  subtaskCheckbox: 'Subtask checkboxes',
};

export const W2_SUBTASK_FIELDS = SUBTASK_FIELDS;

export function getW2SettingDescriptor(key: W2SettingKey): W2SettingDescriptor | undefined {
  return W2_SETTINGS_CATALOG.find((descriptor) => descriptor.key === key);
}

export function isW2SettingKey(key: string): key is W2SettingKey {
  return (W2_SETTING_KEYS as readonly string[]).includes(key);
}

/** Все ключи перевода волны 2: для проверки полноты локалей в тестах. */
export function getW2TranslationKeys(): W2TextKey[] {
  const keys: W2TextKey[] = [
    W2_UI_KEYS.sectionTitle,
    W2_UI_KEYS.boardIntro,
    W2_UI_KEYS.globalIntro,
    W2_UI_KEYS.currentValue,
    W2_UI_KEYS.globalValue,
    W2_UI_KEYS.overriddenOnBoard,
    W2_UI_KEYS.valueDefault,
    W2_UI_KEYS.valueEnabled,
    W2_UI_KEYS.valueDisabled,
    W2_UI_KEYS.valueEmpty,
    W2_UI_KEYS.sectionMapPlaceholder,
    W2_UI_KEYS.laneListPlaceholder,
  ];

  Object.values(W2_GROUP_LABELS).forEach((group) => keys.push(group.key));
  Object.values(W2_SUBTASK_LABEL_KEYS).forEach((key) => keys.push(key));

  W2_SETTINGS_CATALOG.forEach((descriptor) => {
    keys.push(descriptor.labelKey, descriptor.descKey);
    (descriptor.options || []).forEach((option) => keys.push(option.labelKey));
  });

  return keys;
}
