import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';

const bundled = await build({
  entryPoints: ['src/features/boardJournal.ts'],
  bundle: true,
  write: false,
  format: 'esm',
  platform: 'node',
  target: 'node20',
  logLevel: 'silent',
});
const boardJournal = await import(
  'data:text/javascript;base64,' + Buffer.from(bundled.outputFiles[0].text).toString('base64')
);

class MemoryStorage {
  files = new Map();
  appendCalls = 0;
  createCalls = 0;

  async readText(path) { return this.files.has(path) ? this.files.get(path) : null; }
  async appendText(path, text) {
    this.appendCalls++;
    this.files.set(path, (this.files.get(path) ?? '') + text);
  }
  async createText(path, text) {
    this.createCalls++;
    if (this.files.has(path)) throw new Error(`File already exists: ${path}`);
    this.files.set(path, text);
  }
}

const item = ({ titleRaw, blockId, checked = false, checkChar, createdAt, completedAt } = {}) => ({
  id: blockId || titleRaw,
  data: {
    titleRaw,
    blockId,
    checked,
    checkChar: checkChar ?? (checked ? 'x' : ' '),
    metadata: { createdAt, completedAt },
  },
});

const makeBoard = (lanes = [], archive = []) => ({
  id: 'board.md',
  children: lanes.map(({ title, items }) => ({
    id: title,
    data: { title },
    children: items,
  })),
  data: { archive },
});

const project = boardJournal.projectBoardCards;
const serviceFor = (storage, now = () => '2026-01-03T00:00:00.000Z', settings = {}) =>
  new boardJournal.BoardJournalService(storage, settings, { now });

test('projection keeps duplicate fallback and block identities separate and marks collisions', () => {
  const board = makeBoard([
    { title: 'Todo', items: [item({ titleRaw: 'Same title' }), item({ titleRaw: 'Same title' }),
      item({ titleRaw: 'First duplicate block', blockId: 'same-block' }),
      item({ titleRaw: 'Second duplicate block', blockId: 'same-block' })] },
  ]);
  const projection = project(board);

  assert.equal(projection.cards.length, 4);
  assert.equal(new Set(projection.cards.map(card => card.cardKey)).size, 4);
  assert.ok(projection.cards.every(card => card.identityAmbiguous));
  assert.equal(projection.identityIssues.length, 2);
  assert.ok(projection.cards[0].cardKey !== projection.cards[1].cardKey);
  assert.ok(projection.cards[2].cardKey !== projection.cards[3].cardKey);
});

test('default and custom Tasks status classification excludes cancelled cards from WIP', async () => {
  const storage = new MemoryStorage();
  const service = serviceFor(storage);
  const board = makeBoard([
    { title: 'Todo', items: [item({ titleRaw: 'Cancelled', blockId: 'cancelled', checkChar: '-' })] },
    { title: 'Done', items: [item({ titleRaw: 'Complete', blockId: 'complete', checkChar: 'X' })] },
  ]);
  const projection = project(board);
  assert.equal(projection.cards.find(card => card.blockId === 'cancelled').cancelled, true);
  assert.equal(projection.cards.find(card => card.blockId === 'complete').complete, true);

  const custom = project(board, (symbol) => symbol === '!' ? 'cancelled' : symbol === 'd' ? 'complete' : 'open');
  assert.equal(custom.cards.find(card => card.blockId === 'cancelled').cancelled, false);
  assert.equal(custom.cards.find(card => card.blockId === 'complete').complete, false);
  const customStatuses = project(makeBoard([{ title: 'Custom', items: [
    item({ titleRaw: 'Custom cancelled', blockId: 'custom-cancelled', checkChar: '!' }),
    item({ titleRaw: 'Custom done', blockId: 'custom-done', checkChar: 'd' }),
  ] }]), (symbol) => symbol === '!' ? 'cancelled' : symbol === 'd' ? 'complete' : 'open');
  assert.equal(customStatuses.cards.find(card => card.blockId === 'custom-cancelled').cancelled, true);
  assert.equal(customStatuses.cards.find(card => card.blockId === 'custom-done').complete, true);

  await service.startCoverage('boards/status.md', projection, '2026-01-01');
  const metrics = await service.flowMetrics('boards/status.md', { to: '2026-01-03' });
  assert.equal(metrics.wip.value, 0);
  assert.equal(metrics.wipByLane.status, 'known');
  assert.deepEqual(metrics.wipByLane.lanes.map(lane => [lane.lane, lane.count]), [['Todo', 0], ['Done', 0]]);
});

