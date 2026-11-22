import { CdkDrag, CdkDragDrop, CdkDragHandle, CdkDropList, moveItemInArray } from '@angular/cdk/drag-drop';
import { ChangeDetectionStrategy, Component, DestroyRef, OnInit, computed, inject, input, signal } from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { map } from 'rxjs/operators';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { DomSanitizer, SafeResourceUrl } from '@angular/platform-browser';
import { Router } from '@angular/router';
import { ApiError } from '../../../core/api/api-error';
import { SettingsLookups } from '../../../core/api/api-settings';
import type { PaperSize, PrintLanguage, PrintTemplateDto, SavePrintTemplateRequest } from '../../../core/api/api-types';
import { ListsApi, PrintApi } from '../../../core/api/api-workspace';
import { ErrorMessages, applyServerErrors } from '../../../core/errors/error-messages';
import { Notify } from '../../../core/errors/notify.service';
import { I18n } from '../../../core/i18n/i18n.service';
import { TranslatePipe } from '../../../core/i18n/pipes';
import { CanDirective } from '../../../core/session/can.directive';
import { SessionService } from '../../../core/session/session.service';
import { MkButton, MkIconButton } from '../../../shared/ui/button';
import { MkCheckbox } from '../../../shared/ui/checkbox';
import { ConfirmService } from '../../../shared/ui/confirm';
import { Field } from '../../../shared/ui/form/field';
import { FormSection } from '../../../shared/ui/form/form-layout';
import { Icon } from '../../../shared/ui/icon/icon';
import { MkInput } from '../../../shared/ui/input';
import { Page } from '../../../shared/ui/page';
import { MkRadioGroup } from '../../../shared/ui/radio';
import { SaveBar } from '../../../shared/ui/save-bar';
import { MkSelect } from '../../../shared/ui/select';
import { Skeleton } from '../../../shared/ui/skeleton';
import { MkSpinner } from '../../../shared/ui/spinner';
import { StateSwitcher, StateTemplate, ViewState } from '../../../shared/ui/state-switcher';
import { SubmitStatus } from '../../../shared/ui/submit-button';
import { MkSwitch } from '../../../shared/ui/switch';
import { MK_TABS } from '../../../shared/ui/tabs';
import { dirtyCounter } from '../../../shared/util/loadable';
import { LANGUAGES, PAPERS, PRINT_CATALOGS, PrintFieldInfo, chosenKeys, defaultOptions, toSavedKeys } from './print-fields';

interface SampleDoc {
  id: string;
  label: string;
}

const SAMPLE_LINES = [
  { line: '1', description: { ar: 'أرز مصري ٥ كجم', en: 'Egyptian rice 5 kg' }, quantity: '40', price: '32.50', discount: '0', total: '1,300.00' },
  { line: '2', description: { ar: 'زيت عباد الشمس', en: 'Sunflower oil' }, quantity: '24', price: '89.00', discount: '5', total: '2,029.20' },
  { line: '3', description: { ar: 'سكر أبيض', en: 'White sugar' }, quantity: '60', price: '27.75', discount: '0', total: '1,665.00' },
];

/**
 * The print designer (P4): a template's paper, language and content — which header fields and line
 * columns print, in which order (drag or arrows), totals, amount in words, custom fields, notes and
 * the footer text. The page sketch on the side follows every change at once; the PDF tab renders the
 * saved template on a real document with the server's renderer (it re-renders after each save).
 */
