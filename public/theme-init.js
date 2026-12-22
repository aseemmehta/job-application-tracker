/* Pre-paint theme for the Application Tracker.
   All apps on aseemmehta.github.io share the localStorage key "theme" (light/dark).
   This app also keeps "at-theme" so its System option still works. */
(function () {
  var SHARED = 'theme';
  var PREF = 'at-theme';

  function get(key) {
    try { return localStorage.getItem(key); } catch (e) { return null; }
  }
  function systemTheme() {
    return window.matchMedia && window.matchMedia('(prefers-color-scheme:dark)').matches ? 'dark' : 'light';
  }
  function apply(value) {
    document.documentElement.dataset.theme = value === 'light' || value === 'dark' ? value : systemTheme();
  }
  function current() {
    return get(SHARED) || get(PREF) || 'system';
  }

  apply(current());

  window.addEventListener('storage', function (e) {
    if (e.key === SHARED || e.key === PREF) apply(current());
  });

  if (window.matchMedia) {
    var mq = window.matchMedia('(prefers-color-scheme:dark)');
    var onChange = function () {
      if (!get(SHARED) && (!get(PREF) || get(PREF) === 'system')) apply('system');
    };
    if (mq.addEventListener) mq.addEventListener('change', onChange);
    else if (mq.addListener) mq.addListener(onChange);
  }
})();
