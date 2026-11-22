import { ChangeDetectionStrategy, Component, OnInit, computed, inject, signal } from '@angular/core';
import type { TermDto } from '../../../core/api/api-types';
import { WorkspaceApi } from '../../../core/api/api-workspace';
import { ErrorMessages } from '../../../core/errors/error-messages';
import { Notify } from '../../../core/errors/notify.service';
import { I18n, TermOverrides } from '../../../core/i18n/i18n.service';
import { TranslatePipe } from '../../../core/i18n/pipes';
import { TerminologyLoader, toOverrides, toTerms } from '../../../core/i18n/terminology';
import { SessionService } from '../../../core/session/session.service';
import { MkIconButton } from '../../../shared/ui/button';
import { MkRadioGroup } from '../../../shared/ui/radio';
import { EmptyState } from '../../../shared/ui/empty-state';
import { Icon } from '../../../shared/ui/icon/icon';
import { MkInput } from '../../../shared/ui/input';
import { MkPaginator, PageChange } from '../../../shared/ui/paginator';
import { Page } from '../../../shared/ui/page';
import { SaveBar } from '../../../shared/ui/save-bar';
import { SkeletonList } from '../../../shared/ui/skeleton';
import { StateSwitcher, StateTemplate, ViewState } from '../../../shared/ui/state-switcher';
import { SubmitStatus } from '../../../shared/ui/submit-button';

type Scope = 'menu' | 'changed' | 'all';

const PAGE_SIZE = 25;

/** Which messages a scope lists. Menu: the navigation labels, the words tenants rename most. */
export function termKeys(all: readonly string[], overrides: TermOverrides, scope: Scope, search: string, text: (key: string) => string): string[] {
  const query = search.trim().toLocaleLowerCase();
  return all.filter((key) => {
    if (scope === 'menu' && !key.startsWith('nav.')) return false;
    if (scope === 'changed' && !overrides[key]) return false;
    if (!query) return true;
    return key.toLocaleLowerCase().includes(query) || text(key).toLocaleLowerCase().includes(query);
  });
}

/**
 * Settings → Terminology (P4): the tenant's own words for the app's messages ("Customers" →
 * "Clients"), in Arabic and English. Every screen uses them as soon as they are saved; an empty
 * box keeps the app's wording for that language.
 */
