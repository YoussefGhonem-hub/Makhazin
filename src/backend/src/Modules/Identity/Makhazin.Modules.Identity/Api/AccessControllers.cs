using FluentValidation;
using Makhazin.BuildingBlocks.Security;
using Makhazin.Modules.Identity.Application;
using Microsoft.AspNetCore.Mvc;

namespace Makhazin.Modules.Identity.Api;

public sealed class SaveConflictRuleRequestValidator : AbstractValidator<SaveConflictRuleRequest>
{
    public SaveConflictRuleRequestValidator()
    {
        RuleFor(x => x.PermissionA).NotEmpty().MaximumLength(100);
        RuleFor(x => x.PermissionB).NotEmpty().MaximumLength(100);
        RuleFor(x => x.NameAr).NotEmpty().MaximumLength(150);
        RuleFor(x => x.NameEn).NotEmpty().MaximumLength(150);
    }
}

public sealed class RegisterDeviceRequestValidator : AbstractValidator<RegisterDeviceRequest>
{
    public RegisterDeviceRequestValidator()
    {
        RuleFor(x => x.BranchId).NotEmpty();
        RuleFor(x => x.Name).NotEmpty().MaximumLength(100);
    }
}

/// <summary>
/// Access control beyond roles (P2, SPEC §4.1): segregation-of-duties rules, the "who has what" review, the security settings.
/// </summary>
[ApiController]
[Route("api/access")]
public sealed class AccessController : ControllerBase
{
    [HttpGet("conflict-rules")]
    [HasPermission(IdentityModule.Roles, PermissionAction.View)]
    public Task<IReadOnlyList<ConflictRuleDto>> ConflictRules([FromServices] ConflictRuleService rules, CancellationToken ct) => rules.ListAsync(ct);

    /// <summary>A pair of permissions one person should not hold together; holding both warns (on roles, users and in the review).</summary>
    [HttpPost("conflict-rules")]
    [HasPermission(IdentityModule.Roles, PermissionAction.Edit)]
    public Task<ConflictRuleDto> CreateConflictRule(SaveConflictRuleRequest request, [FromServices] ConflictRuleService rules, CancellationToken ct) =>
        rules.CreateAsync(request, ct);

    [HttpPut("conflict-rules/{id:guid}")]
    [HasPermission(IdentityModule.Roles, PermissionAction.Edit)]
    public Task<ConflictRuleDto> UpdateConflictRule(Guid id, SaveConflictRuleRequest request, [FromServices] ConflictRuleService rules, CancellationToken ct) =>
        rules.UpdateAsync(id, request, ct);

    [HttpDelete("conflict-rules/{id:guid}")]
    [HasPermission(IdentityModule.Roles, PermissionAction.Edit)]
    public async Task<IActionResult> DeleteConflictRule(Guid id, [FromServices] ConflictRuleService rules, CancellationToken ct)
    {
        await rules.DeleteAsync(id, ct);
        return NoContent();
    }

    /// <summary>"Who has what": every member's roles, effective permissions, denies, scope, sensitive permissions, limits and conflicts.</summary>
    [HttpGet("review")]
    [HasPermission(IdentityModule.AccessReview, PermissionAction.View)]
    public Task<AccessReviewDto> Review([FromServices] AccessReviewService review, CancellationToken ct) => review.BuildAsync(ct);

    /// <summary>The review as Excel (<c>xlsx</c>) or PDF (<c>pdf</c>), in Arabic (<c>ar</c>) or English (<c>en</c>).</summary>
    [HttpGet("review/export")]
    [HasPermission(IdentityModule.AccessReview, PermissionAction.Export)]
    public async Task<IActionResult> ExportReview([FromServices] AccessReviewService review, [FromQuery] string format = "xlsx", [FromQuery] string lang = "ar",
        CancellationToken ct = default)
    {
        var file = await review.ExportAsync(format, lang, ct);
        return File(file.Content, file.ContentType, file.FileName);
    }

    [HttpGet("settings")]
    [HasPermission(IdentityModule.Security, PermissionAction.View)]
    public Task<SecuritySettingsDto> Settings([FromServices] SecuritySettingsService settings, CancellationToken ct) => settings.GetAsync(ct);

    /// <summary>Idle sign-out: <c>idleTimeoutMinutes</c> 5–1440, or null for never.</summary>
    [HttpPut("settings")]
    [HasPermission(IdentityModule.Security, PermissionAction.Edit)]
    public Task<SecuritySettingsDto> SaveSettings(SecuritySettingsDto request, [FromServices] SecuritySettingsService settings, CancellationToken ct) =>
        settings.SaveAsync(request, ct);
}

/// <summary>Trusted devices of the branches (the cashier device restriction; P13 POS runs on them).</summary>
[ApiController]
[Route("api/devices")]
public sealed class DevicesController(TrustedDeviceService devices) : ControllerBase
{
    [HttpGet]
    [HasPermission(IdentityModule.Devices, PermissionAction.View)]
    public Task<IReadOnlyList<TrustedDeviceDto>> List(CancellationToken ct) => devices.ListAsync(ct);

    /// <summary>Registers a device for a branch. The answer carries the device key once: the device stores it and sends it at sign-in and refresh.</summary>
    [HttpPost]
    [HasPermission(IdentityModule.Devices, PermissionAction.Create)]
    public Task<RegisteredDeviceDto> Register(RegisterDeviceRequest request, CancellationToken ct) => devices.RegisterAsync(request, ct);

    /// <summary>Revokes the device and ends every session opened on it.</summary>
    [HttpPost("{id:guid}/revoke")]
    [HasPermission(IdentityModule.Devices, PermissionAction.Edit)]
    public async Task<IActionResult> Revoke(Guid id, CancellationToken ct)
    {
        await devices.RevokeAsync(id, ct);
        return NoContent();
    }
}

public sealed class CreateStaffRequestValidator : AbstractValidator<CreateStaffRequest>
{
    public CreateStaffRequestValidator()
    {
        RuleFor(x => x.Email).NotEmpty().EmailAddress().MaximumLength(256);
        RuleFor(x => x.DisplayName).NotEmpty().MaximumLength(120);
        RuleFor(x => x.Roles).NotEmpty();
    }
}

/// <summary>Makhazin's own staff accounts and their platform roles (P1). Platform administrators only.</summary>
[ApiController]
[Route("api/platform/staff")]
[PlatformAdmin]
public sealed class PlatformStaffController(PlatformStaffService staff) : ControllerBase
{
    [HttpGet]
    public Task<IReadOnlyList<PlatformStaffDto>> List(CancellationToken ct) => staff.ListAsync(ct);

    /// <summary>A staff account with a one-time password; two-factor sign-in is set up on the first sign-in.</summary>
    [HttpPost]
    public Task<CreatedStaffDto> Create(CreateStaffRequest request, CancellationToken ct) => staff.CreateAsync(request, ct);

    /// <summary>Replaces the account's platform roles and signs it out everywhere.</summary>
    [HttpPut("{id:guid}/roles")]
    public Task<PlatformStaffDto> SetRoles(Guid id, SetStaffRolesRequest request, CancellationToken ct) => staff.SetRolesAsync(id, request.Roles, ct);
}
