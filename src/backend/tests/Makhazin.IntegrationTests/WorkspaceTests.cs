using System.Net.Http.Headers;
using ClosedXML.Excel;
using Makhazin.BuildingBlocks.Infrastructure;
using Makhazin.IntegrationTests.Infrastructure;
using Makhazin.Modules.Organization.Infrastructure;
using Makhazin.Modules.Workspace.Application;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace Makhazin.IntegrationTests;

/// <summary>P4: lists and export, saved filters, import, search, custom fields, recycle bin, notifications, printing, share links, terminology.</summary>
[Collection(ApiCollection.Name)]
public sealed class WorkspaceTests(ApiHostFixture host)
{
    private ApiFactory Factory => host.Factory;

    [Fact]
    public async Task Lists_filter_search_sort_group_and_export_in_sql()
    {
        var tenant = await Factory.SignupAsync();
        var a = await CreateRequestAsync(tenant, "Alpha Trading", 100m);
        var b = await CreateRequestAsync(tenant, "Beta Foods", 300m);
        await CreateRequestAsync(tenant, "Alpha Trading", 50m);
        await tenant.Owner.PostJson($"/api/documents/samples.request/{a}/post").OkJson();
        await tenant.Owner.PostJson($"/api/documents/samples.request/{b}/post").OkJson();

        var definition = await tenant.Owner.GetAsync("/api/lists/samples.requests").OkJson();
        Assert.True(definition.GetProperty("canExport").GetBoolean());

        var posted = await tenant.Owner.PostJson("/api/lists/samples.requests/query", new
        {
            filters = new[] { new { field = "status", op = "eq", value = "Posted" } },
            sort = new[] { new { field = "totalAmount", desc = true } },
        }).OkJson();
        Assert.Equal(2, posted.GetProperty("total").GetInt32());
        Assert.Equal(300m, posted.GetProperty("items")[0].GetProperty("totalAmount").GetDecimal());

        var searched = await tenant.Owner.PostJson("/api/lists/samples.requests/query", new { search = "Alpha" }).OkJson();
        Assert.Equal(2, searched.GetProperty("total").GetInt32());

        var grouped = await tenant.Owner.PostJson("/api/lists/samples.requests/query", new { groupBy = "partnerName" }).OkJson();
        var alpha = grouped.GetProperty("groups").EnumerateArray().Single(g => g.GetProperty("key").GetString() == "Alpha Trading");
        Assert.Equal(2, alpha.GetProperty("count").GetInt32());
        Assert.Equal(150m, alpha.GetProperty("sums").GetProperty("totalAmount").GetDecimal());

        await tenant.Owner.PostJson("/api/lists/samples.requests/query", new { filters = new[] { new { field = "nope", op = "eq", value = "x" } } })
            .ExpectError(400, "VALIDATION_FAILED");

        var xlsx = await tenant.Owner.PostJson("/api/lists/samples.requests/export?format=xlsx&lang=ar", new { });
        await xlsx.EnsureOk();
        using (var workbook = new XLWorkbook(await xlsx.Content.ReadAsStreamAsync()))
        {
            var sheet = workbook.Worksheets.First();
            Assert.True(sheet.RightToLeft);
            Assert.Equal("الرقم", sheet.Cell(1, 1).GetString());
            Assert.Equal(4, sheet.RowsUsed().Count());
        }

        var pdf = await tenant.Owner.PostJson("/api/lists/samples.requests/export?format=pdf&lang=en", new { });
        Assert.StartsWith("%PDF", System.Text.Encoding.ASCII.GetString((await pdf.Content.ReadAsByteArrayAsync())[..4]));

        // Viewing without the export permission.
        var role = await tenant.Owner.PostJson("/api/roles", new { nameAr = "م", nameEn = "Viewer", requiresTwoFactor = false, permissions = new[] { "samples.requests.view" } }).OkJson();
        using var viewer = await InviteAsync(tenant, role.GetProperty("id").GetGuid());
        await viewer.PostJson("/api/lists/samples.requests/query", new { }).OkJson();
        await viewer.PostJson("/api/lists/samples.requests/export?format=xlsx", new { }).ExpectError(403, "PERMISSION_DENIED");
    }

