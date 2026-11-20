import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import { fromMarkdown } from 'mdast-util-from-markdown';
import { frontmatter } from 'micromark-extension-frontmatter';
import { frontmatterFromMarkdown } from 'mdast-util-frontmatter';
const sourceBundle=await build({entryPoints:['src/parsers/sourceDocument.ts'],bundle:true,write:false,format:'esm',platform:'node',target:'node20',logLevel:'silent'});
const sourceDocument=await import('data:text/javascript;base64,'+Buffer.from(sourceBundle.outputFiles[0].text).toString('base64'));
const {attachBoardSource,readBoardCardMarkdown,sourceBoardToMd,diffText,mergeBoardText}=sourceDocument;

const bundled=await build({entryPoints:['src/parsers/extensions/taskList.ts'],bundle:true,write:false,format:'esm',platform:'node',logLevel:'silent'});
const tasks=await import('data:text/javascript;base64,'+Buffer.from(bundled.outputFiles[0].text).toString('base64'));
const settings='%% kanban: settings\n```\n{"unknown":[1,2]}\n```\n%%\n';
const fixture='---\n# Keep YAML comments\nkanban-plugin: board\naliases: ["one", \'two\']\n---\n\nPreamble.\n\n## Work\n\nIntro stays.\n\n- [ ] First [[Link]] ^card-a\n    - [ ] nested\n    continuation\n- [x] Second  ^card-b\n\nComment after cards.\n\n## Done\n\n- [x] Third ^card-c\n\n'+settings;

function parse(md) {
  const ast=fromMarkdown(md,{extensions:[frontmatter(['yaml']),tasks.gfmTaskListItem],mdastExtensions:[frontmatterFromMarkdown(['yaml']),tasks.gfmTaskListItemFromMarkdown]});
  const stop=md.indexOf('%% kanban:');
  const board={id:'board',children:[],data:{settings:{unknown:[1,2],'kanban-plugin':'board'},frontmatter:{'kanban-plugin':'board',aliases:['one','two']},archive:[]}};
  let count=0;
  for(let i=0;i<ast.children.length;i++) {
    const node=ast.children[i];
    if(node.type!=='heading'||(stop>=0&&node.position.start.offset>=stop)) continue;
    const title=md.slice(node.children[0].position.start.offset,node.children.at(-1).position.end.offset);
    const lane={id:'lane-'+title,data:{title,maxItems:0},children:[]};
    let list;
    for(let j=i+1;j<ast.children.length;j++) {if(ast.children[j].type==='heading') break;if(ast.children[j].type==='list'){list=ast.children[j];break;}}
    for(const task of list?.children||[]) {
      const first=task.children[0], last=task.children.at(-1);
      const start=first.type==='paragraph'?first.children[0].position.start.offset:first.position.start.offset;
      const end=last.type==='paragraph'?last.children.at(-1).position.end.offset:last.position.end.offset;
      let raw=md.slice(start,end).replace(/<br>/g,'\n').trim().replace(/(?:\r\n|\n)(?: {4}|\t)/g,'\n');
      if(raw==='['+(task.checked?task.checkChar:' ')+']') raw='';
      const lines=raw.split(/\r?\n/), block=/(?:\s+|^)\^([a-zA-Z0-9-]+)$/.exec(lines[0]);
      if(block) lines[0]=lines[0].slice(0,block.index).trimEnd();
      lane.children.push({id:'card-'+count++,children:[],data:{titleRaw:lines.join('\n'),checkChar:task.checkChar||' ',blockId:block?.[1]}});
    }
    board.children.push(lane);
  }
  return attachBoardSource(board,ast,md,'Archive','Complete');
}
const modify=(board,lane,item,data)=>({...board,children:board.children.map((l,i)=>i!==lane?l:{...l,children:l.children.map((c,j)=>j!==item?c:{...c,data:{...c.data,...data}})})});
const apply=(text,edits)=>edits.slice().sort((a,b)=>b.start-a.start).reduce((s,e)=>s.slice(0,e.start)+e.text+s.slice(e.end),text);

