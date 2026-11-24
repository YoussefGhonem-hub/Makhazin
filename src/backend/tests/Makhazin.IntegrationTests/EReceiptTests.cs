using System.Text.Json;
using Makhazin.BuildingBlocks.Data;
using Makhazin.BuildingBlocks.Security;
using Makhazin.IntegrationTests.Infrastructure;
using Makhazin.Modules.Pos.Application;
using Makhazin.Modules.Pos.Contracts;
using Makhazin.Modules.Pos.Domain;
using Makhazin.Modules.Pos.Infrastructure;
using Makhazin.Modules.Sales.Contracts;
using Makhazin.Modules.Tax.Application;
using Makhazin.Modules.Tax.Contracts;
using Makhazin.Modules.Tax.Infrastructure;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace Makhazin.IntegrationTests;

/// <summary>
/// D11 on real SQL Server (ADR 0015 §14): Egyptian e-receipts built and hashed by the till offline, synced with their sales and returns, checked
/// (UUID, chain, totals, mandatory fields), stored exactly as sent with their deadlines, handed to P44 by the outbox and IPosEReceipts, alerted on
/// (12 h, 20 h, the deadline, late arrivals, corrections); the bootstrap's ETA data and chain head, a reinstalled till, the company settings with
/// their encrypted credentials, a Saudi company untouched, and tenant isolation.
/// </summary>
[Collection(ApiCollection.Name)]
public sealed class EReceiptTests(ApiHostFixture host)
{
    private ApiFactory Factory => host.Factory;

    private async Task<(PosFx Pos, Guid Bread, Guid Milk, Till Till, HttpClient Cashier)> SetupAsync(bool enable = true)
    {
        var pos = await PosFx.SetupAsync(Factory);
        if (enable)
        {
            await pos.EnableEReceiptsAsync();
        }

        var bread = await pos.ItemAsync("BREAD", 11.4m, egs: "EG-123456789-BREAD");
        var milk = await pos.ItemAsync("MILK", 22.8m, egs: "EG-123456789-MILK");
        var (_, _, cashier) = await pos.UserAsync(SystemRoles.Cashier);
        var till = await pos.TillAsync(cashier);
        await till.BootstrapAsync();
        return (pos, bread, milk, till, cashier);
    }

    private static Task<List<EReceipt>> StoredAsync(PosFx pos) =>
        pos.ScopeAsync(sp => sp.GetRequiredService<PosDbContext>().EReceipts.AsNoTracking().OrderBy(e => e.ChainSequence).ThenBy(e => e.CreatedAt).ToListAsync());

    private static async Task<List<JsonElement>> NotificationsAsync(PosFx pos, string key) =>
        (await pos.Owner.GetAsync("/api/notifications").OkJson()).GetProperty("items").EnumerateArray().Where(n => n.GetProperty("alertKey").GetString() == key).ToList();

    // ---------------------------------------------------------------------------------------------
    // The offline chain
    // ---------------------------------------------------------------------------------------------

