import { ChangeDetectionStrategy, Component, computed, inject, signal, viewChild } from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { NotificationStore } from '../core/notifications/notification-store';
import { NotificationDto, notificationIcon } from '../core/notifications/notification-text';
import { I18n } from '../core/i18n/i18n.service';
import { DatePipe, TranslatePipe } from '../core/i18n/pipes';
import { ThemeService } from '../core/theme/theme.service';
import { MkButton, MkIconButton } from '../shared/ui/button';
import { MkDialog } from '../shared/ui/dialog';
import { Icon } from '../shared/ui/icon/icon';
import { MkPopover } from '../shared/ui/popover';
import { Skeleton } from '../shared/ui/skeleton';
import { NavBadge } from './nav-badge';

/**
 * The bell in the page header and top bar (P4): the unread count, and the latest notifications in
 * a popover (desktop) or a bottom sheet (touch). Choosing one marks it read and opens what it is
 * about; "Mark all as read" clears the count. Kept live by the NotificationStore (SignalR).
 */
@Component({
  selector: 'mk-notification-bell',
  imports: [NgTemplateOutlet, TranslatePipe, DatePipe, MkIconButton, MkButton, MkDialog, MkPopover, Icon, Skeleton, NavBadge],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <button
      type="button"
      mkIconButton
      class="bell"
      [label]="label()"
      aria-haspopup="dialog"
      [attr.aria-expanded]="open()"
      (click)="toggle($event)"
    >
      <mk-icon name="bell" [filled]="open()" />
      <mk-nav-badge class="count" [count]="store.unread()" />
    </button>

    @if (touch()) {
      <mk-dialog [visible]="sheetOpen()" (visibleChange)="sheetOpen.set($event)" kind="drawer" [header]="'notifications.title' | t">
        <ng-container *ngTemplateOutlet="panel" />
      </mk-dialog>
    } @else {
      <mk-popover #pop [ariaLabel]="'notifications.title' | t" position="end" (hidden)="popOpen.set(false)" (shown)="popOpen.set(true)">
        <div class="pop">
          <div class="pop-head">
            <h2>{{ 'notifications.title' | t }}</h2>
          </div>
          <ng-container *ngTemplateOutlet="panel" />
        </div>
      </mk-popover>
    }

    <ng-template #panel>
      <div class="actions">
        <span class="summary">{{ (store.unread() ? 'notifications.unread' : 'notifications.allRead') | t: { count: store.unread() } }}</span>
        <button type="button" mkButton="text" size="sm" [disabled]="!store.unread()" (click)="store.markAllRead()">
          <mk-icon name="check" [size]="16" />{{ 'notifications.markAllRead' | t }}
        </button>
      </div>
      @if (store.loading() && !store.items().length) {
        <div class="skeletons" aria-hidden="true">
          @for (i of [1, 2, 3]; track i) {
            <div class="sk"><mk-skeleton width="32px" height="32px" radius="50%" /><div class="sk-lines"><mk-skeleton width="80%" /><mk-skeleton width="40%" height="10px" /></div></div>
          }
        </div>
      } @else if (!store.items().length) {
        <p class="empty"><mk-icon name="bell" [size]="28" /><span>{{ 'notifications.empty' | t }}</span></p>
      } @else {
        <ul class="list" role="list">
          @for (n of store.items(); track n.id) {
            <li>
              <button type="button" class="item" [class.unread]="!n.readAt" (click)="choose(n)">
                <span class="icon" aria-hidden="true"><mk-icon [name]="icon(n)" [size]="18" /></span>
                <span class="body">
                  <span class="text" dir="auto">{{ store.text(n) }}</span>
                  <span class="when">{{ n.createdAt | mkDate: 'relative' }}</span>
                </span>
                @if (!n.readAt) {
                  <span class="dot" [attr.aria-label]="'notifications.new' | t"></span>
                }
              </button>
            </li>
          }
        </ul>
      }
    </ng-template>
  `,
  styles: `
    :host { display: inline-flex; position: relative; }
    .bell { position: relative; }
    .count { position: absolute; inset-block-start: 4px; inset-inline-end: 2px; --mk-badge-ring: var(--mk-surface); pointer-events: none; }
    .pop { inline-size: min(380px, calc(100vw - 48px)); margin: -16px; }
    .pop-head { padding: 14px 16px 0; }
    .pop-head h2 { margin: 0; font: var(--mk-title-m); }
    .actions { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 6px 8px 6px 16px; padding-inline: 16px 8px; }
    .summary { font: var(--mk-body-s); color: var(--mk-on-surface-variant); }
    .list { margin: 0; padding: 0 0 8px; list-style: none; max-block-size: min(60vh, 480px); overflow-y: auto; }
    .item {
      position: relative;
      display: flex;
      align-items: flex-start;
      gap: 12px;
      inline-size: 100%;
      padding: 10px 16px;
      border: 0;
      background: transparent;
      color: var(--mk-on-surface);
      text-align: start;
      cursor: pointer;
    }
    .item:hover { background: var(--mk-hover-layer); }
    .item:focus-visible { outline: 2px solid var(--mk-primary); outline-offset: -2px; }
    .icon { display: inline-grid; place-items: center; flex: none; inline-size: 32px; block-size: 32px; border-radius: 50%; background: var(--mk-secondary-container); color: var(--mk-on-secondary-container); }
    .body { display: grid; gap: 2px; flex: 1 1 auto; min-inline-size: 0; }
    .text { font: var(--mk-body-m); overflow-wrap: anywhere; color: var(--mk-on-surface-variant); }
    .unread .text { color: var(--mk-on-surface); font-weight: 500; }
    .when { font: var(--mk-body-s); color: var(--mk-on-surface-variant); }
    .dot { flex: none; inline-size: 8px; block-size: 8px; margin-block-start: 6px; border-radius: 50%; background: var(--mk-primary); }
    .empty { display: grid; justify-items: center; gap: 8px; margin: 0; padding: 24px 16px 32px; color: var(--mk-on-surface-variant); font: var(--mk-body-m); }
    .skeletons { display: grid; gap: 12px; padding: 8px 16px 16px; }
    .sk { display: flex; gap: 12px; align-items: center; }
    .sk-lines { display: grid; gap: 6px; flex: 1; }
    :host-context([data-density='desktop']) .count { inset-block-start: -2px; inset-inline-end: -4px; }
  `,
})
export class NotificationBell {
  protected readonly store = inject(NotificationStore);
  private readonly theme = inject(ThemeService);
  private readonly i18n = inject(I18n);
  private readonly pop = viewChild<MkPopover>('pop');

  protected readonly sheetOpen = signal(false);
  protected readonly popOpen = signal(false);
  protected readonly touch = computed(() => this.theme.density() === 'touch');
  protected readonly open = computed(() => this.sheetOpen() || this.popOpen());
  protected readonly label = computed(() => {
    const unread = this.store.unread();
    return unread ? this.i18n.t('notifications.bellUnread', { count: unread }) : this.i18n.t('notifications.title');
  });

  protected icon(n: NotificationDto) {
    return notificationIcon(n.alertKey);
  }

  protected toggle(event: Event): void {
    if (this.touch()) {
      this.sheetOpen.set(!this.sheetOpen());
    } else {
      this.pop()?.toggle(event);
    }
    if (!this.store.items().length) void this.store.refresh();
  }

  protected choose(n: NotificationDto): void {
    this.sheetOpen.set(false);
    this.pop()?.hide(false);
    void this.store.open(n);
  }
}