test('no-op preserves CRLF, YAML syntax/comments, whitespace and a non-tail settings block',()=>{
  const raw=(fixture+'\n## Related\n\n[[Other note]]\n\n').replace(/\n/g,'\r\n');
  const board=parse(raw);
  assert.equal(sourceBoardToMd(board),raw);
  assert.equal(sourceBoardToMd({...board,data:{...board.data}}),raw);
});
test('changing only a task check preserves all other bytes',()=>{
  const board=parse(fixture);
  assert.equal(sourceBoardToMd(modify(board,0,0,{checkChar:'x'})),fixture.replace('- [ ] First','- [x] First'));
});
test('read-only card details return the original block and refuse stale file offsets', () => {
  const text = fixture.replace(/\n/g, '\r\n');
  const board = parse(text);
  const card = board.children[0].children[0];
  const original = '- [ ] First [[Link]] ^card-a\r\n    - [ ] nested\r\n    continuation';
  assert.equal(readBoardCardMarkdown(board, card, text), original);
  assert.equal(readBoardCardMarkdown(board, card, text.replace('Preamble.', 'New preamble.')), null);
  assert.equal(readBoardCardMarkdown(board, { ...card, data: { ...card.data, checkChar: 'x' } }, text), null);
});
test('editing the first line preserves block ID, continuation, nested tasks and footer',()=>{
  const board=parse(fixture), card=board.children[0].children[0];
  assert.equal(sourceBoardToMd(modify(board,0,0,{titleRaw:card.data.titleRaw.replace('First','Changed')})),fixture.replace('First','Changed'));
});
test('a nested checkbox edit changes precisely one character',()=>{
  const raw=fixture.replace(/\n/g,'\r\n'),board=parse(raw),card=board.children[0].children[0];
  const changed=sourceBoardToMd(modify(board,0,0,{titleRaw:card.data.titleRaw.replace('- [ ] nested','- [x] nested')}));
  assert.equal(changed,raw.replace('- [ ] nested','- [x] nested'));
});
test('editing adjacent lines keeps the original first-line block ID in place',()=>{
  const board=parse(fixture),card=board.children[0].children[0];
  const title=card.data.titleRaw.replace('First','Changed').replace('nested','Changed nested');
  assert.equal(sourceBoardToMd(modify(board,0,0,{titleRaw:title})),fixture.replace('First','Changed').replace('nested','Changed nested'));
});
test('adding and deleting logical lines keeps a first-line block ID literally before the newline',()=>{
  const raw=('## Work\n\n- [ ] First ^line-id\n    continued\n    removed\n\n'+settings).replace(/\n/g,'\r\n');
  const board=parse(raw),card=board.children[0].children[0];
  assert.equal(card.data.titleRaw,'First\ncontinued\nremoved');
  const title='First changed\nnew\ncontinued';
  const changed=sourceBoardToMd(modify(board,0,0,{titleRaw:title}));
  assert.equal(changed,raw.replace('- [ ] First ^line-id\r\n    continued\r\n    removed',
    '- [ ] First changed ^line-id\r\n    new\r\n    continued'));
});
test('adding text to a bare block-ID card retains the task separator and ID',()=>{
  const raw='## Empty\n\n- [ ] ^empty-id\n\n'+settings;
  const board=parse(raw),card=board.children[0].children[0];
  assert.equal(card.data.titleRaw,'');
  assert.equal(card.data.blockId,'empty-id');
  const changed=sourceBoardToMd(modify(board,0,0,{titleRaw:'New'}));
  assert.equal(changed,raw.replace('- [ ] ^empty-id','- [ ] New ^empty-id'));
});
test('adding text to an empty task without a block ID retains task spacing',()=>{
  const raw='## Empty\n\n- [ ]\n\n'+settings;
  const board=parse(raw),card=board.children[0].children[0];
  assert.equal(card.data.titleRaw,'');
  const changed=sourceBoardToMd(modify(board,0,0,{titleRaw:'New'}));
  assert.equal(changed,raw.replace('- [ ]','- [ ] New'));
});
test('reordering continuation lines preserves CRLF, indentation, block ID and nearby prose',()=>{
  const raw=('## Work\n\n- [ ] First ^reorder-id\n    one\n    two\n    three\n\nComment stays here.\n\n'+settings).replace(/\n/g,'\r\n');
  const board=parse(raw),card=board.children[0].children[0];
  const changed=sourceBoardToMd(modify(board,0,0,{titleRaw:'First\nthree\none\ntwo'}));
  assert.equal(changed,raw.replace('- [ ] First ^reorder-id\r\n    one\r\n    two\r\n    three',
    '- [ ] First ^reorder-id\r\n    three\r\n    one\r\n    two'));
  assert.equal(sourceBoardToMd(board),raw);
});
test('a multiline inserted card puts its block ID on the first line',()=>{
  const board=parse(fixture),lane=board.children[0];
  const output=sourceBoardToMd({...board,children:[{...lane,children:[...lane.children,{id:'new',data:{titleRaw:'Added\n- [ ] child',checkChar:' ',blockId:'new-id'}}]},board.children[1]]});
  assert.ok(output.includes('- [ ] Added ^new-id\n    - [ ] child'));
});
test('moving a card retains its raw contents and all unknown note text',()=>{
  const board=parse(fixture),first=board.children[0].children[0];
  const changed={...board,children:[{...board.children[0],children:board.children[0].children.slice(1)},{...board.children[1],children:[first,...board.children[1].children]}]};
  const output=sourceBoardToMd(changed);
  assert.ok(output.includes('- [ ] First [[Link]] ^card-a\n    - [ ] nested\n    continuation'));
  assert.ok(output.indexOf('First')>output.indexOf('## Done'));
  for(const text of ['# Keep YAML comments','Preamble.','Intro stays.','Comment after cards.',settings]) assert.ok(output.includes(text));
  assert.equal((output.match(/First/g)||[]).length,1);
});
test('appending a card preserves the source footer literally',()=>{
  const board=parse(fixture),lane=board.children[0];
  const changed={...board,children:[{...lane,children:[...lane.children,{id:'new',data:{titleRaw:'Added',checkChar:' ',blockId:'new-id'}}]},board.children[1]]};
  const output=sourceBoardToMd(changed);
  assert.ok(output.includes('- [ ] Added ^new-id'));
  assert.ok(output.endsWith(settings));
  assert.ok(output.includes('Comment after cards.'));
});
test('unrelated metadata hydration never changes Markdown',()=>{
  const board=parse(fixture);
  assert.equal(sourceBoardToMd(modify(board,0,0,{metadata:{arbitrary:true},title:'Hydrated title'})),fixture);
});
test('targeted settings change preserves cards and custom YAML',()=>{
  const board=parse(fixture);
  const output=sourceBoardToMd({...board,data:{...board.data,settings:{...board.data.settings,test:true}}});
  assert.equal(output.replace('"unknown":[1,2],"test":true','"unknown":[1,2]'),fixture);
});
test('non-tail settings refusal remains intact during structural serialization',()=>{
  const raw=fixture+'\n## Related\nTail.\n',board=parse(raw);
  assert.throws(()=>sourceBoardToMd({...board,data:{...board.data,settings:{new:true}}}),/non-tail/);
  assert.equal(sourceBoardToMd(modify(board,0,0,{checkChar:'x'})),raw.replace('- [ ] First','- [x] First'));
});
test('three-way rebase keeps external settings while adding a card',()=>{
  const desired=fixture.replace('- [x] Second','- [ ] New card\n- [x] Second');
  const external=fixture.replace('"unknown":[1,2]','"unknown":[1,2],"external":true');
  const result=mergeBoardText(fixture,desired,external);
  assert.equal(result.ok,true);
  assert.equal(result.text,desired.replace('"unknown":[1,2]','"unknown":[1,2],"external":true'));
});
test('three-way rebase keeps an independent external card edit',()=>{
  const result=mergeBoardText(fixture,fixture.replace('First','Local'),fixture.replace('Third','External'));
  assert.equal(result.ok,true);assert.equal(result.text,fixture.replace('First','Local').replace('Third','External'));
});
test('overlapping external edits are refused and identical edits are a no-op',()=>{
  assert.equal(mergeBoardText(fixture,fixture.replace('First','Local'),fixture.replace('First','External')).ok,false);
  const edited=fixture.replace('First','Same');
  assert.deepEqual(mergeBoardText(fixture,edited,edited),{ok:true,text:edited,changed:false});
});
test('line diff reproduces varied inputs including empty strings and adjacent insertions',()=>{
  let seed=17;const random=()=>{seed=(seed*1664525+1013904223)>>>0;return seed;};
  for(let run=0;run<500;run++) {
    const strings=Array.from({length:2},()=>Array.from({length:random()%12},()=>['a','b','c','\n','\r',' '][random()%6]).join(''));
    assert.equal(apply(strings[0],diffText(...strings)),strings[1],JSON.stringify(strings));
  }
});