    [Fact]
    public async Task Five_sales_and_a_return_made_offline_sync_with_their_chain_uuids_json_deadlines_and_outbox_verified()
    {
        var (pos, bread, milk, till, cashier) = await SetupAsync();
        var snapshot = till.Snapshot;
        var device = await pos.Owner.GetAsync($"/api/pos/devices/{till.DeviceId}").OkJson();
        var serial = device.GetProperty("device").GetProperty("etaSerial").GetString()!;
        Assert.Matches("^MKZ-[0-9A-F]{16}$", serial);

        // The bootstrap carries what the till needs to build and hash receipts offline.
        var e = snapshot.EReceipt!;
        Assert.Equal(("1.2", "123456789", "0", "4711", serial), (e.TypeVersion, e.Seller.Rin, e.Seller.BranchCode, e.Seller.ActivityCode, e.Seller.DeviceSerialNumber));
        Assert.Equal(("القاهرة", "مدينة نصر", "عباس العقاد", "12"), (e.Seller.BranchAddress!.Governate, e.Seller.BranchAddress.RegionCity, e.Seller.BranchAddress.Street,
            e.Seller.BranchAddress.BuildingNumber));
        Assert.Equal((EtaReceiptQr.PreProductionPortal, 150_000m, 24, 96, EtaPosState.Pending), (e.PortalUrl, e.BuyerIdThreshold, e.SubmissionHours, e.CorrectionHours, e.PosState));
        Assert.Equal("EA", e.UnitTypes["PCS"]);
        Assert.Equal("C", e.PaymentMethods["Cash"]);
        Assert.Contains(e.TaxTypes, t => t is { TaxType: "T1", SubType: "V009" });
        Assert.Empty(e.Issues);
        Assert.Equal("EG-123456789-BREAD", snapshot.Catalog.Changed.Single(i => i.Id == bread).TaxCode!.Code);
        Assert.InRange(snapshot.ServerTime, DateTimeOffset.UtcNow.AddMinutes(-2), DateTimeOffset.UtcNow.AddMinutes(2));
        Assert.Null(snapshot.ChainHead);

        // Offline: an open, five sales and a return of the first in the middle of the chain (sales and returns share it).
        var open = till.Open(0);
        var (s1, _) = till.Sale([(bread, 2m), (milk, 1m)]);
        var (s2, _) = till.Sale([(milk, 2m)]);
        var r1 = till.Return(s1.ClientId, [(1, 1m)], 11.4m);
        var (s3, _) = till.Sale([(bread, 1m)], discount: 5m);
        var (s4, _) = till.Sale([(bread, 3m)]);
        var (s5, _) = till.Sale([(milk, 1m), (bread, 1m)]);
        var oldest = till.Issued[s1.ClientId].IssuedAt;
        var items = new[] { open, s1, s2, r1, s3, s4, s5 };
        var synced = await till.SyncAsync(new PosQueueStatus(0, null), items);
        foreach (var result in synced.Results)
        {
            // The cashier returns without pos.returns.create: offline, posted and flagged (ADR 0015 §6).
            result.Accepted(result.ClientId == r1.ClientId ? [PosFlags.ReturnWithoutPermission] : []);
        }

        var sold = synced.Results[1].Data<SaleResultData>();
        Assert.Equal(EInvoiceStatus.Pending, sold.EInvoiceStatus);
        Assert.Equal((EReceiptState.Pending, till.Issued[s1.ClientId].Receipt.Uuid), (sold.EReceipt!.State, sold.EReceipt.Uuid));
        Assert.Equal(EInvoiceStatus.Pending, synced.Results[3].Data<ReturnResultData>().EInvoiceStatus);

        // Stored exactly as sent, chained by receipt number (the return was processed after the later sales, still verified), with deadlines.
        var stored = await StoredAsync(pos);
        var receipts = new[] { s1, s2, r1, s3, s4, s5 };
        Assert.Equal(6, stored.Count);
        for (var i = 0; i < receipts.Length; i++)
        {
            var sent = till.Issued[receipts[i].ClientId];
            var row = stored[i];
            Assert.Equal((receipts[i].ClientId, i + 1L, sent.Receipt.Json, sent.Receipt.Uuid), (row.ReceiptId, row.ChainSequence, row.RawJson, row.Uuid));
            Assert.Equal((EReceiptState.Pending, EReceiptChainStatus.Verified, false, serial), (row.State, row.ChainStatus, row.ArrivedLate, row.PosSerial));
            Assert.Equal(i == 0 ? "" : stored[i - 1].Uuid, row.PreviousUuid);
            Assert.Equal(row.DateTimeIssued.AddHours(24), row.SubmitBy);
            Assert.Equal(EtaReceiptUuid.Compute(row.RawJson!), row.Uuid);
            Assert.Equal(sent.Receipt.Qr, row.QrPayload);
            Assert.Null(row.Issues);
        }

        Assert.Equal(oldest, EtaReceiptJson.Time(stored[0].DateTimeIssued));
        var ret = stored[2];
        Assert.Equal((PosReceiptKind.Return, stored[0].Uuid, SalesDocumentTypes.CreditNote), (ret.Kind, ret.ReferenceUuid, ret.SalesDocumentType));
        var returnReceipt = await pos.Owner.GetAsync($"/api/pos/receipts/{r1.ClientId}").OkJson();
        Assert.Equal(returnReceipt.GetProperty("creditNoteId").GetGuid(), ret.SalesDocumentId);

        // The P12 documents carry the UUID and the QR; P44 reads the e-receipts through the contract and the outbox.
        var document = await pos.ScopeAsync(sp => sp.GetRequiredService<ISalesEInvoices>().FindAsync(SalesDocumentTypes.PosSale, s1.ClientId));
        Assert.Equal((EInvoiceStatus.Pending, stored[0].Uuid, stored[0].QrPayload), (document!.Status, document.AuthorityId, document.QrPayload));
        var pending = await pos.ScopeAsync(sp => sp.GetRequiredService<IPosEReceipts>().ListAsync(new PosEReceiptQuery(pos.CompanyId, [EReceiptState.Pending])));
        Assert.Equal(stored.Select(x => x.Uuid), pending.Select(p => p.Uuid));
        Assert.Equal(till.Issued[s5.ClientId].Receipt.Json, pending[^1].RawJson);
        var events = await pos.ScopeAsync(sp => sp.GetRequiredService<PosDbContext>().Set<OutboxMessage>().AsNoTracking()
            .Where(m => m.Type == typeof(PosEReceiptIssued).FullName).ToListAsync());
        Assert.Equal(6, events.Count);
        var issued = JsonSerializer.Deserialize<PosEReceiptIssued>(Assert.Single(events, m => m.Payload.Contains(r1.ClientId.ToString())).Payload, OutboxExtensions.Json)!;
        Assert.Equal((till.Issued[r1.ClientId].Receipt.Json, ret.Uuid, serial, ret.SubmitBy, "Pending", ret.SalesDocumentId),
            (issued.RawJson, issued.Uuid, issued.PosSerial, issued.SubmitBy, issued.State, issued.SalesDocumentId));
        Assert.Equal(stored[0].Uuid, issued.ReferenceUuid);

        // The chain head is the last receipt by number, in the sync answer and the next bootstrap.
        Assert.Equal((stored[5].Uuid, 6L), (synced.ChainHead!.Uuid, synced.ChainHead.Sequence));
        Assert.Equal(stored[5].Uuid, (await till.BootstrapAsync()).ChainHead!.Uuid);

        // The 80 mm receipt prints the UUID, the QR and the ETA fields the device printed.
        var model = await cashier.GetAsync($"/api/pos/receipts/{s1.ClientId}/print-model").OkJson();
        Assert.Equal((stored[0].Uuid, stored[0].QrPayload), (model.GetProperty("authorityId").GetString(), model.GetProperty("authorityQr").GetString()));
        var printed = model.GetProperty("eReceipt");
        Assert.Equal(("123456789", "0", "4711", serial, "T01-01-000001"), (printed.GetProperty("rin").GetString(), printed.GetProperty("branchCode").GetString(),
            printed.GetProperty("activityCode").GetString(), printed.GetProperty("posSerial").GetString(), printed.GetProperty("receiptNumber").GetString()));
        Assert.StartsWith($"{EtaReceiptQr.PreProductionPortal}/receipts/search/{stored[0].Uuid}/share/{oldest}#Total:", stored[0].QrPayload, StringComparison.Ordinal);
        var pdf = await cashier.GetAsync($"/api/pos/receipts/{s1.ClientId}/print");
        await pdf.EnsureOk();
        Assert.Equal(stored[0].Uuid, (await cashier.GetAsync($"/api/pos/receipts/{s1.ClientId}").OkJson()).GetProperty("eReceipt").GetProperty("uuid").GetString());

        // The screens list them (a cashier their own, oldest first).
        var list = await pos.Owner.GetAsync($"/api/pos/e-receipts?companyId={pos.CompanyId}").OkJson();
        Assert.Equal(6, list.GetArrayLength());
        Assert.Equal(6, (await cashier.GetAsync($"/api/pos/e-receipts?companyId={pos.CompanyId}").OkJson()).GetArrayLength());
        var detail = await pos.Owner.GetAsync($"/api/pos/e-receipts/{stored[0].Id}").OkJson();
        Assert.Equal(till.Issued[s1.ClientId].Receipt.Json, detail.GetProperty("rawJson").GetString());
        Assert.Empty((await pos.Owner.GetAsync($"/api/pos/e-receipts/needs-correction?companyId={pos.CompanyId}").OkJson()).EnumerateArray());

        // A resend replays: nothing stored twice.
        Assert.Equal(PosItemStatus.Duplicate, (await till.SyncOneAsync(s3)).Status);
        Assert.Equal(6, (await StoredAsync(pos)).Count);
    }