    [Fact]
    public async Task Saved_filters_belong_to_their_owner_unless_shared()
    {
        var tenant = await Factory.SignupAsync();
        var saved = await tenant.Owner.PostJson("/api/lists/samples.requests/saved-filters", new
        {
            name = "Posted only", isShared = false, isDefault = true,
            query = new { filters = new[] { new { field = "status", op = "eq", value = "Posted" } } },
        }).OkJson();
        var list = await tenant.Owner.GetAsync("/api/lists/samples.requests/saved-filters").OkJson();
        var item = Assert.Single(list.EnumerateArray());
        Assert.True(item.GetProperty("isDefault").GetBoolean());
        Assert.Equal("Posted", item.GetProperty("query").GetProperty("filters")[0].GetProperty("value").GetString());
        await tenant.Owner.DeleteAsync($"/api/lists/saved-filters/{saved.GetProperty("id").GetGuid()}");
        Assert.Equal(0, (await tenant.Owner.GetAsync("/api/lists/samples.requests/saved-filters").OkJson()).GetArrayLength());
    }

    [Fact]
    public async Task Excel_import_reports_row_errors_and_imports_all_or_nothing()
    {
        var tenant = await Factory.SignupAsync();
        var template = await tenant.Owner.GetAsync("/api/imports/org.branches/template?lang=en");
        await template.EnsureOk();
        using (var t = new XLWorkbook(await template.Content.ReadAsStreamAsync()))
        {
            Assert.Equal("Company code", t.Worksheets.First().Cell(1, 1).GetString());
        }

        // Arabic headers map automatically; row 3 has an unknown company, rows 4 and 5 repeat a code.
        var bad = Workbook(["كود الشركة", "كود الفرع", "الاسم بالعربي", "الاسم بالإنجليزي"],
            ["C1", "ALX", "الإسكندرية", "Alexandria"], ["X9", "TNT", "طنطا", "Tanta"], ["C1", "GIZ", "الجيزة", "Giza"], ["C1", "GIZ", "الجيزة 2", "Giza 2"]);
        var job = await Upload(tenant, "org.branches", bad).OkJson();
        Assert.Equal(4, job.GetProperty("mapping").EnumerateObject().Count());
        var jobId = job.GetProperty("id").GetGuid();

        var validation = await tenant.Owner.PostJson($"/api/imports/jobs/{jobId}/validate").OkJson();
        var errors = validation.GetProperty("errors").EnumerateArray().Select(e => (e.GetProperty("rowNumber").GetInt32(), e.GetProperty("code").GetString())).ToList();
        Assert.Contains((3, "UNKNOWN_COMPANY"), errors);
        Assert.Contains((5, "DUPLICATE_CODE"), errors);
        await tenant.Owner.PostJson($"/api/imports/jobs/{jobId}/commit").ExpectError(409, "IMPORT_HAS_ERRORS");
        Assert.Single((await tenant.Owner.GetAsync("/api/branches").OkJson()).EnumerateArray());

        var report = await tenant.Owner.GetAsync($"/api/imports/jobs/{jobId}/errors?lang=en");
        using (var r = new XLWorkbook(await report.Content.ReadAsStreamAsync()))
        {
            Assert.Contains("UNKNOWN_COMPANY", r.Worksheets.First().Cell(3, 5).GetString());
        }

        var good = Workbook(["Company code", "Branch code", "Arabic name", "English name", "City"],
            ["C1", "ALX", "الإسكندرية", "Alexandria", "Alexandria"], ["C1", "GIZ", "الجيزة", "Giza", ""]);
        var goodJob = (await Upload(tenant, "org.branches", good).OkJson()).GetProperty("id").GetGuid();
        var done = await tenant.Owner.PostJson($"/api/imports/jobs/{goodJob}/commit").OkJson();
        Assert.Equal(2, done.GetProperty("importedRows").GetInt32());
        Assert.Equal(3, (await tenant.Owner.GetAsync("/api/branches").OkJson()).GetArrayLength());
    }

