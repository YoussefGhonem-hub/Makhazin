import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import type { ApprovalRequestDto, ApprovalStepDto } from '../../core/api/api-types';
import { DatePipe, MoneyPipe, NamePipe, TranslatePipe } from '../../core/i18n/pipes';
import { Badge, BadgeTone } from '../ui/chips';
import { Icon } from '../ui/icon/icon';
import type { IconName } from '../ui/icon/icons.generated';

const REQUEST_TONES: Record<string, BadgeTone> = { Pending: 'warning', Approved: 'success', Rejected: 'danger', Cancelled: 'neutral' };
const STEP_ICONS: Record<string, IconName> = { Waiting: 'circle', Pending: 'hourglass', Approved: 'check-circle', Rejected: 'times-circle', Cancelled: 'ban' };

/**
 * The approval requests of a document, newest first: the rule, who asked, and each step — who
 * approves it, its state, who decided, when, through which channel and with what comment.
 */
@Component({
  selector: 'mk-approval-history',
  imports: [TranslatePipe, DatePipe, MoneyPipe, NamePipe, Badge, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h2 class="title">{{ 'approvals.history' | t }}</h2>
    @for (request of ordered(); track request.id) {
      <article class="request">
        <header class="head">
          <span class="rule" dir="auto">{{ { nameAr: request.ruleNameAr, nameEn: request.ruleNameEn } | mkName }}</span>
          <mk-badge [tone]="tone(request.status)">{{ 'approvals.status.' + request.status | t }}</mk-badge>
        </header>
        <p class="asked">
          {{ 'approvals.requestedBy' | t: { name: request.requestedByName || '—' } }} · <bdi>{{ request.requestedAt | mkDate: 'datetime' }}</bdi>
          @if (request.amount !== null) {
            · <bdi dir="ltr" class="mk-num">{{ request.amount | mkMoney: currency() }}</bdi>
          }
        </p>
        <ol class="steps">
          @for (step of request.steps; track step.order) {
            <li [attr.data-status]="step.status" [attr.aria-current]="request.status === 'Pending' && step.order === request.currentStep ? 'step' : null">
              <mk-icon class="icon" [name]="icon(step)" [size]="18" />
              <div class="step">
                <div class="line">
                  <span class="order">{{ 'approvals.stepOf' | t: { step: step.order, of: request.steps.length } }}</span>
                  <span dir="auto">{{ approver(step) || ('approvals.byRole' | t) }}</span>
                  <span class="state">{{ 'approvals.stepStatus.' + step.status | t }}</span>
                </div>
                @if (step.decidedAt) {
                  <p class="decided">
                    {{ 'approvals.decidedBy' | t: { name: step.decidedByName || '—' } }} · <bdi>{{ step.decidedAt | mkDate: 'datetime' }}</bdi>
                    @if (step.channel) {
                      · {{ 'chatter.channel.' + step.channel | t }}
                    }
                  </p>
                }
                @if (step.comment) {
                  <p class="comment" dir="auto">{{ step.comment }}</p>
                }
              </div>
            </li>
          }
        </ol>
      </article>
    } @empty {
      <p class="empty">{{ 'approvals.noHistory' | t }}</p>
    }
  `,
  styles: `
    :host { display: grid; gap: 12px; padding: 20px; border-radius: var(--mk-card-radius); background: var(--mk-card); }
    :host-context([data-density='desktop']) { background: var(--mk-desktop-card); border: 1px solid var(--mk-outline-variant); }
    .title { margin: 0; font: var(--mk-title-m); font-weight: 600; }
    .request { display: grid; gap: 8px; }
    .request + .request { padding-block-start: 12px; border-block-start: 1px dashed var(--mk-outline-variant); }
    .head { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
    .rule { font: var(--mk-title-s); }
    .asked, .decided { margin: 0; font: var(--mk-body-s); color: var(--mk-on-surface-variant); }
    .steps { display: grid; gap: 10px; margin: 0; padding: 0; list-style: none; }
    li { display: grid; grid-template-columns: 18px minmax(0, 1fr); gap: 10px; align-items: start; }
    .icon { color: var(--mk-on-surface-variant); margin-block-start: 1px; }
    li[data-status='Approved'] .icon { color: var(--mk-primary); }
    li[data-status='Rejected'] .icon { color: var(--mk-error); }
    li[data-status='Pending'] .icon { color: var(--mk-tertiary); }
    .line { display: flex; flex-wrap: wrap; gap: 4px 10px; font: var(--mk-body-m); }
    .order { color: var(--mk-on-surface-variant); }
    .state { font: var(--mk-label-m); color: var(--mk-on-surface-variant); }
    li[aria-current='step'] .state { color: var(--mk-tertiary); }
    .comment { margin: 4px 0 0; padding: 6px 10px; border-inline-start: 2px solid var(--mk-outline-variant); font: var(--mk-body-s); white-space: pre-wrap; }
    .empty { margin: 0; font: var(--mk-body-m); color: var(--mk-on-surface-variant); }
  `,
})
export class ApprovalHistory {
  readonly requests = input<ApprovalRequestDto[]>([]);
  readonly currency = input('EGP');

  protected readonly ordered = computed(() => [...this.requests()].sort((a, b) => b.requestedAt.localeCompare(a.requestedAt)));

  protected tone(status: string): BadgeTone {
    return REQUEST_TONES[status] ?? 'neutral';
  }

  protected icon(step: ApprovalStepDto): IconName {
    return STEP_ICONS[step.status] ?? 'circle';
  }

  protected approver(step: ApprovalStepDto): string {
    return step.assignedUserName ?? step.approverUserName ?? '';
  }
}
