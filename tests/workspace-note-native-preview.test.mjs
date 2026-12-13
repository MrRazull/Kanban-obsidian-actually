import assert from 'node:assert/strict';
import test from 'node:test';

import {
  createView,
  findNodes,
  HookHarness,
  installFakePreviewDom,
  loadBoardNoteEditor,
} from './workspace-note-native-preview-harness.mjs';

const components = await loadBoardNoteEditor();
const { document, FakeElement, FakeInputElement, observers } = installFakePreviewDom();

const file = { path: 'Projects/Daily.md', basename: 'Daily', extension: 'md' };

function editorProps({ markdown, editing = false, sourcePath = file.path } = {}) {
  return {
    files: [{ path: sourcePath, file: { ...file, path: sourcePath } }],
    selectedPath: sourcePath,
    draft: editing ? {
      snapshot: { path: sourcePath, markdown },
      text: markdown,
      editing: true,
      loading: false,
      saving: false,
    } : undefined,
    drafts: [],
    isExpanded: true,
    previewText: markdown,
    previewLoading: false,
    onSelectFile() {},
    onCreate() {},
    onEdit() {},
    onDraftChange() {},
    onSave() {},
    onClose() {},
    onToggleExpanded() {},
    onResumeDraft() {},
    onCopyDraft() {},
    onReadLatest() {},
    onCompare() {},
    onUseLatestAsBase() {},
    onAddTask() {},
    onBind() {},
    onPreview() {},
  };
}

function renderBoardNoteEditor(props, stateOverrides = []) {
  const editorHooks = new HookHarness(stateOverrides);
  globalThis.__workspaceNoteHooks = editorHooks;
  return { tree: components.BoardNoteEditor(props), hooks: editorHooks };
}

function nativePreviewFromEditor(props, stateOverrides = []) {
  const { tree } = renderBoardNoteEditor(props, stateOverrides);
  const preview = findNodes(tree, node => node.type?.name === 'NativeMarkdownPreview')[0];
  assert.ok(preview, 'the editor should render its native preview component');
  return preview;
}

function attachPreviewRef(tree, container) {
  const surface = findNodes(tree, node =>
    node.props?.className?.includes('workspace-note-native-host'))[0];
  assert.ok(surface, 'native preview should have a rendered mount');
  const ref = surface.props.ref;
  if (typeof ref === 'function') ref(container);
  else ref.current = container;
}

function makeEvent(target) {
  return {
    target,
    defaultPrevented: false,
    propagationStopped: false,
    immediatePropagationStopped: false,
    preventDefault() { this.defaultPrevented = true; },
    stopPropagation() { this.propagationStopped = true; },
    stopImmediatePropagation() { this.immediatePropagationStopped = true; },
  };
}

function setupPreview(markdown, sourcePath = file.path, stateOverrides = [true]) {
  const view = createView();
  const renders = [];
  globalThis.__workspaceNoteContexts = { KanbanContext: { view } };
  globalThis.__workspaceNoteChildren = [];
  globalThis.__workspaceNoteMarkdownRender = (app, text, target, path, child) => {
    const checkbox = new FakeInputElement('task-list-item-checkbox', target.ownerDocument);
    target.appendChild(checkbox);

    let resolve;
    let reject;
    const promise = new Promise((resolvePromise, rejectPromise) => {
      resolve = resolvePromise;
      reject = rejectPromise;
    });
    renders.push({ app, markdown: text, target, sourcePath: path, child, checkbox, promise, resolve, reject });
    return promise;
  };

  const preview = nativePreviewFromEditor(
    editorProps({ markdown, editing: stateOverrides[0] === false, sourcePath }),
    stateOverrides,
  );
  const hooks = new HookHarness();
  globalThis.__workspaceNoteHooks = hooks;
  const container = new FakeElement('div', document);

  const render = props => {
    hooks.beginRender();
    const tree = preview.type({ ...preview.props, ...props });
    if (!hooks.refs[0]?.current) attachPreviewRef(tree, container);
    hooks.commitEffects();
    return tree;
  };

  return { view, renders, preview, hooks, container, render };
}

