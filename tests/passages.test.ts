import assert from 'node:assert/strict';
import test from 'node:test';
import {comparePassages,highlightRange} from '../lib/passages.ts';
const blocks=(...texts:string[])=>texts.map((text,idx)=>({idx,text,page:null,section:null}));
test('插入、删除不使后续段落整体错位，纯数字变化可回读',()=>{
 const rows=comparePassages(blocks('甲','乙','样本20人','丁','尾'),blocks('甲','前言','乙','样本21人','丁'));
 assert.deepEqual(rows.map(r=>[r.before?.text,r.after?.text]),[[undefined,'前言'],['样本20人','样本21人'],['尾',undefined]]);
 assert.deepEqual(highlightRange('样本21人','样本20人'),['样本2','1','人']);
});
test('重复段落、空稿、追加文字不丢失',()=>{
 assert.equal(comparePassages(blocks('甲','甲'),blocks('甲')).length,1);
 assert.equal(comparePassages([],[]).length,0);
 assert.deepEqual(highlightRange('结果。独立测评','结果。'),['结果。','独立测评','']);
});
