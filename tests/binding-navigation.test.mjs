import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';

// Use the real store, pickers, source reader and Tasks API. Only the Obsidian host is simulated.
class Element {
  children = [];
  handlers = {};
  constructor(tag, options = {}) { this.tag = tag; Object.assign(this, options); }
  createEl(tag, options) {
    const child = new Element(tag, options);
    this.children.push(child);
    return child;
  }
  createDiv(options) { return this.createEl('div', options); }
  createSpan(options) { return this.createEl('span', options); }
  addClass(cls) { this.cls = cls; }
  addEventListener(event, callback) { this.handlers[event] = callback; }
  setText(text) { this.text = text; }
  focus() { this.focused = true; }
  empty() { this.children = []; }
  all() { return [this, ...this.children.flatMap(child => child.all())]; }
  querySelector(tag) { return this.all().find(child => child.tag === tag); }
}
class Modal {
  contentEl = new Element();
  modalEl = new Element();
  keys = {};
  scope = {register: (_, key, handler) => { this.keys[key] = handler; }};
  constructor(app) { this.app = app; }
  setTitle(title) { this.title = title; }
  open() { this.app.dialog = this; this.onOpen(); }
  close() { this.onClose(); this.app.dialog = null; }
}
const notices = [];
class Notice { constructor(message) { notices.push(message); } }
const bundle = await build({
  stdin: {
    contents: [
      "export { TaskBindings } from './src/features/taskBindings';",
      "export { createCardNavigation } from './src/features/cardNavigation';",
      "export { bindingData } from './src/features/taskBindingRef';",
    ].join('\n'),
    resolveDir: process.cwd(), loader: 'ts',
  },
  external: ['obsidian', '../parsers/helpers/inlineMetadata'],
  bundle: true, write: false, format: 'cjs', platform: 'node', target: 'node20',
});
const mod = {exports:{}};
new Function('module', 'exports', 'require', bundle.outputFiles[0].text)(mod, mod.exports, (name) => {
  if (name === 'obsidian') return { Modal, Notice, TFile: class {}, Platform: { isMacOS: false } };
  if (name.endsWith('inlineMetadata')) return { isTaskCheckCharDone: status => status === 'x' };
  throw new Error('Unmocked import ' + name);
});
const { TaskBindings, createCardNavigation, bindingData } = mod.exports;
const tick = () => new Promise(resolve => setImmediate(resolve));
const source = 'Записи/Отдел/План.md';
const ref = { path: source, blockId: 'target' };
const line = '- [ ] Повторяющийся текст ^target';
const one = 'Команда/План.md', two = 'Проект/План.md';

function fixture(paths = [one]) {
  notices.length = 0;
  const calls = { cards: [], files: [], boardReads: [], writes: 0, cached: 0, sourceReads: 0 };
  const doc = { path: source, extension: 'md', text: ['## Январь', line, ''].join('\r\n') };
  const files = new Map([[source, doc]]);
  const boards = new Map();
  const app = {
    metadataCache: { getFileCache: file => file.board ? { frontmatter: { 'kanban-plugin': 'board' } } : {} },
    vault: {
      getFileByPath: path => files.get(path),
      read: async file => { calls.sourceReads++; return file.text; },
      cachedRead: async file => { calls.cached++; return file.text; },
      process: async () => { calls.writes++; throw new Error('Unexpected write'); },
    },
    workspace: { getLeaf: () => ({openFile: async (file, state) => calls.files.push([file.path, state])}) },
  };
  const plugin = {
    app, settings: {},
    readIndexBoard: async () => ({children:[{data:{title:'Новые'}}]}),
    getBoardManager: async () => { calls.writes++; throw new Error('Unexpected board transaction'); },
    runtime: {
      assertActive() {},
      boardFiles: () => [...files.values()].filter(file => file.board),
      readBoard: async file => { calls.boardReads.push(file.path); return {board: boards.get(file.path)}; },
      openLocatedCard: async (file, id, valid) => {
        if (!valid(boards.get(file.path))) return false;
        calls.cards.push([file.path, id]);
        return true;
      },
    },
  };
  const links = plugin.taskBindings = new TaskBindings(plugin);
  for (const path of paths) {
    files.set(path, {path, extension: 'md', board: true});
    const card = {id: 'card:' + path, data: bindingData(ref)};
    boards.set(path, {children: [{children: [card]}], data: {archive: []}});
    links.store.index.update(path, '- ' + card.data.titleRaw);
  }
  return {
    api: createCardNavigation(plugin), links, app, calls, files, boards, doc, plugin,
    find: cls => app.dialog.contentEl.all().filter(child => child.cls === cls),
    pick: path => app.dialog.contentEl.all().find(child => child.attr?.['data-path'] === path).handlers.click(),
  };
}

