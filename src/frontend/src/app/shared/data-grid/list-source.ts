import { DestroyRef, Signal, computed, inject, signal } from '@angular/core';
import { ListsApi } from '../../core/api/api-workspace';
import type { ListDefinitionDto, ListRequest } from '../../core/api/api-types';
import { ErrorMessages } from '../../core/errors/error-messages';
import { Notify } from '../../core/errors/notify.service';
import { I18n } from '../../core/i18n/i18n.service';
import type { ExportRequest, GridColumn, GridGroup, GridState, SavedFilter, SavedFilterStore, SaveFilterOptions } from './data-grid.types';
import { buildListQuery, columnsFromDefinition, listRequestToState } from './list-query';
import { saveBlob } from './saved-filters';

export interface ListSourceOptions<T> {
  /** Per-field adjustments of the generated columns (phone role, width, a display value, a hidden flag). */
  columns?: Record<string, Partial<GridColumn<T>>>;
  pageSize?: number;
}

/** Everything `<mk-data-grid>` needs for a server list. */
export interface ListSource<T> {
  readonly key: string;
  readonly definition: Signal<ListDefinitionDto | null>;
  readonly columns: Signal<GridColumn<T>[]>;
  readonly rows: Signal<T[]>;
  readonly total: Signal<number>;
  readonly groups: Signal<GridGroup[] | null>;
  readonly loading: Signal<boolean>;
  readonly error: Signal<string | null>;
  /** The default saved filter, applied on the first load. */
  readonly initialState: Signal<Partial<GridState> | null>;
  readonly savedFilters: SavedFilterStore;
  readonly exporter: Signal<((request: ExportRequest<T>) => void) | null>;
  load(): Promise<void>;
  onState(state: GridState): void;
  reload(): Promise<void>;
}

/**
 * Binds a page's grid to the generic list engine (`/api/lists/{key}`): the field definitions become
 * the columns (custom fields included as `cf.<key>`), the grid state becomes the query (filters,
 * search, sort and group-by run in SQL), saved filters live on the server (shared and default ones),
 * and export asks the server for Excel or PDF of exactly what is on screen.
 *
 * ```ts
 * protected readonly list = listSource<CompanyRow>('org.companies', { columns: { code: { mobile: 'meta' } } });
 * ```
 */
export function listSource<T extends object>(key: string, options: ListSourceOptions<T> = {}): ListSource<T> {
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

  async function query(): Promise<void> {
    const def = definition();
    if (!def) return;
    const id = ++sequence;
    loading.set(true);
    error.set(null);
    try {
      const result = await api.query(key, buildListQuery(state, def));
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

  const savedFilters: SavedFilterStore = {
    supportsSharing: true,
    async list(): Promise<SavedFilter[]> {
      const list = await api.savedFilters(key);
      return list.map((f) => ({
        id: f.id,
        name: f.name,
        state: listRequestToState(f.query as ListRequest),
        isShared: f.isShared,
        isDefault: f.isDefault,
        isMine: f.isMine,
      }));
    },
    async save(_gridId: string, name: string, saved: Partial<GridState>, flags?: SaveFilterOptions): Promise<SavedFilter> {
      const query = buildListQuery({ ...saved, page: 1 }, definition());
      const dto = await api.saveFilter(key, { name, isShared: flags?.isShared ?? false, isDefault: flags?.isDefault ?? false, query });
      return { id: dto.id, name: dto.name, state: saved, isShared: dto.isShared, isDefault: dto.isDefault, isMine: true };
    },
    async remove(_gridId: string, id: string): Promise<void> {
      await api.removeFilter(id);
    },
  };

  const exporter = computed(() => {
    if (!definition()?.canExport) return null;
    return async (request: ExportRequest<T>) => {
      try {
        const body: ListRequest = { ...buildListQuery({ ...request.state, page: 1, pageSize: 10000 }, definition()), columns: request.columns.map((c) => c.field) };
        const file = await api.export(key, request.format, i18n.locale(), body);
        saveBlob(file.blob, file.fileName ?? `${key}.${request.format}`);
      } catch (failure) {
        notify.error(failure);
      }
    };
  });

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
  };
}
