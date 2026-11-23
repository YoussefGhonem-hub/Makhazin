import { ChangeDetectionStrategy, Component, ElementRef, computed, effect, inject, input, signal, untracked, viewChild } from '@angular/core';
import { TimelineApi } from '../../core/api/api-documents';
import { UsersApi } from '../../core/api/api';
import type { ActivityDto, UserLookup } from '../../core/api/api-types';
import { ErrorMessages } from '../../core/errors/error-messages';
import { Notify } from '../../core/errors/notify.service';
import { I18n } from '../../core/i18n/i18n.service';
import { DatePipe, TranslatePipe } from '../../core/i18n/pipes';
import { MkButton, MkIconButton } from '../ui/button';
import { ConfirmService } from '../ui/confirm';
import { Icon } from '../ui/icon/icon';
import { uniqueId } from '../ui/ids';
import { MkInput } from '../ui/input';
import { Skeleton } from '../ui/skeleton';
import { PickedMention, insertMention, mentionQuery, mentionedIds, splitMentions } from './mentions';
import { TimelineLine, describeActivity } from './timeline';

interface Entry {
  activity: ActivityDto;
  line: TimelineLine;
  parts: { text: string; mention: boolean }[] | null;
}

/**
 * The chatter of a record (DESIGN §10.2): a comment box with @-mentions (people from
 * /api/users/lookup; the mentioned get a notification) and the timeline, newest first — comments
 * (the author can edit or delete theirs), status changes, approvals, attachments, emails and shares.
 *
 * ```html
 * <mk-chatter entityType="samples.request" [entityId]="id" />
 * ```
 * Call `reload()` after something the timeline records (a lifecycle step, an upload).
 */