test('saved quick preview renders the full note and makes Tasks controls read-only', async () => {
  const markdown = [
    '# Working note',
    ...Array.from({ length: 18 }, (_, index) => `paragraph ${index + 1}`),
    '',
    '```tasks',
    'not done',
    'path includes Daily',
    '```',
    '',
    '- [ ] editable task',
  ].join('\n');
  const sourcePath = 'Projects/Daily.md';
  const harness = setupPreview(markdown, sourcePath, [true]);

  harness.render({ markdown, sourcePath });
  assert.equal(harness.renders.length, 1);
  const rendered = harness.renders[0];
  assert.equal(rendered.app, harness.view.app);
  assert.equal(rendered.markdown, markdown, 'preview must receive the full saved note, including content past line 14');
  assert.equal(rendered.sourcePath, sourcePath, 'Tasks and links need the selected note as source context');
  assert.equal(rendered.target.attributes.get('data-workspace-note-source'), sourcePath,
    'internal links in the rendered note need the same source path');

  rendered.resolve();
  await rendered.promise;
  assert.equal(rendered.checkbox.disabled, true);
  assert.equal(rendered.checkbox.attributes.get('aria-readonly'), 'true');

  const child = rendered.child;
  for (const className of [
    'task-list-item-checkbox',
    'tasks-edit',
    'tasks-add-update',
    'tasks-postpone',
  ]) {
    const target = new FakeElement('button', document);
    target.className = className;
    for (const eventType of ['click', 'contextmenu', 'change']) {
      const registration = child.events.find(event => event.type === eventType);
      assert.ok(registration, `Tasks interaction guard should listen for ${eventType}`);
      assert.equal(registration.options?.capture, true, 'the guard must run before Tasks handlers');
      const event = makeEvent(target);
      registration.callback(event);
      assert.equal(event.defaultPrevented, true, `${eventType} must be blocked for ${className}`);
      assert.equal(event.propagationStopped, true);
      assert.equal(event.immediatePropagationStopped, true);
    }
  }

  const clickRegistration = child.events.find(event => event.type === 'click');
  const taskList = new FakeElement('ul', document);
  taskList.className = 'plugin-tasks-query-result';
  for (const dateClass of ['task-created', 'task-start', 'task-scheduled', 'task-due', 'task-done', 'task-cancelled']) {
    const date = taskList.appendChild(new FakeElement('span', document));
    date.className = dateClass;
    const nestedText = date.appendChild(new FakeElement('span', document));
    for (const type of ['click', 'contextmenu']) {
      const event = makeEvent(nestedText);
      child.events.find(listener => listener.type === type).callback(event);
      assert.equal(event.immediatePropagationStopped, true, type + ' on external ' + dateClass);
    }
    date.remove();
    const otherDate = makeEvent(nestedText);
    clickRegistration.callback(otherDate);
    assert.equal(otherDate.defaultPrevented, false, 'ordinary dates are outside the query write guard');
  }
  const ordinaryLinkEvent = makeEvent(new FakeElement('a', document));
  ordinaryLinkEvent.target.className = 'internal-link';
  clickRegistration.callback(ordinaryLinkEvent);
  assert.equal(ordinaryLinkEvent.defaultPrevented, false, 'ordinary note links remain usable');

  const observer = observers.at(-1);
  assert.ok(observer, 'the renderer should observe Tasks checkboxes added after initial output');
  const lateCheckbox = new FakeInputElement('task-list-item-checkbox', document);
  observer.callback([{ addedNodes: [lateCheckbox] }]);
  assert.equal(lateCheckbox.disabled, true);

  harness.hooks.unmount();
  assert.equal(harness.view.children.length, 0, 'unmounting the preview unloads its Markdown child');
  assert.equal(observer.disconnected, true, 'unmounting disconnects the observer');
});

test('quick preview renders the saved note text through Obsidian with its note path', async () => {
  const markdown = [
    '# Saved note',
    '',
    ...Array.from({ length: 20 }, () => 'Long paragraph.'),
    '',
    '```tasks',
    'not done',
    '```',
  ].join('\n');
  const sourcePath = 'Projects/Long note.md';
  const harness = setupPreview(markdown, sourcePath, [true]);

  harness.render({ markdown, sourcePath });
  assert.equal(harness.renders.length, 1);
  assert.equal(harness.renders[0].markdown, markdown);
  assert.equal(harness.renders[0].sourcePath, sourcePath);
  assert.equal(harness.renders[0].target.attributes.get('data-workspace-note-source'), sourcePath);

  harness.renders[0].resolve();
  await harness.renders[0].promise;
  harness.hooks.unmount();
});

