using Makhazin.Modules.Tax.Contracts;
using Makhazin.SharedKernel;

namespace Makhazin.Modules.Tax.Domain;

/// <summary>
/// A row of the tax register (ADR 0009 §4): one tax line of a posted document, with the code, rate and authority codes as they
/// were, the party and the branch's tax registration. Append-only (trigger and save guard): a credit note or a cancellation adds
/// rows with negative amounts. <see cref="LedgerAmountBase"/> is what the row posted to <see cref="AccountId"/>, debit-positive:
/// the VAT return reconciles the register with the tax accounts with it.
/// </summary>
public sealed class TaxEntry : Entity
{
    public const string AppendOnlyTrigger = "TR_TaxEntries_AppendOnly";

    public Guid CompanyId { get; set; }
    public Guid BranchId { get; set; }
    public string? TaxRegistrationNumber { get; set; }
    public TaxDirection Direction { get; set; }
    public TaxDocumentKind Kind { get; set; }
    public string SourceType { get; set; } = "";
    public Guid SourceId { get; set; }
    public string? SourceNumber { get; set; }
    public string Step { get; set; } = "";
    public string? LineKey { get; set; }
    public string? Reference { get; set; }

    /// <summary>The posting date: the VAT return period.</summary>
    public DateOnly Date { get; set; }

    public DateOnly DocumentDate { get; set; }
    public Guid? PartnerId { get; set; }
    public string? PartyName { get; set; }
    public string? PartyTaxNumber { get; set; }
    public string? PartyCountry { get; set; }

    public Guid TaxCodeId { get; set; }
    public string Code { get; set; } = "";
    public TaxKind TaxKind { get; set; }
    public decimal Rate { get; set; }
    public string Category { get; set; } = "S";
    public string? AuthorityTaxType { get; set; }
    public string? AuthoritySubtype { get; set; }
    public string? ExemptionReasonCode { get; set; }
    public bool IsExport { get; set; }
    public bool IsImport { get; set; }
    public TaxSupplyKind? Supply { get; set; }

    public string CurrencyCode { get; set; } = "";
    public decimal ExchangeRate { get; set; } = 1m;

    /// <summary>Signed: positive for an invoice, negative for a credit note or a reversal.</summary>
    public decimal BaseAmount { get; set; }

    public decimal TaxAmount { get; set; }
    public decimal BaseAmountBase { get; set; }
    public decimal TaxAmountBase { get; set; }

    /// <summary>The tax account posted to; null for a zero amount or a tax kept in the cost.</summary>
    public Guid? AccountId { get; set; }

    public decimal LedgerAmountBase { get; set; }
    public Guid? ReversalOfId { get; set; }
    public DateTimeOffset CreatedAt { get; set; }
    public Guid? CreatedBy { get; set; }

    public TaxEntryInfo ToInfo() => new(Id, CompanyId, BranchId, TaxRegistrationNumber, Direction, Kind, SourceType, SourceId, SourceNumber, Step, Date, DocumentDate,
        PartnerId, PartyName, PartyTaxNumber, TaxCodeId, Code, TaxKind, Rate, Category, AuthorityTaxType, AuthoritySubtype, ExemptionReasonCode, CurrencyCode,
        ExchangeRate, BaseAmount, TaxAmount, BaseAmountBase, TaxAmountBase, AccountId, LedgerAmountBase, IsImport, ReversalOfId);
}