test('linking previews the exact source occurrence and cancellation makes no changes', async () => {
  const f = fixture([one, two]);
  const unbound = '- [ ] Повторяющийся текст';
  f.doc.text = [unbound, '## Отдел', unbound].join('\n');
  const pending = f.api.link(source, unbound, 2);
  await tick();
  assert.equal(f.app.dialog.modalEl.cls, 'kanban-task-binding-modal');
  assert.deepEqual(f.find('kanban-binding-source')[0].children.map(c => c.text), [source, 'строка 3']);
  assert.equal(f.find('mod-cta')[0].disabled, true);
  f.app.dialog.keys.Escape();
  assert.equal(await pending, false);
  assert.equal(f.calls.writes, 0);
});

function meetingFixture(task = '- [ ] Проверить смету') {
  const f = fixture([one, two]);
  const note = '## Встреча 12.12.2026\r\n' + task + '\r\n';
  f.doc.text = note;
  f.files.get(one).basename = 'План';
  const board = { children: [{data: {title: 'Новые'}, children: []}], data: { archive: [] } };
  const manager = {
    state: board, parser: {newItem: () => ({id:'new-card'})},
    transact: async apply => {
      const next = apply(manager.state);
      if (f.failSave) return false;
      f.calls.writes++;
      manager.state = next;
      f.boards.set(one, next);
      f.links.store.index.update(one, '- ' + next.children[0].children[0].data.titleRaw);
      return true;
    },
  };
  f.plugin.getBoardManager = async file => {
    assert.equal(file, f.files.get(one));
    return manager;
  };
  f.app.vault.process = async (file, edit) => {
    assert.equal(file, f.doc);
    file.text = edit(file.text);
    f.calls.writes++;
    return file.text;
  };
  const anchored = [];
  const options = {
    file: f.doc, preferredBoard: one,
    beforeWrite: text => { assert.equal(text, note); if (f.busy) throw new Error('Несохранённый черновик'); },
    onAnchored: (before, after) => anchored.push([before, after]),
  };
  const start = () => f.links.link(source, task, 1, options);
  return Object.assign(f, {note, manager, start, anchored});
}

test('meeting link explains a new block id, preselects the current board and reopens without a second write', async () => {
  const f = meetingFixture();
  f.plugin.settings['task-link-board'] = two;
  const pending = f.start();
  await tick();
  assert.equal(f.app.dialog.board.value, one);
  assert.match(f.find('kanban-binding-help')[0].children[0].text, /\^kt-/);
  assert.equal(f.calls.writes, 0);
  f.find('mod-cta')[0].handlers.click();
  assert.equal(await pending, true);
  assert.match(f.doc.text, /смету \^kt-[a-f0-9]{16}\r\n$/);
  assert.deepEqual(f.anchored, [[f.note, f.doc.text]]);
  assert.equal(f.manager.state.children[0].children.length, 1);
  assert.equal(f.calls.writes, 2);
  assert.equal(await f.links.link(source, f.doc.text.split('\r\n')[1], 1), true);
  assert.equal(f.calls.writes, 2);
  assert.deepEqual(f.calls.cards, [[one, 'new-card'], [one, 'new-card']]);
});

test('meeting with existing id keeps the exact source line and aborts on changed context', async () => {
  for (const change of [true, false]) {
    const f = meetingFixture('- [ ] Шаг ^existing');
    const pending = f.start();
    await tick();
    assert.match(f.find('kanban-binding-help')[0].children[0].text, /\^existing/);
    if (change) f.doc.text = f.doc.text.replace('12.12', '13.12');
    f.find('mod-cta')[0].handlers.click();
    assert.equal(await pending, !change);
    assert.equal(f.calls.writes, change ? 0 : 1);
    assert.deepEqual(f.anchored, []);
    assert.equal(f.doc.text, change ? f.note.replace('12.12', '13.12') : f.note);
  }
});

