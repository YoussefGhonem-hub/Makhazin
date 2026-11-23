import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked, viewChild } from '@angular/core';
import { FormArray, FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router } from '@angular/router';
import { DocumentsApi, SamplesApi } from '../../core/api/api-documents';
import { ApiError, isApiError } from '../../core/api/api-error';
import type { ApprovalRequestDto, LinkGroupDto, SampleRequestDto, SaveSampleRequest } from '../../core/api/api-types';
import { ErrorMessages, applyServerErrors } from '../../core/errors/error-messages';
import { Notify } from '../../core/errors/notify.service';
import { I18n } from '../../core/i18n/i18n.service';
import { TranslatePipe } from '../../core/i18n/pipes';
import { PageService } from '../../core/layout/page.service';
import { BranchContext } from '../../core/session/branch-context.service';
import { SessionService } from '../../core/session/session.service';
import { ApprovalHistory } from '../../shared/document/approval-history';
import { Attachments } from '../../shared/document/attachments';
import { Chatter } from '../../shared/document/chatter';
import { CustomFields } from '../../shared/document/custom-fields';
import { DocumentActions } from '../../shared/document/document-actions';
import { DocumentLinks } from '../../shared/document/document-links';
import { DocumentPage, TotalsTicket } from '../../shared/document/document-page';
import { DocumentTypes } from '../../shared/document/document-types';
import { displayNumber } from '../../shared/document/lifecycle';
import { MkButton } from '../../shared/ui/button';
import { Field } from '../../shared/ui/form/field';
import { FormSection } from '../../shared/ui/form/form-layout';
import { MkDatePicker } from '../../shared/ui/date-picker';
import { Icon } from '../../shared/ui/icon/icon';
import { MkInput } from '../../shared/ui/input';
import type { SelectOption } from '../../shared/ui/options';
import { SaveBar } from '../../shared/ui/save-bar';
import { MkSelect } from '../../shared/ui/select';
import { Skeleton } from '../../shared/ui/skeleton';
import { StateSwitcher, StateTemplate, ViewState } from '../../shared/ui/state-switcher';
import type { SubmitStatus } from '../../shared/ui/submit-button';
import { dirtyCounter } from '../../shared/util/loadable';
import { CopyFromDialog } from './copy-from-dialog';
import { LineForm, SampleLines, lineForm } from './sample-lines';
import { formPath, showCost, totals } from './sample-math';

export const REQUEST_TYPE = 'samples.request';

const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/**
 * A sample request (`/samples/requests/new`, `/samples/requests/:id`) on the shared document page:
 * header fields, the lines, the totals ticket, the lifecycle actions (submit → approve → post,
 * cancel / reverse), the approval history, links to fulfilments and the reversal, the custom
 * fields, attachments and the chatter. Only a draft can be edited; saves carry the row version.
 */
