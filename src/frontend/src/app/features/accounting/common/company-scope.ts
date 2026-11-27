import { ChangeDetectionStrategy, Component, DestroyRef, Injectable, Signal, computed, effect, inject, linkedSignal, signal, untracked } from '@angular/core';
import type { CompanyDto } from '../../../core/api/api-types';
import { ErrorMessages } from '../../../core/errors/error-messages';
import { I18n } from '../../../core/i18n/i18n.service';
import { TranslatePipe } from '../../../core/i18n/pipes';
import { BranchContext } from '../../../core/session/branch-context.service';
import { SessionService } from '../../../core/session/session.service';
import type { SelectOption } from '../../../shared/ui/options';
import { MkSelect } from '../../../shared/ui/select';
import type { ViewState } from '../../../shared/ui/state-switcher';

/**
 * The company a finance screen (accounting, tax) works on: the one of the branch the user works in,
 * until they choose another on the screen. The choice stays while they move between these screens
 * and follows the working company when that changes.
 */
@Injectable({ providedIn: 'root' })
export class CompanyScope {
  private readonly context = inject(BranchContext);
  private readonly session = inject(SessionService);

  private readonly chosen = linkedSignal<string | null, string | null>({
    source: () => this.context.company()?.id ?? null,
    computation: () => null,
  });

  readonly companies = this.context.companies;
  readonly company = computed<CompanyDto | null>(() => this.context.companies().find((c) => c.id === this.chosen()) ?? this.context.company());
  readonly companyId = computed(() => this.company()?.id ?? null);
  readonly baseCurrency = computed(() => this.company()?.baseCurrency ?? 'EGP');
  readonly country = computed(() => this.company()?.country ?? 'EG');
  /** The company's active branches the user can reach. */
  readonly branches = computed(() => this.context.activeBranches().filter((b) => b.companyId === this.companyId()));
  /** The user cannot see any company, so a company screen has nothing to show. */
  readonly unavailable = computed(() => !!this.session.tenant() && !this.session.can('org.companies.view'));

  private waiters: ((id: string) => void)[] = [];

  constructor() {
    effect(() => {
      const id = this.companyId();
      if (id && this.waiters.length) untracked(() => this.waiters.splice(0).forEach((resolve) => resolve(id)));
    });
  }

  /** The chosen company once it is known (the working company loads after sign-in). */
  whenReady(): Promise<string> {
    const id = this.companyId();
    return id ? Promise.resolve(id) : new Promise((resolve) => this.waiters.push(resolve));
  }

  select(companyId: string | null): void {
    this.chosen.set(companyId);
  }

  branchName(id: string | null | undefined, name: (b: { nameAr?: string | null; nameEn?: string | null }) => string): string {
    const branch = this.context.branches().find((b) => b.id === id);
    return branch ? name(branch) : '';
  }
}

/** The company select of a screen's header; nothing when the user works in one company. */
@Component({
  selector: 'mk-company-select',
  imports: [MkSelect, TranslatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (options().length > 1) {
      <mk-select [options]="options()" [value]="scope.companyId()" (valueChange)="scope.select($any($event))" [ariaLabel]="'report.company' | t" />
    }
  `,
  styles: `:host { display: block; min-inline-size: 0; } mk-select { display: block; inline-size: 220px; max-inline-size: 100%; }`,
})
export class CompanySelect {
  protected readonly scope = inject(CompanyScope);
  private readonly i18n = inject(I18n);
  protected readonly options = computed<SelectOption<string>[]>(() => this.scope.companies().map((c) => ({ value: c.id, label: this.i18n.name(c), hint: c.code })));
}

/** What a screen loads for the chosen company; reloads when the company changes. */
export interface CompanyData<T> {
  readonly value: Signal<T | null>;
  readonly loading: Signal<boolean>;
  readonly error: Signal<string | null>;
  readonly state: Signal<ViewState>;
  load(): Promise<void>;
  set(value: T): void;
}

/**
 * Loads `loader(companyId)` for the chosen company, again whenever it changes; a reload keeps what is
 * on screen, and another company starts with the skeleton. Call in an injection context.
 */
export function companyData<T>(loader: (companyId: string) => Promise<T>, isEmpty: (value: T) => boolean = (v) => Array.isArray(v) && v.length === 0): CompanyData<T> {
  const scope = inject(CompanyScope);
  const errors = inject(ErrorMessages);
  const i18n = inject(I18n);
  const value = signal<T | null>(null);
  const loading = signal(false);
  const error = signal<string | null>(null);
  let sequence = 0;
  let alive = true;
  inject(DestroyRef).onDestroy(() => (alive = false));

  const load = async (): Promise<void> => {
    const companyId = scope.companyId();
    if (!companyId) return;
    const id = ++sequence;
    loading.set(true);
    error.set(null);
    try {
      const result = await loader(companyId);
      if (alive && id === sequence) value.set(result);
    } catch (failure) {
      if (alive && id === sequence) error.set(errors.describe(failure));
    } finally {
      if (alive && id === sequence) loading.set(false);
    }
  };

  effect(() => {
    scope.companyId();
    untracked(() => {
      value.set(null);
      void load();
    });
  });

  return {
    value: value.asReadonly(),
    loading: loading.asReadonly(),
    error: computed(() => error() ?? (scope.unavailable() ? i18n.t('errors.PERMISSION_DENIED') : null)),
    state: computed<ViewState>(() => {
      const current = value();
      if (current === null) return error() || scope.unavailable() ? 'error' : 'loading';
      return isEmpty(current) ? 'empty' : 'content';
    }),
    load,
    set: (next: T) => value.set(next),
  };
}
