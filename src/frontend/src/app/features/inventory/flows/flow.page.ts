import { ChangeDetectionStrategy, Component, OnInit, computed, inject, input, signal, viewChild } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { InventoryApi } from '../../../core/api/api-inventory';
import type { FlowInfo, FlowStep, StockBalanceInfo } from '../../../core/api/api-inventory.types';
import { ErrorMessages } from '../../../core/errors/error-messages';
import { Notify } from '../../../core/errors/notify.service';
import { I18n } from '../../../core/i18n/i18n.service';
import { DatePipe, QuantityPipe, TranslatePipe } from '../../../core/i18n/pipes';
import { CanDirective } from '../../../core/session/can.directive';
import { SessionService } from '../../../core/session/session.service';
import { CustomFields } from '../../../shared/document/custom-fields';
import { DocumentTypes } from '../../../shared/document/document-types';
import { HasUnsavedChanges, warnBeforeUnload } from '../../../shared/forms/unsaved-changes';
import { Lookups } from '../../../shared/lookups/lookups';
import { LocationPicker } from '../../../shared/pickers';
import { printBlob } from '../../../shared/report/report-page';
import { MkButton } from '../../../shared/ui/button';
import { todayIso } from '../../../shared/ui/calendar';
import { MkChip } from '../../../shared/ui/chip';
import { Badge, StatusChip } from '../../../shared/ui/chips';
import { MkDatePicker } from '../../../shared/ui/date-picker';
import { MkDialog, MkDialogFooter } from '../../../shared/ui/dialog';
import { EmptyState } from '../../../shared/ui/empty-state';
import { Field } from '../../../shared/ui/form/field';
import { Icon } from '../../../shared/ui/icon/icon';
import { MkInput } from '../../../shared/ui/input';
import { MenuItem, MkMenuButton } from '../../../shared/ui/menu';
import { MkNumberInput } from '../../../shared/ui/number-input';
import { Page } from '../../../shared/ui/page';
import { SkeletonList } from '../../../shared/ui/skeleton';
import { StateSwitcher, StateTemplate, ViewState } from '../../../shared/ui/state-switcher';
import { MkStepper } from '../../../shared/ui/stepper';
import { MkSwitch } from '../../../shared/ui/switch';
import { INVENTORY_MODULE } from '../inventory.access';
import { InvDocAside } from '../shared/doc-parts';
import { InvNames } from '../shared/inv-names';
import { LabelDialog } from '../shared/label-dialog';
import { ScanBox, ScanFeedback } from '../shared/scan-box';
import { TrackingDialog } from '../shared/tracking-dialog';
import { NO_TRACKING, TrackingValue, toBase } from '../shared/tracking';
import { StepRow, anotherBatch, currentStep, flowType, rowProblem, scanRows, stepFrom, stepLines, stepRows, stepStates, stepWaits } from './flow-steps';
import { FLOW_TONES } from './flows.page';

/**
 * The step screen of a warehouse task (P10, SPEC §5.2), for a phone, a tablet or a desk: receive → inspect → put away, or pick → pack →
 * ship. Each line is a card with what waits; everything is proposed, or counted from zero by scanning (cartons, batches and serials find
 * their card). A step can run for part of it and go on later; the first step can say nothing more will come.
 */
