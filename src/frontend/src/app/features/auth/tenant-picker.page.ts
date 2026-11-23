import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { Router } from '@angular/router';
import { ApiError } from '../../core/api/api-error';
import { Notify } from '../../core/errors/notify.service';
import { TranslatePipe } from '../../core/i18n/pipes';
import { SessionService } from '../../core/session/session.service';
import { Badge } from '../../shared/ui/chips';
import { Icon } from '../../shared/ui/icon/icon';
import { Pressable } from '../../shared/ui/pressable';
import { AuthLayout } from './auth-layout';

/**
 * One sign-in, several accounts (users are global, ADR 0001): when the token has no tenant and the
 * user belongs to more than one, they choose here (`POST /api/auth/switch-tenant`).
 */
@Component({
  selector: 'mk-tenant-picker-page',
  imports: [TranslatePipe, AuthLayout, Icon, Pressable, Badge],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-auth-layout [title]="'auth.tenants.title' | t" [subtitle]="'auth.tenants.subtitle' | t">
      <div class="panel">
        <ul class="tenants">
          @for (tenant of session.tenants(); track tenant.id; let i = $index) {
            <li class="mk-enter-item" [style.--mk-i]="i">
              <button type="button" class="tenant" mkPressable [disabled]="busy() !== null" (click)="pick(tenant.id)">
                <span class="tenant-initial" aria-hidden="true">{{ initial(tenant.name) }}</span>
                <span class="tenant-text">
                  <span class="tenant-name" dir="auto">{{ tenant.name }}</span>
                  <span class="tenant-meta"><bdi dir="ltr">{{ tenant.slug }}</bdi> · {{ 'countries.' + tenant.country | t }}</span>
                </span>
                @if (tenant.status === 'Suspended') {
                  <mk-badge tone="warning">{{ 'tenantStatus.Suspended' | t }}</mk-badge>
                }
                @if (tenant.isOwner) {
                  <mk-badge tone="info">{{ 'shell.roleOwner' | t }}</mk-badge>
                }
                <mk-icon name="chevron-right" [size]="18" />
              </button>
            </li>
          }
        </ul>
        @if (session.isPlatformAdmin()) {
          <button type="button" class="mk-btn mk-btn--outlined mk-btn--block" (click)="platform()">
            <mk-icon name="server" [size]="18" />{{ 'auth.tenants.platform' | t }}
          </button>
        }
        <button type="button" class="mk-btn mk-btn--text mk-btn--block" (click)="session.signOut()">{{ 'auth.logout' | t }}</button>
      </div>
    </mk-auth-layout>
  `,
  styleUrl: './auth-forms.scss',
})
export class TenantPickerPage {
  protected readonly session = inject(SessionService);
  private readonly router = inject(Router);
  private readonly notify = inject(Notify);

  protected readonly busy = signal<string | null>(null);

  protected initial(name: string): string {
    return [...name.trim()][0]?.toUpperCase() ?? '?';
  }

  protected async pick(tenantId: string): Promise<void> {
    this.busy.set(tenantId);
    try {
      await this.session.switchTenant(tenantId);
      await this.router.navigateByUrl('/');
    } catch (error) {
      if (ApiError.from(error).code === 'TWO_FACTOR_SETUP_REQUIRED') {
        this.notify.info('auth.tenants.needsTwoFactor');
        await this.router.navigate(['/account'], { queryParams: { tab: 'security' } });
      } else {
        this.notify.error(error);
      }
    } finally {
      this.busy.set(null);
    }
  }

  protected platform(): void {
    void this.router.navigateByUrl('/platform/tenants');
  }
}
