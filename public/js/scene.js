/* 2.5D 互動:分層視差場景 + 3D 傾斜卡片。無函式庫、只用 transform。 */
(function () {
  'use strict';
  var reduce = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
  // 只有「明確是純觸控」(不能 hover 且指標粗)才走觸控模式;無法判斷的環境當作有滑鼠,避免整段功能被誤關
  var touchOnly = window.matchMedia && matchMedia('(hover:none) and (pointer:coarse)').matches;
  var fine = !touchOnly;
  var clamp = function (v, a, b) { return Math.max(a, Math.min(b, v)); };

  /* ── 視差場景 ── */
  var hero = document.querySelector('.hero.has-scene');
  if (hero && !reduce) {
    var scene = hero.querySelector('.scene');
    var layers = [].slice.call(scene.querySelectorAll('.layer')).map(function (el) {
      return { el: el, depth: parseFloat(el.getAttribute('data-depth')) || 0, scroll: parseFloat(el.getAttribute('data-scroll')) || 0 };
    });
    var content = hero.querySelector('.hero-content');
    var glow = scene.querySelector('.glow');
    var target = { x: 0, y: 0 }, cur = { x: 0, y: 0 };
    var visible = true, raf = 0, t0 = performance.now(), usingPointer = false, gyro = false;

    var setTarget = function (nx, ny) { target.x = clamp(nx, -1, 1); target.y = clamp(ny, -1, 1); };
    if (fine) {
      hero.addEventListener('pointermove', function (e) {
        var r = hero.getBoundingClientRect(); usingPointer = true;
        setTarget(((e.clientX - r.left) / r.width - .5) * 2, ((e.clientY - r.top) / r.height - .5) * 2);
      });
      hero.addEventListener('pointerleave', function () { usingPointer = false; });
    } else {
      /* 手機:有陀螺儀就用傾斜手機控制;沒有(或 iOS 未授權)就緩慢自動漂移 */
      var onTilt = function (e) {
        if (e.gamma == null) return; gyro = true;
        setTarget(clamp(e.gamma / 25, -1, 1), clamp(((e.beta || 45) - 45) / 25, -1, 1));
      };
      if (window.DeviceOrientationEvent && typeof DeviceOrientationEvent.requestPermission !== 'function') {
        window.addEventListener('deviceorientation', onTilt);
      } else if (window.DeviceOrientationEvent) {
        hero.addEventListener('touchend', function once() {
          DeviceOrientationEvent.requestPermission().then(function (s) { if (s === 'granted') window.addEventListener('deviceorientation', onTilt); }).catch(function () {});
          hero.removeEventListener('touchend', once);
        }, { passive: true });
      }
      hero.addEventListener('touchmove', function (e) {
        var t = e.touches[0], r = hero.getBoundingClientRect(); usingPointer = true;
        setTarget(((t.clientX - r.left) / r.width - .5) * 2, ((t.clientY - r.top) / r.height - .5) * 2);
      }, { passive: true });
      hero.addEventListener('touchend', function () { usingPointer = false; }, { passive: true });
    }
    var AMP = fine ? 150 : 90;
    var fit = function () { var w = hero.clientWidth; AMP = (fine ? 150 : 90) * Math.min(1, w / 1200); };   // 窄螢幕等比縮小位移,避免圖層露邊
    fit(); window.addEventListener('resize', fit);
    var frame = function (now) {
      raf = 0; if (!visible) return;
      if (!usingPointer && !gyro) { var t = (now - t0) / 1000; setTarget(Math.sin(t * .35) * .55, Math.cos(t * .27) * .25); }   // 無輸入:緩慢漂移,畫面不會死板
      cur.x += (target.x - cur.x) * .075; cur.y += (target.y - cur.y) * .075;
      var sy = clamp(window.scrollY, 0, hero.offsetHeight * 1.2);
      for (var i = 0; i < layers.length; i++) {
        var L = layers[i], x = -cur.x * AMP * L.depth * 3, y = -cur.y * AMP * L.depth * 1.2 + sy * L.scroll;
        L.el.style.setProperty('--x', x.toFixed(1) + 'px'); L.el.style.setProperty('--y', y.toFixed(1) + 'px');
        L.el.style.setProperty('--s', (1 + L.depth * .12 + Math.abs(cur.x) * L.depth * .02).toFixed(4));
      }
      if (content) { content.style.setProperty('--cx', (cur.x * 10).toFixed(1) + 'px'); content.style.setProperty('--cy', (cur.y * 6 - sy * .12).toFixed(1) + 'px'); }
      if (glow) { glow.style.setProperty('--gx', (50 - cur.x * 8).toFixed(1) + '%'); glow.style.setProperty('--gy', (52 - cur.y * 6).toFixed(1) + '%'); }
      raf = requestAnimationFrame(frame);
    };
    var kick = function () { if (!raf && visible) raf = requestAnimationFrame(frame); };
    /* 離開畫面或分頁隱藏時暫停,省電 */
    if ('IntersectionObserver' in window) new IntersectionObserver(function (es) { visible = es[0].isIntersecting; kick(); }, { threshold: 0 }).observe(hero);
    document.addEventListener('visibilitychange', function () { visible = !document.hidden; kick(); });
    window.addEventListener('scroll', kick, { passive: true });
    kick();
    window.__scene = { cur: cur, target: target, layers: layers };     // 供測試讀取
  }

  /* ── 3D 傾斜卡片 ── */
  if (!reduce && fine) {
    [].forEach.call(document.querySelectorAll('.tilt'), function (el) {
      var max = parseFloat(el.getAttribute('data-tilt')) || 9, rafId = 0, ev = null;
      var apply = function () {
        rafId = 0; var r = el.getBoundingClientRect(); var px = (ev.clientX - r.left) / r.width, py = (ev.clientY - r.top) / r.height;
        el.style.setProperty('--ry', ((px - .5) * 2 * max).toFixed(2) + 'deg'); el.style.setProperty('--rx', ((.5 - py) * 2 * max).toFixed(2) + 'deg');
        el.style.setProperty('--mx', (px * 100).toFixed(1) + '%'); el.style.setProperty('--my', (py * 100).toFixed(1) + '%');
      };
      el.addEventListener('pointerenter', function () { el.classList.add('active'); });
      el.addEventListener('pointermove', function (e) { ev = e; if (!rafId) rafId = requestAnimationFrame(apply); });
      el.addEventListener('pointerleave', function () { el.classList.remove('active'); el.style.setProperty('--rx', '0deg'); el.style.setProperty('--ry', '0deg'); });
    });
  }
})();
