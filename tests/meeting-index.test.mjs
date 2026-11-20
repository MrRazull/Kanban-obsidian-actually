import test from 'node:test';import assert from 'node:assert/strict';import {build} from 'esbuild';
async function module(name){const result=await build({entryPoints:['src/features/'+name+'.ts'],bundle:true,write:false,format:'esm',platform:'node',logLevel:'silent'});return import('data:text/javascript;base64,'+Buffer.from(result.outputFiles[0].text).toString('base64'));}
const {meetingSections,meetingCards}=await module('meetingImport');const {CardIndex}=await module('cardIndex');
test('meeting section imports top-level checkboxes in one batch with nested content and backlinks',()=>{
  const md='# Meeting\nNotes.\n\n## Actions\n- [ ] Call [[Person]]\n    - [ ] nested\n- [x] Done\n\n```\n- [ ] code example\n```\n\n## Other\n- [ ] Outside\n';
  const section=meetingSections(md).find(s=>s.title==='Actions'),cards=meetingCards(md,section,'Meetings/Notes.md');
  assert.equal(cards.length,2);assert.equal(cards[0].text,'Call [[Person]] [[Meetings/Notes#Actions]]\n- [ ] nested');assert.equal(cards[1].checkChar,'x');
  assert.ok(!cards.some(c=>c.text.includes('Outside')||c.text.includes('code example')));
});
test('card index caches reads and invalidates only changed boards, including modification during read',async()=>{
  const index=new CardIndex(),calls=[];
  const load=async path=>{calls.push(path);return [{id:path,board:path,lane:'Work',text:'Task #work',tags:['#work']}];};
  await index.refresh(['A','B'],load);await index.refresh(['A','B'],load);assert.deepEqual(calls,['A','B']);
  index.invalidate('A');await index.refresh(['A','B'],load);assert.deepEqual(calls,['A','B','A']);
  assert.equal(index.search('#work Task').length,2);await index.refresh(['B'],load);assert.equal(index.all().length,1);
  index.invalidate('B');await index.refresh(['B'],async path=>{index.invalidate(path);return load(path);});assert.equal(index.all().length,0);
  await index.refresh(['B'],load);assert.equal(index.all().length,1);
});
