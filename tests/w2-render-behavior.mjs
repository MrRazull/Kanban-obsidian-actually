import assert from 'node:assert/strict';
import test from 'node:test';
import { loadComponents, fixture, card, lane, nodes, expand } from './w2-render-harness.mjs';
import { isOverdue } from './.build/laneVisibility.js';
import { describeSubtasks, toggleSubtaskLine } from './.build/subtasks.js';

const components = await loadComponents();

test('a linked card identifies the source folder and human line, while a broken anchor permits only note navigation', async () => {
  const source = 'Записи/Регулярные встречи/План';
  const row = {status:' ', title:'Проверить', number:41};
  for (const [problem, message, enabled] of [
    [undefined, null, true], ['missing', /не найден/, true], ['duplicate', /повторяется/, true],
    ['invalid', /чекбокса/, true], ['unavailable', /не найдена/, false], ['board', /доска/, false],
  ]) {
    const f = fixture();
    const item = card('linked', '[kanban-task:: [[' + source + '#^id]]]');
    item.data.taskBinding = true;
    const opened = [];
    f.view.plugin.taskBindings = {
      store: { current: () => problem ? null : row, problem: () => problem },
      goToSource: ref => opened.push(ref),
    };
    const wrapper = components.DraggableItem({item, itemIndex:0});
    const inner = nodes(wrapper, node => typeof node.type === 'function' && node.props.item === item)[0];
    assert.ok(inner, 'the draggable item must render a bound task component');
    const content = inner.type(inner.props);
    const find = cls => nodes(content, node => node.props?.className === 'kanban-bound-task__' + cls);
    const sourceButton = find('source')[0];
    assert.equal(find('path')[0].props.children, source);
    assert.equal(sourceButton.props.disabled, !enabled);
    assert.equal(find('title').length, problem ? 0 : 1);
    assert.equal(nodes(content, node => node.type === 'input').length, problem ? 0 : 1);
    if (problem) {
      assert.match(find('missing')[0].props.children, message);
      assert.equal(find('line').length, 0);
    } else {
      assert.match(sourceButton.props['aria-label'], /План\.md · строка 42/);
      assert.equal(find('line')[0].props.children.join(''), 'стр. 42');
    }
    if (enabled) {
      await sourceButton.props.onClick();
      assert.deepEqual(opened, [{path:source+'.md', blockId:'id'}]);
    }
  }
});

test('board style class is limited to the selected non-classic variant', () => {
  const rootClass = (style) => {
    const settings = style === undefined ? {} : { 'board-style': style };
    const root = nodes(components.Kanban(fixture(settings)), node =>
      node.props?.className?.split(/\s+/).includes('kanban-plugin'))[0];
    return root.props.className;
  };

  assert.equal(rootClass(undefined), 'kanban-plugin');
  assert.equal(rootClass('classic'), 'kanban-plugin');
  assert.equal(rootClass('legacy-style'), 'kanban-plugin');
  for (const style of ['refined', 'lines', 'panels']) {
    assert.equal(rootClass(style), `kanban-plugin kanban-plugin--board-style-${style}`);
  }
});

test('focus off keeps every lane without reading card statuses or formatting due dates', () => {
  const f=fixture({'focus-mode':'off'});
  const item=card('later');
  Object.defineProperty(item.data,'checkChar',{get(){assert.fail('read status for disabled focus');}});
  item.data.metadata.date={format(){assert.fail('formatted date for disabled focus');}};
  f.state.children=[lane('Empty'),lane('Work',[item])];
  const tree=components.Kanban(f);
  const lanes=nodes(tree,n=>n.type===components.Lanes)[0];
  assert.deepEqual(lanes.props.focusVisibility,{
    mode:'off',total:2,visible:['Empty','Work'],hidden:[],collapsed:[],hiddenCount:0,banner:false,
  });
  const filters=nodes(tree,n=>n.type==='CardFilterContextProvider')[0].props.value;
  assert.equal(filters.totalCards,1);
  assert.equal(filters.visibleCards,1);
});

test('ungrouped lanes pass through the original array without indexing card IDs', () => {
  fixture({'swimlane-group-by':'tag'});
  const item=card('plain');
  Object.defineProperty(item,'id',{get(){assert.fail('indexed an ungrouped lane');}});
  const items=[item];
  const tree=components.DraggableLane({
    lane:lane('Work',items),laneIndex:0,collapseDir:'horizontal',swimlaneMode:'none',
  });
  const list=nodes(tree,n=>n.type===components.Items)[0];
  assert.equal(list.props.items,items);
  assert.equal(list.props.itemIndices,undefined);
});

