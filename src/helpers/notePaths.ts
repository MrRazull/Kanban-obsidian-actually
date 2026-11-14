/**
 * K01 — чистая логика имени и пути новой заметки.
 *
 * Не импортирует `obsidian`: проверка существования файла передаётся портом,
 * поэтому модуль тестируется в обычном Node.
 */

// У ссылок берётся только цель: alias и fragment в имя файла не попадают.
const EMBED_RE = /!?\[\[([^\]|#]+)(?:[|#][^\]]*)?\.[^\]]+\]\]/g;
const WIKILINK_RE = /!?\[\[([^\]|#]+)(?:[|#][^\]]*)?\]\]/g;
const MDLINK_RE = /!?\[([^\]]*)\]\([^)]*\)/g;
const TAG_RE = /#([^\u2000-\u206F\u2E00-\u2E7F'!"#$%&()*+,.:;<=>?@^`{|}~[\]\\\s\n\r]+)/g;
const WHITESPACE_RE = /\s+/g;
// Windows-запрещённые символы и управляющие коды.
// eslint-disable-next-line no-control-regex -- управляющие символы в именах файлов недопустимы
const ILLEGAL_CHARS_RE = /[\\/:*?"<>|\u0000-\u001f]+/g;
const TRAILING_DOTS_OR_SPACES_RE = /[. ]+$/;
const RESERVED_WINDOWS_NAMES = new Set([
  'CON',
  'PRN',
  'AUX',
  'NUL',
  'COM1',
  'COM2',
  'COM3',
  'COM4',
  'COM5',
  'COM6',
  'COM7',
  'COM8',
  'COM9',
  'LPT1',
  'LPT2',
  'LPT3',
  'LPT4',
  'LPT5',
  'LPT6',
  'LPT7',
  'LPT8',
  'LPT9',
]);

export const MAX_NOTE_NAME_LENGTH = 120;
export const MAX_NAME_ATTEMPTS = 50;

export interface PathAvailability {
  exists: (path: string) => boolean;
}

/** Обрезает строку, не разрезая surrogate pair (emoji). */
export function truncateWithoutSplittingSurrogate(value: string, maxLength: number): string {
  if (value.length <= maxLength) return value;

  let end = maxLength;
  const code = value.charCodeAt(end - 1);

  if (code >= 0xd800 && code <= 0xdbff) end -= 1;

  return value.slice(0, end);
}

export function isReservedWindowsName(name: string): boolean {
  const base = name.split('.')[0].trim().toUpperCase();

  return RESERVED_WINDOWS_NAMES.has(base);
}

/**
 * Готовит имя заметки из заголовка карточки: убирает разметку ссылок/тегов,
 * недопустимые символы, висячие точки и пробелы, сохраняет Unicode как NFC.
 */
export function sanitizeNoteTitle(rawTitle: string): string {
  const text = (rawTitle || '')
    .replace(EMBED_RE, '$1')
    .replace(WIKILINK_RE, '$1')
    .replace(MDLINK_RE, '$1')
    .replace(TAG_RE, '$1')
    .replace(ILLEGAL_CHARS_RE, ' ')
    .replace(WHITESPACE_RE, ' ')
    .trim();

  if (!text) return '';

  // NFC, затем ограничение длины и повторная очистка хвоста (обрезание могло
  // вернуть пробел или точку на конец).
  let name = truncateWithoutSplittingSurrogate(text.normalize('NFC'), MAX_NOTE_NAME_LENGTH)
    .replace(TRAILING_DOTS_OR_SPACES_RE, '')
    .trimStart();

  if (!name) return '';
  if (isReservedWindowsName(name)) name = `_${name}`;

  return name;
}

export function joinFolderPath(folderPath: string, fileName: string): string {
  const folder = (folderPath || '').replace(/^\/+|\/+$/g, '');

  return folder ? `${folder}/${fileName}` : fileName;
}

/**
 * Подбирает свободный путь в зафиксированной папке. Существующий файл никогда
 * не перезаписывается: при коллизии добавляется числовой суффикс.
 */
export function makeAvailableNotePath(
  availability: PathAvailability,
  folderPath: string,
  baseName: string,
  extension: string = '.md',
  maxAttempts: number = MAX_NAME_ATTEMPTS
): string | null {
  const base = sanitizeNoteTitle(baseName);

  if (!base) return null;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const name = attempt === 1 ? base : `${base} ${attempt}`;
    const candidate = joinFolderPath(folderPath, `${name}${extension}`);

    if (!availability.exists(candidate)) return candidate;
  }

  return null;
}

export function stripMarkdownExtension(path: string): string {
  return path.replace(/\.md$/i, '');
}

export function basenameOf(path: string): string {
  const normalized = path.replace(/\\/g, '/');
  const index = normalized.lastIndexOf('/');

  return index >= 0 ? normalized.slice(index + 1) : normalized;
}
