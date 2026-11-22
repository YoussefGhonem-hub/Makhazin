using System.Net.Http.Headers;
using System.Text.Json;
using Makhazin.BuildingBlocks.Data;
using Makhazin.BuildingBlocks.Infrastructure;
using Makhazin.IntegrationTests.Infrastructure;
using Makhazin.Modules.Core.Application;
using Makhazin.Modules.Core.Infrastructure;
using Microsoft.Data.SqlClient;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace Makhazin.IntegrationTests;

/// <summary>P3: lifecycle, numbering, approvals, reversal, links and Copy From, audit, timeline, attachments, outbox.</summary>
[Collection(ApiCollection.Name)]
public sealed class DocumentTests(ApiHostFixture host)
{
    private const string Requests = "/api/documents/samples.request";
    private ApiFactory Factory => host.Factory;

    [Fact]
    public async Task A_draft_posts_with_the_next_number_then_is_immutable_and_cancels_with_a_posted_reversal()
    {
        var tenant = await Factory.SignupAsync();
        var id = await CreateRequestAsync(tenant, 250m);
        var posted = await tenant.Owner.PostJson($"{Requests}/{id}/post").OkJson();
        Assert.Equal("Posted", posted.GetProperty("status").GetString());
        Assert.Equal("SR-2026-00001", posted.GetProperty("displayNumber").GetString());

        // Rule R2: a posted document cannot be edited or deleted.
        await tenant.Owner.PutJson($"/api/samples/requests/{id}", RequestBody(await BranchAsync(tenant), 999m)).ExpectError(409, "DOCUMENT_NOT_EDITABLE");
        await tenant.Owner.DeleteAsync($"{Requests}/{id}").ExpectError(409, "DOCUMENT_NOT_EDITABLE");
        await tenant.Owner.PostJson($"{Requests}/{id}/post").ExpectError(409, "INVALID_TRANSITION");

        await tenant.Owner.PostJson($"{Requests}/{id}/cancel", new { reason = "" }).ExpectError(400, "VALIDATION_FAILED");
        var cancelled = await tenant.Owner.PostJson($"{Requests}/{id}/cancel", new { reason = "Entered twice" }).OkJson();
        Assert.Equal("Cancelled", cancelled.GetProperty("status").GetString());
        var reversalId = cancelled.GetProperty("reversalId").GetGuid();
        var reversal = await tenant.Owner.GetAsync($"/api/samples/requests/{reversalId}").OkJson();
        Assert.Equal("Posted", reversal.GetProperty("status").GetString());
        Assert.Equal("SR-2026-00002", reversal.GetProperty("number").GetString());
        Assert.Equal(-250m, reversal.GetProperty("totalAmount").GetDecimal());
        Assert.Equal(id, reversal.GetProperty("reversalOfId").GetGuid());

        var links = await tenant.Owner.GetAsync($"{Requests}/{id}/links").OkJson();
        var group = Assert.Single(links.EnumerateArray());
        Assert.Equal("Reversal", group.GetProperty("items")[0].GetProperty("kind").GetString());

        var timeline = await tenant.Owner.GetAsync($"/api/timeline/samples.request/{id}").OkJson();
        Assert.Contains(timeline.EnumerateArray(), e => e.GetProperty("body").GetString() == "status:Cancelled");
        await tenant.Owner.PostJson($"{Requests}/{id}/cancel", new { reason = "Again" }).ExpectError(409, "INVALID_TRANSITION");
    }

