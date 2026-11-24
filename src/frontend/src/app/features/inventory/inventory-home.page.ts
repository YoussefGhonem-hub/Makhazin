import { ChangeDetectionStrategy, Component } from '@angular/core';
import { TranslatePipe } from '../../core/i18n/pipes';
import { EmptyState } from '../../shared/ui/empty-state';
import { Page } from '../../shared/ui/page';

/** Placeholder for the inventory module's home (/inventory); the module's screens replace it. */
@Component({
  selector: 'mk-inventory-home-page',
  imports: [Page, EmptyState, TranslatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="'inventory.title' | t">
      <mk-empty-state [title]="'inventory.title' | t" [message]="'inventory.placeholder' | t" />
    </mk-page>
  `,
})
export class InventoryHomePage {}