test('editing visual view autosaves draft changes and closes without a routine Save action', () => {
  const markdown = '# Working note\n\nOriginal text';
  const nextMarkdown = '# Working note\n\nEdited in visual mode';
  const sourcePath = 'Projects/Visual.md';
  const changes = [];
  const saves = [];
  const closes = [];
  const props = editorProps({ markdown, editing: true, sourcePath });
  props.onDraftChange = (...args) => changes.push(args);
  props.onSave = path => saves.push(path);
  props.onClose = path => closes.push(path);

  globalThis.__workspaceNoteContexts = { KanbanContext: { view: createView() } };
  const { tree, hooks } = renderBoardNoteEditor(props, [false, 'live']);
  const liveEditor = findNodes(tree, node =>
    node.type === 'BoardNoteLiveEditor' || node.type?.name === 'BoardNoteLiveEditor')[0];
  assert.ok(liveEditor, 'the visual editing tab should mount BoardNoteLiveEditor');
  assert.equal(liveEditor.props.markdown, markdown);
  assert.equal(liveEditor.props.sourcePath, sourcePath);
  assert.equal(typeof liveEditor.props.label, 'string');
  assert.equal(liveEditor.props.disabled, false);
  assert.equal(typeof liveEditor.props.onChange, 'function');
  assert.equal(Object.hasOwn(liveEditor.props, 'onSave'), false,
    'the live editor has no manual Save callback');
  assert.equal(typeof liveEditor.props.onUnavailable, 'function');
  assert.equal(Object.hasOwn(liveEditor.props, 'autoSave'), false,
    'the live editor must not receive an automatic file-save mode');
  assert.equal(Object.hasOwn(liveEditor.props, 'onAutoSave'), false);
  assert.equal(findNodes(tree, node => node.props?.['data-workspace-note-action'] === 'edit')[0], undefined,
    'an active draft is already available in the ordinary editor without an Edit action');

  liveEditor.props.onChange(nextMarkdown);
  assert.deepEqual(changes, [[sourcePath, nextMarkdown]], 'visual edits should use the existing draft callback');
  assert.deepEqual(saves, [], 'routine edits autosave through the draft pipeline, not onSave');

  const markdownTextarea = findNodes(tree, node =>
    node.type === 'textarea' && node.props?.['data-workspace-note-editor'])[0];
  assert.ok(markdownTextarea, 'the Markdown source editor remains available in the mode tree');
  assert.equal(markdownTextarea.props.value, markdown);

  const markdownTab = findNodes(tree, node =>
    node.type === 'button' && node.props?.['data-workspace-note-action'] === 'markdown')[0];
  assert.ok(markdownTab, 'the Markdown tab remains available');
  markdownTab.props.onClick();
  assert.ok(hooks.stateUpdates.includes('markdown'), 'the Markdown tab returns to source editing');
  assert.deepEqual(saves, [], 'switching modes does not invoke the reconciliation/error save callback');

  const saveButton = findNodes(tree, node =>
    node.type === 'button' && node.props?.['data-workspace-note-action'] === 'save')[0];
  assert.equal(saveButton, undefined, 'routine editing has no Save button');

  const closeButton = findNodes(tree, node =>
    node.type === 'button' && node.props?.['data-workspace-note-action'] === 'close-editor')[0];
  assert.ok(closeButton, 'the editing session has a close action');
  closeButton.props.onClick();
  assert.deepEqual(closes, [sourcePath], 'closing the session uses onClose(path)');
  assert.deepEqual(saves, [], 'closing does not call the recovery/reconciliation save callback');
});

test('Add task preserves Markdown mode and requests caret focus only in the ordinary editor', () => {
  const props = editorProps({ markdown: '# Working note', editing: true });
  const added = [];
  props.onAddTask = path => added.push(path);

  const markdown = renderBoardNoteEditor(props, [false, 'markdown', { sequence: 0, path: '' }, false]);
  findNodes(markdown.tree, node => node.props?.['data-workspace-note-action'] === 'add-task')[0].props.onClick();
  assert.deepEqual(markdown.hooks.stateUpdates, [], 'using Add task in Markdown leaves the selected mode alone');

  const live = renderBoardNoteEditor(props, [false, 'live', { sequence: 0, path: '' }, false]);
  findNodes(live.tree, node => node.props?.['data-workspace-note-action'] === 'add-task')[0].props.onClick();
  assert.deepEqual(live.hooks.stateUpdates, [{ sequence: 1, path: file.path }],
    'the ordinary editor receives an explicit focus request after Add task');
  assert.deepEqual(added, [file.path, file.path]);
});