    [Fact]
    public async Task Search_finds_records_across_modules_within_permissions()
    {
        var tenant = await Factory.SignupAsync();
        await CreateRequestAsync(tenant, "مؤسسة الأمل", 10m);
        var company = (await tenant.Owner.GetAsync("/api/companies").OkJson())[0].GetProperty("id").GetGuid();
        await tenant.Owner.PostJson("/api/branches", new { companyId = company, code = "HLW", nameAr = "حلوان", nameEn = "Helwan" }).OkJson();

        var results = await tenant.Owner.GetAsync($"/api/search?q={Uri.EscapeDataString("الأمل")}").OkJson();
        Assert.Contains(results.EnumerateArray(), g => g.GetProperty("key").GetString() == "samples.requests");
        var branches = await tenant.Owner.GetAsync("/api/search?q=Helwan").OkJson();
        Assert.Equal("/settings/branches/", Assert.Single(branches.EnumerateArray()).GetProperty("hits")[0].GetProperty("route").GetString()![..19]);
        Assert.Equal(0, (await tenant.Owner.GetAsync("/api/search?q=a").OkJson()).GetArrayLength());
    }

    [Fact]
    public async Task Custom_fields_validate_save_filter_and_show_in_lists()
    {
        var tenant = await Factory.SignupAsync();
        await tenant.Owner.PostJson("/api/custom-fields", new
        {
            entityType = "samples.request", key = "channel", labelAr = "القناة", labelEn = "Channel", type = "Select",
            options = new[] { new { value = "web", labelAr = "الموقع", labelEn = "Web" }, new { value = "shop", labelAr = "المحل", labelEn = "Shop" } },
            isRequired = false, showInList = true, showInPrint = true, showInFilters = true, sortOrder = 1,
        }).OkJson();
        var id = await CreateRequestAsync(tenant, "Gamma", 20m);
        await CreateRequestAsync(tenant, "Delta", 30m);

        await tenant.Owner.PutJson($"/api/custom-fields/values/samples.request/{id}", new { channel = "fax" }).ExpectError(400, "VALIDATION_FAILED");
        await tenant.Owner.PutJson($"/api/custom-fields/values/samples.request/{id}", new { channel = "web" }).OkJsonOrEmpty();
        Assert.Equal("web", (await tenant.Owner.GetAsync($"/api/custom-fields/values/samples.request/{id}").OkJson()).GetProperty("channel").GetString());

        var definition = await tenant.Owner.GetAsync("/api/lists/samples.requests").OkJson();
        Assert.Contains(definition.GetProperty("fields").EnumerateArray(), f => f.GetProperty("key").GetString() == "cf.channel");
        var filtered = await tenant.Owner.PostJson("/api/lists/samples.requests/query", new
        {
            includeCustomFields = true, filters = new[] { new { field = "cf.channel", op = "eq", value = "web" } },
        }).OkJson();
        var row = Assert.Single(filtered.GetProperty("items").EnumerateArray());
        Assert.Equal("web", row.GetProperty("cf.channel").GetString());

        var printed = await tenant.Owner.GetAsync($"/api/print/samples.request/{id}");
        await printed.EnsureOk();
    }

    [Fact]
    public async Task Deleted_drafts_and_branches_wait_in_the_recycle_bin_for_30_days()
    {
        var tenant = await Factory.SignupAsync();
        var draft = await CreateRequestAsync(tenant, "To delete", 5m);
        await tenant.Owner.DeleteAsync($"/api/documents/samples.request/{draft}");
        await tenant.Owner.GetAsync($"/api/samples/requests/{draft}").ExpectError(404, "NOT_FOUND");

        var bin = await tenant.Owner.GetAsync("/api/recycle-bin").OkJson();
        Assert.Contains(bin.EnumerateArray(), i => i.GetProperty("id").GetGuid() == draft);
        await tenant.Owner.PostJson($"/api/recycle-bin/samples.request/{draft}/restore").OkJsonOrEmpty();
        await tenant.Owner.GetAsync($"/api/samples/requests/{draft}").OkJson();

        var company = (await tenant.Owner.GetAsync("/api/companies").OkJson())[0].GetProperty("id").GetGuid();
        var branch = (await tenant.Owner.PostJson("/api/branches", new { companyId = company, code = "OLD", nameAr = "قديم", nameEn = "Old" }).OkJson()).GetProperty("id").GetGuid();
        await tenant.Owner.DeleteAsync($"/api/branches/{branch}");

        await using var scope = await Factory.Services.GetRequiredService<ITenantScopeFactory>().CreateAsync(tenant.TenantId);
        var db = scope.ServiceProvider.GetRequiredService<OrganizationDbContext>();
        await db.Branches.IgnoreQueryFilters().Where(b => b.Id == branch).ExecuteUpdateAsync(s => s.SetProperty(b => b.DeletedAt, DateTimeOffset.UtcNow.AddDays(-31)));
        var purged = await scope.ServiceProvider.GetRequiredService<RecycleBinPurgeJob>().RunForTenantAsync(tenant.TenantId, CancellationToken.None);
        Assert.True(purged >= 1);
        Assert.False(await db.Branches.IgnoreQueryFilters().AnyAsync(b => b.Id == branch));
    }

