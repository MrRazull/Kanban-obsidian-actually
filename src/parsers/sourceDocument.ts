/** D61: source-preserving Markdown edits and conservative three-way rebasing.
 * Source is attached to immutable Board snapshots, never to Markdown/settings.
 */
import type { Content, List, Parent, Root } from 'mdast';
import { toString } from 'mdast-util-to-string';
import type { Board, Item, Lane } from 'src/components/types';
import { itemBinding } from '../features/taskBindingRef';
import { updateSettingsBlock } from 'src/helpers/settingsBlock';
import { getNextOfType, getNodeContentBoundary } from './helpers/ast';
import { findCaptureBlockSuffix, insertCardBlockId } from './helpers/parser';

export type BoardChangeResult =
  | { ok: true; text: string; changed: boolean }
  | { ok: false; reason: string };

type Edit = { start: number; end: number; text: string };
type CardValue = { title: string; check: string; block?: string; binding?: true };
type CardSource = { id: string; start: number; end: number; contentStart: number; contentEnd: number; value: CardValue };
type LaneValue = { title: string; max: number; complete: boolean };
type Section = {
  id: string; archive: boolean; start: number; end: number;
  headingStart: number; headingEnd: number; headingLineEnd: number;
  complete?: { start: number; end: number };
  cards: CardSource[]; value: LaneValue;
};
type Source = {
  text: string; eol: string; sections: Section[];
  cards: Map<string, CardSource>; settings: Record<string, unknown>;
  frontmatter: string; archiveTitle: string; completeText: string; insertAt: number;
};
const sourceKey = Symbol('kanban-source-document');
type SourcedBoard = Board & { [sourceKey]?: Source };
function cardValue(item: Item): CardValue {
  const data = item.data;
  if (!data.taskBinding) return { title: data.titleRaw, check: data.checkChar, block: data.blockId };
  if (!itemBinding(item)) throw new Error('Invalid Kanban task reference');
  return { title: data.titleRaw, check: '', binding: true };
}
const laneValue = (lane: Lane): LaneValue => ({ title: lane.data.title, max: lane.data.maxItems || 0, complete: !!lane.data.shouldMarkItemsComplete });
const equal = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const markerOffset = (text: string) => {
  const match = /^%% kanban:[ \t]*settings\b/m.exec(text);
  return match ? match.index : text.length;
};
function applyEdits(text: string, edits: Edit[]) {
  let result = text;
  const sorted = edits.slice().sort((a,b) => b.start-a.start || b.end-a.end);
  let boundary = text.length;
  for (const edit of sorted) {
    if (edit.start < 0 || edit.end < edit.start || edit.end > boundary) throw new Error('Overlapping source edits');
    result = result.slice(0, edit.start) + edit.text + result.slice(edit.end);
    boundary = edit.start;
  }
  return result;
}

