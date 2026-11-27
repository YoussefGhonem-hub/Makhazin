import { ChangeDetectionStrategy, Component, OnInit, computed, inject, signal } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { AuditApi, AuditQuery } from '../../../core/api/api-documents';
import { SettingsLookups } from '../../../core/api/api-settings';
import type { AuditEntryDto } from '../../../core/api/api-types';
import { ErrorMessages } from '../../../core/errors/error-messages';
import { I18n } from '../../../core/i18n/i18n.service';
import { DatePipe, DigitsPipe, TranslatePipe } from '../../../core/i18n/pipes';
import { DataGrid, GridCell } from '../../../shared/data-grid/data-grid';
import type { GridColumn, GridState } from '../../../shared/data-grid/data-grid.types';
import type { DateRange } from '../../../shared/ui/calendar';
import { Badge, BadgeTone } from '../../../shared/ui/chips';
import { MkDateRangePicker } from '../../../shared/ui/date-picker';
import { MkDialog } from '../../../shared/ui/dialog';
import { Field } from '../../../shared/ui/form/field';
import { Page } from '../../../shared/ui/page';
import { MkSelect } from '../../../shared/ui/select';
import { FieldChange, fieldLabel, parseChanges } from './audit-changes';

const ACTIONS = ['Created', 'Updated', 'Deleted', 'SoftDeleted', 'Restored'] as const;
/**
 * The readable summary entries of access and approvals changes (ADR 0012 §10), besides the row-level
 * ones; their names come from the owning catalog (`access.audit.actions.<action>`).
 */
const SUMMARY_ACTIONS = [
  'RoleCreated',
  'RoleChanged',
  'RoleCopied',
  'RoleReset',
  'RoleDeleted',
  'RoleLimitsChanged',
  'UserRolesChanged',
  'UserScopeChanged',
  'DeviceRestrictionChanged',
  'ConflictRuleCreated',
  'ConflictRuleChanged',
  'ConflictRuleDeleted',
  'SecuritySettingsChanged',
  'DeviceRegistered',
  'DeviceRevoked',
  'ApprovalSettingsChanged',
  'ApprovalsDelegated',
  'DelegationRevoked',
] as const;
const ACTION_TONES: Record<string, BadgeTone> = { Created: 'success', Updated: 'info', Deleted: 'danger', SoftDeleted: 'warning', Restored: 'neutral' };
/** Record types the audit log commonly holds (the list also learns from what it shows). */
const KNOWN_TYPES = [
  'Company',
  'Branch',
  'Role',
  'Membership',
  'NumberSeries',
  'ApprovalRule',
  'PrintTemplate',
  'CustomFieldDefinition',
  'TerminologyOverride',
  'SampleRequest',
  'SampleFulfilment',
  'TenantUser',
  'UserScope',
  'RoleConflictRule',
  'AccessSettings',
  'TrustedDevice',
  'ApprovalSettings',
  'ApprovalDelegation',
];

/** The day after an ISO date (the API's `to` is exclusive). */
function nextDay(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d + 1).toISOString();
}

function startOf(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d).toISOString();
}

/**
 * Settings → Audit log (core.audit.view): every change to the tenant's records — who, when, what,
 * from which address — filtered by period, person, record type and action, newest first. A row
 * opens the changes field by field (before → after). Other screens link here with query parameters
 * (`?userId=`, `?entityType=`, `?entityId=`, `?action=`): a person's access changes, a role's history.
 */
