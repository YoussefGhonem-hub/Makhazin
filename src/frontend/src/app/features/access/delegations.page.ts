import { ChangeDetectionStrategy, Component, OnInit, computed, inject, signal } from '@angular/core';
import { FormBuilder, ReactiveFormsModule } from '@angular/forms';
import { AccessApi } from '../../core/api/api-access';
import type { DelegationDto } from '../../core/api/api-access.types';
import { SettingsLookups } from '../../core/api/api-settings';
import { ErrorMessages, applyServerErrors } from '../../core/errors/error-messages';
import { Notify } from '../../core/errors/notify.service';
import { I18n } from '../../core/i18n/i18n.service';
import { DatePipe, TranslatePipe } from '../../core/i18n/pipes';
import { SessionService } from '../../core/session/session.service';
import { DataGrid, GridCell } from '../../shared/data-grid/data-grid';
import type { GridColumn } from '../../shared/data-grid/data-grid.types';
import { UserPicker } from '../../shared/pickers';
import { MkButton } from '../../shared/ui/button';
import { Badge, type BadgeTone } from '../../shared/ui/chips';
import { ConfirmService } from '../../shared/ui/confirm';
import { MkDatePicker } from '../../shared/ui/date-picker';
import { MkDialog } from '../../shared/ui/dialog';
import { Field } from '../../shared/ui/form/field';
import { Icon } from '../../shared/ui/icon/icon';
import { MkInput } from '../../shared/ui/input';
import { Page } from '../../shared/ui/page';
import { MkRadioGroup } from '../../shared/ui/radio';
import { MkSelect } from '../../shared/ui/select';
import { SubmitButton, SubmitStatus } from '../../shared/ui/submit-button';
import { DelegationDraft, DelegationStatus, delegationProblems, delegationRequest, delegationStatus } from './delegation-rules';

interface DelegationRow extends DelegationDto {
  status: DelegationStatus;
  documents: string;
}

const TONES: Record<DelegationStatus, BadgeTone> = { active: 'success', scheduled: 'info', ended: 'neutral', revoked: 'neutral' };

/**
 * Settings → Delegations (ADR 0012 §8): hand one's approvals to a colleague for a period, for every
 * document type or one. The delegate decides with the approver's authority but within their own
 * approval limit, and the creator rule applies to them; the delegation ends by itself. Anyone
 * delegates their own approvals; approval-rule editors may delegate someone else's and see everyone's.
 */