    [Fact]
    public async Task Approval_rules_route_documents_through_ordered_approvers()
    {
        var tenant = await Factory.SignupAsync();
        var approverEmail = $"approver-{Guid.NewGuid():N}@example.com";
        var approverRole = await tenant.Owner.PostJson("/api/roles", new
        {
            nameAr = "معتمد", nameEn = "Approver", requiresTwoFactor = false,
            permissions = new[] { "samples.requests.view", "samples.requests.approve" },
        }).OkJson();
        await tenant.Owner.PostJson("/api/users/invitations", new
        {
            email = approverEmail, roleIds = new[] { approverRole.GetProperty("id").GetGuid() }, allBranches = true,
        }).OkJson();
        using (var anonymous = Factory.CreateClient())
        {
            await anonymous.PostJson($"/api/invitations/{TestApi.LinkToken(Factory.Emails.Last(approverEmail), "/invite/")}/accept",
                new { password = "Approve12345", displayName = "Approver" }).OkJsonOrEmpty();
        }

        using var approver = await Factory.LoginAsync(approverEmail, "Approve12345", tenant.Slug);
        await tenant.Owner.PostJson("/api/approval-rules", new
        {
            documentTypeKey = "samples.request", nameAr = "مبالغ كبيرة", nameEn = "Large amounts", priority = 1, isActive = true, allowSelfApproval = true,
            conditions = new[] { new { fact = "amount", @operator = "GreaterThan", value = 1000m } },
            steps = new object[]
            {
                new { order = 1, approverRoleId = approverRole.GetProperty("id").GetGuid() },
                new { order = 2, approverUserId = tenant.OwnerId },
            },
        }).OkJson();

        // Below the threshold: approved and posted in one step.
        var small = await CreateRequestAsync(tenant, 500m);
        await tenant.Owner.PostJson($"{Requests}/{small}/post").OkJson();

        var large = await CreateRequestAsync(tenant, 5000m);
        await tenant.Owner.PostJson($"{Requests}/{large}/post").ExpectError(409, "APPROVAL_REQUIRED");
        var submitted = await tenant.Owner.PostJson($"{Requests}/{large}/submit").OkJson();
        Assert.Equal("PendingApproval", submitted.GetProperty("status").GetString());

        // The approval email reached the role's member.
        Assert.Contains("/approve/", Factory.Emails.Last(approverEmail).HtmlBody);

        // Step 1 belongs to the role: the owner (step 2) cannot jump ahead.
        await tenant.Owner.PostJson($"{Requests}/{large}/approve", new { comment = "early" }).ExpectError(403, "NOT_AN_APPROVER");
        var inbox = await approver.GetAsync("/api/approvals/inbox").OkJson();
        Assert.Contains(inbox.EnumerateArray(), i => i.GetProperty("documentId").GetGuid() == large);
        await approver.PostJson($"{Requests}/{large}/approve", new { comment = "ok" }).OkJson();

        // Step 2: the owner rejects; the document returns to draft with the reason on its timeline.
        await tenant.Owner.PostJson($"{Requests}/{large}/reject", new { reason = "Price too high" }).OkJson();
        var draft = await tenant.Owner.GetAsync($"/api/samples/requests/{large}").OkJson();
        Assert.Equal("Draft", draft.GetProperty("status").GetString());

        // Second round: both approve, then it posts.
        await tenant.Owner.PostJson($"{Requests}/{large}/submit").OkJson();
        await approver.PostJson($"{Requests}/{large}/approve", new { comment = (string?)null }).OkJson();
        var approved = await tenant.Owner.PostJson($"{Requests}/{large}/approve", new { comment = "fine" }).OkJson();
        Assert.Equal("Approved", approved.GetProperty("status").GetString());
        await approver.PostJson($"{Requests}/{large}/post").ExpectError(403, "PERMISSION_DENIED");
        var posted = await tenant.Owner.PostJson($"{Requests}/{large}/post").OkJson();
        Assert.Equal("Posted", posted.GetProperty("status").GetString());

        var history = await tenant.Owner.GetAsync($"{Requests}/{large}/approvals").OkJson();
        Assert.Equal(["Approved", "Rejected"], history.EnumerateArray().Select(r => r.GetProperty("status").GetString()!).ToArray());
    }