test('filtered cards keep source indices while arrow keys follow the displayed order', () => {
  for (const mode of ['none','tag']) {
    fixture({'swimlane-group-by':mode});
    const items=[card('hidden','#alpha'),card('b','#beta'),card('a','#alpha')];
    globalThis.__w2Contexts.CardFilterContext={isActive:true,matches:item=>item.id!=='hidden'};
    const tree=components.DraggableLane({lane:lane('Work',items),laneIndex:0,collapseDir:'horizontal'});
    const displayed=nodes(tree,n=>n.type===components.Items).flatMap(group=>
      nodes(components.Items(group.props),n=>n.type===components.DraggableItem));
    assert.deepEqual(displayed.map(n=>n.props.itemIndex),mode==='none'?[1,2]:[2,1]);
    const wrappers=displayed.map(n=>components.DraggableItem(n.props));
    const focused=[];
    const list={querySelectorAll:()=>elements};
    const elements=wrappers.map(n=>({closest:()=>list,focus:()=>focused.push(n.props['data-item-id'])}));
    wrappers.forEach((n,i)=>n.props.ref(elements[i]));
    const keyDown=(i,key)=>wrappers[i].props.onKeyDown({key,target:elements[i],preventDefault(){},stopPropagation(){}});
    keyDown(0,'ArrowDown');
    keyDown(1,'ArrowUp');
    assert.deepEqual(focused,mode==='none'?['a','b']:['b','a']);
  }
});

test('grouped cards retain the original board indices used by editing, menus and dragging', () => {
  fixture({'swimlane-group-by':'tag'});
  const items = [card('a','#one'),card('b','#two'),card('c','#one')];
  const tree=components.DraggableLane({lane:lane('Work',items),laneIndex:0,collapseDir:'horizontal'});
  const rendered=nodes(tree,n=>n.type===components.Items).flatMap(group=>
    nodes(components.Items(group.props),n=>n.type===components.DraggableItem));
  assert.equal(rendered.length,3);
  for (const node of rendered) assert.equal(node.props.itemIndex,items.indexOf(node.props.item),node.props.item.id);
});

test('transient swimlane prop overrides the configured lane grouping', () => {
  fixture({'swimlane-group-by':'tag'});
  const tree=components.DraggableLane({
    lane:lane('Work',[card('high','Important #p1'),card('plain','No priority')]),
    laneIndex:0,
    collapseDir:'horizontal',
    swimlaneMode:'priority',
  });
  const headers=nodes(tree,n=>n.props?.className==='kanban-w2-swimlane-header').map(n=>n.props.children);
  assert.deepEqual(headers,['P1 · high','No priority']);
});

test('pinned lanes stay visible in focus mode even when completed', () => {
  const f=fixture({'focus-mode':'hide','focus-mode-manual-list':['Done']});
  const done=card('done');done.data.checked=true;done.data.checkChar='x';
  f.state.children=[lane('Done',[done]),lane('Empty')];
  const rendered=components.Kanban(f);
  const lanes=nodes(rendered,n=>n.type===components.Lanes)[0];
  assert.ok(lanes.props.focusVisibility.visible.includes('Done'));
  assert.ok(lanes.props.focusVisibility.hidden.includes('Empty'));
});

test('Tasks in-progress cards remain active in focus mode', () => {
  const f=fixture({'focus-mode':'hide'});
  const ongoing=card('ongoing');ongoing.data.checked=true;ongoing.data.checkChar='/';
  f.state.children=[lane('Doing',[ongoing])];
  const lanes=nodes(components.Kanban(f),n=>n.type===components.Lanes)[0];
  assert.deepEqual(lanes.props.focusVisibility.hidden,[]);
});

