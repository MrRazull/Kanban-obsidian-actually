/**
 * W2-A (P0.1): точечная правка блока `%% kanban:settings` в файле доски.
 *
 * Зачем: `boardToMd` (`src/parsers/formats/list.ts:443`) пересобирает файл
 * целиком из AST. Любое изменение настроек доски через него — это перезапись
 * всех карточек, churn в Sync и лишняя запись в undo-историю. Здесь текст вне
 * хвостового блока настроек сохраняется байт в байт, а пересобирается только
 * сам JSON настроек.
 *
 * Контракт `extractSettingsFooter` (`src/parsers/parseMarkdown.ts:40`):
 * блок настроек обязан быть хвостовым — после него допустимы только `%`,
 * `\n` и `\r`. Если после блока есть что-то ещё, настройки молча обнуляются
 * при следующем разборе, поэтому такой файл мы **не правим** (возвращаем
 * `null`; вызывающий код сообщает об отказе без полной пересборки).
 */

export const SETTINGS_MARKER = '%% kanban:settings';

/** Патч настроек: значение `undefined` удаляет ключ. */
export type SettingsPatch = Record<string, unknown>;

export type SettingsBlockLocation =
  | {
      ok: true;
      jsonStart: number;
      jsonEnd: number;
      settings: Record<string, unknown>;
    }
  | { ok: false; reason: 'absent' | 'not-tail' | 'invalid-json' };

// Открывающий маркер + забор + JSON + забор + закрывающий `%%` + хвост из
// `%`/переводов строк (ровно те символы, которые пропускает
// extractSettingsFooter).
const BLOCK_RE =
  /%% kanban:[ \t]*settings[ \t]*(\r?\n)[ \t]*```[ \t]*\r?\n([\s\S]*?)\r?\n[ \t]*```[ \t]*\r?\n[ \t]*%%([%\r\n]*)$/;

const MAX_SEARCH_START = 0;

function lastIndexOfMarker(text: string): number {
  const markers = /%% kanban:[ \t]*settings\b/g;
  let last = -1;
  let match: RegExpExecArray | null;
  while ((match = markers.exec(text))) last = match.index;
  return last;
}

function toPlainSettings(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;

  return value as Record<string, unknown>;
}

/**
 * Находит хвостовой блок настроек.
 *
 * `absent` — блока нет вообще (правка возможна: блок допишется в конец).
 * `not-tail` — блок есть, но после него текст (править нельзя).
 */
export function locateSettingsBlock(text: string): SettingsBlockLocation {
  const markerIndex = lastIndexOfMarker(text);

  if (markerIndex < MAX_SEARCH_START) {
    return { ok: false, reason: 'absent' };
  }

  const tail = text.slice(markerIndex);
  const match = BLOCK_RE.exec(tail);

  if (!match) {
    return { ok: false, reason: 'not-tail' };
  }

  const payload = match[2];
  const jsonOffset = tail.indexOf(payload, match[0].indexOf('```') + 3);

  let parsed: unknown;

  try {
    parsed = JSON.parse(payload.trim() || '{}');
  } catch (e) {
    return { ok: false, reason: 'invalid-json' };
  }

  const settings = toPlainSettings(parsed);

  if (!settings) {
    return { ok: false, reason: 'invalid-json' };
  }

  return {
    ok: true,
    jsonStart: markerIndex + jsonOffset,
    jsonEnd: markerIndex + jsonOffset + payload.length,
    settings,
  };
}

function settingsValueEqual(left: unknown, right: unknown): boolean {
  if (left === right) return true;

  return JSON.stringify(left) === JSON.stringify(right);
}

function applySettingsPatch(
  settings: Record<string, unknown>,
  patch: SettingsPatch
): { next: Record<string, unknown>; changed: boolean } {
  const next: Record<string, unknown> = { ...settings };
  let changed = false;

  Object.keys(patch).forEach((key) => {
    const value = patch[key];

    if (value === undefined) {
      if (Object.prototype.hasOwnProperty.call(next, key)) {
        delete next[key];
        changed = true;
      }
      return;
    }

    if (!settingsValueEqual(next[key], value)) {
      next[key] = value;
      changed = true;
    }
  });

  return { next, changed };
}

function serializeSettings(settings: Record<string, unknown>): string {
  return JSON.stringify(settings);
}

function settingsBlockText(json: string, leading: string): string {
  return `${leading}${SETTINGS_MARKER}\n\`\`\`\n${json}\n\`\`\`\n%%`;
}

/**
 * Применяет патч к блоку настроек и пересобирает только блок.
 *
 * - блока нет → блок дописывается в конец (текст выше — байт в байт);
 * - блок не хвостовой / битый JSON → `null` (писать нельзя);
 * - правка ничего не меняет → возвращается исходный текст (записи не будет).
 */
export function updateSettingsBlock(text: string, patch: SettingsPatch): string | null {
  const location = locateSettingsBlock(text);

  if (location.ok === false) {
    if (location.reason !== 'absent') return null;

    const { next, changed } = applySettingsPatch({}, patch);
    if (!changed) return text;
    const json = serializeSettings(next);
    const leading = text === '' ? '' : text.endsWith('\n') ? '\n' : '\n\n';

    return text + settingsBlockText(json, leading);
  }

  const { next, changed } = applySettingsPatch(location.settings, patch);

  if (!changed) return text;

  const json = serializeSettings(next);

  return text.slice(0, location.jsonStart) + json + text.slice(location.jsonEnd);
}

/**
 * W2-A (D44): решение «писать / не писать / нечего писать» для вызывающей стороны.
 *
 * `refuse` — в файл писать нельзя вообще: `boardToMd` на таком файле теряет
 * настройки и утаскивает текст после блока в тело доски, поэтому вызывающий код
 * обязан оставить файл как есть. Чистая функция — тестируется без DOM.
 */
export type SettingsWriteDecision =
  | { action: 'write'; text: string }
  | { action: 'noop' }
  | { action: 'refuse'; reason: 'not-tail' | 'invalid-json' };

export function decideSettingsWrite(
  text: string,
  patch: SettingsPatch
): SettingsWriteDecision {
  const next = updateSettingsBlock(text, patch);

  if (next === null) {
    const location = locateSettingsBlock(text);
    let reason: 'not-tail' | 'invalid-json' = 'not-tail';

    if (location.ok === false && location.reason === 'invalid-json') {
      reason = 'invalid-json';
    }

    return { action: 'refuse', reason };
  }

  if (next === text) return { action: 'noop' };

  return { action: 'write', text: next };
}

/**
 * Разница между двумя наборами настроек в формате патча (`undefined` = удалить).
 * Нужна, чтобы из `setState` превратить новое состояние настроек в минимальный
 * патч для `updateSettingsBlock`.
 */
export function buildSettingsPatch(
  previous: Record<string, unknown> | null | undefined,
  next: Record<string, unknown> | null | undefined
): SettingsPatch {
  const before = previous ?? {};
  const after = next ?? {};
  const patch: SettingsPatch = {};

  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);

  keys.forEach((key) => {
    const beforeValue = before[key];
    const afterValue = after[key];

    if (afterValue === undefined) {
      if (beforeValue !== undefined) patch[key] = undefined;
      return;
    }

    if (!settingsValueEqual(beforeValue, afterValue)) patch[key] = afterValue;
  });

  return patch;
}
