import { Signal, computed, effect, untracked } from '@angular/core';
import type { GridState } from '../../shared/data-grid/data-grid.types';
import { ListSource, ListSourceOptions, listSource } from '../../shared/data-grid/list-source';

/**
 * A server list that always filters by `fixed` (customers only, one partner's items, cheques in the
 * safe) under the user's own filters, saved filters and search; the export carries them too. A change
 * of `fixed` (a tab, a link) goes back to the first page. Call in an injection context.
 */
export function scopedListSource<T extends object>(key: string, fixed: Signal<Record<string, string>>, options: ListSourceOptions<T> = {}): ListSource<T> {
  const inner = listSource<T>(key, options);
  let state: GridState = { search: '', filters: {}, sortField: null, sortOrder: 1, groupBy: null, page: 1, pageSize: options.pageSize ?? 25 };
  let loaded = false;
  const scoped = (s: GridState): GridState => ({ ...s, filters: { ...s.filters, ...untracked(fixed) } });

  effect(() => {
    fixed();
    untracked(() => {
      if (!loaded) return;
      state = { ...state, page: 1 };
      inner.onState(scoped(state));
    });
  });

  return {
    ...inner,
    exporter: computed(() => {
      const run = inner.exporter();
      return run ? (request) => run({ ...request, state: scoped(request.state) }) : null;
    }),
    async load() {
      inner.onState(scoped(state));
      await inner.load();
      loaded = true;
      // The user's default saved filter replaced the state: put the fixed part back under it.
      const preferred = inner.initialState();
      if (preferred) {
        state = { ...state, ...preferred, page: 1 };
        inner.onState(scoped(state));
      }
    },
    onState(next: GridState) {
      state = next;
      inner.onState(scoped(next));
    },
  };
}
