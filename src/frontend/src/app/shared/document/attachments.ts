import { ChangeDetectionStrategy, Component, computed, effect, inject, input, output, signal, untracked } from '@angular/core';
import { AttachmentsApi } from '../../core/api/api-documents';
import { isApiError } from '../../core/api/api-error';
import type { AttachmentDto } from '../../core/api/api-types';
import { ErrorMessages } from '../../core/errors/error-messages';
import { Notify } from '../../core/errors/notify.service';
import { formatNumber } from '../../core/i18n/format';
import { I18n } from '../../core/i18n/i18n.service';
import { DatePipe, TranslatePipe } from '../../core/i18n/pipes';
import { SessionService } from '../../core/session/session.service';
import { PreferencesService } from '../../core/theme/preferences.service';
import { saveBlob } from '../data-grid/saved-filters';
import { MkIconButton } from '../ui/button';
import { ConfirmService } from '../ui/confirm';
import { MkFileDrop, RejectedFile } from '../ui/file-drop';
import { Icon } from '../ui/icon/icon';
import type { IconName } from '../ui/icon/icons.generated';
import { MkProgressBar } from '../ui/spinner';

/** What the server accepts (the drop zone checks first, the server has the last word). */
export const ATTACHMENT_ACCEPT = '.pdf,.png,.jpg,.jpeg,.webp,.gif,.xlsx,.xls,.csv,.docx,.doc,.txt';
export const ATTACHMENT_MAX_BYTES = 10 * 1024 * 1024;

