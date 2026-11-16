/**
 * B6.5 шаг 4b: навигация стрелками ↑/↓ внутри колонки.
 *
 * Проверяется чистая логика: какая клавиша наша, когда её нельзя перехватывать
 * (IME, поля ввода, модификаторы) и как считается соседняя карточка на границах
 * списка. DOM-часть (перевод фокуса) проверяется нативным прогоном в Obsidian.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  getAdjacentCardIndex,
  getCardArrowDirection,
  isTextEntryTarget,
  shouldHandleCardArrow,
} from './.build/cardNavigation.js';

const key = (overrides = {}) => ({ key: 'ArrowDown', ...overrides });

test('B6.5: только ArrowUp/ArrowDown считаются навигацией по колонке', () => {
  assert.equal(getCardArrowDirection('ArrowDown'), 'next');
  assert.equal(getCardArrowDirection('ArrowUp'), 'prev');

  for (const other of ['ArrowLeft', 'ArrowRight', 'Enter', 'Escape', 'Tab', 'a', '']) {
    assert.equal(getCardArrowDirection(other), null, `клавиша ${other} не должна быть навигацией`);
  }

  assert.equal(getCardArrowDirection(undefined), null);
  assert.equal(getCardArrowDirection(null), null);
});

test('B6.5: нажатие на карточке обрабатывается', () => {
  assert.equal(shouldHandleCardArrow(key()), 'next');
  assert.equal(shouldHandleCardArrow(key({ key: 'ArrowUp' })), 'prev');
  assert.equal(shouldHandleCardArrow(key({ targetTagName: 'DIV' })), 'next');
});

test('B6.5: IME и составной ввод не перехватываются', () => {
  // compositionstart/compositionupdate: браузер выставляет isComposing
  assert.equal(shouldHandleCardArrow(key({ isComposing: true })), null);
  // legacy-путь IME: keyCode 229
  assert.equal(shouldHandleCardArrow(key({ keyCode: 229 })), null);
  // keyCode обычной стрелки (40) при этом не блокирует обработку
  assert.equal(shouldHandleCardArrow(key({ keyCode: 40 })), 'next');
});

test('B6.5: внутри поля ввода стрелки остаются каретке', () => {
  for (const tag of ['INPUT', 'TEXTAREA', 'SELECT', 'textarea']) {
    assert.equal(shouldHandleCardArrow(key({ targetTagName: tag })), null, `тег ${tag}`);
  }

  // contenteditable (MarkdownEditor карточки) помечается флагом
  assert.equal(shouldHandleCardArrow(key({ targetIsEditable: true })), null);
  assert.equal(isTextEntryTarget({ key: 'ArrowDown', targetTagName: 'input' }), true);
  assert.equal(isTextEntryTarget({ key: 'ArrowDown', targetTagName: 'DIV' }), false);
});

test('B6.5: сочетания с модификаторами не перехватываются', () => {
  for (const modifier of ['altKey', 'ctrlKey', 'metaKey', 'shiftKey']) {
    assert.equal(shouldHandleCardArrow(key({ [modifier]: true })), null, modifier);
  }
});

test('B6.5: соседняя карточка в пределах списка', () => {
  assert.equal(getAdjacentCardIndex(0, 'next', 3), 1);
  assert.equal(getAdjacentCardIndex(1, 'next', 3), 2);
  assert.equal(getAdjacentCardIndex(2, 'prev', 3), 1);
  assert.equal(getAdjacentCardIndex(1, 'prev', 3), 0);
});

test('B6.5: границы списка не перескакивают и не заворачиваются', () => {
  assert.equal(getAdjacentCardIndex(0, 'prev', 3), null);
  assert.equal(getAdjacentCardIndex(2, 'next', 3), null);
  assert.equal(getAdjacentCardIndex(0, 'prev', 1), null);
  assert.equal(getAdjacentCardIndex(0, 'next', 1), null);
});

test('B6.5: некорректный индекс и пустой список дают null', () => {
  assert.equal(getAdjacentCardIndex(-1, 'next', 3), null);
  assert.equal(getAdjacentCardIndex(3, 'next', 3), null);
  assert.equal(getAdjacentCardIndex(0, 'next', 0), null);
  assert.equal(getAdjacentCardIndex(0.5, 'next', 3), null);
  assert.equal(getAdjacentCardIndex(0, 'next', 1.5), null);
});