import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import { findNodes, HookHarness, loadBoardNoteEditor } from './workspace-note-native-preview-harness.mjs';

const result = await build({
  entryPoints: ['src/components/BoardWorkspace/pastMeetingItems.ts'],
  bundle: true, write: false, format: 'esm', platform: 'node',
});
const { pastMeetingItems } = await import('data:text/javascript;base64,' +
  Buffer.from(result.outputFiles[0].text).toString('base64'));
const { BoardNoteEditor } = await loadBoardNoteEditor();
const titles = groups => groups.flatMap(group => group.items.map(row => row.title));
const tick = () => new Promise(resolve => setImmediate(resolve));

test('calendar order is independent of document order, across years and repeated headings', () => {
  const oldest = '## Встреча 02.12.2026\n- [ ] Первое';
  const recent = '# 2026-12-09\n- [ ] Второе\n### Обсуждение\n- [ ] Третье';
  const newest = '## 2027-01-03\n- [ ] Последнее';
  for (const order of [[oldest,recent,newest],[newest,recent,oldest],[oldest,newest,recent]]) {
    const data = pastMeetingItems([...order,'# 03.01.2027','- [ ] Тоже последнее'].join('\r\n'));
    assert.equal(data.latest, '2027-01-03');
    assert.equal(data.dateCount, 3);
    assert.deepEqual(titles(data.previous), ['Второе','Третье','Первое']);
    assert.equal(data.previous[0].items[1].heading, 'Обсуждение');
    assert.equal(data.previousCount, 3);
    assert.equal(data.total, 5);
  }
});

test('headings without tasks still define the latest date; subsections never leak into siblings', () => {
  const data = pastMeetingItems([
    '## 16.12.2026', '## 2026-12-09', '### Подрядчики', '#### Звук',
    '- [ ] Кабель', '### Смежники', '- [ ] Комната', '## Прочее', '- [ ] Вне встречи',
    '# 09.12.2026', '- [ ] Кабель',
  ].join('\n'));
  assert.equal(data.latest, '2026-12-16');
  assert.deepEqual(titles(data.previous), ['Кабель', 'Комната', 'Кабель']);
  assert.deepEqual(data.previous[0].items.map(i => [i.heading, i.lineNumber]),
    [['Звук',4], ['Смежники',6], ['09.12.2026',10]]);
  assert.equal(data.all.at(-1).date, '');
  assert.deepEqual(titles(data.all.at(-1) ? [data.all.at(-1)] : []), ['Вне встречи']);
});

test('valid leap days work; invalid dates, inline code and date ranges cannot define meetings', () => {
  const data = pastMeetingItems([
    '# 2024-02-29', '- [ ] Сверить 📅 2030-01-01', '## 29.02.2025', '- [ ] Невалидная',
    '## 2021-01-01 — 2022-01-01', '- [ ] Диапазон', '# `2099-12-01`', '- [ ] Код',
    '# Встреча 01.03.2024 <!-- 2099-01-01 -->', '- [ ] Новое',
    '# 1900-02-29', '# 0000-02-29', '# 2026-04-31', '# 12026-01-01', '# 01.09.20261',
  ].join('\n'));
  assert.equal(data.dateCount, 2);
  assert.equal(data.latest, '2024-03-01');
  assert.deepEqual(titles(data.previous), ['Сверить 📅 2030-01-01']);
  assert.equal(data.total, 5);
});

test('frontmatter, multiline comments, quoted fences, indented code and incomplete examples are excluded', () => {
  const data = pastMeetingItems([
    '\uFEFF---','note: |','  # 2099-01-01','  - [ ] YAML','...','# 2026-10-10',
    '    - [ ] Индент', '%%', '## 2028-07-07','- [ ] Комментарий','%%',
    '<!-- Текст', '- [ ] Скрытый', '-->', '~~~~md','~~~', '- [ ] Тильда','~~~~',
    '> ```tasks','> - [ ] В примере','> ```',
    '- [ ] Сверить %% скрыто %%', '- [ ] `%%` и `<!--`', '- [ ] %% только комментарий %%',
    '- [ ] Реальное <!-- скрыто --> ^anch', '# 2026-11-11', '```md','- [ ] Открытый пример',
  ].join('\r\n'));
  assert.deepEqual(titles(data.previous), ['Сверить', '`%%` и `<!--`', 'Реальное']);
  assert.equal(data.dateCount, 2);
  assert.equal(data.total, 3);
  assert.equal(pastMeetingItems('---\n# 2026-10-10\n- [ ] Ложная').total, 0);
});

test('only nonempty open boxes count; repeated text, quoted and nested items retain exact raw lines', () => {
  const lines = [
    '# Встреча 2026-12-02', '- [ ] Повтор', '    - [ ] Повтор ^id   ', '> 1) [ ] Повтор',
    '* [x] Закрыта', '- [X] Закрыта', '- [/] Статус', '- [-] Отмена', '- [ ]', '- [ ] ^anchor',
    '- [ ]   ', '- [ ] %% скрыто %% ^empty', '# 2026-12-30',
  ];
  const data = pastMeetingItems(lines.join('\n'));
  assert.equal(data.total, 3);
  assert.deepEqual(data.previous[0].items.map(r => [r.line, r.lineNumber]),
    [[lines[1],1],[lines[2],2],[lines[3],3]]);
  assert.deepEqual(titles(data.previous), ['Повтор','Повтор','Повтор']);
});

