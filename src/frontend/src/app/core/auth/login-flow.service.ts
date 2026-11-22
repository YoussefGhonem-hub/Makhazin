import { Injectable, inject, signal } from '@angular/core';
import { Router } from '@angular/router';
import type { AuthTokens, LoginResult } from '../api/api-types';
import { SessionService } from '../session/session.service';
import { StorageKeys, writeLocal } from '../storage';

export interface PendingChallenge {
  kind: 'verify' | 'setup';
  challenge: string;
  methods: string[];
  login: string;
  returnUrl: string | null;
}

const KEY = 'mk.loginChallenge';

/** "Chrome on Windows": the device name the session list shows. */
export function deviceName(userAgent = globalThis.navigator?.userAgent ?? ''): string {
  const browser =
    /Edg\//.test(userAgent) ? 'Edge'
    : /OPR\//.test(userAgent) ? 'Opera'
    : /Firefox\//.test(userAgent) ? 'Firefox'
    : /Chrome\//.test(userAgent) ? 'Chrome'
    : /Safari\//.test(userAgent) ? 'Safari'
    : 'Browser';
  const os =
    /Windows/.test(userAgent) ? 'Windows'
    : /Android/.test(userAgent) ? 'Android'
    : /iPhone|iPad|iPod/.test(userAgent) ? 'iOS'
    : /Mac OS X/.test(userAgent) ? 'macOS'
    : /Linux/.test(userAgent) ? 'Linux'
    : '';
  return os ? `${browser} on ${os}` : browser;
}

/**
 * The steps of signing in (DESIGN A3 flow): password, then a 2FA code or the 2FA setup when the
 * API asks for it, then the session. The challenge survives a reload of the 2FA page (this tab only).
 */
@Injectable({ providedIn: 'root' })
export class LoginFlow {
  private readonly session = inject(SessionService);
  private readonly router = inject(Router);

  readonly pending = signal<PendingChallenge | null>(this.read());

  /** Handles a LoginResult: finishes the sign-in, or goes to the 2FA step it asks for. */
  async handle(result: LoginResult, login: string, returnUrl: string | null): Promise<'done' | 'verify' | 'setup'> {
    if (result.status === 'Ok' && result.tokens) {
      await this.complete(result.tokens, login);
      return 'done';
    }
    const kind = result.status === 'TwoFactorSetupRequired' ? 'setup' : 'verify';
    this.set({ kind, challenge: result.challenge ?? '', methods: result.methods ?? [], login, returnUrl });
    return kind;
  }

  /** Starts the session; the caller navigates (after its success animation) with {@link landing}. */
  async complete(tokens: AuthTokens, login?: string): Promise<void> {
    await this.session.start(tokens);
    if (login) {
      writeLocal(StorageKeys.lastLogin, login);
    }
  }

  landing(): string {
    const url = this.session.landingUrl(this.pending()?.returnUrl ?? null);
    return url;
  }

  go(returnUrl?: string | null): Promise<boolean> {
    const url = this.session.landingUrl(returnUrl ?? this.pending()?.returnUrl ?? null);
    this.clear();
    return this.router.navigateByUrl(url);
  }

  set(challenge: PendingChallenge): void {
    this.pending.set(challenge);
    try {
      sessionStorage.setItem(KEY, JSON.stringify(challenge));
    } catch {
      // Memory only.
    }
  }

  clear(): void {
    this.pending.set(null);
    try {
      sessionStorage.removeItem(KEY);
    } catch {
      // Nothing stored.
    }
  }

  private read(): PendingChallenge | null {
    try {
      const raw = globalThis.sessionStorage?.getItem(KEY);
      return raw ? (JSON.parse(raw) as PendingChallenge) : null;
    } catch {
      return null;
    }
  }
}
