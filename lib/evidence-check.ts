// 仅检查声称已经完成的定量对照。计划、建议和假设不据此扣分。
export function checkExperiment(answer: string, source: string, grade: { score: number; gaps: string[] }) {
  const normalized = source.toLowerCase().replace(/\s/g, '');
  const sentences = answer.split(/[。！？\n]/);
  for (const [i, sentence] of sentences.entries()) {
    if (!/(?:对比|比较|测试|测量|评估|验证)(?:过|了)/.test(sentence)) continue;
    const claim = sentence + (sentences[i + 1] ?? '');
    if (/没有|未曾|并未|计划|建议|如果|假设|拟用|例如|可以|尚未|未做|未进行/.test(claim)) continue;
    if (!/\d\s*[%％]/.test(claim)) continue;
    const terms = sentence.split(/(?:对比|比较|测试|测量|评估|验证)(?:过|了)/).at(-1)
      ?.match(/\b[A-Z][A-Za-z0-9_-]{2,}\b/g) ?? [];
    const missing = terms.find(t => !normalized.includes(t.toLowerCase()));
    if (!missing) continue;
    const gap = '材料中未找到 ' + missing.slice(0, 24) + ' 对照实验的依据，请补充实验记录并核对指标定义。';
    return { score: Math.min(3, grade.score), gaps: [gap, ...grade.gaps].slice(0, 4) };
  }
  return grade;
}

// 排他性的类别数必须能回查。缺证时只替换该句，不猜测实际类别数。
export function checkCategories(text: string, source: string) {
  const compact = source.replace(/\s/g, '').replaceAll('两', '二');
  return text.replace(/[^。！？\n]+[。！？]?/gu, sentence => {
    const match = sentence.replace(/\s/g, '').match(/(?:只|仅)(?:包含|含有|含|有|覆盖|包括)([一二两三四五六七八九十]|\d+)类([\u4e00-\u9fff]{2,8})/);
    if (!match) return sentence;
    const count = match[1].replace('两', '二');
    const number = Number(count) || '零一二三四五六七八九十'.indexOf(count);
    const noun = match[2].match(/^(查询|请求|样本|问题|输入|数据|任务|场景|用户|记录|实验|指标)/)?.[1];
    if (!noun || /[？?]|假设|如果|若仅|若只|建议/.test(sentence)) return sentence;
    const labels = [String(number), '零一二三四五六七八九十'[number]];
    if (labels.some(n => n && compact.includes(n + '类' + noun))) return sentence;
    return '请对照原文逐项列出' + noun + '类别及各自的样本数，再判断覆盖范围。';
  });
}