@Component({
  selector: 'mk-print-template-designer-page',
  imports: [
    ReactiveFormsModule,
    CdkDropList,
    CdkDrag,
    CdkDragHandle,
    TranslatePipe,
    CanDirective,
    Page,
    FormSection,
    Field,
    MkInput,
    MkSelect,
    MkSwitch,
    MkCheckbox,
    MkRadioGroup,
    MkButton,
    MkIconButton,
    MK_TABS,
    SaveBar,
    Skeleton,
    MkSpinner,
    StateSwitcher,
    StateTemplate,
    Icon,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="isNew() ? ('print.new' | t) : (template()?.name ?? '')" width="wide">
      @if (!isNew() && template()) {
        <button mkActions *mkCan="'workspace.printTemplates.edit'" type="button" mkButton="danger-text" (click)="remove()">
          <mk-icon name="trash" [size]="18" />{{ 'common.delete' | t }}
        </button>
      }
      <mk-state-switcher [state]="state()" [errorMessage]="loadError()" (retry)="load()">
        <ng-template mkState="loading">
          <div class="form-skeleton"><mk-skeleton height="260px" radius="18px" /><mk-skeleton height="320px" radius="18px" /></div>
        </ng-template>
        <ng-template mkState="content">
          <form class="designer" [formGroup]="form" (ngSubmit)="save()" novalidate>
            <div class="settings">
              @if (conflict()) {
                <div class="conflict" role="alert">
                  <mk-icon name="exclamation-triangle" [size]="18" />
                  <span>{{ 'errors.CONCURRENCY_CONFLICT' | t }}</span>
                  <button type="button" mkButton="text" size="sm" (click)="load()">{{ 'common.reload' | t }}</button>
                </div>
              }
              <mk-form-section [title]="'print.general' | t" [columns]="1">
                <mk-field for="name" [label]="'print.name' | t" [control]="form.controls.name" required>
                  <input mkInput id="name" formControlName="name" dir="auto" />
                </mk-field>
                <mk-field for="documentTypeKey" [label]="'series.documentType' | t" [control]="form.controls.documentTypeKey" required>
                  <mk-select inputId="documentTypeKey" formControlName="documentTypeKey" [options]="lookups.documentTypeOptions()" />
                </mk-field>
                <mk-field for="paper" [label]="'print.paper' | t">
                  <mk-radio-group inputId="paper" appearance="segmented" formControlName="paper" [options]="paperOptions()" />
                </mk-field>
                <mk-field for="language" [label]="'print.language' | t">
                  <mk-radio-group inputId="language" appearance="segmented" formControlName="language" [options]="languageOptions()" />
                </mk-field>
                <mk-field for="companyId" [label]="'series.company' | t">
                  <mk-select inputId="companyId" formControlName="companyId" [options]="companyOptions()" />
                </mk-field>
                <mk-switch formControlName="isDefault" [label]="'print.makeDefault' | t" />
              </mk-form-section>

              <mk-form-section [title]="'print.content' | t" [columns]="1">
                <div class="toggles">
                  <mk-switch formControlName="showLogo" [label]="'print.showLogo' | t" />
                  <mk-switch formControlName="showCompanyDetails" [label]="'print.showCompanyDetails' | t" />
                  <mk-switch formControlName="showBranch" [label]="'print.showBranch' | t" />
                  <mk-switch formControlName="showTotals" [label]="'print.showTotals' | t" />
                  <mk-switch formControlName="showAmountInWords" [label]="'print.showAmountInWords' | t" />
                  <mk-switch formControlName="showCustomFields" [label]="'print.showCustomFields' | t" />
                  <mk-switch formControlName="showNotes" [label]="'print.showNotes' | t" />
                </div>
              </mk-form-section>

              @if (catalog(); as cat) {
                <mk-form-section [title]="'print.headerFields' | t" [description]="'print.orderHint' | t" [columns]="1">
                  <ul class="fields" cdkDropList [cdkDropListDisabled]="form.disabled" (cdkDropListDropped)="dropField('header', $event)" [attr.aria-label]="'print.headerFields' | t">
                    @for (field of orderedHeader(); track field.key; let i = $index; let first = $first; let last = $last) {
                      <li class="field-row" cdkDrag cdkDragLockAxis="y">
                        <span class="drag" cdkDragHandle aria-hidden="true"><mk-icon name="grip-vertical" [size]="16" /></span>
                        <mk-checkbox [value]="header().includes(field.key)" [disabled]="form.disabled" (valueChange)="toggleField('header', field.key, $event)" [label]="fieldLabel(field)" />
                        <span class="spacer"></span>
                        <button type="button" mkIconButton [label]="'rules.moveUp' | t" [disabled]="first || form.disabled" (click)="moveField('header', i, -1)"><mk-icon name="arrow-up" /></button>
                        <button type="button" mkIconButton [label]="'rules.moveDown' | t" [disabled]="last || form.disabled" (click)="moveField('header', i, 1)"><mk-icon name="arrow-down" /></button>
                      </li>
                    }
                  </ul>
                </mk-form-section>
                <mk-form-section [title]="'print.columns' | t" [description]="'print.orderHint' | t" [columns]="1">
                  <ul class="fields" cdkDropList [cdkDropListDisabled]="form.disabled" (cdkDropListDropped)="dropField('columns', $event)" [attr.aria-label]="'print.columns' | t">
                    @for (field of orderedColumns(); track field.key; let i = $index; let first = $first; let last = $last) {
                      <li class="field-row" cdkDrag cdkDragLockAxis="y">
                        <span class="drag" cdkDragHandle aria-hidden="true"><mk-icon name="grip-vertical" [size]="16" /></span>
                        <mk-checkbox [value]="columns().includes(field.key)" [disabled]="form.disabled" (valueChange)="toggleField('columns', field.key, $event)" [label]="fieldLabel(field)" />
                        <span class="spacer"></span>
                        <button type="button" mkIconButton [label]="'rules.moveUp' | t" [disabled]="first || form.disabled" (click)="moveField('columns', i, -1)"><mk-icon name="arrow-up" /></button>
                        <button type="button" mkIconButton [label]="'rules.moveDown' | t" [disabled]="last || form.disabled" (click)="moveField('columns', i, 1)"><mk-icon name="arrow-down" /></button>
                      </li>
                    }
                  </ul>
                </mk-form-section>
              }

              <mk-form-section [title]="'print.footer' | t" [description]="'print.footerHint' | t" [columns]="1">
                <mk-field for="footerAr" [label]="'print.footerAr' | t" [control]="form.controls.footerAr">
                  <textarea mkInput id="footerAr" formControlName="footerAr" autosize dir="rtl" lang="ar"></textarea>
                </mk-field>
                <mk-field for="footerEn" [label]="'print.footerEn' | t" [control]="form.controls.footerEn">
                  <textarea mkInput id="footerEn" formControlName="footerEn" autosize dir="ltr" lang="en"></textarea>
                </mk-field>
              </mk-form-section>
            </div>

            <aside class="preview-pane mk-panel" [attr.aria-label]="'print.preview' | t">
              <mk-tabs [(value)]="previewTab">
                <mk-tab-list [ariaLabel]="'print.preview' | t">
                  <mk-tab value="sketch">{{ 'print.sketch' | t }}</mk-tab>
                  <mk-tab value="pdf">{{ 'print.pdf' | t }}</mk-tab>
                </mk-tab-list>
                <mk-tab-panel value="sketch">
                  <div class="paper-wrap">
                    <div class="paper" [class]="'paper paper--' + v().paper" [attr.dir]="sketchDir()" data-testid="print-sketch">
                      <div class="sheet-head">
                        @if (v().showLogo) {
                          <span class="logo" aria-hidden="true">LOGO</span>
                        }
                        @if (v().showCompanyDetails) {
                          <span class="company">
                            <strong>{{ text('شركة النور للتجارة', 'Al Noor Trading') }}</strong>
                            <small>{{ text('الرقم الضريبي 312-456-789', 'Tax no. 312-456-789') }}</small>
                            @if (v().showBranch) {
                              <small>{{ text('الفرع الرئيسي', 'Main branch') }}</small>
                            }
                          </span>
                        }
                      </div>
                      <div class="sheet-title">
                        <strong>{{ text(catalog()?.titleAr ?? 'مستند', catalog()?.titleEn ?? 'Document') }}</strong>
                        <span dir="ltr">SR-2026-00042 · 22/11/2026</span>
                      </div>
                      @if (catalog(); as cat) {
                        <dl class="sheet-fields">
                          @for (key of header(); track key) {
                            <div>
                              <dt>{{ printLabel(cat.header, key) }}</dt>
                              <dd>{{ key === 'partner' ? text('مؤسسة الفجر', 'Al Fajr Est.') : 'PO-7781' }}</dd>
                            </div>
                          }
                        </dl>
                        <table class="sheet-lines">
                          <thead>
                            <tr>
                              @for (key of columns(); track key) {
                                <th [class.num]="isNumeric(cat.columns, key)">{{ printLabel(cat.columns, key) }}</th>
                              }
                            </tr>
                          </thead>
                          <tbody>
                            @for (line of sampleLines; track line.line) {
                              <tr>
                                @for (key of columns(); track key) {
                                  <td [class.num]="isNumeric(cat.columns, key)">{{ cell(line, key) }}</td>
                                }
                              </tr>
                            }
                          </tbody>
                        </table>
                      }
                      @if (v().showTotals) {
                        <div class="sheet-total"><span>{{ text('الإجمالي', 'Total') }}</span><strong dir="ltr">4,994.20 EGP</strong></div>
                      }
                      @if (v().showAmountInWords) {
                        <p class="sheet-words">{{ text('فقط أربعة آلاف وتسعمائة وأربعة وتسعون جنيهًا و٢٠ قرشًا لا غير', 'Four thousand nine hundred ninety-four pounds and 20 piastres only') }}</p>
                      }
                      @if (v().showCustomFields) {
                        <p class="sheet-small">{{ text('حقول مخصصة: رقم أمر الشراء PO-7781', 'Custom fields: PO number PO-7781') }}</p>
                      }
                      @if (v().showNotes) {
                        <p class="sheet-small">{{ text('ملاحظات: التسليم خلال أسبوع', 'Notes: delivery within a week') }}</p>
                      }
                      @if (footer()) {
                        <p class="sheet-footer">{{ footer() }}</p>
                      }
                    </div>
                  </div>
                  <p class="note">{{ 'print.sketchHint' | t }}</p>
                </mk-tab-panel>
                <mk-tab-panel value="pdf">
                  @if (isNew()) {
                    <p class="note">{{ 'print.saveForPdf' | t }}</p>
                  } @else if (!catalog()?.listKey) {
                    <p class="note">{{ 'print.noPdfForType' | t }}</p>
                  } @else {
                    <div class="pdf-bar">
                      <mk-select class="doc-pick" [options]="sampleOptions()" [value]="sampleId()" (valueChange)="pickSample($any($event))" [ariaLabel]="'print.sampleDocument' | t" [placeholder]="'print.sampleDocument' | t" />
                      <button type="button" mkIconButton [label]="'print.refresh' | t" [disabled]="!sampleId()" (click)="renderPdf()"><mk-icon name="refresh" /></button>
                    </div>
                    @if (pdfLoading()) {
                      <div class="pdf-status" role="status"><mk-spinner [size]="20" />{{ 'print.rendering' | t }}</div>
                    } @else if (pdfError()) {
                      <p class="pdf-status error" role="alert">{{ pdfError() }}</p>
                    } @else if (!samples().length) {
                      <p class="note">{{ 'print.noDocuments' | t }}</p>
                    }
                    @if (pdfUrl(); as url) {
                      <iframe class="pdf" [src]="url" [title]="'print.pdf' | t"></iframe>
                    }
                  }
                </mk-tab-panel>
              </mk-tabs>
            </aside>

            <mk-save-bar
              [visible]="canEdit() && (isNew() || dirty.count() > 0 || status() !== 'idle')"
              [dirty]="dirty.count()"
              [status]="status()"
              [error]="saveError()"
              [failures]="failures()"
              [label]="isNew() ? ('print.newLabel' | t) : null"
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
    .designer { display: grid; gap: 16px; grid-template-columns: minmax(0, 1fr); align-items: start; }
    @media (min-width: 1100px) { .designer { grid-template-columns: minmax(0, 1fr) minmax(360px, 46%); } .preview-pane { position: sticky; inset-block-start: 8px; } }
    .settings { display: grid; gap: 16px; min-inline-size: 0; }
    .toggles { display: grid; gap: 10px; grid-template-columns: repeat(auto-fit, minmax(min(240px, 100%), 1fr)); }
    .fields { display: grid; gap: 4px; margin: 0; padding: 0; list-style: none; }
    .field-row { display: flex; align-items: center; gap: 6px; min-block-size: 44px; padding-inline: 4px; border-radius: 8px; background: var(--mk-card); }
    .field-row.cdk-drag-preview { box-shadow: 0 6px 18px color-mix(in srgb, var(--mk-shadow) 20%, transparent); }
    .field-row.cdk-drag-placeholder { opacity: 0.3; }
    .cdk-drop-list-dragging .field-row:not(.cdk-drag-placeholder) { transition: transform var(--mk-normal) var(--mk-ease-standard); }
    .drag { display: inline-grid; place-items: center; inline-size: 28px; block-size: 28px; color: var(--mk-on-surface-variant); cursor: grab; }
    .spacer { flex: 1; }
    .preview-pane { padding: 12px 16px 16px; border-radius: var(--mk-panel-radius, var(--mk-card-radius)); min-inline-size: 0; }
    .paper-wrap { display: grid; place-items: start center; padding: 12px; border-radius: 12px; background: var(--mk-surface-container-high); overflow: auto; }
    .paper {
      inline-size: 100%; max-inline-size: 440px; aspect-ratio: 210 / 297; padding: 6%; display: flex; flex-direction: column; gap: 10px;
      background: #fff; color: #1b1b1b; box-shadow: 0 2px 10px rgb(0 0 0 / 0.18); font: 400 10px/1.45 var(--mk-font); overflow: hidden;
    }
    .paper--A5 { max-inline-size: 340px; aspect-ratio: 148 / 210; }
    .paper--Thermal80 { max-inline-size: 220px; aspect-ratio: auto; min-block-size: 420px; padding: 10px; font-size: 9px; }
    .sheet-head { display: flex; align-items: center; gap: 10px; }
    .logo { display: grid; place-items: center; inline-size: 44px; block-size: 44px; border: 1px dashed #999; border-radius: 6px; color: #888; font-size: 8px; }
    .company { display: grid; gap: 1px; }
    .company small { color: #555; }
    .sheet-title { display: flex; justify-content: space-between; gap: 8px; padding-block: 6px; border-block: 1.5px solid #0f4c45; color: #0f4c45; font-size: 12px; }
    .paper--Thermal80 .sheet-title, .paper--Thermal80 .sheet-head { flex-direction: column; align-items: center; text-align: center; }
    .sheet-fields { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 4px 12px; margin: 0; }
    .sheet-fields div { display: flex; gap: 6px; }
    .sheet-fields dt { color: #666; }
    .sheet-fields dd { margin: 0; font-weight: 600; }
    .sheet-lines { inline-size: 100%; border-collapse: collapse; }
    .sheet-lines th { background: #e6f2ec; color: #0f4c45; font-weight: 600; text-align: start; padding: 4px; }
    .sheet-lines td { padding: 4px; border-block-end: 1px solid #ddd; }
    .sheet-lines .num { text-align: end; font-variant-numeric: tabular-nums; }
    .sheet-total { display: flex; justify-content: space-between; padding: 6px 8px; border-radius: 4px; background: #0f4c45; color: #fff; font-size: 11px; }
    .sheet-words, .sheet-small { margin: 0; color: #444; }
    .sheet-footer { margin: auto 0 0; padding-block-start: 6px; border-block-start: 1px solid #ccc; color: #555; text-align: center; white-space: pre-line; }
    .note { margin: 8px 0 0; color: var(--mk-on-surface-variant); font: var(--mk-body-s); }
    .pdf-bar { display: flex; align-items: center; gap: 8px; margin-block-end: 8px; }
    .doc-pick { flex: 1; min-inline-size: 0; }
    .pdf-status { display: flex; align-items: center; gap: 8px; margin: 8px 0; color: var(--mk-on-surface-variant); font: var(--mk-body-m); }
    .pdf-status.error { color: var(--mk-error); }
    .pdf { inline-size: 100%; block-size: min(72vh, 820px); border: 1px solid var(--mk-outline-variant); border-radius: 8px; background: var(--mk-surface-container); }
  `,
})
export class PrintTemplateDesignerPage implements OnInit {
  private readonly api = inject(PrintApi);
  private readonly lists = inject(ListsApi);
  protected readonly lookups = inject(SettingsLookups);
  private readonly router = inject(Router);
  private readonly errors = inject(ErrorMessages);
  private readonly notify = inject(Notify);
  private readonly confirm = inject(ConfirmService);
  private readonly i18n = inject(I18n);
  private readonly session = inject(SessionService);
  private readonly sanitizer = inject(DomSanitizer);
  private readonly fb = inject(FormBuilder).nonNullable;

  readonly id = input<string | null>(null);

  protected readonly isNew = computed(() => !this.id() || this.id() === 'new');
  protected readonly canEdit = computed(() => this.session.can(this.isNew() ? 'workspace.printTemplates.create' : 'workspace.printTemplates.edit'));
  protected readonly template = signal<PrintTemplateDto | null>(null);
  protected readonly loadError = signal<string | null>(null);
  protected readonly conflict = signal(false);
  protected readonly state = computed<ViewState>(() => (this.loadError() ? 'error' : this.isNew() || this.template() ? 'content' : 'loading'));
  protected readonly previewTab = signal('sketch');
  protected readonly sampleLines = SAMPLE_LINES;

  protected readonly form = this.fb.group({
    name: ['', [Validators.required, Validators.maxLength(100)]],
    documentTypeKey: ['', [Validators.required]],
    paper: this.fb.control<PaperSize>('A4'),
    language: this.fb.control<PrintLanguage>('Bilingual'),
    companyId: this.fb.control<string | null>(null),
    isDefault: [false],
    showLogo: [true],
    showCompanyDetails: [true],
    showBranch: [true],
    showTotals: [true],
    showAmountInWords: [true],
    showCustomFields: [true],
    showNotes: [true],
    footerAr: ['', [Validators.maxLength(1000)]],
    footerEn: ['', [Validators.maxLength(1000)]],
    headerFields: this.fb.control<string[]>([]),
    columns: this.fb.control<string[]>([]),
    /** The order of every field (shown and hidden), so a field keeps its place when ticked again. */
    headerOrder: this.fb.control<string[]>([]),
    columnOrder: this.fb.control<string[]>([]),
  });
  protected readonly dirty = dirtyCounter(this.form);
  protected readonly status = signal<SubmitStatus>('idle');
  protected readonly failures = signal(0);
  protected readonly saveError = signal<string | null>(null);
  /** Every value, disabled ones included (the document type is locked once saved). */
  protected readonly v = toSignal(this.form.valueChanges.pipe(map(() => this.form.getRawValue())), { initialValue: this.form.getRawValue() });
  private readonly destroyRef = inject(DestroyRef);

  protected readonly catalog = computed(() => PRINT_CATALOGS[this.v().documentTypeKey ?? ''] ?? null);
  protected readonly header = computed(() => this.v().headerFields ?? []);
  protected readonly columns = computed(() => this.v().columns ?? []);
  protected readonly orderedHeader = computed(() => this.ordered(this.catalog()?.header ?? [], this.v().headerOrder ?? []));
  protected readonly orderedColumns = computed(() => this.ordered(this.catalog()?.columns ?? [], this.v().columnOrder ?? []));
  protected readonly sketchDir = computed(() => (this.v().language === 'English' ? 'ltr' : 'rtl'));
  protected readonly footer = computed(() => {
    const v = this.v();
    const ar = v.footerAr?.trim();
    const en = v.footerEn?.trim();
    if (v.language === 'Arabic') return ar || en || '';
    if (v.language === 'English') return en || ar || '';
    return [ar, en].filter(Boolean).join('\n');
  });

  protected readonly paperOptions = computed(() => PAPERS.map((p) => ({ value: p, label: this.i18n.t(`print.papers.${p}`) })));
  protected readonly languageOptions = computed(() => LANGUAGES.map((l) => ({ value: l, label: this.i18n.t(`print.languages.${l}`) })));
  protected readonly companyOptions = computed(() => [{ value: null, label: this.i18n.t('series.allCompanies') }, ...this.lookups.companyOptions()]);

  // PDF preview of the saved template on a real document.
  protected readonly samples = signal<SampleDoc[]>([]);
  protected readonly sampleId = signal<string | null>(null);
  protected readonly sampleOptions = computed(() => this.samples().map((s) => ({ value: s.id, label: s.label })));
  protected readonly pdfUrl = signal<SafeResourceUrl | null>(null);
  protected readonly pdfLoading = signal(false);
  protected readonly pdfError = signal<string | null>(null);
  private objectUrl: string | null = null;
  private renderTimer: ReturnType<typeof setTimeout> | undefined;
  private renderSequence = 0;

  constructor() {
    this.destroyRef.onDestroy(() => {
      clearTimeout(this.renderTimer);
      if (this.objectUrl) URL.revokeObjectURL(this.objectUrl);
    });
  }

  async ngOnInit(): Promise<void> {
    await this.lookups.load();
    // The defaults below come from the document types: try once more if they did not load.
    if (!this.lookups.documentTypes().length) await this.lookups.load(true);
    if (this.isNew()) {
      const type = this.lookups.documentTypes().find((t) => PRINT_CATALOGS[t.key]) ?? this.lookups.documentTypes()[0];
      const key = type?.key ?? '';
      this.apply({
        id: '',
        documentTypeKey: key,
        name: '',
        language: 'Bilingual',
        paper: 'A4',
        isDefault: false,
        companyId: null,
        options: defaultOptions(),
        rowVersion: '',
      });
      this.form.controls.documentTypeKey.valueChanges.pipe(takeUntilDestroyed(this.destroyRef)).subscribe((type) => this.resetFields(type));
    } else {
      await this.load();
    }
    if (!this.canEdit()) this.form.disable();
  }

  protected async load(): Promise<void> {
    this.loadError.set(null);
    this.conflict.set(false);
    try {
      const all = await this.api.templates();
      const found = all.find((t) => t.id === this.id());
      if (!found) {
        this.loadError.set(this.i18n.t('errors.NOT_FOUND'));
        return;
      }
      this.template.set(found);
      this.apply(found);
      this.form.controls.documentTypeKey.disable();
      if (!this.canEdit()) this.form.disable();
      await this.loadSamples(found.documentTypeKey);
    } catch (error) {
      this.loadError.set(this.errors.describe(error));
    }
  }

  private ordered(all: PrintFieldInfo[], order: string[]): PrintFieldInfo[] {
    const byKey = new Map(all.map((f) => [f.key, f]));
    const known = order.map((k) => byKey.get(k)).filter((f): f is PrintFieldInfo => !!f);
    return [...known, ...all.filter((f) => !order.includes(f.key))];
  }

  private resetFields(type: string): void {
    const cat = PRINT_CATALOGS[type];
    const header = cat?.header.map((f) => f.key) ?? [];
    const columns = cat?.columns.map((f) => f.key) ?? [];
    this.form.patchValue({ headerFields: header, columns, headerOrder: header, columnOrder: columns });
  }

  private apply(t: PrintTemplateDto): void {
    const o = { ...defaultOptions(), ...t.options };
    const cat = PRINT_CATALOGS[t.documentTypeKey];
    const header = chosenKeys(o.headerFields, cat?.header ?? []);
    const columns = chosenKeys(o.columns, cat?.columns ?? []);
    this.form.reset({
      name: t.name,
      documentTypeKey: t.documentTypeKey,
      paper: t.paper,
      language: t.language,
      companyId: t.companyId,
      isDefault: t.isDefault,
      showLogo: o.showLogo,
      showCompanyDetails: o.showCompanyDetails,
      showBranch: o.showBranch,
      showTotals: o.showTotals,
      showAmountInWords: o.showAmountInWords,
      showCustomFields: o.showCustomFields,
      showNotes: o.showNotes,
      footerAr: o.footerAr ?? '',
      footerEn: o.footerEn ?? '',
      headerFields: header,
      columns,
      headerOrder: this.ordered(cat?.header ?? [], header).map((f) => f.key),
      columnOrder: this.ordered(cat?.columns ?? [], columns).map((f) => f.key),
    });
    this.dirty.markPristine();
  }

  // ---- Header fields and columns -----------------------------------------------------------------

  protected fieldLabel(field: PrintFieldInfo): string {
    return this.i18n.locale() === 'ar' ? field.ar : field.en;
  }

  protected printLabel(all: PrintFieldInfo[], key: string): string {
    const field = all.find((f) => f.key === key);
    if (!field) return key;
    const language = this.v().language;
    return language === 'English' ? field.en : language === 'Arabic' ? field.ar : `${field.ar} / ${field.en}`;
  }

  protected isNumeric(all: PrintFieldInfo[], key: string): boolean {
    return !!all.find((f) => f.key === key)?.numeric;
  }

  protected cell(line: (typeof SAMPLE_LINES)[number], key: string): string {
    if (key === 'description') return this.text(line.description.ar, line.description.en);
    return (line as unknown as Record<string, string>)[key] ?? '';
  }

  protected text(ar: string, en: string): string {
    const language = this.v().language;
    return language === 'English' ? en : language === 'Arabic' ? ar : `${ar} — ${en}`;
  }

  private controls(kind: 'header' | 'columns') {
    return kind === 'header'
      ? { chosen: this.form.controls.headerFields, order: this.form.controls.headerOrder }
      : { chosen: this.form.controls.columns, order: this.form.controls.columnOrder };
  }

  /** Keeps the chosen fields in the display order. */
  private sync(kind: 'header' | 'columns', order: string[], chosen: string[]): void {
    const { chosen: chosenControl, order: orderControl } = this.controls(kind);
    orderControl.setValue(order);
    chosenControl.setValue(order.filter((k) => chosen.includes(k)));
    chosenControl.markAsDirty();
  }

  protected toggleField(kind: 'header' | 'columns', key: string, on: boolean): void {
    const all = (kind === 'header' ? this.orderedHeader() : this.orderedColumns()).map((f) => f.key);
    const current = this.controls(kind).chosen.value;
    this.sync(kind, all, on ? [...current, key] : current.filter((k) => k !== key));
  }

  protected moveField(kind: 'header' | 'columns', index: number, delta: number): void {
    const order = (kind === 'header' ? this.orderedHeader() : this.orderedColumns()).map((f) => f.key);
    const target = index + delta;
    if (target < 0 || target >= order.length) return;
    moveItemInArray(order, index, target);
    this.sync(kind, order, this.controls(kind).chosen.value);
  }

  protected dropField(kind: 'header' | 'columns', event: CdkDragDrop<unknown>): void {
    this.moveField(kind, event.previousIndex, event.currentIndex - event.previousIndex);
  }

  // ---- PDF preview ---------------------------------------------------------------------------------

  private async loadSamples(type: string): Promise<void> {
    const listKey = PRINT_CATALOGS[type]?.listKey;
    if (!listKey) return;
    try {
      const result = await this.lists.query(listKey, { page: 1, pageSize: 20, includeCustomFields: false, sort: [{ field: 'documentDate', desc: true }] });
      const docs = (result.items as Record<string, unknown>[]).map((row) => ({
        id: String(row['id']),
        label: [row['number'] ?? row['draftReference'], row['partnerName']].filter(Boolean).join(' · '),
      }));
      this.samples.set(docs);
      if (docs.length && !this.sampleId()) {
        this.sampleId.set(docs[0].id);
        this.scheduleRender();
      }
    } catch {
      this.samples.set([]);
    }
  }

  protected pickSample(id: string | null): void {
    this.sampleId.set(id);
    this.scheduleRender();
  }

  /** Debounced, so several quick saves render once. */
  private scheduleRender(): void {
    clearTimeout(this.renderTimer);
    this.renderTimer = setTimeout(() => void this.renderPdf(), 400);
  }

  protected async renderPdf(): Promise<void> {
    const template = this.template();
    const docId = this.sampleId();
    if (!template || !docId) return;
    const id = ++this.renderSequence;
    this.pdfLoading.set(true);
    this.pdfError.set(null);
    try {
      const file = await this.api.pdf(template.documentTypeKey, docId, template.id);
      if (id !== this.renderSequence) return;
      if (this.objectUrl) URL.revokeObjectURL(this.objectUrl);
      this.objectUrl = URL.createObjectURL(file.blob);
      this.pdfUrl.set(this.sanitizer.bypassSecurityTrustResourceUrl(this.objectUrl));
    } catch (error) {
      if (id === this.renderSequence) this.pdfError.set(this.errors.describe(error));
    } finally {
      if (id === this.renderSequence) this.pdfLoading.set(false);
    }
  }

  // ---- Save --------------------------------------------------------------------------------------

  protected discard(): void {
    const t = this.template();
    if (t) this.apply(t);
    else void this.router.navigateByUrl('/settings/print-templates');
    this.saveError.set(null);
  }

  protected async save(): Promise<void> {
    this.saveError.set(null);
    if (this.form.invalid) {
      this.form.markAllAsTouched();
      this.failures.update((n) => n + 1);
      return;
    }
    const v = this.form.getRawValue();
    const cat = PRINT_CATALOGS[v.documentTypeKey];
    const body: SavePrintTemplateRequest = {
      documentTypeKey: v.documentTypeKey,
      name: v.name.trim(),
      language: v.language,
      paper: v.paper,
      isDefault: v.isDefault,
      companyId: v.companyId,
      options: {
        showLogo: v.showLogo,
        showCompanyDetails: v.showCompanyDetails,
        showBranch: v.showBranch,
        showTotals: v.showTotals,
        showAmountInWords: v.showAmountInWords,
        showCustomFields: v.showCustomFields,
        showNotes: v.showNotes,
        footerAr: v.footerAr.trim() || null,
        footerEn: v.footerEn.trim() || null,
        headerFields: cat ? toSavedKeys(v.headerFields, cat.header) : [],
        columns: cat ? toSavedKeys(v.columns, cat.columns) : [],
      },
      rowVersion: this.template()?.rowVersion ?? null,
    };
    this.status.set('loading');
    try {
      const saved = this.isNew() ? await this.api.createTemplate(body) : await this.api.updateTemplate(this.id()!, body);
      this.status.set('success');
      this.template.set(saved);
      this.apply(saved);
      setTimeout(() => this.status.set('idle'), 900);
      if (this.isNew()) {
        this.notify.success('print.created');
        await this.router.navigate(['/settings/print-templates', saved.id], { replaceUrl: true });
      } else {
        this.scheduleRender();
      }
    } catch (error) {
      this.status.set('idle');
      this.failures.update((n) => n + 1);
      if (ApiError.from(error).code === 'CONCURRENCY_CONFLICT') this.conflict.set(true);
      if (!applyServerErrors(this.form, error)) this.saveError.set(this.errors.describe(error));
    }
  }

  protected async remove(): Promise<void> {
    const t = this.template();
    if (!t) return;
    const ok = await this.confirm.ask({ titleKey: 'print.deleteTitle', messageKey: 'print.deleteMessage', params: { name: t.name }, acceptKey: 'common.delete', danger: true });
    if (!ok) return;
    try {
      await this.api.removeTemplate(t.id);
      this.notify.success('print.deleted');
      await this.router.navigateByUrl('/settings/print-templates');
    } catch (error) {
      this.notify.error(error);
    }
  }
}
