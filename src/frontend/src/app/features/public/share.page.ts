import { ChangeDetectionStrategy, Component, DestroyRef, effect, inject, input, signal, untracked } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { DomSanitizer, SafeResourceUrl } from '@angular/platform-browser';
import { ApiError } from '../../core/api/api-error';
import { PublicShareApi } from '../../core/api/api-workspace';
import type { PublicShareDto } from '../../core/api/api-types';
import { ErrorMessages } from '../../core/errors/error-messages';
import { I18n } from '../../core/i18n/i18n.service';
import { DatePipe, DigitsPipe, NamePipe, NumberPipe, TranslatePipe } from '../../core/i18n/pipes';
import { saveBlob } from '../../shared/data-grid/saved-filters';
import { AuthLayout } from '../auth/auth-layout';
import { MkButton } from '../../shared/ui/button';
import { Field } from '../../shared/ui/form/field';
import { Icon } from '../../shared/ui/icon/icon';
import { MkInput } from '../../shared/ui/input';
import { Skeleton } from '../../shared/ui/skeleton';
import { FINAL_CODES, publicErrorCode } from './public-error';

type Phase = 'loading' | 'ready' | 'error';

/**
 * A shared quotation's answers (P12, ADR 0014 §7; Sales' share-link handler runs inside the response): an expired one can no longer be
 * accepted (410, the link stays unanswered: it may still be rejected); one replaced by a revision, answered meanwhile by phone, or not
 * released has nothing more to offer. Other document types never answer these codes.
 */
const QUOTATION_EXPIRED = 'SA_QUOTATION_EXPIRED';
const QUOTATION_FINAL = ['SA_QUOTATION_SUPERSEDED', 'SA_QUOTATION_ANSWERED', 'SA_SOURCE_NOT_RELEASED'];

/** The validity date an expired quotation's answer carries (`details.validUntil`), or today. */
function expiryOf(failure: unknown): string {
  const value = ApiError.from(failure).details['validUntil'];
  return typeof value === 'string' && value ? value : new Date().toISOString().slice(0, 10);
}

/**
 * A shared document (`/s/:token`, no sign-in): who shares it, the document, its amount and date,
 * the PDF to view or download, and — for an approval link — Accept / Reject with the person's name
 * and a comment. Expired, revoked or unknown links and a second answer are explained.
 */
