import { ChangeDetectionStrategy, Component, OnInit, computed, inject, signal } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { AccessApi } from '../../core/api/api-access';
import type { RegisteredDeviceDto, TrustedDeviceDto } from '../../core/api/api-access.types';
import { ErrorMessages, applyServerErrors } from '../../core/errors/error-messages';
import { Notify } from '../../core/errors/notify.service';
import { I18n } from '../../core/i18n/i18n.service';
import { DatePipe, TranslatePipe } from '../../core/i18n/pipes';
import { BranchContext } from '../../core/session/branch-context.service';
import { CanDirective } from '../../core/session/can.directive';
import { SessionService } from '../../core/session/session.service';
import { DataGrid, GridCell } from '../../shared/data-grid/data-grid';
import type { GridColumn } from '../../shared/data-grid/data-grid.types';
import { MkButton } from '../../shared/ui/button';
import { Badge } from '../../shared/ui/chips';
import { ConfirmService } from '../../shared/ui/confirm';
import { MkDialog } from '../../shared/ui/dialog';
import { Field } from '../../shared/ui/form/field';
import { Icon } from '../../shared/ui/icon/icon';
import { MkInput } from '../../shared/ui/input';
import { Page } from '../../shared/ui/page';
import { MkSelect } from '../../shared/ui/select';
import { SubmitButton, SubmitStatus } from '../../shared/ui/submit-button';
import { TrustedBrowser } from './trusted-browser';

interface DeviceRow extends TrustedDeviceDto {
  branchName: string;
  here: boolean;
}

/**
 * Settings → Trusted devices (ADR 0012 §12, the POS area): the registered devices of the branches in
 * the user's scope. People held to trusted devices (by a role or their own setting; never an account
 * owner) sign in only on one of them. Registering shows the device key once; this browser can become
 * the device at once. Revoking ends every session opened on the device.
 */
