# 模拟答辩评测记录

2026 年 12 月 15 日。五份虚构材料，DeepSeek Flash 担任评委，DeepSeek V4 Pro 模拟学生。以下为优化过程中保存的问答摘录。每行对象保留场次、轮次、题型、题目、回答、得分和缺口。场次编号只在各文件内有效。

| 文件 | 场次 | 已评分轮次 | 观察 |
|---|---:|---:|---|
| validated25.json | 25 | 114 | 75 道主问，39 次追问。B2 报告回退模板。长文第 8 批抽取失败，D1、D2、D5 误读时间单位。 |
| verify6.json | 6 | 30 | 沿用抽取结果，补测 B2 和五场长文，首问未再将工作日称为周。 |
| revise9.json | 13 | 39 | 8 份改稿、原样对照和 4 场补测。E0 原稿重传出现差异，A2 第 2 答缺依据仍得 4 分。 |

在此目录执行以下命令复算场次和评分轮次。

~~~sh
node -e "for(const file of ['validated25','verify6','revise9']){const rows=require('./'+file+'.json');console.log(file,new Set(rows.map(r=>r.case)).size,rows.filter(r=>Number.isFinite(r.score)).length)}"
~~~

后续离线回放拦截了 E0 的相同文件，A2 第 2 答回放得 3 分。原始评分保留。相同材料共享抽取结果，主测中 10 轮未符合指定角色。不能推断真实学生体验或新模型效果。
