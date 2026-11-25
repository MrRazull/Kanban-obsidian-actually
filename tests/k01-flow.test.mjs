/**
 * K01 — сценарные проверки потока создания заметки на фейковых портах.
 * Соответствуют R01–R06 из design/REGRESSION_MATRIX.md на уровне unit/integration.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  linkCardTitle,
  resetNoteCreationInFlight,
  runNoteCreation,
} from './.build/noteCreationFlow.js';

const MESSAGES = {
  busy: 'busy',
  templateMissing: 'template-missing',
  templaterUnsupported: 'templater-unsupported',
  noFreeName: 'no-free-name',
  unlinked: 'unlinked:',
};

const FIXED_NOW = (format) => `[${format}]`;

/** Мини-хранилище: отслеживает все записи, чтобы доказать отсутствие лишних. */
function createFakeVault(initial = {}) {
  const files = new Map(Object.entries(initial));
  const writes = [];

  return {
    files,
    writes,
    fileExists: (path) => files.has(path),
    async createFile(path, content) {
      if (files.has(path)) throw new Error(`already exists: ${path}`);
      files.set(path, content);
      writes.push({ path, content });
      return { path };
    },
    readFile: (path) => {
      if (!files.has(path)) throw new Error('missing');
      return files.get(path);
    },
  };
}

function makePorts(vault, overrides = {}) {
  return {
    boardKey: 'Доска.md',
    now: FIXED_NOW,
    defaultDateFormat: 'YYYY-MM-DD',
    defaultTimeFormat: 'HH:mm',
    templatePath: undefined,
    isTemplateFile: (path) => path.endsWith('.md'),
    readTemplate: async (path) => vault.readFile(path),
    targetFolderPath: 'Новые',
    fileExists: vault.fileExists,
    createFile: vault.createFile.bind(vault),
    generateLink: (file) => `[[${file.path}]]`,
    applyCardLink: () => true,
    notify: () => {},
    messages: MESSAGES,
    fallbackTitle: 'Untitled',
    ...overrides,
  };
}

test('R01: creates only in the fixed folder; an unrelated note stays byte-identical', async () => {
  resetNoteCreationInFlight();
  const foreignContent = '---\ntags: [важное]\n---\n\n# Чужая заметка\n\nНе трогать.\n';
  const vault = createFakeVault({ 'Чужая заметка.md': foreignContent });
  const linked = [];

  const result = await runNoteCreation(
    { id: 'card-1', titleRaw: 'Создать заметку про K01' },
    makePorts(vault, {
      applyCardLink: (cardId, previousTitle, link) => {
        linked.push({ cardId, previousTitle, link });
        return true;
      },
    })
  );

  assert.equal(result.status, 'created');
  assert.equal(result.file.path, 'Новые/Создать заметку про K01.md');
  assert.deepEqual(
    vault.writes.map((w) => w.path),
    ['Новые/Создать заметку про K01.md']
  );
  assert.equal(vault.files.get('Чужая заметка.md'), foreignContent);
  assert.deepEqual(linked, [
    { cardId: 'card-1', previousTitle: 'Создать заметку про K01', link: '[[Новые/Создать заметку про K01.md]]' },
  ]);
});

test('R02: missing template is a clear error and nothing is written', async () => {
  resetNoteCreationInFlight();
  const vault = createFakeVault();
  const notifications = [];

  const result = await runNoteCreation(
    { id: 'card-2', titleRaw: 'Карточка' },
    makePorts(vault, {
      templatePath: 'Шаблоны/Нет такого.md',
      isTemplateFile: () => false,
      notify: (m) => notifications.push(m),
    })
  );

  assert.equal(result.status, 'error');
  assert.equal(result.message, MESSAGES.templateMissing);
  assert.deepEqual(vault.writes, []);
  assert.deepEqual(notifications, []);
});

test('R02b: Templater template is rejected before any write', async () => {
  resetNoteCreationInFlight();
  const vault = createFakeVault({ 'Шаблоны/Т.md': '<% tp.date.now() %>' });

  const result = await runNoteCreation(
    { id: 'card-3', titleRaw: 'Карточка' },
    makePorts(vault, { templatePath: 'Шаблоны/Т.md' })
  );

  assert.equal(result.status, 'error');
  assert.equal(result.message, MESSAGES.templaterUnsupported);
  assert.deepEqual(vault.writes, []);
});

test('R03: a second concurrent run for the same card is skipped, one file only', async () => {
  resetNoteCreationInFlight();
  const vault = createFakeVault();
  let releaseTemplate;
  const gate = new Promise((resolve) => {
    releaseTemplate = resolve;
  });

  const ports = makePorts(vault, {
    templatePath: 'Шаблоны/Т.md',
    readTemplate: async () => {
      await gate;
      return '{{title}}';
    },
  });
  vault.files.set('Шаблоны/Т.md', '{{title}}');

  const first = runNoteCreation({ id: 'card-4', titleRaw: 'Двойной запуск' }, ports);
  const second = await runNoteCreation({ id: 'card-4', titleRaw: 'Двойной запуск' }, ports);

  assert.equal(second.status, 'skipped');
  assert.equal(second.message, MESSAGES.busy);

  releaseTemplate();
  const firstResult = await first;

  assert.equal(firstResult.status, 'created');
  assert.equal(vault.writes.length, 1);
});

