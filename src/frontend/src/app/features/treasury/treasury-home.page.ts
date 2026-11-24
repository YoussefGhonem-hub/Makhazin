import { ChangeDetectionStrategy, Component } from '@angular/core';
import { TranslatePipe } from '../../core/i18n/pipes';
import { EmptyState } from '../../shared/ui/empty-state';
import { Page } from '../../shared/ui/page';

/** Placeholder for the treasury module's home (/treasury); the module's screens replace it. */
@Component({
  selector: 'mk-treasury-home-page',
  imports: [Page, EmptyState, TranslatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="'treasury.title' | t">
      <mk-empty-state [title]="'treasury.title' | t" [message]="'treasury.placeholder' | t" />
    </mk-page>
  `,
})
export class TreasuryHomePage {}