@Component({
  selector: 'mk-audit-page',
  imports: [TranslatePipe, DatePipe, DigitsPipe, Page, DataGrid, GridCell, Badge, MkDialog, MkSelect, MkDateRangePicker, Field],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="'nav.audit' | t" [subtitle]="'audit.hint' | t" width="wide">
      <div class="filters mk-panel" role="search" [attr.aria-label]="'audit.filters' | t">
        <mk-field for="audit-period" [label]="'audit.period' | t">
          <mk-date-range-picker inputId="audit-period" [value]="period()" (valueChange)="setPeriod($event)" />
        </mk-field>
        <mk-field for="audit-user" [label]="'audit.user' | t">
          <mk-select inputId="audit-user" [options]="lookups.userOptions()" [value]="userId()" (valueChange)="setUser($any($event))" filter clearable [placeholder]="'audit.anyone' | t" />
        </mk-field>
        <mk-field for="audit-type" [label]="'audit.entityType' | t">
          <mk-select inputId="audit-type" [options]="typeOptions()" [value]="entityType()" (valueChange)="setType($any($event))" filter clearable [placeholder]="'audit.anyType' | t" />
        </mk-field>
        <mk-field for="audit-action" [label]="'audit.action' | t">
          <mk-select inputId="audit-action" [options]="actionOptions()" [value]="action()" (valueChange)="setAction($any($event))" filter clearable [placeholder]="'audit.anyAction' | t" />
        </mk-field>
        @if (entityId()) {
          <div class="record" data-testid="audit-record">
            <span class="record-label">{{ 'access.audit.record' | t }}</span>
            <code dir="ltr" class="id">{{ short(entityId()!) }}</code>
            <button type="button" class="mk-btn mk-btn--text mk-btn--sm" (click)="setEntity(null)">{{ 'access.audit.clearRecord' | t }}</button>
          </div>
        }
      </div>
      <mk-data-grid
        gridId="audit"
        [rows]="entries()"
        [columns]="columns()"
        [loading]="loading()"
        [error]="error()"
        [serverSide]="true"
        [totalRecords]="total()"
        [pageSize]="pageSize()"
        [searchable]="false"
        [savedFilters]="null"
        [emptyTitle]="'audit.empty' | t"
        (stateChange)="onState($event)"
        (retry)="load()"
        (rowClick)="open($event)"
      >
        <ng-template mkCell="action" let-row>
          <mk-badge [tone]="tone($any(row).action)">{{ actionLabel($any(row).action) }}</mk-badge>
        </ng-template>
        <ng-template mkCell="entityId" let-row>
          <code dir="ltr" class="id">{{ short($any(row).entityId) }}</code>
        </ng-template>
      </mk-data-grid>
    </mk-page>

    <mk-dialog [(visible)]="detailOpen" kind="drawer" [header]="'audit.details' | t" width="34rem">
      @if (selected(); as entry) {
        <dl class="mk-key-values facts">
          <dt>{{ 'audit.when' | t }}</dt>
          <dd><bdi class="mk-num">{{ entry.occurredAt | mkDate: 'datetime' }}</bdi></dd>
          <dt>{{ 'audit.user' | t }}</dt>
          <dd>{{ userName(entry) }}</dd>
          <dt>{{ 'audit.action' | t }}</dt>
          <dd><mk-badge [tone]="tone(entry.action)">{{ actionLabel(entry.action) }}</mk-badge></dd>
          <dt>{{ 'audit.entityType' | t }}</dt>
          <dd dir="ltr" class="ltr">{{ entry.entityType }}</dd>
          <dt>{{ 'audit.entityId' | t }}</dt>
          <dd><code dir="ltr" class="id">{{ entry.entityId }}</code></dd>
          @if (entry.summary) {
            <dt>{{ 'audit.summary' | t }}</dt>
            <dd dir="auto">{{ entry.summary }}</dd>
          }
          @if (entry.ipAddress) {
            <dt>{{ 'audit.ip' | t }}</dt>
            <dd><bdi dir="ltr">{{ entry.ipAddress | mkDigits }}</bdi></dd>
          }
          @if (entry.deviceId) {
            <dt>{{ 'audit.device' | t }}</dt>
            <dd><code dir="ltr" class="id">{{ entry.deviceId }}</code></dd>
          }
        </dl>
        <h3 class="changes-title">{{ 'audit.changes' | t }}</h3>
        @if (changes().length) {
          <table class="diff" data-testid="audit-diff">
            <thead>
              <tr>
                <th scope="col">{{ 'audit.field' | t }}</th>
                <th scope="col">{{ 'audit.before' | t }}</th>
                <th scope="col">{{ 'audit.after' | t }}</th>
              </tr>
            </thead>
            <tbody>
              @for (change of changes(); track change.field) {
                <tr [class]="'kind-' + change.kind">
                  <th scope="row" dir="ltr">{{ label(change) }}</th>
                  <td class="before"><bdi dir="auto">{{ change.before ?? '—' }}</bdi></td>
                  <td class="after"><bdi dir="auto">{{ change.after ?? '—' }}</bdi></td>
                </tr>
              }
            </tbody>
          </table>
        } @else {
          <p class="mk-muted">{{ 'audit.noChanges' | t }}</p>
        }
      }
    </mk-dialog>
  `,
  styles: `
    .filters { display: grid; gap: 12px; grid-template-columns: repeat(auto-fit, minmax(min(220px, 100%), 1fr)); padding: 12px; margin-block-end: 12px; }
    .record { grid-column: 1 / -1; display: flex; align-items: center; gap: 8px; flex-wrap: wrap; font: var(--mk-body-m); }
    .record-label { font: var(--mk-label-l); color: var(--mk-on-surface-variant); }
    .id { font-family: ui-monospace, Consolas, monospace; font-size: 0.86em; color: var(--mk-on-surface-variant); overflow-wrap: anywhere; }
    .ltr { text-align: start; }
    .facts { margin-block-end: 16px; }
    .changes-title { margin: 0 0 8px; font: var(--mk-title-s); }
    .diff { inline-size: 100%; border-collapse: collapse; font: var(--mk-body-m); }
    .diff th, .diff td { padding: 6px 8px; border-block-end: 1px solid var(--mk-outline-variant); text-align: start; vertical-align: top; overflow-wrap: anywhere; }
    .diff thead th { font: var(--mk-label-m); color: var(--mk-on-surface-variant); background: var(--mk-panel); }
    .diff tbody th { font: var(--mk-label-m); font-weight: 600; color: var(--mk-on-surface); white-space: nowrap; }
    .before { color: var(--mk-on-surface-variant); }
    .kind-changed .before bdi { text-decoration: line-through; text-decoration-color: color-mix(in srgb, var(--mk-error) 60%, transparent); }
    .kind-changed .after, .kind-set .after { color: var(--mk-on-success); background: color-mix(in srgb, var(--mk-success) 55%, transparent); }
    .kind-cleared .before { color: var(--mk-on-danger); background: color-mix(in srgb, var(--mk-danger) 55%, transparent); }
  `,
})
export class AuditPage implements OnInit {
  private readonly api = inject(AuditApi);
  protected readonly lookups = inject(SettingsLookups);
  private readonly i18n = inject(I18n);
  private readonly errors = inject(ErrorMessages);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);

  protected readonly entries = signal<AuditEntryDto[]>([]);
  protected readonly total = signal(0);
  protected readonly loading = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly page = signal(1);
  protected readonly pageSize = signal(50);
  protected readonly period = signal<DateRange | null>(null);
  protected readonly userId = signal<string | null>(null);
  protected readonly entityType = signal<string | null>(null);
  protected readonly action = signal<string | null>(null);
  protected readonly entityId = signal<string | null>(null);
  protected readonly detailOpen = signal(false);
  protected readonly selected = signal<AuditEntryDto | null>(null);
  protected readonly changes = computed<FieldChange[]>(() => parseChanges(this.selected()?.changes));
  private readonly seenTypes = signal<string[]>([]);
  private sequence = 0;

  protected readonly typeOptions = computed(() => [...new Set([...KNOWN_TYPES, ...this.seenTypes()])].sort().map((t) => ({ value: t, label: t })));
  protected readonly actionOptions = computed(() => [...ACTIONS, ...SUMMARY_ACTIONS].map((a) => ({ value: a, label: this.actionLabel(a) })));

  protected readonly columns = computed<GridColumn<AuditEntryDto>[]>(() => [
    { field: 'occurredAt', headerKey: 'audit.when', type: 'datetime', width: '190px', mobile: 'meta', sortable: false },
    { field: 'userName', headerKey: 'audit.user', value: (e) => this.userName(e), mobile: 'subtitle', sortable: false },
    { field: 'action', headerKey: 'audit.action', width: '140px', mobile: 'status', sortable: false },
    { field: 'entityType', headerKey: 'audit.entityType', mobile: 'title', ltr: true, sortable: false },
    { field: 'entityId', headerKey: 'audit.entityId', mobile: 'none', sortable: false },
    { field: 'summary', headerKey: 'audit.summary', value: (e) => e.summary ?? this.i18n.t('audit.fieldCount', { count: parseChanges(e.changes).length }), mobile: 'meta', sortable: false },
  ]);

  async ngOnInit(): Promise<void> {
    void this.lookups.load();
    const params = this.route.snapshot.queryParamMap;
    this.userId.set(params.get('userId'));
    this.entityType.set(params.get('entityType'));
    this.entityId.set(params.get('entityId'));
    this.action.set(params.get('action'));
    await this.load();
  }

  protected async load(): Promise<void> {
    const id = ++this.sequence;
    const period = this.period();
    const query: AuditQuery = {
      page: this.page(),
      pageSize: this.pageSize(),
      userId: this.userId(),
      entityType: this.entityType(),
      entityId: this.entityId(),
      action: this.action(),
      from: period?.from ? startOf(period.from) : null,
      to: period?.to ? nextDay(period.to) : null,
    };
    this.loading.set(true);
    this.error.set(null);
    try {
      const result = await this.api.list(query);
      if (id !== this.sequence) return;
      this.entries.set(result.items);
      this.total.set(result.total);
      this.seenTypes.update((seen) => [...new Set([...seen, ...result.items.map((e) => e.entityType)])]);
    } catch (failure) {
      if (id === this.sequence) this.error.set(this.errors.describe(failure));
    } finally {
      if (id === this.sequence) this.loading.set(false);
    }
  }

  protected onState(state: GridState): void {
    if (state.page === this.page() && state.pageSize === this.pageSize()) return;
    this.page.set(state.page);
    this.pageSize.set(state.pageSize);
    void this.load();
  }

  private refilter(): void {
    this.page.set(1);
    void this.load();
  }

  protected setPeriod(range: DateRange | null): void {
    this.period.set(range && (range.from || range.to) ? range : null);
    this.refilter();
  }

  protected setUser(id: string | null): void {
    this.userId.set(id);
    this.refilter();
  }

  protected setType(type: string | null): void {
    this.entityType.set(type);
    this.refilter();
  }

  protected setAction(action: string | null): void {
    this.action.set(action);
    this.refilter();
  }

  protected setEntity(id: string | null): void {
    this.entityId.set(id);
    void this.router.navigate([], { queryParams: { entityId: id }, queryParamsHandling: 'merge', replaceUrl: true });
    this.refilter();
  }

  protected open(entry: AuditEntryDto): void {
    this.selected.set(entry);
    this.detailOpen.set(true);
  }

  protected userName(entry: AuditEntryDto): string {
    if (entry.userName) return entry.userName;
    const known = this.lookups.users().find((u) => u.id === entry.userId);
    return known?.displayName ?? (entry.userId ? this.i18n.t('audit.unknownUser') : this.i18n.t('audit.system'));
  }

  protected actionLabel(action: string): string {
    // The core wording, or the owning module's (`sales.audit.actions.<action>`).
    const key = this.i18n.find(`audit.actions.${action}`);
    return key ? this.i18n.t(key) : action;
  }

  protected tone(action: string): BadgeTone {
    return ACTION_TONES[action] ?? 'neutral';
  }

  protected short(id: string): string {
    return id.length > 13 ? `${id.slice(0, 8)}…` : id;
  }

  protected label(change: FieldChange): string {
    return fieldLabel(change.field);
  }
}