test('coverage is off by default and explicit baseline begins a bounded coverage window', async () => {
  const storage = new MemoryStorage();
  const service = serviceFor(storage);
  const before = project(makeBoard([{ title: 'Todo', items: [] }]));
  const after = project(makeBoard([{ title: 'Todo', items: [item({ titleRaw: 'Created', blockId: 'created' })] }]));

  const offDigest = await service.digest('boards/plan.md');
  assert.equal(offDigest[0].coverage.status, 'off');
  assert.match(offDigest[0].coverage.coverageText, /Coverage is off/);
  const ignored = await service.recordCommittedChange('boards/plan.md', before, after, '2026-01-02');
  assert.equal(ignored.ok, true);
  assert.equal(ignored.value.recorded, false);
  assert.equal(ignored.value.reason, 'coverage-off');
  assert.equal(storage.appendCalls, 0);

  const started = await service.startCoverage('boards/plan.md', before, '2026-01-01');
  assert.equal(started.ok, true);
  assert.equal(started.value.event.type, 'coverage-start');
  assert.equal(started.value.coverage.status, 'complete');
  assert.match(started.value.coverage.coverageText, /Earlier activity is outside/);
  const digest = await service.digest('boards/plan.md');
  assert.equal(digest[0].counts.create, undefined, 'the baseline is not misreported as created work');
  assert.equal(digest[0].coverage.startedAt, '2026-01-01T00:00:00.000Z');
});

test('explicit coverage gaps append a state snapshot only after tracking starts', async () => {
  const storage = new MemoryStorage();
  const service = serviceFor(storage);
  const baseline = project(makeBoard([{ title: 'Todo', items: [item({ titleRaw: 'Existing', blockId: 'existing' })] }]));
  const off = await service.markCoverageGap('boards/gap.md', baseline, 'Journal disabled');
  assert.equal(off.ok, true);
  assert.equal(off.value.recorded, false);
  assert.equal(storage.appendCalls, 0);

  await service.startCoverage('boards/gap.md', baseline, '2026-01-01');
  const gap = await service.markCoverageGap('boards/gap.md', baseline, 'Journal disabled', '2026-01-02');
  assert.equal(gap.ok, true);
  assert.equal(gap.value.recorded, true);
  assert.equal(gap.value.event.type, 'coverage-gap');
  assert.deepEqual(gap.value.event.cards.map(card => card.blockId), ['existing']);
  assert.equal(gap.value.coverage.status, 'partial');
});

test('committed diffs append create, move, update, complete, archive and delete events', async () => {
  const storage = new MemoryStorage();
  const service = serviceFor(storage);
  const beforeBoard = makeBoard([
    { title: 'Todo', items: [
      item({ titleRaw: 'Alpha', blockId: 'a' }),
      item({ titleRaw: 'Beta', blockId: 'b' }),
      item({ titleRaw: 'Completed later', blockId: 'c' }),
    ] },
    { title: 'Doing', items: [] },
  ]);
  const afterBoard = makeBoard([
    { title: 'Todo', items: [item({ titleRaw: 'New card', blockId: 'd' })] },
    { title: 'Doing', items: [item({ titleRaw: 'Alpha edited', blockId: 'a', checked: true })] },
  ], [item({ titleRaw: 'Completed later', blockId: 'c', checked: true })]);
  const before = project(beforeBoard);
  const after = project(afterBoard);

  assert.equal((await service.startCoverage('boards/plan.md', before, '2026-01-01')).ok, true);
  const recorded = await service.recordCommittedChange('boards/plan.md', before, after, '2026-01-02');
  assert.equal(recorded.ok, true);
  assert.equal(recorded.value.recorded, true);
  const types = recorded.value.events.map(event => event.type);
  for (const type of ['create', 'move', 'update', 'complete', 'archive', 'delete']) {
    assert.ok(types.includes(type), `expected ${type} in ${types.join(', ')}`);
  }

  const digest = (await service.digest('boards/plan.md'))[0];
  assert.equal(digest.coverage.status, 'complete');
  assert.equal(digest.currentCards.length, after.cards.length);
  assert.deepEqual(digest.currentCards.map(card => card.cardKey).sort(), after.cards.map(card => card.cardKey).sort());
});

