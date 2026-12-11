document.querySelectorAll('nav a').forEach((a) => a.addEventListener('click', () => {
  document.body.classList.remove('nav-open');
  const btn = document.querySelector('.menu-btn');
  if (btn) btn.setAttribute('aria-expanded', 'false');
}));

// 導覽列滾動狀態、回到頂端、進場動畫
(() => {
  const bar = document.querySelector('.topbar'), top = document.querySelector('.to-top');
  const onScroll = () => { const y = window.scrollY; if (bar) bar.classList.toggle('scrolled', y > 30); if (top) top.classList.toggle('show', y > 500); };
  window.addEventListener('scroll', onScroll, { passive: true }); onScroll();
  if (top) top.addEventListener('click', () => window.scrollTo({ top: 0, behavior: 'smooth' }));
  const targets = document.querySelectorAll('.reveal-group, .section-title');
  document.querySelectorAll('.reveal-group').forEach((g) => [...g.children].forEach((c, i) => c.style.setProperty('--d', Math.min(i, 10))));
  if (!('IntersectionObserver' in window)) { targets.forEach((t) => t.classList.add('in')); return; }
  const io = new IntersectionObserver((es) => es.forEach((e) => { if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); } }), { threshold: 0.05, rootMargin: '120px 0px' });
  targets.forEach((t) => io.observe(t));
})();