    [Fact]
    public async Task Notifications_arrive_in_the_app_and_follow_the_users_channels()
    {
        var tenant = await Factory.SignupAsync();
        await tenant.Owner.PostJson("/api/approval-rules", new
        {
            documentTypeKey = "samples.request", nameAr = "الكل", nameEn = "All", priority = 1, isActive = true, allowSelfApproval = true,
            conditions = Array.Empty<object>(), steps = new object[] { new { order = 1, approverUserId = tenant.OwnerId } },
        }).OkJson();

        // Turn email off for approval requests: only the in-app notification remains.
        await tenant.Owner.PutJson("/api/notifications/preferences", new[] { new { alertKey = "core.approval.requested", inApp = true, email = false } }).OkJsonOrEmpty();
        var before = Factory.Emails.Sent.Count(m => m.To.Contains(tenant.OwnerEmail));
        var id = await CreateRequestAsync(tenant, "Notify", 10m);
        await tenant.Owner.PostJson($"/api/documents/samples.request/{id}/submit").OkJson();
        Assert.Equal(before, Factory.Emails.Sent.Count(m => m.To.Contains(tenant.OwnerEmail)));

        var page = await tenant.Owner.GetAsync("/api/notifications").OkJson();
        Assert.Equal(1, page.GetProperty("unread").GetInt32());
        var item = page.GetProperty("items")[0];
        Assert.Equal("core.approval.requested", item.GetProperty("alertKey").GetString());
        Assert.Equal($"/samples/requests/{id}", item.GetProperty("link").GetString());
        await tenant.Owner.PostJson($"/api/notifications/{item.GetProperty("id").GetGuid()}/read").OkJsonOrEmpty();
        Assert.Equal(0, (await tenant.Owner.GetAsync("/api/notifications").OkJson()).GetProperty("unread").GetInt32());
    }

    [Fact]
    public async Task Documents_print_with_templates_and_go_out_by_email_as_pdf()
    {
        var tenant = await Factory.SignupAsync();
        var id = await CreateRequestAsync(tenant, "شركة النيل", 1250.50m);
        var templates = await tenant.Owner.GetAsync("/api/print-templates?documentType=samples.request").OkJson();
        Assert.Equal(["A4", "80mm"], templates.EnumerateArray().Select(t => t.GetProperty("name").GetString()!).ToArray());

        foreach (var template in templates.EnumerateArray())
        {
            var pdf = await tenant.Owner.GetAsync($"/api/print/samples.request/{id}?templateId={template.GetProperty("id").GetGuid()}");
            await pdf.EnsureOk();
            Assert.Equal("application/pdf", pdf.Content.Headers.ContentType?.MediaType);
            Assert.True((await pdf.Content.ReadAsByteArrayAsync()).Length > 1000);
        }

        await tenant.Owner.PostJson($"/api/print/samples.request/{id}/email", new { to = new[] { "client@example.com" }, message = "مرفق الطلب" }).OkJsonOrEmpty();
        var sent = Factory.Emails.Last("client@example.com");
        Assert.Equal("application/pdf", Assert.Single(sent.Attachments!).ContentType);
        var timeline = await tenant.Owner.GetAsync($"/api/timeline/samples.request/{id}").OkJson();
        Assert.Contains(timeline.EnumerateArray(), e => e.GetProperty("body").GetString() == "emailed");
    }

