/** P2.14: delegate the modal to Tasks; retain the rest of the Kanban card. */
export interface EditableTaskCard {
  titleRaw: string;
  checkChar: string;
  blockId?: string;
}
export interface TasksEditorAPI {
  editTaskLineModal?: (taskLine: string, context?: { sourcePath: string }) => Promise<string | undefined | null>;
}
export type TaskEditResult =
  | { action: 'unavailable' | 'refuse'; reason: string }
  | { action: 'noop' }
  | { action: 'change'; titleRaw: string; checkChar: string };

export async function editTaskFirstLine(
  api: TasksEditorAPI | undefined, card: EditableTaskCard, sourcePath?: string
): Promise<TaskEditResult> {
  if(typeof api?.editTaskLineModal!=='function') return {action:'unavailable',reason:'Tasks API editTaskLineModal is unavailable.'};
  const end=card.titleRaw.search(/\r?\n/);
  const first=end<0?card.titleRaw:card.titleRaw.slice(0,end);
  const continuation=end<0?'':card.titleRaw.slice(end);
  // Identity belongs to the Kanban item, outside the editable task description.
  const original=`- [${card.checkChar}] ${first}`;
  let edited: string | null | undefined;
  try {
    edited = sourcePath
      ? await api.editTaskLineModal(original, { sourcePath })
      : await api.editTaskLineModal(original);
  }
  catch {return {action:'refuse',reason:'Tasks could not edit this task; the board was not changed.'};}
  if(edited==null || edited==='' || edited===original) return {action:'noop'};
  if(typeof edited!=='string'||/[\r\n]/.test(edited)) return {action:'refuse',reason:'Tasks returned more than one task line.'};
  const match=/^- \[([^\]\r\n])\][ \t]*(.*)$/.exec(edited);
  if(!match) return {action:'refuse',reason:'Tasks returned an invalid task line.'};
  let title=match[2];
  const block=/[ \t]+\^([a-zA-Z0-9-]+)$/.exec(title);
  if(block&&card.blockId&&block[1]!==card.blockId)return {action:'refuse',reason:'Tasks changed the card block ID; the board was not changed.'};
  if(block&&!card.blockId)return {action:'refuse',reason:'Tasks added a block ID; the board was not changed.'};
  if(block) title=title.slice(0,block.index);
  const links=(line:string)=>(line.match(/!?\[\[[^\]]+\]\]|!?\[[^\]]*\]\([^)]*\)/g)||[]);
  if(JSON.stringify(links(first))!==JSON.stringify(links(title)))return {action:'refuse',reason:'Tasks changed a link; the board was not changed.'};
  const titleRaw=title+continuation;
  return titleRaw===card.titleRaw&&match[1]===card.checkChar?{action:'noop'}:{action:'change',titleRaw,checkChar:match[1]};
}