@Component({
  selector: 'mk-chatter',
  imports: [TranslatePipe, DatePipe, Icon, MkButton, MkIconButton, MkInput, Skeleton],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h2 class="title">{{ 'document.activity' | t }}</h2>
    <form class="composer" (submit)="send($event)">
      <label class="mk-visually-hidden" [for]="inputId">{{ 'document.comment' | t }}</label>
      <div class="box">
        <textarea
          #box
          mkInput
          autosize
          rows="2"
          role="combobox"
          aria-autocomplete="list"
          [id]="inputId"
          [attr.aria-expanded]="suggestions().length > 0"
          [attr.aria-controls]="suggestions().length ? listId : null"
          [attr.aria-activedescendant]="suggestions().length ? listId + '-' + active() : null"
          [placeholder]="'chatter.placeholder' | t"
          [value]="text()"
          [disabled]="sending()"
          dir="auto"
          (input)="onInput($event)"
          (keydown)="onKeydown($event)"
          (blur)="closeSoon()"
        ></textarea>
        @if (suggestions().length) {
          <ul class="suggestions" role="listbox" [id]="listId" [attr.aria-label]="'chatter.mentionPeople' | t">
            @for (person of suggestions(); track person.id; let i = $index) {
              <!-- Reached with aria-activedescendant from the comment box (APG combobox). -->
              <!-- eslint-disable-next-line @angular-eslint/template/click-events-have-key-events, @angular-eslint/template/interactive-supports-focus -->
              <li
                role="option"
                [id]="listId + '-' + i"
                [class.active]="i === active()"
                [attr.aria-selected]="i === active()"
                (mousedown)="$event.preventDefault()"
                (click)="pick(person)"
              >
                <span class="avatar" aria-hidden="true">{{ initial(person.displayName) }}</span>
                <span class="who">
                  <span dir="auto">{{ person.displayName }}</span>
                  <span class="email" dir="ltr">{{ person.email }}</span>
                </span>
              </li>
            }
          </ul>
        }
      </div>
      <div class="composer-actions">
        <span class="hint">{{ 'chatter.mentionHint' | t }}</span>
        <button type="submit" mkButton="tonal" size="sm" [loading]="sending()" [disabled]="!text().trim()">{{ 'document.send' | t }}</button>
      </div>
    </form>

    @if (loading() && !entries().length) {
      <div class="loading" aria-hidden="true">
        @for (i of [1, 2, 3]; track i) {
          <div class="bone"><mk-skeleton width="24px" height="24px" radius="50%" /><mk-skeleton width="80%" /></div>
        }
      </div>
    } @else if (error()) {
      <p class="error" role="alert">
        <mk-icon name="exclamation-circle" [size]="16" />{{ error() }}
        <button type="button" mkButton="text" size="sm" (click)="reload()">{{ 'common.retry' | t }}</button>
      </p>
    } @else if (!entries().length) {
      <p class="empty">{{ 'chatter.empty' | t }}</p>
    }

    <ol class="timeline" [attr.aria-label]="'chatter.timeline' | t" aria-live="polite">
      @for (entry of entries(); track entry.activity.id; let i = $index) {
        <li class="mk-enter-item" [style.--mk-i]="i" [attr.data-tone]="entry.line.tone">
          <span class="node"><mk-icon [name]="entry.line.icon" [size]="14" /></span>
          <div class="entry">
            <div class="meta">
              <span class="author" dir="auto">{{ entry.activity.createdByName || ('chatter.someone' | t) }}</span>
              <bdi class="time">{{ entry.activity.createdAt | mkDate: 'relative' }}</bdi>
              @if (entry.activity.editedAt) {
                <span class="edited">{{ 'chatter.edited' | t }}</span>
              }
              @if (entry.activity.canEdit && editing() !== entry.activity.id) {
                <span class="tools">
                  <button type="button" mkIconButton class="tool" [label]="'chatter.edit' | t" (click)="startEdit(entry.activity)"><mk-icon name="pencil" [size]="14" /></button>
                  <button type="button" mkIconButton class="tool" [label]="'chatter.delete' | t" (click)="remove(entry.activity)"><mk-icon name="trash" [size]="14" /></button>
                </span>
              }
            </div>
            @if (editing() === entry.activity.id) {
              <form class="edit" (submit)="saveEdit($event, entry.activity)">
                <label class="mk-visually-hidden" [for]="'edit-' + entry.activity.id">{{ 'chatter.edit' | t }}</label>
                <textarea mkInput autosize [id]="'edit-' + entry.activity.id" [value]="editText()" (input)="editText.set($any($event.target).value)" (keydown.escape)="editing.set(null)" dir="auto"></textarea>
                <div class="composer-actions">
                  <button type="button" mkButton="text" size="sm" (click)="editing.set(null)">{{ 'common.cancel' | t }}</button>
                  <button type="submit" mkButton="tonal" size="sm" [disabled]="!editText().trim()">{{ 'common.save' | t }}</button>
                </div>
              </form>
            } @else if (entry.parts) {
              <p class="text" dir="auto">
                @for (part of entry.parts; track $index) {
                  @if (part.mention) {
                    <span class="mention">{{ part.text }}</span>
                  } @else {
                    {{ part.text }}
                  }
                }
              </p>
            } @else {
              <p class="text">{{ entry.line.key | t: entry.line.params }}</p>
              @if (entry.line.detail) {
                <p class="detail" dir="auto">{{ entry.line.detail }}</p>
              }
            }
          </div>
        </li>
      }
    </ol>
  `,
  styles: `
    :host { display: grid; gap: 12px; align-content: start; min-inline-size: 0; }
    .title { margin: 0; font: var(--mk-title-m); font-weight: 600; }
    .composer { display: grid; gap: 6px; }
    .box { position: relative; }
    .composer-actions { display: flex; align-items: center; justify-content: flex-end; gap: 8px; }
    .hint { flex: 1; font: var(--mk-body-s); color: var(--mk-on-surface-variant); }
    .suggestions {
      position: absolute;
      inset-inline: 0;
      inset-block-start: calc(100% + 4px);
      z-index: 5;
      margin: 0;
      padding: 4px;
      list-style: none;
      background: var(--mk-raised);
      border: 1px solid var(--mk-outline-variant);
      border-radius: var(--mk-menu-radius);
      box-shadow: 0 8px 24px color-mix(in srgb, var(--mk-shadow) 16%, transparent);
    }
    .suggestions li { display: flex; align-items: center; gap: 10px; padding: 6px 8px; border-radius: 6px; cursor: pointer; }
    .suggestions li.active { background: color-mix(in srgb, var(--mk-on-surface) 8%, transparent); }
    .avatar { display: grid; place-items: center; inline-size: 28px; block-size: 28px; border-radius: 50%; background: var(--mk-secondary-container); color: var(--mk-on-secondary-container); font: var(--mk-label-m); }
    .who { display: grid; min-inline-size: 0; font: var(--mk-body-m); }
    .email { font: var(--mk-body-s); color: var(--mk-on-surface-variant); }
    .timeline { margin: 0; padding: 0; list-style: none; display: grid; gap: 14px; }
    li[data-tone] { display: grid; grid-template-columns: 24px minmax(0, 1fr); gap: 10px; }
    .node { display: grid; place-items: center; inline-size: 24px; block-size: 24px; border-radius: 50%; background: var(--mk-surface-container-high); color: var(--mk-on-surface-variant); }
    li[data-tone='status'] .node { background: var(--mk-primary-container); color: var(--mk-on-primary-container); }
    li[data-tone='approval'] .node { background: var(--mk-success); color: var(--mk-on-success); }
    li[data-tone='rejection'] .node { background: var(--mk-danger); color: var(--mk-on-danger); }
    .meta { display: flex; flex-wrap: wrap; gap: 4px 8px; align-items: center; min-block-size: 24px; }
    .author { font: var(--mk-label-l); }
    .time, .edited { font: var(--mk-body-s); color: var(--mk-on-surface-variant); }
    .tools { display: inline-flex; margin-inline-start: auto; }
    .tool { inline-size: 28px; block-size: 28px; }
    .text { margin: 2px 0 0; font: var(--mk-body-m); white-space: pre-wrap; overflow-wrap: anywhere; }
    .detail { margin: 4px 0 0; padding: 6px 10px; border-inline-start: 2px solid var(--mk-outline-variant); font: var(--mk-body-s); color: var(--mk-on-surface-variant); white-space: pre-wrap; overflow-wrap: anywhere; }
    .mention { color: var(--mk-primary); font-weight: 600; }
    .edit { display: grid; gap: 6px; margin-block-start: 4px; }
    .empty, .error { margin: 0; font: var(--mk-body-m); color: var(--mk-on-surface-variant); }
    .error { display: flex; align-items: center; gap: 6px; color: var(--mk-error); }
    .loading { display: grid; gap: 14px; }
    .bone { display: grid; grid-template-columns: 24px 1fr; gap: 10px; align-items: center; }
  `,
})
export class Chatter {
  private readonly api = inject(TimelineApi);
  private readonly users = inject(UsersApi);
  private readonly i18n = inject(I18n);
  private readonly errors = inject(ErrorMessages);
  private readonly notify = inject(Notify);
  private readonly confirm = inject(ConfirmService);
  private readonly box = viewChild<ElementRef<HTMLTextAreaElement>>('box');

  readonly entityType = input.required<string>();
  readonly entityId = input.required<string>();

  protected readonly inputId = uniqueId('mk-chatter');
  protected readonly listId = uniqueId('mk-mentions');
  protected readonly activities = signal<ActivityDto[]>([]);
  protected readonly loading = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly text = signal('');
  protected readonly sending = signal(false);
  protected readonly suggestions = signal<UserLookup[]>([]);
  protected readonly active = signal(0);
  protected readonly editing = signal<string | null>(null);
  protected readonly editText = signal('');
  private picked: PickedMention[] = [];
  private mention: { query: string; start: number } | null = null;
  private lookupTimer: ReturnType<typeof setTimeout> | undefined;
  private lookupSeq = 0;
  private loadSeq = 0;

  protected readonly entries = computed<Entry[]>(() => {
    this.i18n.locale();
    const t = (key: string, params?: Record<string, string | number | null | undefined>) => this.i18n.t(key, params);
    return this.activities().map((activity) => {
      const line = describeActivity(activity, t);
      const parts = activity.kind === 'Comment' ? splitMentions(activity.body ?? '', this.knownNames()) : null;
      return { activity, line, parts };
    });
  });

  /** Names that can appear after an @ (people seen in this timeline or picked here). */
  private readonly knownNames = signal<string[]>([]);

  constructor() {
    effect(() => {
      const type = this.entityType();
      const id = this.entityId();
      untracked(() => void this.load(type, id));
    });
  }

  reload(): Promise<void> {
    return this.load(this.entityType(), this.entityId());
  }

  private async load(type: string, id: string): Promise<void> {
    const seq = ++this.loadSeq;
    this.loading.set(true);
    this.error.set(null);
    try {
      const list = await this.api.list(type, id);
      if (seq !== this.loadSeq) return;
      this.activities.set(list);
      const names = new Set(this.knownNames());
      for (const a of list) if (a.createdByName) names.add(a.createdByName);
      this.knownNames.set([...names]);
    } catch (failure) {
      if (seq === this.loadSeq) this.error.set(this.errors.describe(failure));
    } finally {
      if (seq === this.loadSeq) this.loading.set(false);
    }
  }

  protected initial(name: string): string {
    return (name.trim()[0] ?? '?').toLocaleUpperCase();
  }

  protected onInput(event: Event): void {
    const area = event.target as HTMLTextAreaElement;
    this.text.set(area.value);
    this.mention = mentionQuery(area.value, area.selectionStart ?? area.value.length);
    clearTimeout(this.lookupTimer);
    if (!this.mention) {
      this.suggestions.set([]);
      return;
    }
    const query = this.mention.query;
    this.lookupTimer = setTimeout(() => void this.lookup(query), 200);
  }

  private async lookup(query: string): Promise<void> {
    const seq = ++this.lookupSeq;
    try {
      const people = await this.users.lookup(query || undefined);
      if (seq !== this.lookupSeq || !this.mention) return;
      this.suggestions.set(people.slice(0, 6));
      this.active.set(0);
    } catch {
      if (seq === this.lookupSeq) this.suggestions.set([]);
    }
  }

  protected onKeydown(event: KeyboardEvent): void {
    const list = this.suggestions();
    if (list.length) {
      switch (event.key) {
        case 'ArrowDown':
          this.active.set((this.active() + 1) % list.length);
          break;
        case 'ArrowUp':
          this.active.set((this.active() - 1 + list.length) % list.length);
          break;
        case 'Enter':
        case 'Tab':
          this.pick(list[this.active()]);
          break;
        case 'Escape':
          this.suggestions.set([]);
          this.mention = null;
          break;
        default:
          return;
      }
      event.preventDefault();
      return;
    }
    // Ctrl / Cmd + Enter sends.
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      void this.send();
    }
  }

  protected pick(person: UserLookup): void {
    const area = this.box()?.nativeElement;
    if (!area || !this.mention) return;
    const result = insertMention(this.text(), this.mention.start, area.selectionStart ?? this.text().length, person.displayName);
    this.text.set(result.text);
    area.value = result.text;
    area.setSelectionRange(result.caret, result.caret);
    area.focus();
    this.picked = [...this.picked.filter((p) => p.id !== person.id), { id: person.id, name: person.displayName }];
    this.knownNames.update((names) => (names.includes(person.displayName) ? names : [...names, person.displayName]));
    this.suggestions.set([]);
    this.mention = null;
  }

  protected closeSoon(): void {
    setTimeout(() => this.suggestions.set([]), 150);
  }

  protected async send(event?: Event): Promise<void> {
    event?.preventDefault();
    const body = this.text().trim();
    if (!body || this.sending()) return;
    this.sending.set(true);
    try {
      const created = await this.api.comment(this.entityType(), this.entityId(), body, mentionedIds(body, this.picked));
      this.activities.update((list) => [created, ...list]);
      this.text.set('');
      const area = this.box()?.nativeElement;
      if (area) area.value = '';
      this.picked = [];
    } catch (failure) {
      this.notify.error(failure);
    } finally {
      this.sending.set(false);
    }
  }

  protected startEdit(activity: ActivityDto): void {
    this.editing.set(activity.id);
    this.editText.set(activity.body ?? '');
  }

  protected async saveEdit(event: Event, activity: ActivityDto): Promise<void> {
    event.preventDefault();
    const body = this.editText().trim();
    if (!body) return;
    try {
      await this.api.edit(activity.id, body, mentionedIds(body, this.picked));
      this.editing.set(null);
      this.activities.update((list) => list.map((a) => (a.id === activity.id ? { ...a, body, editedAt: new Date().toISOString() } : a)));
    } catch (failure) {
      this.notify.error(failure);
    }
  }

  protected async remove(activity: ActivityDto): Promise<void> {
    const ok = await this.confirm.ask({ titleKey: 'chatter.deleteTitle', messageKey: 'chatter.deleteMessage', acceptKey: 'common.delete', danger: true });
    if (!ok) return;
    try {
      await this.api.remove(activity.id);
      this.activities.update((list) => list.filter((a) => a.id !== activity.id));
    } catch (failure) {
      this.notify.error(failure);
    }
  }
}
