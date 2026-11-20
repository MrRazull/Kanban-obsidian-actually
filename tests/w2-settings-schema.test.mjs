/**
 * W2-B: схема настроек второй волны — чистые контракты.
 *
 * Проверяем то, что можно проверить машинно (D43):
 *  - все ключи §1 присутствуют в каталоге и в дефолтах;
 *  - дефолты совпадают с документированными значениями (D31: поведение не включено);
 *  - валидация путей: относительный, без `..`, без абсолютных путей и `\`;
 *  - сериализация/десериализация `subtask-display`;
 *  - каталог UI: у каждой строки есть описание (D36).
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import {
  W2_EMPTY_SUBTASK_DISPLAY,
  BOARD_STYLE_OPTIONS,
  W2_SETTING_KEYS,
  W2_VIEW_SETTING_KEYS,
  getDefaultW2KanbanSettings,
  getDefaultW2Setting,
  getDefaultW2Paths,
  getW2SettingDescriptor,
  parseKanbanCardTemplates,
  formatKanbanCardTemplatesText,
  getW2WarningCount,
  isSubtaskDisplayEnabled,
  isW2SettingKey,
  normalizeArchiveDoneAfterDays,
  normalizeBoardStyle,
  normalizeCardCreationDate,
  normalizeFocusMode,
  normalizeLaneOverdueThresholdDays,
  normalizeLaneList,
  normalizeNonNegativeInt,
  normalizeSubtaskDisplay,
  normalizeSwimlaneGroupBy,
  normalizeVaultPath,
  parseSectionMapText,
  parseSubtaskDisplay,
  formatSectionMapText,
  getW2TranslationKeys,
  reportW2SettingProblem,
  resetW2Warnings,
  resolveW2Path,
  serializeSubtaskDisplay,
  W2_SETTINGS_CATALOG,
  isValidW2Path,
} from './.build/w2SettingsSchema.js';

test('в каталоге ровно 24 уникальных ключа волны 2', () => {
  assert.equal(W2_SETTING_KEYS.length, 24);
  assert.equal(new Set(W2_SETTING_KEYS).size, 24);
  assert.equal(W2_SETTINGS_CATALOG.length, 24);
});

test('в каталоге — те же ключи, что в W2_SETTING_KEYS, без пропусков и лишних', () => {
  const catalogKeys = W2_SETTINGS_CATALOG.map((descriptor) => descriptor.key).sort();

  assert.deepEqual(catalogKeys, [...W2_SETTING_KEYS].sort());

  for (const key of W2_SETTING_KEYS) {
    assert.ok(getW2SettingDescriptor(key), `нет дескриптора для ${key}`);
    assert.ok(isW2SettingKey(key));
  }

  assert.equal(isW2SettingKey('not-a-w2-key'), false);
});

test('дефолты новых ключей: документированные значения (D31, D37–D42)', () => {
  const defaults = getDefaultW2KanbanSettings();

  assert.equal(defaults['board-workflow-ui'], false);
  assert.equal(defaults['kanban-data-folder'], 'Kanban');
  assert.equal(defaults['kanban-journal-enabled'], false);
  assert.equal(defaults['kanban-journal-path'], undefined);
  assert.equal(defaults['kanban-reports-folder'], undefined);
  assert.equal(defaults['kanban-snapshots-folder'], undefined);
  assert.equal(defaults['kanban-presets-path'], undefined);
  assert.equal(defaults['kanban-presets-by-section'], false);
  assert.deepEqual(defaults['kanban-presets-section-map'], {});
  assert.equal(defaults['kanban-card-templates'], undefined);
  assert.deepEqual(defaults['kanban-saved-views'], []);
  assert.equal(defaults['board-style'], 'classic');
  assert.equal(defaults['targeted-settings-write'], true);
  assert.equal(defaults['card-creation-date'], 'off');
  assert.equal(defaults['card-creation-date-format'], '➕ YYYY-MM-DD');
  assert.equal(defaults['archive-done-after-days'], 30);
  assert.equal(defaults['archive-done-auto'], false);
  assert.equal(defaults['lane-overdue-counter'], false);
  assert.equal(defaults['lane-overdue-threshold-days'], 0);
  assert.equal(defaults['focus-mode'], 'off');
  assert.deepEqual(defaults['focus-mode-manual-list'], []);
  assert.equal(defaults['swimlane-group-by'], 'none');
  assert.equal(defaults['card-color-by-priority'], false);
  assert.deepEqual(defaults['subtask-display'], W2_EMPTY_SUBTASK_DISPLAY);
});

test('новые ключи отсутствуют в пустых настройках: поведение не включается само', () => {
  const emptySettings = {};
  // Четыре необязательных пути намеренно не имеют значения: они вычисляются
  // от `kanban-data-folder` (getDefaultW2Paths), поэтому default === undefined.
  const noDirectDefaultKeys = new Set([
    'kanban-journal-path',
    'kanban-reports-folder',
    'kanban-snapshots-folder',
    'kanban-presets-path',
    'kanban-card-templates',
  ]);

  for (const key of W2_SETTING_KEYS) {
    assert.equal(emptySettings[key], undefined, `${key} не должен появляться в пустых настройках`);

    if (noDirectDefaultKeys.has(key)) {
      assert.equal(getDefaultW2Setting(key), undefined, `${key}: default не записан напрямую`);
    } else {
      assert.notEqual(getDefaultW2Setting(key), undefined, `${key} обязан иметь дефолт`);
    }
  }

  assert.equal(noDirectDefaultKeys.size, 5);
});

test('getDefaultW2Setting отдаёт дефолт только для ключей волны 2', () => {
  assert.equal(getDefaultW2Setting('archive-done-after-days'), 30);
  assert.equal(getDefaultW2Setting('archive-done-auto'), false);
  assert.equal(getDefaultW2Setting('kanban-journal-enabled'), false);
  assert.deepEqual(getDefaultW2Setting('subtask-display'), W2_EMPTY_SUBTASK_DISPLAY);
  assert.equal(getDefaultW2Setting('kanban-card-templates'), undefined);
  assert.deepEqual(getDefaultW2Setting('kanban-saved-views'), []);
});

test('ключи отображения — подмножество ключей доски (D31)', () => {
  for (const key of W2_VIEW_SETTING_KEYS) {
    assert.ok(W2_SETTING_KEYS.includes(key), `${key} должен быть и в KanbanSettings`);
  }
});

test('дефолтные пути считаются от папки данных (D37)', () => {
  const defaults = getDefaultW2Paths();

  assert.equal(defaults.dataFolder, 'Kanban');
  assert.equal(defaults.journalPath, 'Kanban/board-history.jsonl');
  assert.equal(defaults.reportsFolder, 'Kanban/reports');
  assert.equal(defaults.snapshotsFolder, 'Kanban/snapshots');
  assert.equal(defaults.presetsPath, 'Kanban/presets.md');

  const custom = getDefaultW2Paths('Работа/Доски');

  assert.equal(custom.journalPath, 'Работа/Доски/board-history.jsonl');

  // невалидная база откатывается к Kanban
  assert.equal(getDefaultW2Paths('..\\evil').dataFolder, 'Kanban');
});

test('валидация путей: относительный путь от корня vault разрешён', () => {
  const ok = normalizeVaultPath('Kanban/board-history.jsonl');

  assert.equal(ok.ok, true);
  assert.equal(ok.value, 'Kanban/board-history.jsonl');

  assert.equal(normalizeVaultPath('./Kanban//reports/').value, 'Kanban/reports');
  assert.equal(normalizeVaultPath('  Kanban  ').value, 'Kanban');
  assert.equal(isValidW2Path('Kanban/presets.md'), true);
});

test('валидация путей: `..` запрещён', () => {
  const parent = normalizeVaultPath('Kanban/../secret');

  assert.equal(parent.ok, false);
  assert.equal(parent.reason, 'parent-segment');
  assert.equal(normalizeVaultPath('..').reason, 'parent-segment');
});

test('валидация путей: абсолютные пути и обратные слэши запрещены', () => {
  assert.equal(normalizeVaultPath('/Kanban').reason, 'absolute');
  assert.equal(normalizeVaultPath('C:/Kanban').reason, 'absolute');
  // `C:\Kanban` — и абсолютный путь, и обратный слэш; важен сам отказ.
  assert.ok(['absolute', 'backslash'].includes(normalizeVaultPath('C:\\Kanban').reason));
  assert.equal(normalizeVaultPath('Kanban\\reports').reason, 'backslash');
  assert.equal(normalizeVaultPath('~/Kanban').reason, 'home-shorthand');
});

test('валидация путей: пустое и нестроковое значение не проходят', () => {
  assert.equal(normalizeVaultPath('').reason, 'empty');
  assert.equal(normalizeVaultPath('   ').reason, 'empty');
  assert.equal(normalizeVaultPath(null).reason, 'not-a-string');
  assert.equal(normalizeVaultPath(42).reason, 'not-a-string');
  assert.equal(normalizeVaultPath('Kanban\0/reports').reason, 'nul-byte');
});

test('resolveW2Path: невалидный путь не бросает, а даёт дефолт', () => {
  assert.equal(resolveW2Path('Kanban/reports', 'Kanban/reports'), 'Kanban/reports');
  assert.equal(resolveW2Path('../evil', 'Kanban/reports'), 'Kanban/reports');
  assert.equal(resolveW2Path(undefined, 'Kanban/reports'), 'Kanban/reports');
  assert.equal(resolveW2Path('', 'Kanban/reports'), 'Kanban/reports');
});

test('предупреждение о невалидном значении пишется один раз (§1)', () => {
  resetW2Warnings();
  assert.equal(getW2WarningCount(), 0);

  assert.equal(reportW2SettingProblem('kanban-data-folder', 'invalid-path:absolute'), true);
  assert.equal(reportW2SettingProblem('kanban-data-folder', 'invalid-path:absolute'), false);
  assert.equal(getW2WarningCount(), 1);

  assert.equal(reportW2SettingProblem('kanban-data-folder', 'invalid-path:empty'), true);
  assert.equal(getW2WarningCount(), 2);

  resetW2Warnings();
  assert.equal(getW2WarningCount(), 0);
});

test('subtask-display: дефолт — всё выключено (D42)', () => {
  assert.deepEqual(normalizeSubtaskDisplay(undefined), W2_EMPTY_SUBTASK_DISPLAY);
  assert.deepEqual(normalizeSubtaskDisplay(null), W2_EMPTY_SUBTASK_DISPLAY);
  assert.deepEqual(normalizeSubtaskDisplay('мусор'), W2_EMPTY_SUBTASK_DISPLAY);
  assert.deepEqual(normalizeSubtaskDisplay([1, 2, 3]), W2_EMPTY_SUBTASK_DISPLAY);
  assert.equal(isSubtaskDisplayEnabled(W2_EMPTY_SUBTASK_DISPLAY), false);
});

test('subtask-display: сериализация и десериализация сходятся (round-trip)', () => {
  const enabled = {
    indicator: true,
    cardCheckbox: false,
    subtaskText: true,
    subtaskCheckbox: true,
  };

  const serialized = serializeSubtaskDisplay(enabled);

  assert.deepEqual(serialized, enabled);
  assert.deepEqual(parseSubtaskDisplay(serialized), enabled);
  assert.deepEqual(parseSubtaskDisplay(JSON.stringify(enabled)), enabled);
  assert.equal(isSubtaskDisplayEnabled(enabled), true);

  // частичный объект дополняется выключенными полями
  assert.deepEqual(serializeSubtaskDisplay({ indicator: true }), {
    indicator: true,
    cardCheckbox: false,
    subtaskText: false,
    subtaskCheckbox: false,
  });

  // лишние поля отбрасываются, значения приводятся к boolean
  assert.deepEqual(serializeSubtaskDisplay({ indicator: 1, extra: true }), W2_EMPTY_SUBTASK_DISPLAY);
});

test('subtask-display: битый JSON не ломает разбор', () => {
  assert.deepEqual(parseSubtaskDisplay('{oops'), W2_EMPTY_SUBTASK_DISPLAY);
  assert.deepEqual(parseSubtaskDisplay(''), W2_EMPTY_SUBTASK_DISPLAY);
  assert.deepEqual(parseSubtaskDisplay('{"indicator": true}'), {
    indicator: true,
    cardCheckbox: false,
    subtaskText: false,
    subtaskCheckbox: false,
  });
});

test('card templates: JSON requires non-empty fields and unique ids', () => {
  const valid = [
    { id: 'task', name: 'Task', body: '- [ ] New task' },
    { id: 'note', name: 'Note', body: 'Capture details' },
  ];

  assert.deepEqual(parseKanbanCardTemplates(JSON.stringify(valid)), { ok: true, value: valid });
  assert.equal(parseKanbanCardTemplates('{oops').reason, 'invalid-json');
  assert.equal(parseKanbanCardTemplates('{}').reason, 'not-an-array');
  assert.equal(parseKanbanCardTemplates([{ id: '', name: 'Task', body: 'x' }]).reason, 'invalid-template');
  assert.equal(parseKanbanCardTemplates([{ id: 'x', name: 'Task', body: ' ' }]).reason, 'invalid-template');
  assert.equal(parseKanbanCardTemplates([
    { id: 'x', name: 'Task', body: 'one' },
    { id: ' x ', name: 'Task 2', body: 'two' },
  ]).reason, 'duplicate-id');
  assert.equal(formatKanbanCardTemplatesText(valid), JSON.stringify(valid, null, 2));
});

test('числа: отрицательные и мусор уходят в дефолт', () => {
  assert.equal(normalizeNonNegativeInt(14, 30), 14);
  assert.equal(normalizeNonNegativeInt('14', 30), 14);
  assert.equal(normalizeNonNegativeInt(-5, 30), 30);
  assert.equal(normalizeNonNegativeInt('abc', 30), 30);
  assert.equal(normalizeNonNegativeInt(undefined, 30), 30);
  assert.equal(normalizeNonNegativeInt(7.9, 30), 7);

  assert.equal(normalizeArchiveDoneAfterDays(undefined), 30);
  assert.equal(normalizeArchiveDoneAfterDays(-1), 30);
  assert.equal(normalizeLaneOverdueThresholdDays(undefined), 0);
  assert.equal(normalizeLaneOverdueThresholdDays(3), 3);
});

test('перечисления: неизвестное значение откатывается к дефолту', () => {
  assert.equal(normalizeCardCreationDate('on'), 'on');
  assert.equal(normalizeCardCreationDate('включено'), 'off');
  assert.equal(normalizeCardCreationDate(undefined), 'off');

  assert.equal(normalizeFocusMode('collapse'), 'collapse');
  assert.equal(normalizeFocusMode('hide'), 'hide');
  assert.equal(normalizeFocusMode('nope'), 'off');

  assert.equal(normalizeSwimlaneGroupBy('tag+date'), 'tag+date');
  assert.equal(normalizeSwimlaneGroupBy('assignee'), 'assignee');
  assert.equal(normalizeSwimlaneGroupBy('по-тегу'), 'none');

  assert.deepEqual(BOARD_STYLE_OPTIONS.map(({ value }) => value), [
    'classic', 'refined', 'lines', 'panels',
  ]);
  assert.equal(normalizeBoardStyle('classic'), 'classic');
  assert.equal(normalizeBoardStyle('refined'), 'refined');
  assert.equal(normalizeBoardStyle('lines'), 'lines');
  assert.equal(normalizeBoardStyle('panels'), 'panels');
  assert.equal(normalizeBoardStyle(undefined), 'classic');
  assert.equal(normalizeBoardStyle('future-style'), 'classic');
  assert.equal(W2_VIEW_SETTING_KEYS.includes('board-style'), false,
    'board appearance is durable configuration, not view-layout state');
});

test('список закреплённых колонок нормализуется', () => {
  assert.deepEqual(normalizeLaneList([' Готово ', '', 'Работа']), ['Готово', 'Работа']);
  assert.deepEqual(normalizeLaneList('Готово'), []);
  assert.deepEqual(normalizeLaneList(undefined), []);
});

test('карта разделов: разбор и формат стабильны', () => {
  const map = parseSectionMapText('Работа = Kanban/work-presets.md\n# комментарий\n\nПроекты=Kanban/p.md');

  assert.deepEqual(map, {
    Работа: 'Kanban/work-presets.md',
    Проекты: 'Kanban/p.md',
  });

  assert.equal(formatSectionMapText(map), 'Проекты = Kanban/p.md\nРабота = Kanban/work-presets.md');
  assert.deepEqual(parseSectionMapText('мусор без равно'), {});
  assert.deepEqual(parseSectionMapText('A = ../outside.md'), {});
  assert.equal(formatSectionMapText(undefined), '');
});

test('у каждой строки UI есть название и короткое описание (D36)', () => {
  for (const descriptor of W2_SETTINGS_CATALOG) {
    assert.ok(descriptor.labelRu.trim().length > 0, `${descriptor.key}: нет названия`);
    assert.ok(descriptor.labelKey.trim().length > 0, `${descriptor.key}: нет ключа перевода названия`);
    assert.ok(descriptor.descRu.trim().length > 0, `${descriptor.key}: нет описания (D36)`);
    assert.ok(descriptor.descKey.trim().length > 0, `${descriptor.key}: нет ключа перевода описания`);
    assert.ok(descriptor.defaultValue.trim().length > 0, `${descriptor.key}: нет дефолта в UI`);
    assert.ok(descriptor.boardFileNoteRu.trim().length > 0, `${descriptor.key}: нет ответа про запись в доску`);

    if (descriptor.rowKind === 'select') {
      assert.ok(
        Array.isArray(descriptor.options) && descriptor.options.length > 0,
        `${descriptor.key}: у селекта нет вариантов`
      );
    }
  }
});

function escapeForRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function readLocale(name) {
  return readFileSync(new URL(`../src/lang/locale/${name}.ts`, import.meta.url), 'utf8');
}

test('все строки волны 2 есть в локалях: ключи в en.ts, переводы в ru.ts', () => {
  const enSource = readLocale('en');
  const ruSource = readLocale('ru');
  const keys = getW2TranslationKeys();

  assert.ok(keys.length >= 60, `ожидалось не меньше 60 ключей перевода, получено ${keys.length}`);
  assert.equal(new Set(keys).size, keys.length, 'ключи перевода не должны дублироваться');

  for (const key of keys) {
    const quoted = `'${key}':`;

    assert.ok(enSource.includes(quoted), `en.ts: нет ключа «${key}»`);
    assert.ok(ruSource.includes(quoted), `ru.ts: нет ключа «${key}»`);
  }
});

test('русские переводы волны 2 не пустые и не равны английскому ключу', () => {
  const ruSource = readLocale('ru');

  for (const key of getW2TranslationKeys()) {
    const match = new RegExp(`'${escapeForRegExp(key)}':\\s*'([^']*)'`).exec(ruSource);

    assert.ok(match, `ru.ts: не разобрано значение для «${key}»`);
    assert.ok(match[1].trim().length > 0, `ru.ts: пустой перевод для «${key}»`);
    assert.notEqual(match[1], key, `ru.ts: «${key}» не переведён`);
  }
});

test('board style variants stay scoped and retain accessibility treatments', () => {
  const styles = readFileSync(new URL('../src/styles.less', import.meta.url), 'utf8');
  const variants = styles.slice(styles.indexOf('/* P2.16: visual variants'));

  assert.ok(variants.length > 0, 'P2.16 styles are present');
  for (const style of ['refined', 'lines', 'panels']) {
    assert.ok(variants.includes(`.kanban-plugin.kanban-plugin--board-style-${style}`), style);
  }
  assert.match(variants, /prefers-reduced-motion:\s*reduce/);
  assert.match(variants, /pointer:\s*coarse/);
  assert.match(variants, /\[role='listitem'\]:focus-visible/);
  const dropRule = /\.is-dropping\s*>\s*\.kanban-plugin__lane\s*\{([^}]*)\}/.exec(variants)?.[1] || '';
  assert.match(dropRule, /background-color:\s*hsla\(var\(--interactive-accent-hsl\),\s*0\.15\)/);
  assert.match(dropRule, /border-color:\s*hsla\(var\(--interactive-accent-hsl\),\s*1\)/);
  assert.match(dropRule, /outline:\s*1px solid hsla\(var\(--interactive-accent-hsl\),\s*1\)/);
  assert.doesNotMatch(variants, /\.workspace-leaf-content|\.workspace-split|\.view-content/);
  assert.doesNotMatch(variants, /overflow:\s*(?:hidden|clip)|max-height\s*:/);
  assert.doesNotMatch(variants, /visibility:\s*hidden|display:\s*none/);
});

test('новые строки не ломают существующие ключи локалей', () => {
  const enSource = readLocale('en');
  const ruSource = readLocale('ru');

  // контрольные строки из старых разделов плагина
  assert.ok(enSource.includes("'Open as kanban board':"), 'en.ts повреждён: нет старого ключа');
  assert.ok(ruSource.includes("'Open as kanban board':"), 'ru.ts повреждён: нет старого ключа');
  assert.ok(enSource.includes('export type Lang = typeof en;'), 'en.ts: потерян экспорт Lang');
  assert.ok(enSource.includes('export default en;'), 'en.ts: потерян default export');
  assert.ok(ruSource.includes('export default lang;'), 'ru.ts: потерян default export');
});