test('focus, tag grouping and overdue count read the same linked task without changing the board', () => {
  const f=fixture({'focus-mode':'hide','lane-overdue-counter':true,'swimlane-group-by':'tag'});
  const item=card('linked','[kanban-task:: [[Notes#^abc]]]');
  item.data.taskBinding=true;
  const saved=JSON.stringify(item);
  const column=lane('Work',[item]);
  f.state.children=[column];
  const source={status:' ',title:'Report #team 📅 2020-01-02'};
  f.view.plugin.taskBindings={store:{current:ref=>ref.blockId==='abc'?source:null}};
  for (const closed of [false,true]) {
    source.status=closed?'x':' ';
    const tree=components.Kanban(f);
    const lanes=nodes(tree,n=>n.type===components.Lanes)[0];
    assert.deepEqual(lanes.props.focusVisibility.hidden,closed?['Work']:[]);
    globalThis.__w2Contexts.CardFilterContext=nodes(tree,n=>n.type==='CardFilterContextProvider')[0].props.value;
    const header=components.LaneHeader({lane:column,laneIndex:0});
    const counter=nodes(header,n=>n.props?.className==='kanban-w2-overdue')[0];
    assert.equal(counter.props['data-empty'],closed?'true':undefined);
    assert.equal(counter.props.children[0],closed?'overdue 0':'overdue 1');
    const result=components.DraggableLane({lane:column,laneIndex:0,collapseDir:'horizontal'});
    const labels=nodes(result,n=>n.props?.className==='kanban-w2-swimlane-header').map(n=>n.props.children);
    assert.deepEqual(labels,['#team']);
    assert.equal(JSON.stringify(item),saved);
  }
});

test('overdue counter reads Tasks due date from raw card text', () => {
  fixture({'lane-overdue-counter':true});
  const item=card('due','Card 📅 2026-11-10'); item.data.title='Card';
  const result=components.LaneHeader({lane:lane('Work',[item]),laneIndex:0});
  const counter=nodes(result,n=>n.props?.className==='kanban-w2-overdue')[0];
  assert.ok(counter,'a dated overdue task must have a counter');
  assert.match(String(counter.props.children),/1/);
});

test('lane overdue count uses custom DONE settings from the registered Tasks EditorSuggestor', () => {
  const f=fixture({'lane-overdue-counter':true});
  f.stateManager.app={workspace:{editorSuggest:{suggests:[{settings:{
    taskFormat:'tasksPluginEmoji',statusSettings:{coreStatuses:[{symbol:'D',type:'DONE'}],customStatuses:[]},
  }}]}},plugins:{plugins:{'obsidian-tasks-plugin':{}}}};
  const done=card('custom-done','Card 📅 2026-11-10');
  done.data.checked=true;
  done.data.checkChar='D';
  const tree=components.LaneHeader({lane:lane('Work',[done]),laneIndex:0});
  const counter=nodes(tree,n=>n.props?.className==='kanban-w2-overdue')[0];
  assert.ok(counter,'the enabled counter remains rendered even when its count is zero');
  assert.equal(counter.props['data-empty'],'true',
    'custom DONE is not counted as overdue when settings are only on EditorSuggestor');

  const open=card('custom-open','Card 📅 2026-11-10');
  const openCounter=nodes(components.LaneHeader({lane:lane('Open',[open]),laneIndex:1}),
    n=>n.props?.className==='kanban-w2-overdue')[0];
  assert.equal(openCounter.props['data-empty'],undefined,'an overdue open task keeps a nonempty count');
  assert.match(String(openCounter.props.children),/1/);
});

test('invalid calendar dates never count as overdue', () => {
  assert.equal(isOverdue('2026-02-31','2026-11-17'),false);
  assert.equal(isOverdue('2026-13-01','2027-01-01'),false);
});

test('priority and subtask badges use raw text when metadata has been moved out of title', () => {
  fixture({'card-color-by-priority':true,'subtask-display':{indicator:true}});
  const item=card('priority','Card ⏫\n  - [ ] child');item.data.title='Card';
  const result=expand(components.DraggableItem({item,itemIndex:0,isStatic:true}));
  const json=JSON.stringify(result);
  assert.match(json,/kanban-w2-priority-p1/);
  assert.match(json,/0\/1/);
  assert.match(json,/P1/,'priority must also have a text label');
});

test('card-checkbox mode reaches the parent card control independently', () => {
  fixture({'subtask-display':{cardCheckbox:true}});
  const item=card('card');
  const rendered=expand(components.DraggableItem({item,itemIndex:0,isStatic:true}));
  const find=(node)=>Array.isArray(node)?node.flatMap(find):node&&typeof node==='object'
    ?[...(node.type==='ItemCheckbox'?[node]:[]),...find(node.children)]:[];
  const checkbox=find(rendered)[0];
  assert.ok(checkbox,'the card checkbox control must be rendered');
  assert.equal(checkbox.props.forceShowCheckbox,true);
});

