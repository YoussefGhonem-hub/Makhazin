import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { SessionService } from '../core/session/session.service';
import { SearchButton } from './command-palette';
import { NotificationBell } from './notification-bell';

/** Search (command palette) and the notification bell, in the page header and the top bar. */
@Component({
  selector: 'mk-header-actions',
  imports: [SearchButton, NotificationBell],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (session.tenant()) {
      <mk-search-button />
      <mk-notification-bell />
    }
  `,
  styles: `:host { display: inline-flex; align-items: center; gap: 4px; }`,
})
export class HeaderActions {
  protected readonly session = inject(SessionService);
}