test('a failed note load exposes a direct retry action', () => {
  const props = editorProps();
  props.draft = {
    text: '',
    editing: false,
    loading: false,
    saving: false,
    status: 'error',
    statusMessage: 'Could not load the note.',
  };
  const edits = [];
  props.onEdit = (...args) => edits.push(args);

  const { tree } = renderBoardNoteEditor(props);
  const retry = findNodes(tree, node => node.props?.['data-workspace-note-action'] === 'retry-load')[0];
  assert.ok(retry);
  assert.equal(retry.props.children, 'Retry loading note');
  retry.props.onClick();
  assert.deepEqual(edits, [[file, file.path]]);
});

test('switching to Markdown retains the native editor instance slot and fallback releases it', () => {
  const props = editorProps({ markdown: '# Draft', editing: true });
  const editor = tree => findNodes(tree, node => node.type === 'BoardNoteLiveEditor')[0];
  const live = editor(renderBoardNoteEditor(props, [false, 'live', false]).tree);
  const source = editor(renderBoardNoteEditor(props, [false, 'markdown', false]).tree);
  const fallback = editor(renderBoardNoteEditor(props, [false, 'markdown', { sequence: 0, path: '' }, true]).tree);
  assert.equal(live.props.visible, true);
  assert.equal(source.type, live.type);
  assert.equal(source.key, live.key);
  assert.equal(source.props.visible, false);
  assert.equal(source.props.sourcePath, live.props.sourcePath);
  assert.equal(fallback, undefined);
  assert.equal(editor(renderBoardNoteEditor({ ...props, draft: undefined }).tree), undefined);
});

test('onSave is exposed as Retry save only after an autosave error', () => {
  const markdown = '# Working note\n\nEdited text';
  const sourcePath = 'Projects/Error.md';
  const saves = [];
  const props = editorProps({ markdown, editing: true, sourcePath });
  props.draft.status = 'error';
  props.onSave = path => saves.push(path);

  globalThis.__workspaceNoteContexts = { KanbanContext: { view: createView() } };
  const { tree } = renderBoardNoteEditor(props, [false, 'live']);
  const retry = findNodes(tree, node =>
    node.type === 'button' && node.props?.['data-workspace-note-action'] === 'retry-save')[0];
  assert.ok(retry, 'an autosave error exposes a recovery action');
  retry.props.onClick();
  assert.deepEqual(saves, [sourcePath]);
});

test('the editor distinguishes ordinary autosave, explicit confirmation and a paused conflict', () => {
  const props = editorProps({ markdown: '# Saved prior version', editing: true });
  props.draft.text = '# Local edit';
  const editorState = tree => findNodes(tree, node => node.props?.['data-workspace-note-state'])[0];
  assert.equal(editorState(renderBoardNoteEditor(props).tree).props['data-workspace-note-state'], 'saving');

  props.draft.textBeforeReconcile = '# Local edit';
  assert.equal(editorState(renderBoardNoteEditor(props).tree).props['data-workspace-note-state'], 'draft');
  props.draft.textBeforeReconcile = undefined;
  props.draft.status = 'error';
  assert.equal(editorState(renderBoardNoteEditor(props).tree).props['data-workspace-note-state'], 'error');

  props.conflict = { key: 'conflicted', reason: 'changed', localText: props.draft.text, latestText: '# New external edit' };
  const onCompare = [];
  props.onCompare = key => onCompare.push(key);
  const { tree } = renderBoardNoteEditor(props);
  assert.equal(editorState(tree).props['data-workspace-note-state'], 'paused');
  const compare = findNodes(tree, node => node.props?.['data-workspace-note-action'] === 'compare')[0];
  assert.equal(compare.props.disabled, false);
  compare.props.onClick();
  assert.deepEqual(onCompare, ['conflicted']);
});

