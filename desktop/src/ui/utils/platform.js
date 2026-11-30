/**
 * Kiroku Note — Runtime Platform Detection Helpers
 * Distinguishes Desktop Electron runtime from Cloud/Mobile Web PWA mode.
 */

/**
 * Returns true when running inside the Electron Desktop application.
 * @returns {boolean}
 */
export function isDesktopRuntime() {
  if (typeof window === 'undefined') return false;
  return Boolean(window.desktopAPI?.isDesktop || window.desktopAPI);
}

/**
 * Returns true when running as the hosted Cloud Web / Mobile PWA (not Electron Desktop).
 * @returns {boolean}
 */
export function isCloudWebMode() {
  if (typeof window === 'undefined') return false;
  if (isDesktopRuntime()) return false;
  const host = window.location?.hostname || '';
  return Boolean(host && host !== '127.0.0.1' && host !== 'localhost');
}
