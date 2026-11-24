import { ChangeDetectionStrategy, Component } from '@angular/core';
import { TranslatePipe } from '../../core/i18n/pipes';
import { EmptyState } from '../../shared/ui/empty-state';
import { Page } from '../../shared/ui/page';

/** Placeholder for the partners module's home (/partners); the module's screens replace it. */
@Component({
  selector: 'mk-partners-home-page',
  imports: [Page, EmptyState, TranslatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="'partners.title' | t">
      <mk-empty-state [title]="'partners.title' | t" [message]="'partners.placeholder' | t" />
    </mk-page>
  `,
})
export class PartnersHomePage {}
