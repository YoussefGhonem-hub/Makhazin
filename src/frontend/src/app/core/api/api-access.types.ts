// Short names for the access module's DTOs, from the generated OpenAPI types (schema.d.ts).
// Owned by the access screens: add the module's aliases here, never in the shared api-types.ts.
import type { components } from './schema';

type S = components['schemas'];

// Roles (ADR 0012 §1–§6): allows, denies, limits, copies, package and external roles.
export type RoleLimitDto = S['RoleLimitDto'];
export type DutyConflictDto = S['DutyConflictDto'];
export type CopyRoleRequest = S['CopyRoleRequest'];
export type SetRoleLimitsRequest = S['SetRoleLimitsRequest'];
export type RoleDefaultsDto = S['RoleDefaultsDto'];
export type UserLimits = S['UserLimits'];

// Segregation of duties (§9) and the access review (§10).
export type ConflictRuleDto = S['ConflictRuleDto'];
export type SaveConflictRuleRequest = S['SaveConflictRuleRequest'];
export type AccessReviewDto = S['AccessReviewDto'];
export type AccessReviewUserDto = S['AccessReviewUserDto'];
export type AccessReviewRoleDto = S['AccessReviewRoleDto'];

// Sessions (§12): idle sign-out, trusted devices, the user's device restriction.
export type SecuritySettingsDto = S['SecuritySettingsDto'];
export type MeSecurityDto = S['MeSecurityDto'];
export type TrustedDeviceDto = S['TrustedDeviceDto'];
export type RegisteredDeviceDto = S['IdentityRegisteredDeviceDto'];
export type RegisterDeviceRequest = S['IdentityRegisterDeviceRequest'];
export type DeviceRestrictionRequest = S['DeviceRestrictionRequest'];

// Approvals (§8): the creator rule and temporary delegation.
export type ApprovalSettingsDto = S['ApprovalSettingsDto'];
export type DelegationDto = S['DelegationDto'];
export type CreateDelegationRequest = S['CreateDelegationRequest'];

// The platform team (§13).
export type PlatformStaffDto = S['PlatformStaffDto'];
export type CreateStaffRequest = S['CreateStaffRequest'];
export type CreatedStaffDto = S['CreatedStaffDto'];
export type SetStaffRolesRequest = S['SetStaffRolesRequest'];
