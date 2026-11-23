using System.Text.Json;
using Makhazin.BuildingBlocks.Data;
using Makhazin.BuildingBlocks.Security;
using Makhazin.Modules.Accounting.Contracts;
using Makhazin.Modules.Identity.Contracts;
using Makhazin.Modules.Organization.Contracts;
using Makhazin.Modules.Pos.Contracts;
using Makhazin.Modules.Pos.Domain;
using Makhazin.Modules.Pos.Infrastructure;
using Makhazin.Modules.Sales.Contracts;
using Makhazin.Modules.Treasury.Contracts;
using Makhazin.SharedKernel;
using Microsoft.EntityFrameworkCore;

namespace Makhazin.Modules.Pos.Application;

/// <summary>A supervisor's close of a shift from the back office: a shift left open (its device lost), or a close waiting for items that never come.</summary>
/// <param name="Counts">Required to close an open shift (the cash count); a waiting close keeps the counts its till sent.</param>
public sealed record ForceCloseRequest(string Reason, IReadOnlyList<CountItem>? Counts = null);

/// <summary>
/// Shifts (ADR 0015 §2): one open shift per device (a filtered unique index; with "one shift at a time" also per terminal, checked online), a
/// float, cash in and out with a reason (the cashier's payout limit, or a supervisor), and the close: the counts and the items the till made are
/// declared; the close finishes when the server has them all — posting the shift summary (ledger per shift), the cash movements it deferred,
/// and the variance of each counted tender against Cash differences — then the shift-closed event.
/// </summary>
public sealed class ShiftService(
    PosDbContext db,
    IPosSales sales,
    IJournalPoster poster,
    ITreasuryPostings postings,
    ITreasuryAccounts treasury,
    IPostingSetup setup,
    IUserPermissions permissions,
    IRoleLimits limits,
    ITenantUserDirectory users,
    IOrganizationDirectory organization,
    OverrideVerifier overrides,
    PosSettingsService settings,
    PosAlerts alerts,
    IRequestInfo request,
    ICurrentUser user,
    TimeProvider time)
{
    public const string CloseStep = "close";

    /// <summary>The shift of an item, locked for the rest of the transaction; it must be the device's.</summary>
    public async Task<Shift> LockAsync(ItemContext x, Guid shiftId, CancellationToken ct)
    {
        var shift = await LockAsync(shiftId, ct) ?? throw ApiException.BadRequest(PosErrorCodes.ShiftNotFound, details: new { shiftId });
        if (shift.DeviceId != x.Device.Id)
        {
            throw ApiException.BadRequest(PosErrorCodes.ShiftDeviceMismatch, details: new { shiftId });
        }

        return shift;
    }

    public async Task<Shift?> LockAsync(Guid shiftId, CancellationToken ct) =>
        await db.Shifts.FromSqlRaw("SELECT * FROM [pos].[Shifts] WITH (UPDLOCK, ROWLOCK) WHERE [Id] = {0}", shiftId).FirstOrDefaultAsync(ct);

    public async Task<SyncItemResult> OpenAsync(ItemContext x, ShiftOpenItem o, CancellationToken ct)
    {
        if (!DeviceNumbering.Belongs(o.Number?.Trim(), x.Device.Code, PosNumberKind.Shift, out var sequence))
        {
            throw ApiException.BadRequest(PosErrorCodes.NumberInvalid, details: new { number = o.Number, prefix = x.Device.Code });
        }

        if (o.OpeningFloat < 0)
        {
            throw ApiException.BadRequest(PosErrorCodes.Malformed, details: new { openingFloat = o.OpeningFloat });
        }

        var cashier = o.CashierId ?? user.RequireUserId();
        if (!await users.IsActiveAsync(cashier, ct))
        {
            x.Rule(PosFlags.CashierInactive, ErrorCodes.PermissionDenied, new { cashier }, 403);
        }
        else if (!await permissions.HasAsync(cashier, Permissions.Key(PosModule.Shifts, PermissionAction.Create), ct))
        {
            x.Rule(PosFlags.CashierInactive, ErrorCodes.PermissionDenied, new { permission = Permissions.Key(PosModule.Shifts, PermissionAction.Create) }, 403);
        }

        await PosLocks.AcquireAsync(db, $"pos.device:{x.Device.Id:N}", ct);
        if (await db.Shifts.AnyAsync(s => s.DeviceId == x.Device.Id && s.Status == PosShiftStatus.Open, ct))
        {
            throw ApiException.Conflict(PosErrorCodes.ShiftAlreadyOpen);
        }

        if (x.Terminal.OneShiftAtATime)
        {
            await PosLocks.AcquireAsync(db, $"pos.terminal:{x.Terminal.Id:N}", ct);
            if (await db.Shifts.AnyAsync(s => s.TerminalId == x.Terminal.Id && s.Status == PosShiftStatus.Open, ct))
            {
                x.Rule(PosFlags.ConcurrentShift, PosErrorCodes.TerminalShiftOpen);
            }
        }

        var number = o.Number!.Trim();
        if (await db.Shifts.AnyAsync(s => s.Number == number, ct))
        {
            throw ApiException.BadRequest(PosErrorCodes.NumberInvalid, details: new { number, taken = true });
        }

        var shift = new Shift
        {
            Id = x.Item.ClientId, Number = number, TerminalId = x.Terminal.Id, DeviceId = x.Device.Id, CompanyId = x.Terminal.CompanyId, BranchId = x.Terminal.BranchId,
            CashierId = cashier, Status = PosShiftStatus.Open, GlMode = x.Settings.GlMode, CurrencyCode = x.Company.BaseCurrency, OpeningFloat = o.OpeningFloat,
            OpenedAt = x.Item.CreatedAt, OpenSyncedAt = time.GetUtcNow(), OpenedOffline = x.Offline, Notes = PosText.Trim(o.Notes, 1000), Flags = PosText.Flags(x.Flags),
        };
        db.Shifts.Add(shift);
        await DeviceCounters.ShiftAsync(db, x.Device.Id, sequence, ct);
        await db.SaveChangesAsync(ct);
        return PosItemProcessor.Accepted(x, new ShiftOpenResultData(shift.Id, shift.Number, shift.GlMode, shift.OpeningFloat));
    }

    public async Task<SyncItemResult> CloseAsync(ItemContext x, ShiftCloseItem c, CancellationToken ct)
    {
        var shift = await LockAsync(x, c.ShiftId, ct);
        if (shift.Status != PosShiftStatus.Open)
        {
            throw ApiException.BadRequest(PosErrorCodes.ShiftNotOpen, details: new { status = shift.Status.ToString() });
        }

        var cash = x.Terminal.PaymentMethods.First(m => m.Kind == PosPaymentKind.Cash && m.IsActive);
        if (c.Counts is null || c.Counts.Any(k => k.Counted < 0) || c.Counts.All(k => !string.Equals(k.MethodKey, cash.Key, StringComparison.OrdinalIgnoreCase))
            || c.VoidedReceipts < 0)
        {
            throw ApiException.BadRequest(PosErrorCodes.Malformed, details: new { counts = "the cash count is required" });
        }

        foreach (var count in c.Counts.Where(k => x.Terminal.PaymentMethods.All(m => !string.Equals(m.Key, k.MethodKey, StringComparison.OrdinalIgnoreCase))))
        {
            throw ApiException.BadRequest(PosErrorCodes.PaymentMethodUnknown, details: new { methodKey = count.MethodKey });
        }

        shift.Status = PosShiftStatus.Closing;
        shift.ClosedAt = x.Item.CreatedAt;
        shift.CloseSyncedAt = time.GetUtcNow();
        shift.ClosedBy = user.UserId;
        shift.VoidedReceipts = c.VoidedReceipts;
        shift.VoidedAmount = c.VoidedAmount;
        shift.CloseNotes = PosText.Trim(c.Notes, 1000);
        shift.DeclaredCounts = JsonSerializer.Serialize(c.Counts.GroupBy(k => k.MethodKey.Trim().ToLowerInvariant()).ToDictionary(g => g.Key, g => g.Last().Counted),
            PosJson.Options);
        shift.DeclaredItems = JsonSerializer.Serialize((c.ReceiptIds ?? []).Concat(c.CashMovementIds ?? []).Distinct().ToList(), PosJson.Options);
        await db.SaveChangesAsync(ct);
        return await CloseStatusAsync(x.Item, shift.Id, ct, x.Flags);
    }

    /// <summary>A close's state now: finished when its declared items are all here, else pending with the missing ids.</summary>
    public async Task<SyncItemResult> CloseStatusAsync(SyncItem item, Guid shiftId, CancellationToken ct, List<string>? flags = null)
    {
        var shift = await LockAsync(shiftId, ct) ?? throw ApiException.BadRequest(PosErrorCodes.ShiftNotFound);
        if (shift.Status == PosShiftStatus.Closing)
        {
            await TryFinishAsync(shift.Id, ct);
        }

        var missing = shift.Status == PosShiftStatus.Closed ? [] : await MissingAsync(shift, ct);
        var counts = await db.ShiftCounts.AsNoTracking().Where(k => k.ShiftId == shift.Id && k.Kind == PosPaymentKind.Cash).FirstOrDefaultAsync(ct);
        var data = new ShiftCloseResultData(shift.Id, shift.Number, shift.Status, counts?.Expected, counts?.Counted, counts?.Variance, missing);
        return new SyncItemResult(item.ClientId, item.Kind, shift.Status == PosShiftStatus.Closed ? PosItemStatus.Accepted : PosItemStatus.Pending,
            shift.Status == PosShiftStatus.Closed ? null : PosErrorCodes.CloseWaiting, null, null, (flags ?? []).Distinct().ToList(),
            JsonSerializer.SerializeToElement(data, PosJson.Options));
    }

    /// <summary>Finishes a closing shift once the server has every item its close declared (a late item calls it).</summary>
    public async Task TryFinishAsync(Guid shiftId, CancellationToken ct)
    {
        var shift = await LockAsync(shiftId, ct);
        if (shift is not { Status: PosShiftStatus.Closing })
        {
            return;
        }

        var missing = await MissingAsync(shift, ct);
        shift.MissingItems = missing.Count == 0 ? null : JsonSerializer.Serialize(missing, PosJson.Options);
        if (missing.Count == 0)
        {
            await FinalizeAsync(shift, null, forced: false, ct);
        }

        await db.SaveChangesAsync(ct);
    }

    private async Task<IReadOnlyList<Guid>> MissingAsync(Shift shift, CancellationToken ct)
    {
        var declared = JsonSerializer.Deserialize<List<Guid>>(shift.DeclaredItems ?? "[]", PosJson.Options) ?? [];
        if (declared.Count == 0)
        {
            return [];
        }

        var receipts = await db.Receipts.Where(r => r.ShiftId == shift.Id).Select(r => r.Id).ToListAsync(ct);
        var movements = await db.CashMovements.Where(m => m.ShiftId == shift.Id).Select(m => m.Id).ToListAsync(ct);
        return declared.Except(receipts).Except(movements).ToList();
    }

    /// <summary>
    /// A supervisor closes a shift from the back office (<c>pos.shifts.approve</c>): an open one with the counts given (its device was lost), or
    /// a close waiting for items with the counts its till sent; whatever arrives later is posted on its own (<see cref="PosFlags.AfterShiftClose"/>).
    /// </summary>
    public async Task<Shift> ForceAsync(Guid shiftId, ForceCloseRequest r, CancellationToken ct)
    {
        var shift = await LockAsync(shiftId, ct) ?? throw ApiException.NotFound();
        var terminal = await db.Terminals.Include(t => t.PaymentMethods).IgnoreQueryFilters([QueryFilters.SoftDelete]).FirstAsync(t => t.Id == shift.TerminalId, ct);
        if (shift.Status == PosShiftStatus.Closed)
        {
            throw ApiException.Conflict(PosErrorCodes.ShiftNotOpen, details: new { status = shift.Status.ToString() });
        }

        var reason = PosText.Required(r.Reason, 500, "reason");
        if (shift.Status == PosShiftStatus.Open)
        {
            var cash = terminal.PaymentMethods.First(m => m.Kind == PosPaymentKind.Cash && m.IsActive);
            if (r.Counts is null || r.Counts.All(k => !string.Equals(k.MethodKey, cash.Key, StringComparison.OrdinalIgnoreCase)) || r.Counts.Any(k => k.Counted < 0))
            {
                throw ApiException.Validation("counts", "CASH_COUNT_REQUIRED");
            }

            shift.ClosedAt = time.GetUtcNow();
            shift.CloseSyncedAt = shift.ClosedAt;
            shift.DeclaredCounts = JsonSerializer.Serialize(r.Counts.GroupBy(k => k.MethodKey.Trim().ToLowerInvariant()).ToDictionary(g => g.Key, g => g.Last().Counted),
                PosJson.Options);
        }

        shift.Status = PosShiftStatus.Closing;
        shift.ClosedBy = user.UserId;
        shift.CloseNotes = PosText.Join(shift.CloseNotes, reason);
        await FinalizeAsync(shift, terminal, forced: true, ct);
        await db.SaveChangesAsync(ct);
        return shift;
    }

    /// <summary>
    /// The close's postings (ADR 0015 §6): the shift summary of a ledger summarized per shift (Sales posts the deferred receipts under the shift),
    /// the cash movements it held back, then one entry of the variances: per counted tender, the account (Cash, Card clearing) against Cash differences.
    /// </summary>
    private async Task FinalizeAsync(Shift shift, Terminal? terminal, bool forced, CancellationToken ct)
    {
        terminal ??= await db.Terminals.Include(t => t.PaymentMethods).IgnoreQueryFilters([QueryFilters.SoftDelete]).FirstAsync(t => t.Id == shift.TerminalId, ct);
        var company = await organization.FindCompanyAsync(shift.CompanyId, ct) ?? throw ApiException.NotFound(OrganizationErrorCodes.CompanyNotFound);
        var receipts = await db.Receipts.Include(r => r.Payments).Where(r => r.ShiftId == shift.Id).ToListAsync(ct);
        if (shift.GlMode == PosGlMode.PerShift)
        {
            var saleIds = receipts.Where(r => r.Kind == PosReceiptKind.Sale && r.JournalDeferred).Select(r => r.Id).ToList();
            var noteIds = receipts.Where(r => r.Kind == PosReceiptKind.Return && r.JournalDeferred && r.CreditNoteId is not null).Select(r => r.CreditNoteId!.Value).ToList();
            if (saleIds.Count + noteIds.Count > 0)
            {
                await sales.PostSummaryAsync(new PosSummaryRequest(PosSourceTypes.Shift, shift.Id, shift.Number, saleIds, noteIds,
                    $"ملخص وردية {shift.Number} | Shift summary {shift.Number}"), ct);
            }

            foreach (var receipt in receipts.Where(r => r.JournalDeferred))
            {
                receipt.JournalDeferred = false;
            }
        }

        var movements = await db.CashMovements.Where(m => m.ShiftId == shift.Id).OrderBy(m => m.MadeAt).ToListAsync(ct);
        foreach (var movement in movements.Where(m => !m.Posted))
        {
            await PostMovementAsync(movement, terminal, company, ct);
        }

        var closedOn = PosText.Date(shift.ClosedAt ?? time.GetUtcNow(), company.TimeZone);
        var declared = JsonSerializer.Deserialize<Dictionary<string, decimal>>(shift.DeclaredCounts ?? "{}", PosJson.Options) ?? [];
        var totals = Totals(shift, terminal, receipts, movements, declared);
        var lines = new List<JournalLineRequest>();
        var prepared = new List<PreparedTreasuryMovement>();
        Guid? differences = null;
        foreach (var m in totals.Methods)
        {
            var method = terminal.PaymentMethods.FirstOrDefault(p => p.Key == m.MethodKey);
            if (method is null)
            {
                continue;
            }

            db.ShiftCounts.Add(new ShiftCount
            {
                ShiftId = shift.Id, MethodKey = m.MethodKey, Kind = m.Kind, TreasuryAccountId = method.TreasuryAccountId, Expected = m.Expected, Counted = m.Counted ?? m.Expected,
                Variance = m.Variance ?? 0,
            });
            if (m.Variance is not { } variance || variance == 0)
            {
                continue;
            }

            var account = await treasury.FindAsync(method.TreasuryAccountId, ct) ?? throw ApiException.NotFound(TreasuryErrorCodes.AccountNotFound);
            var movement = await postings.PrepareAsync(new TreasuryMovementRequest
            {
                AccountId = account.Id, Direction = variance > 0 ? TreasuryDirection.Receipt : TreasuryDirection.Payment, Method = PosMethods.For(method.Kind, account.Kind),
                CompanyId = shift.CompanyId, BranchId = shift.BranchId, Date = closedOn, SourceType = PosSourceTypes.Shift, SourceId = shift.Id, SourceNumber = shift.Number,
                Step = CloseStep, CurrencyCode = company.BaseCurrency, ExchangeRate = 1m, Amount = Math.Abs(variance),
                Description = $"{(variance > 0 ? "زيادة" : "عجز")} وردية {shift.Number} | Cash {(variance > 0 ? "over" : "short")} {shift.Number}", SkipAccessCheck = true,
            }, ct);
            prepared.Add(movement);
            lines.AddRange(movement.Lines);
            differences ??= await setup.ResolveAsync(shift.CompanyId, PostingPurposes.CashDifferences, ct: ct);
            lines.Add(new JournalLineRequest
            {
                AccountId = differences.Value, BranchId = shift.BranchId, Debit = variance < 0 ? -variance : 0, Credit = variance > 0 ? variance : 0,
                Description = $"فروق جرد {method.NameAr} | {method.NameEn} count difference", Reference = shift.Number,
            });
        }

        if (lines.Count > 0)
        {
            await poster.PostAsync(new JournalRequest
            {
                CompanyId = shift.CompanyId, Date = closedOn, SourceType = PosSourceTypes.Shift, SourceId = shift.Id, SourceNumber = shift.Number, Step = CloseStep,
                Description = $"إقفال وردية {shift.Number} | Shift close {shift.Number}", CurrencyCode = company.BaseCurrency, ExchangeRate = 1m, Origin = JournalOrigin.System,
                Lines = lines,
            }, ct);
            await postings.RecordAsync(prepared, ct);
        }

        var now = time.GetUtcNow();
        shift.Status = PosShiftStatus.Closed;
        shift.FinalizedAt = now;
        shift.Forced = forced;
        shift.MissingItems = forced ? shift.MissingItems : null;
        shift.CashVariance = totals.CashVariance ?? 0;
        db.Publish(new PosShiftClosed(shift.Id, shift.Number, shift.TerminalId, shift.DeviceId, shift.CompanyId, shift.BranchId, shift.CashierId, shift.OpenedAt,
            shift.ClosedAt ?? now, totals.Sales, totals.Returns, totals.NetSales - totals.ReturnsNet, shift.CashVariance, shift.CurrencyCode), now, request.CorrelationId);
        await db.SaveChangesAsync(ct);
        var s = await settings.GetAsync(shift.CompanyId, ct);
        if (Math.Abs(shift.CashVariance) > s.VarianceAlertAmount)
        {
            await alerts.LargeVarianceAsync(shift, ct);
        }
    }

    /// <summary>The X or Z figures of a shift from what POS stored (the counts: the declared ones, or the stored ones once closed).</summary>
    public static ShiftTotals Totals(Shift shift, Terminal terminal, IReadOnlyList<Receipt> receipts, IReadOnlyList<CashMovement> movements,
        IReadOnlyDictionary<string, decimal>? counts, IReadOnlyList<ReceiptLine>? lines = null, IReadOnlyList<ReceiptTax>? taxes = null, int topItems = 10)
    {
        var methods = terminal.PaymentMethods.OrderBy(m => m.Kind).ThenBy(m => m.SortOrder).ThenBy(m => m.Key)
            .Select(m => new ShiftMethodInfo(m.Key, m.Kind, m.NameAr, m.NameEn)).ToList();
        var facts = receipts.Select(r => new ShiftReceiptFacts(r.Kind, r.Gross, r.Discount, r.ManualDiscount, r.Net, r.Tax, r.Total,
            r.Payments.Select(p => new ShiftPaymentFacts(p.MethodKey, p.Amount)).ToList(),
            (taxes ?? r.Taxes).Where(t => t.ReceiptId == r.Id).Select(t => new ShiftTaxFacts(t.Code, t.Rate, t.BaseAmount, t.TaxAmount)).ToList(),
            (lines ?? r.Lines).Where(l => l.ReceiptId == r.Id).Select(l => new ShiftItemFacts(l.ItemId, l.BaseQuantity, l.Net)).ToList(),
            r.OverrideVerified, r.VoidedLines, r.VoidedAmount, r.FlagList)).ToList();
        var cash = movements.Select(m => new ShiftCashFacts(m.Direction, m.Amount)).ToList();
        var counted = counts?.Select(c => new ShiftCountFacts(c.Key, c.Value)).ToList();
        // A tender nobody counted (a card that was not checked) is taken as expected: no variance.
        return ShiftSummary.Aggregate(shift.OpeningFloat, methods, facts, cash, counted, shift.VoidedReceipts, shift.VoidedAmount, topItems);
    }

    // --------------------------------------------------------------------------------------------
    // Cash in and out
    // --------------------------------------------------------------------------------------------

    public async Task<SyncItemResult> CashMovementAsync(ItemContext x, CashMovementItem m, CancellationToken ct)
    {
        var shift = await LockAsync(x, m.ShiftId, ct);
        var closed = shift.Status == PosShiftStatus.Closed;
        if (closed)
        {
            x.Flags.Add(PosFlags.AfterShiftClose);
        }

        if (!DeviceNumbering.Belongs(m.Number?.Trim(), x.Device.Code, PosNumberKind.CashMovement, out var sequence)
            || await db.CashMovements.AnyAsync(c => c.Number == m.Number!.Trim(), ct))
        {
            throw ApiException.BadRequest(PosErrorCodes.NumberInvalid, details: new { number = m.Number, prefix = x.Device.Code });
        }

        if (m.Amount <= 0)
        {
            throw ApiException.BadRequest(PosErrorCodes.Malformed, details: new { amount = m.Amount });
        }

        var reason = await db.CashReasons.IgnoreQueryFilters([QueryFilters.SoftDelete]).FirstOrDefaultAsync(r => r.Id == m.ReasonId && r.CompanyId == shift.CompanyId, ct);
        if (reason is null || (reason.Direction is { } direction && direction != m.Direction))
        {
            throw ApiException.BadRequest(PosErrorCodes.CashReasonNotFound, details: new { m.ReasonId, direction = m.Direction.ToString() });
        }

        var check = OverrideCheck.None;
        if (m.Direction == PosCashDirection.Out && !(await limits.ForUserAsync(shift.CashierId, ct)).AllowsCashPayout(m.Amount))
        {
            // SPEC §4.1 "حد صرف نقدي": above the cashier's payout limit a supervisor approves (within their own limit).
            x.Flags.Add(PosFlags.CashPayoutAboveLimit);
            check = await overrides.CheckAsync(m.Override?.SupervisorId, m.Override?.Pin, x.Terminal.BranchId, null, l => l.AllowsCashPayout(m.Amount), null,
                countFailure: !x.Offline, ct);
            SaleProcessor.Approve(x, check, PosErrorCodes.CashPayoutLimit, new { amount = m.Amount });
        }

        var movement = new CashMovement
        {
            Id = x.Item.ClientId, Number = m.Number!.Trim(), ShiftId = shift.Id, DeviceId = x.Device.Id, TerminalId = x.Terminal.Id, CompanyId = shift.CompanyId,
            BranchId = shift.BranchId, CashierId = shift.CashierId, Direction = m.Direction, ReasonId = reason.Id, Amount = m.Amount, Notes = PosText.Trim(m.Notes, 500),
            Date = m.Date ?? PosText.Date(x.Item.CreatedAt, x.Company.TimeZone), MadeAt = x.Item.CreatedAt, Offline = x.Offline, OverrideBy = check.SupervisorId,
            OverrideVerified = check.Valid, Flags = PosText.Flags(x.Flags),
        };
        db.CashMovements.Add(movement);
        await DeviceCounters.CashAsync(db, x.Device.Id, sequence, ct);

        // Per receipt the drawer's book follows the sales: post at once. Per shift the sales reach the box at the close: so does the movement.
        if (shift.GlMode == PosGlMode.PerReceipt || closed)
        {
            await PostMovementAsync(movement, x.Terminal, x.Company, ct);
        }

        await db.SaveChangesAsync(ct);
        return PosItemProcessor.Accepted(x, new CashMovementResultData(movement.Id, movement.Number, movement.Posted));
    }

    /// <summary>The till's box against the reason's side: another box or bank (a transfer, not a payout) or a GL account (an expense, other income).</summary>
    private async Task PostMovementAsync(CashMovement m, Terminal terminal, CompanyInfo company, CancellationToken ct)
    {
        var reason = await db.CashReasons.IgnoreQueryFilters([QueryFilters.SoftDelete]).FirstAsync(r => r.Id == m.ReasonId, ct);
        var into = m.Direction == PosCashDirection.In;
        TreasuryMovementRequest Movement(Guid account, TreasuryDirection direction, PaymentMethod method) => new()
        {
            AccountId = account, Direction = direction, Method = method, CompanyId = m.CompanyId, BranchId = m.BranchId, Date = m.Date, SourceType = PosSourceTypes.CashMovement,
            SourceId = m.Id, SourceNumber = m.Number, CurrencyCode = company.BaseCurrency, ExchangeRate = 1m, Amount = m.Amount, SkipAccessCheck = true,
            Description = PosText.Join(into ? "إيداع بالدرج | Cash in" : "صرف من الدرج | Cash out", reason.NameAr, m.Notes),
        };

        var movements = new List<PreparedTreasuryMovement>
        {
            await postings.PrepareAsync(Movement(terminal.CashBoxId, into ? TreasuryDirection.Receipt : TreasuryDirection.Payment, PaymentMethod.Cash), ct),
        };
        var lines = movements[0].Lines.ToList();
        if (reason.CounterKind == CashCounterKind.TreasuryAccount)
        {
            var other = await treasury.FindAsync(reason.CounterAccountId, ct) ?? throw ApiException.NotFound(TreasuryErrorCodes.AccountNotFound);
            var counter = await postings.PrepareAsync(Movement(other.Id, into ? TreasuryDirection.Payment : TreasuryDirection.Receipt,
                other.Kind == TreasuryAccountKind.CashBox ? PaymentMethod.Cash : PaymentMethod.BankTransfer), ct);
            movements.Add(counter);
            lines.AddRange(counter.Lines);
        }
        else
        {
            lines.Add(new JournalLineRequest
            {
                AccountId = reason.CounterAccountId, BranchId = m.BranchId, Debit = into ? 0 : m.Amount, Credit = into ? m.Amount : 0, Description = reason.NameAr,
                Reference = m.Number,
            });
        }

        await poster.PostAsync(new JournalRequest
        {
            CompanyId = m.CompanyId, Date = m.Date, SourceType = PosSourceTypes.CashMovement, SourceId = m.Id, SourceNumber = m.Number,
            Description = PosText.Join(into ? "إيداع بالدرج" : "صرف من الدرج", m.Number, "|", into ? "Cash in" : "Cash out", m.Number), CurrencyCode = company.BaseCurrency,
            ExchangeRate = 1m, Origin = JournalOrigin.System, Lines = lines,
        }, ct);
        await postings.RecordAsync(movements, ct);
        m.Posted = true;
        m.PostedAt = time.GetUtcNow();
    }
}
