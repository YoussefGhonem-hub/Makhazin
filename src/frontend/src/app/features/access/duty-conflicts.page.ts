import { ChangeDetectionStrategy, Component, OnInit, computed, inject, signal } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { AccessApi } from '../../core/api/api-access';
import type { AccessReviewDto, ConflictRuleDto, SaveConflictRuleRequest } from '../../core/api/api-access.types';
import { RolesApi } from '../../core/api/api';
import type { PermissionCatalogDto } from '../../core/api/api-types';
import { ErrorMessages, applyServerErrors } from '../../core/errors/error-messages';
import { Notify } from '../../core/errors/notify.service';
import { I18n } from '../../core/i18n/i18n.service';
import { TranslatePipe } from '../../core/i18n/pipes';
import { CanDirective } from '../../core/session/can.directive';
import { SessionService } from '../../core/session/session.service';
import { DataGrid, GridCell } from '../../shared/data-grid/data-grid';
import type { GridColumn } from '../../shared/data-grid/data-grid.types';
import { MkButton } from '../../shared/ui/button';
import { Badge } from '../../shared/ui/chips';
import { ConfirmService } from '../../shared/ui/confirm';
import { MkDialog } from '../../shared/ui/dialog';
import { Field } from '../../shared/ui/form/field';
import { Icon } from '../../shared/ui/icon/icon';
import { MkInput } from '../../shared/ui/input';
import { Page } from '../../shared/ui/page';
import { MkSelect } from '../../shared/ui/select';
import { SubmitButton, SubmitStatus } from '../../shared/ui/submit-button';
import { MkSwitch } from '../../shared/ui/switch';
import { joinNames, permissionLabel, permissionOptions } from './permission-labels';

/** A rule as the grid shows it. */
interface RuleRow extends ConflictRuleDto {
  pair: string;
  holders: number | null;
}

/**
 * Settings → Duty conflicts (ADR 0012 §9): pairs of permissions one person should not hold together
 * (seeded: creating a purchase order × paying the vendor). Holding both warns, never blocks: on role
 * saves, invitations, role changes and in the access review. A built-in rule keeps its permissions; a
 * rule naming a permission no module registered yet is dormant until that module arrives.
 */
