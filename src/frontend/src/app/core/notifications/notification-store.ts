import { Injectable, InjectionToken, computed, effect, inject, signal, untracked } from '@angular/core';
import { Router } from '@angular/router';
import { Subject } from 'rxjs';
import { NotificationsApi } from '../api/api-workspace';
import { TokenRefresher } from '../auth/token-refresher';
import { TokenStore } from '../auth/token-store';
import { I18n } from '../i18n/i18n.service';
import { SessionService } from '../session/session.service';
import { Toaster } from '../../shared/ui/toast';
import { NotificationDto, notificationText } from './notification-text';

/** The part of a SignalR HubConnection the store uses (a fake in tests). */
export interface HubConnectionLike {
  on(event: string, handler: (payload: NotificationDto) => void): void;
  onreconnected(callback: () => void): void;
  onclose(callback: (error?: Error) => void): void;
  start(): Promise<void>;
  stop(): Promise<void>;
}

export type HubFactory = (url: string, accessTokenFactory: () => Promise<string>) => Promise<HubConnectionLike>;

/**
 * Builds the real connection. SignalR is loaded on demand (it is not needed before sign-in); the
 * access token goes in the `access_token` query string, as browsers cannot set headers on a
 * WebSocket. Reconnects by itself after a drop (0, 2, 10, 30 s, then every 30 s).
 */
export const HUB_FACTORY = new InjectionToken<HubFactory>('HUB_FACTORY', {
  providedIn: 'root',
  factory: () => async (url, accessTokenFactory) => {
    const signalR = await import('@microsoft/signalr');
    return new signalR.HubConnectionBuilder()
      .withUrl(url, { accessTokenFactory })
      .withAutomaticReconnect({ nextRetryDelayInMilliseconds: (ctx) => [0, 2000, 10000, 30000][ctx.previousRetryCount] ?? 30000 })
      .configureLogging(signalR.LogLevel.Critical)
      .build();
  },
});

export const NOTIFICATIONS_HUB = '/hubs/notifications';

/**
 * The signed-in user's notifications (P4): the latest list and the unread count, kept live through
 * the `/hubs/notifications` SignalR hub (event `notification`). Starts when a session with a tenant
 * exists, restarts on a tenant switch, stops on sign-out. New ones are announced as a toast.
 */
@Injectable({ providedIn: 'root' })
export class NotificationStore {
  private readonly api = inject(NotificationsApi);
  private readonly session = inject(SessionService);
  private readonly tokens = inject(TokenStore);
  private readonly refresher = inject(TokenRefresher);
  private readonly i18n = inject(I18n);
  private readonly toaster = inject(Toaster);
  private readonly hubFactory = inject(HUB_FACTORY);
  private readonly router = inject(Router);

  private readonly list = signal<NotificationDto[]>([]);
  private readonly unreadCount = signal(0);
  private readonly status = signal<'idle' | 'connecting' | 'live' | 'offline'>('idle');
  private readonly loadingState = signal(false);
  private connection: HubConnectionLike | null = null;
  /** Bumped per session so late answers from an old one are dropped. */
  private generation = 0;

  readonly items = this.list.asReadonly();
  readonly unread = this.unreadCount.asReadonly();
  readonly connection$ = this.status.asReadonly();
  readonly loading = this.loadingState.asReadonly();
  readonly live = computed(() => this.status() === 'live');
  /** Every notification that arrives live (approvals badge, open pages). */
  readonly arrivals = new Subject<NotificationDto>();

  /** Whose notifications these are: the user in a tenant, or nobody. */
  private readonly owner = computed(() => {
    const user = this.session.user();
    const tenant = this.session.tenant();
    return this.session.signedIn() && user && tenant ? `${tenant.id}:${user.id}` : null;
  });

  constructor() {
    effect(() => {
      const owner = this.owner();
      untracked(() => void this.switchTo(owner));
    });
  }

  /** The sentence for a notification, in the current language. */
  text(notification: NotificationDto): string {
    return notificationText(notification, this.i18n.locale(), (key, params) => this.i18n.t(key, params), (core, suffix) => this.i18n.find(core, suffix));
  }

  async refresh(): Promise<void> {
    const generation = this.generation;
    this.loadingState.set(true);
    try {
      const page = await this.api.list(false, 30);
      if (generation !== this.generation) return;
      this.list.set(page.items);
      this.unreadCount.set(page.unread);
    } catch {
      // The bell stays as it was; the next event or refresh tries again.
    } finally {
      if (generation === this.generation) this.loadingState.set(false);
    }
  }

  async markRead(notification: NotificationDto): Promise<void> {
    if (notification.readAt) return;
    const readAt = new Date().toISOString();
    this.list.update((list) => list.map((n) => (n.id === notification.id ? { ...n, readAt } : n)));
    this.unreadCount.update((n) => Math.max(0, n - 1));
    try {
      await this.api.read(notification.id);
    } catch {
      void this.refresh();
    }
  }

  async markAllRead(): Promise<void> {
    const readAt = new Date().toISOString();
    this.list.update((list) => list.map((n) => (n.readAt ? n : { ...n, readAt })));
    this.unreadCount.set(0);
    try {
      await this.api.readAll();
    } catch {
      void this.refresh();
    }
  }

  /** Marks it read and goes to what it is about. */
  async open(notification: NotificationDto): Promise<void> {
    void this.markRead(notification);
    const link = notification.link;
    if (!link) return;
    if (link.startsWith('http://') || link.startsWith('https://')) globalThis.location.assign(link);
    else await this.router.navigateByUrl(link);
  }

  private async switchTo(owner: string | null): Promise<void> {
    const generation = ++this.generation;
    this.list.set([]);
    this.unreadCount.set(0);
    await this.disconnect();
    if (generation !== this.generation) return;
    if (!owner) {
      this.status.set('idle');
      return;
    }
    void this.refresh();
    await this.connect(generation);
  }

  private async connect(generation: number): Promise<void> {
    this.status.set('connecting');
    try {
      const connection = await this.hubFactory(NOTIFICATIONS_HUB, () => this.accessToken());
      if (generation !== this.generation) return;
      this.connection = connection;
      connection.on('notification', (notification) => {
        if (generation === this.generation) this.receive(notification);
      });
      connection.onreconnected(() => {
        if (generation !== this.generation) return;
        this.status.set('live');
        // Anything sent while we were away.
        void this.refresh();
      });
      connection.onclose(() => {
        if (generation === this.generation) this.status.set('offline');
      });
      await connection.start();
      if (generation === this.generation) this.status.set('live');
      else await connection.stop();
    } catch {
      if (generation === this.generation) this.status.set('offline');
    }
  }

  private async disconnect(): Promise<void> {
    const connection = this.connection;
    this.connection = null;
    if (!connection) return;
    try {
      await connection.stop();
    } catch {
      // Already gone.
    }
  }

  private receive(notification: NotificationDto): void {
    if (this.list().some((n) => n.id === notification.id)) return;
    this.list.update((list) => [notification, ...list].slice(0, 50));
    if (!notification.readAt) this.unreadCount.update((n) => n + 1);
    this.arrivals.next(notification);
    const link = notification.link;
    this.toaster.show(this.text(notification), {
      tone: 'info',
      life: 6000,
      action: link ? { label: this.i18n.t('notifications.open'), run: () => void this.open(notification) } : undefined,
    });
  }

  private async accessToken(): Promise<string> {
    if (this.tokens.isFresh()) return this.tokens.accessToken() ?? '';
    const tokens = await this.refresher.refresh();
    return tokens.accessToken;
  }
}