export function attachBoardSource(board: Board, root: Root, text: string, archiveTitle: string, completeText: string): Board {
  const stop = markerOffset(text);
  const headings = root.children.map((node, index) => ({node,index})).filter(({node}) => node.type === 'heading' && node.position.start.offset < stop);
  const sections: Section[] = [];
  const cards = new Map<string, CardSource>();
  let laneIndex = 0;
  for (const {node, index} of headings) {
    const archive = index > 0 && root.children[index-1].type === 'thematicBreak' && toString(node) === archiveTitle;
    const lane = archive ? undefined : board.children[laneIndex++];
    if (!archive && !lane) throw new Error('Source lane identity mismatch');
    const list = getNextOfType(root.children, index, 'list', child => child.type !== 'heading' && !(child.type === 'paragraph' && toString(child).startsWith('%% kanban:')));
    const items = archive ? board.data.archive : lane.children;
    const listItems = (list as List)?.children || [];
    if (listItems.length !== items.length) throw new Error('Source card identity mismatch');
    const title = getNodeContentBoundary(node as Parent);
    const section: Section = {
      id: archive ? '$archive' : lane.id, archive,
      start: archive ? root.children[index-1].position.start.offset : node.position.start.offset,
      end: stop, headingStart: title?.start ?? node.position.start.offset,
      headingEnd: title?.end ?? node.position.end.offset, headingLineEnd: node.position.end.offset,
      value: archive ? {title:archiveTitle,max:0,complete:false} : laneValue(lane), cards:[],
    };
    for (let k = index+1; k < root.children.length; k++) {
      const candidate = root.children[k];
      if (candidate.type === 'heading' || candidate.position.start.offset >= stop) break;
      if (candidate.type === 'paragraph' && toString(candidate) === completeText) {
        section.complete = {start:candidate.position.start.offset,end:candidate.position.end.offset};
        break;
      }
    }
    listItems.forEach((entry, i) => {
      const first = entry.children[0], last = entry.children[entry.children.length-1];
      const firstBoundary = first.type === 'paragraph' ? getNodeContentBoundary(first as Parent) : null;
      const start = first.type === 'paragraph' ? firstBoundary?.start : first.position.start.offset;
      const end = last.type !== 'paragraph' ? last.position.end.offset :
        (first === last ? firstBoundary : getNodeContentBoundary(last as Parent))?.end;
      const contentStart = start ?? entry.position.end.offset;
      const captureAnchor = entry.position.end.line - entry.position.start.line < 2
        ? undefined
        : findCaptureBlockSuffix(text.slice(contentStart, end ?? entry.position.end.offset));
      const contentEnd = captureAnchor ? contentStart + captureAnchor.start : end ?? entry.position.end.offset;
      const card: CardSource = {id:items[i].id, start:entry.position.start.offset, end:entry.position.end.offset,
        contentStart, contentEnd, value:cardValue(items[i])};
      cards.set(card.id,card); section.cards.push(card);
    });
    sections.push(section);
  }
  sections.forEach((section, i) => section.end = sections[i+1]?.start ?? stop);
  (board as SourcedBoard)[sourceKey] = {text,eol:text.includes('\r\n')?'\r\n':'\n', sections,cards,
    settings:JSON.parse(JSON.stringify(board.data.settings)), frontmatter:JSON.stringify(board.data.frontmatter),
    archiveTitle,completeText,insertAt:stop};
  return board;
}

// Keep a position for every character after the parser's lossless projection.
// Hidden indentation/block IDs are left outside edits to a task's first line
// or an individual nested checkbox.
type Char = { value: string; start: number; end: number };
function mappedTitle(text: string, card: CardSource): Char[] {
  let chars: Char[] = [];
  for (let i=card.contentStart;i<card.contentEnd;i++) chars.push({value:text[i],start:i,end:i+1});
  const replace = (pattern: RegExp, value: string) => {
    const str=chars.map(c=>c.value).join(''); const changes: {start:number;end:number;value:Char[]}[]=[];
    let match: RegExpExecArray;
    while ((match = pattern.exec(str))) {
      const start=match.index, end=start+match[0].length;
      changes.push({start,end,value:value ? [{value,start:chars[start].start,end:chars[end-1].end}]:[]});
    }
    for (const change of changes.reverse()) chars.splice(change.start,change.end-change.start,...change.value);
  };
  replace(/<br>/g,'\n');
  replace(/^\s+|\s+$/g,'');
  // Dedenting removes indentation, preserving the original newline's span.
  let str=chars.map(c=>c.value).join('');
  const indents: RegExpExecArray[]=[];
  const indentPattern=/(?:\r\n|\n)( {4}|\t)/g;
  let indent: RegExpExecArray;
  while((indent=indentPattern.exec(str))) indents.push(indent);
  for(const match of indents.reverse()) {
    const start=match.index+match[0].length-match[1].length;
    chars.splice(start,match[1].length);
  }
  replace(/\r\n/g,'\n');
  str=chars.map(c=>c.value).join('');
  const firstEnd=str.indexOf('\n');
  const firstLine=firstEnd<0?str:str.slice(0,firstEnd);
  // Some Markdown parsers leave the checkbox itself in the content span when
  // an otherwise empty task has no text after it. Treat that marker as syntax,
  // just as the task-list extension does for non-empty task titles.
  if(card.value.title==='' && /^\[[^\]]\][ \t]*$/.test(str)) chars.splice(0,chars.length);
  const escapedBlock=card.value.block?.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
  const block=escapedBlock
    ? new RegExp(`[ \\t]*\\^${escapedBlock}[ \\t]*$`).exec(firstLine)
    : /[ \t]+\^[a-zA-Z0-9-]+[ \t]*$/.exec(firstLine);
  if(block) chars.splice(block.index,block[0].length);
  return chars;
}

