import type { Board, Item } from '../components/types';
import { getCardDueDateISO, isOverdue } from '../components/Lane/laneVisibility';
import { getCheckCharKind, collectDoneSymbols, collectCancelledSymbols } from '../helpers/taskStatus';
import { splitLinkTarget, isResolvableNoteTarget } from '../helpers/linkTargets';

export interface AnalysisCard {
  id: string; blockId?: string; checkChar?: string; board: string; lane: string; title: string; text: string;
  date: string | null; status: 'open'|'done'|'cancelled'; tags: string[]; links: string[];
}
export function cardInternalLinks(text: string): string[] {
  const result:string[]=[];let match:RegExpExecArray;
  const wiki=/!?\[\[([^\]|]+)(?:\|[^\]]*)?\]\]/g;
  while((match=wiki.exec(text))) result.push(match[1]);
  const md=/!?\[[^\]]*\]\(([^\s)]+)(?:[ \t]+"[^"]*")?\)/g;
  while((match=md.exec(text))) {
    const parsed=splitLinkTarget(match[1]);
    if(isResolvableNoteTarget(parsed)) result.push(match[1]);
  }
  return result;
}
/** Resolve cached and freshly read boards against a single Tasks configuration. */
export function withCurrentStatuses(cards: AnalysisCard[], settings?: Parameters<typeof collectDoneSymbols>[0]): AnalysisCard[] {
  const done = collectDoneSymbols(settings);
  const cancelled = collectCancelledSymbols(settings);
  return cards.map(card => {
    const status = getCheckCharKind(card.checkChar, done, cancelled);
    return status === card.status ? card : { ...card, status };
  });
}
export function analysisCards(board: Board, path=board.id, taskSettings?: Parameters<typeof collectDoneSymbols>[0]): AnalysisCard[] {
  const done=collectDoneSymbols(taskSettings),cancelled=collectCancelledSymbols(taskSettings);
  return board.children.reduce<AnalysisCard[]>((all,lane)=>all.concat(lane.children.map(item=>({
    id:item.id,checkChar:item.data.checkChar,blockId:item.data.blockId,board:path,lane:lane.data.title,
    title:item.data.titleRaw.split(/\r?\n/,1)[0],text:item.data.titleRaw,
    date:getCardDueDateISO(item.data.titleRaw,item.data.metadata?.date?.format('YYYY-MM-DD')),
    status:getCheckCharKind(item.data.checkChar,done,cancelled),tags:item.data.metadata?.tags||[],links:cardInternalLinks(item.data.titleRaw),
  }))),[]);
}
export type BoardIssue = { card: AnalysisCard; kind:'without-date'|'overdue'|'long-overdue'|'duplicate'|'broken-link'|'without-link'; detail?:string };
export function inspectBoard(cards: AnalysisCard[], today: string, threshold=30, resolves?: (target:string,source:string)=>boolean): BoardIssue[] {
  const issues:BoardIssue[]=[],counts=new Map<string,number>();
  const key=(card:AnalysisCard)=>card.text.trim().replace(/\s+/g,' ').toLocaleLowerCase();
  cards.forEach(card=>counts.set(key(card),(counts.get(key(card))||0)+1));
  for(const card of cards) {
    if(!card.date) issues.push({card,kind:'without-date'});
    if(card.status==='open'&&isOverdue(card.date,today)) issues.push({card,kind:'overdue'});
    if(card.status==='open'&&isOverdue(card.date,today,Math.max(0,threshold))) issues.push({card,kind:'long-overdue'});
    if(counts.get(key(card))>1) issues.push({card,kind:'duplicate'});
    if(!card.links.length) issues.push({card,kind:'without-link'});
    if(resolves) for(const target of card.links) if(!resolves(target,card.board)) issues.push({card,kind:'broken-link',detail:target});
  }
  return issues;
}
const escape=(text:string)=>text.replace(/\|/g,'\\|').replace(/\r?\n/g,' ');
export function cardLink(card: AnalysisCard) { return `[[${card.board.replace(/\.md$/i,'')}${card.blockId?'#^'+card.blockId:''}|${escape(card.title||'(пустая карточка)')}]]`; }
export function boardInspectionMarkdown(cards:AnalysisCard[],issues:BoardIssue[],at:string) {
  const labels:Record<BoardIssue['kind'],string>={'without-date':'Без даты','overdue':'Просрочено','long-overdue':'Давно просрочено','duplicate':'Дубли','broken-link':'Битые ссылки','without-link':'Без ссылки'};
  return `# Проверка доски\n\nДата: ${at}. Проверено карточек: ${cards.length}. Доска не изменялась.\n\n`+
    Object.entries(labels).map(([kind,label])=>{
      const rows=issues.filter(issue=>issue.kind===kind);
      return `## ${label} (${rows.length})\n\n`+(rows.length?rows.map(issue=>`- ${cardLink(issue.card)} · ${escape(issue.card.lane)}${issue.detail?' · '+escape(issue.detail):''}`).join('\n'):'Нет.')+'\n';
    }).join('\n');
}
export function doneAgeCandidates(board:Board,today:string,days:number,isDone:(check:string)=>boolean) {
  const selected:Item[]=[],unknown:Item[]=[];
  for(const lane of board.children) for(const item of lane.children) {
    if(!isDone(item.data.checkChar)) continue;
    const date=/✅\s*(\d{4}-\d{2}-\d{2})/u.exec(item.data.titleRaw.split(/\r?\n/,1)[0])?.[1];
    if(!date||!getCardDueDateISO('📅 '+date)) unknown.push(item);
    else if((Date.parse(today+'T00:00:00Z')-Date.parse(date+'T00:00:00Z'))/86400000>=days) selected.push(item);
  }
  return {selected,unknown};
}
export function urgentDashboard(cards:AnalysisCard[],today:string,weekEnd:string) {
  const open=cards.filter(card=>card.status==='open');
  const groups:[string,AnalysisCard[]][]=[['Просрочено',open.filter(c=>c.date&&c.date<today)],['Сегодня',open.filter(c=>c.date===today)],['Ближайшие 7 дней',open.filter(c=>c.date&&c.date>today&&c.date<=weekEnd)]];
  return `# Что горит\n\nСрез: ${today}. Досок: ${new Set(cards.map(c=>c.board)).size}; карточек в колонках: ${cards.length}; архив исключён.\n\n`+
    groups.map(([title,rows])=>`## ${title} (${rows.length})\n\n`+(rows.length?rows.map(card=>`- ${cardLink(card)} · ${escape(card.lane)} · ${card.date}`).join('\n'):'Нет.')+'\n').join('\n');
}