test('a large list keeps each occurrence without reordering siblings by title or due date', () => {
  const tasks = Array.from({length:1000}, (_,i) => '- [ ] Вопрос ' + (i % 7));
  const data = pastMeetingItems(['# 2026-11-22', ...tasks,'# 2026-11-23'].join('\n'));
  assert.equal(data.previousCount, 1000);
  assert.deepEqual(data.previous[0].items.map(row => row.line), tasks);
});

class StatefulHooks extends HookHarness {
  useState(initial) {
    const index = this.stateIndex++;
    if (!(index in this.stateOverrides)) this.stateOverrides[index] = typeof initial === 'function' ? initial() : initial;
    return [this.stateOverrides[index], value => {
      this.stateOverrides[index] = typeof value === 'function' ? value(this.stateOverrides[index]) : value;
    }];
  }
}

function panel(markdown) {
  const file = {path:'Встречи/Программа.md', extension:'md', basename:'Программа'};
  const saved = {file, path:file.path, markdown};
  const draft = {snapshot:saved, text:markdown, editing:true, loading:false, saving:false};
  const hooks = new StatefulHooks();
  const events = new Map(), opens = [];
  let reads = 0;
  const app = {
    vault: {
      text: markdown, live: file,
      read: async () => { reads++; return app.vault.text; },
      getAbstractFileByPath: () => app.vault.live,
      on: (event,fn) => { events.set(event,fn); return event; },
      offref: event => events.delete(event),
    },
    workspace: {getLeaf: () => ({openFile: async (target,options) => opens.push([target,options])})},
  };
  globalThis.__workspaceNoteContexts = {KanbanContext:{view:{app}}};
  const props = { files:[{file,path:file.path}], selectedPath:file.path, draft, drafts:[], isExpanded:false };
  const state = {
    file, opens, events, app, draft, props, get reads() { return reads; },
    render() {
      globalThis.__workspaceNoteHooks = new HookHarness();
      const host = BoardNoteEditor(props);
      const child = findNodes(host, node => node.props?.panelId === 'kanban-working-note-past-meetings')[0];
      assert.ok(child, 'the review should be wired into the working note');
      globalThis.__workspaceNoteHooks = hooks;
      hooks.beginRender();
      state.tree = child.type(child.props);
      hooks.commitEffects();
      return state;
    },
    action(name) { return findNodes(state.tree, n => n.props?.['data-workspace-note-action'] === name)[0]?.props; },
    count() { return findNodes(state.tree, n => n.props?.['data-past-meetings-count'])[0]?.props.children; },
    bind() { return findNodes(state.tree, n => n.type === 'PastMeetingAction').map(n => n.props); },
    rows() { return findNodes(state.tree, n => n.props?.['data-meeting-line']).map(n => n.props['data-meeting-line']); },
    async expand() {
      state.action('past-meetings').onClick();
      state.render();
      await tick();
      return state.render();
    },
    unmount() { hooks.unmount(); },
  };
  return state.render();
}

const meetings = '# 09.12.2026\n- [ ] Проверить\n# 16.12.2026\n- [ ] Последнее\n# Без даты\n- [ ] Другое';

test('closed panel needs no extra reads; both scopes share exact source actions and Escape only closes the panel', async () => {
  const f = panel(meetings);
  assert.equal(f.reads,0);
  assert.equal(f.count(),1);
  assert.deepEqual(f.rows(),[]);
  await f.expand();
  assert.equal(f.reads,1);
  assert.equal(f.events.size,1);
  assert.deepEqual(f.rows(), [2]);
  assert.equal(f.action('open-meeting-source').title,'Открыть в заметке');
  assert.match(f.action('open-meeting-source')['aria-label'], /Открыть в заметке.*Проверить.*строка 2/);
  f.action('open-meeting-source').onClick();
  await tick();
  assert.deepEqual(f.opens, [[f.file,{active:true,eState:{line:1}}]]);
  assert.deepEqual(await f.bind()[0].resolveSource(), {file:f.file,path:f.file.path,line:'- [ ] Проверить',lineNumber:1});
  f.action('all-open-tasks').onClick();
  f.render();
  assert.equal(f.count(),3);
  assert.deepEqual(f.rows(),[4,2,6]);
  assert.equal(f.bind().length,3);
  let prevent = false, stop = false, focused = false;
  f.action('past-meetings').ref.current = {focus(){focused=true;}};
  f.tree.props.onKeyDown({key:'Escape', preventDefault(){prevent=true;}, stopPropagation(){stop=true;}});
  f.render();
  assert.ok(prevent && stop && focused);
  assert.equal(f.events.size,0);
  assert.equal(f.action('past-meetings')['aria-expanded'],false);
  assert.equal(f.app.vault.text,meetings);
  assert.equal(f.draft.text,meetings);
});

