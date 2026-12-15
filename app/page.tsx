import Link from 'next/link';
import './home.css';

export default function Home() {
  return <main className="landing">
    <header><b>预演　/　REHEARSAL</b><Link href="/history">质询记录 ↗</Link></header>
    <section className="opening">
      <div>
        <div className="overline">答辩前的模拟质询</div>
        <h1>预演<span>。</span></h1>
        <h2>在答辩前，先把证据讲清楚。</h2>
        <p>上传论文、项目文档或简历。三位 AI 评委从方法、工程和价值出发，围绕你的材料提问。</p>
        <div className="actions"><Link href="/upload">开始预演</Link><small>PDF / DOCX　·　快速评审 3–6 轮</small></div>
      </div>
      <aside aria-label="答辩示例">
        <div className="example-head">样例批注　/　实验与结果 <span>06</span></div>
        <p>实验在 800 条评测集上进行。结果显示系统准确率 <mark>96.8%</mark>，超过了微调基线的 85%。</p>
        <div className="pencil">方法评委 · 证据核对</div>
        <h3>这 800 条数据也参与了调参，<br/>独立测试的结果是多少？</h3>
        <small>改稿提示　分开报告调优集和留出集的结果。</small>
      </aside>
    </section>
    <section className="steps">
      <div><b>01</b><h3>核对原文</h3><p>回到被引用的段落，检查评委的问题是否有依据。</p></div>
      <div><b>02</b><h3>练习回答</h3><p>选择失分题重新作答，逐项核对上次反馈。</p></div>
      <div><b>03</b><h3>对照改稿</h3><p>并排阅读两版材料，亲自判断哪些问题已经解决。</p></div>
    </section>
  </main>;
}
