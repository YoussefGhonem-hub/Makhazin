import { HttpClient, HttpContext, HttpParams } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { firstValueFrom, Observable } from 'rxjs';
import { catchError } from 'rxjs/operators';
import { ApiError } from './api-error';
import { ANONYMOUS, SKIP_REFRESH } from './http-context';
import type {
  AcceptInvitationRequest,
  AuthTokens,
  BranchDto,
  CompanyDto,
  GrantSupportRequest,
  InvitationDto,
  InviteRequest,
  LoginRequest,
  LoginResult,
  MeDto,
  MemberDto,
  UserRolesResult,
  ModuleDto,
  PagedTenants,
  PermissionCatalogDto,
  PlanDto,
  PublicInvitationDto,
  PublicPlanDto,
  RoleDto,
  SaveBranchRequest,
  SaveCompanyRequest,
  SavePlanRequest,
  SaveRoleRequest,
  ScopeDto,
  SessionDto,
  SignupRequest,
  SignupResult,
  SlugAvailability,
  SubscriptionDto,
  SupportGrantDto,
  TenantDetailDto,
  TenantStatus,
  TwoFactorEnabled,
  TwoFactorSetup,
  UpdatePreferencesRequest,
  UpdateProfileRequest,
  UpdateSubscriptionRequest,
  UserLookup,
  VerifyTwoFactorRequest,
} from './api-types';

/** Base for the typed API clients: every call returns a promise and fails with an {@link ApiError}. */
export abstract class ApiClient {
  protected readonly http = inject(HttpClient);

  protected run<T>(request: Observable<T>): Promise<T> {
    return firstValueFrom(
      request.pipe(
        catchError((error: unknown) => {
          throw ApiError.from(error);
        }),
      ),
    );
  }

  protected get<T>(url: string, params?: Record<string, string | number | boolean | null | undefined>, context?: HttpContext): Promise<T> {
    return this.run(this.http.get<T>(url, { params: toParams(params), context }));
  }

  protected post<T = void>(url: string, body: unknown = {}, context?: HttpContext): Promise<T> {
    return this.run(this.http.post<T>(url, body, { context }));
  }

  protected put<T = void>(url: string, body: unknown, context?: HttpContext): Promise<T> {
    return this.run(this.http.put<T>(url, body, { context }));
  }

  protected delete<T = void>(url: string): Promise<T> {
    return this.run(this.http.delete<T>(url));
  }

  /** A file the API returns (PDF, Excel), with the name from Content-Disposition when given. */
  protected async download(method: 'GET' | 'POST', url: string, body?: unknown, params?: Record<string, string | number | boolean | null | undefined>, context?: HttpContext): Promise<{ blob: Blob; fileName: string | null }> {
    const response = await this.run(
      this.http.request(method, url, { body, params: toParams(params), responseType: 'blob', observe: 'response', context }),
    );
    const disposition = response.headers.get('Content-Disposition') ?? '';
    const match = /filename\*=UTF-8''([^;]+)|filename="?([^";]+)"?/i.exec(disposition);
    const fileName = match ? decodeURIComponent(match[1] ?? match[2]) : null;
    return { blob: response.body ?? new Blob(), fileName };
  }

  protected upload<T>(url: string, file: File, field = 'file'): Promise<T> {
    const form = new FormData();
    form.append(field, file, file.name);
    return this.run(this.http.post<T>(url, form));
  }
}

export function toParams(values?: Record<string, string | number | boolean | null | undefined>): HttpParams | undefined {
  if (!values) {
    return undefined;
  }
  let params = new HttpParams();
  for (const [key, value] of Object.entries(values)) {
    if (value !== null && value !== undefined && value !== '') {
      params = params.set(key, String(value));
    }
  }
  return params;
}

const anonymous = () => new HttpContext().set(ANONYMOUS, true);

