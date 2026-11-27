import { ChangeDetectionStrategy, Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { PosApi } from '../../../../core/api/api-pos';
import type { CustomerLookupDto, SnapshotCustomer } from '../../../../core/api/api-pos.types';
import { ErrorMessages } from '../../../../core/errors/error-messages';
import { TranslatePipe } from '../../../../core/i18n/pipes';
import { MkButton } from '../../../../shared/ui/button';
import { MkDialog, MkDialogFooter } from '../../../../shared/ui/dialog';
import { Icon } from '../../../../shared/ui/icon/icon';
import { MkInput } from '../../../../shared/ui/input';
import { Pressable } from '../../../../shared/ui/pressable';
import { TillData } from '../data/till-data';
import { TillDevice } from '../data/till-device';
import { TillQueue } from '../data/till-queue';
import { TillSession } from '../data/till-session';
import type { CartCustomer } from '../sale/cart';
import { customerItem } from '../sale/sync-items';
import { TillCart } from '../state/till-cart';
import { newClientId, TillContext } from '../state/till-context';
import { TillUi } from '../state/till-ui';

function asCart(c: SnapshotCustomer | CustomerLookupDto, pending = false): CartCustomer {
  return {
    id: c.id,
    nameAr: c.nameAr,
    nameEn: c.nameEn,
    mobile: c.mobile ?? c.phone ?? null,
    taxNumber: c.taxNumber ?? null,
    partnerGroupId: 'partnerGroupId' in c ? c.partnerGroupId : null,
    pending,
  };
}

/**
 * The sale's customer (F3, ADR 0015 §6): found by mobile in the cached customers (Egyptian and Saudi forms alike), online on the server
 * when the cache is truncated or has none; or created at the till (online at once with a client id, offline as a `Customer` sync item
 * whose client id the sale names). A known customer may leave a balance; a walk-in pays in full.
 */
@Component({
  selector: 'mk-till-customer-dialog',
  imports: [MkDialog, MkDialogFooter, MkButton, MkInput, Pressable, Icon, TranslatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-dialog [visible]="ui.dialog() === 'customer'" [header]="'pos.till.customer.title' | t" width="30rem" (closed)="ui.close('customer')">
      <form class="find" (submit)="$event.preventDefault(); find()">
        <label class="mk-field grow">
          <span class="mk-field__label">{{ 'pos.till.customer.mobile' | t }}</span>
          <input mkInput id="till-customer-mobile" type="tel" inputmode="tel" dir="ltr" autocomplete="off" [value]="mobile()" (input)="mobile.set($any($event.target).value)" />
        </label>
        <button mkButton="tonal" type="submit" [loading]="searching()" [disabled]="!mobile().trim()"><mk-icon name="search" [size]="18" />{{ 'pos.till.customer.find' | t }}</button>
      </form>
      @if (searched()) {
        @if (results().length) {
          <ul class="results">
            @for (c of results(); track c.id) {
              <li class="person" mkPressable (pressed)="pick(c)">
                <span class="name" dir="auto">{{ ctx.name(c) }}</span>
                <span class="small"><bdi dir="ltr">{{ c.code }}</bdi> · <bdi dir="ltr">{{ c.mobile ?? c.phone }}</bdi></span>
                @if (!c.isActive) {
                  <span class="small warn">{{ 'pos.till.customer.inactive' | t }}</span>
                }
              </li>
            }
          </ul>
        } @else {
          <p class="hint">{{ (onlineChecked() ? 'pos.till.customer.none' : 'pos.till.customer.noneOffline') | t }}</p>
        }
      }
      @if (creating()) {
        <h3>{{ 'pos.till.customer.new' | t }}</h3>
        <label class="mk-field">
          <span class="mk-field__label">{{ 'pos.till.customer.name' | t }}</span>
          <input mkInput id="till-customer-name" dir="auto" maxlength="200" [value]="name()" (input)="name.set($any($event.target).value)" />
        </label>
        @if (!ctx.online()) {
          <p class="hint"><mk-icon name="wifi-off" [size]="16" />{{ 'pos.till.customer.offlineCreate' | t }}</p>
        }
      }
      @if (error()) {
        <p class="error" role="alert">{{ error() }}</p>
      }
      <ng-container mkDialogFooter>
        @if (cart.state().customer) {
          <button mkButton="text" type="button" (click)="walkIn()">{{ 'pos.till.customer.walkIn' | t }}</button>
        }
        @if (creating()) {
          <button mkButton="filled" type="button" [loading]="busy()" [disabled]="!name().trim() || !mobile().trim()" (click)="create()">{{ 'pos.till.customer.create' | t }}</button>
        } @else {
          <button mkButton="outlined" type="button" (click)="creating.set(true)"><mk-icon name="user-plus" [size]="18" />{{ 'pos.till.customer.new' | t }}</button>
        }
      </ng-container>
    </mk-dialog>
  `,
  styles: `
    .find { display: flex; gap: 8px; align-items: flex-end; }
    .grow { flex: 1; }
    .results { list-style: none; margin: 12px 0 0; padding: 0; display: grid; gap: 6px; }
    .person { display: grid; gap: 2px; padding: 10px 12px; min-block-size: 48px; border-radius: var(--mk-card-radius); background: var(--mk-surface-container-low); border: 1px solid var(--mk-outline-variant); cursor: pointer; }
    .name { font: var(--mk-title-s); }
    .small { font: var(--mk-body-s); color: var(--mk-on-surface-variant); }
    .warn { color: var(--mk-tertiary); }
    .hint { display: flex; gap: 6px; align-items: center; color: var(--mk-on-surface-variant); margin: 12px 0 0; }
    h3 { margin: 16px 0 8px; font: var(--mk-title-s); }
    .error { color: var(--mk-error); margin: 8px 0 0; }
  `,
})
export class TillCustomerDialog {
  protected readonly ui = inject(TillUi);
  protected readonly ctx = inject(TillContext);
  protected readonly cart = inject(TillCart);
  private readonly data = inject(TillData);
  private readonly api = inject(PosApi);
  private readonly device = inject(TillDevice);
  private readonly session = inject(TillSession);
  private readonly queue = inject(TillQueue);
  private readonly errors = inject(ErrorMessages);

  protected readonly mobile = signal('');
  protected readonly name = signal('');
  protected readonly results = signal<(SnapshotCustomer | CustomerLookupDto)[]>([]);
  protected readonly searched = signal(false);
  protected readonly searching = signal(false);
  protected readonly onlineChecked = signal(false);
  protected readonly creating = signal(false);
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);
  private readonly truncated = computed(() => this.ctx.config()?.customersTruncated ?? false);

  constructor() {
    effect(() => {
      if (this.ui.dialog() !== 'customer') return;
      untracked(() => {
        this.mobile.set(this.cart.state().customer?.mobile ?? '');
        this.name.set('');
        this.results.set([]);
        this.searched.set(false);
        this.creating.set(false);
        this.error.set(null);
      });
    });
  }

  protected async find(): Promise<void> {
    const phone = this.mobile().trim();
    if (!phone || this.searching()) return;
    this.error.set(null);
    this.onlineChecked.set(false);
    let found: (SnapshotCustomer | CustomerLookupDto)[] = this.data.customersByMobile(phone);
    if ((found.length === 0 || this.truncated()) && this.ctx.online()) {
      this.searching.set(true);
      try {
        if (await this.session.ensureOnline()) {
          const online = await this.api.customersByPhone(this.device.credentials(), phone);
          this.onlineChecked.set(true);
          const known = new Set(found.map((c) => c.id));
          found = [...found, ...online.filter((c) => !known.has(c.id))];
        }
      } catch (error) {
        this.error.set(this.errors.describe(error));
      } finally {
        this.searching.set(false);
      }
    }
    this.results.set(found);
    this.searched.set(true);
    if (found.length === 0) this.creating.set(true);
  }

  protected async pick(c: SnapshotCustomer | CustomerLookupDto): Promise<void> {
    const cached = 'partnerGroupId' in c ? c : await this.data.rememberCustomer(c);
    this.cart.setCustomer(asCart(cached));
    this.ui.close('customer');
  }

  protected walkIn(): void {
    this.cart.setCustomer(null);
    this.ui.close('customer');
  }

  protected async create(): Promise<void> {
    const name = this.name().trim();
    const mobile = this.mobile().trim();
    if (!name || !mobile || this.busy()) return;
    this.busy.set(true);
    this.error.set(null);
    const clientId = newClientId();
    try {
      if (this.ctx.online() && (await this.session.ensureOnline())) {
        try {
          const created = await this.api.createCustomer(this.device.credentials(), { name, mobile, clientId });
          await this.pick(created);
          return;
        } catch (error) {
          if ((error as { status?: number }).status !== 0) throw error;
        }
      }
      // Offline: a Customer item; the sale names its client id.
      await this.queue.enqueue(customerItem(await this.ctx.stamp(clientId), name, mobile), { label: name });
      this.cart.setCustomer({ id: clientId, nameAr: name, nameEn: name, mobile, taxNumber: null, partnerGroupId: null, pending: true });
      this.ui.close('customer');
    } catch (error) {
      this.error.set(this.errors.describe(error));
    } finally {
      this.busy.set(false);
    }
  }
}