    [Fact]
    public async Task Share_links_let_a_customer_view_and_accept_once_without_signing_in()
    {
        var tenant = await Factory.SignupAsync();
        var id = await CreateRequestAsync(tenant, "Customer", 99m);
        var link = await tenant.Owner.PostJson("/api/share-links", new { entityType = "samples.request", entityId = id, purpose = "Approval", days = 7 }).OkJson();
        var token = link.GetProperty("url").GetString()!.Split("/s/")[1];

        using var anonymous = Factory.CreateClient();
        var view = await anonymous.GetAsync($"/api/public/share/{token}").OkJson();
        Assert.Equal("Approval", view.GetProperty("purpose").GetString());
        var pdf = await anonymous.GetAsync($"/api/public/share/{token}/pdf");
        await pdf.EnsureOk();
        await anonymous.PostJson($"/api/public/share/{token}/respond", new { accept = true, name = "Mona", comment = "Agreed" }).OkJsonOrEmpty();
        await anonymous.PostJson($"/api/public/share/{token}/respond", new { accept = false, name = "Mona" }).ExpectError(409, "ALREADY_RESPONDED");

        var notifications = await tenant.Owner.GetAsync("/api/notifications").OkJson();
        Assert.Contains(notifications.GetProperty("items").EnumerateArray(), n => n.GetProperty("alertKey").GetString() == "workspace.share.responded");

        await tenant.Owner.DeleteAsync($"/api/share-links/{link.GetProperty("id").GetGuid()}");
        await anonymous.GetAsync($"/api/public/share/{token}").ExpectError(410, "LINK_EXPIRED");
        await anonymous.GetAsync($"/api/public/share/{Guid.NewGuid():N}.nope").ExpectError(404, "LINK_NOT_FOUND");
    }

    [Fact]
    public async Task Terminology_overrides_are_saved_per_tenant()
    {
        var tenant = await Factory.SignupAsync();
        await tenant.Owner.PutJson("/api/terminology", new Dictionary<string, object> { ["terms.customer"] = new { valueAr = "مريض", valueEn = "Patient" } }).OkJsonOrEmpty();
        var terms = await tenant.Owner.GetAsync("/api/terminology").OkJson();
        Assert.Equal("مريض", terms.GetProperty("terms.customer").GetProperty("valueAr").GetString());

        var other = await Factory.SignupAsync();
        Assert.False((await other.Owner.GetAsync("/api/terminology").OkJson()).TryGetProperty("terms.customer", out _));
    }

    private async Task<HttpClient> InviteAsync(TestTenant tenant, Guid roleId)
    {
        var email = $"u-{Guid.NewGuid():N}@example.com";
        await tenant.Owner.PostJson("/api/users/invitations", new { email, roleIds = new[] { roleId }, allBranches = true }).OkJson();
        using var anonymous = Factory.CreateClient();
        await anonymous.PostJson($"/api/invitations/{TestApi.LinkToken(Factory.Emails.Last(email), "/invite/")}/accept", new { password = "Member12345", displayName = "M" }).OkJsonOrEmpty();
        return await Factory.LoginAsync(email, "Member12345", tenant.Slug);
    }

    private static byte[] Workbook(string[] headers, params string[][] rows)
    {
        using var workbook = new XLWorkbook();
        var sheet = workbook.Worksheets.Add("Data");
        for (var c = 0; c < headers.Length; c++)
        {
            sheet.Cell(1, c + 1).Value = headers[c];
        }

        for (var r = 0; r < rows.Length; r++)
        {
            for (var c = 0; c < rows[r].Length; c++)
            {
                sheet.Cell(r + 2, c + 1).Value = rows[r][c];
            }
        }

        using var stream = new MemoryStream();
        workbook.SaveAs(stream);
        return stream.ToArray();
    }

    private Task<HttpResponseMessage> Upload(TestTenant tenant, string key, byte[] content)
    {
        var form = new MultipartFormDataContent();
        var file = new ByteArrayContent(content);
        file.Headers.ContentType = new MediaTypeHeaderValue("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
        form.Add(file, "file", "data.xlsx");
        return tenant.Owner.PostAsync($"/api/imports/{key}/upload", form);
    }

    private static async Task<Guid> CreateRequestAsync(TestTenant tenant, string partner, decimal price)
    {
        var branch = (await tenant.Owner.GetAsync("/api/branches").OkJson())[0].GetProperty("id").GetGuid();
        var created = await tenant.Owner.PostJson("/api/samples/requests", new
        {
            documentDate = "2026-11-22", branchId = branch, partnerName = partner,
            lines = new[] { new { description = "Item", quantity = 1, unitPrice = price, discountPercent = 0, unitCost = 1 } },
        }).OkJson();
        return created.GetProperty("id").GetGuid();
    }
}