@Component({
  selector: 'mk-terminology-page',
  imports: [TranslatePipe, Page, MkInput, MkIconButton, MkRadioGroup, MkPaginator, SaveBar, SkeletonList, StateSwitcher, StateTemplate, EmptyState, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="'nav.terminology' | t" [subtitle]="'terms.hint' | t">
      <mk-state-switcher [state]="state()" [errorMessage]="loadError()" (retry)="load()">
        <ng-template mkState="loading"><mk-skeleton-list [count]="8" [columns]="2" /></ng-template>
        <ng-template mkState="content">
          <div class="tools mk-panel">
            <label class="search">
              <mk-icon name="search" [size]="18" />
              <span class="mk-visually-hidden">{{ 'terms.search' | t }}</span>
              <input type="search" [placeholder]="'terms.search' | t" [value]="search()" (input)="setSearch($any($event.target).value)" dir="auto" />
            </label>
            <mk-radio-group appearance="segmented" [options]="scopeOptions()" [value]="scope()" (valueChange)="setScope($any($event))" [ariaLabel]="'terms.show' | t" />
          </div>
          @if (keys().length) {
            <ul class="terms">
              <li class="head" aria-hidden="true">
                <span>{{ 'terms.message' | t }}</span><span>{{ 'terms.arabic' | t }}</span><span>{{ 'terms.english' | t }}</span><span></span>
              </li>
              @for (key of pageKeys(); track key) {
                <li class="term" [class.changed]="!!draft()[key]">
                  <div class="key">
                    <code dir="ltr">{{ key }}</code>
                  </div>
                  <label class="cell">
                    <span class="cell-label">{{ 'terms.arabic' | t }}</span>
                    <input mkInput dir="rtl" lang="ar" [placeholder]="defaultText('ar', key)" [value]="draft()[key]?.ar ?? ''" [disabled]="!canEdit()" (input)="set(key, 'ar', $any($event.target).value)" [attr.aria-label]="key + ' — ' + ('terms.arabic' | t)" />
                  </label>
                  <label class="cell">
                    <span class="cell-label">{{ 'terms.english' | t }}</span>
                    <input mkInput dir="ltr" lang="en" [placeholder]="defaultText('en', key)" [value]="draft()[key]?.en ?? ''" [disabled]="!canEdit()" (input)="set(key, 'en', $any($event.target).value)" [attr.aria-label]="key + ' — ' + ('terms.english' | t)" />
                  </label>
                  <span class="reset">
                    @if (draft()[key] && canEdit()) {
                      <button type="button" mkIconButton [label]="'terms.reset' | t" (click)="reset(key)"><mk-icon name="undo" /></button>
                    }
                  </span>
                </li>
              }
            </ul>
            @if (keys().length > pageSize) {
              <mk-paginator [page]="page()" [pageSize]="pageSize" [total]="keys().length" [pageSizes]="[pageSize]" (pageChange)="onPage($event)" />
            }
          } @else {
            <mk-empty-state [title]="'terms.none' | t" [compact]="true" />
          }
          <mk-save-bar
            [visible]="canEdit() && (changes() > 0 || status() !== 'idle')"
            [dirty]="changes()"
            [status]="status()"
            [error]="saveError()"
            [failures]="failures()"
            (save)="save()"
            (discard)="discard()"
          />
        </ng-template>
      </mk-state-switcher>
    </mk-page>
  `,
  styles: `
    .tools { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; padding: 8px; margin-block-end: 12px; }
    .search { flex: 1 1 240px; display: flex; align-items: center; gap: 8px; min-block-size: 40px; padding-inline: 12px; border-radius: var(--mk-field-radius); background: var(--mk-field); border: var(--mk-field-border) solid var(--mk-outline-variant); color: var(--mk-on-surface-variant); }
    .search:focus-within { border-color: var(--mk-primary); }
    .search input { flex: 1; min-inline-size: 0; border: 0; outline: none; background: transparent; color: var(--mk-on-surface); font: var(--mk-body); }
    .terms { display: grid; gap: 4px; margin: 0; padding: 0; list-style: none; }
    .head, .term { display: grid; gap: 8px 12px; grid-template-columns: minmax(160px, 0.8fr) minmax(0, 1fr) minmax(0, 1fr) 40px; align-items: center; }
    .head { padding: 4px 12px; font: var(--mk-label-m); color: var(--mk-on-surface-variant); }
    .term { padding: 8px 12px; border-radius: 10px; background: var(--mk-card); }
    .term.changed { box-shadow: inset 3px 0 0 var(--mk-primary); }
    :host-context([dir='rtl']) .term.changed { box-shadow: inset -3px 0 0 var(--mk-primary); }
    .key code { font-family: ui-monospace, Consolas, monospace; font-size: 0.86em; color: var(--mk-on-surface-variant); overflow-wrap: anywhere; }
    .cell { display: grid; gap: 2px; }
    .cell-label { display: none; font: var(--mk-label-m); color: var(--mk-on-surface-variant); }
    @media (max-width: 799px) {
      .head { display: none; }
      .term { grid-template-columns: minmax(0, 1fr) 40px; }
      .key { grid-column: 1 / -1; }
      .cell { grid-column: 1; }
      .cell-label { display: block; }
      .reset { grid-column: 2; grid-row: 2; }
    }
  `,
})
export class TerminologyPage implements OnInit {
  private readonly api = inject(WorkspaceApi);
  private readonly i18n = inject(I18n);
  private readonly loader = inject(TerminologyLoader);
  private readonly errors = inject(ErrorMessages);
  private readonly notify = inject(Notify);
  private readonly session = inject(SessionService);

  protected readonly pageSize = PAGE_SIZE;
  protected readonly canEdit = computed(() => this.session.can('workspace.terminology.edit'));
  protected readonly saved = signal<TermOverrides | null>(null);
  protected readonly draft = signal<TermOverrides>({});
  protected readonly loadError = signal<string | null>(null);
  protected readonly state = computed<ViewState>(() => (this.loadError() ? 'error' : this.saved() ? 'content' : 'loading'));
  protected readonly scope = signal<Scope>('menu');
  protected readonly search = signal('');
  protected readonly page = signal(1);
  protected readonly status = signal<SubmitStatus>('idle');
  protected readonly failures = signal(0);
  protected readonly saveError = signal<string | null>(null);
  private readonly allKeys = signal<string[]>([]);

  protected readonly keys = computed(() =>
    termKeys(this.allKeys(), { ...this.saved(), ...this.draft() }, this.scope(), this.search(), (key) => `${this.defaultText('ar', key)} ${this.defaultText('en', key)}`),
  );
  protected readonly pageKeys = computed(() => this.keys().slice((this.page() - 1) * PAGE_SIZE, this.page() * PAGE_SIZE));
  protected readonly changedCount = computed(() => Object.keys(this.draft()).length);
  protected readonly scopeOptions = computed(() => [
    { value: 'menu', label: this.i18n.t('terms.scope.menu') },
    { value: 'changed', label: this.i18n.t('terms.scope.changed', { count: this.changedCount() }) },
    { value: 'all', label: this.i18n.t('terms.scope.all') },
  ]);
  /** How many messages differ from what is saved. */
  protected readonly changes = computed(() => {
    const saved = this.saved() ?? {};
    const draft = this.draft();
    const keys = new Set([...Object.keys(saved), ...Object.keys(draft)]);
    let count = 0;
    for (const key of keys) {
      if ((saved[key]?.ar ?? '') !== (draft[key]?.ar ?? '') || (saved[key]?.en ?? '') !== (draft[key]?.en ?? '')) count++;
    }
    return count;
  });

  async ngOnInit(): Promise<void> {
    await Promise.all([this.i18n.load('ar'), this.i18n.load('en')]);
    // Both languages' keys (they match; the parity test makes sure).
    this.allKeys.set([...new Set([...this.i18n.messageKeys('en'), ...this.i18n.messageKeys('ar')])].sort());
    await this.load();
  }

  protected async load(): Promise<void> {
    this.loadError.set(null);
    try {
      const terms = toOverrides(await this.api.terminology());
      this.saved.set(terms);
      this.draft.set(terms);
    } catch (error) {
      this.loadError.set(this.errors.describe(error));
    }
  }

  protected defaultText(locale: 'ar' | 'en', key: string): string {
    return this.i18n.bundled(locale, key) ?? '';
  }

  protected setScope(scope: Scope): void {
    this.scope.set(scope);
    this.page.set(1);
  }

  protected setSearch(text: string): void {
    this.search.set(text);
    this.page.set(1);
    if (text.trim() && this.scope() === 'menu') this.scope.set('all');
  }

  protected onPage(change: PageChange): void {
    this.page.set(change.page);
  }

  protected set(key: string, locale: 'ar' | 'en', text: string): void {
    this.draft.update((all) => {
      const next = { ...all, [key]: { ...all[key], [locale]: text } };
      if (!next[key].ar?.trim() && !next[key].en?.trim()) delete next[key];
      return next;
    });
  }

  protected reset(key: string): void {
    this.draft.update((all) => {
      const next = { ...all };
      delete next[key];
      return next;
    });
  }

  protected discard(): void {
    this.draft.set(this.saved() ?? {});
    this.saveError.set(null);
  }

  protected async save(): Promise<void> {
    this.saveError.set(null);
    this.status.set('loading');
    try {
      const terms: Record<string, TermDto> = toTerms(this.draft());
      await this.api.saveTerminology(terms);
      const saved = toOverrides(terms);
      this.saved.set(saved);
      this.draft.set(saved);
      // Every screen follows at once.
      this.i18n.setOverrides(saved);
      void this.loader.refresh();
      this.status.set('success');
      this.notify.success('terms.saved');
      setTimeout(() => this.status.set('idle'), 900);
    } catch (error) {
      this.status.set('idle');
      this.failures.update((n) => n + 1);
      this.saveError.set(this.errors.describe(error));
    }
  }
}
