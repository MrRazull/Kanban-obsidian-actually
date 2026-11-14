/**
 * K08 — проверки политики архива и лимита (R07–R10 на уровне unit).
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  appendAndLimitArchive,
  countArchiveTrim,
  isArchiveUnlimited,
  isValidArchiveLimit,
  parseArchiveLimit,
} from './.build/archiveLimit.js';

const old = ['old-1', 'old-2'];

test('R07/R09: unlimited keeps everything and appends to the end', () => {
  assert.deepEqual(appendAndLimitArchive(old, ['new'], -1), ['old-1', 'old-2', 'new']);
  assert.deepEqual(appendAndLimitArchive(old, ['new'], undefined), ['old-1', 'old-2', 'new']);
  assert.deepEqual(appendAndLimitArchive(old, ['new'], null), ['old-1', 'old-2', 'new']);
  assert.equal(isArchiveUnlimited(-1), true);
  assert.equal(isArchiveUnlimited(undefined), true);
  assert.equal(isArchiveUnlimited(2), false);
  assert.equal(isArchiveUnlimited(0), false);
});

test('R07: with limit 2 the freshly archived card survives', () => {
  assert.deepEqual(appendAndLimitArchive(old, ['new'], 2), ['old-2', 'new']);
});

test('R09: limit 0 empties the archive explicitly', () => {
  assert.deepEqual(appendAndLimitArchive(old, ['new'], 0), []);
  assert.deepEqual(appendAndLimitArchive([], [], 0), []);
});

test('R10: a larger package keeps the last N in source order', () => {
  assert.deepEqual(
    appendAndLimitArchive(['a'], ['b', 'c', 'd'], 2),
    ['c', 'd']
  );
  assert.deepEqual(appendAndLimitArchive([], ['x', 'y'], 1), ['y']);
});

test('R09: invalid values never delete data', () => {
  for (const limit of [NaN, 1.5, -2, -0.5]) {
    assert.equal(isValidArchiveLimit(limit), false);
    assert.deepEqual(appendAndLimitArchive(old, ['new'], limit), [
      'old-1',
      'old-2',
      'new',
    ]);
  }
});

test('parse: accepts integers including -1 and 0, rejects the rest', () => {
  assert.equal(parseArchiveLimit('-1'), -1);
  assert.equal(parseArchiveLimit('0'), 0);
  assert.equal(parseArchiveLimit('5'), 5);
  assert.equal(parseArchiveLimit(''), undefined);
  assert.equal(parseArchiveLimit('abc'), undefined);
  assert.equal(parseArchiveLimit('2.5'), undefined);
  assert.equal(parseArchiveLimit('-2'), undefined);
  assert.equal(parseArchiveLimit('007'), 7);
});

test('empty inputs are handled without throwing', () => {
  assert.deepEqual(appendAndLimitArchive(null, null, -1), []);
  assert.deepEqual(appendAndLimitArchive(undefined, undefined, 3), []);
});

test('R11: trim counter reports how many cards a lower limit would remove', () => {
  assert.equal(countArchiveTrim(['a', 'b', 'c'], 3), 0);
  assert.equal(countArchiveTrim(['a', 'b', 'c'], 2), 1);
  assert.equal(countArchiveTrim(['a', 'b', 'c'], 0), 3);
  assert.equal(countArchiveTrim(['a', 'b', 'c'], -1), 0);
  assert.equal(countArchiveTrim([], 2), 0);
});