test('meeting dismissal, concurrent draft or rollback never publishes a marker to the live editor', async () => {
  for (const action of ['cancel', 'edit', 'rollback']) {
    const f = meetingFixture();
    const pending = f.start();
    await tick();
    f.busy = action === 'edit';
    f.failSave = action === 'rollback';
    if (action === 'cancel') f.app.dialog.keys.Escape();
    else f.find('mod-cta')[0].handlers.click();
    assert.equal(await pending, false);
    assert.equal(f.doc.text, f.note);
    assert.equal(f.calls.writes, action === 'rollback' ? 2 : 0);
    assert.equal(f.manager.state.children[0].children.length, 0);
    assert.deepEqual(f.anchored, []);
  }
});

test('a meeting item updates its button only while its exact reference is observed', () => {
  const f = fixture();
  const seen = [];
  const index = f.links.store.index;
  const stop = index.observe(ref, () => seen.push(f.links.canOpen(source, line)));
  index.update(two, '- [kanban-task:: [[Записи/Отдел/План#^another]]]');
  index.remove(one);
  index.update(one, '- ' + bindingData(ref).titleRaw);
  stop();
  index.remove(one);
  assert.deepEqual(seen, [false, true]);
});

test('same board names in different folders require a choice and only the selected board is read', async () => {
  const f = fixture([two, one]);
  assert.equal(f.api.canOpen(source, line), true);
  assert.equal(f.calls.sourceReads, 0);
  const pending = f.api.openWithResult(source, line);
  await tick();
  assert.equal(f.app.dialog.modalEl.cls, 'kanban-linked-boards-modal');
  assert.deepEqual(f.find('kanban-linked-board').map(c => c.text), [one, two]);
  assert.deepEqual(f.find('kanban-binding-source')[0].children.map(c => c.text), [source, 'строка 2']);
  assert.deepEqual(f.calls.boardReads, []);
  f.pick(two);
  assert.equal(await pending, true);
  assert.deepEqual(f.calls.cards, [[two, 'card:' + two]]);
  assert.deepEqual(f.calls.boardReads, [two]);
  assert.equal(f.calls.writes, 0);
});

test('a same-name replacement after the lane preview cannot receive a new binding', async () => {
  const f = fixture();
  const unbound = '- [ ] Новая задача';
  f.doc.text = unbound;
  const pending = f.api.link(source, unbound, 0);
  await tick();
  const confirm = f.find('mod-cta')[0];
  assert.equal(confirm.disabled, false);
  f.files.set(one, {...f.files.get(one)});
  confirm.handlers.click();
  assert.equal(await pending, false);
  assert.equal(f.calls.writes, 0);
  assert.match(notices[0], /изменился/);
});

test('Escape signals cancellation to paired Tasks and false to legacy callers', async () => {
  for (const [method, expected] of [['openWithResult', null], ['open', false]]) {
    const f = fixture([one, two]);
    const pending = f.api[method](source, line);
    await tick();
    f.app.dialog.keys.Escape();
    assert.equal(await pending, expected);
    assert.deepEqual(f.calls.boardReads, []);
    assert.deepEqual(f.calls.cards, []);
    assert.equal(f.calls.writes, 0);
    assert.deepEqual(notices, []);
  }
});

test('a single board opens directly, but not a stale task, duplicated anchor or duplicated card', async () => {
  const f = fixture();
  assert.equal(await f.api.open(source, line), true);
  assert.equal(f.app.dialog, undefined);
  assert.equal(await f.api.open(source, '- [ ] Раньше ^target'), false);
  f.doc.text += line;
  assert.equal(await f.api.open(source, line), false);
  f.doc.text = line;
  const cards = f.boards.get(one).children[0].children;
  cards.push({...cards[0], id:'duplicate'});
  assert.equal(await f.api.open(source, line), false);
  assert.equal(f.calls.cards.length, 1);
  assert.equal(f.calls.writes, 0);
});

test('renaming, replacing, editing or unlinking while the chooser is open never redirects to a different card', async () => {
  for (const change of [
    f => { f.doc.path = 'Другой/План.md'; },
    f => f.files.set(source, {...f.doc}),
    f => { f.files.get(two).path = 'Переименовано.md'; },
    f => f.files.set(two, {...f.files.get(two)}),
    f => f.links.store.index.remove(two),
    f => { f.doc.text += line; },
    f => { f.doc.text = '- [ ] Другое ^target'; },
    f => { f.boards.get(two).children[0].children.length = 0; },
  ]) {
    const f = fixture([one, two]);
    const pending = f.api.openWithResult(source, line);
    await tick();
    change(f);
    f.pick(two);
    assert.equal(await pending, false);
    assert.deepEqual(f.calls.cards, []);
    assert.equal(f.calls.writes, 0);
  }
});

