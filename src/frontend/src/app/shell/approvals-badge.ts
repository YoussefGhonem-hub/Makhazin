import { DestroyRef, Injectable, computed, effect, inject, untracked } from '@angular/core';
import { ApprovalsApi } from '../core/api/api-documents';
import { NotificationStore } from '../core/notifications/notification-store';
import { SessionService } from '../core/session/session.service';
import { NavService } from './nav';

/**
 * The count on the Approvals menu item: what waits for the user's decision (GET /api/approvals/inbox),
 * read at start and again whenever an approval notification arrives.
 */
@Injectable({ providedIn: 'root' })
export class ApprovalsBadge {
  private readonly api = inject(ApprovalsApi);
  private readonly nav = inject(NavService);
  private readonly session = inject(SessionService);
  private readonly store = inject(NotificationStore);
  private sequence = 0;

  private readonly owner = computed(() => (this.session.signedIn() && this.session.tenant() ? `${this.session.tenant()!.id}:${this.session.user()?.id}` : null));

  constructor() {
    effect(() => {
      const owner = this.owner();
      untracked(() => (owner ? void this.refresh() : this.set(0)));
    });
    const subscription = this.store.arrivals.subscribe((n) => {
      if (n.alertKey.startsWith('core.approval.')) void this.refresh();
    });
    inject(DestroyRef).onDestroy(() => subscription.unsubscribe());
  }

  async refresh(): Promise<void> {
    const id = ++this.sequence;
    try {
      const items = await this.api.inbox();
      if (id === this.sequence) this.set(items.length);
    } catch {
      // Keep the last count.
    }
  }

  /** Sets the count at once (the inbox page knows it after each load). */
  set(count: number): void {
    this.nav.badges.update((badges) => ({ ...badges, approvals: count }));
  }
}
