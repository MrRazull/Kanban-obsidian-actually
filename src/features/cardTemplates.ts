export interface CardTemplate { id: string; name: string; body: string }
export const DEFAULT_CARD_TEMPLATES: readonly CardTemplate[] = [
  {id:'ticket',name:'Тикет',body:'{{title}}\nСсылка: {{source}}\nСледующий шаг: '},
  {id:'bug',name:'Баг',body:'{{title}}\nОжидалось: \nПолучилось: \nШаги: '},
  {id:'meeting',name:'Встреча',body:'{{title}} · {{date}}\nКонтекст: {{source}}\n- [ ] Следующий шаг'},
  {id:'recurring',name:'Регулярка',body:'{{title}} 🔁 every week\nКонтекст: {{source}}'},
];
export function normalizeCardTemplates(value: unknown): CardTemplate[] {
  if(value===undefined||value===null) return DEFAULT_CARD_TEMPLATES.map(t=>({...t}));
  if(!Array.isArray(value)) throw new Error('Card templates must be a JSON array');
  const ids=new Set<string>();
  return value.map(raw=>{
    if(!raw||typeof raw!=='object'||typeof raw.id!=='string'||typeof raw.name!=='string'||typeof raw.body!=='string'
       ||!raw.id.trim()||!raw.name.trim()||!raw.body.trim()||ids.has(raw.id.trim())) throw new Error('Each template needs a unique id, name and body');
    ids.add(raw.id.trim());return {id:raw.id.trim(),name:raw.name.trim(),body:raw.body};
  });
}
export function renderCardTemplate(template: CardTemplate, values: {title:string;source:string;date:string}): string {
  return template.body.replace(/\{\{(title|source|date)\}\}/g,(_match,key:keyof typeof values)=>values[key]);
}
/** D39: invoked only by getNewItem, never by parse, move or edit. */
export function withCreationDate(text: string, enabled: boolean, date: () => string): string {
  if(!enabled) return text;
  const end=text.search(/\r?\n/),first=end<0?text:text.slice(0,end),rest=end<0?'':text.slice(end);
  if(/➕\s*\d{4}-\d{2}-\d{2}/u.test(first)) return text;
  const stamp=date().trim();
  return stamp?first+(first&&!/[ \t]$/.test(first)?' ':'')+stamp+rest:text;
}