test('the real parent checkbox preserves its block link when Tasks returns replacement text', () => {
  fixture();
  const item=card('identity', 'Original');
  item.data.blockId='keep-block-link';
  let replacement;
  let creationFactoryCalls=0;
  globalThis.__w2ToggleTask=()=>[['Original ✅ 2026-11-18'],['x'],0];
  try {
    const tree=components.ItemCheckbox({item,path:[0,0],shouldMarkItemsComplete:false,
      stateManager:{file:{path:'synthetic.md'},useSetting:()=>true,
        parser:{newItem:(text,checkChar)=>({...card('new-id',text),data:{titleRaw:text,checkChar}})},
        getNewItem:()=>{creationFactoryCalls++;throw Error('An existing card must not be stamped as new');}},
      boardModifiers:{replaceItem:(_path,items)=>{replacement=items[0];}}});
    nodes(tree,node=>node.type==='input')[0].props.onChange();
    assert.equal(replacement.id,item.id);
    assert.equal(replacement.data.blockId,'keep-block-link');
    assert.equal(replacement.data.checkChar,'x');
    assert.equal(creationFactoryCalls,0);
  } finally { delete globalThis.__w2ToggleTask; }
});

test('bulk card selection is off by default and the card checkbox selects only its own ID', () => {
  const f=fixture();
  const item=card('selected');
  f.state.children=[lane('Work',[item])];
  const tree=components.Kanban(f);
  const selectionProvider=nodes(tree,n=>n.type==='BulkCardSelectionContextProvider')[0];
  assert.equal(selectionProvider.props.value.active,false);
  assert.equal(selectionProvider.props.value.selectedIds.size,0);

  const toggled=[];
  globalThis.__w2Contexts.BulkCardSelectionContext={
    active:true,
    selectedIds:new Set(['selected']),
    toggle:id=>toggled.push(id),
  };
  const control=components.BulkCardSelectionControl({item});
  const checkbox=nodes(control,n=>n.type==='input')[0];
  assert.equal(checkbox.props.checked,true);
  checkbox.props.onChange({stopPropagation(){}});
  assert.deepEqual(toggled,['selected']);
});

test('table card cells expose the same bulk selection checkbox and stable item ID', () => {
  const f=fixture();
  const item=card('table-card');
  globalThis.__w2Contexts.BulkCardSelectionContext={
    active:true,
    selectedIds:new Set(['table-card']),
    toggle:()=>{},
  };
  const tree=expand(components.ItemCell({item,lane:lane('Work',[item]),path:[0,0]}));
  const find=(node)=>Array.isArray(node)?node.flatMap(find):node&&typeof node==='object'
    ?[...(node.type==='input'?[node]:[]),...find(node.children)]:[];
  const checkbox=find(tree)[0];
  const cardWrapper=(node)=>Array.isArray(node)?node.some(cardWrapper):node&&typeof node==='object'
    ?node.props?.['data-item-id']==='table-card'||cardWrapper(node.children):false;
  assert.ok(checkbox);
  assert.equal(checkbox.props.checked,true);
  assert.equal(cardWrapper(tree),true);
});

test('bulk actions receive the explicit selection including hidden IDs', async () => {
  const f=fixture();
  f.state.children=[lane('Work',[card('visible')])];
  f.view.file={path:'synthetic.md'};
  let call;
  f.view.plugin.runtime={bulk:async(file,ids,action)=>{call={file,ids,action};return false;}};
  globalThis.__w2UseStateOverrides=Array(11).fill(undefined).concat(true,new Set(['visible','hidden']));

  const tree=components.Kanban(f);
  const bar=nodes(tree,n=>n.type===components.BulkCardSelectionBar)[0];
  bar.props.onAction({kind:'archive'});
  await Promise.resolve();

  assert.equal(call.file,f.view.file);
  assert.deepEqual(call.ids,['visible','hidden'],'filters never expand or prune the explicit selection');
  assert.deepEqual(call.action,{kind:'archive'});
});

