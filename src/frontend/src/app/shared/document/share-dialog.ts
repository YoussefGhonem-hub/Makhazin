import { Clipboard } from '@angular/cdk/clipboard';
import { ChangeDetectionStrategy, Component, computed, effect, inject, input, model, output, signal, untracked } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { ShareLinksApi } from '../../core/api/api-workspace';
import type { ShareLinkDto } from '../../core/api/api-types';
import { Notify } from '../../core/errors/notify.service';
import { I18n } from '../../core/i18n/i18n.service';
import { DatePipe, TranslatePipe } from '../../core/i18n/pipes';
import { MkButton, MkIconButton } from '../ui/button';
import { Badge, BadgeTone } from '../ui/chips';
import { ConfirmService } from '../ui/confirm';
import { MkDialog, MkDialogFooter } from '../ui/dialog';
import { Field } from '../ui/form/field';
import { Icon } from '../ui/icon/icon';
import { MkInput } from '../ui/input';
import { MkNumberInput } from '../ui/number-input';
import { MkRadioGroup, RadioOption } from '../ui/radio';

export type ShareState = 'active' | 'expired' | 'revoked' | 'accepted' | 'rejected';

/** Where a link stands now. */
export function shareState(link: ShareLinkDto, now = Date.now()): ShareState {
  if (link.revokedAt) return 'revoked';
  if (link.response === 'Accepted') return 'accepted';
  if (link.response === 'Rejected') return 'rejected';
  return Date.parse(link.expiresAt) < now ? 'expired' : 'active';
}

/** The link on this site: the server's `/s/<token>` path on the origin the app runs on. */
export function shareUrl(link: ShareLinkDto, origin: string): string | null {
  if (!link.url) return null;
  const at = link.url.indexOf('/s/');
  return at >= 0 ? origin + link.url.slice(at) : link.url;
}

const STATE_TONES: Record<ShareState, BadgeTone> = { active: 'info', expired: 'neutral', revoked: 'neutral', accepted: 'success', rejected: 'danger' };

/**
 * Share a document with someone outside: a link to view it, or to view and accept / reject it
 * (approval), valid for some days. The links made so far are listed with their state, views and
 * the answer; a link can be copied again or revoked.
 */