/** Sign-in, 2FA, tokens, passwords and sessions (`/api/auth`). */
@Injectable({ providedIn: 'root' })
export class AuthApi extends ApiClient {
  login(body: LoginRequest) {
    return this.post<LoginResult>('/api/auth/login', body, anonymous());
  }
  verifyTwoFactor(body: VerifyTwoFactorRequest) {
    return this.post<LoginResult>('/api/auth/2fa/verify', body, anonymous());
  }
  sendEmailCode(challenge: string) {
    return this.post('/api/auth/2fa/email-code', { challenge }, anonymous());
  }
  /** With a challenge during sign-in; without one for the signed-in user. */
  beginSetup(challenge?: string | null) {
    return this.post<TwoFactorSetup>('/api/auth/2fa/setup', { challenge: challenge ?? null }, challenge ? anonymous() : undefined);
  }
  confirmSetup(code: string, challenge?: string | null) {
    return this.post<TwoFactorEnabled>('/api/auth/2fa/setup/confirm', { code, challenge: challenge ?? null }, challenge ? anonymous() : undefined);
  }
  disableTwoFactor(password: string) {
    return this.post('/api/auth/2fa/disable', { password });
  }
  refresh(refreshToken: string) {
    return this.post<AuthTokens>('/api/auth/refresh', { refreshToken }, new HttpContext().set(ANONYMOUS, true).set(SKIP_REFRESH, true));
  }
  logout() {
    return this.post('/api/auth/logout', {}, new HttpContext().set(SKIP_REFRESH, true));
  }
  logoutAll() {
    return this.post('/api/auth/logout-all');
  }
  switchTenant(tenantId: string | null) {
    return this.post<AuthTokens>('/api/auth/switch-tenant', { tenantId });
  }
  forgotPassword(email: string) {
    return this.post('/api/auth/password/forgot', { email }, anonymous());
  }
  resetPassword(email: string, token: string, newPassword: string) {
    return this.post('/api/auth/password/reset', { email, token, newPassword }, anonymous());
  }
  changePassword(currentPassword: string, newPassword: string) {
    return this.post('/api/auth/password/change', { currentPassword, newPassword });
  }
  sessions() {
    return this.get<SessionDto[]>('/api/auth/sessions');
  }
  revokeSession(id: string) {
    return this.delete(`/api/auth/sessions/${id}`);
  }
}

/** The signed-in user (`/api/me`). */
@Injectable({ providedIn: 'root' })
export class MeApi extends ApiClient {
  me() {
    return this.get<MeDto>('/api/me');
  }
  updateProfile(body: UpdateProfileRequest) {
    return this.put('/api/me/profile', body);
  }
  updatePreferences(body: UpdatePreferencesRequest) {
    return this.put('/api/me/preferences', body);
  }
}

@Injectable({ providedIn: 'root' })
export class UsersApi extends ApiClient {
  list() {
    return this.get<MemberDto[]>('/api/users');
  }
  lookup(q?: string) {
    return this.get<UserLookup[]>('/api/users/lookup', { q });
  }
  member(id: string) {
    return this.get<MemberDto>(`/api/users/${id}`);
  }
  setRoles(id: string, roleIds: string[]) {
    return this.put<UserRolesResult>(`/api/users/${id}/roles`, { roleIds });
  }
  setScope(id: string, scope: ScopeDto) {
    return this.put(`/api/users/${id}/scope`, scope);
  }
  disable(id: string) {
    return this.post(`/api/users/${id}/disable`);
  }
  enable(id: string) {
    return this.post(`/api/users/${id}/enable`);
  }
  invitations() {
    return this.get<InvitationDto[]>('/api/users/invitations');
  }
  invite(body: InviteRequest) {
    return this.post<InvitationDto>('/api/users/invitations', body);
  }
  resendInvitation(id: string) {
    return this.post(`/api/users/invitations/${id}/resend`);
  }
  revokeInvitation(id: string) {
    return this.delete(`/api/users/invitations/${id}`);
  }
}

/** The public side of an invitation link. */
@Injectable({ providedIn: 'root' })
export class InvitationsApi extends ApiClient {
  invitation(token: string) {
    return this.get<PublicInvitationDto>(`/api/invitations/${encodeURIComponent(token)}`, undefined, anonymous());
  }
  accept(token: string, body: AcceptInvitationRequest) {
    return this.post(`/api/invitations/${encodeURIComponent(token)}/accept`, body, anonymous());
  }
}

@Injectable({ providedIn: 'root' })
export class RolesApi extends ApiClient {
  catalog() {
    return this.get<PermissionCatalogDto>('/api/permissions/catalog');
  }
  list() {
    return this.get<RoleDto[]>('/api/roles');
  }
  role(id: string) {
    return this.get<RoleDto>(`/api/roles/${id}`);
  }
  create(body: SaveRoleRequest) {
    return this.post<RoleDto>('/api/roles', body);
  }
  update(id: string, body: SaveRoleRequest) {
    return this.put<RoleDto>(`/api/roles/${id}`, body);
  }
  remove(id: string) {
    return this.delete(`/api/roles/${id}`);
  }
}

