import { computed, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { NotificationsApi } from '../api/api-workspace';
import { TokenRefresher } from '../auth/token-refresher';
import { TokenStore } from '../auth/token-store';
import { I18n } from '../i18n/i18n.service';
import { SessionService } from '../session/session.service';
import { PreferencesService } from '../theme/preferences.service';
import { Toaster } from '../../shared/ui/toast';
import { HUB_FACTORY, HubConnectionLike, NOTIFICATIONS_HUB, NotificationStore } from './notification-store';
import { NotificationDto, notificationIcon, notificationText } from './notification-text';

/** A hub connection we drive by hand. */
class FakeHub implements HubConnectionLike {
  handlers = new Map<string, (payload: NotificationDto) => void>();
  reconnected?: () => void;
  closed?: (error?: Error) => void;
  started = 0;
  stopped = 0;
  on(event: string, handler: (payload: NotificationDto) => void): void {
    this.handlers.set(event, handler);
  }
  onreconnected(callback: () => void): void {
    this.reconnected = callback;
  }
  onclose(callback: (error?: Error) => void): void {
    this.closed = callback;
  }
  async start(): Promise<void> {
    this.started++;
  }
  async stop(): Promise<void> {
    this.stopped++;
  }
  push(n: NotificationDto): void {
    this.handlers.get('notification')?.(n);
  }
}

class FakeSession {
  readonly userSignal = signal<{ id: string } | null>({ id: 'u1' });
  readonly tenantSignal = signal<{ id: string } | null>({ id: 't1' });
  readonly user = this.userSignal.asReadonly();
  readonly tenant = this.tenantSignal.asReadonly();
  readonly signedIn = computed(() => !!this.userSignal());
}

const note = (id: string, extra: Partial<NotificationDto> = {}): NotificationDto => ({
  id,
  alertKey: 'core.mention',
  params: { by: 'Sara', text: 'please check @you' },
  link: '/samples/requests/1',
  entityType: null,
  entityId: null,
  createdAt: '2026-11-22T09:00:00Z',
  readAt: null,
  ...extra,
});

const t = (key: string, params?: Record<string, unknown>) => `${key}${params ? ' ' + JSON.stringify(params) : ''}`;

describe('notification text', () => {
  it('words an approval request with the type in the page language and the amount', () => {
    const n = { alertKey: 'core.approval.requested', params: { document: 'SR-1', typeAr: 'طلب عينة', typeEn: 'Sample request', amount: '1250', rule: 'Big' } };
    expect(notificationText(n, 'en', t)).toContain('"type":"Sample request"');
    expect(notificationText(n, 'ar', t)).toContain('"type":"طلب عينة"');
    expect(notificationText(n, 'en', t)).toContain('notifications.amount {"amount":1250}');
  });

  it('translates decisions and keeps the comment', () => {
    const n = { alertKey: 'core.approval.decided', params: { document: 'SR-1', typeAr: 'طلب', typeEn: 'Request', decision: 'rejected', comment: 'too high' } };
    const text = notificationText(n, 'en', t);
    expect(text).toContain('"decision":"notifications.decisions.rejected"');
    expect(text).toContain('«too high»');
  });

  it('uses a generic line for alerts it does not know', () => {
    expect(notificationText({ alertKey: 'sales.something', params: {} }, 'en', t)).toBe('notifications.generic');
  });

  it('picks an icon per kind', () => {
    expect(notificationIcon('core.approval.decided')).toBe('clipboard-check');
    expect(notificationIcon('core.mention')).toBe('at-sign');
    expect(notificationIcon('workspace.share.responded')).toBe('share');
    expect(notificationIcon('other')).toBe('bell');
  });
});

describe('NotificationStore (live bell over SignalR)', () => {
  let hubs: FakeHub[];
  let urls: string[];
  let tokens: string[];
  let session: FakeSession;
  let api: { list: ReturnType<typeof vi.fn>; read: ReturnType<typeof vi.fn>; readAll: ReturnType<typeof vi.fn> };
  let toasts: string[];

  async function start(): Promise<NotificationStore> {
    const store = TestBed.inject(NotificationStore);
    TestBed.tick();
    await vi.waitFor(() => expect(hubs.length).toBeGreaterThan(0));
    await vi.waitFor(() => expect(store.live()).toBe(true));
    return store;
  }

  beforeEach(() => {
    hubs = [];
    urls = [];
    tokens = [];
    toasts = [];
    session = new FakeSession();
    api = {
      list: vi.fn().mockResolvedValue({ items: [note('n1', { readAt: '2026-11-21T10:00:00Z' }), note('n2')], unread: 1 }),
      read: vi.fn().mockResolvedValue(undefined),
      readAll: vi.fn().mockResolvedValue(undefined),
    };
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        { provide: SessionService, useValue: session },
        { provide: NotificationsApi, useValue: api },
        { provide: TokenStore, useValue: { isFresh: () => true, accessToken: () => 'access-1' } },
        { provide: TokenRefresher, useValue: { refresh: vi.fn() } },
        { provide: Toaster, useValue: { show: (message: string) => toasts.push(message) } },
        {
          provide: HUB_FACTORY,
          useValue: async (url: string, accessTokenFactory: () => Promise<string>) => {
            urls.push(url);
            tokens.push(await accessTokenFactory());
            const hub = new FakeHub();
            hubs.push(hub);
            return hub;
          },
        },
      ],
    });
    const i18n = TestBed.inject(I18n);
    i18n.register('en', { notifications: { alerts: { core: { mention: { _: '' } } } } });
    TestBed.inject(PreferencesService).setLocale('en');
  });

  it('connects to the notifications hub with the access token and loads the list', async () => {
    const store = await start();
    expect(urls).toEqual([NOTIFICATIONS_HUB]);
    expect(tokens).toEqual(['access-1']);
    expect(hubs[0].started).toBe(1);
    await vi.waitFor(() => expect(store.items().length).toBe(2));
    expect(store.unread()).toBe(1);
  });

  it('adds a live notification on top, counts it and announces it', async () => {
    const store = await start();
    await vi.waitFor(() => expect(store.items().length).toBe(2));
    const arrived: string[] = [];
    store.arrivals.subscribe((n) => arrived.push(n.id));
    hubs[0].push(note('n3'));
    expect(store.items()[0].id).toBe('n3');
    expect(store.unread()).toBe(2);
    expect(arrived).toEqual(['n3']);
    expect(toasts.length).toBe(1);
    // The same one twice (a reconnect replay) is ignored.
    hubs[0].push(note('n3'));
    expect(store.unread()).toBe(2);
  });

  it('marks one or all as read, on the server too', async () => {
    const store = await start();
    await vi.waitFor(() => expect(store.items().length).toBe(2));
    await store.markRead(store.items()[1]);
    expect(api.read).toHaveBeenCalledWith('n2');
    expect(store.unread()).toBe(0);
    hubs[0].push(note('n4'));
    await store.markAllRead();
    expect(api.readAll).toHaveBeenCalled();
    expect(store.unread()).toBe(0);
    expect(store.items().every((n) => n.readAt)).toBe(true);
  });

  it('reloads after a reconnect and shows offline when the connection closes', async () => {
    const store = await start();
    hubs[0].closed?.(new Error('drop'));
    expect(store.live()).toBe(false);
    hubs[0].reconnected?.();
    expect(store.live()).toBe(true);
    await vi.waitFor(() => expect(api.list).toHaveBeenCalledTimes(2));
  });

  it('stops on sign-out and starts again for another tenant', async () => {
    const store = await start();
    session.tenantSignal.set({ id: 't2' });
    TestBed.tick();
    await vi.waitFor(() => expect(hubs.length).toBe(2));
    expect(hubs[0].stopped).toBe(1);
    // Events from the old connection no longer count.
    hubs[0].push(note('old'));
    expect(store.items().some((n) => n.id === 'old')).toBe(false);
    session.userSignal.set(null);
    TestBed.tick();
    await vi.waitFor(() => expect(hubs[1].stopped).toBe(1));
    expect(store.items()).toEqual([]);
    expect(store.unread()).toBe(0);
  });
});