    [Fact]
    public async Task An_approver_can_decide_from_the_email_link()
    {
        var tenant = await Factory.SignupAsync();
        await tenant.Owner.PostJson("/api/approval-rules", new
        {
            documentTypeKey = "samples.request", nameAr = "كل الطلبات", nameEn = "All requests", priority = 1, isActive = true, allowSelfApproval = true,
            conditions = Array.Empty<object>(), steps = new object[] { new { order = 1, approverUserId = tenant.OwnerId } },
        }).OkJson();
        var id = await CreateRequestAsync(tenant, 10m);
        await tenant.Owner.PostJson($"{Requests}/{id}/submit").OkJson();

        var token = TestApi.LinkToken(Factory.Emails.Last(tenant.OwnerEmail), "/approve/");
        using var anonymous = Factory.CreateClient();
        var info = await anonymous.GetAsync($"/api/approvals/email/{Uri.EscapeDataString(token)}").OkJson();
        Assert.True(info.GetProperty("stillPending").GetBoolean());
        var decided = await anonymous.PostJson($"/api/approvals/email/{Uri.EscapeDataString(token)}", new { approve = true, comment = "from email" }).OkJson();
        Assert.Equal("Approved", decided.GetProperty("status").GetString());
        await anonymous.PostJson($"/api/approvals/email/{Uri.EscapeDataString(token)}", new { approve = true }).ExpectError(409, "ALREADY_DECIDED");
    }

    [Fact]
    public async Task Overdue_approval_steps_escalate_to_the_owner()
    {
        var tenant = await Factory.SignupAsync();
        var role = await tenant.Owner.PostJson("/api/roles", new { nameAr = "فارغ", nameEn = "Nobody yet", requiresTwoFactor = false, permissions = Array.Empty<string>() }).OkJson();
        await tenant.Owner.PostJson("/api/approval-rules", new
        {
            documentTypeKey = "samples.request", nameAr = "ق", nameEn = "R", priority = 1, isActive = true, allowSelfApproval = true,
            conditions = Array.Empty<object>(),
            steps = new object[] { new { order = 1, approverRoleId = role.GetProperty("id").GetGuid(), escalateAfterHours = 4 } },
        }).OkJson();
        var id = await CreateRequestAsync(tenant, 10m);
        await tenant.Owner.PostJson($"{Requests}/{id}/submit").OkJson();
        await tenant.Owner.PostJson($"{Requests}/{id}/approve", new { comment = "x" }).ExpectError(403, "NOT_AN_APPROVER");

        await using (var scope = await Factory.Services.GetRequiredService<ITenantScopeFactory>().CreateAsync(tenant.TenantId))
        {
            Assert.Equal(1, await scope.ServiceProvider.GetRequiredService<ApprovalEngine>().EscalateAsync(CancellationToken.None));
        }

        // The role has no members, so the step went to the owner.
        await tenant.Owner.PostJson($"{Requests}/{id}/approve", new { comment = "escalated" }).OkJson();
    }

    [Fact]
    public async Task Parallel_postings_take_gapless_unique_numbers()
    {
        var tenant = await Factory.SignupAsync();
        var ids = new List<Guid>();
        for (var i = 0; i < 25; i++)
        {
            ids.Add(await CreateRequestAsync(tenant, 10m + i));
        }

        var results = await Task.WhenAll(ids.Select(async id =>
        {
            using var client = Factory.ClientWithToken(tenant.Owner.DefaultRequestHeaders.Authorization!.Parameter!);
            return (await client.PostJson($"{Requests}/{id}/post").OkJson()).GetProperty("displayNumber").GetString()!;
        }));

        var expected = Enumerable.Range(1, 25).Select(n => $"SR-2026-{n:00000}").ToHashSet();
        Assert.Equal(expected, results.ToHashSet());
    }

    [Fact]
    public async Task Posting_twice_with_the_same_idempotency_key_posts_once()
    {
        var tenant = await Factory.SignupAsync();
        var id = await CreateRequestAsync(tenant, 10m);
        using var first = new HttpRequestMessage(HttpMethod.Post, $"{Requests}/{id}/post");
        first.Headers.Add("Idempotency-Key", "k-" + id);
        var a = await (await tenant.Owner.SendAsync(first)).Json();
        using var second = new HttpRequestMessage(HttpMethod.Post, $"{Requests}/{id}/post");
        second.Headers.Add("Idempotency-Key", "k-" + id);
        var b = await (await tenant.Owner.SendAsync(second)).Json();
        Assert.Equal(a.GetProperty("displayNumber").GetString(), b.GetProperty("displayNumber").GetString());
    }

