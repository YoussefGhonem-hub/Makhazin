import { DestroyRef, Injectable, computed, inject, signal } from '@angular/core';
import { Router } from '@angular/router';
import { AuthApi, MeApi } from '../api/api';
import { ApiError } from '../api/api-error';
import type { AuthTokens, MeDto, MeTenantDto } from '../api/api-types';
import { TokenRefresher } from '../auth/token-refresher';
import { TokenStore } from '../auth/token-store';
import { PreferencesService } from '../theme/preferences.service';
import { StorageKeys } from '../storage';

export type SessionState = 'unknown' | 'restoring' | 'signedIn' | 'signedOut';

/**
 * The signed-in user: tokens, `/api/me` (profile, tenants, permissions, modules, scope) and the
 * permission checks the menus, the `*mkCan` directive and the route guards use.
 */
@Injectable({ providedIn: 'root' })
export class SessionService {
  private readonly tokens = inject(TokenStore);
  private readonly refresher = inject(TokenRefresher);
  private readonly authApi = inject(AuthApi);
  private readonly meApi = inject(MeApi);
  private readonly prefs = inject(PreferencesService);
  private readonly router = inject(Router);

  private readonly meState = signal<MeDto | null>(null);
  private readonly stateSignal = signal<SessionState>('unknown');
  private restoring: Promise<boolean> | null = null;

  readonly me = this.meState.asReadonly();
  readonly state = this.stateSignal.asReadonly();
  readonly user = computed(() => this.meState()?.user ?? null);
  readonly tenant = computed<MeTenantDto | null>(() => this.meState()?.tenant ?? null);
  readonly tenants = computed(() => this.meState()?.tenants ?? []);
  /** The user's roles in the current tenant. */
  readonly roles = computed(() => this.meState()?.roles ?? []);
  readonly permissions = computed(() => new Set(this.meState()?.permissions ?? []));
  readonly modules = computed(() => new Set(this.meState()?.modules ?? []));
  readonly isPlatformAdmin = computed(() => this.meState()?.user.isPlatformAdmin ?? false);
  readonly isSupport = computed(() => this.meState()?.isSupport ?? false);
  readonly isOwner = computed(() => this.meState()?.tenant?.isOwner ?? false);
  readonly signedIn = computed(() => this.stateSignal() === 'signedIn');

  constructor() {
    // Signing out in another tab removes the shared refresh token: follow it here.
    const onStorage = (event: StorageEvent) => {
      if (event.key === StorageKeys.refreshToken && event.newValue === null && this.signedIn()) {
        this.endLocally();
      }
    };
    globalThis.addEventListener?.('storage', onStorage);
    inject(DestroyRef).onDestroy(() => globalThis.removeEventListener?.('storage', onStorage));
  }

  /** `identity.users.view`, with the owning module enabled for the tenant when `module` is given. */
  can(permission: string | null | undefined, module?: string | null): boolean {
    if (module && !this.modules().has(module)) {
      return false;
    }
    return !permission || this.permissions().has(permission);
  }

  /** At least one of the permissions (a module hub several roles open), with the module on when given. */
  canAny(permissions: readonly string[], module?: string | null): boolean {
    if (module && !this.modules().has(module)) {
      return false;
    }
    return permissions.length === 0 || permissions.some((p) => this.permissions().has(p));
  }

  hasModule(module: string): boolean {
    return this.modules().has(module);
  }

  /** Starts a session with fresh tokens (sign-in, sign-up, tenant switch, support entry). */
  async start(tokens: AuthTokens): Promise<MeDto> {
    this.tokens.set(tokens);
    const me = await this.meApi.me();
    this.meState.set(me);
    this.prefs.applyFromProfile(me.user);
    this.stateSignal.set('signedIn');
    return me;
  }

  /** Re-reads `/api/me` (after a profile change, a role change, a switch). */
  async reload(): Promise<MeDto | null> {
    if (!this.tokens.hasAccessToken()) {
      return null;
    }
    const me = await this.meApi.me();
    this.meState.set(me);
    return me;
  }

  /**
   * Resumes the session after a reload or in a new tab, from the stored refresh token.
   * Resolves false when there is nothing to resume or the refresh token is no longer valid.
   */
  restore(): Promise<boolean> {
    if (this.signedIn()) {
      return Promise.resolve(true);
    }
    this.restoring ??= this.doRestore().finally(() => (this.restoring = null));
    return this.restoring;
  }

  private async doRestore(): Promise<boolean> {
    if (!this.tokens.refreshToken) {
      this.stateSignal.set('signedOut');
      return false;
    }
    this.stateSignal.set('restoring');
    try {
      const tokens = await this.refresher.refresh();
      await this.start(tokens);
      return true;
    } catch (error) {
      if (ApiError.from(error).status === 0) {
        // Offline: keep the refresh token for the next try.
        this.stateSignal.set('signedOut');
        return false;
      }
      this.tokens.clear();
      this.meState.set(null);
      this.stateSignal.set('signedOut');
      return false;
    }
  }

  async switchTenant(tenantId: string | null): Promise<MeDto> {
    const tokens = await this.authApi.switchTenant(tenantId);
    return this.start(tokens);
  }

  /** Signs out on the server (best effort) and here, then goes to the sign-in page. */
  async signOut(): Promise<void> {
    try {
      if (this.tokens.hasAccessToken()) {
        await this.authApi.logout();
      }
    } catch {
      // The session ends locally anyway.
    }
    this.endLocally();
  }

  /** Forgets the current session here without navigating (before resuming another one). */
  reset(): void {
    this.tokens.clear();
    this.meState.set(null);
    this.stateSignal.set('signedOut');
  }

  /** The session can no longer be refreshed (revoked, expired): back to sign-in. */
  expire(returnUrl?: string): void {
    this.endLocally(returnUrl);
  }

  private endLocally(returnUrl?: string): void {
    this.tokens.clear();
    this.meState.set(null);
    this.stateSignal.set('signedOut');
    void this.router.navigate(['/login'], { queryParams: returnUrl && returnUrl !== '/' ? { returnUrl } : {} });
  }

  /**
   * Where to go once signed in: the tenant picker when the token has no tenant and the user has
   * several, the platform console for staff without a tenant, else `returnUrl` or home.
   */
  landingUrl(returnUrl?: string | null): string {
    const me = this.meState();
    if (!me) {
      return '/login';
    }
    if (me.user.mustChangePassword) {
      // A temporary password (platform admin seed, reset by support): replace it first.
      return '/account?tab=security&mustChange=1';
    }
    if (!me.tenant) {
      if (me.tenants.length > 0) {
        return '/select-tenant';
      }
      return me.user.isPlatformAdmin ? '/platform/tenants' : '/status/no-workspace';
    }
    return returnUrl && returnUrl.startsWith('/') && !returnUrl.startsWith('//') ? returnUrl : '/';
  }
}
