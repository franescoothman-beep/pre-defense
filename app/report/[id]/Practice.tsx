import { useState } from 'react';
import { practiceQueue, type Attempt } from '@/lib/practice';

export function Practice({turns,demo}:{turns:Attempt[];demo:boolean}) {
  const queue=practiceQueue(turns);
  const [index,pick]=useState(0);
  const [drafts,write]=useState<Record<string,string>>({});
  const [done,mark]=useState<Record<string,boolean>>({});
  const item=queue[index];
  if(!item) return null;
  const key=item.turnId, draft=drafts[key]??'';
  return <section className="workbench practice" id="practice" aria-label="针对性练习">
    <header><h2>针对性练习</h2><span>{demo?'按回放示例选题，分数与输入无关':'优先练习本场低分题和证据缺口'}</span>
      <span role="status">已对照 {queue.filter(q=>done[q.turnId]).length} / {queue.length}</span></header>
    <nav aria-label="练习题目">{queue.map((q,i)=><button type="button" key={q.turnId} aria-pressed={i===index} onClick={()=>pick(i)}>
      {i+1} · {q.personaName} {q.score}/5 {done[q.turnId]?'✓':''}</button>)}</nav>
    <h3>{item.question}</h3>
    {item.quote && <blockquote>原文摘录　{item.quote}</blockquote>}
    <textarea aria-label="重新作答" maxLength={3000} value={draft} placeholder="先说结论，再给出依据，最后说明适用范围。"
      onChange={e=>{write({...drafts,[key]:e.target.value});mark({...done,[key]:false});}}/>
    <footer>本页临时练习，刷新后清空。不会调用模型或改变成绩。
      <button type="button" disabled={!draft.trim()||done[key]} onClick={()=>mark({...done,[key]:true})}>对照上次回答</button>
    </footer>
    {done[key] && <div className="paper-pair" aria-live="polite">
      <article><b>上次回答</b><p>{item.answer}</p></article>
      <article><b>{demo?'示例反馈':'上次反馈'} · 逐项自查</b>
        {(item.gaps.length?item.gaps:['给出可核对的材料依据了吗？','说清结论适用的条件了吗？']).map((g,i)=>
          <label key={key+i}><input type="checkbox"/> {g}</label>)}</article>
    </div>}
  </section>
}
