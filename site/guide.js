(function () {
  var root = document.documentElement;
  var TITLES = { ru: 'STUB: инструкция', en: 'STUB: user guide' };
  function apply(l) { root.dataset.lang = l; root.lang = l; document.title = TITLES[l]; }
  var saved = null;
  try { saved = localStorage.getItem('stub-lang'); } catch (e) {}
  apply(saved || (/^ru|^uk|^be|^kk/i.test(navigator.language || '') ? 'ru' : 'en'));
  document.getElementById('lang').addEventListener('click', function () {
    var next = root.dataset.lang === 'ru' ? 'en' : 'ru';
    apply(next);
    try { localStorage.setItem('stub-lang', next); } catch (e) {}
  });

  // Table of contents: a sticky list on wide screens, a collapsible block on narrow ones.
  var toc = document.getElementById('toc');
  var wide = window.matchMedia('(min-width: 1000px)');
  function syncToc() { toc.open = wide.matches; }
  syncToc();
  if (wide.addEventListener) wide.addEventListener('change', syncToc);
  var links = {};
  toc.querySelectorAll('a').forEach(function (a) {
    links[a.getAttribute('href').slice(1)] = a;
    a.addEventListener('click', function () { if (!wide.matches) toc.open = false; });
  });
  var current = null;
  function mark(id) {
    if (current === id || !links[id]) return;
    if (current) { links[current].classList.remove('on'); links[current].removeAttribute('aria-current'); }
    current = id;
    links[id].classList.add('on');
    links[id].setAttribute('aria-current', 'true');
  }
  if ('IntersectionObserver' in window) {
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (e) { if (e.isIntersecting) mark(e.target.id); });
    }, { rootMargin: '-15% 0px -75% 0px' });
    document.querySelectorAll('section.s').forEach(function (s) { io.observe(s); });
  }
})();
