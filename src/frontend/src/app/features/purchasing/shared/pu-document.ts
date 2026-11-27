import { ChangeDetectionStrategy, Component, Directive, Signal, computed, effect, inject, input, signal, untracked, viewChild } from '@angular/core';
import { FormGroup } from '@angular/forms';
import { Router } from '@angular/router';
import { DocumentsApi } from '../../../core/api/api-documents';
import { ApiError, isApiError } from '../../../core/api/api-error';
import { PurchasingApi } from '../../../core/api/api-purchasing';
import type { ApprovalRequestDto, DocumentStatus, LinkGroupDto } from '../../../core/api/api-types';
import { ErrorMessages, applyServerErrors, serverErrorPaths } from '../../../core/errors/error-messages';
import { Notify } from '../../../core/errors/notify.service';
import { I18n } from '../../../core/i18n/i18n.service';
import { TranslatePipe } from '../../../core/i18n/pipes';
import { PageService } from '../../../core/layout/page.service';
import { BranchContext } from '../../../core/session/branch-context.service';
import { perm } from '../../../core/session/permission-keys';
import { SessionService } from '../../../core/session/session.service';
import { ApprovalHistory } from '../../../shared/document/approval-history';
import { Attachments } from '../../../shared/document/attachments';
import { Chatter } from '../../../shared/document/chatter';
import { CustomFields } from '../../../shared/document/custom-fields';
import { DocumentActions } from '../../../shared/document/document-actions';
import { DocumentLinks } from '../../../shared/document/document-links';
import { DocumentPage } from '../../../shared/document/document-page';
import { DocumentTypes } from '../../../shared/document/document-types';
import { displayNumber } from '../../../shared/document/lifecycle';
import type { HasUnsavedChanges } from '../../../shared/forms/unsaved-changes';
import { warnBeforeUnload } from '../../../shared/forms/unsaved-changes';
import { SensitiveFields } from '../../../shared/security/sensitive';
import { MkButton } from '../../../shared/ui/button';
import { Icon } from '../../../shared/ui/icon/icon';
import { SaveBar } from '../../../shared/ui/save-bar';
import { Skeleton } from '../../../shared/ui/skeleton';
import { Toaster } from '../../../shared/ui/toast';
import { StateSwitcher, StateTemplate, ViewState } from '../../../shared/ui/state-switcher';
import type { SubmitStatus } from '../../../shared/ui/submit-button';
import { dirtyCounter } from '../../../shared/util/loadable';
import { PURCHASING_MODULE, PuType } from '../purchasing.access';
import { PuNames } from './pu-names';

/** What every purchasing document DTO carries. */
export interface PuDoc {
  id: string;
  number: string | null;
  draftReference: string;
  status: DocumentStatus;
  documentDate: string;
  companyId: string;
  branchId: string;
  reversalOfId: string | null;
  reversedById: string | null;
  rowVersion: string;
}