function textEdit(before: string, after: string, offset=0): Edit | null {
  if(before===after) return null;
  let start=0,end=before.length,afterEnd=after.length;
  while(start<end && start<afterEnd && before[start]===after[start]) start++;
  while(end>start && afterEnd>start && before[end-1]===after[afterEnd-1]) {end--;afterEnd--;}
  return {start:offset+start,end:offset+end,text:after.slice(start,afterEnd)};
}

const bulletPattern = /^(?:[-+*]|\d+[.)])/;

function renderCard(source: Source, item: Item, bullet = '-') {
  const old=source.cards.get(item.id);
  const value=cardValue(item);
  if (old && old.value.binding !== value.binding) {
    throw new Error('Cannot change a task reference into a checkbox or vice versa');
  }
  if (value.binding) {
    if (!old) return bullet + ' ' + value.title;
    const raw = source.text.slice(old.start, old.end);
    // Keep authored whitespace. A different bullet type would split the list
    // and make the next card disappear from a lane after a move.
    const previous = bulletPattern.exec(raw)?.[0];
    const prefix = previous?.slice(-1) === bullet.slice(-1) ? previous : bullet;
    return raw.replace(bulletPattern, prefix).replace(old.value.title, () => value.title);
  }
  if(!old) {
    const markdown = item.data.titleRaw.trim().replace(/\r?\n/g, source.eol + '    ');
    return `- [${item.data.checkChar}] ${insertCardBlockId(markdown, item.data.blockId, source.eol, '    ')}`;
  }
  const raw=source.text.slice(old.start,old.end);
  if(equal(old.value,value)) return raw;
  const edits: Edit[]=[];
  const captureAnchor = findCaptureBlockSuffix(raw);
  if(old.value.check!==value.check) {
    const check=/^(?:[ \t]*)(?:[-+*]|\d+[.)])[ \t]+\[([^\]]?)\]/.exec(raw);
    if(!check) throw new Error('Unsupported task marker');
    const offset=old.start+check[0].lastIndexOf('[')+1;
    edits.push({start:offset,end:offset+check[1].length,text:value.check});
  }
  if(old.value.title!==value.title) {
    const chars=mappedTitle(source.text,old), projected=chars.map(c=>c.value).join('');
    if(projected!==old.value.title) throw new Error('Cannot safely map the edited card to its source');
    // Independent lines/checks stay independent even in a multiline card.
    const oldLines=projected.split('\n'),newLines=value.title.split('\n');
    const changes: Edit[]=[];
    let blockEditHandled=false;
    if(oldLines.length===newLines.length) {
      let offset=0;
      oldLines.forEach((line,i)=>{const edit=textEdit(line,newLines[i],offset);if(edit) changes.push(edit);offset+=line.length+1;});
    } else changes.push(...diffText(projected,value.title));
    for(const edit of changes) {
      const nextChar=chars[edit.start];
      const previousChar=chars[edit.start-1];
      let start=nextChar?.start ?? previousChar?.end ?? old.contentStart;
      if(edit.start===edit.end && previousChar && previousChar.value!=='\n' && nextChar?.value==='\n') {
        // Insertions at the logical end of the first line belong before hidden
        // block-ID bytes, which sit between the last title character and LF.
        start=previousChar.end;
      }
      let end=edit.end>edit.start ? chars[edit.end-1].end : start;
      const continuation=/\r?\n([ \t]+)/.exec(raw)?.[1] || '    ';
      let inserted=edit.text.replace(/\r?\n/g,source.eol+continuation);
      const topEnd=source.text.indexOf('\n',old.start);
      const top=source.text.slice(old.start,topEnd<0?old.end:topEnd).replace(/\r$/,'');
      const block=/[ \t]+\^[a-zA-Z0-9-]+[ \t]*$/.exec(top);
      const taskMarker=/^(?:[ \t]*)(?:[-+*]|\d+[.)])[ \t]+\[[^\]]?\]/.exec(top);
      const desiredBlock=value.block ? (value.block===old.value.block && block ? block[0] : ` ^${value.block}`) : '';
      const blockStart=block ? old.start+block.index : -1;
      const blockEnd=block ? blockStart+block[0].length : -1;
      const emptyTitleInsertion=projected==='' && old.value.block && edit.start===0 && edit.end===0 && block;
      const emptyTaskTitleInsertion=projected==='' && edit.start===0 && edit.end===0 &&
        !old.value.block && taskMarker && /^\[[^\]]\][ \t]*$/.test(source.text.slice(old.contentStart,old.contentEnd));
      const firstLineExpanded=block && edit.text.includes('\n') && previousChar && previousChar.value!=='\n' &&
        nextChar?.value==='\n' && start<=blockStart && blockEnd<=nextChar.start;

      if(emptyTitleInsertion) {
        start=blockStart;
        end=blockEnd;
        inserted=` ${inserted}`;
        const newline=inserted.indexOf(source.eol);
        inserted=newline<0?inserted+desiredBlock:inserted.slice(0,newline)+desiredBlock+inserted.slice(newline);
        blockEditHandled=true;
      } else if(emptyTaskTitleInsertion) {
        // The source span for an empty task can include its checkbox marker.
        // Insert after the marker and restore the usual title separator.
        start=old.start+taskMarker[0].length;
        end=start;
        inserted=` ${inserted}`;
      } else if(firstLineExpanded) {
        start=blockStart;
        end=blockEnd;
        const newline=inserted.indexOf(source.eol);
        inserted=newline<0?inserted+desiredBlock:inserted.slice(0,newline)+desiredBlock+inserted.slice(newline);
        blockEditHandled=true;
      } else if(block && start<=blockStart && end>blockStart) {
        // A wider edit already consumes the hidden block bytes; keep or update
        // the marker at the first line of the replacement.
        const newline=inserted.indexOf(source.eol);
        inserted=newline<0?inserted+desiredBlock:inserted.slice(0,newline)+desiredBlock+inserted.slice(newline);
        blockEditHandled=true;
      }
      edits.push({start,end,text:inserted});
    }
    if(old.value.block!==value.block && !blockEditHandled && !captureAnchor) {
      const lineEnd=raw.search(/\r?\n/), top=lineEnd<0?raw:raw.slice(0,lineEnd);
      const block=/[ \t]+\^[a-zA-Z0-9-]+[ \t]*$/.exec(top);
      const at=old.start+(block?.index ?? top.length);
      edits.push({start:at,end:old.start+top.length,text:value.block?' ^'+value.block:''});
    }
  }
  if(old.value.block!==value.block && old.value.title===value.title && !captureAnchor) {
    const lineEnd=raw.search(/\r?\n/), top=lineEnd<0?raw:raw.slice(0,lineEnd);
    const block=/[ \t]+\^[a-zA-Z0-9-]+[ \t]*$/.exec(top);
    const at=old.start+(block?.index ?? top.length);
    edits.push({start:at,end:old.start+top.length,text:value.block?' ^'+value.block:''});
  }
  if (captureAnchor && old.value.block !== value.block) {
    const suffix = raw.slice(captureAnchor.start);
    edits.push({
      start: old.start + captureAnchor.start,
      end: old.end,
      text: value.block ? suffix.replace('^' + captureAnchor.blockId, '^' + value.block) : '',
    });
  }
  return applyEdits(raw,edits.map(e=>({...e,start:e.start-old.start,end:e.end-old.start})));
}

