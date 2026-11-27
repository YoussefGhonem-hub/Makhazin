import { CdkDrag, CdkDragDrop, CdkDragHandle, CdkDropList, moveItemInArray } from '@angular/cdk/drag-drop';
import { ChangeDetectionStrategy, Component, OnInit, computed, inject, input, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { FormArray, FormBuilder, FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router } from '@angular/router';
import { ApiError } from '../../../core/api/api-error';
import { ApprovalRulesApi } from '../../../core/api/api-documents';
import { SettingsLookups } from '../../../core/api/api-settings';
import type { ApprovalRuleDto, ConditionOperator } from '../../../core/api/api-types';
import { ErrorMessages, applyServerErrors } from '../../../core/errors/error-messages';
import { Notify } from '../../../core/errors/notify.service';
import { I18n } from '../../../core/i18n/i18n.service';
import { TranslatePipe } from '../../../core/i18n/pipes';
import { CanDirective } from '../../../core/session/can.directive';
import { SessionService } from '../../../core/session/session.service';
import { MkButton, MkIconButton } from '../../../shared/ui/button';
import { ConfirmService } from '../../../shared/ui/confirm';
import { Field } from '../../../shared/ui/form/field';
import { FormLayout, FormSection } from '../../../shared/ui/form/form-layout';
import { Icon } from '../../../shared/ui/icon/icon';
import { MkInput } from '../../../shared/ui/input';
import { MkNumberInput } from '../../../shared/ui/number-input';
import { Page } from '../../../shared/ui/page';
import { MkRadioGroup } from '../../../shared/ui/radio';
import { SaveBar } from '../../../shared/ui/save-bar';
import { MkSelect } from '../../../shared/ui/select';
import { Skeleton } from '../../../shared/ui/skeleton';
import { StateSwitcher, StateTemplate, ViewState } from '../../../shared/ui/state-switcher';
import { SubmitStatus } from '../../../shared/ui/submit-button';
import { MkSwitch } from '../../../shared/ui/switch';
import { dirtyCounter } from '../../../shared/util/loadable';
import { type HasUnsavedChanges, warnBeforeUnload } from '../../../shared/forms/unsaved-changes';
import { Badge } from '../../../shared/ui/chips';
import { CONDITION_OPERATORS, ConditionDraft, EscalationKind, FLAG_FACTS, RULE_FACTS, RuleDraft, StepDraft, emptyStep, fromDto, ruleProblems, toRequest } from './rule-draft';
import { factLabel } from './rule-text';

type StepGroup = FormGroup<{
  kind: FormControl<'user' | 'role'>;
  approverUserId: FormControl<string | null>;
  approverRoleId: FormControl<string | null>;
  escalateAfterHours: FormControl<number | null>;
  escalateKind: FormControl<EscalationKind>;
  escalateToUserId: FormControl<string | null>;
  escalateToRoleId: FormControl<string | null>;
}>;

type ConditionGroup = FormGroup<{
  fact: FormControl<string>;
  operator: FormControl<ConditionOperator>;
  value: FormControl<number | null>;
}>;

/**
 * An approval rule (P3): for which documents (type, company, branch), when (conditions on the
 * document's facts, e.g. amount ≥ 10,000 — no condition means always), and who approves, step by
 * step (a person or anyone with a role, with an optional escalation after some hours to a person, to
 * the first holder of a role who may approve the amount, or to an account owner). Steps are reordered
 * by dragging or with the arrow buttons. Rules seeded with a module (`seedKey`, ADR 0014 §17) are
 * marked as defaults and are ordinary rules otherwise.
 */
@Component({
  selector: 'mk-approval-rule-editor-page',
  imports: [
    ReactiveFormsModule,
    CdkDropList,
    CdkDrag,
    CdkDragHandle,
    TranslatePipe,
    CanDirective,
    Page,
    FormLayout,
    FormSection,
    Field,
    MkInput,
    MkNumberInput,
    MkSelect,
    MkSwitch,
    MkRadioGroup,
    MkButton,
    MkIconButton,
    SaveBar,
    Skeleton,
    StateSwitcher,
    StateTemplate,
    Icon,
    Badge,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="isNew() ? ('rules.new' | t) : ruleName()">
      @if (!isNew() && rule()) {
        <button mkActions *mkCan="'core.approvalRules.edit'" type="button" mkButton="danger-text" (click)="remove()">
          <mk-icon name="trash" [size]="18" />{{ 'common.delete' | t }}
        </button>
      }
      <mk-state-switcher [state]="state()" [errorMessage]="loadError()" (retry)="load()">
        <ng-template mkState="loading">
          <div class="form-skeleton"><mk-skeleton height="200px" radius="18px" /><mk-skeleton height="240px" radius="18px" /></div>
        </ng-template>
        <ng-template mkState="content">
          <form [formGroup]="form" (ngSubmit)="save()" novalidate>
            <mk-form-layout>
              @if (conflict()) {
                <div class="conflict" role="alert">
                  <mk-icon name="exclamation-triangle" [size]="18" />
                  <span>{{ 'errors.CONCURRENCY_CONFLICT' | t }}</span>
                  <button type="button" mkButton="text" size="sm" (click)="load()">{{ 'common.reload' | t }}</button>
                </div>
              }
              @if (rule()?.seedKey) {
                <p class="seeded" role="note" data-testid="rule-seeded"><mk-badge tone="info">{{ 'access.rules.seeded' | t }}</mk-badge>{{ 'access.rules.seededHint' | t }}</p>
              }
              <mk-form-section [title]="'rules.which' | t" [description]="'rules.whichHint' | t">
                <mk-field for="documentTypeKey" [label]="'rules.documentType' | t" [control]="form.controls.documentTypeKey" required>
                  <mk-select inputId="documentTypeKey" formControlName="documentTypeKey" [options]="typeOptions()" />
                </mk-field>
                <mk-field for="priority" [label]="'rules.priority' | t" [hint]="'rules.priorityHint' | t" [control]="form.controls.priority">
                  <mk-number-input inputId="priority" formControlName="priority" [min]="0" [max]="1000" showButtons />
                </mk-field>
                <mk-field for="nameAr" [label]="'org.nameAr' | t" [control]="form.controls.nameAr" required>
                  <input mkInput id="nameAr" formControlName="nameAr" dir="rtl" lang="ar" />
                </mk-field>
                <mk-field for="nameEn" [label]="'org.nameEn' | t" [control]="form.controls.nameEn" required>
                  <input mkInput id="nameEn" formControlName="nameEn" dir="ltr" lang="en" />
                </mk-field>
                <mk-field for="companyId" [label]="'series.company' | t">
                  <mk-select inputId="companyId" formControlName="companyId" [options]="companyOptions()" />
                </mk-field>
                <mk-field for="branchId" [label]="'series.branch' | t">
                  <mk-select inputId="branchId" formControlName="branchId" [options]="branchOptions()" />
                </mk-field>
                <div class="switches wide">
                  <mk-switch formControlName="isActive" [label]="'common.active' | t" />
                  <mk-switch formControlName="allowSelfApproval" [label]="'rules.allowSelfApproval' | t" />
                </div>
              </mk-form-section>

              <mk-form-section [title]="'rules.when' | t" [description]="'rules.whenHint' | t" [columns]="1">
                <div class="conditions" formArrayName="conditions">
                  @for (condition of conditions.controls; track condition; let i = $index) {
                    <div class="condition" [formGroupName]="i">
                      <mk-field [for]="'fact-' + i" [label]="'rules.factLabel' | t" [control]="condition.controls.fact">
                        <mk-select [inputId]="'fact-' + i" formControlName="fact" [options]="factOptions()" />
                      </mk-field>
                      <mk-field [for]="'operator-' + i" [label]="'rules.operator' | t">
                        <mk-select [inputId]="'operator-' + i" formControlName="operator" [options]="operatorOptions()" />
                      </mk-field>
                      <mk-field [for]="'value-' + i" [label]="'rules.value' | t" [hint]="isFlag(condition.controls.fact.value) ? ('access.rules.flagHint' | t) : null" [control]="condition.controls.value">
                        <mk-number-input [inputId]="'value-' + i" formControlName="value" [fractionDigits]="2" />
                      </mk-field>
                      <button type="button" mkIconButton class="remove" [label]="'rules.removeCondition' | t" [disabled]="form.disabled" (click)="removeCondition(i)">
                        <mk-icon name="trash" />
                      </button>
                    </div>
                  } @empty {
                    <p class="empty">{{ 'rules.noConditions' | t }}</p>
                  }
                </div>
                @if (!form.disabled) {
                  <button type="button" mkButton="text" size="sm" class="add" (click)="addCondition()">
                    <mk-icon name="plus" [size]="16" />{{ 'rules.addCondition' | t }}
                  </button>
                }
              </mk-form-section>

              <mk-form-section [title]="'rules.who' | t" [description]="'rules.whoHint' | t" [columns]="1">
                <ol class="steps" formArrayName="steps" cdkDropList [cdkDropListDisabled]="form.disabled" (cdkDropListDropped)="drop($event)" [attr.aria-label]="'rules.steps' | t">
                  @for (step of steps.controls; track step; let i = $index; let first = $first; let last = $last) {
                    <li class="step" cdkDrag cdkDragLockAxis="y" [formGroupName]="i">
                      <div class="step-head">
                        <span class="drag" cdkDragHandle aria-hidden="true"><mk-icon name="grip-vertical" [size]="18" /></span>
                        <span class="step-number">{{ 'rules.stepN' | t: { n: i + 1 } }}</span>
                        <span class="spacer"></span>
                        <button type="button" mkIconButton [label]="'rules.moveUp' | t" [disabled]="first || form.disabled" (click)="move(i, -1)"><mk-icon name="arrow-up" /></button>
                        <button type="button" mkIconButton [label]="'rules.moveDown' | t" [disabled]="last || form.disabled" (click)="move(i, 1)"><mk-icon name="arrow-down" /></button>
                        <button type="button" mkIconButton [label]="'rules.removeStep' | t" [disabled]="form.disabled" (click)="removeStep(i)"><mk-icon name="trash" /></button>
                      </div>
                      <div class="step-body">
                        <mk-radio-group appearance="segmented" formControlName="kind" [options]="kindOptions()" [ariaLabel]="'rules.approverKind' | t" />
                        @if (step.controls.kind.value === 'user') {
                          <mk-field [for]="'approver-' + i" [label]="'rules.approverUser' | t" [control]="step.controls.approverUserId" required>
                            <mk-select [inputId]="'approver-' + i" formControlName="approverUserId" [options]="lookups.userOptions()" filter [placeholder]="'rules.pickUser' | t" />
                          </mk-field>
                        } @else {
                          <mk-field [for]="'approver-' + i" [label]="'rules.approverRole' | t" [hint]="'rules.roleHint' | t" [control]="step.controls.approverRoleId" required>
                            <mk-select [inputId]="'approver-' + i" formControlName="approverRoleId" [options]="lookups.roleOptions()" filter [placeholder]="'rules.pickRole' | t" />
                          </mk-field>
                        }
                        <div class="escalation">
                          <mk-field [for]="'hours-' + i" [label]="'rules.escalateAfter' | t" [hint]="'rules.escalateHint' | t" [control]="step.controls.escalateAfterHours">
                            <mk-number-input [inputId]="'hours-' + i" formControlName="escalateAfterHours" [min]="1" [max]="720" [suffix]="'rules.hours' | t" />
                          </mk-field>
                          @if (step.controls.escalateAfterHours.value !== null) {
                            <div class="escalate-kind">
                              <span class="escalate-kind-label" [id]="'escalate-kind-label-' + i">{{ 'access.rules.escalateToKind' | t }}</span>
                              <mk-radio-group appearance="segmented" [inputId]="'escalate-kind-' + i" formControlName="escalateKind" [options]="escalateKindOptions()" [ariaLabelledby]="'escalate-kind-label-' + i" />
                            </div>
                            @switch (step.controls.escalateKind.value) {
                              @case ('user') {
                                <mk-field [for]="'escalate-' + i" [label]="'rules.escalateTo' | t" [control]="step.controls.escalateToUserId" required>
                                  <mk-select [inputId]="'escalate-' + i" formControlName="escalateToUserId" [options]="lookups.userOptions()" filter [placeholder]="'rules.pickUser' | t" />
                                </mk-field>
                              }
                              @case ('role') {
                                <mk-field [for]="'escalate-role-' + i" [label]="'access.rules.escalateToRole' | t" [hint]="'access.rules.escalateRoleHint' | t" [control]="step.controls.escalateToRoleId" required>
                                  <mk-select [inputId]="'escalate-role-' + i" formControlName="escalateToRoleId" [options]="lookups.roleOptions()" filter [placeholder]="'rules.pickRole' | t" />
                                </mk-field>
                              }
                              @default {
                                <p class="owner-hint">{{ 'access.rules.escalateOwnerHint' | t }}</p>
                              }
                            }
                          }
                        </div>
                      </div>
                    </li>
                  }
                </ol>
                @if (stepsError()) {
                  <p class="problem" role="alert"><mk-icon name="exclamation-circle" [size]="16" />{{ stepsError() }}</p>
                }
                @if (!form.disabled) {
                  <button type="button" mkButton="tonal" size="sm" class="add" (click)="addStep()">
                    <mk-icon name="plus" [size]="16" />{{ 'rules.addStep' | t }}
                  </button>
                }
              </mk-form-section>
            </mk-form-layout>
            <mk-save-bar
              [visible]="canEdit() && (isNew() || dirty.count() > 0 || status() !== 'idle')"
              [dirty]="dirty.count()"
              [status]="status()"
              [error]="saveError()"
              [failures]="failures()"
              [label]="isNew() ? ('rules.newLabel' | t) : null"
              [saveLabel]="isNew() ? ('common.create' | t) : null"
              (save)="save()"
              (discard)="discard()"
            />
          </form>
        </ng-template>
      </mk-state-switcher>
    </mk-page>
  `,
  styleUrl: '../settings-forms.scss',
  styles: `
    .switches { display: flex; flex-wrap: wrap; gap: 12px 24px; }
    .conditions { display: grid; gap: 10px; }
    .condition { display: grid; gap: 10px; grid-template-columns: minmax(0, 1.3fr) minmax(0, 1fr) minmax(0, 1fr) auto; align-items: end; }
    .condition .remove { margin-block-end: 2px; }
    @media (max-width: 599px) { .condition { grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); } }
    .empty { margin: 0; color: var(--mk-on-surface-variant); font: var(--mk-body-m); }
    .add { justify-self: start; }
    .steps { display: grid; gap: 10px; margin: 0; padding: 0; list-style: none; counter-reset: step; }
    .step { display: grid; gap: 10px; padding: 12px; border: 1px solid var(--mk-outline-variant); border-radius: var(--mk-card-radius); background: var(--mk-card); }
    .step.cdk-drag-preview { box-shadow: 0 8px 24px color-mix(in srgb, var(--mk-shadow) 20%, transparent); }
    .step.cdk-drag-placeholder { opacity: 0.35; }
    .cdk-drop-list-dragging .step:not(.cdk-drag-placeholder) { transition: transform var(--mk-normal) var(--mk-ease-standard); }
    .step-head { display: flex; align-items: center; gap: 4px; }
    .drag { display: inline-grid; place-items: center; inline-size: 32px; block-size: 32px; color: var(--mk-on-surface-variant); cursor: grab; }
    .step-number { font: var(--mk-title-s); }
    .spacer { flex: 1; }
    .step-body { display: grid; gap: 12px; }
    .escalation { display: grid; gap: 12px; grid-template-columns: repeat(auto-fit, minmax(min(220px, 100%), 1fr)); }
    .problem { display: flex; align-items: center; gap: 6px; margin: 0; color: var(--mk-error); font: var(--mk-body-s); }
    .seeded { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin: 0; color: var(--mk-on-surface-variant); font: var(--mk-body-m); }
    .escalate-kind { grid-column: 1 / -1; display: grid; gap: 6px; justify-items: start; }
    .escalate-kind-label { font: var(--mk-label-m); color: var(--mk-on-surface-variant); }
    .owner-hint { align-self: end; margin: 0; padding-block-end: 10px; color: var(--mk-on-surface-variant); font: var(--mk-body-s); }
  `,
})
export class ApprovalRuleEditorPage implements OnInit, HasUnsavedChanges {
  private readonly api = inject(ApprovalRulesApi);
  protected readonly lookups = inject(SettingsLookups);
  private readonly router = inject(Router);
  private readonly errors = inject(ErrorMessages);
  private readonly notify = inject(Notify);
  private readonly confirm = inject(ConfirmService);
  private readonly i18n = inject(I18n);
  private readonly session = inject(SessionService);
  private readonly fb = inject(FormBuilder).nonNullable;

  readonly id = input<string | null>(null);

  protected readonly isNew = computed(() => !this.id() || this.id() === 'new');
  protected readonly canEdit = computed(() => this.session.can(this.isNew() ? 'core.approvalRules.create' : 'core.approvalRules.edit'));
  protected readonly rule = signal<ApprovalRuleDto | null>(null);
  protected readonly loadError = signal<string | null>(null);
  protected readonly conflict = signal(false);
  protected readonly state = computed<ViewState>(() => (this.loadError() ? 'error' : this.isNew() || this.rule() ? 'content' : 'loading'));
  protected readonly ruleName = computed(() => this.i18n.name(this.rule()));
  protected readonly stepsError = signal<string | null>(null);

  protected readonly form = this.fb.group({
    documentTypeKey: ['', [Validators.required]],
    nameAr: ['', [Validators.required, Validators.maxLength(100)]],
    nameEn: ['', [Validators.required, Validators.maxLength(100)]],
    priority: this.fb.control<number | null>(0),
    isActive: [true],
    companyId: this.fb.control<string | null>(null),
    branchId: this.fb.control<string | null>(null),
    allowSelfApproval: [false],
    conditions: this.fb.array<ConditionGroup>([]),
    steps: this.fb.array<StepGroup>([]),
  });
  protected readonly dirty = dirtyCounter(this.form);
  protected readonly status = signal<SubmitStatus>('idle');
  protected readonly failures = signal(0);
  protected readonly saveError = signal<string | null>(null);
  private readonly companyId = toSignal(this.form.controls.companyId.valueChanges, { initialValue: null });

  protected get conditions(): FormArray<ConditionGroup> {
    return this.form.controls.conditions;
  }

  protected get steps(): FormArray<StepGroup> {
    return this.form.controls.steps;
  }

  /** Only document types that support approval. */
  protected readonly typeOptions = computed(() =>
    this.lookups.documentTypes().filter((t) => t.supportsApproval).map((t) => ({ value: t.key, label: this.i18n.name(t) })),
  );
  protected readonly companyOptions = computed(() => [{ value: null, label: this.i18n.t('series.allCompanies') }, ...this.lookups.companyOptions()]);
  protected readonly branchOptions = computed(() => [{ value: null, label: this.i18n.t('series.allBranches') }, ...this.lookups.branchOptions(this.companyId())]);
  /** Facts a saved rule tests that the list above does not know (a module's own facts), kept selectable. */
  private readonly extraFacts = signal<string[]>([]);
  protected readonly factOptions = computed(() =>
    [...RULE_FACTS, ...this.extraFacts().filter((f) => !(RULE_FACTS as readonly string[]).includes(f))].map((f) => ({
      value: f,
      label: (RULE_FACTS as readonly string[]).includes(f) ? factLabel(this.i18n, f) : this.i18n.t('access.rules.unknownFact', { fact: factLabel(this.i18n, f) }),
    })),
  );
  protected readonly escalateKindOptions = computed(() => [
    { value: 'owner' as const, label: this.i18n.t('access.rules.escalateKinds.owner') },
    { value: 'role' as const, label: this.i18n.t('access.rules.escalateKinds.role') },
    { value: 'user' as const, label: this.i18n.t('access.rules.escalateKinds.user') },
  ]);
  protected readonly operatorOptions = computed(() => CONDITION_OPERATORS.map((o) => ({ value: o, label: this.i18n.t(`rules.op.${o}`) })));
  protected readonly kindOptions = computed(() => [
    { value: 'role', label: this.i18n.t('rules.byRole'), icon: 'shield' as const },
    { value: 'user', label: this.i18n.t('rules.byUser'), icon: 'user' as const },
  ]);

  constructor() {
    warnBeforeUnload(() => this.hasUnsavedChanges());
  }

  hasUnsavedChanges(): boolean {
    return this.canEdit() && this.status() === 'idle' && this.dirty.count() > 0;
  }

  protected isFlag(fact: string): boolean {
    return FLAG_FACTS.includes(fact);
  }

  async ngOnInit(): Promise<void> {
    await this.lookups.load();
    // The defaults below come from the document types: try once more if they did not load.
    if (!this.lookups.documentTypes().length) await this.lookups.load(true);
    if (this.isNew()) {
      const type = this.typeOptions()[0]?.value ?? '';
      this.apply({ documentTypeKey: type, nameAr: '', nameEn: '', priority: 0, isActive: true, companyId: null, branchId: null, allowSelfApproval: false, conditions: [], steps: [emptyStep()] });
    } else {
      await this.load();
    }
    if (!this.canEdit()) this.form.disable();
  }

  protected async load(): Promise<void> {
    this.loadError.set(null);
    this.conflict.set(false);
    try {
      const rule = await this.api.rule(this.id()!);
      this.rule.set(rule);
      this.apply(fromDto(rule));
      if (!this.canEdit()) this.form.disable();
    } catch (error) {
      this.loadError.set(this.errors.describe(error));
    }
  }

  private conditionGroup(c: ConditionDraft): ConditionGroup {
    return this.fb.group({
      fact: this.fb.control(c.fact, [Validators.required, Validators.maxLength(50)]),
      operator: this.fb.control<ConditionOperator>(c.operator),
      value: this.fb.control<number | null>(c.value, [Validators.required]),
    });
  }

  private stepGroup(s: StepDraft): StepGroup {
    return this.fb.group({
      kind: this.fb.control<'user' | 'role'>(s.kind),
      approverUserId: this.fb.control<string | null>(s.approverUserId),
      approverRoleId: this.fb.control<string | null>(s.approverRoleId),
      escalateAfterHours: this.fb.control<number | null>(s.escalateAfterHours, [Validators.min(1), Validators.max(720)]),
      escalateKind: this.fb.control<EscalationKind>(s.escalateKind),
      escalateToUserId: this.fb.control<string | null>(s.escalateToUserId),
      escalateToRoleId: this.fb.control<string | null>(s.escalateToRoleId),
    });
  }

  private apply(draft: RuleDraft): void {
    this.extraFacts.set(draft.conditions.map((c) => c.fact));
    this.conditions.clear({ emitEvent: false });
    this.steps.clear({ emitEvent: false });
    for (const c of draft.conditions) this.conditions.push(this.conditionGroup(c), { emitEvent: false });
    for (const s of draft.steps) this.steps.push(this.stepGroup(s), { emitEvent: false });
    this.form.reset({
      documentTypeKey: draft.documentTypeKey,
      nameAr: draft.nameAr,
      nameEn: draft.nameEn,
      priority: draft.priority,
      isActive: draft.isActive,
      companyId: draft.companyId,
      branchId: draft.branchId,
      allowSelfApproval: draft.allowSelfApproval,
      conditions: draft.conditions,
      steps: draft.steps,
    });
    this.stepsError.set(null);
    this.dirty.markPristine();
  }

  private draft(): RuleDraft {
    const v = this.form.getRawValue();
    return {
      documentTypeKey: v.documentTypeKey,
      nameAr: v.nameAr,
      nameEn: v.nameEn,
      priority: v.priority,
      isActive: v.isActive,
      companyId: v.companyId,
      branchId: v.branchId,
      allowSelfApproval: v.allowSelfApproval,
      conditions: v.conditions,
      steps: v.steps,
    };
  }

  protected addCondition(): void {
    this.conditions.push(this.conditionGroup({ fact: 'amount', operator: 'GreaterOrEqual', value: null }));
    this.conditions.markAsDirty();
  }

  protected removeCondition(index: number): void {
    this.conditions.removeAt(index);
    this.conditions.markAsDirty();
  }

  protected addStep(): void {
    this.steps.push(this.stepGroup(emptyStep()));
    this.steps.markAsDirty();
    this.stepsError.set(null);
  }

  protected removeStep(index: number): void {
    this.steps.removeAt(index);
    this.steps.markAsDirty();
  }

  protected move(index: number, delta: number): void {
    const target = index + delta;
    if (target < 0 || target >= this.steps.length) return;
    const step = this.steps.at(index);
    this.steps.removeAt(index, { emitEvent: false });
    this.steps.insert(target, step);
    this.steps.markAsDirty();
  }

  protected drop(event: CdkDragDrop<unknown>): void {
    if (event.previousIndex === event.currentIndex) return;
    const controls = [...this.steps.controls];
    moveItemInArray(controls, event.previousIndex, event.currentIndex);
    this.steps.clear({ emitEvent: false });
    controls.forEach((c) => this.steps.push(c, { emitEvent: false }));
    this.steps.updateValueAndValidity();
    this.steps.markAsDirty();
  }

  protected discard(): void {
    const rule = this.rule();
    if (rule) this.apply(fromDto(rule));
    else void this.router.navigateByUrl('/settings/approval-rules');
    this.saveError.set(null);
  }

  /** Puts the client-side problems on the controls (so each field says what is missing). */
  private showProblems(problems: ReturnType<typeof ruleProblems>): void {
    this.stepsError.set(null);
    for (const problem of problems) {
      const [head, index, field] = problem.path.split('.');
      if (head === 'steps' && index === undefined) {
        this.stepsError.set(this.i18n.t(`validation.${problem.code}`));
        continue;
      }
      if (head === 'steps') {
        const step = this.steps.at(Number(index));
        const control = field === 'approver' ? (step.controls.kind.value === 'user' ? step.controls.approverUserId : step.controls.approverRoleId) : step.get(field);
        control?.setErrors({ server: problem.code });
        control?.markAsTouched();
      } else if (head === 'conditions') {
        const control = this.conditions.at(Number(index)).get(field);
        control?.setErrors({ server: problem.code });
        control?.markAsTouched();
      } else {
        const control = this.form.get(head);
        control?.markAsTouched();
      }
    }
  }

  protected async save(): Promise<void> {
    this.saveError.set(null);
    const problems = ruleProblems(this.draft());
    if (this.form.invalid || problems.length) {
      this.form.markAllAsTouched();
      this.showProblems(problems);
      this.failures.update((n) => n + 1);
      return;
    }
    this.status.set('loading');
    try {
      const body = toRequest(this.draft(), this.rule()?.rowVersion ?? null);
      const saved = this.isNew() ? await this.api.create(body) : await this.api.update(this.id()!, body);
      this.status.set('success');
      this.rule.set(saved);
      this.apply(fromDto(saved));
      setTimeout(() => this.status.set('idle'), 900);
      if (this.isNew()) {
        this.notify.success('rules.created');
        await this.router.navigate(['/settings/approval-rules', saved.id], { replaceUrl: true });
      }
    } catch (error) {
      this.status.set('idle');
      this.failures.update((n) => n + 1);
      const failure = ApiError.from(error);
      if (failure.code === 'CONCURRENCY_CONFLICT') this.conflict.set(true);
      if (!applyServerErrors(this.form, error)) this.saveError.set(this.errors.describe(error));
    }
  }

  protected async remove(): Promise<void> {
    const rule = this.rule();
    if (!rule) return;
    const ok = await this.confirm.ask({ titleKey: 'rules.deleteTitle', messageKey: 'rules.deleteMessage', params: { name: this.i18n.name(rule) }, acceptKey: 'common.delete', danger: true });
    if (!ok) return;
    try {
      await this.api.remove(rule.id);
      this.notify.success('rules.deleted');
      await this.router.navigateByUrl('/settings/approval-rules');
    } catch (error) {
      this.notify.error(error);
    }
  }
}
