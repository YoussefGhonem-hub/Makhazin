import { ChangeDetectionStrategy, Component } from '@angular/core';
import { TranslatePipe } from '../../core/i18n/pipes';
import { EmptyState } from '../../shared/ui/empty-state';
import { Page } from '../../shared/ui/page';

/** Placeholder for the purchasing module's home (/purchasing); the module's screens replace it. */
@Component({
  selector: 'mk-purchasing-home-page',
  imports: [Page, EmptyState, TranslatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="'purchasing.title' | t">
      <mk-empty-state [title]="'purchasing.title' | t" [message]="'purchasing.placeholder' | t" />
    </mk-page>
  `,
})
export class PurchasingHomePage {}
