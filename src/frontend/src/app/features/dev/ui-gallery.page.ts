import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { FormArray, FormControl, ReactiveFormsModule, Validators } from '@angular/forms';
import { I18n } from '../../core/i18n/i18n.service';
import { MoneyPipe, QuantityPipe, RatePipe, TranslatePipe } from '../../core/i18n/pipes';
import { SENSITIVE } from '../../core/session/permission-keys';
import { DocumentTotals, type TaxTotal } from '../../shared/document/document-totals';
import { LineEditor } from '../../shared/lines/line-editor';
import type { LineContext } from '../../shared/lines/line-editor.types';
import { AccountLineForm, ItemLineForm, accountLineColumns, accountLineForm, itemLineColumns, itemLineForm, oneSided } from '../../shared/lines/line-presets';
import { MK_PICKERS } from '../../shared/pickers';
import { ReportPage } from '../../shared/report/report-page';
import { ThemeService } from '../../core/theme/theme.service';
import { DataGrid, GridCell } from '../../shared/data-grid/data-grid';
import type { GridColumn } from '../../shared/data-grid/data-grid.types';
import { MkAccordion, MkAccordionItem } from '../../shared/ui/accordion';
import { MkAutocomplete } from '../../shared/ui/autocomplete';
import { MkButton, MkIconButton } from '../../shared/ui/button';
import { MkCalendar } from '../../shared/ui/calendar';
import { MkCheckbox } from '../../shared/ui/checkbox';
import { MkChip } from '../../shared/ui/chip';
import { Badge, LIFECYCLE_TONES, StatusChip } from '../../shared/ui/chips';
import { ConfirmService } from '../../shared/ui/confirm';
import { MkDatePicker, MkDateRangePicker } from '../../shared/ui/date-picker';
import { MkDialog, MkDialogFooter } from '../../shared/ui/dialog';
import { MkFileDrop, RejectedFile } from '../../shared/ui/file-drop';
import { Field } from '../../shared/ui/form/field';
import { Icon } from '../../shared/ui/icon/icon';
import { MkInput } from '../../shared/ui/input';
import { MenuItem, MkContextMenuTrigger, MkMenu, MkMenuButton, MkMenuItem, MkMenuTrigger } from '../../shared/ui/menu';
import { MkNumberInput } from '../../shared/ui/number-input';
import type { SelectOption } from '../../shared/ui/options';
import { MkOtpInput } from '../../shared/ui/otp-input';
import { MkPaginator, PageChange } from '../../shared/ui/paginator';
import { MkPasswordInput } from '../../shared/ui/password-input';
import { MkPopover } from '../../shared/ui/popover';
import { MkRadioGroup, RadioOption } from '../../shared/ui/radio';
import { MkSelect } from '../../shared/ui/select';
import { Skeleton } from '../../shared/ui/skeleton';
import { MkProgressBar, MkSpinner } from '../../shared/ui/spinner';
import { Step, MkStepper } from '../../shared/ui/stepper';
import { MkSwitch } from '../../shared/ui/switch';
import { MK_TABS } from '../../shared/ui/tabs';
import { Toaster } from '../../shared/ui/toast';
import { MkTooltip } from '../../shared/ui/tooltip';
import { QuickSettings } from '../../shell/quick-settings';

interface SampleRow {
  id: number;
  number: string;
  partner: string;
  branch: string;
  status: string;
  date: string;
  total: number;
  paid: boolean;
}

const PARTNERS = ['شركة النور', 'Al Amal Trading', 'مؤسسة الفجر', 'Delta Foods', 'مكتب السلام', 'Nile Supplies'];
const BRANCHES = ['القاهرة', 'الإسكندرية', 'Riyadh'];
const STATUSES = ['Draft', 'PendingApproval', 'Approved', 'Posted', 'Cancelled'];

/**
 * Every component of the UI kit in its states (development builds only: /dev/ui). The e2e suite
 * takes screenshots of it in Arabic / English × light / dark × touch / desktop.
 */