@Component({
  selector: 'mk-delegations-page',
  imports: [ReactiveFormsModule, TranslatePipe, DatePipe, Page, DataGrid, GridCell, Badge, Icon, MkButton, MkDialog, Field, MkInput, MkSelect, MkDatePicker, MkRadioGroup, UserPicker, SubmitButton],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="'access.delegations.title' | t" [subtitle]="'access.delegations.hint' | t">
      <button mkActions type="button" mkButton="filled" (click)="openNew()">
        <mk-icon name="calendar-clock" [size]="18" />{{ 'access.delegations.new' | t }}
      </button>
      <mk-data-grid
        gridId="access.delegations"
        [rows]="rows()"
        [columns]="columns"
        [loading]="loading()"
        [error]="error()"
        [clickable]="false"
        [savedFilters]="null"
        [emptyTitle]="'access.delegations.empty' | t"
        [emptyMessage]="'access.delegations.emptyHint' | t"
        [emptyActionLabel]="'access.delegations.new' | t"
        (emptyAction)="openNew()"
        (retry)="load()"
      >
        @if (canSeeAll()) {
          <mk-radio-group mkGridActions appearance="segmented" inputId="delegations-scope" [value]="scope()" (valueChange)="setScope($any($event))" [options]="scopeOptions()" [ariaLabel]="'access.delegations.title' | t" />
        }
        <ng-template mkCell="who" let-row>
          <span class="who">
            <span dir="auto">{{ name(row.fromUserId, row.fromUserName) }}</span>
            <mk-icon name="arrow-left-right" [size]="14" class="arrow" />
            <span dir="auto" class="to">{{ name(row.toUserId, row.toUserName) }}</span>
          </span>
        </ng-template>
        <ng-template mkCell="period" let-row>
          <bdi class="mk-num">{{ row.startsAt | mkDate: 'datetime' }}</bdi> — <bdi class="mk-num">{{ row.endsAt | mkDate: 'datetime' }}</bdi>
        </ng-template>
        <ng-template mkCell="status" let-row>
          <mk-badge [tone]="tone(row.status)">{{ 'access.delegations.status.' + row.status | t }}</mk-badge>
        </ng-template>
        <ng-template mkCell="actions" let-row>
          @if (canRevoke(row)) {
            <button type="button" mkButton="danger-text" size="sm" (click)="revoke(row)">{{ 'access.delegations.revoke' | t }}</button>
          }
        </ng-template>
      </mk-data-grid>
    </mk-page>

    <mk-dialog [(visible)]="creating" [header]="'access.delegations.new' | t" width="36rem">
      <form [formGroup]="form" (ngSubmit)="create()" class="form" novalidate>
        <mk-field for="del-from" [label]="'access.delegations.from' | t" [hint]="'access.delegations.fromHint' | t" [control]="form.controls.fromUserId">
          <mk-user-picker inputId="del-from" formControlName="fromUserId" [readonly]="!canDelegateOthers()" />
        </mk-field>
        <mk-field for="del-to" [label]="'access.delegations.to' | t" [hint]="'access.delegations.toHint' | t" [control]="form.controls.toUserId" required>
          <mk-user-picker inputId="del-to" formControlName="toUserId" />
        </mk-field>
        <div class="pair">
          <mk-field for="del-start" [label]="'access.delegations.starts' | t" [hint]="'access.delegations.startsHint' | t" [control]="form.controls.startDate">
            <mk-date-picker inputId="del-start" formControlName="startDate" [placeholder]="'access.delegations.startsNow' | t" />
          </mk-field>
          <mk-field for="del-start-time" [label]="'access.delegations.starts' | t">
            <input mkInput id="del-start-time" type="time" formControlName="startTime" dir="ltr" />
          </mk-field>
        </div>
        <div class="pair">
          <mk-field for="del-end" [label]="'access.delegations.ends' | t" [hint]="'access.delegations.endsHint' | t" [control]="form.controls.endDate" required>
            <mk-date-picker inputId="del-end" formControlName="endDate" />
          </mk-field>
          <mk-field for="del-end-time" [label]="'access.delegations.ends' | t">
            <input mkInput id="del-end-time" type="time" formControlName="endTime" dir="ltr" />
          </mk-field>
        </div>
        <mk-field for="del-type" [label]="'access.delegations.documentType' | t">
          <mk-select inputId="del-type" formControlName="documentTypeKey" [options]="typeOptions()" />
        </mk-field>
        <mk-field for="del-reason" [label]="'access.delegations.reason' | t" [control]="form.controls.reason">
          <input mkInput id="del-reason" formControlName="reason" dir="auto" maxlength="500" [placeholder]="'access.delegations.reasonPlaceholder' | t" />
        </mk-field>
        @if (saveError()) {
          <p class="form-error" role="alert"><mk-icon name="exclamation-circle" [size]="18" />{{ saveError() }}</p>
        }
      </form>
      <ng-container mkDialogFooter>
        <button type="button" mkButton="text" (click)="creating.set(false)">{{ 'common.cancel' | t }}</button>
        <mk-submit-button type="button" [status]="status()" (pressed)="create()">{{ 'access.delegations.new' | t }}</mk-submit-button>
      </ng-container>
    </mk-dialog>
  `,
  styles: `
    .who { display: inline-flex; align-items: center; gap: 8px; flex-wrap: wrap; }
    .arrow { color: var(--mk-on-surface-variant); }
    .to { font-weight: 500; }
    .form { display: grid; gap: 12px; }
    .pair { display: grid; gap: 12px; grid-template-columns: minmax(0, 2fr) minmax(0, 1fr); }
    @media (max-width: 479px) { .pair { grid-template-columns: minmax(0, 1fr); } }
    .form-error { display: flex; align-items: center; gap: 8px; margin: 0; color: var(--mk-error); font: var(--mk-body-m); }
  `,
})
export class DelegationsPage implements OnInit {
  private readonly api = inject(AccessApi);
  protected readonly lookups = inject(SettingsLookups);
  private readonly errors = inject(ErrorMessages);
  private readonly notify = inject(Notify);
  private readonly confirm = inject(ConfirmService);
  private readonly i18n = inject(I18n);
  private readonly session = inject(SessionService);
  private readonly fb = inject(FormBuilder).nonNullable;

  protected readonly list = signal<DelegationDto[]>([]);
  protected readonly loading = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly scope = signal<'mine' | 'all'>('mine');
  protected readonly canSeeAll = computed(() => this.session.can('core.approvalRules.view', 'core'));
  protected readonly canDelegateOthers = computed(() => this.session.can('core.approvalRules.edit', 'core'));
  private readonly me = computed(() => this.session.user()?.id ?? null);

  protected readonly creating = signal(false);
  protected readonly status = signal<SubmitStatus>('idle');
  protected readonly saveError = signal<string | null>(null);
  protected readonly form = this.fb.group({
    fromUserId: this.fb.control<string | null>(null),
    toUserId: this.fb.control<string | null>(null),
    startDate: this.fb.control<string | null>(null),
    startTime: this.fb.control<string | null>(null),
    endDate: this.fb.control<string | null>(null),
    endTime: this.fb.control<string | null>(null),
    documentTypeKey: this.fb.control<string | null>(null),
    reason: [''],
  });

  protected readonly scopeOptions = computed(() => [
    { value: 'mine' as const, label: this.i18n.t('access.delegations.mine') },
    { value: 'all' as const, label: this.i18n.t('access.delegations.all') },
  ]);

  protected readonly typeOptions = computed(() => [
    { value: null, label: this.i18n.t('access.delegations.allTypes') },
    ...this.lookups.documentTypes().filter((t) => t.supportsApproval).map((t) => ({ value: t.key, label: this.i18n.name(t) })),
  ]);

  protected readonly rows = computed<DelegationRow[]>(() => {
    const now = new Date();
    return this.list().map((d) => ({
      ...d,
      status: delegationStatus(d, now),
      documents: d.documentTypeKey ? this.i18n.name(this.lookups.documentType(d.documentTypeKey)) || d.documentTypeKey : this.i18n.t('access.delegations.allTypes'),
    }));
  });

  protected readonly columns: GridColumn<DelegationRow>[] = [
    { field: 'who', headerKey: 'access.delegations.to', value: (r) => `${r.fromUserName ?? ''} → ${r.toUserName ?? ''}`, mobile: 'title' },
    { field: 'documents', headerKey: 'access.delegations.documentType', mobile: 'subtitle' },
    { field: 'period', headerKey: 'access.delegations.period', value: (r) => r.startsAt, mobile: 'meta' },
    { field: 'reason', headerKey: 'access.delegations.reason', mobile: 'meta' },
    { field: 'status', headerKey: 'common.status', mobile: 'status', width: '130px' },
    { field: 'actions', headerKey: 'common.actions', sortable: false, align: 'end', width: '140px', mobile: 'meta' },
  ];

  async ngOnInit(): Promise<void> {
    void this.lookups.load();
    await this.load();
  }

  protected async load(): Promise<void> {
    this.loading.set(true);
    this.error.set(null);
    try {
      this.list.set(await this.api.delegations(this.scope() === 'all'));
    } catch (failure) {
      this.error.set(this.errors.describe(failure));
    } finally {
      this.loading.set(false);
    }
  }

  protected setScope(scope: 'mine' | 'all'): void {
    this.scope.set(scope);
    void this.load();
  }

  protected name(id: string, name: string | null): string {
    return id === this.me() ? `${name ?? ''} (${this.i18n.t('access.delegations.self')})` : (name ?? '');
  }

  protected tone(status: DelegationStatus): BadgeTone {
    return TONES[status];
  }

  protected canRevoke(row: DelegationRow): boolean {
    if (row.status === 'ended' || row.status === 'revoked') return false;
    return row.fromUserId === this.me() || row.toUserId === this.me() || this.canDelegateOthers();
  }

  protected openNew(): void {
    this.form.reset({ fromUserId: this.me(), toUserId: null, startDate: null, startTime: null, endDate: null, endTime: null, documentTypeKey: null, reason: '' });
    this.saveError.set(null);
    this.status.set('idle');
    this.creating.set(true);
  }

  protected async create(): Promise<void> {
    this.saveError.set(null);
    const draft = this.form.getRawValue() as DelegationDraft;
    const now = new Date();
    const problems = delegationProblems(draft, this.me(), now);
    if (problems.length) {
      for (const problem of problems) {
        const control = this.form.controls[problem.field];
        control.setErrors({ server: problem.code });
        control.markAsTouched();
      }
      return;
    }
    this.status.set('loading');
    try {
      const saved = await this.api.delegate(delegationRequest(draft, this.me(), now));
      this.list.update((list) => [saved, ...list]);
      this.status.set('success');
      this.creating.set(false);
      this.notify.success('access.delegations.created', { name: saved.toUserName ?? '' });
    } catch (failure) {
      this.status.set('idle');
      if (!applyServerErrors(this.form, failure)) this.saveError.set(this.errors.describe(failure));
    }
  }

  protected async revoke(row: DelegationRow): Promise<void> {
    const ok = await this.confirm.ask({ titleKey: 'access.delegations.revokeTitle', messageKey: 'access.delegations.revokeMessage', params: { name: row.toUserName ?? '' }, acceptKey: 'access.delegations.revoke', danger: true });
    if (!ok) return;
    try {
      await this.api.revokeDelegation(row.id);
      this.list.update((list) => list.map((d) => (d.id === row.id ? { ...d, revokedAt: new Date().toISOString(), isActive: false } : d)));
      this.notify.success('access.delegations.revoked');
    } catch (failure) {
      this.notify.error(failure);
    }
  }
}