function renderSection(source: Source, section: Section, lane: Lane | undefined, items: Item[]) {
  const edits: Edit[]=[];
  if(lane) {
    const value=laneValue(lane);
    if(value.title!==section.value.title || value.max!==section.value.max) edits.push({start:section.headingStart,end:section.headingEnd,
      text:value.title.trim().replace(/\r?\n/g,'<br>')+(value.max?` (${value.max})`:'')});
    if(value.complete!==section.value.complete) {
      if(section.complete) edits.push({...section.complete,text:value.complete?source.completeText:''});
      else if(value.complete) edits.push({start:section.headingLineEnd,end:section.headingLineEnd,text:source.eol+source.eol+`**${source.completeText}**`});
    }
  }
  const last = section.cards[section.cards.length - 1];
  const bullet = last && bulletPattern.exec(source.text.slice(last.start, last.end))?.[0];
  // Removing just the mdast span leaves its indentation and line ending
  // behind. Remove only the newlines introduced by renderSection's append,
  // and do not shift unrelated cards into the vacated source positions.
  let slots = section.cards;
  if (items.length < slots.length && slots.some(card => card.value.binding)) {
    const ids = new Set(items.map(item => item.id));
    const remaining = slots.filter(card => !card.value.binding || ids.has(card.id));
    if (remaining.length === items.length) {
      const anchor = section.complete?.end ?? section.headingLineEnd;
      for (const card of slots) {
        if (!card.value.binding || ids.has(card.id)) continue;
        const lf = source.text.lastIndexOf('\n', card.start - 1);
        let start = card.start;
        if (lf >= anchor && /^[ \t]*$/.test(source.text.slice(lf + 1, card.start))) {
          start = source.text[lf - 1] === '\r' ? lf - 1 : lf;
          if (!remaining.length && card === slots[0] &&
              /^\r?\n\r?\n[ \t]*$/.test(source.text.slice(anchor, card.start))) {
            start = anchor;
          }
        }
        edits.push({start, end: card.end, text: ''});
      }
      slots = remaining;
    }
  }
  slots.forEach((card,i)=>{
    const text=items[i]?renderCard(source,items[i],bullet):'';
    if(text!==source.text.slice(card.start,card.end)) edits.push({start:card.start,end:card.end,text});
  });
  if(items.length>section.cards.length) {
    // mdast starts the item at the bullet, excluding the line's indentation.
    const leading = last ? source.text.slice(source.text.lastIndexOf('\n', last.start - 1) + 1, last.start) : '';
    const indent = /^[ \t]*$/.test(leading) ? leading : '';
    const extra=items.slice(section.cards.length).map(item=>indent+renderCard(source,item,bullet)).join(source.eol);
    const at=last?.end ?? section.complete?.end ?? section.headingLineEnd;
    // A paragraph immediately after an empty lane's heading would otherwise
    // be parsed as a lazy continuation of the new list item.
    const separate = !last && itemBinding(items[items.length - 1]) &&
      /^\r?\n[^\r\n]/.test(source.text.slice(at, at + 3));
    edits.push({start:at,end:at,text:source.eol+(last?'':source.eol)+extra+(separate?source.eol:'')});
  }
  const raw=source.text.slice(section.start,section.end);
  return applyEdits(raw,edits.map(e=>({...e,start:e.start-section.start,end:e.end-section.start})));
}

