import type { PaperSize, PrintLanguage, PrintTemplateOptions } from '../../../core/api/api-types';

export interface PrintFieldInfo {
  key: string;
  ar: string;
  en: string;
  numeric?: boolean;
}

/** What a document type's print model offers (the server's IPrintModelProvider for that type). */
export interface PrintCatalog {
  titleAr: string;
  titleEn: string;
  header: PrintFieldInfo[];
  columns: PrintFieldInfo[];
  /** The list engine key whose rows can be printed to preview a template. */
  listKey: string | null;
}

/** Keys and labels as in Samples/Application/SamplesWorkspace.cs (SampleRequestPrint). */
export const PRINT_CATALOGS: Record<string, PrintCatalog> = {
  'samples.request': {
    titleAr: 'طلب تجريبي',
    titleEn: 'Sample request',
    header: [
      { key: 'partner', ar: 'الطرف', en: 'Partner' },
      { key: 'reference', ar: 'المرجع', en: 'Reference' },
    ],
    columns: [
      { key: 'line', ar: '#', en: '#', numeric: true },
      { key: 'description', ar: 'البيان', en: 'Description' },
      { key: 'quantity', ar: 'الكمية', en: 'Qty', numeric: true },
      { key: 'price', ar: 'السعر', en: 'Price', numeric: true },
      { key: 'discount', ar: 'الخصم %', en: 'Disc. %', numeric: true },
      { key: 'total', ar: 'الإجمالي', en: 'Total', numeric: true },
    ],
    listKey: 'samples.requests',
  },
};

export const PAPERS: readonly PaperSize[] = ['A4', 'A5', 'Thermal80'];
export const LANGUAGES: readonly PrintLanguage[] = ['Arabic', 'English', 'Bilingual'];

/** The server's defaults (Workspace/Domain/WorkspaceEntities.cs PrintTemplateOptions). */
export function defaultOptions(): Required<PrintTemplateOptions> {
  return {
    showLogo: true,
    showCompanyDetails: true,
    showBranch: true,
    headerFields: [],
    columns: [],
    showTotals: true,
    showAmountInWords: true,
    showCustomFields: true,
    showNotes: true,
    footerAr: null,
    footerEn: null,
  };
}

/**
 * The fields to print, in order: an empty list on the server means "all, in the model's order";
 * the designer works with the explicit list and saves an empty list when it is the full default.
 */
export function chosenKeys(saved: readonly string[] | undefined, all: readonly PrintFieldInfo[]): string[] {
  const keys = all.map((f) => f.key);
  if (!saved || saved.length === 0) return keys;
  return saved.filter((k) => keys.includes(k));
}

export function toSavedKeys(chosen: readonly string[], all: readonly PrintFieldInfo[]): string[] {
  const keys = all.map((f) => f.key);
  return chosen.length === keys.length && chosen.every((k, i) => k === keys[i]) ? [] : [...chosen];
}
