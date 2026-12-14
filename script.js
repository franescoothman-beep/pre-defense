/* 预演 Rehearsal · 公开说明页交互
   仅使用浏览器原生 API；所有内容在无 JS 时仍可阅读，无外部追踪、无第三方脚本。 */
(() => {
  'use strict';
  document.documentElement.classList.add('js');

  /* 1. 移动端目录 */
  const toggle = document.querySelector('.nav-toggle');
  const nav = document.getElementById('primary-nav');
  const setNav = (open) => {
    if (!toggle || !nav) return;
    nav.classList.toggle('open', open);
    toggle.setAttribute('aria-expanded', String(open));
    toggle.textContent = open ? '关闭' : '目录';
  };
  if (toggle && nav) {
    toggle.addEventListener('click', () => setNav(!nav.classList.contains('open')));
    nav.querySelectorAll('a').forEach((a) => a.addEventListener('click', () => setNav(false)));
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && nav.classList.contains('open')) { setNav(false); toggle.focus(); }
    });
    document.addEventListener('click', (e) => {
      if (nav.classList.contains('open') && !nav.contains(e.target) && e.target !== toggle) setNav(false);
    });
  }

  /* 2. 滚动出现：不支持的浏览器或减少动效偏好下直接显示 */
  const reveals = Array.from(document.querySelectorAll('.reveal'));
  const reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (reveals.length && 'IntersectionObserver' in window && !reduceMotion) {
    const io = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) { entry.target.classList.add('in-view'); io.unobserve(entry.target); }
      }
    }, { threshold: 0.06, rootMargin: '0px 0px -24px 0px' });
    reveals.forEach((el) => io.observe(el));
  } else {
    reveals.forEach((el) => el.classList.add('in-view'));
  }

  /* 3. 界面实拍切换（tablist：点击 + ← → Home End） */
  const tabs = Array.from(document.querySelectorAll('.shot-tab'));
  const shotImage = document.getElementById('shot-image');
  const shotTitle = document.getElementById('shot-title');
  const shotCaption = document.getElementById('shot-caption');
  let switchTimer = null;
  function selectShot(tab, focus) {
    if (!tab || !shotImage) return;
    tabs.forEach((t) => {
      const selected = t === tab;
      t.setAttribute('aria-selected', String(selected));
      t.tabIndex = selected ? 0 : -1;
    });
    if (focus) tab.focus();
    shotImage.classList.add('is-switching');
    if (switchTimer) window.clearTimeout(switchTimer);
    const apply = () => {
      shotImage.src = tab.dataset.src || shotImage.src;
      if (tab.dataset.alt) shotImage.alt = tab.dataset.alt;
      if (shotTitle) shotTitle.textContent = tab.dataset.title || '';
      if (shotCaption) shotCaption.textContent = tab.dataset.caption || '';
      shotImage.classList.remove('is-switching');
    };
    const preload = new Image();
    preload.onload = apply;
    preload.onerror = apply;
    preload.src = tab.dataset.src || '';
    if (preload.complete) apply();
    else switchTimer = window.setTimeout(apply, 700);
  }
  tabs.forEach((tab, i) => {
    tab.addEventListener('click', () => selectShot(tab, false));
    tab.addEventListener('keydown', (e) => {
      let next = -1;
      if (e.key === 'ArrowRight') next = (i + 1) % tabs.length;
      else if (e.key === 'ArrowLeft') next = (i - 1 + tabs.length) % tabs.length;
      else if (e.key === 'Home') next = 0;
      else if (e.key === 'End') next = tabs.length - 1;
      if (next >= 0) { e.preventDefault(); selectShot(tabs[next], true); }
    });
  });

  /* 4. 复制命令；Clipboard API 不可用时退回选区复制 */
  async function copyText(text) {
    try {
      if (navigator.clipboard && window.isSecureContext) { await navigator.clipboard.writeText(text); return true; }
    } catch (_) { /* 使用下方回退 */ }
    const helper = document.createElement('textarea');
    helper.value = text;
    helper.setAttribute('readonly', '');
    helper.style.position = 'fixed';
    helper.style.top = '-1000px';
    helper.style.opacity = '0';
    document.body.appendChild(helper);
    helper.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch (_) { ok = false; }
    helper.remove();
    return ok;
  }
  document.querySelectorAll('.copy-btn[data-copy]').forEach((btn) => {
    let timer = null;
    btn.addEventListener('click', async () => {
      const target = document.getElementById(btn.dataset.copy || '');
      if (!target) return;
      const original = btn.dataset.label || btn.textContent;
      btn.dataset.label = original;
      const ok = await copyText(target.innerText.trim());
      btn.textContent = ok ? '已复制 ✓' : '请手动复制';
      btn.classList.toggle('is-copied', ok);
      if (timer) window.clearTimeout(timer);
      timer = window.setTimeout(() => { btn.textContent = original; btn.classList.remove('is-copied'); }, 1900);
    });
  });

  /* 5. 演示视频章节跳转与当前章节高亮 */
  const video = document.getElementById('demo-video');
  const chapters = Array.from(document.querySelectorAll('.chapter'));
  if (video && chapters.length) {
    const setActive = (seconds) => {
      let current = 0;
      chapters.forEach((btn, i) => { if (seconds + 0.3 >= Number(btn.dataset.time || 0)) current = i; });
      chapters.forEach((btn, i) => {
        const active = i === current;
        btn.classList.toggle('active', active);
        if (active) btn.setAttribute('aria-current', 'true'); else btn.removeAttribute('aria-current');
      });
    };
    const seek = (btn) => {
      const target = Number(btn.dataset.time || 0);
      if (!Number.isFinite(target)) return;
      const go = () => {
        try { video.currentTime = target; } catch (_) { /* 部分浏览器在元数据前不允许 seek */ }
        setActive(target);
        const attempt = video.play();
        if (attempt && typeof attempt.catch === 'function') attempt.catch(() => {});
      };
      if (video.readyState >= 1) go(); else video.addEventListener('loadedmetadata', go, { once: true });
    };
    chapters.forEach((btn) => btn.addEventListener('click', () => seek(btn)));
    video.addEventListener('timeupdate', () => setActive(video.currentTime));
    video.addEventListener('seeked', () => setActive(video.currentTime));
    setActive(0);
  }
})();
