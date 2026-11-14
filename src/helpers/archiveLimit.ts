/**
 * K08 — единая политика пополнения и ограничения архива.
 *
 * Инварианты:
 *  1. новый архивный пакет добавляется в конец (исторический порядок не
 *     пересортировывается, последние записи остаются последними);
 *  2. `-1` и отсутствие настройки — без ограничения;
 *  3. `0` — архив не хранится (явная семантика, не unlimited);
 *  4. `N > 0` — после добавления остаются последние N;
 *  5. дробные, NaN и отрицательные значения кроме -1 считаются некорректными и
 *     трактуются как «без ограничения» — данные не удаляются из-за опечатки.
 *
 * Модуль не импортирует `obsidian` и тестируется в обычном Node.
 */

export const UNLIMITED_ARCHIVE_SIZE = -1;

export type ArchiveLimit = number | null | undefined;

/**
 * Разбирает ввод/значение настройки. Возвращает undefined для некорректных
 * значений (включая пустую строку), чтобы вызывающий код мог отклонить ввод.
 */
export function parseArchiveLimit(value: unknown): number | undefined {
  if (value === null || value === undefined) return undefined;
  if (typeof value === 'string') {
    const trimmed = value.trim();

    if (!trimmed) return undefined;
    if (!/^-?\d+$/.test(trimmed)) return undefined;

    return normalizeArchiveLimit(Number(trimmed));
  }
  if (typeof value !== 'number') return undefined;

  return normalizeArchiveLimit(value);
}

function normalizeArchiveLimit(value: number): number | undefined {
  if (!Number.isFinite(value) || !Number.isInteger(value)) return undefined;
  if (value === UNLIMITED_ARCHIVE_SIZE) return UNLIMITED_ARCHIVE_SIZE;
  if (value < 0) return undefined;

  return value;
}

/** true, если значение валидно как лимит архива (включая -1 и 0). */
export function isValidArchiveLimit(value: unknown): boolean {
  return parseArchiveLimit(value) !== undefined;
}

export function isArchiveUnlimited(limit: ArchiveLimit): boolean {
  const parsed = typeof limit === 'number' ? normalizeArchiveLimit(limit) : undefined;

  return parsed === undefined || parsed === UNLIMITED_ARCHIVE_SIZE;
}

/**
 * Единая точка добавления в архив: существующий архив + новый пакет, затем
 * ограничение. Никогда не переставляет существующие элементы.
 */
export function appendAndLimitArchive<T>(
  existing: readonly T[] | null | undefined,
  incoming: readonly T[] | null | undefined,
  limit: ArchiveLimit
): T[] {
  const base = Array.isArray(existing) ? existing.slice() : [];
  const added = Array.isArray(incoming) ? incoming.slice() : [];
  const next = base.concat(added);
  const parsed = typeof limit === 'number' ? normalizeArchiveLimit(limit) : undefined;

  if (parsed === undefined || parsed === UNLIMITED_ARCHIVE_SIZE) return next;
  if (parsed === 0) return [];

  return next.slice(-parsed);
}

/** Сколько карточек будет удалено, если применить лимит к текущему архиву. */
export function countArchiveTrim(existing: readonly unknown[] | null | undefined, limit: ArchiveLimit): number {
  const size = Array.isArray(existing) ? existing.length : 0;
  const parsed = typeof limit === 'number' ? normalizeArchiveLimit(limit) : undefined;

  if (parsed === undefined || parsed === UNLIMITED_ARCHIVE_SIZE) return 0;
  if (parsed === 0) return size;

  return Math.max(0, size - parsed);
}
