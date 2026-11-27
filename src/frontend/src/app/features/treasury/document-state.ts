import { Signal, computed, effect, inject, signal, untracked } from '@angular/core';
import { FormGroup } from '@angular/forms';
import { DocumentsApi } from '../../core/api/api-documents';
import { ApiError, isApiError } from '../../core/api/api-error';
import type { ApprovalRequestDto, DocumentStatus, LinkGroupDto } from '../../core/api/api-types';
import { ErrorMessages, applyServerErrors, formPath, serverErrorPaths } from '../../core/errors/error-messages';
import { I18n } from '../../core/i18n/i18n.service';
import { PageService } from '../../core/layout/page.service';
import { SessionService } from '../../core/session/session.service';
import { DocumentTypes } from '../../shared/document/document-types';
import { displayNumber } from '../../shared/document/lifecycle';
import type { ViewState } from '../../shared/ui/state-switcher';
import type { SubmitStatus } from '../../shared/ui/submit-button';
import { TREASURY_MODULE } from './treasury.access';

/** What every treasury document carries. */
export interface TreasuryDocument {
  id: string;
  number: string | null;
  draftReference: string;
  status: DocumentStatus;
  rowVersion: string;
}

export interface DocumentStateOptions<T extends TreasuryDocument> {
  /** The route's id; null or `new` starts a draft. */
  id: Signal<string | null>;
  type: () => string;
  resource: () => string;
  load: (id: string) => Promise<T>;
  /** Puts a loaded document into the form. */
  apply: (doc: T) => void;
  startNew: () => void;
  /** The title of a document not saved yet. */
  newTitle: () => string;
}

/**
 * The load → edit → save → post life of a treasury document page (vouchers, transfers, custody settlements): the
 * document with its approvals and links, what the user may do, the save bar's state, the conflict banner and where the
 * server's field errors go (header controls and line paths). Call in an injection context.
 */
export function documentState<T extends TreasuryDocument>(options: DocumentStateOptions<T>) {
  const documents = inject(DocumentsApi);
  const types = inject(DocumentTypes);
  const session = inject(SessionService);
  const errors = inject(ErrorMessages);
  const i18n = inject(I18n);
  const page = inject(PageService);

  const doc = signal<T | null>(null);
  const approvals = signal<ApprovalRequestDto[]>([]);
  const links = signal<LinkGroupDto[]>([]);
  const loadError = signal<string | null>(null);
  const conflict = signal(false);
  const saveStatus = signal<SubmitStatus>('idle');
  const saveError = signal<string | null>(null);
  const failures = signal(0);
  const serverErrors = signal<Record<string, string>>({});

  const isNew = computed(() => !options.id() || options.id() === 'new');
  const state = computed<ViewState>(() => (loadError() ? 'error' : isNew() || doc() ? 'content' : 'loading'));
  const status = computed<DocumentStatus>(() => doc()?.status ?? 'Draft');
  const editable = computed(() => status() === 'Draft' && session.can(`${options.resource()}.${isNew() ? 'create' : 'edit'}`, TREASURY_MODULE));
  const number = computed(() => {
    const d = doc();
    return d ? displayNumber(d) : options.newTitle();
  });
  const typeInfo = computed(() => types.info(options.type()));
  const canDecide = computed(() => approvals().some((a) => a.status === 'Pending' && a.canDecide));

  async function load(): Promise<void> {
    const id = options.id();
    if (!id || id === 'new') return;
    loadError.set(null);
    conflict.set(false);
    saveError.set(null);
    serverErrors.set({});
    try {
      const type = options.type();
      const [loaded, requests, linked] = await Promise.all([
        options.load(id),
        documents.approvals(type, id).catch(() => [] as ApprovalRequestDto[]),
        documents.links(type, id).catch(() => [] as LinkGroupDto[]),
      ]);
      doc.set(loaded);
      options.apply(loaded);
      approvals.set(requests);
      links.set(linked);
    } catch (failure) {
      loadError.set(errors.describe(failure));
    }
  }

  /** Runs a save; the saved document, or null with the errors shown (bar, fields, lines, conflict banner). */
  async function save(form: FormGroup, run: () => Promise<T>): Promise<T | null> {
    saveStatus.set('loading');
    saveError.set(null);
    conflict.set(false);
    serverErrors.set({});
    try {
      const saved = await run();
      saveStatus.set('success');
      setTimeout(() => saveStatus.set('idle'), 1200);
      return saved;
    } catch (failure) {
      saveStatus.set('idle');
      failures.update((n) => n + 1);
      if (isApiError(failure, 'CONCURRENCY_CONFLICT')) {
        conflict.set(true);
        return null;
      }
      const error = ApiError.from(failure);
      const normalized = new ApiError(error.status, error.code, Object.fromEntries(Object.entries(error.fieldErrors).map(([path, codes]) => [formPath(path), codes])), error.details);
      const paths = serverErrorPaths(normalized);
      serverErrors.set(paths);
      const onFields = applyServerErrors(form, normalized);
      saveError.set(onFields || Object.keys(paths).length ? fieldSummary(paths) : errors.describe(failure));
      return null;
    }
  }

  /** One failed field reads in full under the bar (a line's error may be below the fold); several are counted. */
  function fieldSummary(paths: Record<string, string>): string {
    const codes = [...new Set(Object.values(paths))];
    return codes.length === 1 ? errors.field(codes[0]) : i18n.t('errors.VALIDATION_FAILED');
  }

  function invalid(message: string): void {
    failures.update((n) => n + 1);
    saveError.set(message);
  }

  effect(() => {
    const id = options.id();
    untracked(() => {
      if (!id || id === 'new') {
        doc.set(null);
        approvals.set([]);
        links.set([]);
        loadError.set(null);
        options.startNew();
      } else {
        void load();
      }
    });
  });
  effect(() => {
    const title = number();
    untracked(() => page.setTitle(title));
  });
  void types.load().catch(() => undefined);

  return {
    doc,
    approvals: approvals.asReadonly(),
    links: links.asReadonly(),
    loadError: loadError.asReadonly(),
    conflict: conflict.asReadonly(),
    saveStatus: saveStatus.asReadonly(),
    saveError,
    failures: failures.asReadonly(),
    serverErrors: serverErrors.asReadonly(),
    isNew,
    state,
    status,
    editable,
    number,
    typeInfo,
    canDecide,
    load,
    save,
    invalid,
  };
}

/** Brings the first field with an error into view. */
export function focusFirstError(selector: string): void {
  setTimeout(() => {
    const field = document.querySelector<HTMLElement>(`${selector} .mk-field--invalid, ${selector} [aria-invalid="true"], ${selector} td.invalid`);
    field?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  });
}
