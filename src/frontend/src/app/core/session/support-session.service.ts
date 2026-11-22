import { Injectable, inject } from '@angular/core';
import { Router } from '@angular/router';
import { AuthApi, PlatformApi } from '../api/api';
import { TokenStore } from '../auth/token-store';
import { StorageKeys, writeLocal } from '../storage';
import { SessionService } from './session.service';

const RETURN_KEY = 'mk.supportReturn';

interface ReturnTicket {
  refreshToken: string;
  tenantId: string;
}

/**
 * Platform support entering a tenant (`POST /api/platform/tenants/{id}/support-session`), with the
 * owner's consent. The staff member's own refresh token is parked in this tab's sessionStorage and
 * restored when they leave the support session.
 */
@Injectable({ providedIn: 'root' })
export class SupportSession {
  private readonly platform = inject(PlatformApi);
  private readonly auth = inject(AuthApi);
  private readonly tokens = inject(TokenStore);
  private readonly session = inject(SessionService);
  private readonly router = inject(Router);

  async enter(tenantId: string): Promise<void> {
    const own = this.tokens.refreshToken;
    const support = await this.platform.supportSession(tenantId);
    if (own) {
      sessionStorage.setItem(RETURN_KEY, JSON.stringify({ refreshToken: own, tenantId } satisfies ReturnTicket));
    }
    await this.session.start(support);
    await this.router.navigateByUrl('/');
  }

  async exit(): Promise<void> {
    const raw = sessionStorage.getItem(RETURN_KEY);
    sessionStorage.removeItem(RETURN_KEY);
    try {
      await this.auth.logout();
    } catch {
      // The support session expires on its own.
    }
    const ticket = raw ? (JSON.parse(raw) as ReturnTicket) : null;
    if (!ticket) {
      this.session.expire();
      return;
    }
    this.session.reset();
    writeLocal(StorageKeys.refreshToken, ticket.refreshToken);
    if (await this.session.restore()) {
      await this.router.navigate(['/platform/tenants', ticket.tenantId]);
    } else {
      this.session.expire();
    }
  }
}