/** A view can show the authored block only while the parsed source matches the file. */
export function readBoardCardMarkdown(board: Board, item: Item, markdown: string): string | null {
  const source = (board as SourcedBoard)[sourceKey];
  const card = source?.cards.get(item.id);
  if (!source || !card || source.text !== markdown || !equal(card.value, cardValue(item))) return null;
  return source.text.slice(card.start, card.end);
}

/** null means a synthetic/new board has no source and needs the canonical writer. */
export function sourceBoardToMd(board: Board): string | null {
  const source=(board as SourcedBoard)[sourceKey];
  if(!source) return null;
  if(JSON.stringify(board.data.frontmatter)!==source.frontmatter) throw new Error('Structural writes cannot replace frontmatter; use a targeted property edit');
  const byId=new Map(source.sections.map(section=>[section.id,section]));
  const rendered=board.children.map(lane=>{
    const old=byId.get(lane.id);
    return old?renderSection(source,old,lane,lane.children):
      `## ${lane.data.title.trim().replace(/\r?\n/g,'<br>')}${lane.data.maxItems?` (${lane.data.maxItems})`:''}${source.eol}${source.eol}`+
      (lane.data.shouldMarkItemsComplete?`**${source.completeText}**${source.eol}${source.eol}`:'')+
      lane.children.map(item=>renderCard(source,item)).join(source.eol)+source.eol+source.eol;
  });
  const archive=byId.get('$archive');
  if(archive) rendered.push(renderSection(source,archive,undefined,board.data.archive));
  else if(board.data.archive.length) rendered.push(`***${source.eol}${source.eol}## ${source.archiveTitle}${source.eol}${source.eol}`+
    board.data.archive.map(item=>renderCard(source,item)).join(source.eol)+source.eol+source.eol);
  const prefixEnd=source.sections[0]?.start ?? source.insertAt;
  // Preserve non-model text from deleted lanes (comments, prose, code blocks).
  const kept=new Set(board.children.map(lane=>lane.id));
  const orphaned=source.sections.filter(section=>!section.archive&&!kept.has(section.id)).map(section=>{
    const cuts: Edit[]=[{start:section.start,end:section.headingLineEnd,text:''},...section.cards.map(card=>({start:card.start,end:card.end,text:''}))];
    if(section.complete) cuts.push({...section.complete,text:''});
    return applyEdits(source.text.slice(section.start,section.end),cuts.map(e=>({...e,start:e.start-section.start,end:e.end-section.start})));
  }).join('');
  const body=rendered.reduce((text,section)=>text+(text&&!text.endsWith('\n')?source.eol+source.eol:'')+section,'');
  let text=source.text.slice(0,prefixEnd)+body+orphaned+source.text.slice(source.insertAt);
  if(!equal(source.settings,board.data.settings)) {
    const patch: Record<string,unknown>={};
    const settings=board.data.settings as Record<string,unknown>;
    for(const key of new Set([...Object.keys(source.settings),...Object.keys(settings)])) {
      if(!equal(source.settings[key],settings[key])) patch[key]=settings[key];
    }
    const updated=updateSettingsBlock(text,patch);
    if(updated===null) throw new Error('Cannot safely update a non-tail or invalid settings block');
    text=updated;
  }
  return text;
}

