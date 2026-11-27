import { DestroyRef, Signal, computed, inject, signal } from '@angular/core';
import { ListsApi } from '../../../core/api/api-workspace';
import type { ListDefinitionDto, ListFilter, ListRequest } from '../../../core/api/api-types';
import { ErrorMessages } from '../../../core/errors/error-messages';
import { Notify } from '../../../core/errors/notify.service';
import { I18n } from '../../../core/i18n/i18n.service';
import type { ExportRequest, GridColumn, GridGroup, GridState, SavedFilter, SavedFilterStore, SaveFilterOptions } from '../../../shared/data-grid/data-grid.types';
import { buildListQuery, columnsFromDefinition, listRequestToState } from '../../../shared/data-grid/list-query';
import type { ListSource } from '../../../shared/data-grid/list-source';
import { saveBlob } from '../../../shared/data-grid/saved-filters';

export interface PosListOptions<T> {
  /** Per-field adjustments of the generated columns. */
  columns?: Record<string, Partial<GridColumn<T>>>;
  pageSize?: number;
  /** The first sort (shifts and receipts: the newest first; the server's default is the oldest). */
  sort?: { field: string; desc?: boolean };
  /** Conditions the page adds to every query and export (one shift's receipts, a terminal's shifts). */
  fixed?: Signal<readonly ListFilter[]>;
}

export interface PosList<T> extends ListSource<T> {
  /** Runs the query again from the first page (a changed fixed condition). */
  refilter(): Promise<void>;
}

/** The request of a grid state with the page's conditions and first sort added. Pure. */
export function withFixed(request: ListRequest, fixed: readonly ListFilter[], sort?: { field: string; desc?: boolean }): ListRequest {
  const result: ListRequest = { ...request };
  if (fixed.length) result.filters = [...(request.filters ?? []), ...fixed];
  if (sort && !result.sort?.length) result.sort = [{ field: sort.field, desc: !!sort.desc }];
  return result;
}

/** A condition on an id, an enum or a boolean field. */
export const eq = (field: string, value: unknown): ListFilter => ({ field, op: 'eq', value });
/** A condition on several values of a field. */
export const anyOf = (field: string, values: readonly string[]): ListFilter => ({ field, op: 'in', value: values });

/**
 * A POS list on the shared list engine (P4: `/api/lists/pos.*`): `listSource` with the page's own conditions and a first sort, which the
 * shared source does not take. Search, filters, saved filters, group-by and Excel / PDF are the engine's; the scope (branches, a cashier's
 * own shifts and receipts) is the API's.
 */
export function posList<T extends object>(key: string, options: PosListOptions<T> = {}): PosList<T> {
  const api = inject(ListsApi);
  const i18n = inject(I18n);
  const errors = inject(ErrorMessages);
  const notify = inject(Notify);

  const definition = signal<ListDefinitionDto | null>(null);
  const rows = signal<T[]>([]);
  const total = signal(0);
  const groups = signal<GridGroup[] | null>(null);
  const loading = signal(false);
  const error = signal<string | null>(null);
  const initialState = signal<Partial<GridState> | null>(null);
  let state: Partial<GridState> = { page: 1, pageSize: options.pageSize ?? 25 };
  let sequence = 0;
  let alive = true;
  inject(DestroyRef).onDestroy(() => (alive = false));

  const columns = computed(() => {
    const def = definition();
    return def ? columnsFromDefinition<T>(def, i18n.locale(), options.columns) : [];
  });
  const request = (from: Partial<GridState>) => withFixed(buildListQuery(from, definition()), options.fixed?.() ?? [], options.sort);

  async function query(): Promise<void> {
    if (!definition()) return;
    const id = ++sequence;
    loading.set(true);
    error.set(null);
    try {
      const result = await api.query(key, request(state));
      if (!alive || id !== sequence) return;
      rows.set(result.items as T[]);
      total.set(result.total);
      groups.set(result.groups?.map((g) => ({ key: g.key === null || g.key === undefined ? '' : String(g.key), label: '', count: g.count, sums: g.sums ?? {} })) ?? null);
    } catch (failure) {
      if (alive && id === sequence) error.set(errors.describe(failure));
    } finally {
      if (alive && id === sequence) loading.set(false);
    }
  }

  const exporter = computed(() => {
    if (!definition()?.canExport) return null;
    return async (exported: ExportRequest<T>) => {
      try {
        const body: ListRequest = { ...request({ ...exported.state, page: 1, pageSize: 10000 }), columns: exported.columns.map((c) => c.field) };
        const file = await api.export(key, exported.format, i18n.locale(), body);
        saveBlob(file.blob, file.fileName ?? `${key}.${exported.format}`);
      } catch (failure) {
        notify.error(failure);
      }
    };
  });

  const savedFilters: SavedFilterStore = {
    supportsSharing: true,
    async list(): Promise<SavedFilter[]> {
      const list = await api.savedFilters(key).catch(() => []);
      return list.map((f) => ({ id: f.id, name: f.name, state: listRequestToState(f.query as ListRequest), isShared: f.isShared, isDefault: f.isDefault, isMine: f.isMine }));
    },
    async save(_gridId: string, name: string, saved: Partial<GridState>, flags?: SaveFilterOptions): Promise<SavedFilter> {
      const dto = await api.saveFilter(key, { name, isShared: flags?.isShared ?? false, isDefault: flags?.isDefault ?? false, query: buildListQuery({ ...saved, page: 1 }, definition()) });
      return { id: dto.id, name: dto.name, state: saved, isShared: dto.isShared, isDefault: dto.isDefault, isMine: true };
    },
    async remove(_gridId: string, id: string): Promise<void> {
      await api.removeFilter(id);
    },
  };

  return {
    key,
    definition: definition.asReadonly(),
    columns,
    rows: rows.asReadonly(),
    total: total.asReadonly(),
    groups: groups.asReadonly(),
    loading: loading.asReadonly(),
    error: error.asReadonly(),
    initialState: initialState.asReadonly(),
    savedFilters,
    exporter,
    async load() {
      loading.set(true);
      error.set(null);
      try {
        const [def, filters] = await Promise.all([api.definition(key), api.savedFilters(key).catch(() => [])]);
        if (!alive) return;
        definition.set(def);
        const preferred = filters.find((f) => f.isDefault && f.isMine) ?? filters.find((f) => f.isDefault);
        if (preferred) {
          const restored = listRequestToState(preferred.query as ListRequest);
          state = { ...state, ...restored, page: 1 };
          initialState.set(restored);
        }
        await query();
      } catch (failure) {
        if (alive) {
          error.set(errors.describe(failure));
          loading.set(false);
        }
      }
    },
    onState(next: GridState) {
      state = next;
      void query();
    },
    reload: query,
    refilter() {
      state = { ...state, page: 1 };
      return query();
    },
  };
}
