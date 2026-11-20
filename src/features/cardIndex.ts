import type { AnalysisCard } from './boardAnalysis';
/** P2.7: lazy in-memory index; invalidate one board on modify/rename/delete. */
export class CardIndex {
  private rows=new Map<string,AnalysisCard[]>();
  private revisions=new Map<string,number>();
  readonly unsettledPaths=new Set<string>();
  invalidate(path:string) {this.rows.delete(path);this.revisions.set(path,(this.revisions.get(path)||0)+1);}
  clear() {this.rows.clear();this.revisions.clear();this.unsettledPaths.clear();}
  async refresh(paths:string[],load:(path:string)=>Promise<AnalysisCard[]>):Promise<AnalysisCard[]> {
    const wanted=new Set(paths);
    for(const path of this.rows.keys()) if(!wanted.has(path)) this.rows.delete(path);
    for(const path of paths) if(!this.rows.has(path)) {
      // Retry once if modify fires during read; report an unsettled source
      // instead of silently calling an incomplete index complete.
      for(let attempt=0;attempt<2;attempt++) {
        const revision=this.revisions.get(path)||0,rows=await load(path);
        if((this.revisions.get(path)||0)===revision) {this.rows.set(path,rows);this.unsettledPaths.delete(path);break;}
        this.unsettledPaths.add(path);
      }
    }
    return this.all();
  }
  all():AnalysisCard[] {return [...this.rows.values()].reduce((all,rows)=>all.concat(rows),[]);}
  search(query:string):AnalysisCard[] {
    const tokens=query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
    return this.all().filter(card=>{
      const haystack=[card.text,card.board,card.lane,...card.tags].join(' ').toLocaleLowerCase();
      return tokens.every(token=>haystack.includes(token));
    });
  }
}
