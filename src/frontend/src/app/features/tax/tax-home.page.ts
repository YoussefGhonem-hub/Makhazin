import { ChangeDetectionStrategy, Component } from '@angular/core';
import { TranslatePipe } from '../../core/i18n/pipes';
import { EmptyState } from '../../shared/ui/empty-state';
import { Page } from '../../shared/ui/page';

/** Placeholder for the tax module's home (/tax); the module's screens replace it. */
@Component({
  selector: 'mk-tax-home-page',
  imports: [Page, EmptyState, TranslatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="'tax.title' | t">
      <mk-empty-state [title]="'tax.title' | t" [message]="'tax.placeholder' | t" />
    </mk-page>
  `,
})
export class TaxHomePage {}