/** Today as a document date (date-only, the user's day). */
export function todayIso(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/**
 * The common part of a purchasing document page (ADR 0003, the P3 sample's pattern): load by the
 * route's id or start a new draft, the conflict banner, save with the row version (field errors on
 * their controls, line errors on their lines), Submit and Post saving first, the approval history
 * and links, the page title, and the unsaved-changes guard. A page declares its form, calls
 * `init(form)` in its constructor and implements fetch / create / update / apply / startNew / body.
 */
@Directive()
export abstract class PuDocumentPage<D extends PuDoc, B> implements HasUnsavedChanges {
  protected readonly api = inject(PurchasingApi);
  protected readonly documents = inject(DocumentsApi);
  protected readonly types = inject(DocumentTypes);
  protected readonly session = inject(SessionService);
  protected readonly context = inject(BranchContext);
  protected readonly i18n = inject(I18n);
  protected readonly errors = inject(ErrorMessages);
  protected readonly notify = inject(Notify);
  protected readonly router = inject(Router);
  protected readonly names = inject(PuNames);
  protected readonly sensitive = inject(SensitiveFields);
  private readonly pageService = inject(PageService);
  private readonly toaster = inject(Toaster);

  readonly id = input<string | null>(null);
  abstract readonly type: PuType;

  readonly doc = signal<D | null>(null);
  readonly approvals = signal<ApprovalRequestDto[]>([]);
  readonly links = signal<LinkGroupDto[]>([]);
  readonly loadError = signal<string | null>(null);
  readonly conflict = signal(false);
  readonly saveStatus = signal<SubmitStatus>('idle');
  readonly saveError = signal<string | null>(null);
  readonly failures = signal(0);
  /** The last failed save's field errors by form path (the line editor shows those of its lines). */
  readonly serverErrors = signal<Record<string, string>>({});
  /** Bumped on every change of the form, so computed totals follow. */
  protected readonly tick = signal(0);

  protected readonly shell = viewChild(PuDocShell);
  private docForm!: FormGroup;
  private counter!: { count: Signal<number>; markPristine: () => void };

  readonly isNew = computed(() => !this.id() || this.id() === 'new');
  readonly state = computed<ViewState>(() => (this.loadError() && !this.doc() ? 'error' : this.isNew() || this.doc() ? 'content' : 'loading'));
  readonly status = computed<DocumentStatus>(() => this.doc()?.status ?? 'Draft');
  readonly number = computed(() => {
    const d = this.doc();
    return d ? displayNumber(d) : this.i18n.t('purchasing.doc.newNumber');
  });
  readonly approval = computed(() => this.types.info(this.type.key)?.supportsApproval ?? this.type.approval);
  readonly canDecide = computed(() => this.approvals().some((a) => a.status === 'Pending' && a.canDecide));
  /** A draft the user may change (create when new, edit after). */
  readonly editable = computed(() => this.status() === 'Draft' && this.can(this.isNew() ? 'create' : 'edit'));
  readonly dirtyCount = computed(() => this.counter?.count() ?? 0);
  readonly company = computed(() => this.context.companies().find((c) => c.id === (this.doc()?.companyId ?? this.context.company()?.id)) ?? null);
  readonly baseCurrency = computed(() => this.company()?.baseCurrency ?? 'EGP');
  readonly prices = computed(() => this.session.can('sensitive.viewPurchasePrice'));
  /** Whether Post shows for this document now (a receipt of a multi-step warehouse goes through its flow instead). */
  readonly posting = computed(() => this.allowsPosting());

  protected allowsPosting(): boolean {
    return true;
  }

  /** Fetches the document. */
  protected abstract fetch(id: string): Promise<D>;
  protected abstract create(body: B): Promise<D>;
  protected abstract update(id: string, body: B): Promise<D>;
  /** Puts a loaded document into the form. */
  protected abstract apply(doc: D): void;
  /** Resets the form for a new draft. */
  protected abstract startNew(): void;
  /** The save body from the form. */
  protected abstract body(): B;
  /** Extra checks before a save (lines present…): an error message, or null. */
  protected check(): string | null {
    return null;
  }

  /** A translated message as a toast (a scan that did not apply, a local check). */
  protected toast(message: string, tone: 'error' | 'info' | 'success' = 'error'): void {
    this.toaster.show(message, { tone, life: tone === 'error' ? 6000 : 3500 });
  }

  /** Call once from the page's constructor, after its form exists. */
  protected init(form: FormGroup): void {
    this.docForm = form;
    this.counter = dirtyCounter(form);
    form.valueChanges.subscribe(() => this.tick.update((n) => n + 1));
    void this.types.load().catch(() => undefined);
    effect(() => {
      const id = this.id();
      untracked(() => {
        if (!id || id === 'new') this.reset();
        else void this.load();
      });
    });
    effect(() => {
      const number = this.number();
      untracked(() => this.pageService.setTitle(number));
    });
    warnBeforeUnload(() => this.hasUnsavedChanges());
  }

  can(action: 'view' | 'create' | 'edit' | 'approve' | 'post' | 'cancel' | 'print' | 'export'): boolean {
    return this.session.can(perm(this.type.resource, action), PURCHASING_MODULE);
  }

  hasUnsavedChanges(): boolean {
    return this.editable() && this.dirtyCount() > 0;
  }

  private reset(): void {
    this.doc.set(null);
    this.approvals.set([]);
    this.links.set([]);
    this.serverErrors.set({});
    this.startNew();
    this.docForm.enable({ emitEvent: false });
    this.counter.markPristine();
    this.tick.update((n) => n + 1);
  }

  async load(): Promise<void> {
    const id = this.id();
    if (!id || id === 'new') return;
    this.loadError.set(null);
    this.conflict.set(false);
    try {
      const [doc, approvals, links] = await Promise.all([
        this.fetch(id),
        this.documents.approvals(this.type.key, id).catch(() => [] as ApprovalRequestDto[]),
        this.documents.links(this.type.key, id).catch(() => [] as LinkGroupDto[]),
      ]);
      this.show(doc);
      this.approvals.set(approvals);
      this.links.set(links);
    } catch (failure) {
      this.loadError.set(this.errors.describe(failure));
    }
  }

  /** Shows a document the server returned (after a load, a save or an action). */
  protected show(doc: D): void {
    this.doc.set(doc);
    this.serverErrors.set({});
    this.apply(doc);
    if (doc.status === 'Draft' && this.can('edit')) this.docForm.enable({ emitEvent: false });
    else this.docForm.disable({ emitEvent: false });
    this.counter.markPristine();
    this.tick.update((n) => n + 1);
  }

  /** Saves; resolves true when everything (with the custom fields) is stored. */
  async save(): Promise<boolean> {
    if (!this.editable()) return true;
    const fields = this.shell()?.customFields();
    const fieldsOk = fields?.validate() ?? true;
    const problem = this.check();
    if (this.docForm.invalid || !fieldsOk || problem) {
      this.docForm.markAllAsTouched();
      this.tick.update((n) => n + 1);
      this.failures.update((n) => n + 1);
      this.saveError.set(problem ?? this.i18n.t('errors.VALIDATION_FAILED'));
      return false;
    }
    this.saveStatus.set('loading');
    this.saveError.set(null);
    this.conflict.set(false);
    this.serverErrors.set({});
    try {
      const current = this.doc();
      const saved = current ? await this.update(current.id, this.body()) : await this.create(this.body());
      const customOk = await (fields?.save(saved.id) ?? Promise.resolve(true));
      this.saveStatus.set('success');
      setTimeout(() => this.saveStatus.set('idle'), 1200);
      if (!current) {
        this.counter.markPristine();
        this.notify.success('purchasing.doc.created', { number: displayNumber(saved) });
        await this.router.navigate([this.type.route, saved.id], { replaceUrl: true });
      } else {
        this.show(saved);
        if (customOk) this.notify.success('purchasing.doc.saved');
      }
      return customOk;
    } catch (failure) {
      this.saveStatus.set('idle');
      this.failures.update((n) => n + 1);
      if (isApiError(failure, 'CONCURRENCY_CONFLICT')) {
        this.conflict.set(true);
        this.saveError.set(this.errors.describe(failure));
        return false;
      }
      this.serverErrors.set(serverErrorPaths(failure));
      if (applyServerErrors(this.docForm, ApiError.from(failure))) {
        this.saveError.set(this.i18n.t('errors.VALIDATION_FAILED'));
      } else {
        this.saveError.set(this.errors.describe(failure));
      }
      this.tick.update((n) => n + 1);
      return false;
    }
  }

  /** Submit and Post save pending edits first. */
  readonly saveFirst = async (): Promise<boolean> => {
    if (!this.editable()) return true;
    if (this.dirtyCount() === 0 && this.shell()?.customFields()?.validate() !== false) return true;
    return this.save();
  };

  discard(): void {
    const doc = this.doc();
    if (doc) this.show(doc);
    else this.reset();
    this.saveError.set(null);
  }

  async afterLifecycle(): Promise<void> {
    await this.load();
    await this.shell()?.chatter()?.reload();
  }

  /** After an action of the page that the timeline records. */
  protected async refresh(): Promise<void> {
    await this.afterLifecycle();
  }

  leave(): void {
    void this.router.navigateByUrl(this.type.route);
  }

  /** Opens another purchasing document (made by Copy From). */
  protected openDocument(route: string, id: string): void {
    void this.router.navigate([route, id]);
  }
}

/**
 * The frame every purchasing document page shares (DESIGN §10.2 through `<mk-document-page>`): the
 * skeleton and the load error, the title row with the page's own actions (`[puActions]`) and the
 * lifecycle actions, the smart buttons (`[puSmart]` and the links), the banners (conflict,
 * reversal, cancellation, `[puBanners]`), the header (`[puHeader]`), the lines (`[puLines]`), the
 * totals (`[puTotals]`), more sections (`[puBelow]`), the approval history, the custom fields, the
 * attachments, the chatter, and the SaveBar.
 */
@Component({
  selector: 'mk-pu-doc-shell',
  imports: [
    TranslatePipe,
    DocumentPage,
    DocumentActions,
    DocumentLinks,
    ApprovalHistory,
    Attachments,
    Chatter,
    CustomFields,
    MkButton,
    Icon,
    SaveBar,
    Skeleton,
    StateSwitcher,
    StateTemplate,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @let p = page();
    @if (p.state() !== 'content') {
      <mk-state-switcher [state]="p.state()" [errorMessage]="p.loadError()" (retry)="p.load()">
        <ng-template mkState="loading">
          <div class="skeleton" aria-hidden="true">
            <mk-skeleton width="220px" height="28px" />
            <mk-skeleton height="160px" radius="18px" />
            <mk-skeleton height="220px" radius="18px" />
          </div>
        </ng-template>
      </mk-state-switcher>
    }
    <div class="frame" [hidden]="p.state() !== 'content'">
      <mk-document-page [number]="p.number()" [status]="p.status()" [approval]="p.approval()">
        <ng-container mkDocActions>
          <ng-content select="[puActions]" />
          @if (p.doc(); as d) {
            <mk-document-actions
              [typeKey]="p.type.key"
              [documentId]="d.id"
              [status]="d.status"
              [number]="p.number()"
              [resource]="p.type.resource"
              [module]="module"
              [supportsApproval]="p.approval()"
              [supportsPosting]="supportsPosting() && p.posting()"
              [supportsCancellation]="true"
              [canDecide]="p.canDecide()"
              [beforeAction]="p.saveFirst"
              (changed)="p.afterLifecycle()"
              (deleted)="p.leave()"
              (activity)="chatter()?.reload()"
            />
          }
        </ng-container>

        <ng-container mkSmartButtons>
          @if (p.doc()?.reversalOfId) {
            <span class="note"><mk-icon name="undo" [size]="16" />{{ 'purchasing.doc.isReversal' | t }}</span>
          }
          <ng-content select="[puSmart]" />
          <mk-document-links [groups]="p.links()" />
        </ng-container>

        <div mkDocHeader class="header">
          @if (p.conflict()) {
            <div class="banner danger" role="alert">
              <mk-icon name="exclamation-triangle" [size]="18" />
              <span>{{ 'errors.CONCURRENCY_CONFLICT' | t }}</span>
              <button type="button" mkButton="text" size="sm" (click)="p.load()">{{ 'common.reload' | t }}</button>
            </div>
          }
          @if (cancellation(); as reason) {
            <div class="banner info"><mk-icon name="info-circle" [size]="18" /><span>{{ 'purchasing.doc.cancelledBecause' | t: { reason } }}</span></div>
          }
          <ng-content select="[puBanners]" />
          <ng-content select="[puHeader]" />
        </div>

        <div mkDocLines class="lines"><ng-content select="[puLines]" /></div>
        <div mkDocTotals class="totals"><ng-content select="[puTotals]" /></div>

        <div mkDocBelow class="below">
          <ng-content select="[puBelow]" />
          @if (p.approvals().length) {
            <mk-approval-history [requests]="p.approvals()" [currency]="p.baseCurrency()" />
          }
          <mk-custom-fields #customFields [entityType]="p.type.key" [entityId]="p.doc()?.id ?? null" [readonly]="!p.editable()" />
        </div>

        <div mkChatter class="aside">
          @if (p.doc(); as d) {
            <mk-attachments [entityType]="p.type.key" [entityId]="d.id" [readonly]="d.status === 'Cancelled'" (changed)="chatter()?.reload()" />
            <mk-chatter #timeline [entityType]="p.type.key" [entityId]="d.id" />
          } @else {
            <p class="aside-hint">{{ 'purchasing.doc.saveFirst' | t }}</p>
          }
        </div>
      </mk-document-page>

      <mk-save-bar
        [visible]="p.editable() && (p.isNew() || p.dirtyCount() > 0 || p.saveStatus() !== 'idle')"
        [dirty]="p.dirtyCount()"
        [status]="p.saveStatus()"
        [error]="p.saveError()"
        [failures]="p.failures()"
        [label]="p.isNew() ? ('purchasing.doc.newLabel' | t) : null"
        [saveLabel]="p.isNew() ? ('common.create' | t) : null"
        (save)="p.save()"
        (discard)="p.discard()"
      />
    </div>
  `,
  styles: `
    :host { display: block; }
    [hidden] { display: none !important; }
    .skeleton { display: grid; gap: 16px; padding: 24px; }
    .header, .below { display: grid; gap: 12px; }
    .lines { display: grid; gap: 16px; min-inline-size: 0; }
    .totals { display: grid; gap: 12px; }
    .totals:empty { display: none; }
    .banner { display: flex; align-items: center; gap: 10px; padding: 10px 14px; border-radius: var(--mk-field-radius); font: var(--mk-body-m); }
    .banner.danger { background: var(--mk-danger); color: var(--mk-on-danger); }
    .banner.info { background: var(--mk-info); color: var(--mk-on-info); }
    .banner span { flex: 1; }
    .aside { display: grid; gap: 24px; align-content: start; }
    .aside-hint { margin: 0; color: var(--mk-on-surface-variant); font: var(--mk-body-m); }
    .note { display: inline-flex; align-items: center; gap: 6px; padding: 4px 12px; border-radius: 999px; background: var(--mk-tertiary-container); color: var(--mk-on-tertiary-container); font: var(--mk-label-l); }
  `,
})
export class PuDocShell {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- any purchasing document page
  readonly page = input.required<PuDocumentPage<any, any>>();
  readonly module = PURCHASING_MODULE;
  readonly customFields = viewChild<CustomFields>('customFields');
  readonly chatter = viewChild<Chatter>('timeline');
  private readonly types = inject(DocumentTypes);

  protected readonly supportsPosting = computed(() => this.types.info(this.page().type.key)?.supportsPosting ?? true);
  protected readonly cancellation = computed(() => (this.page().doc() as { cancellationReason?: string | null } | null)?.cancellationReason ?? null);
}