@Component({
  selector: 'mk-duty-conflicts-page',
  imports: [ReactiveFormsModule, RouterLink, TranslatePipe, CanDirective, Page, DataGrid, GridCell, Badge, Icon, MkButton, MkDialog, Field, MkInput, MkSelect, MkSwitch, SubmitButton],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="'access.duties.title' | t" [subtitle]="'access.duties.hint' | t">
      <button mkActions *mkCan="'identity.roles.edit'" type="button" mkButton="filled" (click)="openNew()">
        <mk-icon name="plus" [size]="18" />{{ 'access.duties.new' | t }}
      </button>
      <p class="help" role="note"><mk-icon name="info-circle" [size]="18" />{{ 'access.duties.help' | t }}</p>
      <mk-data-grid
        gridId="access.dutyConflicts"
        [rows]="rows()"
        [columns]="columns"
        [loading]="loading()"
        [error]="error()"
        [savedFilters]="null"
        [emptyTitle]="'access.duties.empty' | t"
        [emptyMessage]="'access.duties.emptyHint' | t"
        [emptyActionLabel]="canEdit() ? ('access.duties.new' | t) : null"
        (emptyAction)="openNew()"
        (retry)="load()"
        (rowClick)="open($event)"
      >
        <ng-template mkCell="name" let-row>
          <span class="name">
            <span dir="auto">{{ name(row) }}</span>
            @if (row.isSystem) {
              <mk-badge>{{ 'access.duties.system' | t }}</mk-badge>
            }
            @if (row.isDormant) {
              <mk-badge tone="warning" [attr.title]="dormantHint(row)">{{ 'access.duties.dormant' | t }}</mk-badge>
            }
          </span>
        </ng-template>
        <ng-template mkCell="isActive" let-row>
          <mk-badge [tone]="row.isActive ? 'success' : 'neutral'">{{ (row.isActive ? 'common.active' : 'common.inactive') | t }}</mk-badge>
        </ng-template>
        <ng-template mkCell="holders" let-row>
          @if (row.holders !== null) {
            @if (row.holders > 0) {
              <a class="holders warn" routerLink="/settings/access-review" [queryParams]="{ conflicts: 1 }" (click)="$event.stopPropagation()">{{ 'access.duties.holders' | t: { count: row.holders } }}</a>
            } @else {
              <span class="mk-muted">{{ 'access.duties.holders' | t: { count: 0 } }}</span>
            }
          }
        </ng-template>
      </mk-data-grid>
    </mk-page>

    <mk-dialog [(visible)]="editing" [header]="(current() ? 'access.duties.edit' : 'access.duties.new') | t" width="36rem">
      <form [formGroup]="form" (ngSubmit)="save()" class="form" novalidate>
        @if (current()?.isSystem) {
          <p class="note" role="note"><mk-icon name="lock" [size]="16" />{{ 'access.duties.systemHint' | t }}</p>
        }
        @if (current()?.isDormant) {
          <p class="note warn" role="note"><mk-icon name="hourglass" [size]="16" />{{ dormantHint(current()!) }}</p>
        }
        <mk-field for="rule-nameAr" [label]="'org.nameAr' | t" [control]="form.controls.nameAr" required>
          <input mkInput id="rule-nameAr" formControlName="nameAr" dir="rtl" lang="ar" />
        </mk-field>
        <mk-field for="rule-nameEn" [label]="'org.nameEn' | t" [control]="form.controls.nameEn" required>
          <input mkInput id="rule-nameEn" formControlName="nameEn" dir="ltr" lang="en" />
        </mk-field>
        <mk-field for="rule-a" [label]="'access.duties.permissionA' | t" [control]="form.controls.permissionA" required>
          <mk-select inputId="rule-a" formControlName="permissionA" [options]="options()" filter [placeholder]="'access.duties.pickPermission' | t" />
        </mk-field>
        <mk-field for="rule-b" [label]="'access.duties.permissionB' | t" [control]="form.controls.permissionB" required>
          <mk-select inputId="rule-b" formControlName="permissionB" [options]="options()" filter [placeholder]="'access.duties.pickPermission' | t" />
        </mk-field>
        <mk-switch formControlName="isActive" [label]="'access.duties.activeLabel' | t" />
        @if (saveError()) {
          <p class="form-error" role="alert"><mk-icon name="exclamation-circle" [size]="18" />{{ saveError() }}</p>
        }
      </form>
      <ng-container mkDialogFooter>
        @if (current() && !current()!.isSystem && canEdit()) {
          <button type="button" mkButton="danger-text" class="delete" (click)="remove()"><mk-icon name="trash" [size]="18" />{{ 'common.delete' | t }}</button>
        }
        <button type="button" mkButton="text" (click)="editing.set(false)">{{ 'common.cancel' | t }}</button>
        @if (canEdit()) {
          <mk-submit-button type="button" [status]="status()" (pressed)="save()">{{ (current() ? 'common.save' : 'common.create') | t }}</mk-submit-button>
        }
      </ng-container>
    </mk-dialog>
  `,
  styles: `
    .help { display: flex; align-items: flex-start; gap: 8px; margin: 0 0 12px; color: var(--mk-on-surface-variant); font: var(--mk-body-m); }
    .name { display: inline-flex; align-items: center; gap: 8px; flex-wrap: wrap; font-weight: 500; }
    .holders.warn { color: var(--mk-on-attention); background: var(--mk-attention); padding: 2px 8px; border-radius: 999px; font: var(--mk-label-m); text-decoration: none; }
    .form { display: grid; gap: 12px; }
    .note { display: flex; align-items: center; gap: 8px; margin: 0; padding: 8px 12px; border-radius: 10px; background: var(--mk-surface-container); font: var(--mk-body-m); }
    .note.warn { background: var(--mk-attention); color: var(--mk-on-attention); }
    .form-error { display: flex; align-items: center; gap: 8px; margin: 0; color: var(--mk-error); font: var(--mk-body-m); }
    .delete { margin-inline-end: auto; }
  `,
})
export class DutyConflictsPage implements OnInit {
  private readonly api = inject(AccessApi);
  private readonly rolesApi = inject(RolesApi);
  private readonly errors = inject(ErrorMessages);
  private readonly notify = inject(Notify);
  private readonly confirm = inject(ConfirmService);
  private readonly i18n = inject(I18n);
  private readonly session = inject(SessionService);
  private readonly fb = inject(FormBuilder).nonNullable;

  protected readonly rules = signal<ConflictRuleDto[]>([]);
  protected readonly catalog = signal<PermissionCatalogDto | null>(null);
  protected readonly review = signal<AccessReviewDto | null>(null);
  protected readonly loading = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly canEdit = computed(() => this.session.can('identity.roles.edit'));

  protected readonly editing = signal(false);
  protected readonly current = signal<ConflictRuleDto | null>(null);
  protected readonly status = signal<SubmitStatus>('idle');
  protected readonly saveError = signal<string | null>(null);
  protected readonly form = this.fb.group({
    nameAr: ['', [Validators.required, Validators.maxLength(150)]],
    nameEn: ['', [Validators.required, Validators.maxLength(150)]],
    permissionA: ['', [Validators.required]],
    permissionB: ['', [Validators.required]],
    isActive: [true],
  });

  protected readonly options = computed(() => {
    const options = permissionOptions(this.i18n, this.catalog());
    // A dormant rule's permissions are not in the catalog yet: keep them selectable as they are.
    const known = new Set(options.map((o) => o.value));
    const extra = [this.current()?.permissionA, this.current()?.permissionB].filter((k): k is string => !!k && !known.has(k));
    return [...extra.map((k) => ({ value: k, label: k })), ...options];
  });

  protected readonly rows = computed<RuleRow[]>(() => {
    const review = this.review();
    return this.rules().map((r) => ({
      ...r,
      pair: `${this.label(r.permissionA)} × ${this.label(r.permissionB)}`,
      holders: review ? review.users.filter((u) => u.conflicts.some((c) => c.ruleId === r.id)).length : null,
    }));
  });

  protected readonly columns: GridColumn<RuleRow>[] = [
    { field: 'name', headerKey: 'access.duties.name', value: (r) => this.name(r), mobile: 'title', filter: 'text' },
    { field: 'pair', headerKey: 'access.duties.pair', mobile: 'subtitle' },
    { field: 'holders', headerKey: 'access.duties.holdersColumn', mobile: 'meta', width: '200px', sortable: false },
    { field: 'isActive', headerKey: 'common.status', mobile: 'status', width: '120px' },
  ];

  async ngOnInit(): Promise<void> {
    await this.load();
  }

  protected async load(): Promise<void> {
    this.loading.set(true);
    this.error.set(null);
    try {
      const [rules, catalog] = await Promise.all([this.api.conflictRules(), this.rolesApi.catalog()]);
      this.rules.set(rules);
      this.catalog.set(catalog);
      if (this.session.can('identity.accessReview.view')) {
        void this.api.review().then((r) => this.review.set(r)).catch(() => undefined);
      }
    } catch (failure) {
      this.error.set(this.errors.describe(failure));
    } finally {
      this.loading.set(false);
    }
  }

  protected name(rule: ConflictRuleDto): string {
    return this.i18n.name(rule);
  }

  protected label(key: string): string {
    return permissionLabel(this.i18n, this.catalog(), key);
  }

  protected dormantHint(rule: ConflictRuleDto): string {
    return this.i18n.t('access.duties.dormantHint', { permissions: joinNames(this.i18n, rule.unknownPermissions) });
  }

  protected openNew(): void {
    this.current.set(null);
    this.form.reset({ nameAr: '', nameEn: '', permissionA: '', permissionB: '', isActive: true });
    this.form.enable();
    this.saveError.set(null);
    this.status.set('idle');
    this.editing.set(true);
  }

  protected open(rule: ConflictRuleDto): void {
    this.current.set(rule);
    this.form.reset({ nameAr: rule.nameAr, nameEn: rule.nameEn, permissionA: rule.permissionA, permissionB: rule.permissionB, isActive: rule.isActive });
    if (!this.canEdit()) this.form.disable();
    else {
      this.form.enable();
      if (rule.isSystem) {
        this.form.controls.permissionA.disable();
        this.form.controls.permissionB.disable();
      }
    }
    this.saveError.set(null);
    this.status.set('idle');
    this.editing.set(true);
  }

  protected async save(): Promise<void> {
    this.saveError.set(null);
    if (this.form.invalid) {
      this.form.markAllAsTouched();
      return;
    }
    const v = this.form.getRawValue();
    if (v.permissionA === v.permissionB) {
      this.form.controls.permissionB.setErrors({ server: 'SAME_PERMISSION' });
      this.form.controls.permissionB.markAsTouched();
      return;
    }
    const body: SaveConflictRuleRequest = { nameAr: v.nameAr.trim(), nameEn: v.nameEn.trim(), permissionA: v.permissionA, permissionB: v.permissionB, isActive: v.isActive };
    this.status.set('loading');
    try {
      const current = this.current();
      const saved = current ? await this.api.updateConflictRule(current.id, body) : await this.api.createConflictRule(body);
      this.rules.update((list) => (current ? list.map((r) => (r.id === saved.id ? saved : r)) : [...list, saved]));
      this.status.set('success');
      this.editing.set(false);
      this.notify.success(current ? 'access.duties.saved' : 'access.duties.created');
      if (this.review()) void this.api.review().then((r) => this.review.set(r)).catch(() => undefined);
    } catch (failure) {
      this.status.set('idle');
      if (!applyServerErrors(this.form, failure)) this.saveError.set(this.errors.describe(failure));
    }
  }

  protected async remove(): Promise<void> {
    const rule = this.current();
    if (!rule) return;
    const ok = await this.confirm.ask({ titleKey: 'access.duties.deleteTitle', messageKey: 'access.duties.deleteMessage', params: { name: this.name(rule) }, acceptKey: 'common.delete', danger: true });
    if (!ok) return;
    try {
      await this.api.deleteConflictRule(rule.id);
      this.rules.update((list) => list.filter((r) => r.id !== rule.id));
      this.editing.set(false);
      this.notify.success('access.duties.deleted');
    } catch (failure) {
      this.notify.error(failure);
    }
  }
}