@Injectable({ providedIn: 'root' })
export class OrganizationApi extends ApiClient {
  companies() {
    return this.get<CompanyDto[]>('/api/companies');
  }
  company(id: string) {
    return this.get<CompanyDto>(`/api/companies/${id}`);
  }
  createCompany(body: SaveCompanyRequest) {
    return this.post<CompanyDto>('/api/companies', body);
  }
  updateCompany(id: string, body: SaveCompanyRequest) {
    return this.put<CompanyDto>(`/api/companies/${id}`, body);
  }
  deleteCompany(id: string) {
    return this.delete(`/api/companies/${id}`);
  }
  uploadLogo(id: string, file: File) {
    const form = new FormData();
    form.append('file', file, file.name);
    return this.put(`/api/companies/${id}/logo`, form);
  }
  logo(id: string): Promise<Blob> {
    return this.run(this.http.get(`/api/companies/${id}/logo`, { responseType: 'blob' }));
  }
  branches(companyId?: string | null) {
    return this.get<BranchDto[]>('/api/branches', { companyId });
  }
  branch(id: string) {
    return this.get<BranchDto>(`/api/branches/${id}`);
  }
  createBranch(body: SaveBranchRequest) {
    return this.post<BranchDto>('/api/branches', body);
  }
  updateBranch(id: string, body: SaveBranchRequest) {
    return this.put<BranchDto>(`/api/branches/${id}`, body);
  }
  deleteBranch(id: string) {
    return this.delete(`/api/branches/${id}`);
  }
}

@Injectable({ providedIn: 'root' })
export class SignupApi extends ApiClient {
  plans() {
    return this.get<PublicPlanDto[]>('/api/signup/plans', undefined, anonymous());
  }
  slugAvailable(slug: string) {
    return this.get<SlugAvailability>('/api/signup/slug-available', { slug }, anonymous());
  }
  signup(body: SignupRequest) {
    return this.post<SignupResult>('/api/signup', body, anonymous());
  }
}

@Injectable({ providedIn: 'root' })
export class SubscriptionApi extends ApiClient {
  subscription() {
    return this.get<SubscriptionDto>('/api/subscription');
  }
  supportGrants() {
    return this.get<SupportGrantDto[]>('/api/subscription/support-access');
  }
  grantSupport(body: GrantSupportRequest) {
    return this.post<SupportGrantDto>('/api/subscription/support-access', body);
  }
  revokeSupport(id: string) {
    return this.delete(`/api/subscription/support-access/${id}`);
  }
}

export interface TenantQuery {
  q?: string;
  status?: TenantStatus | null;
  page?: number;
  pageSize?: number;
}

/** The platform admin console (`/api/platform`). */
@Injectable({ providedIn: 'root' })
export class PlatformApi extends ApiClient {
  tenants(query: TenantQuery) {
    return this.get<PagedTenants>('/api/platform/tenants', { ...query });
  }
  tenant(id: string) {
    return this.get<TenantDetailDto>(`/api/platform/tenants/${id}`);
  }
  updateSubscription(id: string, body: UpdateSubscriptionRequest) {
    return this.put(`/api/platform/tenants/${id}/subscription`, body);
  }
  suspend(id: string, reason: string) {
    return this.post(`/api/platform/tenants/${id}/suspend`, { reason });
  }
  reactivate(id: string) {
    return this.post(`/api/platform/tenants/${id}/reactivate`);
  }
  retryProvisioning(id: string) {
    return this.post(`/api/platform/tenants/${id}/retry-provisioning`);
  }
  supportSession(id: string) {
    return this.post<AuthTokens>(`/api/platform/tenants/${id}/support-session`);
  }
  modules() {
    return this.get<ModuleDto[]>('/api/platform/modules');
  }
  plans() {
    return this.get<PlanDto[]>('/api/platform/plans');
  }
  plan(id: string) {
    return this.get<PlanDto>(`/api/platform/plans/${id}`);
  }
  createPlan(body: SavePlanRequest) {
    return this.post<PlanDto>('/api/platform/plans', body);
  }
  updatePlan(id: string, body: SavePlanRequest) {
    return this.put<PlanDto>(`/api/platform/plans/${id}`, body);
  }
}
