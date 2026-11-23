import { Injectable, computed, signal } from '@angular/core';
import type { AuthTokens } from '../api/api-types';
import { StorageKeys, readLocal, writeLocal } from '../storage';

/**
 * Where the tokens live: the access token in memory only (never stored), the refresh token in
 * localStorage so a reload or a new tab can start a session. Also the device id sent as
 * `X-Device-Id` on every request.
 */
@Injectable({ providedIn: 'root' })
export class TokenStore {
  private readonly access = signal<string | null>(null);
  private readonly expiresAt = signal<number>(0);
  private readonly tenant = signal<string | null>(null);

  readonly accessToken = this.access.asReadonly();
  readonly tenantId = this.tenant.asReadonly();
  readonly hasAccessToken = computed(() => this.access() !== null);

  get refreshToken(): string | null {
    return readLocal(StorageKeys.refreshToken);
  }

  /** True while the access token is still good for at least `marginMs`. */
  isFresh(marginMs = 30_000, now = Date.now()): boolean {
    return this.access() !== null && this.expiresAt() - marginMs > now;
  }

  set(tokens: AuthTokens): void {
    this.access.set(tokens.accessToken);
    this.expiresAt.set(Date.parse(tokens.accessTokenExpiresAt) || 0);
    this.tenant.set(tokens.tenantId ?? null);
    writeLocal(StorageKeys.refreshToken, tokens.refreshToken);
  }

  clear(): void {
    this.access.set(null);
    this.expiresAt.set(0);
    this.tenant.set(null);
    writeLocal(StorageKeys.refreshToken, null);
  }

  deviceId(): string {
    let id = readLocal(StorageKeys.deviceId);
    if (!id) {
      id = globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
      writeLocal(StorageKeys.deviceId, id);
    }
    return id;
  }
}