@Component({
  selector: 'mk-sample-request-page',
  imports: [
    ReactiveFormsModule,
    TranslatePipe,
    DocumentPage,
    TotalsTicket,
    DocumentActions,
    DocumentLinks,
    ApprovalHistory,
    Attachments,
    Chatter,
    CustomFields,
    SampleLines,
    CopyFromDialog,
    FormSection,
    Field,
    MkInput,
    MkSelect,
    MkDatePicker,
    MkButton,
    Icon,
    SaveBar,
    Skeleton,
    StateSwitcher,
    StateTemplate,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-state-switcher [state]="state()" [errorMessage]="loadError()" (retry)="load()">
      <ng-template mkState="loading">
        <div class="skeleton" aria-hidden="true">
          <mk-skeleton width="220px" height="28px" />
          <mk-skeleton height="160px" radius="18px" />
          <mk-skeleton height="220px" radius="18px" />
        </div>
      </ng-template>
      <ng-template mkState="content">
        <mk-document-page [number]="number()" [status]="status()">
          <ng-container mkDocActions>
            @if (doc(); as d) {
              @if (canCopy()) {
                <button type="button" mkButton="tonal" (click)="copying.set(true)"><mk-icon name="truck" />{{ 'samples.createFulfilment' | t }}</button>
              }
              <mk-document-actions
                [typeKey]="type"
                [documentId]="d.id"
                [status]="d.status"
                [number]="number()"
                resource="samples.requests"
                module="samples"
                [supportsApproval]="typeInfo()?.supportsApproval ?? true"
                [supportsPosting]="typeInfo()?.supportsPosting ?? true"
                [supportsCancellation]="typeInfo()?.supportsCancellation ?? true"
                [canDecide]="canDecide()"
                [beforeAction]="saveFirst"
                (changed)="afterLifecycle()"
                (deleted)="leave()"
                (activity)="chatter()?.reload()"
              />
            }
          </ng-container>

          <ng-container mkSmartButtons>
            @if (doc()?.reversalOfId) {
              <span class="note"><mk-icon name="undo" [size]="16" />{{ 'samples.isReversal' | t }}</span>
            }
            <mk-document-links [groups]="links()" />
          </ng-container>

          <form mkDocHeader class="header-form" [formGroup]="form" (ngSubmit)="save()" novalidate>
            @if (conflict()) {
              <div class="banner" role="alert">
                <mk-icon name="exclamation-triangle" [size]="18" />
                <span>{{ 'errors.CONCURRENCY_CONFLICT' | t }}</span>
                <button type="button" mkButton="text" size="sm" (click)="load()">{{ 'common.reload' | t }}</button>
              </div>
            }
            @if (doc()?.cancellationReason; as reason) {
              <div class="banner info"><mk-icon name="info-circle" [size]="18" /><span>{{ 'samples.cancelledBecause' | t: { reason } }}</span></div>
            }
            <mk-form-section [title]="'samples.header' | t">
              <mk-field for="documentDate" [label]="'samples.date' | t" [control]="form.controls.documentDate" required>
                <mk-date-picker inputId="documentDate" formControlName="documentDate" [readonly]="!editable()" [clearable]="false" />
              </mk-field>
              <mk-field for="branchId" [label]="'samples.branch' | t" [control]="form.controls.branchId" required>
                <mk-select inputId="branchId" formControlName="branchId" [options]="branchOptions()" />
              </mk-field>
              <mk-field for="partnerName" [label]="'samples.partner' | t" [control]="form.controls.partnerName" required>
                <input mkInput id="partnerName" formControlName="partnerName" [readonly]="!editable()" autocomplete="organization" dir="auto" />
              </mk-field>
              <mk-field for="reference" [label]="'samples.reference' | t" [control]="form.controls.reference">
                <input mkInput id="reference" formControlName="reference" [readonly]="!editable()" dir="auto" />
              </mk-field>
              <mk-field for="notes" class="wide" [label]="'samples.notes' | t" [control]="form.controls.notes">
                <textarea mkInput autosize id="notes" formControlName="notes" rows="2" [readonly]="!editable()" dir="auto"></textarea>
              </mk-field>
            </mk-form-section>
          </form>

          <mk-sample-lines mkDocLines [lines]="form.controls.lines" [readonly]="!editable()" [showCost]="costVisible()" [currency]="currency()" [describe]="describeError" />

          <mk-totals-ticket mkDocTotals [lines]="totalLines()" [total]="sums().total" [currency]="currency()" />

          <div mkDocBelow class="below">
            @if (approvals().length) {
              <mk-approval-history [requests]="approvals()" [currency]="currency()" />
            }
            <mk-custom-fields #customFields [entityType]="type" [entityId]="doc()?.id ?? null" [readonly]="!editable()" />
          </div>

          <div mkChatter class="aside">
            @if (doc(); as d) {
              <mk-attachments [entityType]="type" [entityId]="d.id" [readonly]="d.status === 'Cancelled'" (changed)="chatter()?.reload()" />
              <mk-chatter #timeline [entityType]="type" [entityId]="d.id" />
            } @else {
              <p class="aside-hint">{{ 'samples.saveFirst' | t }}</p>
            }
          </div>
        </mk-document-page>

        <mk-save-bar
          [visible]="editable() && (isNew() || dirty.count() > 0 || linesDirty() || saveStatus() !== 'idle')"
          [dirty]="dirty.count() + (linesDirty() ? 1 : 0)"
          [status]="saveStatus()"
          [error]="saveError()"
          [failures]="failures()"
          [label]="isNew() ? ('samples.newLabel' | t) : null"
          [saveLabel]="isNew() ? ('common.create' | t) : null"
          (save)="save()"
          (discard)="discard()"
        />

        @if (doc(); as d) {
          <mk-copy-from-dialog [(visible)]="copying" [request]="d" (created)="openFulfilment($event)" />
        }
      </ng-template>
    </mk-state-switcher>
  `,
  styles: `
    :host { display: block; }
    .skeleton { display: grid; gap: 16px; padding: 24px; }
    .header-form { display: grid; gap: 12px; }
    .banner { display: flex; align-items: center; gap: 10px; padding: 10px 14px; border-radius: var(--mk-field-radius); background: var(--mk-danger); color: var(--mk-on-danger); font: var(--mk-body-m); }
    .banner.info { background: var(--mk-info); color: var(--mk-on-info); }
    .banner span { flex: 1; }
    .below { display: grid; gap: 16px; }
    .aside { display: grid; gap: 24px; align-content: start; }
    .aside-hint { margin: 0; color: var(--mk-on-surface-variant); font: var(--mk-body-m); }
    .note { display: inline-flex; align-items: center; gap: 6px; padding: 4px 12px; border-radius: 999px; background: var(--mk-tertiary-container); color: var(--mk-on-tertiary-container); font: var(--mk-label-l); }
  `,
})
export class SampleRequestPage {
  private readonly samples = inject(SamplesApi);
  private readonly documents = inject(DocumentsApi);
  private readonly types = inject(DocumentTypes);
  private readonly session = inject(SessionService);
  private readonly branches = inject(BranchContext);
  private readonly i18n = inject(I18n);
  private readonly errors = inject(ErrorMessages);
  private readonly notify = inject(Notify);
  private readonly router = inject(Router);
  private readonly page = inject(PageService);
  protected readonly chatter = viewChild<Chatter>('timeline');
  private readonly customFields = viewChild<CustomFields>('customFields');

  readonly id = input<string | null>(null);
  protected readonly type = REQUEST_TYPE;

  protected readonly doc = signal<SampleRequestDto | null>(null);
  protected readonly approvals = signal<ApprovalRequestDto[]>([]);
  protected readonly links = signal<LinkGroupDto[]>([]);
  protected readonly loadError = signal<string | null>(null);
  protected readonly conflict = signal(false);
  protected readonly saveStatus = signal<SubmitStatus>('idle');
  protected readonly saveError = signal<string | null>(null);
  protected readonly failures = signal(0);
  protected readonly copying = signal(false);
  protected readonly linesDirty = signal(false);

  protected readonly isNew = computed(() => !this.id() || this.id() === 'new');
  protected readonly state = computed<ViewState>(() => (this.loadError() ? 'error' : this.isNew() || this.doc() ? 'content' : 'loading'));
  protected readonly status = computed(() => this.doc()?.status ?? 'Draft');
  protected readonly editable = computed(() => this.status() === 'Draft' && this.session.can(this.isNew() ? 'samples.requests.create' : 'samples.requests.edit', 'samples'));
  protected readonly number = computed(() => {
    const d = this.doc();
    return d ? displayNumber(d) : this.i18n.t('samples.newNumber');
  });
  protected readonly typeInfo = computed(() => this.types.info(this.type));
  protected readonly canDecide = computed(() => this.approvals().some((a) => a.status === 'Pending' && a.canDecide));
  protected readonly canCopy = computed(() => {
    const d = this.doc();
    return !!d && (d.status === 'Posted' || d.status === 'Approved') && !d.reversalOfId && this.session.can('samples.fulfilments.create', 'samples');
  });
  protected readonly costVisible = computed(() => showCost(this.doc()?.lines ?? null, this.session.can('sensitive.viewCost')));
  protected readonly currency = computed(() => this.doc()?.currencyCode ?? this.branches.company()?.baseCurrency ?? 'EGP');

  protected readonly form = inject(FormBuilder).nonNullable.group({
    documentDate: [today(), Validators.required],
    branchId: ['', Validators.required],
    partnerName: ['', [Validators.required, Validators.maxLength(200)]],
    reference: [''],
    notes: [''],
    lines: new FormArray<LineForm>([lineForm()]),
  });
  protected readonly dirty = dirtyCounter(this.form);
  /** Bumped on every change of the lines, so the totals follow. */
  private readonly tick = signal(0);

  protected readonly sums = computed(() => {
    this.tick();
    return totals(this.form.controls.lines.getRawValue());
  });
  protected readonly totalLines = computed(() => {
    const s = this.sums();
    return s.discount > 0
      ? [
          { labelKey: 'samples.gross', amount: s.gross },
          { labelKey: 'samples.discountTotal', amount: -s.discount },
        ]
      : [{ labelKey: 'samples.gross', amount: s.gross }];
  });

  protected readonly branchOptions = computed<SelectOption<string>[]>(() =>
    this.branches.activeBranches().map((b) => ({ value: b.id, label: this.i18n.name(b), icon: 'map-marker' })),
  );

  /** Translates a line's field error (the table shows one line of errors per row). */
  protected readonly describeError = (code: string, errors: Record<string, unknown>): string => {
    if (code === 'server') return this.errors.field(String(errors['server']));
    if (code === 'required') return this.i18n.t('validation.REQUIRED');
    if (code === 'min') return this.i18n.t('validation.MIN', { min: (errors['min'] as { min: number }).min });
    if (code === 'max') return this.i18n.t('validation.MAX', { max: (errors['max'] as { max: number }).max });
    if (code === 'maxlength') return this.i18n.t('validation.MAX_LENGTH', { max: (errors['maxlength'] as { requiredLength: number }).requiredLength });
    return this.i18n.t('validation.INVALID');
  };

  constructor() {
    void this.types.load().catch(() => undefined);
    effect(() => {
      const id = this.id();
      untracked(() => {
        if (!id || id === 'new') this.startNew();
        else void this.load();
      });
    });
    // A new request starts in the branch the user works in.
    effect(() => {
      const branch = this.branches.branch();
      if (branch && untracked(() => this.isNew() && !this.form.controls.branchId.value)) {
        untracked(() => {
          this.form.controls.branchId.setValue(branch.id);
          this.dirty.markPristine();
        });
      }
    });
    effect(() => {
      const number = this.number();
      untracked(() => this.page.setTitle(number));
    });
  }

  private startNew(): void {
    this.doc.set(null);
    this.approvals.set([]);
    this.links.set([]);
    this.form.reset({ documentDate: today(), branchId: this.branches.branch()?.id ?? '', partnerName: '', reference: '', notes: '' });
    this.form.setControl('lines', new FormArray<LineForm>([lineForm()]));
    this.subscribeLines();
    this.form.enable();
    this.dirty.markPristine();
    this.linesDirty.set(false);
  }

  private subscribeLines(): void {
    this.form.controls.lines.events.subscribe(() => {
      this.tick.update((n) => n + 1);
      this.linesDirty.set(this.form.controls.lines.dirty);
    });
    this.tick.update((n) => n + 1);
  }

  protected async load(): Promise<void> {
    const id = this.id();
    if (!id || id === 'new') return;
    this.loadError.set(null);
    this.conflict.set(false);
    try {
      const [doc, approvals, links] = await Promise.all([
        this.samples.request(id),
        this.documents.approvals(this.type, id).catch(() => [] as ApprovalRequestDto[]),
        this.documents.links(this.type, id).catch(() => [] as LinkGroupDto[]),
      ]);
      this.apply(doc);
      this.approvals.set(approvals);
      this.links.set(links);
    } catch (failure) {
      this.loadError.set(this.errors.describe(failure));
    }
  }

  private apply(doc: SampleRequestDto): void {
    this.doc.set(doc);
    this.form.reset({
      documentDate: doc.documentDate,
      branchId: doc.branchId,
      partnerName: doc.partnerName,
      reference: doc.reference ?? '',
      notes: doc.notes ?? '',
    });
    this.form.setControl('lines', new FormArray<LineForm>(doc.lines.map((l) => lineForm(l))));
    this.subscribeLines();
    if (doc.status === 'Draft' && this.session.can('samples.requests.edit', 'samples')) this.form.enable();
    else this.form.disable();
    this.dirty.markPristine();
    this.linesDirty.set(false);
  }

  private body(): SaveSampleRequest {
    const value = this.form.getRawValue();
    const withCost = this.costVisible();
    return {
      documentDate: value.documentDate,
      branchId: value.branchId,
      partnerName: value.partnerName.trim(),
      reference: value.reference.trim() || null,
      notes: value.notes.trim() || null,
      // Users who may not see costs send no cost; the server keeps the cost stored on the line with
      // the same id (and ignores a cost from such a user anyway).
      lines: value.lines.map((l) => ({
        id: l.id,
        description: l.description.trim(),
        quantity: l.quantity ?? 0,
        unitPrice: l.unitPrice ?? 0,
        discountPercent: l.discountPercent ?? 0,
        unitCost: withCost ? (l.unitCost ?? 0) : null,
      })),
      rowVersion: this.doc()?.rowVersion ?? null,
    };
  }

  /** Saves; resolves true when everything (with the custom fields) is stored. */
  protected async save(): Promise<boolean> {
    if (!this.editable()) return true;
    const fieldsOk = this.customFields()?.validate() ?? true;
    if (this.form.invalid || !fieldsOk) {
      this.form.markAllAsTouched();
      this.tick.update((n) => n + 1);
      this.failures.update((n) => n + 1);
      this.saveError.set(this.i18n.t('errors.VALIDATION_FAILED'));
      this.focusFirstError();
      return false;
    }
    if (this.form.controls.lines.length === 0) {
      this.saveError.set(this.i18n.t('samples.needLines'));
      this.failures.update((n) => n + 1);
      return false;
    }
    this.saveStatus.set('loading');
    this.saveError.set(null);
    this.conflict.set(false);
    try {
      const current = this.doc();
      const saved = current ? await this.samples.updateRequest(current.id, this.body()) : await this.samples.createRequest(this.body());
      const fields = await (this.customFields()?.save(saved.id) ?? Promise.resolve(true));
      this.saveStatus.set('success');
      setTimeout(() => this.saveStatus.set('idle'), 1200);
      if (!current) {
        this.notify.success('samples.created', { number: displayNumber(saved) });
        await this.router.navigate(['/samples/requests', saved.id], { replaceUrl: true });
      } else {
        this.apply(saved);
        if (fields) this.notify.success('samples.saved');
      }
      return fields;
    } catch (failure) {
      this.saveStatus.set('idle');
      this.failures.update((n) => n + 1);
      if (isApiError(failure, 'CONCURRENCY_CONFLICT')) {
        this.conflict.set(true);
        return false;
      }
      const error = ApiError.from(failure);
      const normalized = new ApiError(
        error.status,
        error.code,
        Object.fromEntries(Object.entries(error.fieldErrors).map(([path, codes]) => [formPath(path), codes])),
        error.details,
      );
      if (applyServerErrors(this.form, normalized)) {
        this.tick.update((n) => n + 1);
        this.saveError.set(this.i18n.t('errors.VALIDATION_FAILED'));
      } else {
        this.saveError.set(this.errors.describe(failure));
      }
      return false;
    }
  }

  /** Brings the first field with an error into view (it may be below the lines). */
  private focusFirstError(): void {
    setTimeout(() => {
      const field = document.querySelector<HTMLElement>('mk-sample-request-page .mk-field--invalid, mk-sample-request-page [aria-invalid="true"], mk-sample-request-page .ng-invalid.ng-touched input');
      field?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    });
  }

  /** Submit and Post save pending edits first. */
  protected readonly saveFirst = async (): Promise<boolean> => {
    if (!this.editable()) return true;
    if (this.dirty.count() === 0 && !this.linesDirty() && !(this.customFields()?.hasFields() && this.customFields()?.validate() === false)) return true;
    return this.save();
  };

  protected discard(): void {
    const doc = this.doc();
    if (doc) this.apply(doc);
    else this.startNew();
  }

  protected async afterLifecycle(): Promise<void> {
    await this.load();
    await this.chatter()?.reload();
  }

  protected leave(): void {
    void this.router.navigateByUrl('/samples/requests');
  }

  protected openFulfilment(id: string): void {
    void this.router.navigate(['/samples/fulfilments', id]);
  }
}
