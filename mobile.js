/* Codeforces Companion - the phone shell.
   Two jobs only: give the bottom bar an icon and a short label, and start each tab at the top.
   Every screen, list and action is still app.js; nothing here touches the data. */
(function () {
  'use strict';

  var ICONS = {
    dashboard: '<path d="M3 10.7 12 3.2l9 7.5V21h-6v-6H9v6H3z"/>',
    todo: '<path d="M4 6.5h16M4 12h16M4 17.5h10"/>',
    solved: '<path d="M20 6.5 9.2 17.3 4 12.1"/>',
    followed: '<path d="M16 21v-1.8a4 4 0 0 0-4-4H6.5a4 4 0 0 0-4 4V21"/><circle cx="9.2" cy="7.5" r="3.7"/><path d="M21.5 21v-1.8a4 4 0 0 0-3-3.8"/>',
    notes: '<path d="M18.5 8.5a6.5 6.5 0 1 0-13 0c0 7-2.5 8.8-2.5 8.8h18s-2.5-1.8-2.5-8.8"/><path d="M13.9 21a2.2 2.2 0 0 1-3.8 0"/>'
  };
  var LABELS = { dashboard: 'Home', todo: 'TODO', solved: 'Solved', followed: 'Followed', notes: 'Alerts' };

  function decorate() {
    var bar = document.getElementById('nav');
    if (!bar) return;
    Array.prototype.forEach.call(bar.querySelectorAll('a[data-nav]'), function (a) {
      if (a.dataset.mobile === '1') return;
      var key = a.dataset.nav;
      var icon = ICONS[key] || ICONS.dashboard;
      var label = LABELS[key] || (a.textContent || '').trim();
      var badge = a.querySelector('b.n');
      if (badge) badge.parentNode.removeChild(badge);
      a.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true">' + icon + '</svg><span class="nl"></span>';
      var nl = a.querySelector('.nl');
      nl.appendChild(document.createTextNode(label));
      if (badge) nl.appendChild(badge);
      a.dataset.mobile = '1';
      a.setAttribute('aria-label', label);
    });
  }

  function top() { window.scrollTo(0, 0); }

  decorate();
  addEventListener('hashchange', top);
  /* app.js may redraw the shell after a sync; the bar itself is never rebuilt, but keep it safe */
  new MutationObserver(decorate).observe(document.getElementById('nav') || document.body, { childList: true });
})();
