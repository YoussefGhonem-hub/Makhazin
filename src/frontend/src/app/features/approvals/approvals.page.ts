import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router } from '@angular/router';
import { UsersApi } from '../../core/api/api';
import { ApprovalsApi, DocumentsApi } from '../../core/api/api-documents';
import type { InboxItemDto } from '../../core/api/api-types';
import { ErrorMessages } from '../../core/errors/error-messages';
import { Notify } from '../../core/errors/notify.service';
import { I18n } from '../../core/i18n/i18n.service';
import { DatePipe, DigitsPipe, MoneyPipe, NamePipe, TranslatePipe } from '../../core/i18n/pipes';
import { BranchContext } from '../../core/session/branch-context.service';
import { DataGrid, GridCell } from '../../shared/data-grid/data-grid';
import type { GridColumn } from '../../shared/data-grid/data-grid.types';
import { documentRoute } from '../../shared/document/lifecycle';
import { MkAutocomplete } from '../../shared/ui/autocomplete';
import { MkButton } from '../../shared/ui/button';
import { MkDialog, MkDialogFooter } from '../../shared/ui/dialog';
import { Field } from '../../shared/ui/form/field';
import { Icon } from '../../shared/ui/icon/icon';
import { MkInput } from '../../shared/ui/input';
import type { MenuItem } from '../../shared/ui/menu';
import type { SelectOption } from '../../shared/ui/options';
import { Page } from '../../shared/ui/page';
import { ApprovalsBadge } from '../../shell/approvals-badge';

type Decision = 'approve' | 'reject' | 'reassign';

/**
 * The approvals inbox (`/approvals`): every request waiting for the user, oldest first — the
 * document, amount, rule, step and who asked. Approve (with an optional comment) or reject (with a
 * reason) right here, open the document, or hand the step to someone else.
 */
