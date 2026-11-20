import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
async function module(name) {
  const bundle=await build({entryPoints:['src/features/'+name+'.ts'],bundle:true,write:false,format:'esm',platform:'node',logLevel:'silent'});
  return import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].text).toString('base64'));
}
const {analysisCards,inspectBoard,boardInspectionMarkdown,doneAgeCandidates,urgentDashboard}=await module('boardAnalysis');
const {withCreationDate,normalizeCardTemplates,renderCardTemplate}=await module('cardTemplates');
const card=(id,text,checkChar=' ')=>({id,data:{titleRaw:text,checkChar,metadata:{tags:[]}}});
const board={id:'Boards/Work.md',children:[{id:'lane',data:{title:'Work'},children:[card('a','Old 📅 2026-10-01 [[Missing]]'),card('b','No date'),card('c','No date'),card('d','Done 📅 2026-10-01 ✅ 2026-10-05','x'),card('e','Cancelled 📅 2026-10-01','-')]}],data:{archive:[card('archived','Archived 📅 2020-01-01')]}};
test('read-only board inspection covers all required categories and Tasks statuses',()=>{
  const before=JSON.stringify(board),cards=analysisCards(board),issues=inspectBoard(cards,'2026-11-18',30,target=>target!=='Missing');
  const counts=Object.fromEntries(['without-date','overdue','long-overdue','duplicate','broken-link','without-link'].map(kind=>[kind,issues.filter(i=>i.kind===kind).length]));
  assert.deepEqual(counts,{'without-date':2,overdue:1,'long-overdue':1,duplicate:2,'broken-link':1,'without-link':4});
  assert.equal(JSON.stringify(board),before);
  const markdown=boardInspectionMarkdown(cards,issues,'2026-11-18');
  assert.ok(markdown.includes('Проверено карточек: 5'));assert.ok(markdown.includes('Битые ссылки (1)'));
  assert.ok(!markdown.includes('Archived'));
});
test('age archive uses only valid parent completion dates and reports unknown age',()=>{
  const source={...board,children:[{...board.children[0],children:[...board.children[0].children,card('no','Done without completion date','x'),card('bad','Bad ✅ 2026-02-31','x'),card('nested','Parent\n- [x] child ✅ 2020-01-01','x')]}]};
  const result=doneAgeCandidates(source,'2026-11-18',30,char=>char==='x');
  assert.deepEqual(result.selected.map(c=>c.id),['d']);assert.deepEqual(result.unknown.map(c=>c.id),['no','bad','nested']);
});
test('dashboard excludes done, cancelled and archive and links each board',()=>{
  const markdown=urgentDashboard(analysisCards(board),'2026-11-18','2026-11-25');
  assert.ok(markdown.includes('Просрочено (1)'));assert.ok(markdown.includes('[[Boards/Work|'));
  assert.ok(!markdown.includes('Cancelled'));assert.ok(!markdown.includes('Archived'));
});
test('creation date defaults off, writes only once on the first line and preserves continuation',()=>{
  let called=0;const format=()=>{called++;return '➕ 2026-11-18';};
  const text='Task [[Link]]\r\n- [ ] child ➕ 2020-01-01';
  assert.equal(withCreationDate(text,false,format),text);assert.equal(called,0);
  const stamped=withCreationDate(text,true,format);
  assert.equal(stamped,'Task [[Link]] ➕ 2026-11-18\r\n- [ ] child ➕ 2020-01-01');
  assert.equal(withCreationDate(stamped,true,format),stamped);assert.equal(called,1);
});
test('four editable card types support literal variable substitution and reject duplicate IDs',()=>{
  const templates=normalizeCardTemplates(undefined);assert.equal(templates.length,4);
  assert.ok(renderCardTemplate(templates[2],{title:'Meeting',date:'2026-11-18',source:'[[Note]]'}).includes('Meeting · 2026-11-18'));
  assert.throws(()=>normalizeCardTemplates([{id:'a',name:'A',body:'x'},{id:'a',name:'B',body:'y'}]),/unique/);
});