    [Fact]
    public async Task A_tampered_uuid_a_broken_chain_and_other_totals_post_flagged_and_wait_for_their_correction()
    {
        var (pos, bread, milk, till, _) = await SetupAsync();
        await till.SyncOneAsync(till.Open(0));
        var (good, _) = till.Sale([(bread, 1m)]);
        (await till.SyncOneAsync(good)).Accepted();

        // A JSON that does not hash to its UUID (changed after it was hashed): posted, flagged, NeedsCorrection.
        var (tampered, _) = till.Sale([(bread, 2m)], sent: r => r with { Json = r.Json.Replace("صنف BREAD", "صنف BREAD معدل", StringComparison.Ordinal) });
        (await till.SyncOneAsync(tampered)).Accepted(PosFlags.EReceiptUuidMismatch);

        // A previousUUID that is not the receipt before it.
        till.PreviousUuid = new string('a', 64);
        var (broken, _) = till.Sale([(milk, 1m)]);
        (await till.SyncOneAsync(broken)).Accepted(PosFlags.EReceiptChainBroken);

        // Built from other prices than the sale's (a stale snapshot): its totals are not what was posted.
        var (stale, _) = till.Sale([(bread, 1m)], etaPriceDelta: 1m);
        (await till.SyncOneAsync(stale)).Accepted(PosFlags.EReceiptTotalsMismatch);

        // A sale with no e-receipt at all, and one whose person buyer needs an id above the threshold.
        var (missing, _) = till.Sale([(bread, 1m)], eReceipt: false);
        (await till.SyncOneAsync(missing)).Accepted(PosFlags.EReceiptMissing);
        var (anonymous, _) = till.Sale([(milk, 1m)], eta: r => r with { Buyer = new EtaReceiptBuyer { Type = EtaReceiptTypes.BuyerBusiness } });
        (await till.SyncOneAsync(anonymous)).Accepted(PosFlags.EReceiptInvalid);

        // Every sale posted (stock and books), only the good one is ready for P44.
        Assert.Equal(1_000m - 1m - 2m - 1m - 1m, await pos.Sa.Inv.OnHandAsync(bread));
        var stored = (await StoredAsync(pos)).ToDictionary(e => e.ReceiptId);
        Assert.Equal(EReceiptState.Pending, stored[good.ClientId].State);
        Assert.Contains("uuidMismatch", stored[tampered.ClientId].IssueCodes);
        Assert.Equal((EReceiptChainStatus.Broken, EReceiptState.NeedsCorrection), (stored[broken.ClientId].ChainStatus, stored[broken.ClientId].State));
        Assert.Contains(stored[stale.ClientId].IssueCodes, i => i.StartsWith("totals:", StringComparison.Ordinal));
        Assert.Equal((null, "missing"), (stored[missing.ClientId].Uuid, stored[missing.ClientId].IssueCodes.Single()));
        Assert.Contains("field:buyer.id:TAX_ETA_BUYER_ID_REQUIRED", stored[anonymous.ClientId].IssueCodes);
        Assert.Equal(EReceiptChainStatus.Verified, stored[stale.ClientId].ChainStatus);

        var listed = await pos.Owner.GetAsync($"/api/pos/e-receipts/needs-correction?companyId={pos.CompanyId}").OkJson();
        Assert.Equal(new[] { tampered.ClientId, broken.ClientId, stale.ClientId, missing.ClientId, anonymous.ClientId }.Order(),
            listed.EnumerateArray().Select(x => x.GetProperty("receiptId").GetGuid()).Order());
        var flagged = await pos.Owner.GetAsync($"/api/pos/receipts/{broken.ClientId}").OkJson();
        Assert.Contains(PosFlags.EReceiptChainBroken, flagged.GetProperty("flags").EnumerateArray().Select(f => f.GetString()));

        // P44's correction: the content fixed, a new UUID, the same previousUUID, referenceOldUUID = the UUID the consumer has; 96 hours to send it.
        var original = stored[tampered.ClientId];
        var corrected = EtaReceiptCorrection.Prepare(original.RawJson!, original.Uuid!,
            json => json["itemData"]![0]!["description"] = till.Snapshot.Catalog.Changed.Single(i => i.Id == bread).NameAr);
        var correction = await pos.ScopeAsync(sp => sp.GetRequiredService<IPosEReceipts>().RecordCorrectionAsync(original.Id, corrected.Json));
        Assert.Equal((corrected.Uuid, original.PreviousUuid, original.Uuid, EReceiptState.Pending, original.Id),
            (correction.Uuid, correction.PreviousUuid, correction.ReferenceOldUuid, correction.State, correction.CorrectionOfId));
        Assert.Equal(original.DateTimeIssued.AddHours(96), correction.SubmitBy);
        var after = await pos.ScopeAsync(sp => sp.GetRequiredService<IPosEReceipts>().FindAsync(original.Id));
        Assert.Equal((EReceiptState.Corrected, correction.Id), (after!.State, after.CorrectedById));
        var wrongPlace = EtaReceiptCorrection.Prepare(original.RawJson!, original.Uuid!, json => json["header"]!["receiptNumber"] = "X");
        var moved = wrongPlace.Json.Replace(original.PreviousUuid!, new string('b', 64), StringComparison.Ordinal);
        var refused = await Assert.ThrowsAsync<Makhazin.SharedKernel.ApiException>(() =>
            pos.ScopeAsync(sp => sp.GetRequiredService<IPosEReceipts>().RecordCorrectionAsync(original.Id, EtaReceiptUuid.Seal(moved).Json)));
        Assert.Equal(PosErrorCodes.EReceiptInvalid, refused.Code);

        // Online, the till builds it again while the customer waits: refused, nothing posted.
        var (online, _) = till.Sale([(bread, 1m)], offline: false, sent: r => r with { Uuid = new string('c', 64) });
        (await till.SyncOneAsync(online)).Is(PosItemStatus.Refused, PosErrorCodes.EReceiptUuidMismatch);
        var (onlineMissing, _) = till.Sale([(bread, 1m)], offline: false, eReceipt: false);
        (await till.SyncOneAsync(onlineMissing)).Is(PosItemStatus.Refused, PosErrorCodes.EReceiptRequired);
        Assert.Equal(1_000m - 5m, await pos.Sa.Inv.OnHandAsync(bread));
    }