@Component({
  selector: 'mk-inv-flow-page',
  imports: [
    ReactiveFormsModule,
    RouterLink,
    TranslatePipe,
    QuantityPipe,
    DatePipe,
    CanDirective,
    Page,
    CustomFields,
    MkStepper,
    MkButton,
    MkMenuButton,
    MkChip,
    MkDialog,
    MkDialogFooter,
    MkInput,
    MkNumberInput,
    MkDatePicker,
    MkSwitch,
    LocationPicker,
    EmptyState,
    Field,
    Badge,
    StatusChip,
    Icon,
    SkeletonList,
    StateSwitcher,
    StateTemplate,
    ScanBox,
    TrackingDialog,
    LabelDialog,
    InvDocAside,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mk-page [title]="title()">
      <ng-container mkActions>
        @if (menu().length) {
          <mk-menu-button [items]="menu()" [label]="'document.actions.more' | t" />
        }
      </ng-container>
      <mk-state-switcher [state]="state()" [errorMessage]="loadError()" (retry)="load()">
        <ng-template mkState="loading"><mk-skeleton-list [count]="5" /></ng-template>
        <ng-template mkState="content">
          @if (flow(); as f) {
            <div class="flow">
              <section class="facts">
                <mk-status-chip [tone]="tones[f.status] ?? 'outline'">{{ 'inventory.flows.statuses.' + f.status | t }}</mk-status-chip>
                <span class="fact"><mk-icon name="warehouse" [size]="16" />{{ names.warehouseName(f.warehouseId) }}</span>
                @if (sourceRoute(); as route) {
                  <a class="fact link" [routerLink]="route"><mk-icon name="file-text" [size]="16" />{{ types.name(f.sourceType) }} <bdi dir="ltr">{{ f.sourceNumber }}</bdi></a>
                } @else {
                  <span class="fact"><mk-icon name="file-text" [size]="16" />{{ types.name(f.sourceType) }} <bdi dir="ltr">{{ f.sourceNumber }}</bdi></span>
                }
                @if (partner()) {
                  <span class="fact"><mk-icon name="contact" [size]="16" />{{ partner() }}</span>
                }
                @if (f.scheduledDate) {
                  <span class="fact"><mk-icon name="calendar" [size]="16" />{{ f.scheduledDate | mkDate }}</span>
                }
                @if (f.description) {
                  <span class="fact" dir="auto">{{ f.description }}</span>
                }
              </section>

              @if (f.stepList.length > 1) {
                <mk-stepper [steps]="steps()" [active]="step()" [ariaLabel]="'inventory.flows.steps' | t" (stepSelected)="go($any($event))" />
              }

              @if (f.status === 'Done' || f.status === 'Cancelled') {
                <mk-empty-state [title]="'inventory.flows.finished.' + f.status | t" [message]="'inventory.flows.finishedHint' | t" [compact]="true" />
                <ul class="summary">
                  @for (line of f.lines; track line.id) {
                    <li>
                      <span class="name" dir="auto">{{ names.itemName(line.itemId) }}</span>
                      <bdi dir="ltr" class="meta">{{ names.itemCode(line.itemId) }}</bdi>
                      <span class="meta">{{ (f.direction === 'Inbound' ? 'inventory.flows.receivedOf' : 'inventory.flows.shippedOf') | t }} <bdi dir="ltr" class="mk-num">{{ (f.direction === 'Inbound' ? line.received : line.shipped) | mkQty }} / {{ line.baseQuantity | mkQty }}</bdi></span>
                      @if (line.rejected > 0) {
                        <mk-badge tone="danger">{{ 'inventory.flows.rejected' | t }} <bdi dir="ltr">{{ line.rejected | mkQty }}</bdi></mk-badge>
                      }
                    </li>
                  }
                </ul>
              } @else {
                @if (canRun()) {
                  <mk-inv-scan-box #box inputId="flow-scan" [label]="'inventory.scan.flow' | t" [feedback]="feedback()" [busy]="scanning()" autofocus (scanned)="onScan($event)" />
                  <div class="modes">
                    <button type="button" mkButton="outlined" size="sm" (click)="fill(false)">{{ 'inventory.flows.takeAll' | t }}</button>
                    <button type="button" mkButton="outlined" size="sm" (click)="fill(true)">{{ 'inventory.flows.countFromZero' | t }}</button>
                  </div>
                }
                <ul class="cards" [attr.aria-label]="'inventory.flows.lines' | t">
                  @for (row of rows(); track row.key) {
                    <li class="card" [class.full]="(row.quantity ?? 0) + (row.rejected ?? 0) >= row.waiting" [class.bad]="problem(row) !== null">
                      <div class="what">
                        <span class="name" dir="auto">{{ names.itemName(row.itemId) }}</span>
                        <span class="meta"><bdi dir="ltr">{{ names.itemCode(row.itemId) }}</bdi></span>
                        <span class="meta">{{ 'inventory.flows.waiting' | t }} <bdi dir="ltr" class="mk-num strong">{{ row.waiting | mkQty }}</bdi> {{ names.unitName(row.itemId, row.unitId) }}</span>
                        @if (tracking(row) === 'Batch') {
                          <button type="button" mkButton="outlined" size="sm" class="track" [disabled]="!canRun() || row.fixedBatch" (click)="openTracking(row)">
                            <mk-icon name="layers" [size]="16" />
                            @if (row.batchNumber) {
                              <bdi dir="ltr">{{ row.batchNumber }}</bdi>
                              @if (row.expiryDate) {
                                <span>· {{ row.expiryDate | mkDate }}</span>
                              }
                            } @else {
                              {{ (step() === 'Receive' ? 'inventory.tracking.chooseBatch' : 'inventory.tracking.byRule') | t }}
                            }
                          </button>
                        }
                        @if (tracking(row) === 'Serial' && row.waitingSerials.length === 0) {
                          <button type="button" mkButton="outlined" size="sm" class="track" [disabled]="!canRun()" (click)="openTracking(row)"><mk-icon name="hash" [size]="16" />{{ 'inventory.tracking.serials' | t }} <bdi dir="ltr">{{ row.serials.length | mkQty }}</bdi></button>
                        }
                        @if (canRun() && !fromInside()) {
                          <button type="button" mkButton="text" size="sm" class="track" (click)="peek(row)"><mk-icon name="package-search" [size]="16" />{{ 'inventory.flows.where' | t }}</button>
                        }
                        @if (peeked() === row.key) {
                          <span class="meta places" role="status">
                            @for (p of places(); track p.locationId + (p.batchNumber ?? '')) {
                              <span class="place"><bdi dir="ltr">{{ names.locationCode(p.locationId) }}</bdi>
                                @if (p.batchNumber) {
                                  <bdi dir="ltr"> {{ p.batchNumber }}</bdi>
                                }
                                : <bdi dir="ltr">{{ p.quantity | mkQty }}</bdi></span>
                            } @empty {
                              {{ 'inventory.flows.nowhere' | t }}
                            }
                          </span>
                        }
                      </div>
                      <div class="how">
                        @if (row.waitingSerials.length) {
                          <span class="label">{{ (step() === 'Inspect' ? 'inventory.flows.accepted' : 'inventory.flows.now') | t }}</span>
                          <div class="chips" role="group" [attr.aria-label]="'inventory.tracking.serials' | t">
                            @for (s of row.waitingSerials; track s) {
                              <mk-chip selectable [selected]="row.serials.includes(s)" [disabled]="!canRun()" (selectedChange)="toggleSerial(row, s, $event, false)"><bdi dir="ltr">{{ s }}</bdi></mk-chip>
                            }
                          </div>
                          @if (step() === 'Inspect') {
                            <span class="label">{{ 'inventory.flows.rejected' | t }}</span>
                            <div class="chips" role="group" [attr.aria-label]="'inventory.flows.rejected' | t">
                              @for (s of row.waitingSerials; track s) {
                                <mk-chip selectable [selected]="row.rejectedSerials.includes(s)" [disabled]="!canRun()" (selectedChange)="toggleSerial(row, s, $event, true)"><bdi dir="ltr">{{ s }}</bdi></mk-chip>
                              }
                            </div>
                          }
                        } @else {
                          <mk-field [for]="'qty-' + row.key" [label]="(step() === 'Inspect' ? 'inventory.flows.accepted' : 'inventory.flows.now') | t">
                            <mk-number-input [inputId]="'qty-' + row.key" [value]="row.quantity" (valueChange)="change(row, { quantity: $event })" [min]="0" [max]="limit(row)" [fractionDigits]="6" showButtons [readonly]="!canRun()" />
                          </mk-field>
                          @if (step() === 'Inspect') {
                            <mk-field [for]="'rej-' + row.key" [label]="'inventory.flows.rejected' | t">
                              <mk-number-input [inputId]="'rej-' + row.key" [value]="row.rejected" (valueChange)="change(row, { rejected: $event })" [min]="0" [max]="row.waiting" [fractionDigits]="6" showButtons [readonly]="!canRun()" />
                            </mk-field>
                          }
                        }
                        @if (asksLocation()) {
                          <mk-field [for]="'loc-' + row.key" [label]="(f.direction === 'Inbound' ? 'inventory.flows.toBin' : 'inventory.flows.fromBin') | t">
                            <mk-location-picker [inputId]="'loc-' + row.key" [value]="row.locationId" (valueChange)="change(row, { locationId: $event })" [warehouseId]="f.warehouseId" [kinds]="['Default', 'Bin']" [readonly]="!canRun()" />
                          </mk-field>
                        }
                        @if (canRun() && tracking(row) === 'Batch' && !fromInside()) {
                          <button type="button" mkButton="text" size="sm" (click)="split(row)"><mk-icon name="copy-plus" [size]="16" />{{ 'inventory.flows.anotherBatch' | t }}</button>
                        }
                      </div>
                      @if (problem(row); as code) {
                        <p class="row-problem" role="alert">{{ 'inventory.tracking.problems.' + code | t }}</p>
                      }
                    </li>
                  } @empty {
                    <li><mk-empty-state [title]="'inventory.flows.nothing' | t" [message]="'inventory.flows.nothingHint' | t" [compact]="true" /></li>
                  }
                </ul>

                @if (canRun()) {
                  <form class="run" [formGroup]="form" (ngSubmit)="run()" novalidate>
                    <mk-field for="flow-date" [label]="'inventory.fields.date' | t" [control]="form.controls.date" required>
                      <mk-date-picker inputId="flow-date" formControlName="date" [clearable]="false" />
                    </mk-field>
                    <mk-field for="flow-notes" [label]="'inventory.fields.notes' | t" [control]="form.controls.notes">
                      <input mkInput id="flow-notes" formControlName="notes" dir="auto" />
                    </mk-field>
                    @if (step() === f.stepList[0]) {
                      <mk-switch class="wide" formControlName="close" [label]="(f.direction === 'Inbound' ? 'inventory.flows.closeIn' : 'inventory.flows.closeOut') | t" />
                    }
                    @if (error()) {
                      <p class="problem wide" role="alert"><mk-icon name="exclamation-circle" [size]="16" />{{ error() }}</p>
                    }
                    <button type="submit" mkButton="filled" block class="wide go" [loading]="running()" [disabled]="!anything()">
                      <mk-icon name="check" />{{ 'inventory.flows.run.' + step() | t }}
                    </button>
                  </form>
                }
              }

              <mk-custom-fields [entityType]="type()" [entityId]="f.id" [readonly]="!session.can('inv.flows.edit', module)" [standalone]="true" />
              <mk-inv-doc-aside #side [entityType]="type()" [entityId]="f.id" [attachments]="false" />
            </div>
          }
        </ng-template>
      </mk-state-switcher>
    </mk-page>

    @if (flow(); as f) {
      <mk-inv-tracking-dialog
        [(visible)]="trackingOpen"
        [item]="trackedRow() ? names.item(trackedRow()!.itemId) : null"
        [direction]="step() === 'Receive' ? 'in' : 'out'"
        [warehouseId]="f.warehouseId"
        [locationId]="trackedRow()?.locationId ?? null"
        [baseQuantity]="trackedRow() ? base(trackedRow()!) : 0"
        [date]="form.controls.date.value"
        [value]="trackedValue()"
        [batchOptional]="step() !== 'Receive'"
        [serialsOptional]="step() !== 'Receive'"
        (saved)="applyTracking($event)"
      />
      <mk-inv-label-dialog [(visible)]="labelling" [sourceType]="type()" [sourceId]="f.id" [number]="f.number" [branchId]="f.branchId" />
      <mk-dialog [(visible)]="cancelling" [header]="'inventory.flows.cancelTitle' | t: { number: f.number }" width="30rem">
        <form id="mk-inv-flow-cancel" class="form" [formGroup]="cancelForm" (ngSubmit)="cancel()" novalidate>
          <p class="hint">{{ 'inventory.flows.cancelHint' | t }}</p>
          <mk-field for="cancel-reason" [label]="'inventory.fields.reason' | t" [control]="cancelForm.controls.reason" required>
            <textarea mkInput autosize id="cancel-reason" formControlName="reason" rows="2" dir="auto"></textarea>
          </mk-field>
          <mk-field for="cancel-date" [label]="'inventory.fields.date' | t" [control]="cancelForm.controls.date" required>
            <mk-date-picker inputId="cancel-date" formControlName="date" [clearable]="false" />
          </mk-field>
          @if (f.status === 'InProgress') {
            <mk-switch formControlName="reverse" [label]="'inventory.flows.reverse' | t" />
          }
        </form>
        <ng-container mkDialogFooter>
          <button type="button" mkButton="text" (click)="cancelling.set(false)">{{ 'common.close' | t }}</button>
          <button *mkCan="'inv.flows.cancel'; module: module" type="submit" form="mk-inv-flow-cancel" mkButton="danger" [loading]="running()">{{ 'inventory.flows.cancel' | t }}</button>
        </ng-container>
      </mk-dialog>
    }
  `,
  styles: `
    .flow { display: grid; gap: 16px; max-inline-size: 880px; }
    .facts { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 16px; }
    .fact { display: inline-flex; align-items: center; gap: 6px; font: var(--mk-body-m); color: var(--mk-on-surface-variant); }
    .link { color: var(--mk-primary); text-decoration: none; }
    .link:hover { text-decoration: underline; }
    .modes { display: flex; flex-wrap: wrap; gap: 8px; }
    .cards, .summary { display: grid; gap: 10px; margin: 0; padding: 0; list-style: none; }
    .card { display: flex; flex-wrap: wrap; gap: 12px 20px; padding: 14px 16px; border-radius: var(--mk-card-radius); background: var(--mk-card); border: 1px solid transparent; }
    :host-context([data-density='desktop']) .card { background: var(--mk-desktop-card); border-color: var(--mk-outline-variant); }
    .card.full { border-color: var(--mk-primary); }
    .card.bad { border-color: var(--mk-error); }
    .what { display: grid; gap: 4px; flex: 1 1 240px; min-inline-size: 0; justify-items: start; align-content: start; }
    .name { font: var(--mk-title-m); }
    .meta { font: var(--mk-body-m); color: var(--mk-on-surface-variant); }
    .strong { font-weight: 700; color: var(--mk-on-surface); }
    .places { display: flex; flex-wrap: wrap; gap: 6px; }
    .place { padding: 2px 8px; border-radius: 999px; background: var(--mk-surface-container-high); color: var(--mk-on-surface); }
    .how { display: grid; gap: 8px; flex: 0 1 240px; min-inline-size: 0; align-content: start; }
    .label { font: var(--mk-label-m); color: var(--mk-on-surface-variant); }
    .chips { display: flex; flex-wrap: wrap; gap: 6px; }
    .row-problem { flex-basis: 100%; margin: 0; color: var(--mk-error); font: var(--mk-body-s); }
    .summary li { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 12px; padding: 8px 0; border-block-end: 1px solid var(--mk-outline-variant); }
    .run { display: grid; gap: 12px; grid-template-columns: repeat(auto-fit, minmax(min(200px, 100%), 1fr)); padding: 16px; border-radius: var(--mk-card-radius); background: var(--mk-panel); }
    .wide { grid-column: 1 / -1; }
    .go { min-block-size: 52px; }
    .form { display: grid; gap: 14px; }
    .hint { margin: 0; color: var(--mk-on-surface-variant); font: var(--mk-body-m); }
    .problem { display: flex; align-items: center; gap: 6px; margin: 0; color: var(--mk-error); font: var(--mk-body-m); }
  `,
})
export class FlowPage implements OnInit, HasUnsavedChanges {
  private readonly api = inject(InventoryApi);
  private readonly i18n = inject(I18n);
  private readonly errors = inject(ErrorMessages);
  private readonly notify = inject(Notify);
  private readonly lookups = inject(Lookups);
  protected readonly session = inject(SessionService);
  protected readonly types = inject(DocumentTypes);
  protected readonly names = inject(InvNames);
  protected readonly aside = viewChild<InvDocAside>('side');
  private readonly box = viewChild<ScanBox>('box');

  readonly id = input.required<string>();
  protected readonly module = INVENTORY_MODULE;
  protected readonly tones = FLOW_TONES;

  protected readonly flow = signal<FlowInfo | null>(null);
  protected readonly loadError = signal<string | null>(null);
  protected readonly step = signal<FlowStep>('Receive');
  protected readonly rows = signal<StepRow[]>([]);
  protected readonly touched = signal(false);
  protected readonly scanning = signal(false);
  protected readonly running = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly feedback = signal<ScanFeedback | null>(null);
  protected readonly partner = signal<string | null>(null);
  protected readonly trackingOpen = signal(false);
  protected readonly trackedRow = signal<StepRow | null>(null);
  protected readonly labelling = signal(false);
  protected readonly cancelling = signal(false);
  protected readonly peeked = signal<string | null>(null);
  protected readonly places = signal<StockBalanceInfo[]>([]);
  private readonly closing = signal(false);
  private scans = 0;

  protected readonly form = inject(FormBuilder).nonNullable.group({ date: [todayIso(), Validators.required], notes: ['', Validators.maxLength(500)], close: [false] });
  protected readonly cancelForm = inject(FormBuilder).nonNullable.group({ reason: ['', [Validators.required, Validators.maxLength(500)]], date: [todayIso(), Validators.required], reverse: [false] });

  protected readonly state = computed<ViewState>(() => (this.loadError() ? 'error' : this.flow() ? 'content' : 'loading'));
  protected readonly title = computed(() => {
    const f = this.flow();
    return f ? this.i18n.t(f.direction === 'Inbound' ? 'inventory.flows.receiptTitle' : 'inventory.flows.deliveryTitle', { number: f.number }) : null;
  });
  protected readonly type = computed(() => flowType(this.flow() ?? { direction: 'Inbound' }));
  protected readonly steps = computed(() => stepStates(this.flow()!).map((s) => ({ key: s.step, label: this.i18n.t(`inventory.flows.step.${s.step}`), done: s.done })));
  protected readonly open = computed(() => this.flow()?.status === 'Open' || this.flow()?.status === 'InProgress');
  protected readonly canRun = computed(() => this.open() && this.session.can('inv.flows.edit', INVENTORY_MODULE));
  protected readonly fromInside = computed(() => !!this.flow() && stepFrom(this.flow()!, this.step()) !== null);
  /** A bin is asked where goods go to the shelf or come from it, in a warehouse with bins. */
  protected readonly asksLocation = computed(() => {
    const f = this.flow();
    if (!f || !this.names.warehouse(f.warehouseId)?.usesBins) return false;
    const step = this.step();
    return step === 'PutAway' || step === 'Pick' || (f.steps === 1 && (step === 'Receive' || step === 'Ship'));
  });
  protected readonly anything = computed(() => this.closing() || this.rows().some((r) => (r.quantity ?? 0) > 0 || (r.rejected ?? 0) > 0));
  protected readonly sourceRoute = computed(() => {
    const f = this.flow();
    return f ? this.types.route(f.sourceType, f.sourceId) : null;
  });
  protected readonly trackedValue = computed<TrackingValue>(() => {
    const r = this.trackedRow();
    return r ? { batchNumber: r.batchNumber, productionDate: r.productionDate, expiryDate: r.expiryDate, serialNumbers: r.serials } : NO_TRACKING;
  });
  protected readonly menu = computed<MenuItem[]>(() => {
    const f = this.flow();
    if (!f) return [];
    const items: MenuItem[] = [];
    if (f.direction === 'Outbound' && this.session.can('inv.flows.print', INVENTORY_MODULE)) items.push({ label: this.i18n.t('inventory.flows.pickList'), icon: 'print', command: () => void this.printPickList() });
    if (f.direction === 'Inbound' && this.session.can('inv.labels.print', INVENTORY_MODULE) && f.lines.some((l) => l.received > 0)) items.push({ label: this.i18n.t('inventory.labels.print'), icon: 'tags', command: () => this.labelling.set(true) });
    if (this.open() && this.session.can('inv.flows.cancel', INVENTORY_MODULE)) {
      if (items.length) items.push({ separator: true });
      items.push({ label: this.i18n.t('inventory.flows.cancel'), icon: 'ban', danger: true, command: () => this.askCancel() });
    }
    return items;
  });

  constructor() {
    void this.types.load().catch(() => undefined);
    this.form.controls.close.valueChanges.subscribe((v) => this.closing.set(v));
    warnBeforeUnload(() => this.hasUnsavedChanges());
  }

  ngOnInit(): void {
    void this.load();
  }

  hasUnsavedChanges = (): boolean => this.canRun() && this.touched();

  protected async load(): Promise<void> {
    this.loadError.set(null);
    try {
      const flow = await this.api.flow(this.id());
      await Promise.all([this.names.loadItems(flow.lines.map((l) => l.itemId)), this.names.loadWarehouses()]);
      this.show(flow, currentStep(flow));
      if (flow.partnerId) void this.lookups.partner(flow.partnerId).then((p) => this.partner.set(p ? this.i18n.name(p) : null), () => this.partner.set(null));
    } catch (failure) {
      this.loadError.set(this.errors.describe(failure));
    }
  }

  private show(flow: FlowInfo, step: FlowStep): void {
    this.flow.set(flow);
    this.step.set(step);
    this.fill(false);
    this.form.reset({ date: this.form.controls.date.value, notes: '', close: false });
  }

  protected go(step: FlowStep): void {
    if (this.flow()?.stepList.includes(step)) {
      this.step.set(step);
      this.fill(false);
    }
  }

  protected fill(empty: boolean): void {
    const f = this.flow();
    if (!f) return;
    this.rows.set(stepRows(f, this.step(), (id) => this.names.item(id), empty));
    this.touched.set(false);
    this.error.set(null);
    this.peeked.set(null);
    this.box()?.focus();
  }

  // ---- Cards ---------------------------------------------------------------------------------

  protected tracking(row: StepRow) {
    return this.names.item(row.itemId)?.tracking ?? 'None';
  }

  protected base(row: StepRow): number {
    return toBase(this.names.item(row.itemId), row.unitId, row.quantity);
  }

  /** Receiving may go over what is expected, up to the tolerance the server knows. */
  protected limit(row: StepRow): number | null {
    return this.step() === 'Receive' ? null : row.waiting;
  }

  protected problem(row: StepRow) {
    return rowProblem(row, this.step(), this.names.item(row.itemId));
  }

  protected change(row: StepRow, values: Partial<StepRow>): void {
    this.touched.set(true);
    this.rows.update((list) => list.map((r) => (r.key === row.key ? { ...r, ...values } : r)));
  }

  protected split(row: StepRow): void {
    this.touched.set(true);
    this.rows.update((list) => anotherBatch(list, row.key));
  }

  protected toggleSerial(row: StepRow, serial: string, on: boolean, rejected: boolean): void {
    const without = (list: string[]) => list.filter((s) => s !== serial);
    const serials = rejected ? without(row.serials) : on ? [...without(row.serials), serial] : without(row.serials);
    const bad = rejected ? (on ? [...without(row.rejectedSerials), serial] : without(row.rejectedSerials)) : on ? without(row.rejectedSerials) : row.rejectedSerials;
    this.change(row, { serials, rejectedSerials: bad, quantity: serials.length, rejected: row.rejected === null ? null : bad.length });
  }

  protected openTracking(row: StepRow): void {
    this.trackedRow.set(row);
    this.trackingOpen.set(true);
  }

  protected applyTracking(value: TrackingValue): void {
    const row = this.trackedRow();
    if (!row) return;
    this.change(row, { batchNumber: value.batchNumber, productionDate: value.productionDate, expiryDate: value.expiryDate, serials: value.serialNumbers });
  }

  /** Where the item is in this warehouse (the shelves only). */
  protected async peek(row: StepRow): Promise<void> {
    const f = this.flow();
    if (!f || this.peeked() === row.key) {
      this.peeked.set(null);
      return;
    }
    try {
      const stock = await this.api.itemStock(row.itemId, f.warehouseId);
      this.places.set(stock.filter((b) => (b.locationKind === 'Default' || b.locationKind === 'Bin') && b.quantity > 0).slice(0, 8));
      this.peeked.set(row.key);
    } catch (failure) {
      this.notify.error(failure);
    }
  }

  protected async onScan(code: string): Promise<void> {
    if (this.scanning()) return;
    this.scanning.set(true);
    try {
      const scan = await this.api.scanFlow(this.id(), code, this.step());
      const before = this.rows();
      const after = scanRows(before, scan, (row) => this.limit(row));
      if (after === before) {
        this.feedback.set({ tone: 'error', id: ++this.scans, text: this.i18n.t('inventory.flows.alreadyFull', { item: scan.itemCode }) });
        return;
      }
      this.rows.set(after);
      this.touched.set(true);
      const row = after.filter((r) => r.lineId === scan.lineId).find((r) => !scan.batchNumber || r.batchNumber === scan.batchNumber);
      this.feedback.set({ tone: 'success', id: ++this.scans, text: this.i18n.t('inventory.scan.counted', { item: scan.itemCode, quantity: row?.quantity ?? 0, total: row?.waiting ?? 0 }) });
    } catch (failure) {
      this.feedback.set({ tone: 'error', id: ++this.scans, text: this.errors.describe(failure) });
    } finally {
      this.scanning.set(false);
    }
  }

  // ---- Running -------------------------------------------------------------------------------

  protected async run(): Promise<void> {
    const f = this.flow();
    if (!f || this.form.invalid || !this.anything()) {
      this.form.markAllAsTouched();
      return;
    }
    const bad = this.rows().find((r) => this.problem(r) !== null);
    if (bad) {
      this.error.set(this.i18n.t('inventory.flows.incomplete', { item: this.names.itemCode(bad.itemId), problem: this.i18n.t(`inventory.tracking.problems.${this.problem(bad)}`) }));
      return;
    }
    const v = this.form.getRawValue();
    const step = this.step();
    this.running.set(true);
    this.error.set(null);
    try {
      const done = await this.api.runFlowStep(f.id, { step, date: v.date, lines: stepLines(this.rows(), step), close: v.close && step === f.stepList[0], notes: v.notes.trim() || null });
      this.notify.success(done.flowCompleted ? 'inventory.flows.completed' : 'inventory.flows.stepDone', { step: this.i18n.t(`inventory.flows.step.${step}`), number: f.number });
      const next = stepWaits(done.flow, step) ? step : currentStep(done.flow);
      this.show(done.flow, next);
      this.feedback.set(null);
      await this.aside()?.reload();
    } catch (failure) {
      this.error.set(this.errors.describe(failure));
    } finally {
      this.running.set(false);
    }
  }

  protected askCancel(): void {
    this.cancelForm.reset({ reason: '', date: todayIso(), reverse: this.flow()?.status === 'InProgress' });
    this.cancelling.set(true);
  }

  protected async cancel(): Promise<void> {
    const f = this.flow();
    if (!f || this.cancelForm.invalid) {
      this.cancelForm.markAllAsTouched();
      return;
    }
    const v = this.cancelForm.getRawValue();
    this.running.set(true);
    try {
      const cancelled = await this.api.cancelFlow(f.id, v.reason.trim(), v.date, v.reverse);
      this.notify.success('inventory.flows.cancelled', { number: f.number });
      this.cancelling.set(false);
      this.show(cancelled, this.step());
      await this.aside()?.reload();
    } catch (failure) {
      this.notify.error(failure);
    } finally {
      this.running.set(false);
    }
  }

  private async printPickList(): Promise<void> {
    try {
      printBlob((await this.api.pickList(this.id(), this.form.controls.date.value)).blob);
    } catch (failure) {
      this.notify.error(failure);
    }
  }
}
