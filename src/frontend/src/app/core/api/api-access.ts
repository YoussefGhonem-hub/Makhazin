import { Injectable } from '@angular/core';
import { ApiClient } from './api';
import type {
  AccessReviewDto,
  ApprovalSettingsDto,
  ConflictRuleDto,
  CopyRoleRequest,
  CreateDelegationRequest,
  CreateStaffRequest,
  CreatedStaffDto,
  DelegationDto,
  PlatformStaffDto,
  RegisterDeviceRequest,
  RegisteredDeviceDto,
  RoleDefaultsDto,
  RoleLimitDto,
  SaveConflictRuleRequest,
  SecuritySettingsDto,
  TrustedDeviceDto,
} from './api-access.types';
import type { MemberDto, RoleDto, UserRolesResult } from './api-types';

/**
 * Access and approvals additions of the roles scope (P1–P3, ADR 0012): `/api/access`, `/api/approvals/delegations`, `/api/devices`, role limits.
 * Owned by the access screens: add the module's calls here (never in api.ts). The shared pickers
 * (shared/pickers) use the lookups already here; keep their signatures.
 */
@Injectable({ providedIn: 'root' })
export class AccessApi extends ApiClient {
  // ---- Roles (§1–§6) ------------------------------------------------------------------------
  /** A new custom role starting from this one: its allows, denies, limits and 2FA rule. */
  copyRole(id: string, body: CopyRoleRequest) {
    return this.post<RoleDto>(`/api/roles/${id}/copy`, body);
  }
  /** Replaces every limit of the role (a missing kind is not set by the role; a null amount is unlimited). */
  setRoleLimits(id: string, limits: RoleLimitDto[]) {
    return this.put<RoleDto>(`/api/roles/${id}/limits`, { limits });
  }
  /** Today's default grants of a predefined role (SPEC §4.1 matrix and the modules' extras), to compare with what it holds. */
  roleDefaults(id: string) {
    return this.get<RoleDefaultsDto>(`/api/roles/${id}/defaults`);
  }
  /** Gives a predefined role exactly today's default grants again (drops its denies). */
  resetRoleDefaults(id: string) {
    return this.post<RoleDto>(`/api/roles/${id}/reset-defaults`);
  }

  // ---- A user's roles and device restriction ------------------------------------------------
  addUserRole(userId: string, roleId: string) {
    return this.post<UserRolesResult>(`/api/users/${userId}/roles/${roleId}`);
  }
  removeUserRole(userId: string, roleId: string) {
    return this.delete<UserRolesResult>(`/api/users/${userId}/roles/${roleId}`);
  }
  /** `required` true or false overrides the user's roles; null follows them. */
  setDeviceRestriction(userId: string, required: boolean | null) {
    return this.put<MemberDto>(`/api/users/${userId}/device-restriction`, { required });
  }

  // ---- Segregation of duties (§9) -----------------------------------------------------------
  conflictRules() {
    return this.get<ConflictRuleDto[]>('/api/access/conflict-rules');
  }
  createConflictRule(body: SaveConflictRuleRequest) {
    return this.post<ConflictRuleDto>('/api/access/conflict-rules', body);
  }
  updateConflictRule(id: string, body: SaveConflictRuleRequest) {
    return this.put<ConflictRuleDto>(`/api/access/conflict-rules/${id}`, body);
  }
  deleteConflictRule(id: string) {
    return this.delete(`/api/access/conflict-rules/${id}`);
  }

  // ---- The access review (§10) --------------------------------------------------------------
  review() {
    return this.get<AccessReviewDto>('/api/access/review');
  }
  exportReview(format: 'xlsx' | 'pdf', lang: 'ar' | 'en') {
    return this.download('GET', '/api/access/review/export', undefined, { format, lang });
  }

  // ---- Sessions (§12) -----------------------------------------------------------------------
  securitySettings() {
    return this.get<SecuritySettingsDto>('/api/access/settings');
  }
  saveSecuritySettings(body: SecuritySettingsDto) {
    return this.put<SecuritySettingsDto>('/api/access/settings', body);
  }
  devices() {
    return this.get<TrustedDeviceDto[]>('/api/devices');
  }
  /** The answer carries the device key once. */
  registerDevice(body: RegisterDeviceRequest) {
    return this.post<RegisteredDeviceDto>('/api/devices', body);
  }
  revokeDevice(id: string) {
    return this.post(`/api/devices/${id}/revoke`);
  }

  // ---- Approvals (§8) -----------------------------------------------------------------------
  approvalSettings() {
    return this.get<ApprovalSettingsDto>('/api/approval-settings');
  }
  saveApprovalSettings(body: ApprovalSettingsDto) {
    return this.put<ApprovalSettingsDto>('/api/approval-settings', body);
  }
  /** The current user's delegations (given or received); `all` lists the tenant's (approval rules viewers). */
  delegations(all = false) {
    return this.get<DelegationDto[]>('/api/approvals/delegations', { all: all || null });
  }
  delegate(body: CreateDelegationRequest) {
    return this.post<DelegationDto>('/api/approvals/delegations', body);
  }
  revokeDelegation(id: string) {
    return this.post(`/api/approvals/delegations/${id}/revoke`);
  }

  // ---- The platform team (§13) --------------------------------------------------------------
  staff() {
    return this.get<PlatformStaffDto[]>('/api/platform/staff');
  }
  /** The answer carries a one-time password; two-factor sign-in is set up on the first sign-in. */
  createStaff(body: CreateStaffRequest) {
    return this.post<CreatedStaffDto>('/api/platform/staff', body);
  }
  /** Replaces the account's platform roles and signs it out everywhere. */
  setStaffRoles(id: string, roles: string[]) {
    return this.put<PlatformStaffDto>(`/api/platform/staff/${id}/roles`, { roles });
  }
}