    // ---------------------------------------------------------------------------------------------
    // Deadlines and alerts
    // ---------------------------------------------------------------------------------------------

    [Fact]
    public async Task The_branch_is_alerted_at_12_and_20_hours_when_the_deadline_passes_for_late_arrivals_and_for_corrections_nearing_96_hours()
    {
        var (pos, bread, _, till, _) = await SetupAsync();
        await till.SyncOneAsync(till.Open(0));

        // Two receipts made 30 hours ago reach the server now: past their deadline, Late (one of them also needs a correction).
        till.EtaClock = DateTimeOffset.UtcNow.AddHours(-30);
        var (late, _) = till.Sale([(bread, 1m)]);
        (await till.SyncOneAsync(late)).Accepted(PosFlags.EReceiptLate);
        var (lateWrong, _) = till.Sale([(bread, 1m)], etaPriceDelta: 1m);
        (await till.SyncOneAsync(lateWrong)).Accepted(PosFlags.EReceiptLate, PosFlags.EReceiptTotalsMismatch);
        var stored = (await StoredAsync(pos)).ToDictionary(e => e.ReceiptId);
        Assert.Equal((EReceiptState.Late, true), (stored[late.ClientId].State, stored[late.ClientId].ArrivedLate));
        Assert.Equal(EReceiptState.NeedsCorrection, stored[lateWrong.ClientId].State);

        // The till still holds three receipts, the oldest issued at T (its heartbeat).
        var t = DateTimeOffset.UtcNow.AddHours(-1);
        var beat = await till.HeartbeatAsync(3, t, "Makhazin PWA / Chrome 131", "Windows 11");
        Assert.Equal((0, t.AddHours(24), EtaPosState.Pending), (beat.AlertLevel, beat.SubmitBy, beat.EtaState));
        var device = (await pos.Owner.GetAsync($"/api/pos/devices/{till.DeviceId}").OkJson()).GetProperty("device");
        Assert.Equal(("Makhazin PWA / Chrome 131", "Windows 11", 3), (device.GetProperty("etaModel").GetString(), device.GetProperty("etaOsVersion").GetString(),
            device.GetProperty("pendingReceipts").GetInt32()));

        async Task<int> RunAsync(DateTimeOffset now)
        {
            await using var jobs = Factory.Services.CreateAsyncScope();
            return await jobs.ServiceProvider.GetRequiredService<EReceiptAlertsJob>().RunForTenantAsync(pos.Sa.Pu.Tr.Bp.Tenant.TenantId, now, CancellationToken.None);
        }

        // Before 12 hours: only the late arrivals (one alert for the device: a Late Submission Request covers them).
        await RunAsync(t.AddHours(11.9));
        Assert.Empty(await NotificationsAsync(pos, EReceiptAlerts.Deadline));
        var lateAlert = Assert.Single(await NotificationsAsync(pos, EReceiptAlerts.Late));
        await RunAsync(t.AddHours(12.1));
        Assert.Single(await NotificationsAsync(pos, EReceiptAlerts.Deadline));
        await RunAsync(t.AddHours(13));
        Assert.Single(await NotificationsAsync(pos, EReceiptAlerts.Deadline));
        await RunAsync(t.AddHours(20.1));
        Assert.Equal(2, (await NotificationsAsync(pos, EReceiptAlerts.Deadline)).Count);
        await RunAsync(t.AddHours(20.5));
        Assert.Equal(2, (await NotificationsAsync(pos, EReceiptAlerts.Deadline)).Count);
        Assert.Single(await NotificationsAsync(pos, EReceiptAlerts.Late));
        Assert.Empty(await NotificationsAsync(pos, EReceiptAlerts.CorrectionDue));

        // A day before the 96-hour limit of the receipt that needs a correction; and the deadline of the oldest unsynced receipt itself.
        await RunAsync(stored[lateWrong.ClientId].DateTimeIssued.AddHours(73));
        Assert.Single(await NotificationsAsync(pos, EReceiptAlerts.CorrectionDue));
        Assert.Equal(3, (await NotificationsAsync(pos, EReceiptAlerts.Deadline)).Count);
        Assert.Equal(0, await RunAsync(stored[lateWrong.ClientId].DateTimeIssued.AddHours(80)));

        // The queue drained (the next sync reports it): a new oldest starts again from 0.
        await till.SyncAsync(new PosQueueStatus(0, null));
        Assert.Equal(0, (await pos.Owner.GetAsync($"/api/pos/devices/{till.DeviceId}").OkJson()).GetProperty("device").GetProperty("pendingReceipts").GetInt32());
        Assert.Contains("Late", lateAlert.GetRawText(), StringComparison.Ordinal);
    }

