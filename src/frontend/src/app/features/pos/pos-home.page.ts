import { ChangeDetectionStrategy, Component } from '@angular/core';
import { TranslatePipe } from '../../core/i18n/pipes';
import { EmptyState } from '../../shared/ui/empty-state';
import { Page } from '../../shared/ui/page';

/** Placeholder for the pos module's home (/pos); the module's screens replace it. */
@Component({
  selector: 'mk-pos-home-page',
  imports: [Page, EmptyState, TranslatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="'pos.title' | t">
      <mk-empty-state [title]="'pos.title' | t" [message]="'pos.placeholder' | t" />
    </mk-page>
  `,
})
export class PosHomePage {}