test('bulk Add to agenda sends new selected cards once in board order and opens discussion', () => {
  const f=fixture({'board-workflow-ui':true});
  f.state.children=[
    lane('Work',[card('second','Second title'),card('already','Already agenda'),card('first','First title')]),
    lane('Later',[card('later','Later title')]),
  ];
  const calls=[];
  let runtimeBulkCalls=0;
  globalThis.__w2Workspace={
    isOpen:false,view:'details',agendaCount:1,agenda:[{itemId:'already'}],
    addSelectedToAgendaAndOpenDiscussion(items){
      calls.push(items);
      this.isOpen=true;
      this.view='discussion';
      return items.length;
    },
  };
  f.view.plugin.runtime={bulk:async()=>{runtimeBulkCalls++;return true;}};
  globalThis.__w2UseStateOverrides=Array(11).fill(undefined).concat(
    true,new Set(['later','missing','already','first','second'])
  );

  const tree=components.Kanban(f);
  const bar=nodes(tree,n=>n.type===components.BulkCardSelectionBar)[0];
  assert.equal(bar.props.canAddToAgenda,true);
  const renderedBar=components.BulkCardSelectionBar(bar.props);
  const addButton=nodes(renderedBar,n=>n.type==='button' &&
    n.props['data-workspace-action']==='add-selected-to-agenda')[0];
  assert.ok(addButton,'bulk toolbar exposes a stable Add to agenda action');
  addButton.props.onClick();

  assert.equal(calls.length,1,'one toolbar action makes one controller call');
  assert.deepEqual(calls[0].map(({itemId})=>itemId),['second','first','later']);
  assert.deepEqual(calls[0].map(({title,laneTitle})=>[title,laneTitle]),[
    ['Second title','Work'],['First title','Work'],['Later title','Later'],
  ]);
  assert.equal(globalThis.__w2Workspace.view,'discussion');
  assert.equal(runtimeBulkCalls,0,'agenda selection does not call move/archive runtime actions');
});

test('bulk Add to agenda stays hidden when selected IDs are already queued or absent', () => {
  const f=fixture({'board-workflow-ui':true});
  f.state.children=[lane('Work',[card('already')])];
  globalThis.__w2Workspace={
    isOpen:false,view:'details',agendaCount:1,agenda:[{itemId:'already'}],
    addSelectedToAgendaAndOpenDiscussion:()=>0,
  };
  globalThis.__w2UseStateOverrides=Array(11).fill(undefined).concat(
    true,new Set(['already','missing'])
  );

  const tree=components.Kanban(f);
  const bar=nodes(tree,n=>n.type===components.BulkCardSelectionBar)[0];
  assert.equal(bar.props.canAddToAgenda,false);
  const renderedBar=components.BulkCardSelectionBar(bar.props);
  assert.equal(nodes(renderedBar,n=>n.props?.['data-workspace-action']==='add-selected-to-agenda').length,0);
});

test('bulk selection toolbar routes move/archive and clears only on request', () => {
  fixture();
  globalThis.__w2UseStateOverrides=['lane-2'];
  const lanes=[lane('lane-1'),lane('lane-2')];
  const actions=[];
  let cleared=0;
  let mode;
  const tree=components.BulkCardSelectionBar({
    active:true,
    selectedCount:2,
    hiddenSelectedCount:1,
    lanes,
    busy:false,
    onModeChange:value=>mode=value,
    onClear:()=>cleared++,
    onAction:action=>actions.push(action),
  });
  const buttons=nodes(tree,n=>n.type==='button');
  const laneSelect=nodes(tree,n=>n.type==='select')[0];
  assert.match(JSON.stringify(tree),/Hidden selected/);
  laneSelect.props.onChange({target:{value:'lane-2'}});
  assert.equal(globalThis.__w2StateUpdates.at(-1),'lane-2');
  buttons.find(button=>button.props.children==='Move selected').props.onClick();
  buttons.find(button=>button.props.children==='Archive selected').props.onClick();
  buttons.find(button=>button.props.children==='Clear selection').props.onClick();
  buttons.find(button=>button.props.children==='Exit selection mode').props.onClick();
  assert.deepEqual(actions,[{kind:'move',laneId:'lane-2'},{kind:'archive'}]);
  assert.equal(cleared,1);
  assert.equal(mode,false);
});