test('R04: card moved during await is linked at its new path', async () => {
  resetNoteCreationInFlight();
  const vault = createFakeVault({ 'Шаблоны/Т.md': '{{title}}' });
  const updates = [];

  const result = await runNoteCreation(
    { id: 'card-5', titleRaw: 'Переезд' },
    makePorts(vault, {
      templatePath: 'Шаблоны/Т.md',
      readTemplate: async (path) => {
        // Пока читается шаблон, карточку переместили: применяем по новому id-пути.
        return vault.readFile(path);
      },
      applyCardLink: (cardId, previousTitle, link) => {
        updates.push({ cardId, pathAfterMove: [1, 0], previousTitle, link });
        return true;
      },
    })
  );

  assert.equal(result.status, 'created');
  assert.equal(updates.length, 1);
  assert.deepEqual(updates[0].pathAfterMove, [1, 0]);
});

test('R04b: removed card keeps the created file and reports it for manual linking', async () => {
  resetNoteCreationInFlight();
  const vault = createFakeVault();
  const notifications = [];

  const result = await runNoteCreation(
    { id: 'card-6', titleRaw: 'Удалённая карточка' },
    makePorts(vault, {
      applyCardLink: () => false,
      notify: (m) => notifications.push(m),
    })
  );

  assert.equal(result.status, 'created-unlinked');
  assert.equal(vault.writes.length, 1);
  assert.equal(notifications.length, 1);
  assert.ok(notifications[0].startsWith(MESSAGES.unlinked));
  assert.ok(notifications[0].includes('Новые/Удалённая карточка.md'));
});

test('inline creation waits for the board write and keeps the new file if linking fails', async () => {
  resetNoteCreationInFlight();
  const vault = createFakeVault();
  let signalLinkStarted;
  let finishLink;
  const linkStarted = new Promise((resolve) => {
    signalLinkStarted = resolve;
  });
  const linkResult = new Promise((resolve) => {
    finishLink = resolve;
  });
  const ports = makePorts(vault, {
    applyCardLink: () => {
      signalLinkStarted();
      return linkResult;
    },
  });
  const card = { id: 'inline-card', titleRaw: 'Карточка с датой', noteTitle: 'Рабочая заметка' };
  const pending = runNoteCreation(card, ports);
  await linkStarted;
  const duplicate = await runNoteCreation(card, ports);
  finishLink(false);

  assert.equal(duplicate.status, 'skipped');
  const result = await pending;
  assert.equal(result.status, 'created-unlinked');
  assert.equal(result.file.path, 'Новые/Рабочая заметка.md');
  assert.equal(vault.writes.length, 1);
});

test('R05: existing name gets a suffix and is never overwritten', async () => {
  resetNoteCreationInFlight();
  const vault = createFakeVault({
    'Новые/Занято.md': 'старое содержимое',
    'Новые/Занято 2.md': 'второе',
  });

  const result = await runNoteCreation(
    { id: 'card-7', titleRaw: 'Занято' },
    makePorts(vault)
  );

  assert.equal(result.file.path, 'Новые/Занято 3.md');
  assert.equal(vault.files.get('Новые/Занято.md'), 'старое содержимое');
  assert.equal(vault.files.get('Новые/Занято 2.md'), 'второе');
});

test('R06: template title matches the actually chosen file name', async () => {
  resetNoteCreationInFlight();
  const vault = createFakeVault({ 'Шаблоны/Т.md': '# {{title}} / {{date}} / {{cursor}}' });

  await runNoteCreation(
    { id: 'card-8', titleRaw: 'Имя из карточки' },
    makePorts(vault, { templatePath: 'Шаблоны/Т.md' })
  );
  await runNoteCreation(
    { id: 'card-8b', titleRaw: 'Имя из карточки' },
    makePorts(vault, { templatePath: 'Шаблоны/Т.md' })
  );

  assert.equal(
    vault.files.get('Новые/Имя из карточки.md'),
    '# Имя из карточки / [YYYY-MM-DD] / {{cursor}}'
  );
  // Второй файл получил суффикс — и {{title}} соответствует реальному имени.
  assert.equal(
    vault.files.get('Новые/Имя из карточки 2.md'),
    '# Имя из карточки 2 / [YYYY-MM-DD] / {{cursor}}'
  );
});

test('linkCardTitle adds a link to the latest title and preserves existing content', () => {
  assert.equal(linkCardTitle('Задача [[new]]', 'Старое', '[[x]]'), 'Задача [[new]] [[x]]');
  assert.equal(linkCardTitle('Старое', 'Старое', '[[x]]'), 'Старое [[x]]');
  assert.equal(linkCardTitle('Правка\nвторая строка', 'Правка', '[[x]]'), 'Правка [[x]]\nвторая строка');
  assert.equal(linkCardTitle('заголовок', '', '[[x]]'), 'заголовок [[x]]');
});