test('read-only Tasks results open the exact row source and clean up across replacements', async () => {
  const harness = setupPreview('```tasks\nnot done\n```');
  harness.render();
  const { target, resolve, promise } = harness.renders[0];
  const observer = observers.findLast(entry => entry.options.attributeFilter?.includes('data-tasks-open-source'));
  const fence = new FakeElement('div', document);
  fence.className = 'block-language-tasks';
  target.appendChild(fence);

  const makeQuery = () => {
    const query = new FakeElement('ul', document);
    query.className = 'plugin-tasks-query-result';
    const rows = ['unavailable', 'first', 'second'].map(() => {
      const row = new FakeElement('li', document);
      row.className = 'plugin-tasks-list-item';
      query.appendChild(row);
      return row;
    });
    rows[1].setAttribute('data-tasks-open-source', '');
    rows[2].setAttribute('data-tasks-open-source', '');
    rows[2].setAttribute('data-tasks-source-label', 'Team/B.md');
    return { query, rows };
  };
  const { query, rows } = makeQuery();
  fence.appendChild(query);
  observer.callback([{ addedNodes: [fence] }]);
  assert.equal(target.querySelectorAll('[data-workspace-tasks-readonly]').length, 1);
  assert.equal(target.querySelector('[data-workspace-tasks-readonly]').textContent, 'Read only. Edit tasks in their source notes.');
  assert.equal(rows[0].querySelector('[data-workspace-tasks-open-source]'), null);
  assert.equal(target.querySelectorAll('[data-workspace-tasks-open-source]').length, 2);

  const opened = [];
  rows[1].addEventListener('tasks:open-source', () => opened.push('first'));
  rows[2].addEventListener('tasks:open-source', () => opened.push('second'));
  const clickedButton = rows[2].querySelector('[data-workspace-tasks-open-source]');
  assert.equal(clickedButton.tagName, 'BUTTON');
  assert.equal(clickedButton.getAttribute('aria-label'), 'Open task in note · Team/B.md');
  rows[2].setAttribute('data-tasks-source-label', 'Team/Renamed.md');
  observer.callback([{ target: rows[2], addedNodes: [] }]);
  assert.equal(clickedButton.getAttribute('aria-label'), 'Open task in note · Team/Renamed.md');
  assert.equal(rows[2].querySelectorAll('[data-workspace-tasks-open-source]').length, 1);
  const click = makeEvent(clickedButton);
  target.events.get('click')(click);
  assert.deepEqual(opened, ['second']);
  assert.equal(click.defaultPrevented, true);

  const rerender = makeQuery();
  fence.replaceChildren(rerender.query);
  observer.callback([{ target: fence, addedNodes: [rerender.query] }]);
  observer.callback([{ target: fence, addedNodes: [rerender.query] }]);
  assert.equal(target.querySelectorAll('[data-workspace-tasks-readonly]').length, 1);
  assert.equal(target.querySelectorAll('[data-workspace-tasks-open-source]').length, 2);

  resolve();
  await promise;
  harness.hooks.unmount();
  assert.equal(observer.disconnected, true);
  assert.equal(target.events.has('click'), false);
  assert.equal(target.querySelectorAll('[data-workspace-tasks-open-source]').length, 0);
});

test('an edited reconciliation draft keeps the explicit replace confirmation', () => {
  const sourcePath = 'Projects/Reconciled.md';
  const props = editorProps({ markdown: '# Local draft', editing: true, sourcePath });
  props.draft.snapshot.markdown = '# Latest external version';
  props.draft.textBeforeReconcile = '# Local draft';
  props.draft.text = '# Local draft after rebase edit';

  globalThis.__workspaceNoteContexts = { KanbanContext: { view: createView() } };
  const { tree } = renderBoardNoteEditor(props, [false, 'live']);
  assert.ok(findNodes(tree, node =>
    node.type === 'button' && node.props?.['data-workspace-note-action'] === 'replace-note-with-draft')[0],
  'an edited draft based on the latest note still requires and exposes explicit replacement');
});

