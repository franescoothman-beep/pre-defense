export type Attempt = {
  turnId:string; question:string; score:number|null; answer:string|null;
  quote:string; gaps?:string[]; kind:string; personaName:string;
};
export function practiceQueue(turns:Attempt[]) {
  const gaps=(t:Attempt)=>Array.isArray(t.gaps)?t.gaps.filter(Boolean):[];
  return turns.filter(t=>t.question.trim() && t.answer?.trim() && t.score!=null)
    .sort((a,b)=>Number(a.score)-Number(b.score) || gaps(b).length-gaps(a).length ||
      Number(b.kind==='followup')-Number(a.kind==='followup'))
    .slice(0,3).map(t=>({...t,gaps:gaps(t)}));
}