/** Line-based Myers diff, refined to character spans. Bounded on large rewrites. */
export function diffText(before: string, after: string): Edit[] {
  if(before===after) return [];
  const a=before.match(/[^\n]*\n|[^\n]+$/g)||[], b=after.match(/[^\n]*\n|[^\n]+$/g)||[];
  const trace: Map<number,number>[]=[], frontier=new Map<number,number>([[1,0]]);
  let end=-1,work=0;
  search: for(let d=0;d<=a.length+b.length;d++) {
    trace.push(new Map(frontier));
    for(let k=-d;k<=d;k+=2) {
      if(++work>200000) return [textEdit(before,after)];
      let x=k===-d||(k!==d&&(frontier.get(k-1)??-1)<(frontier.get(k+1)??-1))?(frontier.get(k+1)??0):(frontier.get(k-1)??0)+1;
      let y=x-k;
      while(x<a.length&&y<b.length&&a[x]===b[y]) {x++;y++;}
      frontier.set(k,x);
      if(x>=a.length&&y>=b.length) {end=d;break search;}
    }
  }
  const operations: {type:'same'|'add'|'remove';text:string}[]=[];
  let x=a.length,y=b.length;
  for(let d=end;d>=0;d--) {
    const v=trace[d],k=x-y;
    const previous=k===-d||(k!==d&&(v.get(k-1)??-1)<(v.get(k+1)??-1))?k+1:k-1;
    const px=v.get(previous)??0,py=px-previous;
    while(x>px&&y>py) {operations.push({type:'same',text:a[x-1]});x--;y--;}
    if(d===0) break;
    if(x===px) {operations.push({type:'add',text:b[y-1]});y--;}
    else {operations.push({type:'remove',text:a[x-1]});x--;}
  }
  operations.reverse();
  const edits: Edit[]=[]; let offset=0,removed='',added='',start=0;
  const flush=()=>{const edit=textEdit(removed,added,start);if(edit) edits.push(edit);removed='';added='';};
  for(const operation of operations) {
    if(operation.type==='same') {flush();offset+=operation.text.length;start=offset;}
    else if(operation.type==='remove') {removed+=operation.text;offset+=operation.text.length;}
    else added+=operation.text;
  }
  flush();return edits;
}

/** Merge only intentional changes, retaining independent external edits. */
export function mergeBoardText(base: string, desired: string, current: string): BoardChangeResult {
  if(base===desired) return {ok:true,text:current,changed:false};
  if(base===current) return {ok:true,text:desired,changed:desired!==current};
  const local=diffText(base,desired), external=diffText(base,current), edits: Edit[]=[];
  for(const edit of local) {
    let shift=0,satisfied=false;
    for(const other of external) {
      if(edit.start===other.start&&edit.end===other.end&&edit.text===other.text) {satisfied=true;break;}
      const overlaps=edit.start<other.end&&other.start<edit.end ||
        (edit.start===edit.end&&edit.start>=other.start&&edit.start<=other.end) ||
        (other.start===other.end&&other.start>=edit.start&&other.start<=edit.end);
      if(overlaps) return {ok:false,reason:'The same Markdown was changed externally; reload the board and retry.'};
      if(other.end<=edit.start) shift+=other.text.length-(other.end-other.start);
    }
    if(!satisfied) edits.push({...edit,start:edit.start+shift,end:edit.end+shift});
  }
  const text=applyEdits(current,edits);
  return {ok:true,text,changed:text!==current};
}