test('opening a moved checkbox resolves the current line without using cached content', async () => {
  const f = fixture();
  f.doc.text = 'Вставка\r\n\r\n' + f.doc.text;
  await f.links.goToSource(ref);
  assert.deepEqual(f.calls.files, [[source, {active:true, eState:{line:3}}]]);
  assert.equal(f.calls.cached, 0);
  assert.equal(f.calls.writes, 0);
  assert.deepEqual(notices, []);
});

test('missing, duplicate, non-task or fenced anchors open only the original file, never a guessed position', async () => {
  for (const [text, message] of [
    ['', /не найден/], [line+'\n'+line, /повторяется/], ['Текст ^target', /чекбокса/],
    ['~~~\n'+line+'\n~~~', /чекбокса/],
  ]) {
    const f = fixture();
    f.doc.text = text;
    await f.links.goToSource(ref);
    assert.deepEqual(f.calls.files, [[source, {active:true}]]);
    assert.match(notices[0], message);
    assert.match(notices[0], /\^target/);
    assert.equal(f.calls.writes, 0);
  }
});

test('a renamed or replaced file, board, or read failure cannot be opened through a stale binding', async () => {
  for (const change of [
    f => { f.doc.path = 'Перенесено.md'; },
    f => f.files.set(source, {...f.doc}),
    f => { f.doc.board = true; },
    () => { throw new Error('read error'); },
  ]) {
    const f = fixture();
    f.app.vault.read = async file => { change(f); return file.text; };
    await f.links.goToSource(ref);
    assert.deepEqual(f.calls.files, []);
    assert.equal(notices.length, 1);
    assert.equal(f.calls.writes, 0);
  }
});

test('one batched read feeds all rows; line shifts update labels but never refilter or auto-move', async () => {
  const f = fixture();
  const seen = [], sibling = [], moves = [];
  let refreshes = 0;
  f.doc.text += '- [ ] Вторая ^two';
  const store = f.links.store;
  const stop = [
    store.watch(ref, (row, problem) => seen.push([row?.number,problem])),
    store.watch({path:source, blockId:'two'}, row => sibling.push(row?.number)),
    store.observeBoard(one, () => { refreshes++; }),
  ];
  await tick();
  assert.equal(f.calls.cached, 1);
  assert.equal(refreshes, 1);
  f.plugin.settings = {'task-link-auto':true, 'task-link-board':one};
  store.onSource = (...args) => moves.push(args);
  store.update(source, 'Вводная\n'+f.doc.text, true);
  store.update(source, 'Вводная\n'+f.doc.text, true);
  assert.equal(refreshes, 1);
  assert.deepEqual(moves, []);
  assert.deepEqual(sibling, [2,3]);
  assert.deepEqual(seen, [[1,undefined],[2,undefined]]);
  store.update(source, line+'\n'+line, true);
  store.update(source, 'Нет блока', true);
  store.update(source, 'Не чекбокс ^target', true);
  assert.equal(store.current(ref), null);
  assert.equal(store.problem(ref), 'invalid');
  assert.deepEqual(seen.slice(-3), [[undefined,'duplicate'],[undefined,'missing'],[undefined,'invalid']]);
  store.update(source, line, true);
  assert.equal(store.current(ref).number, 0);
  assert.equal(store.problem(ref), undefined);
  stop.forEach(dispose => dispose());
  assert.equal(store.current(ref), undefined);
  assert.equal(store.problem(ref), undefined);
});

test('late reads cannot revert a newer diagnostic and missing files have a separate message', async () => {
  const f = fixture();
  let resolve;
  f.app.vault.cachedRead = () => new Promise(done => { resolve = done; });
  const seen = [];
  const stop = f.links.store.watch(ref, (row, problem) => seen.push([row?.line,problem]));
  await tick();
  f.links.store.update(source, line+'\n'+line, true);
  resolve(line);
  await tick();
  assert.deepEqual(seen, [[undefined,'duplicate']]);
  stop();
  f.files.delete(source);
  const stop2 = f.links.store.watch(ref, (row, problem) => seen.push([row?.line,problem]));
  await tick();
  assert.deepEqual(seen.at(-1), [undefined,'unavailable']);
  stop2();
});