test('no-op committed pairs append no event and shared journal isolates multiple boards', async () => {
  const storage = new MemoryStorage();
  const service = serviceFor(storage);
  const one = project(makeBoard([{ title: 'One', items: [item({ titleRaw: 'Card one', blockId: 'one' })] }]));
  const two = project(makeBoard([{ title: 'Two', items: [item({ titleRaw: 'Card two', blockId: 'two' })] }]));
  await service.startCoverage('boards/one.md', one, '2026-01-01');
  await service.startCoverage('boards/two.md', two, '2026-01-01');
  const appendsBefore = storage.appendCalls;
  const noop = await service.recordCommittedChange('boards/one.md', one, one, '2026-01-02');
  assert.equal(noop.ok, true);
  assert.equal(noop.value.reason, 'no-op');
  assert.equal(storage.appendCalls, appendsBefore);

  const all = await service.digest();
  assert.deepEqual(all.map(entry => entry.boardPath).sort(), ['boards/one.md', 'boards/two.md']);
  assert.equal(all.find(entry => entry.boardPath === 'boards/one.md').currentCards[0].blockId, 'one');
  assert.equal(all.find(entry => entry.boardPath === 'boards/two.md').currentCards[0].blockId, 'two');
});

test('flow metrics return unknown dates instead of zero and count observed throughput and WIP', async () => {
  const storage = new MemoryStorage();
  const service = serviceFor(storage);
  const before = project(makeBoard([{ title: 'Doing', items: [
    item({ titleRaw: 'Known start', blockId: 'age-known', createdAt: '2025-12-29' }),
    item({ titleRaw: 'Missing start', blockId: 'age-unknown' }),
    item({ titleRaw: 'Cycle known', blockId: 'cycle-known', createdAt: '2025-12-30' }),
    item({ titleRaw: 'Cycle unknown', blockId: 'cycle-unknown' }),
  ] }]));
  const after = project(makeBoard([{ title: 'Doing', items: [
    item({ titleRaw: 'Known start', blockId: 'age-known', createdAt: '2025-12-29' }),
    item({ titleRaw: 'Missing start', blockId: 'age-unknown' }),
    item({ titleRaw: 'Cycle known', blockId: 'cycle-known', createdAt: '2025-12-30', checked: true }),
    item({ titleRaw: 'Cycle unknown', blockId: 'cycle-unknown', checked: true }),
  ] }]));

  await service.startCoverage('boards/flow.md', before, '2026-01-01');
  await service.recordCommittedChange('boards/flow.md', before, after, '2026-01-02');
  const metrics = await service.flowMetrics('boards/flow.md', { to: '2026-01-03' });

  assert.equal(metrics.age.medianMs, 5 * 24 * 60 * 60 * 1000);
  assert.equal(metrics.age.knownCards, 1);
  assert.equal(metrics.age.unknownCards, 1);
  assert.equal(metrics.cycle.medianMs, 3 * 24 * 60 * 60 * 1000);
  assert.equal(metrics.cycle.knownCards, 1);
  assert.equal(metrics.cycle.unknownCards, 1);
  assert.equal(metrics.throughput.value, 2);
  assert.equal(metrics.wip.value, 2);
  assert.equal(metrics.coverage.status, 'complete');
});

