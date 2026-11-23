/**
 * localStorage that never throws (private mode, blocked storage, tests without a DOM).
 * Keys are prefixed `mk.`; index.html reads the same keys before Angular starts.
 */
export const StorageKeys = {
  locale: 'mk.locale',
  theme: 'mk.theme',
  digits: 'mk.digits',
  refreshToken: 'mk.refresh',
  deviceId: 'mk.device',
  lastLogin: 'mk.lastLogin',
  branch: 'mk.branch',
} as const;

export function readLocal(key: string): string | null {
  try {
    return globalThis.localStorage?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

export function writeLocal(key: string, value: string | null): void {
  try {
    if (value === null) {
      globalThis.localStorage?.removeItem(key);
    } else {
      globalThis.localStorage?.setItem(key, value);
    }
  } catch {
    // Storage is unavailable; the value lives for this page only.
  }
}