@Component({
  selector: 'mk-share-dialog',
  imports: [ReactiveFormsModule, TranslatePipe, DatePipe, MkDialog, MkDialogFooter, MkButton, MkIconButton, MkInput, MkNumberInput, MkRadioGroup, Badge, Field, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-dialog [(visible)]="visible" [header]="'share.title' | t: { number: number() }" width="38rem">
      <form id="mk-share-form" class="form" [formGroup]="form" (ngSubmit)="create()" novalidate>
        <mk-field for="share-purpose" [label]="'share.purpose' | t">
          <mk-radio-group inputId="share-purpose" formControlName="purpose" [options]="purposes()" orientation="vertical" />
        </mk-field>
        <mk-field for="share-days" [label]="'share.days' | t" [control]="form.controls.days" required>
          <mk-number-input inputId="share-days" formControlName="days" [min]="1" [max]="90" showButtons [suffix]="'share.daysUnit' | t" />
        </mk-field>
      </form>
      @if (created(); as link) {
        <div class="created" role="status">
          <span class="label">{{ 'share.ready' | t }}</span>
          <div class="copy-row">
            <input mkInput readonly [value]="url(link)" dir="ltr" [attr.aria-label]="'share.link' | t" (focus)="$any($event.target).select()" />
            <button type="button" mkButton="tonal" (click)="copy(link)"><mk-icon name="copy" />{{ 'common.copy' | t }}</button>
          </div>
        </div>
      }
      <h3 class="list-title">{{ 'share.links' | t }}</h3>
      @if (links().length) {
        <ul class="links">
          @for (link of links(); track link.id) {
            <li>
              <div class="link-head">
                <span>{{ 'share.purposes.' + link.purpose | t }}</span>
                <mk-badge [tone]="tone(link)">{{ 'share.state.' + state(link) | t }}</mk-badge>
                <span class="spacer"></span>
                @if (state(link) === 'active') {
                  <button type="button" mkIconButton [label]="'common.copy' | t" (click)="copy(link)"><mk-icon name="copy" [size]="18" /></button>
                  <button type="button" mkIconButton [label]="'share.revoke' | t" (click)="revoke(link)"><mk-icon name="ban" [size]="18" /></button>
                }
              </div>
              <p class="meta">
                {{ 'share.expires' | t }} <bdi>{{ link.expiresAt | mkDate }}</bdi> · {{ 'share.views' | t: { count: link.viewCount } }}
              </p>
              @if (link.response) {
                <p class="answer">
                  <span dir="auto">{{ link.responderName }}</span> · <bdi>{{ link.respondedAt | mkDate: 'datetime' }}</bdi>
                  @if (link.responseComment) {
                    <span class="comment" dir="auto">{{ link.responseComment }}</span>
                  }
                </p>
              }
            </li>
          }
        </ul>
      } @else {
        <p class="meta">{{ 'share.none' | t }}</p>
      }
      <ng-container mkDialogFooter>
        <button type="button" mkButton="text" (click)="visible.set(false)">{{ 'common.close' | t }}</button>
        <button type="submit" form="mk-share-form" mkButton="filled" [loading]="creating()"><mk-icon name="link" />{{ 'share.create' | t }}</button>
      </ng-container>
    </mk-dialog>
  `,
  styles: `
    .form { display: grid; gap: 14px; grid-template-columns: minmax(0, 1fr) minmax(0, 180px); align-items: start; }
    @media (max-width: 599px) { .form { grid-template-columns: minmax(0, 1fr); } }
    .created { display: grid; gap: 6px; margin-block: 14px 4px; padding: 12px; border-radius: var(--mk-field-radius); background: var(--mk-success); color: var(--mk-on-success); }
    .label { font: var(--mk-label-l); }
    .copy-row { display: flex; gap: 8px; }
    .copy-row input { flex: 1; }
    .list-title { margin: 18px 0 8px; font: var(--mk-title-s); }
    .links { display: grid; gap: 10px; margin: 0; padding: 0; list-style: none; }
    .links li { padding: 10px 12px; border: 1px solid var(--mk-outline-variant); border-radius: var(--mk-field-radius); }
    .link-head { display: flex; align-items: center; gap: 8px; font: var(--mk-label-l); }
    .spacer { flex: 1; }
    .meta, .answer { margin: 4px 0 0; font: var(--mk-body-s); color: var(--mk-on-surface-variant); }
    .comment { display: block; margin-block-start: 2px; color: var(--mk-on-surface); white-space: pre-wrap; }
  `,
})
export class ShareDialog {
  private readonly api = inject(ShareLinksApi);
  private readonly clipboard = inject(Clipboard);
  private readonly notify = inject(Notify);
  private readonly confirm = inject(ConfirmService);
  private readonly i18n = inject(I18n);

  readonly visible = model(false);
  readonly entityType = input.required<string>();
  readonly entityId = input.required<string>();
  readonly number = input('');
  /** Approval links make sense only for types with an approval step. */
  readonly allowApproval = input(true);
  /** After a link was made or revoked (the chatter records it). */
  readonly changed = output<void>();

  protected readonly form = inject(FormBuilder).nonNullable.group({
    purpose: ['View' as 'View' | 'Approval'],
    days: [14 as number | null, [Validators.required, Validators.min(1), Validators.max(90)]],
  });
  protected readonly links = signal<ShareLinkDto[]>([]);
  protected readonly created = signal<ShareLinkDto | null>(null);
  protected readonly creating = signal(false);
  protected readonly purposes = computed<RadioOption<string>[]>(() => {
    this.i18n.locale();
    const list: RadioOption<string>[] = [{ value: 'View', label: this.i18n.t('share.purposes.View') }];
    if (this.allowApproval()) list.push({ value: 'Approval', label: this.i18n.t('share.purposes.Approval') });
    return list;
  });

  constructor() {
    effect(() => {
      if (!this.visible()) return;
      untracked(() => {
        this.created.set(null);
        this.form.reset({ purpose: 'View', days: 14 });
        void this.load();
      });
    });
  }

  private async load(): Promise<void> {
    try {
      this.links.set(await this.api.list(this.entityType(), this.entityId()));
    } catch (failure) {
      this.notify.error(failure);
    }
  }

  protected state(link: ShareLinkDto): ShareState {
    return shareState(link);
  }

  protected tone(link: ShareLinkDto): BadgeTone {
    return STATE_TONES[shareState(link)];
  }

  protected url(link: ShareLinkDto): string {
    return shareUrl(link, location.origin) ?? '';
  }

  protected async create(): Promise<void> {
    if (this.form.invalid) {
      this.form.markAllAsTouched();
      return;
    }
    const value = this.form.getRawValue();
    this.creating.set(true);
    try {
      const link = await this.api.create({ entityType: this.entityType(), entityId: this.entityId(), purpose: value.purpose, days: value.days ?? 14 });
      this.created.set(link);
      this.links.update((list) => [link, ...list]);
      this.copy(link);
      this.changed.emit();
    } catch (failure) {
      this.notify.error(failure);
    } finally {
      this.creating.set(false);
    }
  }

  protected copy(link: ShareLinkDto): void {
    const url = this.url(link);
    if (url && this.clipboard.copy(url)) this.notify.success('share.copied');
    else this.notify.info('common.copyFailed');
  }

  protected async revoke(link: ShareLinkDto): Promise<void> {
    const ok = await this.confirm.ask({ titleKey: 'share.revokeTitle', messageKey: 'share.revokeMessage', acceptKey: 'share.revoke', danger: true });
    if (!ok) return;
    try {
      await this.api.revoke(link.id);
      this.links.update((list) => list.map((l) => (l.id === link.id ? { ...l, revokedAt: new Date().toISOString() } : l)));
      if (this.created()?.id === link.id) this.created.set(null);
      this.changed.emit();
    } catch (failure) {
      this.notify.error(failure);
    }
  }
}