test('a late render from an older preview cannot remove the newer render or revive an exited preview', async () => {
  const harness = setupPreview('first saved note\n- [ ] first task', 'Projects/First.md', [true]);
  const firstTree = harness.render({ markdown: 'first saved note\n- [ ] first task', sourcePath: 'Projects/First.md' });
  const first = harness.renders[0];

  const secondTree = harness.render({ markdown: 'second saved note\n- [ ] second task', sourcePath: 'Projects/Second.md' });
  const second = harness.renders[1];
  assert.ok(firstTree && secondTree);
  assert.equal(first.sourcePath, 'Projects/First.md');
  assert.equal(second.sourcePath, 'Projects/Second.md');
  assert.notEqual(first.target, second.target,
    'each preview effect must render into its own mount so Tasks cannot replace a newer tree');
  assert.equal(first.child.unloaded, true, 'changing the preview unloads the prior Tasks child');

  second.resolve();
  await second.promise;
  assert.equal(second.checkbox.disabled, true);
  const currentMounts = [...harness.container.children];
  const replacementCount = harness.container.replacements;
  assert.ok(currentMounts.includes(second.target), 'the second render should be attached to the visible preview');

  first.resolve();
  await first.promise;
  assert.deepEqual(harness.container.children, currentMounts,
    'a stale completion must not clear or replace the active render');
  assert.equal(harness.container.replacements, replacementCount,
    'the stale completion must not mutate the shared outer container');
  assert.equal(second.target.parentElement, harness.container);

  harness.hooks.unmount();
  assert.equal(harness.container.children.length, 0, 'leaving rendered mode removes the active mount');
  assert.equal(harness.view.children.length, 0, 'leaving rendered mode unloads the active Tasks child');
  assert.equal(second.child.unloaded, true);
});

test('note modes share one tab stop and link to distinct panels without saving or closing', () => {
  const calls = [];
  const props = editorProps({markdown: 'draft', editing: true});
  props.editorId = 'leaf-a';
  props.onClose = () => calls.push('close');
  props.onSave = () => calls.push('save');
  const { tree, hooks } = renderBoardNoteEditor(props);
  const tabs = findNodes(tree, n => n.props?.role === 'tab');
  const panels = findNodes(tree, n => n.props?.role === 'tabpanel');
  assert.deepEqual(tabs.map(n => [n.props['data-mode'], n.props.tabIndex]), [['live', 0], ['markdown', -1]]);
  for (const tab of tabs) {
    const panel = panels.find(p => p.props.id === tab.props['aria-controls']);
    assert.equal(panel.props['aria-labelledby'], tab.props.id);
    assert.equal(panel.props.hidden, !tab.props['aria-selected']);
  }
  const list = findNodes(tree, n => n.props?.role === 'tablist')[0];
  const event = {
    ...makeEvent(null), key: 'End',
    currentTarget:{ querySelector: key => ({ focus: () => calls.push(key) }) },
  };
  list.props.onKeyDown(event);
  assert.deepEqual(calls, ['[data-mode="markdown"]']);
  assert.equal(event.defaultPrevented, true);
  assert.deepEqual(hooks.stateUpdates, ['markdown']);
  list.props.onKeyDown({...event,key:'ArrowRight',isComposing:true});
  assert.equal(calls.length, 1, 'IME takes precedence');
});

test('note menu Escape returns focus without closing either editor or workspace', () => {
  const calls = [];
  const props = editorProps({markdown:'draft', editing:true});
  props.onClose = path => calls.push(path);
  const {tree}=renderBoardNoteEditor(props);
  const more=findNodes(tree, n=>n.type==='details' && n.props.className?.endsWith('note-more'))[0];
  const menu={open:true,querySelector:()=>({focus:()=>calls.push('focus')})};
  const e={...makeEvent(null),key:'Escape',currentTarget:menu};
  more.props.onKeyDown(e);
  assert.equal(menu.open,false);
  assert.equal(e.propagationStopped,true);
  assert.deepEqual(calls,['focus']);
  const close=findNodes(more,n=>n.props?.['data-workspace-note-action']==='close-editor')[0];
  menu.open=true;
  close.props.onClick({currentTarget:{closest:()=>menu}});
  assert.equal(menu.open,false);
  assert.deepEqual(calls,['focus','focus',file.path]);
});

test('empty working note puts the two actions together and highlights only creation', () => {
  const props={...editorProps(),files:[],selectedPath:''};
  const {tree}=renderBoardNoteEditor(props);
  const actions=findNodes(tree,n=>n.type==='button' && n.props['data-workspace-note-action']);
  assert.deepEqual(actions.map(n=>n.props['data-workspace-note-action']),['create','bind']);
  assert.equal(actions.filter(n=>n.props.className?.includes('workspace-primary')).length,1);
});