@Component({
  selector: 'mk-approvals-page',
  imports: [ReactiveFormsModule, TranslatePipe, DatePipe, DigitsPipe, MoneyPipe, NamePipe, Page, DataGrid, GridCell, MkButton, MkDialog, MkDialogFooter, MkInput, MkAutocomplete, Field, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="'nav.approvals' | t" [subtitle]="subtitle()" width="wide">
      <mk-data-grid
        gridId="approvals.inbox"
        [rows]="items()"
        [columns]="columns()"
        [loading]="loading()"
        [error]="error()"
        dataKey="requestId"
        [savedFilters]="null"
        [rowActions]="actions"
        [emptyTitle]="'approvals.emptyTitle' | t"
        [emptyMessage]="'approvals.emptyMessage' | t"
        (rowClick)="open($event)"
        (retry)="load()"
      >
        <ng-template mkCell="document" let-row>
          <span class="doc">
            <span class="type">{{ { nameAr: $any(row).typeNameAr, nameEn: $any(row).typeNameEn } | mkName }}</span>
            <bdi dir="ltr" class="ref">{{ $any(row).documentReference | mkDigits }}</bdi>
          </span>
        </ng-template>
        <ng-template mkCell="amount" let-row>
          @if ($any(row).amount !== null) {
            <bdi dir="ltr" class="mk-num nowrap">{{ $any(row).amount | mkMoney: currency() }}</bdi>
          }
        </ng-template>
        <ng-template mkCell="step" let-row><span class="nowrap">{{ 'approvals.stepOf' | t: { step: $any(row).step, of: $any(row).stepCount } }}</span></ng-template>
        <ng-template mkCell="waitingSince" let-row><bdi class="nowrap">{{ $any(row).waitingSince ?? $any(row).requestedAt | mkDate: 'relative' }}</bdi></ng-template>
        <ng-template mkCell="decide" let-row>
          <!-- The row opens the document; these buttons decide without opening it. -->
          <!-- eslint-disable-next-line @angular-eslint/template/click-events-have-key-events, @angular-eslint/template/interactive-supports-focus -->
          <span class="decide" (click)="$event.stopPropagation()">
            <button type="button" mkButton="danger-text" size="sm" (click)="ask('reject', $any(row))">{{ 'document.actions.reject' | t }}</button>
            <button type="button" mkButton="filled" size="sm" (click)="ask('approve', $any(row))"><mk-icon name="check" />{{ 'document.actions.approve' | t }}</button>
          </span>
        </ng-template>
      </mk-data-grid>
    </mk-page>

    <mk-dialog [visible]="decision() !== null" (visibleChange)="!$event && decision.set(null)" [header]="dialogTitle() | t: { number: current()?.documentReference ?? '' }" width="30rem">
      <form id="mk-decide" class="form" [formGroup]="form" (ngSubmit)="decide()" novalidate>
        @if (current(); as item) {
          <p class="summary">
            {{ { nameAr: item.typeNameAr, nameEn: item.typeNameEn } | mkName }} <bdi dir="ltr">{{ item.documentReference | mkDigits }}</bdi>
            @if (item.amount !== null) {
              · <bdi dir="ltr" class="mk-num">{{ item.amount | mkMoney: currency() }}</bdi>
            }
            · {{ 'approvals.requestedBy' | t: { name: item.requestedByName || '—' } }}
          </p>
        }
        @if (decision() === 'reassign') {
          <mk-field for="reassign-user" [label]="'approvals.reassignTo' | t" [control]="form.controls.userId" required>
            <mk-autocomplete inputId="reassign-user" formControlName="userId" [search]="findPeople" [placeholder]="'approvals.searchPeople' | t" />
          </mk-field>
        } @else {
          <mk-field for="decide-text" [label]="(decision() === 'approve' ? 'document.commentOptional' : 'document.reason') | t" [control]="form.controls.text" [required]="decision() === 'reject'">
            <textarea mkInput autosize id="decide-text" formControlName="text" rows="3" dir="auto"></textarea>
          </mk-field>
        }
      </form>
      <ng-container mkDialogFooter>
        <button type="button" mkButton="text" (click)="decision.set(null)">{{ 'common.cancel' | t }}</button>
        <button type="submit" form="mk-decide" [mkButton]="decision() === 'reject' ? 'danger' : 'filled'" [loading]="busy()">{{ dialogAction() | t }}</button>
      </ng-container>
    </mk-dialog>
  `,
  styles: `
    .doc { display: inline-flex; flex-wrap: wrap; align-items: baseline; gap: 4px 8px; }
    .type { color: var(--mk-on-surface-variant); }
    .ref { font-weight: 600; }
    .decide { display: inline-flex; gap: 6px; justify-content: flex-end; white-space: nowrap; }
    .nowrap { white-space: nowrap; }
    .form { display: grid; gap: 12px; }
    .summary { margin: 0; font: var(--mk-body-m); color: var(--mk-on-surface-variant); }
  `,
})
export class ApprovalsPage {
  private readonly api = inject(ApprovalsApi);
  private readonly badge = inject(ApprovalsBadge);
  private readonly documents = inject(DocumentsApi);
  private readonly users = inject(UsersApi);
  private readonly router = inject(Router);
  private readonly i18n = inject(I18n);
  private readonly errors = inject(ErrorMessages);
  private readonly notify = inject(Notify);
  private readonly branches = inject(BranchContext);

  protected readonly items = signal<InboxItemDto[]>([]);
  protected readonly loading = signal(true);
  protected readonly error = signal<string | null>(null);
  protected readonly decision = signal<Decision | null>(null);
  protected readonly current = signal<InboxItemDto | null>(null);
  protected readonly busy = signal(false);
  protected readonly currency = computed(() => this.branches.company()?.baseCurrency ?? 'EGP');
  protected readonly form = inject(FormBuilder).nonNullable.group({ text: [''], userId: [null as string | null] });

  protected readonly subtitle = computed(() => (this.loading() ? null : this.i18n.t('approvals.waiting', { count: this.items().length })));
  protected readonly dialogTitle = computed(() => `approvals.dialog.${this.decision() ?? 'approve'}`);
  protected readonly dialogAction = computed(() => (this.decision() === 'reassign' ? 'approvals.reassign' : `document.actions.${this.decision() ?? 'approve'}`));

  protected readonly columns = computed<GridColumn<InboxItemDto>[]>(() => {
    this.i18n.locale();
    return [
      { field: 'document', headerKey: 'approvals.document', type: 'custom', value: (r) => `${this.i18n.name({ nameAr: r.typeNameAr, nameEn: r.typeNameEn })} ${r.documentReference}`, mobile: 'title' },
      { field: 'amount', headerKey: 'approvals.amount', type: 'custom', align: 'end', value: (r) => r.amount, mobile: 'meta' },
      { field: 'rule', headerKey: 'approvals.rule', value: (r) => this.i18n.name({ nameAr: r.ruleNameAr, nameEn: r.ruleNameEn }), mobile: 'subtitle', groupable: true },
      { field: 'step', headerKey: 'approvals.step', type: 'custom', value: (r) => r.step, mobile: 'meta' },
      { field: 'requestedByName', headerKey: 'approvals.requestedByColumn', mobile: 'meta' },
      { field: 'waitingSince', headerKey: 'approvals.waitingSince', type: 'custom', value: (r) => r.waitingSince ?? r.requestedAt, mobile: 'meta' },
      { field: 'decide', headerKey: 'common.actions', type: 'custom', sortable: false, align: 'end', mobile: 'none' },
    ];
  });

  protected readonly actions = (row: InboxItemDto): MenuItem[] => [
    { label: this.i18n.t('approvals.open'), icon: 'external-link', command: () => this.open(row) },
    { label: this.i18n.t('approvals.reassign'), icon: 'user-plus', command: () => this.ask('reassign', row) },
  ];

  protected readonly findPeople = async (query: string): Promise<SelectOption<string>[]> => {
    const people = await this.users.lookup(query || undefined);
    return people.map((p) => ({ value: p.id, label: p.displayName, hint: p.email }));
  };

  constructor() {
    void this.load();
  }

  protected async load(): Promise<void> {
    this.loading.set(true);
    this.error.set(null);
    try {
      const items = await this.api.inbox();
      this.badge.set(items.length);
      this.items.set([...items].sort((a, b) => (a.waitingSince ?? a.requestedAt).localeCompare(b.waitingSince ?? b.requestedAt)));
    } catch (failure) {
      this.error.set(this.errors.describe(failure));
    } finally {
      this.loading.set(false);
    }
  }

  protected open(item: InboxItemDto): void {
    void this.router.navigateByUrl(documentRoute(item.route, item.documentId));
  }

  protected ask(decision: Decision, item: InboxItemDto): void {
    this.current.set(item);
    this.form.reset({ text: '', userId: null });
    this.form.controls.text.setValidators(decision === 'reject' ? [Validators.required] : []);
    this.form.controls.userId.setValidators(decision === 'reassign' ? [Validators.required] : []);
    this.form.controls.text.updateValueAndValidity();
    this.form.controls.userId.updateValueAndValidity();
    this.decision.set(decision);
  }

  protected async decide(): Promise<void> {
    const item = this.current();
    const decision = this.decision();
    if (!item || !decision) return;
    if (this.form.invalid) {
      this.form.markAllAsTouched();
      return;
    }
    const { text, userId } = this.form.getRawValue();
    this.busy.set(true);
    try {
      if (decision === 'approve') await this.documents.approve(item.documentTypeKey, item.documentId, text.trim() || null);
      else if (decision === 'reject') await this.documents.reject(item.documentTypeKey, item.documentId, text.trim());
      else await this.api.reassign(item.requestId, userId!);
      this.notify.success(`approvals.done.${decision}`, { number: item.documentReference });
      this.decision.set(null);
      await this.load();
    } catch (failure) {
      this.notify.error(failure);
      // Someone decided in the meantime: refresh the list.
      await this.load();
    } finally {
      this.busy.set(false);
    }
  }
}
