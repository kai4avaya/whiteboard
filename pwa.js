(() => {
  'use strict';
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('sw.js').catch(err => console.error('Service worker failed:', err));
  }

  const standalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  if (standalone) {
    // Ask the browser not to evict saved boards
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
    return;
  }

  const buttons = document.querySelectorAll('.js-install');
  const help = document.getElementById('install-help');
  const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  let promptEvent = null;

  const show = visible => buttons.forEach(b => { b.hidden = !visible; });
  show(true);

  window.addEventListener('beforeinstallprompt', e => {
    e.preventDefault();
    promptEvent = e;
  });
  window.addEventListener('appinstalled', () => {
    show(false);
    help.hidden = true;
  });

  buttons.forEach(b => b.addEventListener('click', async () => {
    if (promptEvent) {
      const e = promptEvent;
      promptEvent = null; // a prompt can only be used once
      await e.prompt();
      return;
    }
    help.textContent = isIOS
      ? 'On iPhone or iPad: tap Share, then “Add to Home Screen”.'
      : 'Open your browser menu and choose “Install app” or “Add to Home screen”. If it is missing, the app may already be installed, or this browser may not support installing.';
    help.hidden = false;
    window.dispatchEvent(new Event('wb:open-drawer'));
  }));
})();
