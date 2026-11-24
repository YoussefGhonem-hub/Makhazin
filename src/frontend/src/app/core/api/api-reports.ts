import { Injectable } from '@angular/core';
import { ApiClient } from './api';

export type ReportParams = Record<string, string | number | boolean | null | undefined>;
export type ReportFileFormat = 'xlsx' | 'pdf';

/**
 * Any module's computed report (P5–P13): `GET /api/<module>/reports/<report>?…` answers the data, and
 * `GET …/export?format=xlsx|pdf&lang=ar|en&…` the same report as a file (same filters; sensitive
 * columns dropped for users without the permission). Used by `<mk-report-page>`.
 */
@Injectable({ providedIn: 'root' })
export class ReportsApi extends ApiClient {
  report<T>(url: string, params: ReportParams = {}) {
    return this.get<T>(url, params);
  }

  export(url: string, format: ReportFileFormat, lang: string, params: ReportParams = {}) {
    return this.download('GET', `${url}/export`, undefined, { ...params, format, lang });
  }
}
