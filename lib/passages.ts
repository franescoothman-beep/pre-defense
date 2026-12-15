import type { Block } from './parse';
type Passage = Pick<Block, 'idx'|'section'|'text'|'page'>;
export type Change = { before: Passage|null; after: Passage|null };

// 相同段落作锚点，避免插入一段后全文错位。只在局部窗口内寻找下一处锚点。
export function comparePassages(a: Passage[], b: Passage[]) {
  const rows: Change[] = [];
  let i = 0, j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i].text === b[j].text) { i++; j++; continue; }
    let left = Math.min(1,a.length-i), right = Math.min(1,b.length-j);
    let best = Infinity;
    for (let x=i; x<Math.min(i+24,a.length); x++) {
      for (let y=j; y<Math.min(j+24,b.length); y++) {
        const cost = x-i + y-j;
        if (cost < best && a[x].text === b[y].text) {
          best = cost; left = x-i; right = y-j;
        }
      }
    }
    for (let k=0; k<Math.max(left,right); k++) {
      rows.push({before:k<left?a[i++]:null, after:k<right?b[j++]:null});
    }
  }
  return rows;
}

export function highlightRange(text: string, other: string) {
  const s = Array.from(text), t = Array.from(other);
  let l=0, r=0;
  while(l<s.length && s[l]===t[l]) l++;
  while(r<Math.min(s.length,t.length)-l && s[s.length-1-r]===t[t.length-1-r]) r++;
  return [s.slice(0,l),s.slice(l,s.length-r),s.slice(s.length-r)].map(x=>x.join(''));
}
