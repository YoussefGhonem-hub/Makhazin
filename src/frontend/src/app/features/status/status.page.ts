import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import { TranslatePipe } from '../../core/i18n/pipes';
import { SessionService } from '../../core/session/session.service';
import type { IconName } from '../../shared/ui/icon/icons.generated';
import { StatusLayout, StatusLayoutTone } from '../../shared/ui/status-layout';
import { QuickSettings } from '../../shell/quick-settings';

const KINDS: Record<string, { icon: IconName; tone: StatusLayoutTone }> = {
  forbidden: { icon: 'lock', tone: 'warning' },
  'module-disabled': { icon: 'box', tone: 'neutral' },
  'no-workspace': { icon: 'building', tone: 'neutral' },
  suspended: { icon: 'pause-circle', tone: 'warning' },
  'not-found': { icon: 'question-circle', tone: 'neutral' },
};

/** Full-screen status pages (DESIGN §9 StatusLayout): no access, module off, no account, not found. */
@Component({
  selector: 'mk-status-page',
  imports: [RouterLink, TranslatePipe, StatusLayout, QuickSettings],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <header class="bar"><mk-quick-settings /></header>
    <mk-status-layout [icon]="spec().icon" [tone]="spec().tone" [title]="'status.' + key() + '.title' | t" [message]="'status.' + key() + '.message' | t">
      <div mkActions class="actions">
        @if (session.signedIn()) {
          <a class="mk-btn mk-btn--filled mk-btn--block" routerLink="/">{{ 'status.goHome' | t }}</a>
          <button type="button" class="mk-btn mk-btn--text mk-btn--block" (click)="session.signOut()">{{ 'auth.logout' | t }}</button>
        } @else {
          <a class="mk-btn mk-btn--filled mk-btn--block" routerLink="/login">{{ 'auth.login.submit' | t }}</a>
        }
      </div>
    </mk-status-layout>
  `,
  styles: `
    :host { display: flex; flex-direction: column; min-block-size: 100dvh; }
    .bar { display: flex; justify-content: flex-end; padding: 8px; }
    mk-status-layout { flex: 1; }
    .actions { display: grid; gap: 12px; }
  `,
})
export class StatusPage {
  protected readonly session = inject(SessionService);
  readonly kind = input<string>('not-found');

  protected readonly key = computed(() => (this.kind() in KINDS ? this.kind() : 'not-found'));
  protected readonly spec = computed(() => KINDS[this.key()]);
}