test('flow metrics replay only through to and report the WIP count for each represented lane', async () => {
  const storage = new MemoryStorage();
  const service = serviceFor(storage);
  const before = project(makeBoard([
    { title: 'Todo', items: [item({ titleRaw: 'Will finish', blockId: 'finish' })] },
    { title: 'Doing', items: [] },
  ]));
  const completed = project(makeBoard([
    { title: 'Todo', items: [] },
    { title: 'Doing', items: [item({ titleRaw: 'Will finish', blockId: 'finish', checked: true })] },
  ]));
  const afterTo = project(makeBoard([
    { title: 'Todo', items: [item({ titleRaw: 'Future card', blockId: 'future' })] },
    { title: 'Doing', items: [item({ titleRaw: 'Will finish', blockId: 'finish', checked: true })] },
  ]));

  await service.startCoverage('boards/window.md', before, '2026-01-01');
  await service.recordCommittedChange('boards/window.md', before, completed, '2026-01-02');
  await service.recordCommittedChange('boards/window.md', completed, afterTo, '2026-01-04');
  const metrics = await service.flowMetrics('boards/window.md', { from: '2026-01-01', to: '2026-01-03' });

  assert.equal(metrics.throughput.value, 1);
  assert.equal(metrics.wip.value, 0, 'card created after to is excluded');
  assert.deepEqual(metrics.wipByLane.lanes.map(lane => [lane.lane, lane.count]), [['Todo', 0], ['Doing', 0]]);
  assert.equal(metrics.wipByLane.status, 'known');
  assert.equal(metrics.window.to, '2026-01-03T00:00:00.000Z');

  const laterWindow = await service.flowMetrics('boards/window.md', { from: '2026-01-03', to: '2026-01-03' });
  assert.equal(laterWindow.throughput.value, 0, 'completion before from is outside the metric window');
  assert.equal(laterWindow.cycle.knownCards, 0, 'completed cards before from are outside the cycle sample');
});

test('digest filters events by both dates, excludes future replay, and flags periods before coverage', async () => {
  const storage = new MemoryStorage();
  const service = serviceFor(storage);
  const empty = project(makeBoard([{ title: 'Todo', items: [] }]));
  const one = project(makeBoard([{ title: 'Todo', items: [item({ titleRaw: 'One', blockId: 'one' })] }]));
  const moved = project(makeBoard([
    { title: 'Todo', items: [] },
    { title: 'Doing', items: [item({ titleRaw: 'One', blockId: 'one' })] },
  ]));
  const completed = project(makeBoard([
    { title: 'Todo', items: [] },
    { title: 'Doing', items: [item({ titleRaw: 'One', blockId: 'one', checked: true })] },
  ]));

  await service.startCoverage('boards/digest-window.md', empty, '2026-01-01');
  await service.recordCommittedChange('boards/digest-window.md', empty, one, '2026-01-02');
  await service.recordCommittedChange('boards/digest-window.md', one, moved, '2026-01-03');
  await service.recordCommittedChange('boards/digest-window.md', moved, completed, '2026-01-04');

  const digest = (await service.digest('boards/digest-window.md', { from: '2026-01-03', to: '2026-01-03' }))[0];
  assert.deepEqual(digest.events.map(event => event.type), ['move']);
  assert.equal(digest.currentCards[0].complete, false, 'the later completion is excluded from replay');
  assert.equal(digest.coverage.status, 'complete');

  const beforeCoverage = (await service.digest('boards/digest-window.md', {
    from: '2025-12-31', to: '2026-01-02',
  }))[0];
  assert.equal(beforeCoverage.coverage.status, 'partial');
  assert.equal(beforeCoverage.coverage.startedAt, '2026-01-01T00:00:00.000Z');
  assert.match(beforeCoverage.coverage.coverageText, /Coverage starts at 2026-01-01/);
  assert.match(beforeCoverage.coverage.coverageText, /Requested period begins before coverage started/);

  const beforeTracking = (await service.digest('boards/digest-window.md', {
    to: '2025-12-31',
  }))[0];
  assert.equal(beforeTracking.coverage.complete, false);
  assert.equal(beforeTracking.coverage.startedAt, '2026-01-01T00:00:00.000Z');
  assert.match(beforeTracking.coverage.coverageText, /before tracking began/);
});

