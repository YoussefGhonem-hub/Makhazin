import { Injectable, computed, inject, signal } from '@angular/core';
import { PosApi } from '../../../core/api/api-pos';
import type { CashReasonDto, PosDeviceDto, TerminalDto } from '../../../core/api/api-pos.types';
import { I18n } from '../../../core/i18n/i18n.service';
import { BranchContext } from '../../../core/session/branch-context.service';
import { SessionService } from '../../../core/session/session.service';
import { Lookups } from '../../../shared/lookups/lookups';
import { POS_MODULE } from '../pos.access';

/**
 * The names the POS screens show for the ids the lists answer: terminals and their devices (`pos.terminals` View), the cash reasons
 * (`pos.setup` View), the cashiers (the tenant's members, any member may look them up) and the branches of the session. A list the user may
 * not read leaves its ids unnamed (a dash), never an error. The cache follows the tenant.
 */
@Injectable({ providedIn: 'root' })
export class PosNames {
  private readonly api = inject(PosApi);
  private readonly lookups = inject(Lookups);
  private readonly session = inject(SessionService);
  private readonly branchContext = inject(BranchContext);
  private readonly i18n = inject(I18n);

  private readonly terminalList = signal<readonly TerminalDto[]>([]);
  private readonly reasonList = signal<readonly CashReasonDto[]>([]);
  private readonly users = signal<ReadonlyMap<string, string>>(new Map());
  private tenant: string | null = null;
  private terminalsLoading: Promise<readonly TerminalDto[]> | null = null;
  private reasonsLoading: Promise<readonly CashReasonDto[]> | null = null;

  readonly terminals = this.terminalList.asReadonly();
  readonly reasons = this.reasonList.asReadonly();
  private readonly deviceMap = computed(() => new Map(this.terminalList().flatMap((t) => t.devices.map((d) => [d.id, d] as const))));

  /** The terminals of the user's branches with their devices (read again when `fresh`). */
  loadTerminals(fresh = false): Promise<readonly TerminalDto[]> {
    this.followTenant();
    if (!this.session.can('pos.terminals.view', POS_MODULE)) return Promise.resolve([]);
    if (!fresh && this.terminalsLoading) return this.terminalsLoading;
    this.terminalsLoading = this.api
      .terminals()
      .then((list) => {
        this.terminalList.set(list);
        return list;
      })
      .catch(() => {
        this.terminalsLoading = null;
        return [] as TerminalDto[];
      });
    return this.terminalsLoading;
  }

  /** Reads the terminals again and keeps them; unlike `loadTerminals`, a failure is thrown (the home shows it with Retry). */
  async refreshTerminals(): Promise<readonly TerminalDto[]> {
    this.followTenant();
    const list = await this.api.terminals();
    this.terminalList.set(list);
    this.terminalsLoading = Promise.resolve(list);
    return list;
  }

  loadReasons(fresh = false): Promise<readonly CashReasonDto[]> {
    this.followTenant();
    if (!this.session.can('pos.setup.view', POS_MODULE)) return Promise.resolve([]);
    if (!fresh && this.reasonsLoading) return this.reasonsLoading;
    this.reasonsLoading = this.api
      .cashReasons()
      .then((list) => {
        this.reasonList.set(list);
        return list;
      })
      .catch(() => {
        this.reasonsLoading = null;
        return [] as CashReasonDto[];
      });
    return this.reasonsLoading;
  }

  /** Looks up the members not known yet (cashiers, who registered a device, who closed a shift). */
  async loadUsers(ids: Iterable<string | null | undefined>): Promise<void> {
    this.followTenant();
    const known = this.users();
    const missing = [...new Set([...ids].filter((id): id is string => !!id && !known.has(id)))];
    if (!missing.length) return;
    const found = await Promise.all(missing.map(async (id) => [id, (await this.lookups.user(id).catch(() => null))?.displayName ?? ''] as const));
    this.users.update((map) => new Map([...map, ...found]));
  }

  /** Remembers a name an answer already carried (the shift report's cashier). */
  rememberUser(id: string, name: string): void {
    if (name) this.users.update((map) => new Map(map).set(id, name));
  }

  terminal(id: string | null | undefined): TerminalDto | null {
    return id ? (this.terminalList().find((t) => t.id === id) ?? null) : null;
  }

  terminalName(id: string | null | undefined): string {
    const t = this.terminal(id);
    return t ? `${t.code} · ${this.i18n.name(t)}` : '';
  }

  device(id: string | null | undefined): PosDeviceDto | null {
    return id ? (this.deviceMap().get(id) ?? null) : null;
  }

  deviceName(id: string | null | undefined): string {
    const d = this.device(id);
    return d ? `${d.code} · ${d.name}` : '';
  }

  userName(id: string | null | undefined): string {
    return id ? (this.users().get(id) ?? '') : '';
  }

  reasonName(id: string | null | undefined): string {
    const r = id ? this.reasonList().find((x) => x.id === id) : null;
    return r ? `${r.code} · ${this.i18n.name(r)}` : '';
  }

  branchName(id: string | null | undefined): string {
    const b = id ? this.branchContext.branches().find((x) => x.id === id) : null;
    return b ? this.i18n.name(b) : '';
  }

  private followTenant(): void {
    const tenant = this.session.tenant()?.id ?? null;
    if (tenant === this.tenant) return;
    this.tenant = tenant;
    this.terminalList.set([]);
    this.reasonList.set([]);
    this.users.set(new Map());
    this.terminalsLoading = null;
    this.reasonsLoading = null;
  }
}