    [Fact]
    public async Task The_audit_log_records_changes_and_rejects_any_update_or_delete()
    {
        var tenant = await Factory.SignupAsync();
        var id = await CreateRequestAsync(tenant, 42m);
        await tenant.Owner.PostJson($"{Requests}/{id}/post").OkJson();

        var page = await tenant.Owner.GetAsync($"/api/audit?entityType=SampleRequest&entityId={id}").OkJson();
        var actions = page.GetProperty("items").EnumerateArray().Select(e => e.GetProperty("action").GetString()).ToList();
        Assert.Contains("Created", actions);
        Assert.Contains("Updated", actions);

        await using var scope = await Factory.Services.GetRequiredService<ITenantScopeFactory>().CreateAsync(tenant.TenantId);
        var db = scope.ServiceProvider.GetRequiredService<CoreDbContext>();
        var delete = await Assert.ThrowsAsync<SqlException>(() => db.Database.ExecuteSqlRawAsync("DELETE FROM [core].[AuditEntries]"));
        Assert.Contains("append-only", delete.Message);
        await Assert.ThrowsAsync<SqlException>(() => db.Database.ExecuteSqlRawAsync("UPDATE [core].[AuditEntries] SET [Action] = 'x'"));
    }

    [Fact]
    public async Task Copy_from_takes_only_what_remains_and_a_cancelled_target_gives_it_back()
    {
        var tenant = await Factory.SignupAsync();
        var id = await CreateRequestAsync(tenant, 10m, quantity: 10);
        await tenant.Owner.PostJson($"{Requests}/{id}/post").OkJson();
        var remaining = await tenant.Owner.GetAsync($"/api/samples/fulfilments/remaining/{id}").OkJson();
        var line = remaining[0].GetProperty("sourceLineId").GetGuid();

        var f1 = await tenant.Owner.PostJson("/api/samples/fulfilments/copy-from", new
        {
            sourceRequestId = id, documentDate = "2026-11-22", lines = new[] { new { sourceLineId = line, quantity = 6m } },
        }).OkJson();
        await tenant.Owner.PostJson("/api/samples/fulfilments/copy-from", new
        {
            sourceRequestId = id, documentDate = "2026-11-22", lines = new[] { new { sourceLineId = line, quantity = 5m } },
        }).ExpectError(409, "QUANTITY_EXCEEDS_REMAINING");

        var f1Id = f1.GetProperty("id").GetGuid();
        await tenant.Owner.PostJson($"/api/documents/samples.fulfilment/{f1Id}/post").OkJson();
        Assert.Equal(4m, (await tenant.Owner.GetAsync($"/api/samples/fulfilments/remaining/{id}").OkJson())[0].GetProperty("remaining").GetDecimal());

        var links = await tenant.Owner.GetAsync($"{Requests}/{id}/links").OkJson();
        Assert.Equal(f1Id, Assert.Single(links.EnumerateArray()).GetProperty("items")[0].GetProperty("id").GetGuid());

        await tenant.Owner.PostJson($"/api/documents/samples.fulfilment/{f1Id}/cancel", new { reason = "Wrong quantity" }).OkJson();
        Assert.Equal(10m, (await tenant.Owner.GetAsync($"/api/samples/fulfilments/remaining/{id}").OkJson())[0].GetProperty("remaining").GetDecimal());
    }

