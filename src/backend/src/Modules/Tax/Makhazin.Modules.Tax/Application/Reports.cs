using Makhazin.Modules.Accounting.Contracts;
using Makhazin.Modules.Identity.Contracts;
using Makhazin.Modules.Organization.Contracts;
using Makhazin.Modules.Tax.Contracts;
using Makhazin.Modules.Tax.Domain;
using Makhazin.Modules.Tax.Infrastructure;
using Makhazin.Modules.Workspace.Contracts;
using Makhazin.SharedKernel;
using Microsoft.EntityFrameworkCore;
using P = Makhazin.Modules.Accounting.Contracts.PostingPurposes;

namespace Makhazin.Modules.Tax.Application;

public sealed record VatReturnCodeRow(Guid TaxCodeId, string Code, string NameAr, string NameEn, TaxDirection Direction, TaxKind Kind, decimal Rate, string Category,
    decimal BaseAmount, decimal TaxAmount, int Count);

/// <summary>A tax account's movement in the period: the register's rows against the general ledger. They must be equal (P8 exit criterion).</summary>
public sealed record VatReconciliationRow(Guid AccountId, string AccountCode, string NameAr, string NameEn, decimal Register, decimal Ledger, decimal Difference);

/// <summary>
/// The VAT return of a company for a period (SPEC §10.1, §10.5), a draft for the accountant: the country's boxes from the tax register,
/// totals per code, and the reconciliation of the register with every tax account of the period. Amounts are in base currency.
/// </summary>
public sealed record VatReturnReport(
    Guid CompanyId,
    string Country,
    string BaseCurrency,
    DateOnly From,
    DateOnly To,
    Guid? BranchId,
    string? Registration,
    IReadOnlyList<VatReturnBox> Boxes,
    IReadOnlyList<VatReturnCodeRow> Codes,
    decimal OutputTax,
    decimal InputTax,
    decimal NetTax,
    IReadOnlyList<VatReconciliationRow> Reconciliation,
    bool IsReconciled,
    IReadOnlyList<string> NotSupported,
    bool IsDraft = true);

