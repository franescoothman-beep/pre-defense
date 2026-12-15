# 预演的 AI 协同与缺陷复验

国赛视频中，04:43 至 06:48 为从省赛成片裁切的真实操作录屏，重配旁白。时间取整到秒。历史日志保留当时的测试数。

## 三组开发对话

以下各段按时间顺序记录用户选择、助手回复、异常及复验。方案一、方案二指紧邻的选项，第二段和第三段分别承接上一段末尾的建议。工具输出不在对话内。

1. [跨段证据](dialogues/跨段证据.md)　长文漏检、范围收窄与补测，99816e9。
2. [同稿拦截](dialogues/同稿拦截.md)　原稿重传引起差异，转用本地回放，fb0f210。
3. [长文复核](dialogues/长文复核.md)　复核数与分母不一致，分页保存与回访，bc7145f。

以下为早期开发摘录及复验路径。

## 1　为什么按提示词生成的评委无法通过检查

**04:43–06:07**　输入时引用项目说明、进度和开发流程，要求从进度文件指定的位置继续并逐项验收。助手检查会话创建时，发现模型遵循“不输出 color”的要求，却会因缺失必填颜色字段而被拒。此外，首问关联的质疑点有块号，回传的锚点却为空。

处理时由服务端分配配色，补查原文块号。[开发记录](ai-logs/20261031-personas.md)保留了检查结果，首问块号从空变为 3。提交 `d6e7c18`。在完整仓库执行 `git show d6e7c18`，在源码目录执行 `node --import ./tests/hooks.mjs --test tests/schemas.test.ts tests/personas.test.ts`。

## 2　流式问题为什么会带上多余括号

**06:07–06:48**　限定先做提问后端，要求查看实际测试结果。助手发现，直接转发模型分片会把结构符号也发给用户。改为逐段取出问题正文后，改变单次切片长度还会暴露末尾多出的右括号。

检查字段结束状态，按不同切片长度复验。视频末段列出请求、返回与事件时间线。[开发记录](ai-logs/20261031-sse.md)另记有当时联调的其他问题。提交 `a088307`。执行 `node --import ./tests/hooks.mjs --test tests/sse-field.test.ts tests/sse.test.ts`。

## 3　失效范围为何仍能打出满分

方案评审发现，声明检查了不存在的 §999 时，定位器能报错，但聚合函数仍然赋予其 0.8 的相对权重。只剩这一条时，分子和分母的权重相消，风险等级 5 得到满分。用户要求覆盖原计划并执行。助手先用单例重现 100 与空值的差异，再把范围判定传入计分和看板。

[提交 7a97d0f](https://github.com/franescoothman-beep/pre-defense/commit/7a97d0f) 同时处理混合章节和跨版本分差。运行 `node --import ./tests/hooks.mjs --test tests/report.test.ts` 检查。后续[评测提交 75e1952](https://github.com/franescoothman-beep/pre-defense/commit/75e1952) 还保留了模型实际漏计的短引文，见[评测记录](eval/national/README.md)。

## 补充记录

### A　追问为什么显示两遍

用户提问“为什么显示两次问题？” 同一句追问出现在已答记录和当前问题卡。[排查日志](ai-logs/20261115-history-duplicate-fix.md)记录了两轮作答长度，一轮为 111 字符，另一轮为空。

助手建议按作答状态过滤。用最后一行的位置判断会丢掉已经作答但判分失败的记录。实现分别检查服务端记录和合并后的记录，并排除正在展示判分的那一轮。[提交 882e961](https://github.com/franescoothman-beep/pre-defense/commit/882e961) 修改了时间线。运行 `node --import ./tests/hooks.mjs --test tests/history-timeline.test.ts` 验证。

### B　评委席位与题面不符

用户提问“回答许教授的问题时，对话界面已经被占满了，而且这是许教授的问题吗？” 对应[排查日志](ai-logs/20261115-replay-seq-and-answer-sticky.md)中的两处故障。

助手核对席位、问题文本和目标锚点，发现重启使内存游标归零。用户确认“两个都修（推荐）”。[提交 a2a002c](https://github.com/franescoothman-beep/pre-defense/commit/a2a002c) 从已存轮次推导回放次序，并将历史记录折叠。另见[人设归属](ai-logs/20261115-persona-ownership.md)和[提交 ca85bce](https://github.com/franescoothman-beep/pre-defense/commit/ca85bce)。全量测试后，运行演示并检查第二位评委是否提出检索问题。

## 如何核对

本地可用 `git show 882e961`、`git show a2a002c`、`git show 7a97d0f` 查看差异。运行时提示词的三组实验另见 [Prompt 对照记录](prompt-eval/diff.md)。该实验比较提示词约束，开发日志记录人如何引导修改。
