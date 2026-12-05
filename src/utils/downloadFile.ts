import { Capacitor } from '@capacitor/core';
import { Filesystem, Directory } from '@capacitor/filesystem';

const blobToBase64 = (blob: Blob): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const result = String(reader.result || '');
      resolve(result.slice(result.indexOf(',') + 1));
    };
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });

/**
 * Save generated files (CSV / PDF exports) for the user.
 *
 * - Web: classic anchor-click download.
 * - Android/iOS: the Capacitor WebView has no DownloadListener, so blob
 *   downloads silently do nothing there. Write to the app's Documents
 *   directory via the Filesystem plugin instead — the file is reachable
 *   from the device's Files app.
 *
 * Resolves with the on-device URI when running natively.
 */
export const downloadFile = async (
  filename: string,
  data: Blob | string,
  mime = 'application/octet-stream',
): Promise<string | null> => {
  if (Capacitor.isNativePlatform()) {
    const base64 = typeof data === 'string'
      ? btoa(unescape(encodeURIComponent(data)))
      : await blobToBase64(data);
    const result = await Filesystem.writeFile({
      path: filename,
      data: base64,
      directory: Directory.Documents,
      recursive: true,
    });
    return result.uri;
  }

  const url = URL.createObjectURL(data instanceof Blob ? data : new Blob([data], { type: mime }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
  return null;
};
