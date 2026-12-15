import { useState } from 'react';
import { highlightRange, type Change } from '@/lib/passages';

export function Compare({rows}:{rows:Change[]}) {
  const [index,setIndex]=useState(0);
  const change=rows[index] ?? rows[0];
  return <section className="workbench" id="comparison" aria-label="改稿证据对照">
    <header><h2>改稿证据对照</h2><span>{rows.length} 处变化</span>
      {change && <select aria-label="选择变化段落" value={index} onChange={e=>setIndex(Number(e.target.value))}>
        {rows.map(({before,after},i)=><option key={i} value={i}>{i+1} · {(after??before)?.section || '正文'} · 段 {(after??before)?.idx}</option>)}
      </select>}
    </header>
    {change ? <>
      <div className="paper-pair">{[change.before,change.after].map((part,i)=>{
        const [head,edit,tail]=highlightRange(part?.text??'',(i?change.before:change.after)?.text??'');
        return <article key={i}><b>{i?'改稿':'原稿'} {part && ' · 段 '+part.idx}{part?.page!=null && ' · 第 '+part.page+' 页'}</b>
          <p>{part?<>{head}<mark>{edit}</mark>{tail}</>:'此处没有对应段落'}</p></article>;
      })}</div>
      <footer>按相邻段落对齐，高亮首尾相同文字之间的改动。大幅重排时请核对上下文。
        <a href="#delta">去复核 ↓</a></footer>
    </>:<p>两份材料的已解析段落文字相同。</p>}
  </section>
}
