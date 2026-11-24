import { ChangeDetectionStrategy, Component, OnInit, computed, inject, input, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { ImportsApi } from '../../core/api/api-workspace';
import { ApiError } from '../../core/api/api-error';
import type { components } from '../../core/api/schema';
import { ErrorMessages } from '../../core/errors/error-messages';
import { I18n } from '../../core/i18n/i18n.service';
import { LayoutService } from '../../core/theme/layout.service';
import { DigitsPipe, NamePipe, NumberPipe, TranslatePipe } from '../../core/i18n/pipes';
import { DataGrid } from '../../shared/data-grid/data-grid';
import type { GridColumn } from '../../shared/data-grid/data-grid.types';
import { saveBlob } from '../../shared/data-grid/saved-filters';
import { MkButton } from '../../shared/ui/button';
import { MkFileDrop, RejectedFile } from '../../shared/ui/file-drop';
import { Icon } from '../../shared/ui/icon/icon';
import type { SelectOption } from '../../shared/ui/options';
import { Page } from '../../shared/ui/page';
import { MkSelect } from '../../shared/ui/select';
import { SkeletonList } from '../../shared/ui/skeleton';
import { MkProgressBar } from '../../shared/ui/spinner';
import { Step, MkStepper } from '../../shared/ui/stepper';

type ImportDefinitionDto = components['schemas']['ImportDefinitionDto'];
type ImportColumn = components['schemas']['ImportColumn'];
type ImportJobDto = components['schemas']['ImportJobDto'];
type ImportValidationDto = components['schemas']['ImportValidationDto'];

export type WizardStep = 'upload' | 'map' | 'validate' | 'done';

/** One problem of the check, ready for the table. */
interface RowProblem {
  id: string;
  rowNumber: number;
  column: string;
  message: string;
}

/** Excel files only (the API reads .xlsx); 10 MB like the API. */
export const IMPORT_ACCEPT = '.xlsx';
export const IMPORT_MAX_BYTES = 10 * 1024 * 1024;
const PREVIEW_ROWS = 20;

/**
 * The import wizard (P4): upload an Excel file → match its columns to ours (suggested from the
 * headers) → check every row (problems by row and column, a preview of the first 20 rows, the
 * problems as an Excel file) → import. A file with problems is not imported; fix it and upload
 * it again. The job id is kept in the address, so a reload comes back to the same import.
 */
@Component({
  selector: 'mk-import-wizard-page',
  imports: [RouterLink, TranslatePipe, NamePipe, NumberPipe, DigitsPipe, Page, MkStepper, MkFileDrop, MkSelect, MkButton, Icon, DataGrid, SkeletonList, MkProgressBar],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './import-wizard.page.html',
  styleUrl: './import-wizard.page.scss',
})
export class ImportWizardPage implements OnInit {
  private readonly api = inject(ImportsApi);
  private readonly i18n = inject(I18n);
  private readonly errors = inject(ErrorMessages);
  private readonly router = inject(Router);
  /** Problem rows open nothing, but on phones a non-clickable card is drawn faded (shared grid). */
  protected readonly layout = inject(LayoutService);

  /** Route parameter: the import definition. */
  readonly key = input.required<string>();
  /** Query parameter: an import already started. */
  readonly job = input<string | null>(null);

  protected readonly definition = signal<ImportDefinitionDto | null>(null);
  protected readonly loadError = signal<string | null>(null);
  protected readonly current = signal<ImportJobDto | null>(null);
  protected readonly validation = signal<ImportValidationDto | null>(null);
  protected readonly step = signal<WizardStep>('upload');
  protected readonly mapping = signal<Record<string, string | null>>({});
  protected readonly busy = signal(false);
  protected readonly problem = signal<string | null>(null);
  protected readonly showMissing = signal(false);

  protected readonly accept = IMPORT_ACCEPT;
  protected readonly maxBytes = IMPORT_MAX_BYTES;

  protected readonly steps = computed<Step[]>(() => {
    const order: WizardStep[] = ['upload', 'map', 'validate', 'done'];
    const at = order.indexOf(this.step());
    const errorRows = this.validation()?.job.errorRows ?? 0;
    return order.map((key, i) => ({
      key,
      label: this.i18n.t(`imports.steps.${key}`),
      done: i < at,
      error: key === 'validate' && errorRows > 0,
    }));
  });

  protected readonly columns = computed(() => this.definition()?.columns ?? []);

  protected readonly headerOptions = computed<SelectOption<string | null>[]>(() => [
    { value: null, label: this.i18n.t('imports.skipColumn') },
    ...(this.current()?.headers ?? []).map((h) => ({ value: h, label: h })),
  ]);

  /** Required columns with no header chosen (COLUMN_NOT_MAPPED before asking the server). */
  protected readonly missing = computed(() => this.columns().filter((c) => c.required && !this.mapping()[c.key]));

  protected readonly problems = computed<RowProblem[]>(() =>
    (this.validation()?.errors ?? []).map((e, i) => ({
      id: String(i),
      rowNumber: e.rowNumber,
      column: e.column ? this.columnLabel(e.column) : this.i18n.t('imports.wholeRow'),
      message: this.codeMessage(e.code),
    })),
  );

  protected readonly problemColumns = computed<GridColumn<RowProblem>[]>(() => [
    { field: 'rowNumber', headerKey: 'imports.row', type: 'number', width: '100px', mobile: 'title' },
    { field: 'column', headerKey: 'imports.column', groupable: true, filter: 'text', mobile: 'subtitle' },
    { field: 'message', headerKey: 'imports.problem', filter: 'text', mobile: 'meta' },
  ]);

  /** Cells with a problem, as "row:column" (to mark them in the preview). */
  private readonly badCells = computed(() => new Set((this.validation()?.errors ?? []).map((e) => `${e.rowNumber}:${e.column ?? '*'}`)));

  protected readonly preview = computed(() => (this.validation()?.preview ?? []).slice(0, PREVIEW_ROWS));
  protected readonly validRows = computed(() => {
    const job = this.validation()?.job;
    return job ? Math.max(0, job.totalRows - job.errorRows) : 0;
  });

  async ngOnInit(): Promise<void> {
    try {
      const definitions = await this.api.definitions();
      const definition = definitions.find((d) => d.key === this.key());
      if (!definition) {
        this.loadError.set(this.i18n.t('errors.IMPORT_NOT_FOUND'));
        return;
      }
      this.definition.set(definition);
      const jobId = this.job();
      if (jobId) await this.resume(jobId);
    } catch (error) {
      this.loadError.set(this.errors.describe(error));
    }
  }

  protected columnLabel(key: string): string {
    const column = this.columns().find((c) => c.key === key);
    return column ? this.label(column) : key;
  }

  protected label(column: ImportColumn): string {
    return this.i18n.locale() === 'ar' ? column.labelAr : column.labelEn;
  }

  /** Row problems in plain words: import wording first, then the general field messages. */
  protected codeMessage(code: string): string {
    const key = this.i18n.find(`imports.codes.${code}`);
    return key ? this.i18n.t(key) : this.errors.field(code);
  }

  protected isBad(rowIndex: number, column: string): boolean {
    const rowNumber = rowIndex + 2; // the header is row 1
    return this.badCells().has(`${rowNumber}:${column}`) || this.badCells().has(`${rowNumber}:*`);
  }

  protected cell(row: Record<string, string | null>, key: string): string {
    return row[key] ?? '';
  }

  // ---- Steps ----------------------------------------------------------------------------------

  private async resume(id: string): Promise<void> {
    this.busy.set(true);
    try {
      const job = await this.api.job(id);
      this.useJob(job);
      if (job.status === 'Completed') this.step.set('done');
      else this.step.set('map');
    } catch (error) {
      this.problem.set(this.errors.describe(error));
      this.step.set('upload');
    } finally {
      this.busy.set(false);
    }
  }

  private useJob(job: ImportJobDto): void {
    this.current.set(job);
    const mapping: Record<string, string | null> = {};
    for (const column of this.columns()) mapping[column.key] = job.mapping[column.key] ?? null;
    this.mapping.set(mapping);
  }

  protected rejected(files: RejectedFile[]): void {
    const reason = files[0]?.reason;
    this.problem.set(this.i18n.t(reason === 'size' ? 'imports.tooBig' : 'imports.wrongType'));
  }

  protected async upload(files: File[]): Promise<void> {
    const file = files[0];
    if (!file) return;
    this.problem.set(null);
    this.busy.set(true);
    try {
      const job = await this.api.uploadFile(this.key(), file);
      this.validation.set(null);
      this.useJob(job);
      this.step.set('map');
      void this.router.navigate([], { queryParams: { job: job.id }, replaceUrl: true });
    } catch (error) {
      this.problem.set(this.errors.describe(error));
    } finally {
      this.busy.set(false);
    }
  }

  protected setColumn(key: string, header: string | null): void {
    this.mapping.update((m) => ({ ...m, [key]: header }));
  }

  /** Saves the mapping and checks every row. */
  protected async check(): Promise<void> {
    const job = this.current();
    if (!job) return;
    if (this.missing().length) {
      this.showMissing.set(true);
      this.problem.set(this.i18n.t('errors.COLUMN_NOT_MAPPED'));
      return;
    }
    this.problem.set(null);
    this.busy.set(true);
    try {
      const mapping = Object.fromEntries(Object.entries(this.mapping()).filter((e): e is [string, string] => !!e[1]));
      await this.api.setMapping(job.id, mapping);
      const validation = await this.api.validate(job.id);
      this.validation.set(validation);
      this.current.set(validation.job);
      this.step.set('validate');
    } catch (error) {
      this.problem.set(this.errors.describe(error));
    } finally {
      this.busy.set(false);
    }
  }

  protected async commit(): Promise<void> {
    const job = this.current();
    if (!job) return;
    this.problem.set(null);
    this.busy.set(true);
    try {
      const done = await this.api.commit(job.id);
      this.current.set(done);
      this.step.set('done');
    } catch (error) {
      if (error instanceof ApiError && error.code === 'IMPORT_HAS_ERRORS') {
        this.problem.set(this.i18n.t('imports.commitRefused', { count: Number(error.details['errorRows'] ?? job.errorRows) }));
      } else if (error instanceof ApiError && error.code === 'IMPORT_ALREADY_DONE') {
        await this.resume(job.id);
        this.problem.set(this.i18n.t('errors.IMPORT_ALREADY_DONE'));
      } else {
        this.problem.set(this.errors.describe(error));
      }
    } finally {
      this.busy.set(false);
    }
  }

  protected async errorReport(): Promise<void> {
    const job = this.current();
    if (!job) return;
    try {
      const file = await this.api.errorReport(job.id, this.i18n.locale());
      saveBlob(file.blob, file.fileName ?? 'import-errors.xlsx');
    } catch (error) {
      this.problem.set(this.errors.describe(error));
    }
  }

  protected back(step: WizardStep): void {
    this.problem.set(null);
    this.step.set(step);
  }

  /** Starts over with another file. */
  protected restart(): void {
    this.problem.set(null);
    this.current.set(null);
    this.validation.set(null);
    this.showMissing.set(false);
    this.step.set('upload');
    void this.router.navigate([], { queryParams: {}, replaceUrl: true });
  }

  protected goTo(step: string): void {
    if (step === 'upload') this.restart();
    else if (step === 'map' && this.current()) this.back('map');
  }
}
