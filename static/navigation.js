const siteTabs = document.querySelector('.nav-tabs');

// Clan Wars suppresses the referrer. Keep only the selected tab, never the page URL.
window.addEventListener('pagehide', () => {
  const active = siteTabs.querySelector('[aria-current="page"]');
  if (active) sessionStorage.setItem('blitzscrim.previousTab', active.pathname);
  else sessionStorage.removeItem('blitzscrim.previousTab');
});

window.addEventListener('pageshow', () => {
  const path = sessionStorage.getItem('blitzscrim.previousTab');
  sessionStorage.removeItem('blitzscrim.previousTab');
  if (!path || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const current = siteTabs.querySelector('[aria-current="page"]');
  const previous = [...siteTabs.children].find(tab => tab.pathname === path);
  if (!current || !previous || previous === current) return;
  const offset = previous.offsetLeft - current.offsetLeft;
  current.animate([{transform:'translateX(' + offset + 'px)'}, {transform:'translateX(0)'}], {
    pseudoElement:'::before', duration:260, easing:'cubic-bezier(.22,.75,.22,1)'
  });
});
