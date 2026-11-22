import { ChangeDetectionStrategy, Component, effect, inject, input, signal, untracked } from '@angular/core';
import { FormBuilder, ReactiveFormsModule } from '@angular/forms';
import { ApprovalsApi } from '../../core/api/api-documents';
import type { EmailApprovalInfoDto } from '../../core/api/api-types';
import { ErrorMessages } from '../../core/errors/error-messages';
import { I18n } from '../../core/i18n/i18n.service';
import { DigitsPipe, NamePipe, NumberPipe, TranslatePipe } from '../../core/i18n/pipes';
import { AuthLayout } from '../auth/auth-layout';
import { MkButton } from '../../shared/ui/button';
import { Field } from '../../shared/ui/form/field';
import { Icon } from '../../shared/ui/icon/icon';
import { MkInput } from '../../shared/ui/input';
import { Skeleton } from '../../shared/ui/skeleton';
import { FINAL_CODES, publicErrorCode } from './public-error';

type Phase = 'loading' | 'ready' | 'done' | 'closed' | 'error';

/**
 * The approval link from the email (`/approve/:token`, no sign-in): what is waiting (document,
 * amount, rule) and Approve / Reject with a comment (a rejection needs one). A link already used,
 * expired or unknown says so plainly.
 */
@Component({
  selector: 'mk-public-approve-page',
  imports: [ReactiveFormsModule, TranslatePipe, DigitsPipe, NumberPipe, NamePipe, AuthLayout, MkButton, MkInput, Field, Icon, Skeleton],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-auth-layout [title]="'public.approve.title' | t" [subtitle]="info()?.tenantName ?? null">
      @switch (phase()) {
        @case ('loading') {
          <div class="panel" aria-busy="true">
            <mk-skeleton height="88px" radius="14px" />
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
          @if (info(); as i) {
            <div class="panel">
              <dl class="facts">
                <dt>{{ 'public.document' | t }}</dt>
                <dd>{{ { nameAr: i.documentTypeAr, nameEn: i.documentTypeEn } | mkName }} <bdi dir="ltr">{{ i.documentReference | mkDigits }}</bdi></dd>
                @if (i.amount !== null) {
                  <dt>{{ 'approvals.amount' | t }}</dt>
                  <dd><bdi dir="ltr" class="mk-num">{{ i.amount | mkNumber: { minimumFractionDigits: 2, maximumFractionDigits: 2 } }}</bdi></dd>
                }
                <dt>{{ 'approvals.rule' | t }}</dt>
                <dd dir="auto">{{ { nameAr: i.ruleNameAr, nameEn: i.ruleNameEn } | mkName }}</dd>
                <dt>{{ 'public.approve.approver' | t }}</dt>
                <dd dir="auto">{{ i.approverName }}</dd>
              </dl>
              @if (phase() === 'done') {
                <p class="message success" role="status"><mk-icon name="check-circle" [size]="20" />{{ (decided() === 'approve' ? 'public.approve.approved' : 'public.approve.rejected') | t }}</p>
              } @else if (phase() === 'closed') {
                <p class="message" role="status"><mk-icon name="info-circle" [size]="20" />{{ 'errors.ALREADY_DECIDED' | t }}</p>
              } @else {
                <form class="form" [formGroup]="form" novalidate (submit)="$event.preventDefault()">
                  <mk-field for="decision-comment" [label]="'public.comment' | t" [control]="form.controls.comment" [hint]="'public.approve.commentHint' | t">
                    <textarea mkInput autosize id="decision-comment" formControlName="comment" rows="3" dir="auto"></textarea>
                  </mk-field>
                  @if (error()) {
                    <p class="message error" role="alert"><mk-icon name="exclamation-circle" [size]="18" />{{ error() }}</p>
                  }
                  <div class="buttons">
                    <button type="button" mkButton="outlined" [loading]="busy() === 'reject'" [disabled]="!!busy()" (click)="decide(false)">{{ 'document.actions.reject' | t }}</button>
                    <button type="button" mkButton="filled" [loading]="busy() === 'approve'" [disabled]="!!busy()" (click)="decide(true)"><mk-icon name="check" />{{ 'document.actions.approve' | t }}</button>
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
})
export class PublicApprovePage {
  private readonly api = inject(ApprovalsApi);
  private readonly errors = inject(ErrorMessages);
  private readonly i18n = inject(I18n);

  readonly token = input.required<string>();

  protected readonly info = signal<EmailApprovalInfoDto | null>(null);
  protected readonly phase = signal<Phase>('loading');
  protected readonly message = signal('');
  protected readonly retryable = signal(true);
  protected readonly error = signal<string | null>(null);
  protected readonly busy = signal<'approve' | 'reject' | null>(null);
  protected readonly decided = signal<'approve' | 'reject' | null>(null);
  protected readonly form = inject(FormBuilder).nonNullable.group({ comment: [''] });

  constructor() {
    effect(() => {
      this.token();
      untracked(() => void this.load());
    });
  }

  protected async load(): Promise<void> {
    this.phase.set('loading');
    try {
      const info = await this.api.emailInfo(this.token());
      this.info.set(info);
      this.phase.set(info.stillPending ? 'ready' : 'closed');
    } catch (failure) {
      this.fail(failure);
    }
  }

  protected async decide(approve: boolean): Promise<void> {
    const comment = this.form.getRawValue().comment.trim();
    if (!approve && !comment) {
      this.error.set(this.i18n.t('errors.REASON_REQUIRED'));
      return;
    }
    this.busy.set(approve ? 'approve' : 'reject');
    this.error.set(null);
    try {
      await this.api.emailDecide(this.token(), approve, comment || null);
      this.decided.set(approve ? 'approve' : 'reject');
      this.phase.set('done');
    } catch (failure) {
      const code = publicErrorCode(failure);
      if (code === 'ALREADY_DECIDED') this.phase.set('closed');
      else if (FINAL_CODES.includes(code)) this.fail(failure);
      else this.error.set(this.errors.describe(failure));
    } finally {
      this.busy.set(null);
    }
  }

  private fail(failure: unknown): void {
    const code = publicErrorCode(failure);
    this.retryable.set(!FINAL_CODES.includes(code));
    this.message.set(this.i18n.has(`errors.${code}`) ? this.i18n.t(`errors.${code}`) : this.errors.describe(failure));
    this.phase.set('error');
  }
}