@Component({
  selector: 'mk-devices-page',
  imports: [ReactiveFormsModule, TranslatePipe, DatePipe, CanDirective, Page, DataGrid, GridCell, Badge, Icon, MkButton, MkDialog, Field, MkInput, MkSelect, SubmitButton],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="'access.devices.title' | t" [subtitle]="'access.devices.hint' | t">
      <button mkActions *mkCan="'identity.devices.create'" type="button" mkButton="filled" (click)="openNew()">
        <mk-icon name="plus" [size]="18" />{{ 'access.devices.new' | t }}
      </button>
      @if (trusted.current(); as here) {
        <div class="here" role="status">
          <mk-icon name="laptop" [size]="18" />
          <span>{{ 'access.devices.trustedHere' | t: { name: here.name } }}</span>
          <button type="button" mkButton="text" size="sm" (click)="forget()">{{ 'access.devices.forget' | t }}</button>
        </div>
      }
      <mk-data-grid
        gridId="access.devices"
        [rows]="rows()"
        [columns]="columns"
        [loading]="loading()"
        [error]="error()"
        [clickable]="false"
        [savedFilters]="null"
        [emptyTitle]="'access.devices.empty' | t"
        [emptyMessage]="'access.devices.emptyHint' | t"
        [emptyActionLabel]="canCreate() ? ('access.devices.new' | t) : null"
        (emptyAction)="openNew()"
        (retry)="load()"
      >
        <ng-template mkCell="name" let-row>
          <span class="name">
            <span dir="auto">{{ row.name }}</span>
            @if (row.here) {
              <mk-badge tone="info">{{ 'access.devices.thisDevice' | t }}</mk-badge>
            }
          </span>
        </ng-template>
        <ng-template mkCell="isActive" let-row>
          <mk-badge [tone]="row.isActive ? 'success' : 'neutral'">{{ 'access.devices.status.' + (row.isActive ? 'active' : 'revoked') | t }}</mk-badge>
        </ng-template>
        <ng-template mkCell="lastUsedAt" let-row>
          @if (row.lastUsedAt) {
            <bdi class="mk-num">{{ row.lastUsedAt | mkDate: 'datetime' }}</bdi>
          } @else {
            <span class="mk-muted">{{ 'access.common.never' | t }}</span>
          }
        </ng-template>
        <ng-template mkCell="actions" let-row>
          @if (row.isActive && canEdit()) {
            <button type="button" mkButton="danger-text" size="sm" (click)="revoke(row)">{{ 'access.devices.revoke' | t }}</button>
          }
        </ng-template>
      </mk-data-grid>
    </mk-page>

    <mk-dialog [(visible)]="registering" [header]="(registered() ? 'access.devices.keyTitle' : 'access.devices.new') | t" width="32rem">
      @if (registered(); as r) {
        <div class="key" data-testid="device-key">
          <p class="mk-body-m">{{ 'access.devices.keyHint' | t }}</p>
          <code dir="ltr" class="key-value">{{ r.deviceKey }}</code>
          <div class="key-actions">
            <button type="button" mkButton="tonal" (click)="copyKey(r.deviceKey)"><mk-icon name="copy" [size]="16" />{{ 'common.copy' | t }}</button>
            <button type="button" mkButton="filled" (click)="trustHere(r)"><mk-icon name="laptop" [size]="16" />{{ 'access.devices.trustHere' | t }}</button>
          </div>
        </div>
      } @else {
        <form [formGroup]="form" (ngSubmit)="register()" class="form" novalidate>
          <p class="mk-body-m mk-muted">{{ 'access.devices.registerHint' | t }}</p>
          <mk-field for="device-branch" [label]="'access.devices.branch' | t" [control]="form.controls.branchId" required>
            <mk-select inputId="device-branch" formControlName="branchId" [options]="branchOptions()" filter />
          </mk-field>
          <mk-field for="device-name" [label]="'access.devices.name' | t" [control]="form.controls.name" required>
            <input mkInput id="device-name" formControlName="name" dir="auto" maxlength="100" [placeholder]="'access.devices.namePlaceholder' | t" />
          </mk-field>
          @if (saveError()) {
            <p class="form-error" role="alert"><mk-icon name="exclamation-circle" [size]="18" />{{ saveError() }}</p>
          }
        </form>
      }
      <ng-container mkDialogFooter>
        @if (registered()) {
          <button type="button" mkButton="text" (click)="registering.set(false)">{{ 'common.done' | t }}</button>
        } @else {
          <button type="button" mkButton="text" (click)="registering.set(false)">{{ 'common.cancel' | t }}</button>
          <mk-submit-button type="button" [status]="status()" (pressed)="register()">{{ 'access.devices.new' | t }}</mk-submit-button>
        }
      </ng-container>
    </mk-dialog>
  `,
  styles: `
    .here { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-block-end: 12px; padding: 8px 14px; border-radius: var(--mk-card-radius); background: var(--mk-info); color: var(--mk-on-info); font: var(--mk-body-m); }
    .here span { flex: 1; }
    .name { display: inline-flex; align-items: center; gap: 8px; flex-wrap: wrap; font-weight: 500; }
    .form, .key { display: grid; gap: 12px; }
    .form p, .key p { margin: 0; }
    .key-value { display: block; padding: 12px; border-radius: 10px; background: var(--mk-surface-container); font-family: ui-monospace, Consolas, monospace; overflow-wrap: anywhere; user-select: all; }
    .key-actions { display: flex; flex-wrap: wrap; gap: 8px; }
    .form-error { display: flex; align-items: center; gap: 8px; color: var(--mk-error); font: var(--mk-body-m); }
  `,
})
export class DevicesPage implements OnInit {
  private readonly api = inject(AccessApi);
  private readonly errors = inject(ErrorMessages);
  private readonly notify = inject(Notify);
  private readonly confirm = inject(ConfirmService);
  private readonly i18n = inject(I18n);
  private readonly session = inject(SessionService);
  private readonly branches = inject(BranchContext);
  protected readonly trusted = inject(TrustedBrowser);
  private readonly fb = inject(FormBuilder).nonNullable;

  protected readonly devices = signal<TrustedDeviceDto[]>([]);
  protected readonly loading = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly canCreate = computed(() => this.session.can('identity.devices.create', 'identity'));
  protected readonly canEdit = computed(() => this.session.can('identity.devices.edit', 'identity'));

  protected readonly registering = signal(false);
  protected readonly registered = signal<RegisteredDeviceDto | null>(null);
  protected readonly status = signal<SubmitStatus>('idle');
  protected readonly saveError = signal<string | null>(null);
  protected readonly form = this.fb.group({
    branchId: this.fb.control<string | null>(null, [Validators.required]),
    name: ['', [Validators.required, Validators.maxLength(100)]],
  });

  protected readonly branchOptions = computed(() => this.branches.activeBranches().map((b) => ({ value: b.id, label: this.i18n.name(b), hint: b.code })));

  protected readonly rows = computed<DeviceRow[]>(() => {
    const here = this.trusted.current()?.deviceId;
    return this.devices().map((d) => ({
      ...d,
      branchName: this.i18n.name(this.branches.branches().find((b) => b.id === d.branchId)) || this.i18n.t('access.devices.unknownBranch'),
      here: d.id === here,
    }));
  });

  protected readonly columns: GridColumn<DeviceRow>[] = [
    { field: 'name', headerKey: 'access.devices.name', mobile: 'title', filter: 'text' },
    { field: 'branchName', headerKey: 'access.devices.branch', mobile: 'subtitle', groupable: true },
    { field: 'registeredAt', headerKey: 'access.devices.registered', type: 'datetime', width: '190px', mobile: 'none' },
    { field: 'lastUsedAt', headerKey: 'access.devices.lastUsed', width: '190px', mobile: 'meta' },
    { field: 'isActive', headerKey: 'common.status', width: '120px', mobile: 'status' },
    { field: 'actions', headerKey: 'common.actions', sortable: false, align: 'end', width: '120px', mobile: 'meta' },
  ];

  async ngOnInit(): Promise<void> {
    await this.load();
  }

  protected async load(): Promise<void> {
    this.loading.set(true);
    this.error.set(null);
    try {
      this.devices.set(await this.api.devices());
    } catch (failure) {
      this.error.set(this.errors.describe(failure));
    } finally {
      this.loading.set(false);
    }
  }

  protected openNew(): void {
    this.registered.set(null);
    this.form.reset({ branchId: this.branches.branch()?.id ?? null, name: '' });
    this.saveError.set(null);
    this.status.set('idle');
    this.registering.set(true);
  }

  protected async register(): Promise<void> {
    this.saveError.set(null);
    if (this.form.invalid) {
      this.form.markAllAsTouched();
      return;
    }
    const v = this.form.getRawValue();
    this.status.set('loading');
    try {
      const result = await this.api.registerDevice({ branchId: v.branchId!, name: v.name.trim() });
      this.devices.update((list) => [...list, result.device].sort((a, b) => a.name.localeCompare(b.name)));
      this.registered.set(result);
      this.status.set('idle');
    } catch (failure) {
      this.status.set('idle');
      if (!applyServerErrors(this.form, failure)) this.saveError.set(this.errors.describe(failure));
    }
  }

  protected async copyKey(key: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(key);
      this.notify.success('access.devices.keyCopied');
    } catch {
      this.notify.info('common.copyFailed');
    }
  }

  protected trustHere(result: RegisteredDeviceDto): void {
    this.trusted.trust({ deviceId: result.device.id, name: result.device.name, tenantId: this.session.tenant()?.id ?? null, key: result.deviceKey });
    this.notify.success('access.devices.trustedHere', { name: result.device.name });
    this.registering.set(false);
  }

  protected forget(): void {
    this.trusted.forget();
    this.notify.info('access.devices.forgotten');
  }

  protected async revoke(device: DeviceRow): Promise<void> {
    const ok = await this.confirm.ask({ titleKey: 'access.devices.revokeTitle', messageKey: 'access.devices.revokeMessage', params: { name: device.name }, acceptKey: 'access.devices.revoke', danger: true });
    if (!ok) return;
    try {
      await this.api.revokeDevice(device.id);
      this.devices.update((list) => list.map((d) => (d.id === device.id ? { ...d, isActive: false, revokedAt: new Date().toISOString() } : d)));
      if (this.trusted.current()?.deviceId === device.id) this.trusted.forget();
      this.notify.success('access.devices.revoked');
    } catch (failure) {
      this.notify.error(failure);
    }
  }
}
