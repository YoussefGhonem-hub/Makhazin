// Short names for the API's DTOs, taken from the generated OpenAPI types (schema.d.ts).
// Regenerate schema.d.ts with `npm run api:types` when the backend snapshot changes.
import type { components } from './schema';

type S = components['schemas'];

export type LoginStatus = S['LoginStatus'];
export type ThemeMode = S['ThemeMode'];
export type DigitStyle = S['DigitStyle'];
export type TenantStatus = S['TenantStatus'];
export type SubscriptionStatus = S['SubscriptionStatus'];

export type AuthTokens = S['AuthTokens'];
export type LoginRequest = S['LoginRequest'];
export type LoginResult = S['LoginResult'];
export type VerifyTwoFactorRequest = S['VerifyTwoFactorRequest'];
export type TwoFactorSetup = S['TwoFactorSetup'];
export type TwoFactorEnabled = S['TwoFactorEnabled'];
export type SessionDto = S['SessionDto'];

export type MeDto = S['MeDto'];
export type MeUserDto = S['MeUserDto'];
export type MeTenantDto = S['MeTenantDto'];
export type ScopeDto = S['ScopeDto'];
export type UpdateProfileRequest = S['UpdateProfileRequest'];
export type UpdatePreferencesRequest = S['UpdatePreferencesRequest'];

export type MemberDto = S['MemberDto'];
export type UserRolesResult = S['UserRolesResult'];
export type InvitationDto = S['InvitationDto'];
export type InviteRequest = S['InviteRequest'];
export type PublicInvitationDto = S['PublicInvitationDto'];
export type AcceptInvitationRequest = S['AcceptInvitationRequest'];
export type UserLookup = S['UserLookup'];

export type RoleDto = S['RoleDto'];
export type SaveRoleRequest = S['SaveRoleRequest'];
export type PermissionCatalogDto = S['PermissionCatalogDto'];
export type PermissionResourceDto = S['PermissionResourceDto'];
export type SensitivePermissionDto = S['SensitivePermissionDto'];

export type CompanyDto = S['CompanyDto'];
export type SaveCompanyRequest = S['SaveCompanyRequest'];
export type BranchDto = S['BranchDto'];
export type SaveBranchRequest = S['SaveBranchRequest'];

export type PublicPlanDto = S['PublicPlanDto'];
export type SignupRequest = S['SignupRequest'];
export type SignupResult = S['SignupResult'];

export type SubscriptionDto = S['SubscriptionDto'];
export type SupportGrantDto = S['SupportGrantDto'];
export type GrantSupportRequest = S['GrantSupportRequest'];

export type TenantListItemDto = S['TenantListItemDto'];
export type TenantDetailDto = S['TenantDetailDto'];
export type TenantSubscriptionDto = S['TenantSubscriptionDto'];
export type UpdateSubscriptionRequest = S['UpdateSubscriptionRequest'];
export type PagedTenants = S['PagedResultOfTenantListItemDto'];
export type PlanDto = S['PlanDto'];
export type SavePlanRequest = S['SavePlanRequest'];
export type ModuleDto = S['ModuleDto'];

export type SlugAvailability = S['SlugAvailability'];

/** The ProblemDetails every API error carries (backend `Problems.WriteAsync`). */
export interface ProblemDetails {
  status?: number;
  title?: string;
  type?: string;
  code?: string;
  traceId?: string;
  errors?: Record<string, string[]>;
  details?: Record<string, unknown>;
}

// ---------------------------------------------------------------------------------------------
// P3 documents and P4 workspace
// ---------------------------------------------------------------------------------------------
export type MeRoleDto = S['MeRoleDto'];
export type DocumentStatus = S['DocumentStatus'];
export type LifecycleResult = S['LifecycleResult'];
export type DocumentTypeDto = S['DocumentTypeDto'];
export type LinkGroupDto = S['LinkGroupDto'];
export type LinkedDocumentDto = S['LinkedDocumentDto'];
export type ApprovalRequestDto = S['ApprovalRequestDto'];
export type ApprovalStepDto = S['ApprovalStepDto'];
export type InboxItemDto = S['InboxItemDto'];
export type EmailApprovalInfoDto = S['EmailApprovalInfoDto'];

export type SampleRequestDto = S['SampleRequestDto'];
export type SampleLineDto = S['SampleLineDto'];
export type SaveSampleRequest = S['SaveSampleRequest'];
export type SaveSampleLine = S['SaveSampleLine'];
export type SampleFulfilmentDto = S['SampleFulfilmentDto'];
export type RemainingLineDto = S['RemainingLineDto'];
export type CopyFromRequest = S['CopyFromRequest'];

export type ActivityDto = S['ActivityDto'];
export type ActivityKind = S['ActivityKind'];
export type AttachmentDto = S['AttachmentDto'];
export type AuditEntryDto = S['AuditEntryDto'];
export type AuditPage = S['AuditPage'];

export type NumberSeriesDto = S['NumberSeriesDto'];
export type SaveNumberSeriesRequest = S['SaveNumberSeriesRequest'];
export type ApprovalRuleDto = S['ApprovalRuleDto'];
export type SaveApprovalRuleRequest = S['SaveApprovalRuleRequest'];
export type ConditionDto = S['ConditionDto'];
export type ConditionOperator = S['ConditionOperator'];
export type RuleStepDto = S['RuleStepDto'];

export type ListDefinitionDto = S['ListDefinitionDto'];
export type ListFieldDto = S['ListFieldDto'];
export type ListFieldType = S['ListFieldType'];
export type ListRequest = S['ListRequest'];
export type ListFilter = S['ListFilter'];
export type ListSort = S['ListSort'];
export type ListGroup = S['ListGroup'];
export type ListResult = S['ListResult'];
export type SavedFilterDto = S['SavedFilterDto'];

export type ImportDefinitionDto = S['ImportDefinitionDto'];
export type ImportColumn = S['ImportColumn'];
export type ImportJobDto = S['ImportJobDto'];
export type ImportRowError = S['ImportRowError'];
export type ImportValidationDto = S['ImportValidationDto'];

export type SearchGroupDto = S['SearchGroupDto'];
export type SearchHit = S['SearchHit'];
export type RecycledItemDto = S['RecycledItemDto'];
export type TermDto = S['TermDto'];

export type CustomFieldInfo = S['CustomFieldInfo'];
export type CustomFieldType = S['CustomFieldType'];
export type CustomFieldOption = S['CustomFieldOption'];
export type SaveCustomFieldRequest = S['SaveCustomFieldRequest'];
export type CustomizableEntityDto = S['CustomizableEntityDto'];

export type NotificationDto = S['NotificationDto'];
export type NotificationPage = S['NotificationPage'];
export type PreferenceDto = S['PreferenceDto'];
export type SavePreference = S['SavePreference'];

export type PrintTemplateDto = S['PrintTemplateDto'];
export type PrintTemplateOptions = S['PrintTemplateOptions'];
export type SavePrintTemplateRequest = S['SavePrintTemplateRequest'];
export type PrintLanguage = S['PrintLanguage'];
export type PaperSize = S['PaperSize'];
export type EmailDocumentRequest = S['EmailDocumentRequest'];

export type ShareLinkDto = S['ShareLinkDto'];
export type ShareLinkPurpose = S['ShareLinkPurpose'];
export type CreateShareLinkRequest = S['CreateShareLinkRequest'];
export type PublicShareDto = S['PublicShareDto'];
