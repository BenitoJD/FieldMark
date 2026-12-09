/**
 * Minimal <input type=file> bridge used when getUserMedia is unavailable
 * (iOS standalone PWA, browser without camera permission, desktop fallback).
 *
 * `capture` maps to the device camera on Android/iOS; on desktop it simply
 * opens the file picker. The element is removed as soon as a choice or cancel
 * is observed, so nothing leaks into the DOM.
 */
export const pickImageFile = (capture: 'user' | 'environment' | null): Promise<File | null> => {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/*';
    if (capture) input.setAttribute('capture', capture);
    input.style.position = 'fixed';
    input.style.left = '-9999px';
    input.style.opacity = '0';
    document.body.appendChild(input);

    let settled = false;
    const finish = (file: File | null) => {
      if (settled) return;
      settled = true;
      input.remove();
      resolve(file);
    };

    input.onchange = () => finish(input.files?.[0] ?? null);
    input.oncancel = () => finish(null);
    // Some browsers never fire `cancel`; clean up shortly after focus returns.
    const onFocus = () => {
      setTimeout(() => {
        if (!settled && !input.files?.length) finish(null);
      }, 500);
      window.removeEventListener('focus', onFocus);
    };
    window.addEventListener('focus', onFocus);

    input.click();
  });
};