test('creation and completion markers are read only from the top line', () => {
  const creation = String.fromCodePoint(0x2795);
  const completion = String.fromCodePoint(0x2705);
  const projection = project(makeBoard([{ title: 'Todo', items: [
    item({ titleRaw: `Top ${creation}2026-01-01 ${completion}2026-01-02\nSubtask ${creation}2025-12-01`, blockId: 'top' }),
    item({ titleRaw: `Nested dates\n${creation}2025-12-01\n${completion}2026-01-02`, blockId: 'nested' }),
  ] }]));

  assert.equal(projection.cards.find(card => card.blockId === 'top').createdAt, '2026-01-01T00:00:00.000Z');
  assert.equal(projection.cards.find(card => card.blockId === 'top').completedAt, '2026-01-02T00:00:00.000Z');
  assert.equal(projection.cards.find(card => card.blockId === 'nested').createdAt, undefined);
  assert.equal(projection.cards.find(card => card.blockId === 'nested').completedAt, undefined);
});

test('same-commit create and completion without separate dates stays unknown, not a zero cycle', async () => {
  const storage = new MemoryStorage();
  const service = serviceFor(storage);
  const before = project(makeBoard([{ title: 'Done', items: [] }]));
  const after = project(makeBoard([{ title: 'Done', items: [
    item({ titleRaw: 'Created already done', blockId: 'same-commit', checked: true }),
  ] }]));

  await service.startCoverage('boards/same-commit.md', before, '2026-01-01');
  await service.recordCommittedChange('boards/same-commit.md', before, after, '2026-01-02');
  const metrics = await service.flowMetrics('boards/same-commit.md', { to: '2026-01-03' });

  assert.equal(metrics.cycle.medianMs, null);
  assert.equal(metrics.cycle.knownCards, 0);
  assert.equal(metrics.cycle.unknownCards, 1);
});

test('text changes to fallback hashes are not reported as proven continuous cycles', async () => {
  const storage = new MemoryStorage();
  const service = serviceFor(storage);
  const before = project(makeBoard([{ title: 'Doing', items: [
    item({ titleRaw: 'Old title ➕ 2026-01-01' }),
  ] }]));
  const after = project(makeBoard([{ title: 'Doing', items: [
    item({ titleRaw: 'New title ➕ 2026-01-01', checked: true }),
  ] }]));

  await service.startCoverage('boards/fallback.md', before, '2026-01-01');
  const recorded = await service.recordCommittedChange('boards/fallback.md', before, after, '2026-01-02');
  assert.equal(recorded.ok, true);
  assert.ok(recorded.value.events.some(event => event.type === 'coverage-gap'));
  assert.ok(recorded.value.events.some(event => event.type === 'delete'));
  assert.ok(recorded.value.events.some(event => event.type === 'create'));
  assert.ok(recorded.value.events.some(event => event.type === 'complete'));

  const metrics = await service.flowMetrics('boards/fallback.md', { to: '2026-01-03' });
  assert.equal(metrics.cycle.medianMs, null);
  assert.equal(metrics.cycle.knownCards, 0);
  assert.equal(metrics.cycle.unknownCards, 1);
  assert.equal(metrics.coverage.status, 'partial');
});

