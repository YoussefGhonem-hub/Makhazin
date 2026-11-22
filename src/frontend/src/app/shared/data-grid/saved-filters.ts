import { Injectable } from '@angular/core';
import { readLocal, writeLocal } from '../../core/storage';
import type { GridState, SavedFilter, SavedFilterStore } from './data-grid.types';


/** Saved filters kept on this device, for lists that are not on the server list engine. */
@Injectable({ providedIn: 'root' })
export class LocalSavedFilters implements SavedFilterStore {
  private key(gridId: string): string {
    return `mk.filters.${gridId}`;
  }

  async list(gridId: string): Promise<SavedFilter[]> {
    try {
      return JSON.parse(readLocal(this.key(gridId)) ?? '[]') as SavedFilter[];
    } catch {
      return [];
    }
  }

  async save(gridId: string, name: string, state: Partial<GridState>): Promise<SavedFilter> {
    const all = await this.list(gridId);
    const filter: SavedFilter = { id: `${Date.now().toString(36)}`, name, state, isMine: true };
    writeLocal(this.key(gridId), JSON.stringify([...all, filter]));
    return filter;
  }

  async remove(gridId: string, id: string): Promise<void> {
    const all = await this.list(gridId);
    writeLocal(this.key(gridId), JSON.stringify(all.filter((f) => f.id !== id)));
  }
}

/** Saves a file the browser received (an export, a template, a PDF). */
export function saveBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const link = Object.assign(document.createElement('a'), { href: url, download: fileName });
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** A CSV file Excel opens (UTF-8 BOM for Arabic), for lists exported on the client. */
export function downloadCsv(filename: string, header: string[], rows: string[][]): void {
  const escape = (value: string) => (/[",\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value);
  const csv = '﻿' + [header, ...rows].map((r) => r.map(escape).join(',')).join('\r\n');
  saveBlob(new Blob([csv], { type: 'text/csv;charset=utf-8' }), filename);
}