@Component({
  selector: 'mk-public-share-page',
  imports: [ReactiveFormsModule, TranslatePipe, DatePipe, DigitsPipe, NamePipe, NumberPipe, AuthLayout, MkButton, MkInput, Field, Icon, Skeleton],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-auth-layout [title]="'public.share.title' | t" [subtitle]="share()?.tenantName ?? null">
      @switch (phase()) {
        @case ('loading') {
          <div class="panel" aria-busy="true">
            <mk-skeleton height="120px" radius="14px" />
            <mk-skeleton height="44px" radius="14px" />
          </div>
        }
        @case ('error') {
          <div class="panel">
            <p class="message error" role="alert"><mk-icon name="exclamation-circle" [size]="20" />{{ message() }}</p>
            @if (retryable()) {
              <button type="button" mkButton="tonal" block (click)="load()">{{ 'common.retry' | t }}</button>
            }
          </div>
        }
        @default {
          @if (share(); as s) {
            <div class="panel">
              <dl class="facts">
                <dt>{{ 'public.document' | t }}</dt>
                <dd>{{ { nameAr: s.typeNameAr, nameEn: s.typeNameEn } | mkName }} <bdi dir="ltr">{{ s.number | mkDigits }}</bdi></dd>
                <dt>{{ 'public.date' | t }}</dt>
                <dd><bdi>{{ s.documentDate | mkDate }}</bdi></dd>
                @if (s.amount !== null) {
                  <dt>{{ 'approvals.amount' | t }}</dt>
                  <dd><bdi dir="ltr" class="mk-num">{{ s.amount | mkNumber: { minimumFractionDigits: 2, maximumFractionDigits: 2 } }}</bdi></dd>
                }
                <dt>{{ 'public.share.validUntil' | t }}</dt>
                <dd><bdi>{{ s.expiresAt | mkDate }}</bdi></dd>
              </dl>
              <div class="buttons">
                <button type="button" mkButton="outlined" [loading]="pdfBusy()" (click)="preview()"><mk-icon name="eye" />{{ 'public.share.view' | t }}</button>
                <button type="button" mkButton="tonal" (click)="download()"><mk-icon name="download" />{{ 'public.share.download' | t }}</button>
              </div>
              @if (pdfUrl()) {
                <div class="preview"><iframe [src]="pdfUrl()" [title]="'print.preview' | t"></iframe></div>
              }
              @if (s.response) {
                <p class="message" [class.success]="s.response === 'Accepted'" role="status">
                  <mk-icon [name]="s.response === 'Accepted' ? 'check-circle' : 'times-circle'" [size]="20" />
                  {{ (s.response === 'Accepted' ? 'public.share.accepted' : 'public.share.rejected') | t }}
                  @if (s.respondedAt) {
                    · <bdi>{{ s.respondedAt | mkDate: 'datetime' }}</bdi>
                  }
                </p>
              } @else if (s.purpose === 'Approval') {
                <form class="form" [formGroup]="form" novalidate (submit)="$event.preventDefault()">
                  <p class="hint">{{ 'public.share.askAnswer' | t }}</p>
                  <mk-field for="responder-name" [label]="'public.share.name' | t" [control]="form.controls.name" required>
                    <input mkInput id="responder-name" formControlName="name" autocomplete="name" dir="auto" />
                  </mk-field>
                  <mk-field for="responder-comment" [label]="'public.comment' | t" [control]="form.controls.comment">
                    <textarea mkInput autosize id="responder-comment" formControlName="comment" rows="3" dir="auto"></textarea>
                  </mk-field>
                  @if (expiredOn(); as date) {
                    <p class="message error" role="alert"><mk-icon name="clock" [size]="18" />{{ 'sales.share.expired' | t: { date: (date | mkDate) } }}</p>
                  } @else if (error()) {
                    <p class="message error" role="alert"><mk-icon name="exclamation-circle" [size]="18" />{{ error() }}</p>
                  }
                  <div class="buttons">
                    <button type="button" mkButton="outlined" [loading]="busy() === 'reject'" [disabled]="!!busy()" (click)="respond(false)">{{ 'public.share.reject' | t }}</button>
                    @if (!expiredOn()) {
                      <button type="button" mkButton="filled" [loading]="busy() === 'accept'" [disabled]="!!busy()" (click)="respond(true)"><mk-icon name="check" />{{ 'public.share.accept' | t }}</button>
                    }
                  </div>
                </form>
              }
            </div>
          }
        }
      }
    </mk-auth-layout>
  `,
  styleUrl: './public.scss',
  styles: `.hint { margin: 0; font: var(--mk-body-m); color: var(--mk-on-surface-variant); }`,
})
export class PublicSharePage {
  private readonly api = inject(PublicShareApi);
  private readonly errors = inject(ErrorMessages);
  private readonly i18n = inject(I18n);
  private readonly sanitizer = inject(DomSanitizer);

  readonly token = input.required<string>();

  protected readonly share = signal<PublicShareDto | null>(null);
  protected readonly phase = signal<Phase>('loading');
  protected readonly message = signal('');
  protected readonly retryable = signal(true);
  protected readonly error = signal<string | null>(null);
  protected readonly busy = signal<'accept' | 'reject' | null>(null);
  protected readonly pdfBusy = signal(false);
  protected readonly pdfUrl = signal<SafeResourceUrl | null>(null);
  /** A quotation past its validity (SA_QUOTATION_EXPIRED): it can still be rejected, no longer accepted. */
  protected readonly expiredOn = signal<string | null>(null);
  private objectUrl: string | null = null;
  protected readonly form = inject(FormBuilder).nonNullable.group({ name: ['', [Validators.required, Validators.maxLength(120)]], comment: [''] });

  constructor() {
    effect(() => {
      this.token();
      untracked(() => void this.load());
    });
    inject(DestroyRef).onDestroy(() => {
      if (this.objectUrl) URL.revokeObjectURL(this.objectUrl);
    });
  }

  protected async load(): Promise<void> {
    this.phase.set('loading');
    this.expiredOn.set(null);
    try {
      this.share.set(await this.api.view(this.token()));
      this.phase.set('ready');
    } catch (failure) {
      this.fail(failure);
    }
  }

  private async pdf(): Promise<{ blob: Blob; fileName: string | null } | null> {
    this.pdfBusy.set(true);
    try {
      return await this.api.pdf(this.token());
    } catch (failure) {
      const code = publicErrorCode(failure);
      if (FINAL_CODES.includes(code)) this.fail(failure);
      else this.error.set(this.errors.describe(failure));
      return null;
    } finally {
      this.pdfBusy.set(false);
    }
  }

  protected async preview(): Promise<void> {
    if (this.pdfUrl()) return;
    const file = await this.pdf();
    if (!file) return;
    this.objectUrl = URL.createObjectURL(file.blob);
    this.pdfUrl.set(this.sanitizer.bypassSecurityTrustResourceUrl(this.objectUrl));
  }

  protected async download(): Promise<void> {
    const file = await this.pdf();
    if (file) saveBlob(file.blob, file.fileName ?? `${this.share()?.number ?? 'document'}.pdf`);
  }

  protected async respond(accept: boolean): Promise<void> {
    if (this.form.invalid) {
      this.form.markAllAsTouched();
      return;
    }
    const { name, comment } = this.form.getRawValue();
    this.busy.set(accept ? 'accept' : 'reject');
    this.error.set(null);
    try {
      await this.api.respond(this.token(), accept, name.trim(), comment.trim() || null);
      this.share.update((s) => (s ? { ...s, response: accept ? 'Accepted' : 'Rejected', respondedAt: new Date().toISOString() } : s));
    } catch (failure) {
      const code = publicErrorCode(failure);
      if (code === 'ALREADY_RESPONDED') await this.load();
      else if (code === QUOTATION_EXPIRED) this.expiredOn.set(expiryOf(failure));
      else if (FINAL_CODES.includes(code) || QUOTATION_FINAL.includes(code)) this.fail(failure);
      else this.error.set(this.errors.describe(failure));
    } finally {
      this.busy.set(null);
    }
  }

  private fail(failure: unknown): void {
    const code = publicErrorCode(failure);
    this.retryable.set(!FINAL_CODES.includes(code) && !QUOTATION_FINAL.includes(code));
    this.message.set(this.i18n.has(`errors.${code}`) ? this.i18n.t(`errors.${code}`) : this.errors.describe(failure));
    this.phase.set('error');
  }
}
