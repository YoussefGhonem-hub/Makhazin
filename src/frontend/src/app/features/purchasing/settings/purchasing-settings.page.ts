import { ChangeDetectionStrategy, Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { toObservable } from '@angular/core/rxjs-interop';
import { filter, firstValueFrom } from 'rxjs';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { PurchasingApi } from '../../../core/api/api-purchasing';
import type { BillFxTreatment, CreatorPaymentPolicy, PurchasingSettingsDto, ToleranceDto } from '../../../core/api/api-purchasing.types';
import { I18n } from '../../../core/i18n/i18n.service';
import { NumberPipe, TranslatePipe } from '../../../core/i18n/pipes';
import { BranchContext } from '../../../core/session/branch-context.service';
import { SessionService } from '../../../core/session/session.service';
import { SettingsPage, settingsForm } from '../../../shared/forms/settings-form';
import type { HasUnsavedChanges } from '../../../shared/forms/unsaved-changes';
import { MkButton, MkIconButton } from '../../../shared/ui/button';
import { Field } from '../../../shared/ui/form/field';
import { EnterNext, FormSection } from '../../../shared/ui/form/form-layout';
import { Icon } from '../../../shared/ui/icon/icon';
import { MkNumberInput } from '../../../shared/ui/number-input';
import type { SelectOption } from '../../../shared/ui/options';
import { MkRadioGroup, RadioOption } from '../../../shared/ui/radio';
import { MkSelect } from '../../../shared/ui/select';
import { normaliseWeights } from '../rfqs/rfq-compare';
import { PU_LINKS, PURCHASING, PURCHASING_MODULE } from '../purchasing.access';
import { PuNames } from '../shared/pu-names';
import { ToleranceDialog } from './tolerance-dialog';
import { ConfirmService } from '../../../shared/ui/confirm';
import { Notify } from '../../../core/errors/notify.service';

/**
 * The purchasing settings of a company (`/purchasing/settings`, ADR 0013): the over / under receipt
 * tolerances, the three-way match tolerances (quantity %, price % and an amount floor in the base
 * currency), where a bill's exchange difference goes, what happens when the creator of an order
 * pays its vendor, the RFQ comparison weights and the alerts; then the tolerance overrides per
 * vendor, item or vendor's item. Approval thresholds are approval rules, numbering is the number
 * series: both are linked.
 */
@Component({
  selector: 'mk-pu-settings-page',
  imports: [ReactiveFormsModule, RouterLink, TranslatePipe, NumberPipe, SettingsPage, FormSection,
    EnterNext, Field, MkNumberInput, MkRadioGroup, MkSelect, MkButton, MkIconButton, Icon, ToleranceDialog],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-settings-page [settings]="settings" [title]="'purchasing.settings.title' | t" [subtitle]="'purchasing.settings.hint' | t">
      @if (companyOptions().length > 1) {
        <div mkSettingsActions class="company">
          <mk-select inputId="pu-settings-company" [options]="companyOptions()" [value]="companyId()" (valueChange)="switchCompany($any($event))" [ariaLabel]="'report.company' | t" />
        </div>
      }
      <form [formGroup]="form" mkEnterNext novalidate (ngSubmit)="settings.save()">
        <mk-form-section [title]="'purchasing.settings.receiving' | t" [description]="'purchasing.settings.receivingHelp' | t">
          <mk-field for="pus-over" [label]="'purchasing.settings.overReceipt' | t" [control]="form.controls.overReceiptPercent" [hint]="'purchasing.settings.overReceiptHint' | t">
            <mk-number-input inputId="pus-over" formControlName="overReceiptPercent" [min]="0" [max]="100" [fractionDigits]="2" suffix="%" />
          </mk-field>
          <mk-field for="pus-under" [label]="'purchasing.settings.underReceipt' | t" [control]="form.controls.underReceiptPercent" [hint]="'purchasing.settings.underReceiptHint' | t">
            <mk-number-input inputId="pus-under" formControlName="underReceiptPercent" [min]="0" [max]="100" [fractionDigits]="2" suffix="%" />
          </mk-field>
          <mk-field for="pus-grace" [label]="'purchasing.settings.lateGrace' | t" [control]="form.controls.lateOrderGraceDays" [hint]="'purchasing.settings.lateGraceHint' | t">
            <mk-number-input inputId="pus-grace" formControlName="lateOrderGraceDays" [min]="0" [max]="365" [suffix]="'purchasing.units.days' | t" />
          </mk-field>
        </mk-form-section>

        <mk-form-section [title]="'purchasing.settings.match' | t" [description]="'purchasing.settings.matchHelp' | t">
          <mk-field for="pus-mq" [label]="'purchasing.settings.matchQuantity' | t" [control]="form.controls.matchQuantityPercent">
            <mk-number-input inputId="pus-mq" formControlName="matchQuantityPercent" [min]="0" [max]="100" [fractionDigits]="2" suffix="%" />
          </mk-field>
          <mk-field for="pus-mp" [label]="'purchasing.settings.matchPrice' | t" [control]="form.controls.matchPricePercent">
            <mk-number-input inputId="pus-mp" formControlName="matchPricePercent" [min]="0" [max]="100" [fractionDigits]="2" suffix="%" />
          </mk-field>
          <mk-field for="pus-ma" [label]="'purchasing.settings.matchAmount' | t" [control]="form.controls.matchAmountTolerance" [hint]="'purchasing.settings.matchAmountHint' | t: { currency: baseCurrency() }">
            <mk-number-input inputId="pus-ma" formControlName="matchAmountTolerance" [min]="0" [fractionDigits]="2" [minFractionDigits]="2" />
          </mk-field>
          <mk-field for="pus-fx" class="wide" [label]="'purchasing.settings.billFx' | t" [hint]="'purchasing.settings.billFxHint' | t">
            <mk-radio-group inputId="pus-fx" formControlName="billFxDifference" [options]="fxOptions()" orientation="vertical" [ariaLabel]="'purchasing.settings.billFx' | t" />
          </mk-field>
          <mk-field for="pus-due" [label]="'purchasing.settings.billDueAlert' | t" [control]="form.controls.billDueAlertDays" [hint]="'purchasing.settings.billDueAlertHint' | t">
            <mk-number-input inputId="pus-due" formControlName="billDueAlertDays" [min]="0" [max]="365" [suffix]="'purchasing.units.days' | t" />
          </mk-field>
        </mk-form-section>

        <mk-form-section [title]="'purchasing.settings.duties' | t" [description]="'purchasing.settings.dutiesHelp' | t">
          <mk-field for="pus-creator" class="wide" [label]="'purchasing.settings.creatorPayment' | t">
            <mk-radio-group inputId="pus-creator" formControlName="creatorPayment" [options]="creatorOptions()" orientation="vertical" [ariaLabel]="'purchasing.settings.creatorPayment' | t" />
          </mk-field>
        </mk-form-section>

        <mk-form-section [title]="'purchasing.settings.weights' | t" [description]="'purchasing.settings.weightsHelp' | t">
          <mk-field for="pus-wp" [label]="'purchasing.compare.price' | t" [control]="form.controls.priceWeight">
            <mk-number-input inputId="pus-wp" formControlName="priceWeight" [min]="0" [max]="100" [fractionDigits]="2" suffix="%" />
          </mk-field>
          <mk-field for="pus-wl" [label]="'purchasing.compare.leadTime' | t" [control]="form.controls.leadTimeWeight">
            <mk-number-input inputId="pus-wl" formControlName="leadTimeWeight" [min]="0" [max]="100" [fractionDigits]="2" suffix="%" />
          </mk-field>
          <mk-field for="pus-wt" [label]="'purchasing.compare.terms' | t" [control]="form.controls.paymentTermsWeight">
            <mk-number-input inputId="pus-wt" formControlName="paymentTermsWeight" [min]="0" [max]="100" [fractionDigits]="2" suffix="%" />
          </mk-field>
          <p class="wide note">{{ 'purchasing.settings.weightsShare' | t: { price: share().price, lead: share().lead, terms: share().terms } }}</p>
        </mk-form-section>
      </form>

      <mk-form-section [title]="'purchasing.tolerances.title' | t" [description]="'purchasing.tolerances.help' | t" [columns]="1">
        <div class="tolerances">
          @if (tolerances().length === 0) {
            <p class="note">{{ 'purchasing.tolerances.empty' | t }}</p>
          } @else {
            <div class="table-wrap">
              <table class="table">
                <thead>
                  <tr>
                    <th scope="col">{{ 'purchasing.fields.vendor' | t }}</th>
                    <th scope="col">{{ 'lines.item' | t }}</th>
                    <th scope="col" class="num">{{ 'purchasing.settings.overReceipt' | t }}</th>
                    <th scope="col" class="num">{{ 'purchasing.settings.underReceipt' | t }}</th>
                    <th scope="col" class="num">{{ 'purchasing.settings.matchQuantity' | t }}</th>
                    <th scope="col" class="num">{{ 'purchasing.settings.matchPrice' | t }}</th>
                    @if (settings.editable()) {
                      <th scope="col"><span class="mk-visually-hidden">{{ 'common.actions' | t }}</span></th>
                    }
                  </tr>
                </thead>
                <tbody>
                  @for (t of tolerances(); track t.id) {
                    <tr>
                      <td>{{ t.partnerId ? names.partner(t.partnerId) : ('purchasing.tolerances.anyVendor' | t) }}</td>
                      <td>{{ t.itemId ? names.item(t.itemId) : ('purchasing.tolerances.anyItem' | t) }}</td>
                      @for (v of [t.overReceiptPercent, t.underReceiptPercent, t.matchQuantityPercent, t.matchPricePercent]; track $index) {
                        <td class="num"><bdi dir="ltr" class="mk-num">{{ v === null ? ('purchasing.tolerances.company' | t) : (v | mkNumber: { maximumFractionDigits: 2 }) + '%' }}</bdi></td>
                      }
                      @if (settings.editable()) {
                        <td class="tools">
                          <button type="button" mkIconButton [label]="'common.edit' | t" (click)="editTolerance(t)"><mk-icon name="pencil" /></button>
                          <button type="button" mkIconButton [label]="'common.delete' | t" (click)="removeTolerance(t)"><mk-icon name="trash" /></button>
                        </td>
                      }
                    </tr>
                  }
                </tbody>
              </table>
            </div>
          }
          @if (settings.editable()) {
            <button type="button" mkButton="tonal" size="sm" (click)="editTolerance(null)"><mk-icon name="plus" />{{ 'purchasing.tolerances.add' | t }}</button>
          }
        </div>
      </mk-form-section>

      <mk-form-section [title]="'purchasing.settings.elsewhere' | t" [description]="'purchasing.settings.elsewhereHelp' | t" [columns]="1">
        <ul class="links">
          <li><a [routerLink]="links.approvalRules"><mk-icon name="workflow" [size]="16" />{{ 'purchasing.settings.approvalRules' | t }}</a><span class="note">{{ 'purchasing.settings.approvalRulesHint' | t }}</span></li>
          <li><a [routerLink]="links.numberSeries"><mk-icon name="hash" [size]="16" />{{ 'purchasing.settings.numberSeries' | t }}</a><span class="note">{{ 'purchasing.settings.numberSeriesHint' | t }}</span></li>
        </ul>
      </mk-form-section>
    </mk-settings-page>
    <mk-pu-tolerance-dialog [(visible)]="editingTolerance" [tolerance]="tolerance()" (saved)="loadTolerances()" />
  `,
  styles: `
    .company { min-inline-size: 220px; }
    .note { margin: 0; color: var(--mk-on-surface-variant); font: var(--mk-body-s); }
    .tolerances { display: grid; gap: 10px; justify-items: start; }
    .table-wrap { inline-size: 100%; overflow-x: auto; }
    .table { inline-size: 100%; min-inline-size: 640px; border-collapse: collapse; font: var(--mk-body-m); }
    th { padding: 6px 8px; font: var(--mk-label-m); color: var(--mk-on-surface-variant); text-align: start; border-block-end: 1px solid var(--mk-outline-variant); white-space: nowrap; }
    td { padding: 4px 8px; border-block-end: 1px solid var(--mk-outline-variant); }
    .num { text-align: end; }
    .tools { white-space: nowrap; text-align: end; }
    .links { display: grid; gap: 10px; margin: 0; padding: 0; list-style: none; }
    .links li { display: grid; gap: 2px; }
    .links a { display: inline-flex; align-items: center; gap: 8px; color: var(--mk-primary); font: var(--mk-title-s); }
  `,
})
export class PurchasingSettingsPage implements HasUnsavedChanges {
  private readonly api = inject(PurchasingApi);
  private readonly session = inject(SessionService);
  private readonly context = inject(BranchContext);
  private readonly i18n = inject(I18n);
  private readonly confirm = inject(ConfirmService);
  private readonly notify = inject(Notify);
  protected readonly names = inject(PuNames);
  protected readonly links = PU_LINKS;

  protected readonly companyId = signal<string | null>(null);
  private readonly firstCompany = firstValueFrom(toObservable(computed(() => this.context.company()?.id ?? null)).pipe(filter((id): id is string => !!id)));
  protected readonly tolerances = signal<ToleranceDto[]>([]);
  protected readonly editingTolerance = signal(false);
  protected readonly tolerance = signal<ToleranceDto | null>(null);

  protected readonly form = inject(FormBuilder).nonNullable.group({
    overReceiptPercent: [0 as number | null, [Validators.required, Validators.min(0), Validators.max(100)]],
    underReceiptPercent: [0 as number | null, [Validators.required, Validators.min(0), Validators.max(100)]],
    matchQuantityPercent: [0 as number | null, [Validators.required, Validators.min(0), Validators.max(100)]],
    matchPricePercent: [0 as number | null, [Validators.required, Validators.min(0), Validators.max(100)]],
    matchAmountTolerance: [0 as number | null, [Validators.required, Validators.min(0)]],
    billFxDifference: ['Inventory' as BillFxTreatment],
    creatorPayment: ['Warn' as CreatorPaymentPolicy],
    priceWeight: [60 as number | null, [Validators.required, Validators.min(0), Validators.max(100)]],
    leadTimeWeight: [25 as number | null, [Validators.required, Validators.min(0), Validators.max(100)]],
    paymentTermsWeight: [15 as number | null, [Validators.required, Validators.min(0), Validators.max(100)]],
    lateOrderGraceDays: [0 as number | null, [Validators.required, Validators.min(0)]],
    billDueAlertDays: [3 as number | null, [Validators.required, Validators.min(0)]],
  });

  protected readonly settings = settingsForm<PurchasingSettingsDto>(this.form, {
    // On a reload straight to this page the companies may still be on their way.
    load: async () => this.api.settings(this.companyId() ?? (await this.firstCompany)),
    apply: (s) =>
      this.form.reset({
        overReceiptPercent: s.overReceiptPercent,
        underReceiptPercent: s.underReceiptPercent,
        matchQuantityPercent: s.matchQuantityPercent,
        matchPricePercent: s.matchPricePercent,
        matchAmountTolerance: s.matchAmountTolerance,
        billFxDifference: s.billFxDifference,
        creatorPayment: s.creatorPayment,
        priceWeight: s.priceWeight,
        leadTimeWeight: s.leadTimeWeight,
        paymentTermsWeight: s.paymentTermsWeight,
        lateOrderGraceDays: s.lateOrderGraceDays,
        billDueAlertDays: s.billDueAlertDays,
      }),
    save: () => {
      const v = this.form.getRawValue();
      return this.api.saveSettings(this.company(), {
        companyId: this.company(),
        overReceiptPercent: v.overReceiptPercent ?? 0,
        underReceiptPercent: v.underReceiptPercent ?? 0,
        matchQuantityPercent: v.matchQuantityPercent ?? 0,
        matchPricePercent: v.matchPricePercent ?? 0,
        matchAmountTolerance: v.matchAmountTolerance ?? 0,
        billFxDifference: v.billFxDifference,
        creatorPayment: v.creatorPayment,
        priceWeight: v.priceWeight ?? 0,
        leadTimeWeight: v.leadTimeWeight ?? 0,
        paymentTermsWeight: v.paymentTermsWeight ?? 0,
        lateOrderGraceDays: v.lateOrderGraceDays ?? 0,
        billDueAlertDays: v.billDueAlertDays ?? 0,
      });
    },
    canEdit: () => this.session.can(`${PURCHASING.setup}.edit`, PURCHASING_MODULE),
  });

  private readonly tick = signal(0);
  protected readonly share = computed(() => {
    this.tick();
    const v = this.form.getRawValue();
    const n = normaliseWeights(v.priceWeight ?? 0, v.leadTimeWeight ?? 0, v.paymentTermsWeight ?? 0);
    const pct = (x: number) => `${Math.round(x * 100)}%`;
    return { price: pct(n.price), lead: pct(n.lead), terms: pct(n.terms) };
  });
  protected readonly baseCurrency = computed(() => this.context.companies().find((c) => c.id === this.company())?.baseCurrency ?? 'EGP');
  protected readonly companyOptions = computed<SelectOption<string>[]>(() => this.context.companies().map((c) => ({ value: c.id, label: this.i18n.name(c), hint: c.code })));
  protected readonly fxOptions = computed<RadioOption<BillFxTreatment>[]>(() => {
    this.i18n.locale();
    return [
      { value: 'Inventory', label: this.i18n.t('purchasing.settings.fx.Inventory') },
      { value: 'FxGainLoss', label: this.i18n.t('purchasing.settings.fx.FxGainLoss') },
    ];
  });
  protected readonly creatorOptions = computed<RadioOption<CreatorPaymentPolicy>[]>(() => {
    this.i18n.locale();
    return [
      { value: 'Warn', label: this.i18n.t('purchasing.settings.creator.Warn') },
      { value: 'Refuse', label: this.i18n.t('purchasing.settings.creator.Refuse') },
    ];
  });

  constructor() {
    this.form.valueChanges.subscribe(() => this.tick.update((n) => n + 1));
    effect(() => {
      const company = this.context.company()?.id ?? null;
      untracked(() => {
        if (!this.companyId() && company) this.companyId.set(company);
      });
    });
    void this.loadTolerances();
  }

  hasUnsavedChanges = () => this.settings.hasUnsavedChanges();

  private company(): string {
    return this.companyId() ?? this.context.company()?.id ?? '';
  }

  protected async switchCompany(id: string | null): Promise<void> {
    if (!id || id === this.companyId()) return;
    if (this.settings.hasUnsavedChanges()) {
      const ok = await this.confirm.ask({ titleKey: 'unsaved.title', messageKey: 'unsaved.message', acceptKey: 'unsaved.leave', danger: true });
      if (!ok) return;
    }
    this.companyId.set(id);
    await this.settings.load();
  }

  async loadTolerances(): Promise<void> {
    try {
      this.tolerances.set(await this.api.tolerances());
    } catch {
      this.tolerances.set([]);
    }
  }

  protected editTolerance(t: ToleranceDto | null): void {
    this.tolerance.set(t);
    this.editingTolerance.set(true);
  }

  protected async removeTolerance(t: ToleranceDto): Promise<void> {
    const ok = await this.confirm.ask({ titleKey: 'purchasing.tolerances.deleteTitle', messageKey: 'purchasing.tolerances.deleteText', acceptKey: 'common.delete', danger: true });
    if (!ok) return;
    try {
      await this.api.deleteTolerance(t.id);
      this.notify.success('purchasing.tolerances.deleted');
      await this.loadTolerances();
    } catch (failure) {
      this.notify.error(failure);
    }
  }
}
