import { fromMarkdown } from 'mdast-util-from-markdown';
import { frontmatter } from 'micromark-extension-frontmatter';
import { frontmatterFromMarkdown } from 'mdast-util-frontmatter';
import { toString } from 'mdast-util-to-string';
import { gfmTaskListItem,gfmTaskListItemFromMarkdown } from '../parsers/extensions/taskList';
import { getNodeContentBoundary } from '../parsers/helpers/ast';
import { removeBlockId,dedentNewLines,replaceBrs } from '../parsers/helpers/parser';
import { appendLinkToCardTitle,buildHeadingLink } from '../helpers/cardLinks';

export interface MeetingSection { id:number; title:string; heading:string; start:number; end:number }
const parse=(text:string)=>fromMarkdown(text,{extensions:[frontmatter(['yaml']),gfmTaskListItem],mdastExtensions:[frontmatterFromMarkdown(['yaml']),gfmTaskListItemFromMarkdown]});
export function meetingSections(text:string):MeetingSection[] {
  const ast=parse(text),headings=ast.children.filter(node=>node.type==='heading');
  return [{id:0,title:'Вся заметка',heading:'',start:0,end:text.length},...headings.map((node,index)=>({
    id:index+1,title:toString(node),heading:toString(node),start:node.position.end.offset,
    end:headings.slice(index+1).find(next=>(next as any).depth<=(node as any).depth)?.position.start.offset??text.length,
  }))];
}
export function meetingCards(text:string,section:MeetingSection,sourcePath:string):Array<{text:string;checkChar:string}> {
  const ast=parse(text),cards:Array<{text:string;checkChar:string}>=[];
  for(const list of ast.children) {
    if(list.type!=='list'||list.position.start.offset<section.start||list.position.start.offset>=section.end) continue;
    for(const entry of list.children) {
      const task=entry as typeof entry&{checkChar?:string;checked?:boolean};
      if(task.checked===undefined||task.checked===null) continue;
      const first=entry.children[0],last=entry.children[entry.children.length-1];
      const start=first.type==='paragraph'?getNodeContentBoundary(first)?.start:first.position.start.offset;
      const end=last.type==='paragraph'?getNodeContentBoundary(last)?.end:last.position.end.offset;
      const content=removeBlockId(dedentNewLines(replaceBrs(text.slice(start,end))));
      const block=/\s+\^([a-zA-Z0-9-]+)(?:\r?\n|$)/.exec(text.slice(start,end))?.[1];
      const target=block?`[[${sourcePath.replace(/\.md$/i,'')}#^${block}]]`:buildHeadingLink(sourcePath.replace(/\.md$/i,''),section.heading);
      const linked=appendLinkToCardTitle(content,target)??content;
      if(linked.trim()) cards.push({text:linked,checkChar:task.checkChar||' '});
    }
  }
  return cards;
}
