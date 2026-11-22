import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { DocumentsApi } from '../../core/api/api-documents';
import { isApiError } from '../../core/api/api-error';
import type { DocumentStatus, LifecycleResult } from '../../core/api/api-types';
import { Notify } from '../../core/errors/notify.service';
import { I18n } from '../../core/i18n/i18n.service';
import { TranslatePipe } from '../../core/i18n/pipes';
import { SessionService } from '../../core/session/session.service';
import { MkButton } from '../ui/button';
import { ConfirmService } from '../ui/confirm';
import { MkDialog, MkDialogFooter } from '../ui/dialog';
import { Field } from '../ui/form/field';
import { Icon } from '../ui/icon/icon';
import { MkInput } from '../ui/input';
import { MenuItem, MkMenuButton } from '../ui/menu';
import { EmailDialog } from './email-dialog';
import { DocumentAction, availableActions, idempotencyKey } from './lifecycle';
import { PrintDialog } from './print-dialog';
import { ShareDialog } from './share-dialog';

type Asked = 'approve' | 'reject' | 'cancel';

/**
 * The lifecycle buttons of a document's title row (ADR 0003): Submit, Approve / Reject (for the
 * approver of the current step), Post (each click carries a fresh Idempotency-Key), Cancel with a
 * reason (a posted document gets a reversal), Delete a draft — plus Print, Email and Share.
 * Reject and Cancel ask for a reason; Approve takes an optional comment.
 * `beforeAction` lets the page save pending edits first; `changed` reports the new state.
 */
@Component({
  selector: 'mk-document-actions',
  imports: [ReactiveFormsModule, TranslatePipe, MkButton, MkMenuButton, MkDialog, MkDialogFooter, MkInput, Field, Icon, PrintDialog, EmailDialog, ShareDialog],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'mk-document-actions' },
  template: `
    @if (has('submit')) {
      <button type="button" mkButton="outlined" [loading]="busy() === 'submit'" [disabled]="!!busy()" (click)="run('submit')"><mk-icon name="send" />{{ 'document.actions.submit' | t }}</button>
    }
    @if (has('reject')) {
      <button type="button" mkButton="danger-text" [disabled]="!!busy()" (click)="ask('reject')">{{ 'document.actions.reject' | t }}</button>
    }
    @if (has('approve')) {
      <button type="button" mkButton="filled" [loading]="busy() === 'approve'" [disabled]="!!busy()" (click)="ask('approve')"><mk-icon name="check" />{{ 'document.actions.approve' | t }}</button>
    }
    @if (has('post')) {
      <button type="button" mkButton="filled" [loading]="busy() === 'post'" [disabled]="!!busy()" (click)="run('post')"><mk-icon name="stamp" />{{ 'document.actions.post' | t }}</button>
    }
    @if (has('cancel')) {
      <button type="button" mkButton="danger-text" [disabled]="!!busy()" (click)="ask('cancel')">{{ (status() === 'Posted' ? 'document.actions.reverse' : 'document.actions.cancel') | t }}</button>
    }
    @if (moreItems().length) {
      <mk-menu-button [items]="moreItems()" [label]="'document.actions.more' | t" />
    }

    <mk-dialog [visible]="asked() !== null" (visibleChange)="!$event && asked.set(null)" [header]="askTitle() | t" width="30rem">
      <form id="mk-doc-ask" class="ask" [formGroup]="askForm" (ngSubmit)="confirmAsked()" novalidate>
        <p class="ask-text">{{ askText() | t: { number: number() } }}</p>
        <mk-field for="doc-reason" [label]="(asked() === 'approve' ? 'document.commentOptional' : 'document.reason') | t" [control]="askForm.controls.text" [required]="asked() !== 'approve'">
          <textarea mkInput autosize id="doc-reason" formControlName="text" rows="3" dir="auto"></textarea>
        </mk-field>
      </form>
      <ng-container mkDialogFooter>
        <button type="button" mkButton="text" (click)="asked.set(null)">{{ 'common.cancel' | t }}</button>
        <button type="submit" form="mk-doc-ask" [mkButton]="asked() === 'approve' ? 'filled' : 'danger'" [loading]="!!busy()">{{ askAction() | t }}</button>
      </ng-container>
    </mk-dialog>

    <mk-print-dialog [(visible)]="printing" [typeKey]="typeKey()" [documentId]="documentId()" [number]="number()" />
    <mk-email-dialog [(visible)]="emailing" [typeKey]="typeKey()" [documentId]="documentId()" [number]="number()" (visibleChange)="!$event && activity.emit()" />
    <mk-share-dialog [(visible)]="sharing" [entityType]="typeKey()" [entityId]="documentId()" [number]="number()" [allowApproval]="true" (changed)="activity.emit()" />
  `,
  styles: `
    :host { display: contents; }
    .ask { display: grid; gap: 12px; }
    .ask-text { margin: 0; font: var(--mk-body); color: var(--mk-on-surface-variant); }
  `,
})
export class DocumentActions {
  private readonly api = inject(DocumentsApi);
  private readonly session = inject(SessionService);
  private readonly notify = inject(Notify);
  private readonly confirm = inject(ConfirmService);
  private readonly i18n = inject(I18n);

