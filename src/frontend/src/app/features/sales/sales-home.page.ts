import { ChangeDetectionStrategy, Component } from '@angular/core';
import { TranslatePipe } from '../../core/i18n/pipes';
import { EmptyState } from '../../shared/ui/empty-state';
import { Page } from '../../shared/ui/page';

/** Placeholder for the sales module's home (/sales); the module's screens replace it. */
@Component({
  selector: 'mk-sales-home-page',
  imports: [Page, EmptyState, TranslatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="'sales.title' | t">
      <mk-empty-state [title]="'sales.title' | t" [message]="'sales.placeholder' | t" />
    </mk-page>
  `,
})
export class SalesHomePage {}
