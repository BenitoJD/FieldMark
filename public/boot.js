/* Boot helpers — loaded synchronously from <head> (CSP-friendly external file). */
(function () {
  // Dark mode preload — prevents a white flash before React/CSS load.
  try {
    var darkPref = localStorage.getItem('openhr-dark-mode') || 'system';
    var isDark = darkPref === 'dark' ||
      (darkPref === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
    if (isDark) {
      document.documentElement.classList.add('dark');
      var meta = document.querySelector('meta[name="theme-color"]');
      if (meta) meta.setAttribute('content', '#0f172a');
    }
  } catch (e) {}
})();

// Capture the browser PWA install prompt so the login page can fire it from
// its own "Install App" button.
window.addEventListener('beforeinstallprompt', function (e) {
  e.preventDefault();
  window.deferredPWAPrompt = e;
  window.dispatchEvent(new CustomEvent('pwa-install-available'));
});
window.addEventListener('appinstalled', function () {
  window.deferredPWAPrompt = null;
  window.dispatchEvent(new CustomEvent('pwa-installed'));
});