public sealed class TaxReports(TaxDbContext db, IOrganizationDirectory organization, IGeneralLedger ledger, IPostingSetup setup, IExchangeRates rates,
    IDataScopeProvider scopes)
{
    private static readonly string[] TaxPurposes = [P.OutputVat, P.InputVat, P.TableTax, P.WithholdingTaxPayable, P.WithholdingTaxReceivable];

    public async Task<VatReturnReport> VatReturnAsync(Guid companyId, DateOnly from, DateOnly to, Guid? branchId, string? registration, CancellationToken ct)
    {
        var company = await organization.FindCompanyAsync(companyId, ct) ?? throw ApiException.NotFound(OrganizationErrorCodes.CompanyNotFound);
        if (to < from || to.DayNumber - from.DayNumber > 400)
        {
            throw ApiException.Validation("to", TaxErrorCodes.InvalidPeriod);
        }

        var scope = await scopes.GetAsync(ct);
        var branches = (await organization.ListBranchesAsync(ct)).Where(b => b.CompanyId == companyId).Select(b => b.Id).ToList();
        if (branchId is { } id)
        {
            if (!branches.Contains(id) || !scope.Allows(id))
            {
                throw ApiException.NotFound(OrganizationErrorCodes.BranchNotFound);
            }

            branches = [id];
        }
        else if (!scope.AllBranches)
        {
            // A return covers the whole registration: a user limited to some branches asks for one of them.
            throw ApiException.BadRequest(TaxErrorCodes.AllBranchesRequired);
        }

        if (!string.IsNullOrWhiteSpace(registration))
        {
            var matching = new List<Guid>();
            foreach (var b in branches)
            {
                if ((await organization.TaxProfileAsync(b, ct))?.RegistrationNumber == registration.Trim())
                {
                    matching.Add(b);
                }
            }

            branches = matching;
        }

        var entries = db.Entries.AsNoTracking().Where(e => e.CompanyId == companyId && e.Date >= from && e.Date <= to && branches.Contains(e.BranchId));
        var grouped = await entries
            .GroupBy(e => new { e.Direction, e.TaxKind, e.Category, e.Rate, e.ExemptionReasonCode, e.AuthorityTaxType, e.IsExport, e.IsImport, e.Supply })
            .Select(g => new
            {
                g.Key, Base = g.Sum(x => x.BaseAmountBase), Tax = g.Sum(x => x.TaxAmountBase), Count = g.Select(x => x.SourceId).Distinct().Count(),
            })
            .ToListAsync(ct);
        var rows = grouped.Select(g => new VatReturnRow(g.Key.Direction, g.Key.TaxKind, g.Key.Category, g.Key.Rate, g.Key.ExemptionReasonCode, g.Key.AuthorityTaxType,
            g.Key.IsExport, g.Key.IsImport, g.Key.Supply, g.Base, g.Tax, g.Count)).ToList();
        var boxes = VatReturnRules.Build(company.Country, rows);

        var byCode = await entries.GroupBy(e => new { e.TaxCodeId, e.Direction, e.Rate })
            .Select(g => new { g.Key, Base = g.Sum(x => x.BaseAmountBase), Tax = g.Sum(x => x.TaxAmountBase), Count = g.Select(x => x.SourceId).Distinct().Count() })
            .ToListAsync(ct);
        var codeIds = byCode.Select(c => c.Key.TaxCodeId).Distinct().ToList();
        var codes = await db.Codes.IgnoreQueryFilters().AsNoTracking().Where(c => codeIds.Contains(c.Id)).ToDictionaryAsync(c => c.Id, ct);
        var codeRows = byCode.Where(c => codes.ContainsKey(c.Key.TaxCodeId)).Select(c =>
            {
                var code = codes[c.Key.TaxCodeId];
                return new VatReturnCodeRow(code.Id, code.Code, code.NameAr, code.NameEn, c.Key.Direction, code.Kind, c.Key.Rate, code.Category ?? TaxKinds.DefaultCategory(code.Kind),
                    c.Base, c.Tax, c.Count);
            })
            .OrderBy(c => c.Direction).ThenBy(c => c.Code).ToList();

        var vatRows = rows.Where(r => TaxKinds.IsVatLike(r.Kind)).ToList();
        var output = vatRows.Where(r => r.Direction == TaxDirection.Output).Sum(r => r.TaxAmount);
        var input = vatRows.Where(r => r.Direction == TaxDirection.Input).Sum(r => r.TaxAmount);

        // The reconciliation: every account the register posted to in the period, and the company's tax accounts.
        var registerByAccount = await entries.Where(e => e.AccountId != null).GroupBy(e => e.AccountId!.Value)
            .Select(g => new { Account = g.Key, Amount = g.Sum(x => x.LedgerAmountBase) }).ToDictionaryAsync(x => x.Account, x => x.Amount, ct);
        var accounts = registerByAccount.Keys.ToHashSet();
        foreach (var purpose in TaxPurposes)
        {
            if (await setup.TryResolveAsync(companyId, purpose, ct: ct) is { } account)
            {
                accounts.Add(account);
            }
        }

        var reconciliation = new List<VatReconciliationRow>();
        foreach (var accountId in accounts)
        {
            var info = await ledger.FindAccountAsync(accountId, ct);
            if (info is null)
            {
                continue;
            }

            decimal movement = 0;
            IReadOnlyList<Guid?> targets = branchId is null && string.IsNullOrWhiteSpace(registration) ? [null] : branches.Select(x => (Guid?)x).ToList();
            foreach (var b in targets)
            {
                movement += (await ledger.BalanceAsync(companyId, accountId, to, b, ct: ct)).BalanceBase
                            - (await ledger.BalanceAsync(companyId, accountId, from.AddDays(-1), b, ct: ct)).BalanceBase;
            }

            var register = registerByAccount.GetValueOrDefault(accountId);
            reconciliation.Add(new VatReconciliationRow(accountId, info.Code, info.NameAr, info.NameEn, register, movement, movement - register));
        }

        reconciliation = reconciliation.OrderBy(r => r.AccountCode, StringComparer.Ordinal).ToList();
        string[] notSupported = company.Country == "SA"
            ? ["box 9: imports under the reverse charge mechanism", "box 14: corrections from previous periods", "box 15: VAT credit carried forward",
               "box 1: sales to government entities (1.2) are not shown apart"]
            : ["the previous credit balance", "adjustments (التسويات) of earlier periods", "goods and services are told apart only when the document says what it supplied"];
        return new VatReturnReport(companyId, company.Country, await rates.BaseCurrencyAsync(companyId, ct), from, to, branchId, registration?.Trim(), boxes, codeRows,
            output, input, output - input, reconciliation, reconciliation.All(r => r.Difference == 0), notSupported);
    }
}

public static class TaxReportTables
{
    public static ExportTable VatReturn(VatReturnReport r, bool arabic) => new("tax.vatReturn", "إقرار ضريبة القيمة المضافة (مسودة)", "VAT return (draft)",
    [
        new("box", "البند", "Box"),
        new("description", "البيان", "Description"),
        new("amount", "المبلغ", "Amount", ListFieldType.Money),
        new("tax", "الضريبة", "Tax", ListFieldType.Money),
        new("difference", "الفرق", "Difference", ListFieldType.Money),
    ],
    [
        .. r.Boxes.Select(b => (IReadOnlyDictionary<string, object?>)new Dictionary<string, object?>
        {
            ["box"] = b.Key, ["description"] = (arabic ? b.NameAr : b.NameEn) + (b.Supported ? "" : arabic ? " (غير مدعوم بعد)" : " (not supported yet)"),
            ["amount"] = b.Amount, ["tax"] = b.Tax,
        }),
        new Dictionary<string, object?> { ["box"] = "", ["description"] = arabic ? "مطابقة السجل الضريبي مع حسابات الضرائب" : "Tax register vs tax accounts" },
        .. r.Reconciliation.Select(x => (IReadOnlyDictionary<string, object?>)new Dictionary<string, object?>
        {
            ["box"] = x.AccountCode, ["description"] = arabic ? x.NameAr : x.NameEn, ["amount"] = x.Register, ["tax"] = x.Ledger, ["difference"] = x.Difference,
        }),
    ],
    $"{r.From:yyyy-MM-dd} → {r.To:yyyy-MM-dd} · {r.BaseCurrency}{(r.Registration is null ? "" : " · " + r.Registration)} · المبلغ = السجل، الضريبة = الأستاذ في بنود المطابقة",
    $"{r.From:yyyy-MM-dd} → {r.To:yyyy-MM-dd} · {r.BaseCurrency}{(r.Registration is null ? "" : " · " + r.Registration)} · reconciliation rows: amount = register, tax = ledger");
}
