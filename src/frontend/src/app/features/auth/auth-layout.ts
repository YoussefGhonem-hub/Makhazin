import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { TranslatePipe } from '../../core/i18n/pipes';
import { BrandBackdrop, Wordmark } from '../../shared/ui/brand';
import { QuickSettings } from '../../shell/quick-settings';

/**
 * Sign-in, sign-up and the other account pages (DESIGN §8 signature moment, §12; Doctory A1/A3):
 * - narrow windows: the brand on the pine backdrop at the top, and a white sheet with the form that
 *   springs up under it;
 * - wide windows (840px+): a queue ticket on the page colour, the pine stub with the brand on the
 *   start side, the form in the body, a tear line that stitches itself down and two notches.
 * With reduced motion everything simply appears.
 */
@Component({
  selector: 'mk-auth-layout',
  imports: [BrandBackdrop, Wordmark, QuickSettings, TranslatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="auth">
      <div class="ticket">
        <mk-brand-backdrop class="stub">
          <div class="brand">
            <span class="medallion" aria-hidden="true"><mk-wordmark mark /></span>
            <p class="product"><mk-wordmark sweep /></p>
            <p class="tagline">{{ 'app.tagline' | t }}</p>
          </div>
        </mk-brand-backdrop>
        <span class="tear" aria-hidden="true"></span>
        <span class="notch top" aria-hidden="true"></span>
        <span class="notch bottom" aria-hidden="true"></span>
        <main class="sheet" [attr.aria-labelledby]="headingId">
          <span class="grabber" aria-hidden="true"></span>
          <div class="form-area">
            <header class="heading">
              <h1 [id]="headingId">{{ title() }}</h1>
              @if (subtitle()) {
                <p class="subtitle">{{ subtitle() }}</p>
              }
            </header>
            <ng-content />
          </div>
        </main>
      </div>
      <div class="settings"><mk-quick-settings class="on-brand-narrow" /></div>
    </div>
  `,
  styleUrl: './auth-layout.scss',
})
export class AuthLayout {
  readonly title = input.required<string>();
  readonly subtitle = input<string | null>(null);
  protected readonly headingId = 'mk-auth-title';
}