test('manual snapshots are explicit JSON files and compare model changes without board writes', async () => {
  const storage = new MemoryStorage();
  const service = serviceFor(storage);
  const boardFile = 'boards/snapshot.md';
  const before = project(makeBoard([
    { title: 'Todo', items: [item({ titleRaw: 'Keep', blockId: 'keep' }), item({ titleRaw: 'Remove', blockId: 'remove' })] },
    { title: 'Doing', items: [] },
  ]));
  const after = project(makeBoard([
    { title: 'Todo', items: [item({ titleRaw: 'Added', blockId: 'added' })] },
    { title: 'Doing', items: [item({ titleRaw: 'Keep edited', blockId: 'keep' })] },
  ]));
  const boardMarkdown = 'The board document is outside this storage adapter.';

  assert.equal(storage.createCalls, 0, 'construction and projection do not create snapshots');
  const first = await service.createManualSnapshot(boardFile, before, '2026-01-01');
  assert.equal(first.ok, true);
  assert.equal(first.value.diff.comparable, false);
  assert.match(first.value.snapshotPath, /^Kanban\/snapshots\//);
  assert.deepEqual(JSON.parse(storage.files.get(first.value.snapshotPath)).projection.lanes, [
    { lane: 'Todo', laneIndex: 0 },
    { lane: 'Doing', laneIndex: 1 },
  ]);
  const second = await service.createManualSnapshot(boardFile, after, '2026-01-02');
  assert.equal(second.ok, true);
  assert.equal(second.value.diff.comparable, true);
  assert.equal(second.value.diff.added.length, 1);
  assert.equal(second.value.diff.removed.length, 1);
  assert.equal(second.value.diff.moved.length, 1);
  assert.equal(second.value.diff.textChanged.length, 1);
  assert.equal(storage.files.has(boardFile), false);
  assert.equal(boardMarkdown, 'The board document is outside this storage adapter.');

  const appendCount = storage.appendCalls;
  const createCount = storage.createCalls;
  const digest = await service.digest(boardFile);
  assert.equal(digest[0].coverage.status, 'off', 'a manual snapshot does not start event coverage');
  assert.equal(storage.appendCalls, appendCount, 'digest is read-only');
  assert.equal(storage.createCalls, createCount, 'digest is read-only');
  assert.equal(second.value.snapshotPath !== first.value.snapshotPath, true);
});

test('compareCurrentToSnapshot reads an explicit snapshot and never writes', async () => {
  const storage = new MemoryStorage();
  const service = serviceFor(storage);
  const boardFile = 'boards/compare.md';
  const before = project(makeBoard([{ title: 'Todo', items: [item({ titleRaw: 'Old', blockId: 'one' })] }]));
  const after = project(makeBoard([{ title: 'Doing', items: [item({ titleRaw: 'New', blockId: 'one' })] }]));
  const snapshot = await service.createManualSnapshot(boardFile, before, '2026-01-01');
  assert.equal(snapshot.ok, true);

  const appendCalls = storage.appendCalls;
  const createCalls = storage.createCalls;
  const result = await service.compareCurrentToSnapshot(boardFile, after, snapshot.value.snapshotPath, '2026-01-02');
  assert.equal(result.ok, true);
  assert.equal(result.value.moved.length, 1);
  assert.equal(result.value.textChanged.length, 1);
  assert.equal(storage.appendCalls, appendCalls);
  assert.equal(storage.createCalls, createCalls);

  const unsafe = await service.compareCurrentToSnapshot(boardFile, after, '../outside.json');
  assert.equal(unsafe.ok, false);
  const malformedPath = 'Kanban/snapshots/malformed.json';
  storage.files.set(malformedPath, '{not json');
  const malformed = await service.compareCurrentToSnapshot(boardFile, after, malformedPath);
  assert.equal(malformed.ok, false);
});

test('lane-only commits update empty-lane WIP and legacy lane metadata remains partial', async () => {
  const storage = new MemoryStorage();
  const service = serviceFor(storage);
  const before = project(makeBoard([{ title: 'Todo', items: [] }]));
  const after = project(makeBoard([
    { title: 'Todo', items: [] },
    { title: 'Later', items: [] },
  ]));
  await service.startCoverage('boards/lanes.md', before, '2026-01-01');
  const changed = await service.recordCommittedChange('boards/lanes.md', before, after, '2026-01-02');
  assert.equal(changed.ok, true);
  assert.ok(changed.value.events.some(event => event.type === 'lanes-update'));
  const metrics = await service.flowMetrics('boards/lanes.md', { to: '2026-01-03' });
  assert.equal(metrics.wipByLane.status, 'known');
  assert.deepEqual(metrics.wipByLane.lanes.map(lane => [lane.lane, lane.count]), [['Todo', 0], ['Later', 0]]);

  const legacyStorage = new MemoryStorage();
  const legacyService = serviceFor(legacyStorage);
  const legacy = project(makeBoard([{ title: 'Legacy', items: [] }]));
  delete legacy.lanes;
  await legacyService.startCoverage('boards/legacy-lanes.md', legacy, '2026-01-01');
  const legacyMetrics = await legacyService.flowMetrics('boards/legacy-lanes.md', { to: '2026-01-03' });
  assert.equal(legacyMetrics.wipByLane.status, 'partial');
  assert.match(legacyMetrics.wipByLane.reason, /legacy projection/i);
});

test('service instances sharing one storage and journal path serialize journal appends', async () => {
  const storage = new MemoryStorage();
  const settingsA = {
    'kanban-journal-path': 'Shared/history.jsonl',
    'kanban-snapshots-folder': 'Shared/snapshots-a',
  };
  const settingsB = {
    'kanban-journal-path': 'Shared/history.jsonl',
    'kanban-snapshots-folder': 'Shared/snapshots-b',
  };
  const first = serviceFor(storage, () => '2026-01-01T00:00:00.000Z', settingsA);
  const second = serviceFor(storage, () => '2026-01-01T00:00:00.000Z', settingsB);
  const boardA = project(makeBoard([{ title: 'A', items: [] }]));
  const boardB = project(makeBoard([{ title: 'B', items: [] }]));

  await Promise.all([
    first.startCoverage('boards/a.md', boardA, '2026-01-01'),
    second.startCoverage('boards/b.md', boardB, '2026-01-01'),
  ]);
  const rows = storage.files.get('Shared/history.jsonl').trim().split(/\r?\n/).map(JSON.parse);
  assert.deepEqual(rows.map(event => event.seq), [1, 2]);
  assert.equal(new Set(rows.map(event => event.eventId)).size, 2);
  assert.deepEqual((await first.digest()).map(entry => entry.boardPath).sort(), ['boards/a.md', 'boards/b.md']);
});

test('journal path validation uses w2Settings fallbacks and rejects unsafe board paths', async () => {
  const paths = boardJournal.resolveBoardJournalPaths({
    'kanban-data-folder': 'Vault/Work',
    'kanban-journal-path': '../outside.jsonl',
    'kanban-snapshots-folder': 'Shared/Snapshots',
  });
  assert.equal(paths.journalPath, 'Vault/Work/board-history.jsonl');
  assert.equal(paths.snapshotsFolder, 'Shared/Snapshots');

  const storage = new MemoryStorage();
  const service = serviceFor(storage);
  const unsafe = await service.startCoverage('../outside.md', project(makeBoard()), '2026-01-01');
  assert.equal(unsafe.ok, false);
  assert.equal(storage.appendCalls, 0);
});

test('corrupt JSONL rows make coverage partial and appear in the required coverage text', async () => {
  const storage = new MemoryStorage();
  const service = serviceFor(storage);
  const baseline = project(makeBoard([{ title: 'Todo', items: [item({ titleRaw: 'Existing', blockId: 'existing' })] }]));
  await service.startCoverage('boards/corrupt.md', baseline, '2026-01-01');
  const journalPath = service.paths.journalPath;
  storage.files.set(journalPath, `${storage.files.get(journalPath)}{this is not JSON}\n`);

  const digest = (await service.digest('boards/corrupt.md'))[0];
  assert.equal(digest.coverage.status, 'partial');
  assert.equal(digest.coverage.complete, false);
  assert.equal(digest.coverage.corruptRows, 1);
  assert.match(digest.coverage.coverageText, /incomplete/i);
  assert.match(digest.coverage.coverageText, /corrupt journal row/);
});
