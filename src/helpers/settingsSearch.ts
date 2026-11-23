/**
 * B6.7: поиск по настройкам плагина.
 *
 * Области (scope):
 *  - `local`   — значение, заданное на конкретной доске;
 *  - `global`  — значение из настроек плагина;
 *  - `default` — встроенное значение по умолчанию (то, что увидит пользователь,
 *                если не задано ни локально, ни глобально).
 *
 * Правила прозрачности:
 *  - поиск никогда не меняет настройки, только скрывает строки;
 *  - если поиск что-то скрыл, интерфейс обязан явно сказать
 *    «показаны совпадения: N из M»;
 *  - правила WIP/completed — опциональные фильтры поверх поиска, по умолчанию
 *    выключены; они только сужают список строк.
 */

export type SettingsScope = 'local' | 'global' | 'default';

export interface SettingsSearchEntry {
  key: string;
  label: string;
  scope: SettingsScope;
  description?: string;
  tags?: string[];
}

export interface SettingsSearchOptions {
  /** Показывать только строки, где задано локальное значение. */
  onlyLocal?: boolean;
  /** Показывать только строки, где значение отличается от встроенного. */
  onlyChanged?: boolean;
  /** Только настройки WIP/лимитов. */
  wipOnly?: boolean;
  /** Только настройки завершённых карточек/архива. */
  completedOnly?: boolean;
}

export interface SettingsSearchResult {
  matched: SettingsSearchEntry[];
  total: number;
  filtered: boolean;
  description: string;
}

export const wipTags = ['wip', 'limit', 'archive-size', 'max-archive-size', 'лимит', 'максимальное число'];
export const completedTags = ['complete', 'completed', 'done', 'завершён', 'завершен', 'выполнен', 'архив'];

export function normalizeSettingsQuery(query: unknown): string {
  return String(query ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLocaleLowerCase();
}

export function normalizeScope(scope: unknown): SettingsScope {
  if (scope === 'local' || scope === 'global' || scope === 'default') return scope;
  return 'default';
}

export function settingsScopeLabel(scope: SettingsScope): string {
  switch (scope) {
    case 'local':
      return 'local';
    case 'global':
      return 'global';
    default:
      return 'default';
  }
}

function haystack(entry: SettingsSearchEntry): string {
  return [entry.label, entry.key, entry.description || '', ...(entry.tags || [])]
    .join(' ')
    .toLocaleLowerCase();
}

export function matchesSettingsQuery(entry: SettingsSearchEntry, query: unknown): boolean {
  const needle = normalizeSettingsQuery(query);
  if (!needle) return true;

  // Простое поведение: все слова запроса должны где-то встретиться.
  const parts = needle.split(' ').filter(Boolean);
  const text = haystack(entry);

  return parts.every((part) => text.includes(part));
}

export function isWipEntry(entry: SettingsSearchEntry): boolean {
  const text = haystack(entry);
  return wipTags.some((tag) => text.includes(tag));
}

export function isCompletedEntry(entry: SettingsSearchEntry): boolean {
  const text = haystack(entry);
  return completedTags.some((tag) => text.includes(tag));
}

export function filterSettingsEntries(
  entries: SettingsSearchEntry[],
  query: unknown,
  options: SettingsSearchOptions = {}
): SettingsSearchResult {
  const list = Array.isArray(entries) ? entries : [];
  const needle = normalizeSettingsQuery(query);

  const matched = list.filter((entry) => {
    if (!matchesSettingsQuery(entry, needle)) return false;
    if (options.onlyLocal && entry.scope !== 'local') return false;
    if (options.onlyChanged && entry.scope === 'default') return false;
    if (options.wipOnly && !isWipEntry(entry)) return false;
    if (options.completedOnly && !isCompletedEntry(entry)) return false;
    return true;
  });

  const filtered = matched.length !== list.length;
  const rules: string[] = [];
  if (needle) rules.push('поиск');
  if (options.onlyLocal) rules.push('только локальные');
  if (options.onlyChanged) rules.push('только изменённые');
  if (options.wipOnly) rules.push('WIP');
  if (options.completedOnly) rules.push('completed');

  const description = filtered
    ? `Показаны совпадения: ${matched.length} из ${list.length}${rules.length ? ` (${rules.join(', ')})` : ''}`
    : `Показаны все настройки: ${list.length}`;

  return { matched, total: list.length, filtered, description };
}

export function normalizeWipLimit(value: unknown, fallback: number | null = null): number | null {
  const parsed = typeof value === 'number' ? value : Number.parseInt(String(value ?? ''), 10);

  if (!Number.isFinite(parsed) || parsed < 0) return fallback;

  return Math.min(Math.trunc(parsed), 999);
}

export interface WipCompletedRules {
  wipLimit: number | null;
  completedArchiveLimit: number | null;
}

export const emptyWipCompletedRules: WipCompletedRules = {
  wipLimit: null,
  completedArchiveLimit: null,
};

/** Опциональные правила WIP/completed: по умолчанию выключены, значения не меняются. */
export function normalizeWipCompletedRules(input: unknown): WipCompletedRules {
  if (!input || typeof input !== 'object') return { ...emptyWipCompletedRules };

  const source = input as Record<string, unknown>;

  return {
    wipLimit: normalizeWipLimit(source.wipLimit),
    completedArchiveLimit: normalizeWipLimit(source.completedArchiveLimit),
  };
}

export function describeWipCompletedRules(rules: WipCompletedRules): string {
  const parts: string[] = [];
  if (rules.wipLimit !== null) parts.push(`WIP: ${rules.wipLimit}`);
  if (rules.completedArchiveLimit !== null) parts.push(`архив завершённых: ${rules.completedArchiveLimit}`);

  return parts.length ? parts.join(', ') : 'правила выключены';
}