    // ---------------------------------------------------------------------------------------------
    // Devices: the chain head after a reinstall, activation, returns of unsynced sales
    // ---------------------------------------------------------------------------------------------

    [Fact]
    public async Task A_reinstalled_till_continues_its_chain_from_the_server_and_a_return_of_an_unsynced_sale_waits_for_it()
    {
        var (pos, bread, milk, till, cashier) = await SetupAsync();
        await till.SyncOneAsync(till.Open(0));
        var (s1, _) = till.Sale([(bread, 1m)]);
        var (s2, _) = till.Sale([(milk, 1m)]);
        await till.SyncAsync(s1, s2);

        // The PWA's storage is wiped: the same device (id and key) starts again from the server's numbers and chain head.
        var again = new Till(pos, pos.DeviceClient(cashier, till.DeviceId, till.Key), till.DeviceId, till.Code, till.Key);
        var snapshot = await again.BootstrapAsync();
        Assert.Equal((till.Issued[s2.ClientId].Receipt.Uuid, "T01-01-000002", 2L, 3L),
            (snapshot.ChainHead!.Uuid, snapshot.ChainHead.ReceiptNumber, snapshot.ChainHead.Sequence, snapshot.Numbers.NextReceipt));
        Assert.Equal(snapshot.ChainHead.Uuid, again.PreviousUuid);
        Assert.Equal(snapshot.ChainHead.Uuid, (await again.HeartbeatAsync(0, null)).ChainHead!.Uuid);
        again.Resume(snapshot.OpenShift!);

        // Its next sale, made offline, and a return of it synced before the sale itself: the return waits (retried, never rejected).
        var (s3, _) = again.Sale([(bread, 2m)]);
        var r3 = again.Return(s3.ClientId, [(1, 1m)], 11.4m);
        (await again.SyncOneAsync(r3)).Is(PosItemStatus.Failed, PosErrorCodes.OriginalNotSynced);
        (await again.SyncOneAsync(s3)).Accepted();
        (await again.SyncOneAsync(r3)).Accepted(PosFlags.ReturnWithoutPermission);
        var stored = await StoredAsync(pos);
        Assert.Equal(4, stored.Count);
        Assert.All(stored, e => Assert.Equal((EReceiptChainStatus.Verified, EReceiptState.Pending), (e.ChainStatus, e.State)));
        Assert.Equal((stored[1].Uuid, stored[2].Uuid), (stored[2].PreviousUuid, stored[3].ReferenceUuid));

        // The ETA POS: activated by an admin (P44 will do it through the ETA), deactivated with the device, its serial never reused.
        var activated = await pos.Owner.PostJson($"/api/pos/devices/{till.DeviceId}/eta/activate", new { }).OkJson();
        Assert.Equal("Active", activated.GetProperty("etaState").GetString());
        var delta = JsonSerializer.Deserialize<PosSnapshotDto>((await again.Http.GetAsync($"/api/pos/device/delta?cursor={snapshot.Cursor}").OkJson()).GetRawText(),
            TestApi.JsonOptions)!;
        Assert.Equal(EtaPosState.Active, delta.EReceipt!.PosState);
        var serial = activated.GetProperty("etaSerial").GetString();
        var revoked = await pos.Owner.PostJson($"/api/pos/devices/{till.DeviceId}/revoke", new { reason = "Replaced" }).OkJson();
        Assert.Equal(("Deactivated", serial), (revoked.GetProperty("etaState").GetString(), revoked.GetProperty("etaSerial").GetString()));
        await pos.Owner.PostJson($"/api/pos/devices/{till.DeviceId}/eta/activate", new { }).ExpectError(409, PosErrorCodes.DeviceRevoked);
        var replacement = await pos.TillAsync(cashier, "Till 2");
        var next = (await pos.Owner.GetAsync($"/api/pos/devices/{replacement.DeviceId}").OkJson()).GetProperty("device");
        Assert.NotEqual(serial, next.GetProperty("etaSerial").GetString());
        Assert.Null((await replacement.BootstrapAsync()).ChainHead);
    }

