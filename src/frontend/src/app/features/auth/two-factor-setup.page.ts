import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import type { TwoFactorEnabled } from '../../core/api/api-types';
import { LoginFlow } from '../../core/auth/login-flow.service';
import { Notify } from '../../core/errors/notify.service';
import { TranslatePipe } from '../../core/i18n/pipes';
import { AuthLayout } from './auth-layout';
import { TwoFactorSetupPanel } from './two-factor-setup-panel';

/**
 * Sign-in when the role demands 2FA and none is set up (TwoFactorSetupRequired): set up the
 * authenticator, keep the recovery codes, then continue into the app with the issued tokens.
 */
@Component({
  selector: 'mk-two-factor-setup-page',
  imports: [RouterLink, TranslatePipe, AuthLayout, TwoFactorSetupPanel],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-auth-layout [title]="'auth.setup.title' | t" [subtitle]="'auth.setup.requiredSubtitle' | t">
      @if (challenge) {
        <mk-two-factor-setup-panel [challenge]="challenge" (enabled)="onEnabled($event)" (done)="continue()" />
      }
      <p class="alt"><a routerLink="/login">{{ 'auth.backToLogin' | t }}</a></p>
    </mk-auth-layout>
  `,
  styleUrl: './auth-forms.scss',
})
export class TwoFactorSetupPage {
  private readonly flow = inject(LoginFlow);
  private readonly router = inject(Router);
  private readonly notify = inject(Notify);

  protected readonly challenge = this.flow.pending()?.kind === 'setup' ? this.flow.pending()!.challenge : null;
  private readonly signedIn = signal(false);

  constructor() {
    if (!this.challenge) {
      void this.router.navigateByUrl('/login');
    }
  }

  protected async onEnabled(result: TwoFactorEnabled): Promise<void> {
    if (result.tokens) {
      await this.flow.complete(result.tokens, this.flow.pending()?.login);
      this.signedIn.set(true);
    }
  }

  protected continue(): void {
    if (this.signedIn()) {
      this.notify.success('auth.setup.enabled');
      void this.flow.go();
    } else {
      this.flow.clear();
      void this.router.navigateByUrl('/login');
    }
  }
}
