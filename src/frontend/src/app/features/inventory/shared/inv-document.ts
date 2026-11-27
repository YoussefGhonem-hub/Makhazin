import { Directive, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { FormGroup } from '@angular/forms';
import { Router } from '@angular/router';
import { DocumentsApi } from '../../../core/api/api-documents';
import { ApiError, isApiError } from '../../../core/api/api-error';
import type { ApprovalRequestDto, DocumentStatus, LinkGroupDto } from '../../../core/api/api-types';
import { ErrorMessages, applyServerErrors, serverErrorPaths } from '../../../core/errors/error-messages';
import { Notify } from '../../../core/errors/notify.service';
import { I18n } from '../../../core/i18n/i18n.service';
import { PageService } from '../../../core/layout/page.service';
import { SessionService } from '../../../core/session/session.service';
import type { CustomFields } from '../../../shared/document/custom-fields';
import { DocumentTypes } from '../../../shared/document/document-types';
import { displayNumber } from '../../../shared/document/lifecycle';
import { HasUnsavedChanges, warnBeforeUnload } from '../../../shared/forms/unsaved-changes';
import type { ViewState } from '../../../shared/ui/state-switcher';
import type { SubmitStatus } from '../../../shared/ui/submit-button';
import { dirtyCounter } from '../../../shared/util/loadable';
import { INVENTORY_MODULE } from '../inventory.access';

/** What every inventory document answers. */
export interface InvDocumentBase {
  id: string;
  number: string | null;
  draftReference: string;
  status: DocumentStatus;
  rowVersion: string;
}

/** What a document type is called and where it lives. */
export interface InvDocumentInfo {
  /** `inv.transfer`. */
  type: string;
  /** `inv.transfers`. */
  resource: string;
  /** `/inventory/transfers`. */
  path: string;
  /** The title of a document not saved yet. */
  newKey: string;
}

/**
 * The load → edit → save → lifecycle flow every inventory document page shares (opening stock, scrap, internal issue, transfer, transfer
 * request, count): it loads the document with its approvals and links, keeps the form read-only unless it is a draft the user may edit,
 * counts changes for the save bar, saves with the row version (a conflict shows the reload banner), puts the server's errors on their
 * fields and lines, and warns before leaving with changes. A page gives its form, how it loads, saves and shows a document.
 */
@Directive()
export abstract class InvDocument<D extends InvDocumentBase> implements HasUnsavedChanges {
  protected readonly documents = inject(DocumentsApi);
  protected readonly types = inject(DocumentTypes);
  protected readonly session = inject(SessionService);
  protected readonly i18n = inject(I18n);
  protected readonly errors = inject(ErrorMessages);
  protected readonly notify = inject(Notify);
  protected readonly router = inject(Router);
  private readonly page = inject(PageService);

  readonly id = input<string | null>(null);

  protected abstract readonly info: InvDocumentInfo;
  protected abstract readonly form: FormGroup;
  protected abstract fetch(id: string): Promise<D>;
  protected abstract store(current: D | null): Promise<D>;
  /** Puts a document into the form; the base enables or disables it after. */
  protected abstract show(doc: D): void | Promise<void>;
  /** An empty form for a new document. */
  protected abstract startNew(): void;
  protected abstract customFields(): CustomFields | undefined;
  protected abstract chatter(): { reload(): Promise<void> } | undefined;
  /** The page's own check before a save; a message stops it. */
  protected check(): string | null {
    return null;
  }

  protected readonly doc = signal<D | null>(null);
  protected readonly approvals = signal<ApprovalRequestDto[]>([]);
  protected readonly links = signal<LinkGroupDto[]>([]);
  protected readonly loadError = signal<string | null>(null);
  protected readonly conflict = signal(false);
  protected readonly saveStatus = signal<SubmitStatus>('idle');
  protected readonly saveError = signal<string | null>(null);
  protected readonly failures = signal(0);
  protected readonly lineErrors = signal<Record<string, string>>({});
  /** Bumped on every change of the form, so computed views re-read it. */
  protected readonly tick = signal(0);

  protected readonly isNew = computed(() => !this.id() || this.id() === 'new');
  protected readonly state = computed<ViewState>(() => (this.loadError() ? 'error' : this.isNew() || this.doc() ? 'content' : 'loading'));
  protected readonly status = computed<DocumentStatus>(() => this.doc()?.status ?? 'Draft');
  protected readonly editable = computed(() => this.status() === 'Draft' && this.session.can(`${this.info.resource}.${this.isNew() ? 'create' : 'edit'}`, INVENTORY_MODULE));
  protected readonly number = computed(() => {
    const d = this.doc();
    return d ? displayNumber(d) : this.i18n.t(this.info.newKey);
  });
  protected readonly typeInfo = computed(() => this.types.info(this.info.type));
  protected readonly canDecide = computed(() => this.approvals().some((a) => a.status === 'Pending' && a.canDecide));
  protected readonly changes = computed(() => this.counter()?.count() ?? 0);
  protected readonly barVisible = computed(() => this.editable() && (this.isNew() || this.changes() > 0 || this.saveStatus() !== 'idle'));

  private readonly counter = signal<ReturnType<typeof dirtyCounter> | null>(null);

  /** Call at the end of the page's constructor (the page's own fields exist then). */
  protected init(): void {
    this.counter.set(dirtyCounter(this.form));
    this.form.events.subscribe(() => this.tick.update((n) => n + 1));
    warnBeforeUnload(() => this.hasUnsavedChanges());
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
      untracked(() => this.page.setTitle(number));
    });
  }

  hasUnsavedChanges = (): boolean => this.editable() && this.changes() > 0;

  private reset(): void {
    this.doc.set(null);
    this.approvals.set([]);
    this.links.set([]);
    this.clearErrors();
    this.form.enable({ emitEvent: false });
    this.startNew();
    if (!this.editable()) this.form.disable({ emitEvent: false });
    this.settled();
  }

  /** Marks the form as unchanged (after loading, saving or starting over). */
  protected settled(): void {
    this.counter()?.markPristine();
    this.tick.update((n) => n + 1);
  }

  protected async load(): Promise<void> {
    const id = this.id();
    if (!id || id === 'new') return;
    this.loadError.set(null);
    this.clearErrors();
    try {
      const [doc, approvals, links] = await Promise.all([
        this.fetch(id),
        this.documents.approvals(this.info.type, id).catch(() => [] as ApprovalRequestDto[]),
        this.documents.links(this.info.type, id).catch(() => [] as LinkGroupDto[]),
      ]);
      await this.apply(doc);
      this.approvals.set(approvals);
      this.links.set(links);
    } catch (failure) {
      this.loadError.set(this.errors.describe(failure));
    }
  }

  protected async apply(doc: D): Promise<void> {
    this.doc.set(doc);
    this.form.enable({ emitEvent: false });
    await this.show(doc);
    if (!this.editable()) this.form.disable({ emitEvent: false });
    this.settled();
  }

  private clearErrors(): void {
    this.conflict.set(false);
    this.saveError.set(null);
    this.lineErrors.set({});
  }

  /** Saves; resolves true when everything (with the custom fields) is stored. */
  protected async save(): Promise<boolean> {
    if (!this.editable()) return true;
    this.clearErrors();
    const fieldsOk = this.customFields()?.validate() ?? true;
    const problem = this.form.invalid || !fieldsOk ? this.i18n.t('errors.VALIDATION_FAILED') : this.check();
    if (problem) {
      this.form.markAllAsTouched();
      this.failed(problem);
      return false;
    }
    this.saveStatus.set('loading');
    try {
      const current = this.doc();
      const saved = await this.store(current);
      const fields = await (this.customFields()?.save(saved.id) ?? Promise.resolve(true));
      this.saveStatus.set('success');
      setTimeout(() => this.saveStatus.set('idle'), 1200);
      if (current) {
        await this.apply(saved);
        if (fields) this.notify.success('inventory.document.saved', { number: displayNumber(saved) });
      } else {
        this.counter()?.markPristine();
        this.notify.success('inventory.document.created', { number: displayNumber(saved) });
        await this.router.navigate([this.info.path, saved.id], { replaceUrl: true });
      }
      return fields;
    } catch (failure) {
      this.saveStatus.set('idle');
      if (isApiError(failure, 'CONCURRENCY_CONFLICT')) {
        this.conflict.set(true);
        this.failed(null);
        return false;
      }
      this.lineErrors.set(serverErrorPaths(failure));
      this.failed(applyServerErrors(this.form, ApiError.from(failure)) ? this.i18n.t('errors.VALIDATION_FAILED') : this.errors.describe(failure));
      return false;
    }
  }

  private failed(message: string | null): void {
    this.saveError.set(message);
    this.failures.update((n) => n + 1);
    this.tick.update((n) => n + 1);
    setTimeout(() => document.querySelector<HTMLElement>('.mk-field--invalid, [aria-invalid="true"], .line-error')?.scrollIntoView({ block: 'center', behavior: 'smooth' }));
  }

  /** Submit and Post save pending edits first. */
  protected readonly saveFirst = async (): Promise<boolean> => {
    if (!this.editable() || (this.changes() === 0 && !this.customFieldsInvalid())) return true;
    return this.save();
  };

  private customFieldsInvalid(): boolean {
    const fields = this.customFields();
    return !!fields?.hasFields() && !fields.validate();
  }

  protected discard(): void {
    const doc = this.doc();
    this.clearErrors();
    if (doc) void this.apply(doc);
    else this.reset();
  }

  protected async afterLifecycle(): Promise<void> {
    await this.load();
    await this.chatter()?.reload();
  }

  protected leave(): void {
    void this.router.navigateByUrl(this.info.path);
  }
}