/** Human file size in the user's digits: 69 B, 12.4 KB, 3.1 MB. */
export function fileSize(bytes: number, locale: 'ar' | 'en', digits: 'Western' | 'ArabicIndic'): string {
  const units = locale === 'ar' ? ['بايت', 'ك.ب', 'م.ب', 'ج.ب'] : ['B', 'KB', 'MB', 'GB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${formatNumber(value, locale, digits, { maximumFractionDigits: unit === 0 ? 0 : 1 })} ${units[unit]}`;
}

function iconFor(file: AttachmentDto): IconName {
  if (file.contentType.startsWith('image/')) return 'image';
  if (file.contentType === 'application/pdf') return 'file-pdf';
  if (/sheet|excel|csv/.test(file.contentType)) return 'file-excel';
  return 'paperclip';
}

/**
 * The files attached to a record: a drop zone (FILE_TOO_LARGE, FILE_TYPE_NOT_ALLOWED and
 * STORAGE_QUOTA_EXCEEDED explained), the list with download and remove (core.attachments.edit).
 * `changed` fires after an upload or a removal, so the chatter can show it.
 */
@Component({
  selector: 'mk-attachments',
  imports: [TranslatePipe, DatePipe, Icon, MkIconButton, MkFileDrop, MkProgressBar],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h2 class="title">
      {{ 'attachments.title' | t }}
      @if (files().length) {
        <span class="count">{{ files().length }}</span>
      }
    </h2>
    @if (canEdit() && !readonly()) {
      <mk-file-drop icon="paperclip" multiple [accept]="accept" [maxSize]="maxBytes" [disabled]="uploading()" (files)="upload($event)" (rejected)="rejected($event)" />
    }
    @if (uploading()) {
      <mk-progress-bar [label]="'attachments.uploading' | t" />
    }
    @if (error()) {
      <p class="error" role="alert"><mk-icon name="exclamation-circle" [size]="16" />{{ error() }}</p>
    }
    @if (files().length) {
      <ul class="files">
        @for (file of files(); track file.id) {
          <li>
            <mk-icon class="kind" [name]="icon(file)" [size]="20" />
            <span class="info">
              <button type="button" class="name" (click)="download(file)" [attr.aria-label]="'attachments.download' | t: { name: file.fileName }">
                <span dir="auto">{{ file.fileName }}</span>
              </button>
              <span class="meta">
                <bdi>{{ size(file.sizeBytes) }}</bdi> · <span dir="auto">{{ file.uploadedByName || ('chatter.someone' | t) }}</span> ·
                <bdi>{{ file.uploadedAt | mkDate: 'relative' }}</bdi>
              </span>
            </span>
            <button type="button" mkIconButton [label]="'attachments.download' | t: { name: file.fileName }" (click)="download(file)"><mk-icon name="download" [size]="18" /></button>
            @if (canEdit() && !readonly()) {
              <button type="button" mkIconButton [label]="'attachments.remove' | t: { name: file.fileName }" (click)="remove(file)"><mk-icon name="trash" [size]="18" /></button>
            }
          </li>
        }
      </ul>
    } @else if (!loading() && !canEdit()) {
      <p class="empty">{{ 'attachments.none' | t }}</p>
    }
  `,
  styles: `
    :host { display: grid; gap: 10px; align-content: start; min-inline-size: 0; }
    .title { display: flex; align-items: center; gap: 8px; margin: 0; font: var(--mk-title-m); font-weight: 600; }
    .count { padding: 1px 8px; border-radius: 999px; background: var(--mk-surface-container-high); font: var(--mk-label-s); }
    .files { display: grid; gap: 4px; margin: 0; padding: 0; list-style: none; }
    li { display: flex; align-items: center; gap: 8px; min-inline-size: 0; }
    .kind { color: var(--mk-on-surface-variant); }
    .info { flex: 1 1 auto; display: grid; min-inline-size: 0; }
    .name { padding: 0; border: 0; background: none; color: var(--mk-primary); font: var(--mk-label-l); text-align: start; cursor: pointer; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .name:hover { text-decoration: underline; }
    .name:focus-visible { outline: 2px solid var(--mk-primary); outline-offset: 2px; border-radius: 4px; }
    .meta { font: var(--mk-body-s); color: var(--mk-on-surface-variant); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .error { display: flex; align-items: center; gap: 6px; margin: 0; font: var(--mk-body-s); color: var(--mk-error); }
    .empty { margin: 0; font: var(--mk-body-m); color: var(--mk-on-surface-variant); }
  `,
})
export class Attachments {
  private readonly api = inject(AttachmentsApi);
  private readonly session = inject(SessionService);
  private readonly i18n = inject(I18n);
  private readonly prefs = inject(PreferencesService);
  private readonly errors = inject(ErrorMessages);
  private readonly notify = inject(Notify);
  private readonly confirm = inject(ConfirmService);

  readonly entityType = input.required<string>();
  readonly entityId = input.required<string>();
  /** No uploads or removals (a cancelled document). */
  readonly readonly = input(false);
  readonly changed = output<void>();

  protected readonly accept = ATTACHMENT_ACCEPT;
  protected readonly maxBytes = ATTACHMENT_MAX_BYTES;
  protected readonly files = signal<AttachmentDto[]>([]);
  protected readonly loading = signal(false);
  protected readonly uploading = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly canEdit = computed(() => this.session.can('core.attachments.edit', 'core'));

  constructor() {
    effect(() => {
      const type = this.entityType();
      const id = this.entityId();
      untracked(() => void this.load(type, id));
    });
  }

  private async load(type: string, id: string): Promise<void> {
    this.loading.set(true);
    try {
      this.files.set(await this.api.list(type, id));
    } catch (failure) {
      this.error.set(this.errors.describe(failure));
    } finally {
      this.loading.set(false);
    }
  }

  protected icon(file: AttachmentDto): IconName {
    return iconFor(file);
  }

  protected size(bytes: number): string {
    return fileSize(bytes, this.i18n.locale(), this.prefs.digitStyle());
  }

  protected async upload(files: File[]): Promise<void> {
    this.error.set(null);
    this.uploading.set(true);
    let added = 0;
    try {
      for (const file of files) {
        try {
          const saved = await this.api.add(this.entityType(), this.entityId(), file);
          // The upload answer has no uploader name (the list has it): it is the current user.
          this.files.update((list) => [{ ...saved, uploadedByName: saved.uploadedByName ?? this.session.user()?.displayName ?? null }, ...list]);
          added++;
        } catch (failure) {
          this.error.set(`${file.name}: ${this.errors.describe(failure)}`);
          // A full quota will refuse the rest too.
          if (isApiError(failure, 'STORAGE_QUOTA_EXCEEDED')) break;
        }
      }
    } finally {
      this.uploading.set(false);
      if (added) this.changed.emit();
    }
  }

  protected rejected(files: RejectedFile[]): void {
    const first = files[0];
    const key = first.reason === 'size' ? 'errors.FILE_TOO_LARGE' : 'errors.FILE_TYPE_NOT_ALLOWED';
    this.error.set(`${first.file.name}: ${this.i18n.t(key)}`);
  }

  protected async download(file: AttachmentDto): Promise<void> {
    try {
      const result = await this.api.file(file.id);
      saveBlob(result.blob, result.fileName ?? file.fileName);
    } catch (failure) {
      this.notify.error(failure);
    }
  }

  protected async remove(file: AttachmentDto): Promise<void> {
    const ok = await this.confirm.ask({ titleKey: 'attachments.removeTitle', messageKey: 'attachments.removeMessage', params: { name: file.fileName }, acceptKey: 'attachments.removeAction', danger: true });
    if (!ok) return;
    try {
      await this.api.remove(file.id);
      this.files.update((list) => list.filter((f) => f.id !== file.id));
      this.changed.emit();
    } catch (failure) {
      this.notify.error(failure);
    }
  }
}