    // ---------------------------------------------------------------------------------------------
    // Settings, other countries, isolation
    // ---------------------------------------------------------------------------------------------

    [Fact]
    public async Task The_company_settings_keep_the_eta_credentials_encrypted_and_a_saudi_company_is_untouched()
    {
        var pos = await PosFx.SetupAsync(Factory);
        var owner = pos.Owner;
        var settings = await owner.GetAsync($"/api/tax/e-receipts/settings?companyId={pos.CompanyId}").OkJson();
        Assert.Equal((false, false, EtaReceiptQr.ProductionPortal, 150_000m), (settings.GetProperty("applies").GetBoolean(), settings.GetProperty("hasCredentials").GetBoolean(),
            settings.GetProperty("effectivePortalUrl").GetString(), settings.GetProperty("buyerIdThreshold").GetDecimal()));
        var issues = settings.GetProperty("branches")[0].GetProperty("issues").EnumerateArray().Select(i => i.GetProperty("field").GetString()).ToList();
        Assert.Contains("seller.branchCode", issues);
        await owner.PutJson($"/api/tax/e-receipts/settings?companyId={pos.CompanyId}", new { enabled = true, rin = "12" }).ExpectError(400, "VALIDATION_FAILED");
        await owner.PutJson($"/api/tax/e-receipts/settings?companyId={pos.CompanyId}", new { enabled = true, portalUrl = "ftp://x" }).ExpectError(400, "VALIDATION_FAILED");
        await pos.EnableEReceiptsAsync(threshold: 50_000m);
        settings = await owner.GetAsync($"/api/tax/e-receipts/settings?companyId={pos.CompanyId}").OkJson();
        Assert.Equal((true, "2026-11-01", 50_000m), (settings.GetProperty("applies").GetBoolean(), settings.GetProperty("enabledFrom").GetString(),
            settings.GetProperty("buyerIdThreshold").GetDecimal()));
        Assert.Empty(settings.GetProperty("branches")[0].GetProperty("issues").EnumerateArray());
        var profile = await owner.GetAsync($"/api/tax/e-receipts/profile?companyId={pos.CompanyId}&branchId={pos.BranchId}").OkJson();
        Assert.Equal("123456789", profile.GetProperty("seller").GetProperty("rin").GetString());

        // The ERP channel's client id and secret: write-only, encrypted with Data Protection, readable only by the Tax module (P44).
        const string secret = "s3cr3t-value-of-the-eta-erp-channel";
        await (await owner.PutJson($"/api/tax/e-receipts/credentials?companyId={pos.CompanyId}", new { clientId = "client-0042-xyz", clientSecret = secret })).EnsureOk();
        settings = await owner.GetAsync($"/api/tax/e-receipts/settings?companyId={pos.CompanyId}").OkJson();
        Assert.Equal((true, "cli…yz"), (settings.GetProperty("hasCredentials").GetBoolean(), settings.GetProperty("clientIdHint").GetString()));
        Assert.DoesNotContain(secret, settings.GetRawText(), StringComparison.Ordinal);
        var row = await pos.ScopeAsync(sp => sp.GetRequiredService<TaxDbContext>().EReceiptSettings.AsNoTracking().SingleAsync(s => s.CompanyId == pos.CompanyId));
        Assert.DoesNotContain(secret, row.ClientSecretProtected!, StringComparison.Ordinal);
        Assert.DoesNotContain("client-0042-xyz", row.ClientIdProtected!, StringComparison.Ordinal);
        var credentials = await pos.ScopeAsync(sp => sp.GetRequiredService<EtaReceiptSettingsService>().CredentialsAsync(pos.CompanyId, CancellationToken.None));
        Assert.Equal(("client-0042-xyz", secret), (credentials!.ClientId, credentials.ClientSecret));
        var audit = await pos.ScopeAsync(sp => sp.GetRequiredService<TaxDbContext>().Set<AuditEntry>().AsNoTracking().Where(x => x.EntityId == row.Id.ToString())
            .Select(x => x.Changes).ToListAsync());
        Assert.NotEmpty(audit);
        Assert.All(audit, changes => Assert.DoesNotContain(secret, changes ?? "", StringComparison.Ordinal));
        await (await owner.DeleteAsync($"/api/tax/e-receipts/credentials?companyId={pos.CompanyId}")).EnsureOk();
        Assert.False((await owner.GetAsync($"/api/tax/e-receipts/settings?companyId={pos.CompanyId}").OkJson()).GetProperty("hasCredentials").GetBoolean());

        // Saudi Arabia: ZATCA's offline simplified invoices are P45; nothing of D11 applies.
        var sa = await PosFx.SetupAsync(Factory, country: "SA");
        await sa.Owner.PutJson($"/api/tax/e-receipts/settings?companyId={sa.CompanyId}", new { enabled = true }).ExpectError(409, TaxErrorCodes.EtaNotEgypt);
        await sa.Owner.PutJson($"/api/tax/e-receipts/credentials?companyId={sa.CompanyId}", new { clientId = "a", clientSecret = "b" }).ExpectError(409, TaxErrorCodes.EtaNotEgypt);
        var dates = await sa.ItemAsync("DATES", 23m);
        var (_, _, cashier) = await sa.UserAsync(SystemRoles.Cashier);
        var till = await sa.TillAsync(cashier);
        var snapshot = await till.BootstrapAsync();
        Assert.Null(snapshot.EReceipt);
        Assert.Null(snapshot.ChainHead);
        await till.SyncOneAsync(till.Open(0));
        var (sale, _) = till.Sale([(dates, 1m)]);
        var foreign = sale with { Sale = sale.Sale! with { EReceipt = new EReceiptItem("{\"header\":{}}", new string('d', 64)) } };
        var result = await till.SyncOneAsync(foreign);
        result.Accepted();
        Assert.Equal(EInvoiceStatus.NotRequired, result.Data<SaleResultData>().EInvoiceStatus);
        Assert.Null(result.Data<SaleResultData>().EReceipt);
        Assert.Empty(await StoredAsync(sa));
        Assert.Equal(0, (await till.HeartbeatAsync(0, null)).AlertLevel);
    }

