import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { transformSync } from 'esbuild';
import { findNodes, HookHarness } from './workspace-note-native-preview-harness.mjs';

// Exercise the real DiscussionView without loading an Obsidian UI or workspace.
function discussion() {
  const src = readFileSync(new URL('../src/components/BoardWorkspace/BoardWorkspace.tsx',import.meta.url),'utf8');
  const code = src.slice(src.indexOf('function DiscussionView('));
  const compiled = transformSync(code,{loader:'tsx',jsxFactory:'jsx',jsxFragment:'Fragment',target:'es2020'}).code;
  const hooks = new HookHarness();
  const focus = [];
  const ctx = {
    jsx:(type,props,...children)=>({type,props:{...props,children}}),
    Fragment:'Fragment',Icon:'Icon',classcat:()=>'',KanbanContext:{},
    useContext:()=>({view:{id:'test'}}),
    useState:value=>hooks.useState(value), useRef:value=>hooks.useRef(value),
    useLayoutEffect:(fn,deps)=>hooks.useEffect(fn,deps),
    text:key=>key, withCount:key=>key, describeStatus:key=>key,
  };
  const render = Function(...Object.keys(ctx),compiled+'\nreturn DiscussionView;')(...Object.values(ctx));
  const entries = ['A','B','C'].map(itemId=>({itemId,title:itemId,status:'pending',decision:'',nextStep:''}));
  const workspace = {
    agenda:entries, agendaCount:3, discussedCount:0, deferredCount:0, hideDrafts:false,
    setTopic:id=>{workspace.selected=id;},
    removeFromAgenda:id=>{
      workspace.agenda=workspace.agenda.filter(entry=>entry.itemId!==id);
      workspace.agendaCount=workspace.agenda.length;
    },
  };
  const rows = () => workspace.agenda.map(entry=>({focus:()=>focus.push(entry.itemId)}));
  const panel={focus:()=>focus.push('topic'),querySelector:selector=>selector.includes('select-cards-on-board')?{focus:()=>focus.push('select')}:null};
  function draw(agendaVisible=true) {
    hooks.beginRender();
    hooks.stateOverrides=[agendaVisible];
    const topic = workspace.agenda.find(e=>e.itemId===workspace.selected)??workspace.agenda[0];
    const tree = render({workspace,topic,itemsById:new Map(),doneSymbols:[],cancelledSymbols:[],topicPosition:1});
    const agenda=findNodes(tree,n=>n.type==='section')[0];
    if(agenda)agenda.props.ref.current={querySelectorAll:rows,querySelector:()=>rows()[0]};
    findNodes(tree,n=>n.type==='article')[0].props.ref.current=panel;
    hooks.commitEffects();
    return tree;
  }
  return {draw,focus,workspace};
}
const actions=(tree,id)=>findNodes(tree,n=>n.props?.['data-workspace-action']===id);

test('agenda removal moves focus to the next surviving row or the empty-state action',()=>{
  const {draw,focus}=discussion();
  actions(draw(),'remove-agenda-item')[1].props.onClick();
  actions(draw(),'remove-agenda-item')[1].props.onClick();
  actions(draw(),'remove-agenda-item')[0].props.onClick();
  draw();
  assert.deepEqual(focus,['C','A','select']);
});

test('agenda arrows navigate without choosing a topic, activation focuses the topic',()=>{
  const {draw,focus,workspace}=discussion();
  const buttons=actions(draw(),'select-agenda-item');
  buttons[0].props.onKeyDown({key:'End',preventDefault(){},stopPropagation(){}});
  assert.deepEqual(focus,['C']);
  assert.equal(workspace.selected,undefined);
  buttons[2].props.onClick();
  draw(false);
  assert.equal(workspace.selected,'C');
  assert.deepEqual(focus,['C','topic']);
});
