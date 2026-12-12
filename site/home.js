(function () {
  var root = document.documentElement;
  document.querySelectorAll('a[href$=".dmg"]').forEach(function (link) {
    link.addEventListener('click', function () {
      link.closest('section').querySelector('details.fine').open = true;
    });
  });
  function apply(l) { root.dataset.lang = l; root.lang = l; }
  var saved = null;
  try { saved = localStorage.getItem('stub-lang'); } catch (e) {}
  apply(saved || (/^ru|^uk|^be|^kk/i.test(navigator.language || '') ? 'ru' : 'en'));
  document.getElementById('lang').addEventListener('click', function () {
    var next = root.dataset.lang === 'ru' ? 'en' : 'ru';
    apply(next);
    try { localStorage.setItem('stub-lang', next); } catch (e) {}
  });
})();