@Component({
  selector: 'mk-ui-gallery-page',
  imports: [
    ReactiveFormsModule,
    TranslatePipe,
    QuickSettings,
    Icon,
    Field,
    MkButton,
    MkIconButton,
    MkTooltip,
    MkInput,
    MkNumberInput,
    MkPasswordInput,
    MkOtpInput,
    MkCheckbox,
    MkSwitch,
    MkRadioGroup,
    MkSelect,
    MkAutocomplete,
    MkDatePicker,
    MkDateRangePicker,
    MkCalendar,
    MkDialog,
    MkDialogFooter,
    MkMenu,
    MkMenuItem,
    MkMenuTrigger,
    MkMenuButton,
    MkContextMenuTrigger,
    MkPopover,
    MK_TABS,
    MkAccordion,
    MkAccordionItem,
    MkStepper,
    MkChip,
    StatusChip,
    Badge,
    Skeleton,
    MkSpinner,
    MkProgressBar,
    MkFileDrop,
    MkPaginator,
    DataGrid,
    GridCell,
    MK_PICKERS,
    LineEditor,
    DocumentTotals,
    ReportPage,
    MoneyPipe,
    QuantityPipe,
    RatePipe,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <header class="top">
      <h1>{{ tr('UI kit', 'مكوّنات الواجهة') }}</h1>
      <span class="meta">{{ theme.theme() }} · {{ theme.density() }} · {{ theme.dir() }}</span>
      <mk-quick-settings />
    </header>

    <main class="sections">
      <!-- Buttons -->
      <section id="buttons" class="card" aria-labelledby="h-buttons">
        <h2 id="h-buttons">{{ tr('Buttons', 'الأزرار') }}</h2>
        <div class="row">
          <button mkButton="filled">{{ tr('Save', 'حفظ') }}</button>
          <button mkButton="tonal">{{ tr('Tonal', 'ثانوي') }}</button>
          <button mkButton="outlined">{{ tr('Outlined', 'محدّد') }}</button>
          <button mkButton="text">{{ tr('Text', 'نصي') }}</button>
          <button mkButton="danger">{{ tr('Delete', 'حذف') }}</button>
          <button mkButton="danger-text">{{ tr('Remove', 'إزالة') }}</button>
        </div>
        <div class="row">
          <button mkButton="filled" size="sm"><mk-icon name="plus" />{{ tr('Small', 'صغير') }}</button>
          <button mkButton="filled" [loading]="true">{{ tr('Saving', 'جارٍ الحفظ') }}</button>
          <button mkButton="outlined" disabled>{{ tr('Disabled', 'معطّل') }}</button>
          <button mkIconButton [label]="tr('Edit', 'تعديل')"><mk-icon name="pencil" /></button>
          <button mkIconButton [label]="tr('Filter', 'تصفية')" [pressed]="true"><mk-icon name="filter" /></button>
          <button mkIconButton [label]="tr('Delete', 'حذف')" disabled><mk-icon name="trash" /></button>
          <button mkButton="text" [mkTooltip]="tr('A tooltip', 'تلميح')">{{ tr('Hover me', 'مرّر هنا') }}</button>
        </div>
      </section>

      <!-- Text fields -->
      <section id="fields" class="card" aria-labelledby="h-fields">
        <h2 id="h-fields">{{ tr('Text fields', 'حقول النص') }}</h2>
        <div class="grid">
          <mk-field for="g-name" [label]="tr('Name', 'الاسم')" [hint]="tr('As on the invoice', 'كما في الفاتورة')">
            <input mkInput id="g-name" [placeholder]="tr('Type a name', 'اكتب الاسم')" dir="auto" />
          </mk-field>
          <mk-field for="g-email" [label]="tr('Email', 'البريد')" [control]="email" required>
            <input mkInput id="g-email" type="email" [formControl]="email" dir="ltr" />
          </mk-field>
          <mk-field for="g-ro" [label]="tr('Read only', 'للقراءة فقط')">
            <input mkInput id="g-ro" value="BR-0129" readonly dir="ltr" />
          </mk-field>
          <mk-field for="g-dis" [label]="tr('Disabled', 'معطّل')">
            <input mkInput id="g-dis" value="—" disabled />
          </mk-field>
          <mk-field for="g-notes" [label]="tr('Notes', 'ملاحظات')" class="wide">
            <textarea mkInput id="g-notes" autosize [placeholder]="tr('Grows as you type', 'يكبر مع الكتابة')" dir="auto"></textarea>
          </mk-field>
          <mk-field for="g-qty" [label]="tr('Quantity', 'الكمية')">
            <mk-number-input inputId="g-qty" [formControl]="quantity" [min]="0" [max]="999" showButtons />
          </mk-field>
          <mk-field for="g-price" [label]="tr('Price', 'السعر')">
            <mk-number-input inputId="g-price" [value]="1250.5" [fractionDigits]="2" [minFractionDigits]="2" [suffix]="tr('EGP', 'ج.م')" />
          </mk-field>
          <mk-field for="g-pass" [label]="tr('Password', 'كلمة المرور')">
            <mk-password-input inputId="g-pass" [value]="'Passw0rd!23'" />
          </mk-field>
          <mk-field for="g-otp" [label]="tr('Code', 'الرمز')">
            <mk-otp-input inputId="g-otp" [value]="'1234'" />
          </mk-field>
        </div>
      </section>

      <!-- Choices -->
      <section id="choices" class="card" aria-labelledby="h-choices">
        <h2 id="h-choices">{{ tr('Choices', 'الاختيارات') }}</h2>
        <div class="grid">
          <div class="stack">
            <mk-checkbox [label]="tr('Unchecked', 'غير محدد')" />
            <mk-checkbox [value]="true" [label]="tr('Checked', 'محدد')" />
            <mk-checkbox [indeterminate]="true" [label]="tr('Some', 'بعضها')" />
            <mk-checkbox [value]="true" disabled [label]="tr('Disabled', 'معطّل')" />
          </div>
          <div class="stack">
            <mk-switch [label]="tr('Off', 'مغلق')" />
            <mk-switch [value]="true" [label]="tr('On', 'مفتوح')" />
            <mk-switch [value]="true" disabled [label]="tr('Disabled', 'معطّل')" />
          </div>
          <div class="stack">
            <mk-radio-group [options]="radioOptions()" [value]="'month'" orientation="vertical" [ariaLabel]="tr('Period', 'الفترة')" />
          </div>
          <div class="stack">
            <mk-radio-group appearance="segmented" [options]="segmentOptions()" [value]="'light'" [ariaLabel]="tr('Theme', 'المظهر')" />
            <mk-radio-group appearance="segmented" [options]="segmentOptions()" [value]="'dark'" disabled [ariaLabel]="tr('Theme', 'المظهر')" />
          </div>
        </div>
      </section>

      <!-- Selects and pickers -->
      <section id="pickers" class="card" aria-labelledby="h-pickers">
        <h2 id="h-pickers">{{ tr('Selects and dates', 'القوائم والتواريخ') }}</h2>
        <div class="grid">
          <mk-field for="g-branch" [label]="tr('Branch', 'الفرع')">
            <mk-select inputId="g-branch" [options]="branchOptions()" [value]="'b1'" />
          </mk-field>
          <mk-field for="g-empty" [label]="tr('With placeholder', 'بنص إرشادي')">
            <mk-select inputId="g-empty" [options]="branchOptions()" [placeholder]="tr('Choose a branch', 'اختر فرعًا')" clearable />
          </mk-field>
          <mk-field for="g-city" [label]="tr('Searchable (200 options)', 'مع بحث (٢٠٠ خيار)')">
            <mk-select inputId="g-city" [options]="manyOptions" filter clearable [value]="17" />
          </mk-field>
          <mk-field for="g-multi" [label]="tr('Several', 'متعدد')">
            <mk-select inputId="g-multi" [options]="branchOptions()" multiple [value]="['b1', 'b3']" />
          </mk-field>
          <mk-field for="g-req" [label]="tr('Required', 'مطلوب')" [control]="requiredChoice" required>
            <mk-select inputId="g-req" [options]="branchOptions()" [formControl]="requiredChoice" />
          </mk-field>
          <mk-field for="g-dsel" [label]="tr('Disabled', 'معطّل')">
            <mk-select inputId="g-dsel" [options]="branchOptions()" [value]="'b2'" disabled />
          </mk-field>
          <mk-field for="g-partner" [label]="tr('Partner (autocomplete)', 'العميل (إكمال تلقائي)')">
            <mk-autocomplete inputId="g-partner" [options]="partnerOptions" [placeholder]="tr('Start typing', 'ابدأ الكتابة')" />
          </mk-field>
          <mk-field for="g-date" [label]="tr('Date', 'التاريخ')">
            <mk-date-picker inputId="g-date" [value]="'2026-11-22'" [hijri]="false" />
          </mk-field>
          <mk-field for="g-hijri" [label]="tr('Date with Hijri', 'التاريخ مع الهجري')">
            <mk-date-picker inputId="g-hijri" [value]="'2026-11-22'" [hijri]="true" />
          </mk-field>
          <mk-field for="g-range" [label]="tr('Period', 'الفترة')">
            <mk-date-range-picker inputId="g-range" [value]="{ from: '2026-11-01', to: '2026-11-22' }" [hijri]="false" />
          </mk-field>
        </div>
        <div class="calendar-row">
          <mk-calendar [value]="'2026-11-22'" />
          <mk-calendar mode="range" [range]="{ from: '2026-11-08', to: '2026-11-19' }" [hijri]="true" />
        </div>
      </section>

      <!-- Overlays -->
      <section id="overlays" class="card" aria-labelledby="h-overlays">
        <h2 id="h-overlays">{{ tr('Dialogs, menus, popovers, toasts', 'النوافذ والقوائم والتنبيهات') }}</h2>
        <div class="row">
          <button mkButton="filled" id="open-dialog" (click)="dialogOpen.set(true)">{{ tr('Open dialog', 'فتح نافذة') }}</button>
          <button mkButton="tonal" id="open-drawer" (click)="drawerOpen.set(true)">{{ tr('Open drawer', 'فتح لوحة جانبية') }}</button>
          <button mkButton="outlined" (click)="askConfirm()">{{ tr('Confirm', 'تأكيد') }}</button>
          <button mkButton="outlined" [mkMenuTriggerFor]="menu">{{ tr('Menu', 'قائمة') }} <mk-icon name="chevron-down" [size]="16" /></button>
          <mk-menu-button [items]="menuItems()" [label]="tr('More', 'المزيد')" />
          <button mkButton="outlined" (click)="pop.toggle($event)" [attr.aria-expanded]="pop.visible()">{{ tr('Popover', 'نافذة منبثقة') }}</button>
          <button mkButton="text" (click)="toast('success')">{{ tr('Success toast', 'تنبيه نجاح') }}</button>
          <button mkButton="text" (click)="toast('error')">{{ tr('Error toast', 'تنبيه خطأ') }}</button>
        </div>
        <div class="context" [mkContextMenuTriggerFor]="menu">{{ tr('Right-click here for a context menu', 'انقر بالزر الأيمن هنا لقائمة السياق') }}</div>
        <ng-template #menu>
          <div mkMenu>
            <button mkMenuItem><mk-icon name="pencil" />{{ tr('Edit', 'تعديل') }}</button>
            <button mkMenuItem><mk-icon name="copy" />{{ tr('Duplicate', 'تكرار') }}</button>
            <div class="mk-menu__separator" role="separator"></div>
            <button mkMenuItem danger><mk-icon name="trash" />{{ tr('Delete', 'حذف') }}</button>
          </div>
        </ng-template>
        <mk-popover #pop [ariaLabel]="tr('Popover', 'نافذة منبثقة')">
          <p class="pop-text">{{ tr('Any content, with its own focus.', 'أي محتوى، مع التركيز داخله.') }}</p>
          <button mkButton="filled" size="sm" (click)="pop.hide()">{{ tr('Done', 'تم') }}</button>
        </mk-popover>
        <mk-dialog [(visible)]="dialogOpen" [header]="tr('Invite a user', 'دعوة مستخدم')" width="30rem">
          <mk-field for="d-email" [label]="tr('Email', 'البريد')">
            <input mkInput id="d-email" dir="ltr" />
          </mk-field>
          <ng-container mkDialogFooter>
            <button mkButton="text" (click)="dialogOpen.set(false)">{{ 'common.cancel' | t }}</button>
            <button mkButton="filled" (click)="dialogOpen.set(false)">{{ tr('Send', 'إرسال') }}</button>
          </ng-container>
        </mk-dialog>
        <mk-dialog [(visible)]="drawerOpen" kind="drawer" [header]="tr('Filters', 'التصفية')">
          <div class="stack">
            <mk-checkbox [value]="true" [label]="tr('Only mine', 'الخاصة بي فقط')" />
            <mk-switch [label]="tr('Include cancelled', 'تضمين الملغاة')" />
          </div>
          <ng-container mkDialogFooter>
            <button mkButton="filled" (click)="drawerOpen.set(false)">{{ tr('Apply', 'تطبيق') }}</button>
          </ng-container>
        </mk-dialog>
      </section>

      <!-- Layout and status -->
      <section id="layout" class="card" aria-labelledby="h-layout">
        <h2 id="h-layout">{{ tr('Layout and status', 'التخطيط والحالة') }}</h2>
        <mk-tabs [(value)]="tab">
          <mk-tab-list [ariaLabel]="tr('Sections', 'الأقسام')">
            <mk-tab value="one">{{ tr('Details', 'التفاصيل') }}</mk-tab>
            <mk-tab value="two">{{ tr('Lines', 'البنود') }}</mk-tab>
            <mk-tab value="three">{{ tr('Activity', 'النشاط') }}</mk-tab>
          </mk-tab-list>
          <mk-tab-panel value="one"><p class="pop-text">{{ tr('First panel', 'القسم الأول') }}</p></mk-tab-panel>
          <mk-tab-panel value="two"><p class="pop-text">{{ tr('Second panel', 'القسم الثاني') }}</p></mk-tab-panel>
          <mk-tab-panel value="three"><p class="pop-text">{{ tr('Third panel', 'القسم الثالث') }}</p></mk-tab-panel>
        </mk-tabs>
        <mk-accordion>
          <mk-accordion-item [header]="tr('Shipping', 'الشحن')" [expanded]="true"><p class="pop-text">{{ tr('Open item', 'عنصر مفتوح') }}</p></mk-accordion-item>
          <mk-accordion-item [header]="tr('Payment', 'الدفع')"><p class="pop-text">…</p></mk-accordion-item>
          <mk-accordion-item [header]="tr('Notes', 'ملاحظات')" disabled><p class="pop-text">…</p></mk-accordion-item>
        </mk-accordion>
        <mk-stepper [steps]="steps()" active="validate" [ariaLabel]="tr('Import', 'الاستيراد')" />
        <div class="row">
          <mk-chip>{{ tr('Assist chip', 'شريحة') }}</mk-chip>
          <mk-chip selectable [selected]="true">{{ tr('Mine', 'الخاصة بي') }}</mk-chip>
          <mk-chip selectable>{{ tr('Shared', 'مشتركة') }}</mk-chip>
          <mk-chip removable icon="filter">{{ tr('Status: Draft', 'الحالة: مسودة') }}</mk-chip>
          <mk-chip disabled>{{ tr('Disabled', 'معطّل') }}</mk-chip>
        </div>
        <div class="row">
          @for (status of statuses; track status) {
            <mk-status-chip [tone]="tones[status]">{{ 'document.status.' + status | t }}</mk-status-chip>
          }
        </div>
        <div class="row">
          <mk-badge tone="info">{{ tr('Info', 'معلومة') }}</mk-badge>
          <mk-badge tone="success">{{ tr('Paid', 'مدفوعة') }}</mk-badge>
          <mk-badge tone="warning">{{ tr('Due soon', 'تستحق قريبًا') }}</mk-badge>
          <mk-badge tone="danger">{{ tr('Overdue', 'متأخرة') }}</mk-badge>
          <mk-badge tone="neutral">{{ tr('Neutral', 'محايدة') }}</mk-badge>
        </div>
        <div class="row status-row">
          <mk-spinner [label]="tr('Loading', 'جارٍ التحميل')" />
          <mk-progress-bar class="bar" [value]="64" [label]="tr('Upload', 'الرفع')" />
          <mk-progress-bar class="bar" [label]="tr('Working', 'جارٍ العمل')" />
        </div>
        <div class="skeletons">
          <mk-skeleton width="40px" height="40px" radius="50%" />
          <div class="stack"><mk-skeleton width="60%" /><mk-skeleton width="40%" height="12px" /></div>
        </div>
        <mk-file-drop accept=".xlsx,.csv" [maxSize]="10485760" (files)="files.set($event)" (rejected)="rejected($event)" />
        <mk-paginator [page]="page()" [pageSize]="25" [total]="240" (pageChange)="onPage($event)" />
      </section>

      <!-- Data grid -->
      <section id="grid" class="card" aria-labelledby="h-grid">
        <h2 id="h-grid">{{ tr('Data grid', 'جدول البيانات') }}</h2>
        <mk-data-grid gridId="dev-ui" [rows]="rows" [columns]="columns()" selectable [(selection)]="selection" [rowActions]="rowActions" stickyFirstColumn [pageSize]="10" [exporter]="exportRows">
          <ng-template mkCell="status" let-row>
            <mk-status-chip [tone]="tones[$any(row).status]">{{ 'document.status.' + $any(row).status | t }}</mk-status-chip>
          </ng-template>
        </mk-data-grid>
        <p class="pop-text">{{ tr('Selected', 'المحدد') }}: {{ selection().length }}</p>
      </section>

      <!-- Stage 2 building blocks: pickers on the shared lookups (mocked in e2e/mocks/lookups.ts). -->
      <section id="erp-pickers" class="card" aria-labelledby="h-erp-pickers">
        <h2 id="h-erp-pickers">{{ tr('Pickers', 'منتقيات البيانات') }}</h2>
        <div class="grid">
          <mk-field for="e-customer" [label]="tr('Customer', 'العميل')">
            <mk-partner-picker inputId="e-customer" role="Customer" [value]="'p1'" clearable />
          </mk-field>
          <mk-field for="e-vendor" [label]="tr('Vendor', 'المورد')">
            <mk-partner-picker inputId="e-vendor" role="Vendor" />
          </mk-field>
          <mk-field for="e-item" [label]="tr('Item (type, search or scan)', 'الصنف (كود أو بحث أو مسح)')">
            <mk-item-picker inputId="e-item" [value]="'i1'" purpose="sale" scanButton />
          </mk-field>
          <mk-field for="e-unit" [label]="tr('Unit of the item', 'وحدة الصنف')">
            <mk-unit-picker inputId="e-unit" itemId="i1" [value]="'u-ctn10'" />
          </mk-field>
          <mk-field for="e-account" [label]="tr('Account (postable)', 'الحساب (القابل للترحيل)')">
            <mk-account-picker inputId="e-account" companyId="c1" [value]="'a1101'" />
          </mk-field>
          <mk-field for="e-account-all" [label]="tr('Account (groups too)', 'الحساب (مع المجموعات)')">
            <mk-account-picker inputId="e-account-all" companyId="c1" all [value]="'a11'" />
          </mk-field>
          <mk-field for="e-warehouse" [label]="tr('Warehouse', 'المخزن')">
            <mk-warehouse-picker inputId="e-warehouse" companyId="c1" [value]="'w1'" />
          </mk-field>
          <mk-field for="e-location" [label]="tr('Location', 'الموقع')">
            <mk-location-picker inputId="e-location" companyId="c1" warehouseId="w1" [value]="'l1'" />
          </mk-field>
          <mk-field for="e-treasury" [label]="tr('Cash box or bank', 'الخزينة أو البنك')">
            <mk-treasury-account-picker inputId="e-treasury" companyId="c1" purpose="pay" [value]="'t2'" />
          </mk-field>
          <mk-field for="e-tax" [label]="tr('Taxes of a line', 'ضرائب البند')">
            <mk-tax-code-picker inputId="e-tax" multiple country="EG" date="2026-11-22" [value]="['tx2', 'tx1']" />
          </mk-field>
          <mk-field for="e-currency" [label]="tr('Currency', 'العملة')">
            <mk-currency-picker inputId="e-currency" [value]="'USD'" />
          </mk-field>
          <mk-field for="e-rate" [label]="tr('Exchange rate', 'سعر الصرف')">
            <mk-exchange-rate inputId="e-rate" currency="USD" date="2026-11-22" companyId="c1" baseCurrency="EGP" />
          </mk-field>
          <mk-field for="e-cost-center" [label]="tr('Cost center', 'مركز التكلفة')">
            <mk-dimension-picker inputId="e-cost-center" kind="CostCenter" companyId="c1" [value]="'cc2'" />
          </mk-field>
          <mk-field for="e-rep" [label]="tr('Sales rep', 'مندوب المبيعات')">
            <mk-sales-rep-picker inputId="e-rep" [value]="'r1'" />
          </mk-field>
          <mk-field for="e-user" [label]="tr('Person', 'الشخص')">
            <mk-user-picker inputId="e-user" [value]="'u2'" />
          </mk-field>
          <mk-field for="e-readonly" [label]="tr('Read only (posted)', 'للقراءة فقط (مرحّل)')">
            <mk-account-picker inputId="e-readonly" companyId="c1" readonly [value]="'a4101'" />
          </mk-field>
        </div>
        <dl class="formats">
          <div><dt>{{ tr('Money', 'مبلغ') }}</dt><dd><bdi dir="ltr">{{ 1250 | mkMoney: 'EGP' }}</bdi> · <bdi dir="ltr">{{ 1250.5 | mkMoney: 'KWD' }}</bdi></dd></div>
          <div><dt>{{ tr('Quantity', 'كمية') }}</dt><dd><bdi dir="ltr">{{ 12 | mkQty }}</bdi> · <bdi dir="ltr">{{ 2.5 | mkQty }}</bdi> · <bdi dir="ltr">{{ 0.125 | mkQty }}</bdi></dd></div>
          <div><dt>{{ tr('Rate', 'سعر صرف') }}</dt><dd><bdi dir="ltr">{{ 48.75 | mkRate }}</bdi></dd></div>
        </dl>
      </section>

      <!-- Stage 2: the document line editor (item lines and account lines). -->
      <section id="erp-lines" class="card" aria-labelledby="h-erp-lines">
        <h2 id="h-erp-lines">{{ tr('Document lines', 'بنود المستند') }}</h2>
        <mk-line-editor [lines]="itemLines" [columns]="itemColumns" [newLine]="newItemLine" [context]="lineContext" />
        <mk-line-editor [lines]="accountLines" [columns]="accountColumns" [newLine]="newAccountLine" [context]="lineContext" titleKey="lines.account" />
      </section>

      <!-- Stage 2: the totals panel. -->
      <section id="erp-totals" class="card" aria-labelledby="h-erp-totals">
        <h2 id="h-erp-totals">{{ tr('Document totals', 'إجماليات المستند') }}</h2>
        <div class="totals-row">
          <mk-document-totals currency="USD" baseCurrency="EGP" [exchangeRate]="48.75" [subtotal]="5000" [discount]="250" [taxes]="galleryTaxes()" [total]="5956.5" />
          <mk-document-totals currency="EGP" [hero]="false" [subtotal]="1840" [taxes]="plainTaxes()" [total]="2097.6" />
        </div>
      </section>

      <!-- Stage 2: the report frame (filters, client grid with group-by and totals, server export). -->
      <section id="erp-report" class="card" aria-labelledby="h-erp-report">
        <h2 id="h-erp-report">{{ tr('Report frame', 'إطار التقارير') }}</h2>
        <mk-report-page gridId="dev-report" url="/api/dev/sample-report" [columns]="reportColumns()" [filters]="['period']" [title]="tr('Sales by customer', 'المبيعات حسب العميل')" />
      </section>
    </main>
  `,
  styles: `
    :host { display: block; min-block-size: 100dvh; background: var(--mk-surface); color: var(--mk-on-surface); }
    .top { position: sticky; inset-block-start: 0; z-index: 5; display: flex; align-items: center; gap: 12px; padding: 12px 16px; background: var(--mk-surface); border-block-end: 1px solid var(--mk-outline-variant); }
    .top h1 { margin: 0; font: var(--mk-title-l); }
    .meta { flex: 1; font: var(--mk-body-s); color: var(--mk-on-surface-variant); }
    .sections { display: grid; gap: 16px; padding: 16px; max-inline-size: 1200px; margin-inline: auto; }
    .card { display: grid; gap: 16px; padding: 16px; border-radius: var(--mk-card-radius); background: var(--mk-card); border: 1px solid var(--mk-outline-variant); min-inline-size: 0; }
    h2 { margin: 0; font: var(--mk-title-m); }
    .row { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
    .grid { display: grid; gap: 16px; grid-template-columns: repeat(auto-fit, minmax(min(240px, 100%), 1fr)); }
    .grid .wide { grid-column: 1 / -1; }
    .stack { display: grid; gap: 8px; align-content: start; }
    .calendar-row { display: flex; flex-wrap: wrap; gap: 16px; }
    .context { padding: 16px; border: 1px dashed var(--mk-outline); border-radius: var(--mk-field-radius); color: var(--mk-on-surface-variant); font: var(--mk-body-m); }
    .pop-text { margin: 0 0 12px; font: var(--mk-body-m); color: var(--mk-on-surface-variant); }
    .status-row .bar { flex: 1 1 160px; }
    .skeletons { display: grid; grid-template-columns: auto 1fr; gap: 12px; align-items: center; }
    .formats { display: flex; flex-wrap: wrap; gap: 8px 24px; margin: 0; font: var(--mk-body-m); }
    .formats div { display: flex; gap: 8px; }
    .formats dt { color: var(--mk-on-surface-variant); }
    .formats dd { margin: 0; }
    .totals-row { display: grid; gap: 16px; grid-template-columns: repeat(auto-fit, minmax(min(320px, 100%), 1fr)); align-items: start; }
    #erp-report mk-report-page { margin-inline: -16px; }
  `,
})
export class UiGalleryPage {
  protected readonly theme = inject(ThemeService);
  private readonly i18n = inject(I18n);
  private readonly confirm = inject(ConfirmService);
  private readonly toaster = inject(Toaster);

  protected readonly email = new FormControl('not-an-email', { validators: [Validators.email], nonNullable: true });
  protected readonly quantity = new FormControl<number | null>(12);
  protected readonly requiredChoice = new FormControl<string | null>(null, Validators.required);
  protected readonly dialogOpen = signal(false);
  protected readonly drawerOpen = signal(false);
  protected readonly tab = signal('one');
  protected readonly page = signal(3);
  protected readonly files = signal<File[]>([]);
  protected readonly selection = signal<SampleRow[]>([]);
  protected readonly statuses = STATUSES;
  protected readonly tones = LIFECYCLE_TONES;

  constructor() {
    this.email.markAsTouched();
    this.requiredChoice.markAsTouched();
  }

  /** Gallery text in the page language (a developer page, kept out of the dictionaries). */
  protected tr(en: string, ar: string): string {
    return this.i18n.locale() === 'ar' ? ar : en;
  }

  protected readonly branchOptions = computed<SelectOption<string>[]>(() => [
    { value: 'b1', label: this.tr('Cairo — Head office', 'القاهرة — المركز الرئيسي'), icon: 'map-marker' },
    { value: 'b2', label: this.tr('Alexandria', 'الإسكندرية'), icon: 'map-marker' },
    { value: 'b3', label: this.tr('Riyadh', 'الرياض'), icon: 'map-marker' },
    { value: 'b4', label: this.tr('Closed branch', 'فرع مغلق'), icon: 'map-marker', disabled: true },
  ]);
  protected readonly manyOptions: SelectOption<number>[] = Array.from({ length: 200 }, (_, i) => ({ value: i + 1, label: `Item ${i + 1}`, hint: `SKU-${String(i + 1).padStart(4, '0')}` }));
  protected readonly partnerOptions: SelectOption<string>[] = PARTNERS.map((p, i) => ({ value: `p${i}`, label: p, hint: `C-${1000 + i}` }));
  protected readonly radioOptions = computed<RadioOption<string>[]>(() => [
    { value: 'week', label: this.tr('This week', 'هذا الأسبوع') },
    { value: 'month', label: this.tr('This month', 'هذا الشهر') },
    { value: 'year', label: this.tr('This year', 'هذه السنة') },
    { value: 'custom', label: this.tr('Custom', 'مخصص'), disabled: true },
  ]);
  protected readonly segmentOptions = computed<RadioOption<string>[]>(() => [
    { value: 'system', label: this.tr('System', 'النظام'), icon: 'desktop' },
    { value: 'light', label: this.tr('Light', 'فاتح'), icon: 'sun' },
    { value: 'dark', label: this.tr('Dark', 'داكن'), icon: 'moon' },
  ]);
  protected readonly menuItems = computed<MenuItem[]>(() => [
    { label: this.tr('Print', 'طباعة'), icon: 'print' },
    { label: this.tr('Share', 'مشاركة'), icon: 'share' },
    { separator: true },
    { label: this.tr('Show cancelled', 'إظهار الملغاة'), checked: true },
    { label: this.tr('Cancel document', 'إلغاء المستند'), icon: 'ban', danger: true },
  ]);
  protected readonly steps = computed<Step[]>(() => [
    { key: 'upload', label: this.tr('Upload', 'الرفع'), done: true },
    { key: 'map', label: this.tr('Map columns', 'ربط الأعمدة'), done: true },
    { key: 'validate', label: this.tr('Check', 'التحقق'), error: true },
    { key: 'commit', label: this.tr('Import', 'الاستيراد') },
  ]);

  protected readonly rows: SampleRow[] = Array.from({ length: 36 }, (_, i) => ({
    id: i + 1,
    number: `SR-2026-${String(i + 1).padStart(4, '0')}`,
    partner: PARTNERS[i % PARTNERS.length],
    branch: BRANCHES[i % BRANCHES.length],
    status: STATUSES[i % STATUSES.length],
    date: `2026-11-${String((i % 22) + 1).padStart(2, '0')}`,
    total: Math.round(((i * 7919) % 50000) + 250.5) / 1,
    paid: i % 3 === 0,
  }));

  protected readonly columns = computed<GridColumn<SampleRow>[]>(() => [
    { field: 'number', headerKey: '', label: this.tr('No.', 'الرقم'), ltr: true, mobile: 'title', filter: 'text' },
    { field: 'partner', headerKey: '', label: this.tr('Partner', 'العميل'), mobile: 'subtitle', filter: 'text' },
    { field: 'branch', headerKey: '', label: this.tr('Branch', 'الفرع'), groupable: true, filter: 'text', mobile: 'meta' },
    { field: 'status', headerKey: 'common.status', type: 'custom', groupable: true, mobile: 'status', filter: 'select', options: STATUSES.map((s) => ({ value: s, labelKey: `document.status.${s}` })) },
    { field: 'date', headerKey: '', label: this.tr('Date', 'التاريخ'), type: 'date', filter: 'date', mobile: 'meta' },
    { field: 'total', headerKey: '', label: this.tr('Total', 'الإجمالي'), type: 'money', filter: 'number', mobile: 'meta' },
    { field: 'paid', headerKey: '', label: this.tr('Paid', 'مدفوعة'), type: 'boolean', filter: 'boolean', hidden: true },
  ]);

  protected readonly rowActions = (row: SampleRow): MenuItem[] => [
    { label: this.tr('Open', 'فتح'), icon: 'external-link' },
    { label: this.tr('Copy number', 'نسخ الرقم'), icon: 'copy', command: () => void navigator.clipboard?.writeText(row.number) },
    { separator: true },
    { label: this.tr('Delete', 'حذف'), icon: 'trash', danger: true, disabled: row.status === 'Posted' },
  ];

  protected readonly exportRows = () => this.toaster.show(this.tr('Exported', 'تم التصدير'), { tone: 'success' });

  // ---- Stage 2 building blocks -----------------------------------------------------------------

  protected readonly lineContext: LineContext = { companyId: 'c1', branchId: 'b1', country: 'EG', currency: 'EGP', date: '2026-11-22' };
  protected readonly itemLines = new FormArray<ItemLineForm>([
    itemLineForm({ itemId: 'i1', description: 'أرز مصري 5 كجم', unitId: 'u-ctn10', quantity: 4, unitPrice: 325, discountPercent: 5, taxCodeIds: ['tx1'] }),
    itemLineForm({ itemId: 'i2', description: 'Sunflower oil 1.5 L', unitId: 'u-pcs', quantity: 24, unitPrice: 89.5, taxCodeIds: ['tx1'] }),
  ]);
  protected readonly itemColumns = itemLineColumns({ purpose: 'sale' });
  protected readonly newItemLine = () => itemLineForm();
  protected readonly accountLines = new FormArray<AccountLineForm>([
    oneSided(accountLineForm({ accountId: 'a5101', description: 'إيجار نوفمبر', debit: 15000, costCenterId: 'cc1' })),
    oneSided(accountLineForm({ accountId: 'a1101', description: 'Rent paid in cash', credit: 15000 })),
  ]);
  protected readonly accountColumns = accountLineColumns();
  protected readonly newAccountLine = () => oneSided(accountLineForm());

  protected readonly galleryTaxes = computed<TaxTotal[]>(() => [
    { code: 'TBL10', label: this.tr('Table tax', 'ضريبة الجدول'), rate: 10, amount: 475 },
    { code: 'VAT14', label: this.tr('VAT', 'ضريبة القيمة المضافة'), rate: 14, amount: 731.5 },
    { code: 'WHT1', label: this.tr('Withholding', 'الخصم من المنبع'), rate: 1, amount: 47.5, withholding: true },
  ]);

  protected readonly plainTaxes = computed<TaxTotal[]>(() => [{ code: 'VAT14', label: this.tr('VAT', 'ضريبة القيمة المضافة'), rate: 14, amount: 257.6 }]);

  protected readonly reportColumns = computed<GridColumn<Record<string, unknown>>[]>(() => [
    { field: 'code', headerKey: '', label: this.tr('Code', 'الكود'), ltr: true, mobile: 'meta' },
    { field: 'name', headerKey: '', label: this.tr('Customer', 'العميل'), mobile: 'title' },
    { field: 'region', headerKey: '', label: this.tr('Region', 'المنطقة'), groupable: true, mobile: 'subtitle' },
    { field: 'documents', headerKey: '', label: this.tr('Invoices', 'الفواتير'), type: 'number', mobile: 'meta' },
    { field: 'netBase', headerKey: '', label: this.tr('Net sales', 'صافي المبيعات'), type: 'money', currency: 'EGP', mobile: 'meta' },
    { field: 'costBase', headerKey: '', label: this.tr('Cost', 'التكلفة'), type: 'money', currency: 'EGP', sensitive: SENSITIVE.viewCost },
  ]);

  protected askConfirm(): void {
    void this.confirm.ask({ titleKey: 'document.status.Cancelled', messageKey: 'common.confirm', danger: true });
  }

  protected toast(tone: 'success' | 'error'): void {
    this.toaster.show(tone === 'success' ? this.tr('Saved', 'تم الحفظ') : this.tr('Could not reach the server', 'تعذّر الوصول إلى الخادم'), {
      tone,
      action: tone === 'success' ? { label: this.tr('Undo', 'تراجع'), run: () => undefined } : undefined,
    });
  }

  protected rejected(files: RejectedFile[]): void {
    this.toaster.show(files.map((f) => `${f.file.name}: ${f.reason}`).join(', '), { tone: 'error' });
  }

  protected onPage(change: PageChange): void {
    this.page.set(change.page);
  }
}
