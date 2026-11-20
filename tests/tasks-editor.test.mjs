import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
const result=await build({entryPoints:['src/features/tasksEditor.ts'],bundle:true,write:false,format:'esm',platform:'node',logLevel:'silent'});
const {editTaskFirstLine}=await import('data:text/javascript;base64,'+Buffer.from(result.outputFiles[0].text).toString('base64'));
const card={titleRaw:'Task [[Link]] 📅 2026-11-18\r\n- [ ] nested\r\n  continuation',checkChar:' ',blockId:'keep-id'};

test('uses the real Tasks capability and changes only the first line',async()=>{
  let passed;
  const result=await editTaskFirstLine({editTaskLineModal:async line=>{passed=line;return line.replace('2026-11-18','2026-11-20')+' ';}},card);
  assert.equal(result.action,'change');
  const edited=await editTaskFirstLine({editTaskLineModal:async line=>line.replace('2026-11-18','2026-11-20')},card);
  assert.equal(passed,'- [ ] Task [[Link]] 📅 2026-11-18');
  assert.deepEqual(edited,{action:'change',titleRaw:card.titleRaw.replace('2026-11-18','2026-11-20'),checkChar:' '});
});
test('cancel, missing API, API errors and malformed/multiline output never request a write',async()=>{
  assert.equal((await editTaskFirstLine(undefined,card)).action,'unavailable');
  for(const output of [undefined,null,'','- [ ] Task [[Link]] 📅 2026-11-18','- [ ] Task [[Link]] 📅 2026-11-18 ^keep-id'])
    assert.equal((await editTaskFirstLine({editTaskLineModal:async()=>output},card)).action,'noop');
  for(const output of ['bad result','- [ ] Different ^changed-id','- [ ] A\n- [ ] B','- [ ] Task [[Changed-Link]] 📅 2026-11-18 ^keep-id'])
    assert.equal((await editTaskFirstLine({editTaskLineModal:async()=>output},card)).action,'refuse');
  assert.equal((await editTaskFirstLine({editTaskLineModal:async()=>{throw Error('test');}},card)).action,'refuse');
});
