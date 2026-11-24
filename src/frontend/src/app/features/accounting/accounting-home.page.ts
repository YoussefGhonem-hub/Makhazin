import { ChangeDetectionStrategy, Component } from '@angular/core';
import { TranslatePipe } from '../../core/i18n/pipes';
import { EmptyState } from '../../shared/ui/empty-state';
import { Page } from '../../shared/ui/page';

/** Placeholder for the accounting module's home (/accounting); the module's screens replace it. */
@Component({
  selector: 'mk-accounting-home-page',
  imports: [Page, EmptyState, TranslatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="'accounting.title' | t">
      <mk-empty-state [title]="'accounting.title' | t" [message]="'accounting.placeholder' | t" />
    </mk-page>
  `,
})
export class AccountingHomePage {}