test('bulk selection counts hidden and missing IDs without pruning them', () => {
  const selected=new Set(['visible','filtered','missing']);
  const visible=new Set(['visible']);
  assert.equal(components.countHiddenSelectedCardIds(selected,visible),2);
  assert.deepEqual([...selected],['visible','filtered','missing']);
});

test('focus and swimlane toolbar starts from settings and changes only view memory', () => {
  const f=fixture({'focus-mode':'hide','swimlane-group-by':'tag'});
  let boardWrites=0, layoutWrites=0;
  f.stateManager.setState=()=>{boardWrites++;};
  f.view.setViewState=()=>{layoutWrites++;};

  const tree=components.Kanban(f);
  const bar=nodes(tree,n=>n.type===components.BoardViewModeBar)[0];
  assert.ok(bar,'view mode controls must be available on a board view');
  assert.equal(bar.props.focusMode,'hide');
  assert.equal(bar.props.swimlaneMode,'tag');

  bar.props.onFocusModeChange('collapse');
  bar.props.onSwimlaneModeChange('priority');
  assert.deepEqual(globalThis.__w2StateUpdates.slice(-4),['collapse',[],false,'priority']);
  assert.equal(boardWrites,0);
  assert.equal(layoutWrites,0);
  assert.equal(f.stateManager.useSetting('focus-mode'),'hide');
  assert.equal(f.stateManager.useSetting('swimlane-group-by'),'tag');

  const lanes=nodes(tree,n=>n.type===components.Lanes)[0];
  assert.equal(lanes.props.swimlaneMode,'tag');
});

test('named views filter active cards in memory and clear without deleting their definitions', () => {
  const definition = {id:'urgent-open',name:'Urgent open',conditions:{tag:'urgent',status:'open'}};
  const f=fixture({'kanban-saved-views':[definition]});
  const urgent=card('urgent','#urgent');urgent.data.metadata.tags=['#urgent'];
  const other=card('other','#later');other.data.metadata.tags=['#later'];
  f.state.children=[lane('Work',[urgent,other])];
  f.state.data.archive=[card('archived','#urgent')];
  globalThis.__w2UseStateOverrides=Array(8).fill(undefined).concat('urgent-open');
  let boardWrites=0, layoutWrites=0;
  f.stateManager.setState=()=>{boardWrites++;};
  f.view.setViewState=()=>{layoutWrites++;};

  const tree=components.Kanban(f);
  const context=nodes(tree,n=>n.type==='CardFilterContextProvider')[0].props.value;
  assert.equal(context.activeNamedViewId,'urgent-open');
  assert.equal(context.totalCards,2,'archived cards are excluded from counts');
  assert.equal(context.visibleCards,1);
  assert.equal(context.matches(urgent),true);
  assert.equal(context.matches(other),false);
  globalThis.__w2Contexts.CardFilterContext=context;
  const list=components.Items({items:[urgent,other],shouldMarkItemsComplete:false});
  assert.equal(nodes(list,n=>n.type===components.DraggableItem).length,1,
    'board and list cards consume the shared named-view predicate');

  context.setActiveNamedViewId(null);
  assert.equal(globalThis.__w2StateUpdates.at(-1),null);
  assert.equal(context.namedViews.length,1,'reset leaves the saved definition in place');
  assert.equal(boardWrites,0);
  assert.equal(layoutWrites,0);
});

test('status named view reads custom DONE from the registered Tasks EditorSuggestor', () => {
  const f=fixture({'kanban-saved-views':[{id:'done',name:'Done',conditions:{status:'done'}}]});
  f.stateManager.app={workspace:{editorSuggest:{suggests:[{settings:{
    taskFormat:'tasksPluginEmoji',statusSettings:{coreStatuses:[{symbol:'D',type:'DONE'}],customStatuses:[]},
  }}]}},plugins:{plugins:{'obsidian-tasks-plugin':{}}}};
  const done=card('done','Custom completed');
  done.data.checked=true;
  done.data.checkChar='D';
  const open=card('open','Still open');
  f.state.children=[lane('Work',[done,open])];
  globalThis.__w2UseStateOverrides=Array(8).fill(undefined).concat('done');

  const context=nodes(components.Kanban(f),n=>n.type==='CardFilterContextProvider')[0].props.value;
  assert.equal(context.matches(done),true);
  assert.equal(context.matches(open),false);
  assert.equal(context.visibleCards,1);
});

