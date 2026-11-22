/** One changed field of an audit entry (BuildingBlocks/Data/AuditingInterceptor.cs ChangesOf). */
export interface FieldChange {
  field: string;
  before: string | null;
  after: string | null;
  kind: 'set' | 'cleared' | 'changed' | 'same';
}

/** Bookkeeping columns every change carries; shown last. */
const BOOKKEEPING = new Set(['CreatedAt', 'CreatedBy', 'UpdatedAt', 'UpdatedBy', 'RowVersion', 'DeletedAt', 'DeletedBy']);

function text(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return JSON.stringify(value);
}

/**
 * The `changes` JSON of an audit entry (`{"Field": {"old": …, "new": …}}`) as a list: what each
 * field was and became, business fields first, then the bookkeeping ones, each group by name.
 * Anything that is not that shape comes back as one "changes" row with the raw text.
 */
export function parseChanges(changes: string | null | undefined): FieldChange[] {
  if (!changes) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(changes);
  } catch {
    return [{ field: 'changes', before: null, after: changes, kind: 'set' }];
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return [{ field: 'changes', before: null, after: changes, kind: 'set' }];
  }
  const rows: FieldChange[] = [];
  for (const [field, raw] of Object.entries(parsed as Record<string, unknown>)) {
    const pair = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : { new: raw };
    const before = text(pair['old']);
    const after = text(pair['new']);
    const kind: FieldChange['kind'] = before === after ? 'same' : before === null ? 'set' : after === null ? 'cleared' : 'changed';
    rows.push({ field, before, after, kind });
  }
  return rows.sort((a, b) => Number(BOOKKEEPING.has(a.field)) - Number(BOOKKEEPING.has(b.field)) || a.field.localeCompare(b.field));
}

/** "CompanyId" → "Company id" (field names read as words). */
export function fieldLabel(field: string): string {
  const words = field.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/_/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1).toLowerCase();
}
