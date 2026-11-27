import { Clipboard } from '@angular/cdk/clipboard';
import { ChangeDetectionStrategy, Component, booleanAttribute, computed, inject, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import type { EReceiptChainStatus, EReceiptDto } from '../../../core/api/api-pos.types';
import { Notify } from '../../../core/errors/notify.service';
import { I18n } from '../../../core/i18n/i18n.service';
import { AmountPipe, DatePipe, TranslatePipe } from '../../../core/i18n/pipes';
import { MkIconButton } from '../../../shared/ui/button';
import { Badge, BadgeTone } from '../../../shared/ui/chips';
import { Icon } from '../../../shared/ui/icon/icon';
import { QrCode } from '../../../shared/ui/qr-code';
import { PosDeadline, PosEReceiptState } from '../shared/pos-parts';
import { issueText, parseIssue } from '../shared/pos-rules';

const CHAIN_TONES: Record<EReceiptChainStatus, BadgeTone> = { Verified: 'success', Unverified: 'attention', Broken: 'danger' };

/** The issues of an e-receipt in words, the blocking ones first (notes such as `clockAhead` last). */
export function describedIssues(issues: readonly string[], i18n: Pick<I18n, 't' | 'has'>): { code: string; text: string; note: boolean }[] {
  return issues
    .map((code) => ({ code, text: issueText(code, (k, p) => i18n.t(k, p), (k) => i18n.has(k)), note: parseIssue(code).note }))
    .sort((a, b) => Number(a.note) - Number(b.note));
}

/**
 * An Egyptian e-receipt as the device issued it (D11, ADR 0015 §14): its UUID (copy), ETA state, chain check, what is wrong with it in
 * words, the QR the device printed, the POS serial and number, issue and arrival times, the 24-hour deadline (and the 96-hour one for a
 * correction), the previous and referenced UUIDs, and what P44 recorded. The raw JSON is the e-receipts drawer's.
 */
@Component({
  selector: 'mk-pos-ereceipt-details',
  imports: [RouterLink, TranslatePipe, DatePipe, AmountPipe, MkIconButton, Badge, Icon, QrCode, PosEReceiptState, PosDeadline],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @let e = eReceipt();
    <div class="ereceipt">
      <div class="head">
        <div class="chips">
          <mk-pos-ereceipt-state [state]="e.state" />
          <mk-badge [tone]="chainTone()"><mk-icon [name]="e.chainStatus === 'Broken' ? 'unlink' : 'link'" [size]="13" />{{ 'pos.chainStatus.' + e.chainStatus | t }}</mk-badge>
          <mk-pos-deadline [submitBy]="e.submitBy" [state]="e.state" />
          @if (e.arrivedLate) {
            <mk-badge tone="warning"><mk-icon name="alarm-clock" [size]="13" />{{ 'pos.eReceipts.arrivedLate' | t }}</mk-badge>
          }
        </div>
        <div class="uuid">
          <span class="label">{{ 'pos.eReceipts.uuid' | t }}</span>
          @if (e.uuid) {
            <span class="value"><bdi dir="ltr" class="mono">{{ e.uuid }}</bdi>
              <button type="button" mkIconButton [label]="'pos.eReceipts.copyUuid' | t" (click)="copy(e.uuid)"><mk-icon name="copy" [size]="16" /></button>
            </span>
          } @else {
            <span class="value muted">{{ 'pos.eReceipts.noUuid' | t }}</span>
          }
        </div>
      </div>

      @if (issues().length) {
        <ul class="issues" [attr.aria-label]="'pos.eReceipts.issuesTitle' | t">
          @for (i of issues(); track i.code) {
            <li [class.note]="i.note">
              <mk-icon [name]="i.note ? 'info-circle' : 'exclamation-circle'" [size]="16" />
              <span>{{ i.text }} <bdi dir="ltr" class="code">{{ i.code }}</bdi></span>
            </li>
          }
        </ul>
        @if (e.state === 'NeedsCorrection' || e.state === 'Invalid') {
          <p class="hint">{{ 'pos.eReceipts.correctionHint' | t: { at: (e.correctBy | mkDate: 'datetime') } }}</p>
        }
      }

      <div class="body">
        <dl class="facts">
          <div><dt>{{ 'pos.eReceipts.receiptNumber' | t }}</dt><dd>
            @if (linkReceipt()) {
              <a class="link" [routerLink]="['/pos/receipts', e.receiptId]"><bdi dir="ltr">{{ e.receiptNumber }}</bdi></a>
            } @else {
              <bdi dir="ltr">{{ e.receiptNumber }}</bdi>
            }
            <span class="sub">{{ 'pos.receiptKind.' + e.kind | t }}</span>
          </dd></div>
          <div><dt>{{ 'pos.eReceipts.posSerial' | t }}</dt><dd><bdi dir="ltr" class="mono">{{ e.posSerial }}</bdi></dd></div>
          <div><dt>{{ 'pos.eReceipts.issuedAt' | t }}</dt><dd>{{ e.dateTimeIssued | mkDate: 'datetime' }}</dd></div>
          <div><dt>{{ 'pos.eReceipts.receivedAt' | t }}</dt><dd>{{ e.receivedAt | mkDate: 'datetime' }}</dd></div>
          <div><dt>{{ 'pos.eReceipts.submitBy' | t }}</dt><dd>{{ e.submitBy | mkDate: 'datetime' }}</dd></div>
          @if (e.totalAmount !== null) {
            <div><dt>{{ 'pos.eReceipts.totalAmount' | t }}</dt><dd><bdi dir="ltr" class="mk-num">{{ e.totalAmount | mkAmount: currency() }}</bdi></dd></div>
          }
          @if (e.chainSequence !== null) {
            <div><dt>{{ 'pos.eReceipts.sequence' | t }}</dt><dd><bdi dir="ltr" class="mk-num">{{ e.chainSequence }}</bdi></dd></div>
          }
          <div class="wide"><dt>{{ 'pos.eReceipts.previousUuid' | t }}</dt><dd><bdi dir="ltr" class="mono">{{ e.previousUuid || ('pos.eReceipts.firstOfChain' | t) }}</bdi></dd></div>
          @if (e.referenceUuid) {
            <div class="wide"><dt>{{ 'pos.eReceipts.referenceUuid' | t }}</dt><dd><bdi dir="ltr" class="mono">{{ e.referenceUuid }}</bdi></dd></div>
          }
          @if (e.referenceOldUuid) {
            <div class="wide"><dt>{{ 'pos.eReceipts.referenceOldUuid' | t }}</dt><dd><bdi dir="ltr" class="mono">{{ e.referenceOldUuid }}</bdi></dd></div>
          }
          @if (e.attempts > 0 || e.submissionUuid || e.statusMessage) {
            <div><dt>{{ 'pos.eReceipts.attempts' | t }}</dt><dd><bdi dir="ltr" class="mk-num">{{ e.attempts }}</bdi></dd></div>
            @if (e.submissionUuid) {
              <div class="wide"><dt>{{ 'pos.eReceipts.submissionUuid' | t }}</dt><dd><bdi dir="ltr" class="mono">{{ e.submissionUuid }}</bdi></dd></div>
            }
            @if (e.statusMessage) {
              <div class="wide"><dt>{{ 'pos.eReceipts.statusMessage' | t }}</dt><dd>{{ e.statusMessage }}</dd></div>
            }
          }
          @if (e.correctionOfId) {
            <div class="wide"><dt>{{ 'pos.eReceipts.correctionOf' | t }}</dt><dd class="muted">{{ 'pos.eReceipts.isCorrection' | t }}</dd></div>
          }
          @if (e.correctedById) {
            <div class="wide"><dt>{{ 'pos.eReceipts.correctedBy' | t }}</dt><dd class="muted">{{ 'pos.eReceipts.wasCorrected' | t }}</dd></div>
          }
        </dl>
        @if (e.qrPayload) {
          <figure class="qr">
            <mk-qr-code [value]="e.qrPayload" [label]="'pos.eReceipts.qr' | t" />
            <figcaption>{{ 'pos.eReceipts.qrCaption' | t }}</figcaption>
          </figure>
        }
      </div>
    </div>
  `,
  styles: `
    :host { display: block; }
    .ereceipt { display: grid; gap: 14px; }
    .head { display: grid; gap: 10px; }
    .chips { display: flex; flex-wrap: wrap; gap: 6px; }
    .uuid { display: grid; gap: 2px; }
    .label { font: var(--mk-label-m); color: var(--mk-on-surface-variant); }
    .value { display: flex; align-items: center; gap: 4px; font: var(--mk-body-m); min-inline-size: 0; }
    .mono { font-family: ui-monospace, 'Cascadia Mono', Consolas, monospace; font-size: 0.9em; overflow-wrap: anywhere; word-break: break-all; }
    .muted { color: var(--mk-on-surface-variant); }
    .issues { display: grid; gap: 6px; margin: 0; padding: 10px 12px; list-style: none; border-radius: var(--mk-field-radius); background: var(--mk-danger); color: var(--mk-on-danger); font: var(--mk-body-m); }
    .issues li { display: flex; align-items: flex-start; gap: 8px; }
    .issues li mk-icon { flex: none; margin-block-start: 2px; }
    .issues li.note { opacity: 0.85; }
    .issues .code { font: var(--mk-label-s); opacity: 0.8; }
    .hint { margin: 0; font: var(--mk-body-s); color: var(--mk-on-surface-variant); }
    .body { display: flex; flex-wrap: wrap; gap: 16px; align-items: flex-start; }
    .facts { flex: 1 1 320px; display: grid; grid-template-columns: repeat(auto-fill, minmax(min(170px, 100%), 1fr)); gap: 10px 18px; margin: 0; min-inline-size: 0; }
    .facts .wide { grid-column: 1 / -1; }
    dt { font: var(--mk-label-m); color: var(--mk-on-surface-variant); }
    dd { margin: 2px 0 0; font: var(--mk-body-m); overflow-wrap: anywhere; }
    .sub { margin-inline-start: 6px; color: var(--mk-on-surface-variant); font: var(--mk-body-s); }
    .qr { display: grid; justify-items: center; gap: 6px; margin: 0; flex: 0 0 auto; }
    .qr mk-qr-code { inline-size: 148px; block-size: 148px; border-radius: 8px; overflow: hidden; }
    figcaption { max-inline-size: 170px; text-align: center; font: var(--mk-body-s); color: var(--mk-on-surface-variant); }
    a.link { color: var(--mk-primary); text-decoration: none; }
    a.link:hover { text-decoration: underline; }
  `,
})
export class EReceiptDetails {
  private readonly i18n = inject(I18n);
  private readonly clipboard = inject(Clipboard);
  private readonly notify = inject(Notify);

  readonly eReceipt = input.required<EReceiptDto>();
  readonly currency = input('EGP');
  /** Links the receipt number to its receipt (not on the receipt's own page). */
  readonly linkReceipt = input(false, { transform: booleanAttribute });

  protected readonly chainTone = computed(() => CHAIN_TONES[this.eReceipt().chainStatus] ?? 'neutral');
  protected readonly issues = computed(() => describedIssues(this.eReceipt().issues, this.i18n));

  protected copy(text: string): void {
    if (this.clipboard.copy(text)) this.notify.success('common.copied');
    else this.notify.info('common.copyFailed');
  }
}