test('a newly opened board starts with all named views inactive', () => {
  const f=fixture({'kanban-saved-views':[{id:'work',name:'Work',conditions:{status:'open'}}]});
  const item=card('item');
  f.state.children=[lane('Work',[item])];
  const context=nodes(components.Kanban(f),n=>n.type==='CardFilterContextProvider')[0].props.value;

  assert.equal(context.activeNamedViewId,null);
  assert.equal(context.visibleCards,1);
  assert.equal(context.matches(item),true);
});

test('an active invalid named view produces no matches instead of exposing all cards', () => {
  const f=fixture({'kanban-saved-views':[{id:'broken',name:'Broken',conditions:{status:'later'}}]});
  const item=card('item');
  f.state.children=[lane('Work',[item])];
  globalThis.__w2UseStateOverrides=Array(8).fill(undefined).concat('broken');

  const context=nodes(components.Kanban(f),n=>n.type==='CardFilterContextProvider')[0].props.value;
  assert.equal(context.activeNamedView?.valid,false);
  assert.equal(context.matches(item),false);
  assert.equal(context.visibleCards,0);
});

test('block reveal temporarily expands a hidden lane and bypasses search/filter for its target only', () => {
  const f=fixture({'focus-mode':'hide'});
  const target=card('target');target.data.blockId='target-block';target.data.checked=true;target.data.checkChar='x';
  const other=card('other');
  f.state.children=[lane('Done',[target,other])];
  const reveal={blockId:'target-block',itemId:'target',laneId:'Done'};
  globalThis.__w2UseStateOverrides=Array(10).fill(undefined).concat(reveal);

  const tree=components.Kanban(f);
  const context=nodes(tree,n=>n.type==='CardFilterContextProvider')[0].props.value;
  const lanes=nodes(tree,n=>n.type===components.Lanes)[0];
  assert.equal(context.revealedItemId,'target');
  assert.equal(context.filter.preset,'none','reveal leaves the existing filter untouched');
  assert.deepEqual(lanes.props.focusVisibility.hidden,[],'the target lane is visible during reveal');
  assert.equal(lanes.props.revealedItemId,'target');

  globalThis.__w2Contexts.CardFilterContext={...context,isActive:true,matches:()=>false};
  globalThis.__w2Contexts.SearchContext={query:'absent',items:new Set(),lanes:new Set()};
  const listed=components.Items({items:[target,other],shouldMarkItemsComplete:false});
  const visibleItems=nodes(listed,n=>n.type===components.DraggableItem).map(node=>node.props.item.id);
  assert.deepEqual(visibleItems,['target']);

  const laneNodes=components.Lanes(lanes.props);
  const laneNode=nodes(laneNodes,n=>n.type===components.DraggableLane)[0];
  assert.equal(laneNode.props.isCollapsed,false,'the revealed lane bypasses focus, search and saved collapse');
});

test('English board controls and group labels do not contain hardcoded Russian text', () => {
  const f=fixture({'focus-mode':'hide','swimlane-group-by':'priority'});
  f.state.children=[lane('Work',[card('a')]),lane('Empty')];
  const texts=JSON.stringify(expand(components.Kanban(f)));
  assert.doesNotMatch(texts,/[А-Яа-яЁё]/);
});

test('checkbox examples inside fenced code do not count as subtasks', () => {
  const source='Card\n```md\n- [ ] example\n```\n- [ ] actual';
  const summary=describeSubtasks(source);
  assert.equal(summary.indicator,'0/1');
  assert.equal(toggleSubtaskLine(source,0,'x'),'Card\n```md\n- [ ] example\n```\n- [x] actual');
});

test('subtask progress respects Tasks in-progress and custom done statuses', () => {
  const f=fixture({'subtask-display':{indicator:true}});
  f.stateManager.app={workspace:{editorSuggest:{suggests:[{settings:{taskFormat:'tasksPluginEmoji',statusSettings:{
    customStatuses:[{symbol:'/',type:'IN_PROGRESS'},{symbol:'v',type:'DONE'}],
  }}}]}},plugins:{plugins:{'obsidian-tasks-plugin':{}}}};
  const item=card('subtasks','Card\n- [/] Ongoing\n- [v] Done\n- [ ] Open');
  const result=JSON.stringify(expand(components.DraggableItem({item,itemIndex:0,isStatic:true})));
  assert.match(result,/1\/3/);
});
