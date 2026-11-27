import type { HttpInterceptorFn } from '@angular/common/http';
import { Injectable, signal } from '@angular/core';
import { readLocal, writeLocal } from '../../core/storage';

/** This browser as a registered trusted device (ADR 0012 §12): the key the server showed once, kept on the device. */
export interface TrustedBrowserRecord {
  deviceId: string;
  name: string;
  tenantId: string | null;
  key: string;
}

export const TRUSTED_DEVICE_KEY = 'mk.trustedDevice';

/** The sign-in, refresh and tenant-switch calls: the server checks the device key there (`X-Device-Key`). */
const DEVICE_CHECKED = /^\/api\/auth\/(login|refresh|switch-tenant|2fa\/verify)$/;

export function readTrustedBrowser(): TrustedBrowserRecord | null {
  try {
    const value = JSON.parse(readLocal(TRUSTED_DEVICE_KEY) ?? 'null') as TrustedBrowserRecord | null;
    return value && typeof value.key === 'string' && value.key ? value : null;
  } catch {
    return null;
  }
}

/**
 * Whether this browser signs in as a trusted device. Its key goes with every sign-in, refresh and
 * tenant switch (see {@link deviceKeyInterceptor}); revoking the device on the server ends that.
 */
@Injectable({ providedIn: 'root' })
export class TrustedBrowser {
  private readonly state = signal<TrustedBrowserRecord | null>(readTrustedBrowser());
  readonly current = this.state.asReadonly();

  trust(record: TrustedBrowserRecord): void {
    writeLocal(TRUSTED_DEVICE_KEY, JSON.stringify(record));
    this.state.set(record);
  }

  forget(): void {
    writeLocal(TRUSTED_DEVICE_KEY, null);
    this.state.set(null);
  }
}

/**
 * Adds `X-Device-Key` to the sign-in, refresh and tenant-switch calls when this browser is a trusted
 * device, so people held to trusted devices can sign in on it. Registered in the app's interceptors.
 */
export const deviceKeyInterceptor: HttpInterceptorFn = (request, next) => {
  const path = request.url.split('?')[0];
  if (!DEVICE_CHECKED.test(path)) return next(request);
  const record = readTrustedBrowser();
  return record ? next(request.clone({ setHeaders: { 'X-Device-Key': record.key } })) : next(request);
};