  readonly typeKey = input.required<string>();
  readonly documentId = input.required<string>();
  readonly status = input.required<DocumentStatus>();
  readonly number = input('');
  /** The permission resource of the type (`samples.requests`). */
  readonly resource = input.required<string>();
  readonly module = input<string | null>(null);
  readonly supportsApproval = input(false);
  readonly supportsPosting = input(true);
  readonly supportsCancellation = input(true);
  /** The open approval request lets this user decide. */
  readonly canDecide = input(false);
  /** Runs before Submit / Post (the page saves pending edits); resolve false to stop. */
  readonly beforeAction = input<(() => Promise<boolean>) | null>(null);

  /** A lifecycle step happened. */
  readonly changed = output<LifecycleResult>();
  readonly deleted = output<void>();
  /** Something the timeline records happened (email sent, link shared). */
  readonly activity = output<void>();

  protected readonly busy = signal<DocumentAction | null>(null);
  protected readonly asked = signal<Asked | null>(null);
  protected readonly printing = signal(false);
  protected readonly emailing = signal(false);
  protected readonly sharing = signal(false);
  protected readonly askForm = inject(FormBuilder).nonNullable.group({ text: [''] });

  protected readonly actions = computed(() =>
    availableActions({
      status: this.status(),
      supportsApproval: this.supportsApproval(),
      supportsPosting: this.supportsPosting(),
      supportsCancellation: this.supportsCancellation(),
      canDecide: this.canDecide(),
      can: (action) => this.session.can(`${this.resource()}.${action}`, this.module()),
    }),
  );

  protected has(action: DocumentAction): boolean {
    return this.actions().includes(action);
  }

  protected readonly moreItems = computed<MenuItem[]>(() => {
    this.i18n.locale();
    const t = (key: string) => this.i18n.t(key);
    const items: MenuItem[] = [];
    if (this.has('print')) {
      items.push({ label: t('document.actions.print'), icon: 'print', command: () => this.printing.set(true) });
      items.push({ label: t('document.actions.email'), icon: 'envelope', command: () => this.emailing.set(true) });
      items.push({ label: t('document.actions.share'), icon: 'share', command: () => this.sharing.set(true) });
    }
    if (this.has('delete')) {
      if (items.length) items.push({ separator: true });
      items.push({ label: t('document.actions.delete'), icon: 'trash', danger: true, command: () => void this.remove() });
    }
    return items;
  });

  protected readonly askTitle = computed(() => `document.ask.${this.asked() ?? 'approve'}.title`);
  protected readonly askText = computed(() => (this.asked() === 'cancel' && this.status() === 'Posted' ? 'document.ask.reverse.text' : `document.ask.${this.asked() ?? 'approve'}.text`));
  protected readonly askAction = computed(() => (this.asked() === 'cancel' && this.status() === 'Posted' ? 'document.actions.reverse' : `document.actions.${this.asked() ?? 'approve'}`));

  protected ask(action: Asked): void {
    this.askForm.reset({ text: '' });
    const control = this.askForm.controls.text;
    control.setValidators(action === 'approve' ? [] : [Validators.required]);
    control.updateValueAndValidity();
    this.asked.set(action);
  }

  protected async confirmAsked(): Promise<void> {
    const action = this.asked();
    if (!action) return;
    if (this.askForm.invalid) {
      this.askForm.markAllAsTouched();
      return;
    }
    const text = this.askForm.getRawValue().text.trim();
    const done = await this.run(action, text);
    if (done) this.asked.set(null);
  }

  /** Runs one lifecycle step; resolves true when it went through. */
  protected async run(action: DocumentAction, text = ''): Promise<boolean> {
    if (this.busy()) return false;
    const before = this.beforeAction();
    if ((action === 'submit' || action === 'post') && before && !(await before())) return false;
    this.busy.set(action);
    const type = this.typeKey();
    const id = this.documentId();
    try {
      let result: LifecycleResult;
      switch (action) {
        case 'submit':
          result = await this.api.submit(type, id);
          break;
        case 'approve':
          result = await this.api.approve(type, id, text || null);
          break;
        case 'reject':
          result = await this.api.reject(type, id, text);
          break;
        case 'post':
          result = await this.api.postDocument(type, id, idempotencyKey());
          break;
        case 'cancel':
          result = await this.api.cancel(type, id, text);
          break;
        default:
          return false;
      }
      this.notify.success(`document.done.${action === 'cancel' && result.reversalId ? 'reverse' : action}`, { number: result.displayNumber });
      this.changed.emit(result);
      return true;
    } catch (failure) {
      this.notify.error(failure);
      // The document moved on in the meantime: show what it is now.
      if (isApiError(failure, 'INVALID_TRANSITION', 'DOCUMENT_NOT_EDITABLE', 'DOCUMENT_POSTED', 'CONCURRENCY_CONFLICT')) {
        this.changed.emit({ id, typeKey: type, status: this.status(), displayNumber: this.number() });
      }
      return false;
    } finally {
      this.busy.set(null);
    }
  }

  private async remove(): Promise<void> {
    const ok = await this.confirm.ask({ titleKey: 'document.ask.delete.title', messageKey: 'document.ask.delete.text', params: { number: this.number() }, acceptKey: 'document.actions.delete', danger: true });
    if (!ok) return;
    try {
      await this.api.remove(this.typeKey(), this.documentId());
      this.notify.success('document.done.delete', { number: this.number() });
      this.deleted.emit();
    } catch (failure) {
      this.notify.error(failure);
    }
  }

  /** Opens the print preview (also from a keyboard shortcut on the page). */
  print(): void {
    this.printing.set(true);
  }
}