    [Fact]
    public async Task Comments_mention_colleagues_and_attachments_accept_only_real_images_and_pdfs()
    {
        var tenant = await Factory.SignupAsync();
        var id = await CreateRequestAsync(tenant, 10m);
        var comment = await tenant.Owner.PostJson($"/api/timeline/samples.request/{id}/comments", new { body = "Please check", mentions = Array.Empty<Guid>() }).OkJson();
        await tenant.Owner.PutJson($"/api/timeline/comments/{comment.GetProperty("id").GetGuid()}", new { body = "Please check the price" }).OkJsonOrEmpty();

        var pdf = "%PDF-1.4\n%test\n"u8.ToArray();
        var uploaded = await Upload(tenant, id, "quote.pdf", "application/pdf", pdf).OkJson();
        await Upload(tenant, id, "virus.pdf", "application/pdf", "MZ\u0090\0not a pdf"u8.ToArray()).ExpectError(400, "FILE_TYPE_NOT_ALLOWED");
        await Upload(tenant, id, "big.pdf", "application/pdf", [.. pdf, .. new byte[26 * 1024 * 1024]]).ExpectError(400, "FILE_TOO_LARGE");

        var files = await tenant.Owner.GetAsync($"/api/attachments/samples.request/{id}").OkJson();
        Assert.Equal("quote.pdf", Assert.Single(files.EnumerateArray()).GetProperty("fileName").GetString());
        var download = await tenant.Owner.GetAsync($"/api/attachments/file/{uploaded.GetProperty("id").GetGuid()}");
        Assert.Equal(pdf, await download.Content.ReadAsByteArrayAsync());

        var timeline = await tenant.Owner.GetAsync($"/api/timeline/samples.request/{id}").OkJson();
        Assert.Contains(timeline.EnumerateArray(), e => e.GetProperty("kind").GetString() == "Attachment");
        Assert.Contains(timeline.EnumerateArray(), e => e.GetProperty("body").GetString() == "Please check the price");
    }

    [Fact]
    public async Task Posting_writes_an_outbox_event_that_the_dispatcher_delivers()
    {
        var tenant = await Factory.SignupAsync();
        var id = await CreateRequestAsync(tenant, 10m);
        await tenant.Owner.PostJson($"{Requests}/{id}/post").OkJson();

        await using var scope = await Factory.Services.GetRequiredService<ITenantScopeFactory>().CreateAsync(tenant.TenantId);
        var db = scope.ServiceProvider.GetRequiredService<CoreDbContext>();
        var message = await db.Set<OutboxMessage>().SingleAsync(m => m.Type == typeof(DocumentPosted).FullName);
        Assert.Contains(id.ToString(), message.Payload);
        Assert.True(await scope.ServiceProvider.GetRequiredService<OutboxDispatcherJob>().RunForTenantAsync(tenant.TenantId, CancellationToken.None) >= 1);
        db.ChangeTracker.Clear();
        Assert.NotNull((await db.Set<OutboxMessage>().SingleAsync(m => m.Id == message.Id)).ProcessedAt);
    }

    private Task<HttpResponseMessage> Upload(TestTenant tenant, Guid id, string name, string type, byte[] content)
    {
        var form = new MultipartFormDataContent();
        var file = new ByteArrayContent(content);
        file.Headers.ContentType = new MediaTypeHeaderValue(type);
        form.Add(file, "file", name);
        return tenant.Owner.PostAsync($"/api/attachments/samples.request/{id}", form);
    }

    private static async Task<Guid> BranchAsync(TestTenant tenant) =>
        (await tenant.Owner.GetAsync("/api/branches").OkJson())[0].GetProperty("id").GetGuid();

    private static object RequestBody(Guid branch, decimal price, int quantity = 1) => new
    {
        documentDate = "2026-11-22",
        branchId = branch,
        partnerName = "Customer",
        lines = new[] { new { description = "Item", quantity, unitPrice = price, discountPercent = 0, unitCost = price / 2 } },
    };

    private static async Task<Guid> CreateRequestAsync(TestTenant tenant, decimal price, int quantity = 1)
    {
        var created = await tenant.Owner.PostJson("/api/samples/requests", RequestBody(await BranchAsync(tenant), price / quantity * 1m, quantity)).OkJson();
        return created.GetProperty("id").GetGuid();
    }
}
