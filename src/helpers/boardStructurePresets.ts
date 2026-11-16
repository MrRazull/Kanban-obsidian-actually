/**
 * B6.3: пользовательские пресеты структуры доски.
 *
 * Пресет — это имя + список дорожек (по сути, статусов работы) + опциональная
 * папка. Пресет применяется только при СОЗДАНИИ новой доски (пустая заметка /
 * команда «новый канбан»), поэтому он не может изменить текст карточек уже
 * существующей доски.
 *
 * Здесь только чистые функции — без `obsidian`, чтобы их можно было тестировать
 * в node.
 */

export interface BoardStructurePreset {
  id: string;
  name: string;
  lanes: string[];
  folder?: string;
  template?: string;
}

export interface BoardStructurePresetInput {
  id?: string;
  name?: unknown;
  lanes?: unknown;
  folder?: unknown;
  template?: unknown;
}

export const maxPresetNameLength = 60;
export const maxLaneTitleLength = 80;
export const maxPresetLanes = 24;
export const maxPresets = 20;
export const maxContextTemplateLength = 4000;

export const standardLanePreset: BoardStructurePreset = {
  id: 'standard',
  name: 'Inbox / In progress / Done',
  lanes: ['Inbox', 'In progress', 'Done'],
};

function asString(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return '';
}

export function normalizeLaneTitle(value: unknown): string {
  return asString(value)
    .replace(/\s+/g, ' ')
    .replace(/^#+\s*/, '')
    .trim()
    .slice(0, maxLaneTitleLength);
}

export function normalizeLaneTitles(values: unknown): string[] {
  if (!Array.isArray(values)) return [];

  const seen = new Set<string>();
  const result: string[] = [];

  for (const value of values) {
    const title = normalizeLaneTitle(value);
    if (!title) continue;

    const key = title.toLocaleLowerCase();
    if (seen.has(key)) continue;

    seen.add(key);
    result.push(title);

    if (result.length >= maxPresetLanes) break;
  }

  return result;
}

export function slugifyPresetName(name: string): string {
  const base = asString(name)
    .toLocaleLowerCase()
    .replace(/\s+/g, '-')
    .replace(/[^\p{L}\p{N}-]+/gu, '')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');

  return (base || 'preset').slice(0, 40);
}

export function makePresetId(name: string, existingIds: string[] = []): string {
  const base = slugifyPresetName(name);
  if (!existingIds.includes(base)) return base;

  let index = 2;
  while (existingIds.includes(`${base}-${index}`)) {
    index += 1;
  }

  return `${base}-${index}`;
}

export function normalizeContextTemplate(value: unknown): string {
  return asString(value).replace(/\r\n/g, '\n').replace(/\r/g, '\n').slice(0, maxContextTemplateLength);
}

export function normalizePresetFolder(value: unknown): string {
  return asString(value)
    .replace(/\\/g, '/')
    .replace(/\/{2,}/g, '/')
    .replace(/^\/+|\/+$/g, '')
    .trim();
}

export function normalizeBoardStructurePreset(
  input: BoardStructurePresetInput | null | undefined,
  existingIds: string[] = []
): BoardStructurePreset | null {
  if (!input || typeof input !== 'object') return null;

  const name = asString(input.name).replace(/\s+/g, ' ').trim().slice(0, maxPresetNameLength);
  if (!name) return null;

  const lanes = normalizeLaneTitles(input.lanes);
  if (!lanes.length) return null;

  const id = asString(input.id).trim() || makePresetId(name, existingIds);
  const folder = normalizePresetFolder(input.folder);
  const template = normalizeContextTemplate(input.template);

  const preset: BoardStructurePreset = { id, name, lanes };
  if (folder) preset.folder = folder;
  if (template) preset.template = template;

  return preset;
}

export function normalizeBoardStructurePresets(values: unknown): BoardStructurePreset[] {
  if (!Array.isArray(values)) return [];

  const result: BoardStructurePreset[] = [];
  const ids: string[] = [];
  const names = new Set<string>();

  for (const value of values) {
    const preset = normalizeBoardStructurePreset(value as BoardStructurePresetInput, ids);
    if (!preset) continue;

    const nameKey = preset.name.toLocaleLowerCase();
    if (names.has(nameKey)) continue;

    names.add(nameKey);
    ids.push(preset.id);
    result.push(preset);

    if (result.length >= maxPresets) break;
  }

  return result;
}

export function findPresetById(
  presets: BoardStructurePreset[],
  id: string
): BoardStructurePreset | null {
  return presets.find((preset) => preset.id === id) || null;
}

/** Строка редактора настроек: `Имя = Дорожка 1 | Дорожка 2`. */
export function parsePresetLine(line: string): { name: string; lanes: string[] } | null {
  const text = asString(line).trim();
  if (!text || text.startsWith('#')) return null;

  const separator = text.indexOf('=');
  if (separator < 0) return null;

  const name = text.slice(0, separator).trim();
  const lanes = text
    .slice(separator + 1)
    .split('|')
    .map((lane) => normalizeLaneTitle(lane))
    .filter(Boolean);

  if (!name || !lanes.length) return null;

  return { name: name.slice(0, maxPresetNameLength), lanes };
}

export function formatPresetLine(preset: BoardStructurePreset): string {
  return `${preset.name} = ${preset.lanes.join(' | ')}`;
}

export function parsePresetsText(text: string, existingIds: string[] = []): BoardStructurePreset[] {
  const parsed: BoardStructurePresetInput[] = [];
  const ids = [...existingIds];

  for (const line of asString(text).split(/\r?\n/)) {
    const entry = parsePresetLine(line);
    if (!entry) continue;

    const id = makePresetId(entry.name, ids);
    ids.push(id);
    parsed.push({ id, name: entry.name, lanes: entry.lanes });
  }

  return normalizeBoardStructurePresets(parsed);
}

export function formatPresetsText(presets: BoardStructurePreset[]): string {
  return presets.map((preset) => formatPresetLine(preset)).join('\n');
}

export interface BoardContentOptions {
  frontmatter: string;
  lanes: string[];
  contextTemplate?: string;
}

/**
 * Собирает markdown новой доски: frontmatter, необязательный блок контекста и
 * дорожки. Формат файла — тот же, что у обычной доски (никакой миграции).
 */
export function renderBoardContent(options: BoardContentOptions): string {
  const lanes = normalizeLaneTitles(options.lanes);
  const parts: string[] = [options.frontmatter];

  const template = normalizeContextTemplate(options.contextTemplate).trim();
  if (template) {
    parts.push(template);
    parts.push('');
  }

  for (const lane of lanes) {
    parts.push(`## ${lane}`);
    parts.push('');
  }

  return parts.join('\n');
}

/** Папка пресета важнее общей настройки, но пустые значения не ломают создание. */
export function resolveBoardFolder(
  preset: BoardStructurePreset | null | undefined,
  defaultFolder: string
): string {
  const fromPreset = normalizePresetFolder(preset?.folder);
  if (fromPreset) return fromPreset;

  return normalizePresetFolder(defaultFolder);
}

export function describePreset(preset: BoardStructurePreset): string {
  return `${preset.name} — ${preset.lanes.join(' / ')}`;
}