    [Fact]
    public async Task Another_tenant_sees_nothing_of_a_tenants_e_receipts()
    {
        var (a, bread, _, till, _) = await SetupAsync();
        await till.SyncOneAsync(till.Open(0));
        var (sale, _) = till.Sale([(bread, 1m)]);
        (await till.SyncOneAsync(sale)).Accepted();
        var stored = Assert.Single(await StoredAsync(a));
        await (await a.Owner.PutJson($"/api/tax/e-receipts/credentials?companyId={a.CompanyId}", new { clientId = "client-a", clientSecret = "secret-a" })).EnsureOk();

        var b = await PosFx.SetupAsync(Factory);
        var other = b.Owner;
        await other.GetAsync($"/api/pos/e-receipts/{stored.Id}").ExpectError(404, PosErrorCodes.EReceiptNotFound);
        Assert.Empty((await other.GetAsync($"/api/pos/e-receipts?companyId={a.CompanyId}").OkJson()).EnumerateArray());
        Assert.Empty((await other.GetAsync($"/api/pos/e-receipts/needs-correction?companyId={a.CompanyId}").OkJson()).EnumerateArray());
        await other.PostJson($"/api/pos/devices/{till.DeviceId}/eta/activate", new { }).ExpectError(404, PosErrorCodes.DeviceNotFound);
        await other.GetAsync($"/api/tax/e-receipts/settings?companyId={a.CompanyId}").ExpectError(404, "COMPANY_NOT_FOUND");
        await other.PutJson($"/api/tax/e-receipts/credentials?companyId={a.CompanyId}", new { clientId = "x", clientSecret = "y" }).ExpectError(404, "COMPANY_NOT_FOUND");
        Assert.Empty(await b.ScopeAsync(sp => sp.GetRequiredService<PosDbContext>().EReceipts.AsNoTracking().ToListAsync()));
        Assert.Empty(await b.ScopeAsync(sp => sp.GetRequiredService<TaxDbContext>().EReceiptSettings.AsNoTracking().ToListAsync()));
        Assert.Null(await b.ScopeAsync(sp => sp.GetRequiredService<IPosEReceipts>().FindAsync(stored.Id)));
        Assert.Empty(await b.ScopeAsync(sp => sp.GetRequiredService<IPosEReceipts>().ListAsync(new PosEReceiptQuery(a.CompanyId))));

        // A's device with B's session finds no device, for the heartbeat too.
        var (_, _, cashierB) = await b.UserAsync(SystemRoles.Cashier);
        using var crossed = b.DeviceClient(cashierB, till.DeviceId, till.Key);
        await crossed.PostJson("/api/pos/device/heartbeat", new { pending = 1 }).ExpectError(403, PosErrorCodes.DeviceNotFound);
    }
}
