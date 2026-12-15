import test from 'node:test';
import assert from 'node:assert/strict';
import {practiceQueue} from '../lib/practice.ts';
test('练习优先低分，同分先看缺口，未评分与空答不充当薄弱项，原记录顺序不变',()=>{
 const rows=[null,4,1,0,1,5].map((score,i)=>({question:'问题',answer:i===3?' ':'回答',score,
 turnId:String(i),quote:'依据',kind:'question',personaName:'评委',gaps:i===4?['缺少分母']:[]}));
 assert.deepEqual(practiceQueue(rows).map(t=>t.turnId),['4','2','1']);
 assert.equal(rows[0].score,null);
 assert.deepEqual(practiceQueue([]),[]);
});