test('a single meeting or a note without dates defaults to all open items', async () => {
  for (const note of ['# 2026-12-09\n- [ ] Один','- [ ] Один']) {
    const f = await panel(note).expand();
    assert.equal(f.action('all-open-tasks')['aria-pressed'], true);
    assert.equal(f.bind()[0].line, '- [ ] Один');
    f.action('previous-meetings').onClick();
    f.render();
    assert.equal(f.count(),0);
    assert.equal(f.bind().length,0);
    f.unmount();
  }
  assert.equal(panel('# 2026-12-09\n- [x] Уже готово').tree,null);
});

test('an intervening edit with an identical checkbox at the old location refreshes first, then opens the chosen line', async () => {
  const f = await panel(meetings).expand();
  const stale = f.bind()[0];
  f.app.vault.text = meetings.replace('Проверить','Проверить\n- [ ] Проверить');
  f.action('open-meeting-source').onClick();
  await tick();
  f.render();
  assert.equal(f.opens.length,0);
  assert.deepEqual(f.rows(),[2,3]);
  assert.equal(await stale.resolveSource(),null);
  const target = await f.bind()[1].resolveSource();
  assert.equal(target.lineNumber,2);
  assert.equal(f.draft.text,meetings);
  f.unmount();
});

test('a vault change refreshes only the selected note; action cannot use old text after moving the row', async () => {
  const f = await panel(meetings).expand();
  f.events.get('modify')({path:'other.md'});
  assert.equal(f.reads,1);
  f.app.vault.text = 'Вступление\n' + meetings;
  f.events.get('modify')(f.file);
  await tick();
  f.render();
  assert.deepEqual(f.rows(),[3]);
  f.action('open-meeting-source').onClick();
  await tick();
  assert.equal(f.opens[0][1].eState.line,2);
  f.unmount();
  assert.equal(f.events.size,0);
});

test('dirty drafts, conflicts and unsaved native editors cannot navigate, link, save or silently replace text', async () => {
  const f = await panel(meetings).expand();
  const cleanAction = f.bind()[0];
  f.draft.text += '\nЛокальный черновик';
  f.render();
  assert.equal(f.bind()[0].disabled,true);
  assert.equal(f.action('open-meeting-source').disabled,true);
  assert.equal(await cleanAction.resolveSource(),null);
  assert.equal(f.reads,1);
  f.draft.text = meetings;
  f.props.conflict = {key:'conflict',localText:meetings};
  f.render();
  assert.equal(f.bind()[0].disabled,true);
  f.props.conflict = undefined;
  f.app.unsavedNative = true;
  f.render();
  assert.equal(await f.bind()[0].resolveSource(),null);
  assert.equal(f.opens.length,0);
  assert.equal(f.app.vault.text,meetings);
  f.unmount();
});

test('a later disabled state or a change of scope cancels a jump and a binding still waiting on disk', async () => {
  for (const change of [
    f => { f.draft.saving = true; },
    f => { f.draft.text += '\nЛокальные изменения'; },
    f => { f.action('all-open-tasks').onClick(); },
  ]) {
    for (const action of ['jump', 'bind']) {
      const f = await panel(meetings).expand();
      let finish;
      f.app.vault.read = () => new Promise(resolve => {finish=resolve;});
      const pending = action === 'bind'
        ? f.bind()[0].resolveSource()
        : f.action('open-meeting-source').onClick();
      change(f);
      f.render();
      finish(meetings);
      if (action === 'bind') assert.equal(await pending, null);
      await tick();
      assert.deepEqual(f.opens,[]);
      f.unmount();
    }
  }
});

test('a new saved draft clears stale diagnostics and wins over the previous read result', async () => {
  const f = await panel(meetings).expand();
  f.app.vault.text = 'Вставка\n' + meetings;
  f.events.get('modify')(f.file);
  await tick();
  f.render();
  const status = () => findNodes(f.tree, n => n.props?.role === 'status')[0].props.children;
  assert.match(status(), /обновлён/);
  f.draft.snapshot.markdown = f.draft.text = f.app.vault.text = 'Другая строка\n\n' + meetings;
  f.render().render();
  assert.equal(status(), '');
  assert.deepEqual(f.rows(), [4]);
  f.unmount();
});

test('renames, same-path replacement and a late read after collapse all invalidate a pending jump', async () => {
  for (const change of [
    f => { f.file.path = 'Встречи/Другой файл.md'; },
    f => { f.app.vault.live = {...f.file}; },
    f => { f.action('past-meetings').onClick(); f.render(); },
    f => { f.unmount(); },
  ]) {
    const f = await panel(meetings).expand();
    let finish;
    f.app.vault.read = () => new Promise(resolve => {finish=resolve;});
    f.action('open-meeting-source').onClick();
    change(f);
    finish(meetings);
    await tick();
    assert.deepEqual(f.opens,[]);
    f.unmount();
  }
});
