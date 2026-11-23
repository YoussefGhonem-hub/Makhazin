using Makhazin.SharedKernel;

namespace Makhazin.Modules.Tax.Contracts;

// ------------------------------------------------------------------------------------------------
// The tax calculator (ADR 0009 §3): pure and deterministic, no database. ITaxEngine resolves the codes and rates, then
// calls TaxCalculator.Calculate; P13 POS runs the same algorithm offline (the ADR describes it step by step for the PWA).
// ------------------------------------------------------------------------------------------------

/// <summary>Whose rounding rules a document follows. The company's country picks it.</summary>
public enum TaxRoundingMethod
{
    /// <summary>Each line's tax rounded to the currency; the document adds the lines (countries without an authority profile).</summary>
    PerLine,

    /// <summary>
    /// Egypt ETA: line values (sales total, discount, net) kept to 5 decimals, each tax of each line rounded to 2 decimals on the
    /// already-rounded earlier taxes, document totals the sums of the line values.
    /// </summary>
    EgyptEta,

    /// <summary>
    /// Saudi ZATCA: line net and line VAT to 2 decimals (KSA-11), the document VAT of each category computed again on the
    /// category's taxable amount (BR-CO-17) rather than added from the lines; a payable rounding amount keeps tax-inclusive prices.
    /// </summary>
    SaudiZatca,
}

/// <param name="CurrencyDecimals">The currency's minor-unit decimals: every posting amount has them.</param>
/// <param name="LineDecimals">The decimals of a line's sales total, discount and net amount.</param>
/// <param name="TaxDecimals">The decimals of each tax amount.</param>
public sealed record TaxRoundingRules(TaxRoundingMethod Method, int CurrencyDecimals, int LineDecimals, int TaxDecimals)
{
    /// <summary>The rules of a country: Egypt (ETA), Saudi Arabia (ZATCA), otherwise per line.</summary>
    public static TaxRoundingRules For(string country, int currencyDecimals = 2) => country.ToUpperInvariant() switch
    {
        "EG" => new TaxRoundingRules(TaxRoundingMethod.EgyptEta, currencyDecimals, 5, currencyDecimals),
        "SA" => new TaxRoundingRules(TaxRoundingMethod.SaudiZatca, currencyDecimals, currencyDecimals, currencyDecimals),
        _ => new TaxRoundingRules(TaxRoundingMethod.PerLine, currencyDecimals, currencyDecimals, currencyDecimals),
    };

    /// <summary>The decimals of a unit price worked out from a tax-inclusive price (ETA allows 5 on unit values; ZATCA does not limit prices).</summary>
    public int PriceDecimals => Method == TaxRoundingMethod.EgyptEta ? 5 : 6;
}

/// <summary>A discount as a percentage (0–100) or an amount; a positive percentage wins.</summary>
public sealed record TaxDiscount(decimal? Percent = null, decimal? Amount = null);

/// <summary>One tax of a line, with its rate on the document date. <see cref="Amount"/> fixes the amount (a fixed-amount tax, or the amount on a vendor's invoice).</summary>
public sealed record TaxCalculationTax(TaxCodeSnapshot Code, decimal Rate, decimal? Amount = null);

public sealed record TaxCalculationLine
{
    /// <summary>The caller's line id, returned on the result.</summary>
    public string? Key { get; init; }

    public decimal Quantity { get; init; } = 1m;

    /// <summary>Per unit, excluding tax unless the document's prices include tax.</summary>
    public required decimal UnitPrice { get; init; }

    public decimal? DiscountPercent { get; init; }

    /// <summary>The line discount amount (tax-inclusive when the prices are).</summary>
    public decimal? DiscountAmount { get; init; }

    /// <summary>ETA <c>itemsDiscount</c>: a discount after tax, which lowers the line total but no tax base.</summary>
    public decimal ItemsDiscount { get; init; }

    /// <summary>ETA <c>valueDifference</c>: enters the base of the compound taxes (T2, T1) but not the total.</summary>
    public decimal ValueDifference { get; init; }

    public IReadOnlyList<TaxCalculationTax> Taxes { get; init; } = [];
}

public sealed record TaxCalculationInput
{
    public required TaxRoundingRules Rules { get; init; }
    public TaxDirection Direction { get; init; } = TaxDirection.Output;

    /// <summary>Unit prices and discount amounts include the taxes (POS shelf prices).</summary>
    public bool PricesIncludeTax { get; init; }

    public required IReadOnlyList<TaxCalculationLine> Lines { get; init; }

    /// <summary>A discount on the whole document before tax, spread over the lines by their net amount (it lowers their tax base).</summary>
    public TaxDiscount? DocumentDiscount { get; init; }

    /// <summary>ETA <c>extraDiscountAmount</c>: a discount after tax on the whole document.</summary>
    public decimal ExtraDiscount { get; init; }
}

/// <summary>One tax of one line. <see cref="Amount"/> is the line's tax (ZATCA KSA-11; an ETA taxable item).</summary>
public sealed record TaxLineTaxResult(TaxCodeSnapshot Code, decimal Rate, decimal Base, decimal Amount)
{
    public bool IsWithholding => Code.IsWithholding;
}

/// <summary>Where a line's taxes came from (the UI explains the resolution with it).</summary>
public enum TaxResolutionSource
{
    /// <summary>The item's tax category.</summary>
    ItemCategory,

    /// <summary>The company's default category (an item or line without one).</summary>
    CompanyDefault,

    /// <summary>The partner's tax treatment or specific code.</summary>
    PartnerOverride,

    /// <summary>Codes chosen on the line.</summary>
    LineOverride,

    /// <summary>The withholding code of the partner or the line.</summary>
    Withholding,
}

/// <param name="Applied">False when the step was considered but did not change the codes (for example a partner code of another country).</param>
public sealed record TaxResolutionStep(TaxResolutionSource Source, IReadOnlyList<string> Codes, bool Applied = true, Guid? CategoryId = null,
    TaxTreatment? Treatment = null, string? Note = null);

public sealed record TaxLineResult
{
    public int Index { get; init; }
    public string? Key { get; init; }
    public decimal Quantity { get; init; }

    /// <summary>The unit price excluding tax (worked out from the inclusive price when prices include tax).</summary>
    public decimal UnitPrice { get; init; }

    /// <summary>Quantity × unit price (ETA <c>salesTotal</c>; ZATCA quantity × price before allowances).</summary>
    public decimal SalesTotal { get; init; }

    /// <summary>The line discount plus its share of the document discount (ETA <c>discount.amount</c>; ZATCA line allowance).</summary>
    public decimal Discount { get; init; }

    /// <summary>The taxable amount of the line (ETA <c>netTotal</c>; ZATCA <c>LineExtensionAmount</c> BT-131).</summary>
    public decimal Net { get; init; }

    public decimal ValueDifference { get; init; }
    public decimal ItemsDiscount { get; init; }
    public IReadOnlyList<TaxLineTaxResult> Taxes { get; init; } = [];

    /// <summary>The taxes of the line, withholding left out (ZATCA KSA-11 when VAT is the only tax).</summary>
    public decimal TaxTotal { get; init; }

    public decimal WithholdingTotal { get; init; }

    /// <summary>Net + taxes − items discount (ZATCA KSA-12 <c>RoundingAmount</c>).</summary>
    public decimal Total { get; init; }

    /// <summary>Total − withholding (ETA line <c>total</c>).</summary>
    public decimal Payable { get; init; }

    /// <summary>The net amount rounded to the currency, for the line's revenue or cost posting; the lines add up to <see cref="TaxDocumentResult.NetTotal"/>.</summary>
    public decimal PostingNet { get; init; }

    public IReadOnlyList<TaxResolutionStep> Resolution { get; init; } = [];
}

/// <summary>
/// A code's total on the document. <see cref="Amount"/> is the document's tax for the code (what is posted and recorded): the sum
/// of the lines, except under ZATCA where a category's VAT is computed on the category's taxable amount.
/// </summary>
public sealed record TaxCodeTotal(TaxCodeSnapshot Code, decimal Rate, decimal Base, decimal LineAmount, decimal Amount, string? PostingPurpose)
{
    public bool IsWithholding => Code.IsWithholding;

    /// <summary>The tax is posted to an account of its own (else it stays in the line's cost: a non-recoverable purchase tax).</summary>
    public bool Recoverable => PostingPurpose is not null;
}

/// <summary>A VAT category subtotal (ZATCA <c>TaxSubtotal</c>; the VAT return's boxes).</summary>
public sealed record TaxCategoryTotal(string Category, decimal Rate, string? ExemptionReasonCode, decimal TaxableAmount, decimal TaxAmount);

/// <summary>A tax type's total as the authority reports it (ETA <c>taxTotals</c>: the line amounts of each type, withholding included).</summary>
public sealed record AuthorityTaxTotal(string TaxType, decimal Amount);

/// <summary>
/// The taxes of a document. Line values follow the authority's precision; the posting figures (<see cref="NetTotal"/> to
/// <see cref="Payable"/>) have the currency's decimals and always satisfy
/// <c>Total = NetTotal + TaxTotal − ItemsDiscountTotal − ExtraDiscount + RoundingAdjustment</c> and <c>Payable = Total − WithholdingTotal</c>.
/// </summary>
public sealed record TaxDocumentResult
{
    public required TaxRoundingRules Rules { get; init; }
    public TaxDirection Direction { get; init; }
    public bool PricesIncludeTax { get; init; }

    /// <summary>Set by the engine: the company's country and the document currency.</summary>
    public string? Country { get; init; }

    public string? CurrencyCode { get; init; }

    public required IReadOnlyList<TaxLineResult> Lines { get; init; }

    // Authority-precision totals (ETA header values; ZATCA document totals).
    public decimal SalesTotal { get; init; }
    public decimal DiscountTotal { get; init; }

    /// <summary>The sum of the line nets (ETA <c>netAmount</c>; ZATCA <c>TaxExclusiveAmount</c>).</summary>
    public decimal NetAmount { get; init; }

    public decimal ItemsDiscountTotal { get; init; }
    public decimal ExtraDiscount { get; init; }
    public IReadOnlyList<TaxCodeTotal> Taxes { get; init; } = [];
    public IReadOnlyList<TaxCategoryTotal> Categories { get; init; } = [];
    public IReadOnlyList<AuthorityTaxTotal> AuthorityTotals { get; init; } = [];

    /// <summary>ETA <c>totalAmount</c> (withholding deducted) or ZATCA <c>TaxInclusiveAmount</c>; the line sums otherwise.</summary>
    public decimal AuthorityTotal { get; init; }

    // Posting figures (currency decimals).
    public decimal NetTotal { get; init; }

    /// <summary>The document's taxes without withholding.</summary>
    public decimal TaxTotal { get; init; }

    public decimal WithholdingTotal { get; init; }

    /// <summary>What makes the posting figures add up to <see cref="Total"/>: ZATCA <c>PayableRoundingAmount</c>, or the ETA 5-decimal remainder.</summary>
    public decimal RoundingAdjustment { get; init; }

    /// <summary>What the partner owes before withholding (ZATCA <c>PayableAmount</c>).</summary>
    public decimal Total { get; init; }

    /// <summary>Total − withholding: what is actually paid.</summary>
    public decimal Payable { get; init; }
}

/// <summary>The algorithm (ADR 0009 §3). Rounding is half away from zero, as both authorities round ("half-up").</summary>
public static class TaxCalculator
{
    public const int MaxLines = 1000;

    public static decimal Round(decimal value, int decimals) => Math.Round(value, decimals, MidpointRounding.AwayFromZero);

    private sealed class Work
    {
        public required TaxCalculationLine Line { get; init; }
        public required List<TaxCalculationTax> Taxes { get; init; }
        public decimal Factor;
        public decimal FixedTaxes;
        public decimal UnitPrice;
        public decimal SalesTotal;
        public decimal Discount;
        public decimal GrossLine;
        public decimal GrossDiscount;
        public decimal Weight;
    }

    public static TaxDocumentResult Calculate(TaxCalculationInput input)
    {
        var rules = input.Rules;
        if (input.Lines.Count is 0 or > MaxLines)
        {
            throw ApiException.Validation("lines", input.Lines.Count == 0 ? "REQUIRED" : "TOO_MANY");
        }

        var lineDec = rules.LineDecimals;
        var taxDec = rules.TaxDecimals;
        var cur = rules.CurrencyDecimals;
        var eta = rules.Method == TaxRoundingMethod.EgyptEta;
        var zatca = rules.Method == TaxRoundingMethod.SaudiZatca;
        var inclusive = input.PricesIncludeTax;

        // 1. Each line's unit price excluding tax, sales total and own discount.
        var work = new List<Work>();
        for (var i = 0; i < input.Lines.Count; i++)
        {
            var line = input.Lines[i];
            Check(line, i);
            var w = new Work
            {
                Line = line,
                Taxes = line.Taxes.OrderBy(t => t.Code.CalculationOrder).ThenBy(t => t.Code.Code, StringComparer.Ordinal).ToList(),
            };
            w.UnitPrice = line.UnitPrice;
            if (inclusive)
            {
                (w.Factor, w.FixedTaxes) = InclusiveFactor(w.Taxes, line.Quantity);
                var fixedPerUnit = line.Quantity == 0 ? 0 : w.FixedTaxes / line.Quantity;
                w.UnitPrice = Round((line.UnitPrice - fixedPerUnit) / (1 + w.Factor), rules.PriceDecimals);
                w.GrossLine = line.Quantity * line.UnitPrice;
            }

            w.SalesTotal = Round(line.Quantity * w.UnitPrice, lineDec);
            if (line.DiscountPercent is > 0 and var pct)
            {
                w.Discount = Round(w.SalesTotal * pct / 100m, lineDec);
                w.GrossDiscount = w.GrossLine * pct / 100m;
            }
            else if (line.DiscountAmount is > 0 and var amount)
            {
                w.Discount = Round(inclusive ? amount / (1 + w.Factor) : amount, lineDec);
                w.GrossDiscount = amount;
            }

            if (w.Discount > w.SalesTotal)
            {
                throw ApiException.Validation($"lines[{i}].discountAmount", TaxErrorCodes.InvalidDiscount);
            }

            w.Weight = w.SalesTotal - w.Discount;
            work.Add(w);
        }

        // 2. The document discount, spread by net amount (the largest line takes the rounding remainder).
        if (input.DocumentDiscount is { } documentDiscount)
        {
            Spread(work, documentDiscount, inclusive, lineDec);
        }

        // 3. The taxes of each line, in calculation order.
        var lines = new List<TaxLineResult>();
        for (var i = 0; i < work.Count; i++)
        {
            var w = work[i];
            var line = w.Line;
            var net = w.SalesTotal - w.Discount;
            if (net < 0)
            {
                throw ApiException.Validation($"lines[{i}].discountAmount", TaxErrorCodes.InvalidDiscount);
            }

            decimal included = 0;
            var taxes = new List<TaxLineTaxResult>();
            foreach (var t in w.Taxes)
            {
                var code = t.Code;
                var rate = TaxKinds.IsZeroRate(code.Kind) ? 0m : t.Rate;
                decimal @base;
                if (code.IsWithholding)
                {
                    @base = net - (eta ? line.ItemsDiscount : 0m);
                }
                else
                {
                    @base = code.CompoundBase ? net + line.ValueDifference + included : net;
                }

                var amount = TaxKinds.IsZeroRate(code.Kind)
                    ? 0m
                    : t.Amount is { } given
                        ? Round(given, taxDec)
                        : code.RateKind == TaxRateKind.AmountPerUnit
                            ? Round(rate * line.Quantity, taxDec)
                            : Round(@base * rate / 100m, taxDec);
                if (!code.IsWithholding && code.IncludedInLaterBases)
                {
                    included += amount;
                }

                taxes.Add(new TaxLineTaxResult(code, rate, @base, amount));
            }

            // ZATCA, tax-inclusive price: the line VAT is what makes the line come back to its shelf price (KSA-12), as in the
            // SDK sample "Standard Invoice with Payable Rounding Adjustment"; the document VAT is still computed per category.
            if (zatca && inclusive)
            {
                var gross = Round(w.GrossLine - w.GrossDiscount, cur);
                var computed = net + taxes.Where(x => !x.IsWithholding).Sum(x => x.Amount) - line.ItemsDiscount;
                var adjustable = taxes.LastOrDefault(x => !x.IsWithholding && x.Code.RateKind == TaxRateKind.Percent && x.Rate > 0);
                var diff = gross - computed;
                if (adjustable is not null && diff != 0 && Math.Abs(diff) <= Unit(cur) && w.Taxes.All(x => x.Amount is null))
                {
                    taxes[taxes.IndexOf(adjustable)] = adjustable with { Amount = adjustable.Amount + diff };
                }
            }

            var lineTax = taxes.Where(x => !x.IsWithholding).Sum(x => x.Amount);
            var wht = taxes.Where(x => x.IsWithholding).Sum(x => x.Amount);
            var lineTotal = net + lineTax - line.ItemsDiscount;
            lines.Add(new TaxLineResult
            {
                Index = i, Key = line.Key, Quantity = line.Quantity, UnitPrice = w.UnitPrice, SalesTotal = w.SalesTotal, Discount = w.Discount, Net = net,
                ValueDifference = line.ValueDifference, ItemsDiscount = line.ItemsDiscount, Taxes = taxes, TaxTotal = lineTax, WithholdingTotal = wht,
                Total = lineTotal, Payable = lineTotal - wht, PostingNet = Round(net, cur),
            });
        }

        // 4. Document totals per code: the line sums, or under ZATCA the VAT of each category on its taxable amount (BR-CO-17).
        var codeTotals = new List<TaxCodeTotal>();
        var groups = lines.SelectMany(l => l.Taxes).GroupBy(t => (Key: t.Code.Id?.ToString() ?? t.Code.Code, t.Rate)).ToList();
        foreach (var g in groups)
        {
            var first = g.First();
            var lineAmount = g.Sum(x => x.Amount);
            codeTotals.Add(new TaxCodeTotal(first.Code, g.Key.Rate, Round(g.Sum(x => x.Base), cur), lineAmount, lineAmount, first.Code.PurposeFor(input.Direction)));
        }

        if (zatca)
        {
            var given = work.SelectMany(w => w.Taxes).Where(t => t.Amount is not null).Select(t => t.Code.Id?.ToString() ?? t.Code.Code).ToHashSet();
            foreach (var cat in codeTotals.Where(c => !c.IsWithholding && c.Code.RateKind == TaxRateKind.Percent && !given.Contains(c.Code.Id?.ToString() ?? c.Code.Code))
                         .GroupBy(c => (c.Code.EffectiveCategory, c.Rate)).ToList())
            {
                // ZATCA line nets have the currency's decimals, so the code bases are exact.
                var members = cat.ToList();
                var taxable = members.Sum(m => m.Base);
                var amount = Round(taxable * cat.Key.Rate / 100m, taxDec);
                var shares = Allocate(amount, members.Select(m => m.Base).ToList(), taxDec);
                for (var k = 0; k < members.Count; k++)
                {
                    codeTotals[codeTotals.IndexOf(members[k])] = members[k] with { Amount = shares[k] };
                }
            }
        }

        var categories = codeTotals.Where(c => TaxKinds.IsVatLike(c.Code.Kind))
            .GroupBy(c => (c.Code.EffectiveCategory, c.Rate, c.Code.ExemptionReasonCode))
            .Select(g => new TaxCategoryTotal(g.Key.EffectiveCategory, g.Key.Rate, g.Key.ExemptionReasonCode, Round(g.Sum(c => c.Base), cur), g.Sum(c => c.Amount)))
            .ToList();
        var authority = lines.SelectMany(l => l.Taxes).Where(t => t.Code.AuthorityTaxType is not null)
            .GroupBy(t => t.Code.AuthorityTaxType!).Select(g => new AuthorityTaxTotal(g.Key, g.Sum(x => x.Amount))).OrderBy(a => a.TaxType.Length).ThenBy(a => a.TaxType)
            .ToList();

        var salesTotal = lines.Sum(l => l.SalesTotal);
        var discountTotal = lines.Sum(l => l.Discount);
        var netAmount = lines.Sum(l => l.Net);
        var itemsDiscount = lines.Sum(l => l.ItemsDiscount);
        var extra = input.ExtraDiscount;
        var docTax = codeTotals.Where(c => !c.IsWithholding).Sum(c => c.Amount);
        var docWht = codeTotals.Where(c => c.IsWithholding).Sum(c => c.Amount);

        // 5. Posting figures in the currency's decimals.
        var netTotal = Round(netAmount, cur);
        var postingNets = lines.Select(l => l.PostingNet).ToList();
        var residual = netTotal - postingNets.Sum();
        if (residual != 0)
        {
            var largest = lines.Select((l, k) => (l, k)).OrderByDescending(x => Math.Abs(x.l.Net)).ThenByDescending(x => x.k).First().k;
            lines[largest] = lines[largest] with { PostingNet = lines[largest].PostingNet + residual };
        }

        var taxTotal = Round(docTax, cur);
        var whtTotal = Round(docWht, cur);
        var itemsC = Round(itemsDiscount, cur);
        var extraC = Round(extra, cur);
        var sum = netTotal + taxTotal - itemsC - extraC;
        decimal total = rules.Method switch
        {
            TaxRoundingMethod.EgyptEta => Round(lines.Sum(l => l.Total) - extra, cur),
            TaxRoundingMethod.SaudiZatca when inclusive => Round(lines.Sum(l => l.Total) - extra, cur),
            _ => sum,
        };
        if (extra > lines.Sum(l => l.Total))
        {
            throw ApiException.Validation("extraDiscount", TaxErrorCodes.InvalidDiscount);
        }

        var authorityTotal = rules.Method switch
        {
            TaxRoundingMethod.EgyptEta => lines.Sum(l => l.Payable) - extra,
            _ => netAmount + docTax - itemsDiscount - extra,
        };

        return new TaxDocumentResult
        {
            Rules = rules, Direction = input.Direction, PricesIncludeTax = inclusive, Lines = lines, SalesTotal = salesTotal, DiscountTotal = discountTotal,
            NetAmount = netAmount, ItemsDiscountTotal = itemsDiscount, ExtraDiscount = extra, Taxes = codeTotals, Categories = categories, AuthorityTotals = authority,
            AuthorityTotal = authorityTotal, NetTotal = netTotal, TaxTotal = taxTotal, WithholdingTotal = whtTotal, RoundingAdjustment = total - sum, Total = total,
            Payable = total - whtTotal,
        };
    }

    private static decimal Unit(int decimals) => 1m / (decimal)Math.Pow(10, decimals);

    private static void Check(TaxCalculationLine line, int i)
    {
        if (line.Quantity < 0 || line.UnitPrice < 0 || line.ItemsDiscount < 0 || line.DiscountAmount < 0)
        {
            throw ApiException.Validation($"lines[{i}]", TaxErrorCodes.InvalidLine);
        }

        if (line.DiscountPercent is < 0 or > 100)
        {
            throw ApiException.Validation($"lines[{i}].discountPercent", TaxErrorCodes.InvalidDiscount);
        }

        if (line.Taxes.Count(t => TaxKinds.IsVatLike(t.Code.Kind)) > 1)
        {
            // One VAT treatment per line: a line is standard rated, zero rated, exempt or out of scope.
            throw ApiException.Validation($"lines[{i}].taxes", TaxErrorCodes.CodeNotAllowed);
        }

        foreach (var t in line.Taxes)
        {
            if (t.Rate < 0 || t.Amount < 0)
            {
                throw ApiException.Validation($"lines[{i}].taxes", TaxErrorCodes.InvalidLine);
            }
        }
    }

    /// <summary>
    /// The non-withholding taxes of one unit of net amount (f) and the fixed amounts (g) of a line, exactly: a tax-inclusive gross G
    /// is net × (1 + f) + g, so net = (G − g) / (1 + f).
    /// </summary>
    public static (decimal Factor, decimal Fixed) InclusiveFactor(IReadOnlyList<TaxCalculationTax> taxes, decimal quantity)
    {
        decimal Simulate(decimal net)
        {
            decimal included = 0, sum = 0;
            foreach (var t in taxes.Where(t => !t.Code.IsWithholding && !TaxKinds.IsZeroRate(t.Code.Kind)))
            {
                var fixedAmount = t.Amount ?? (t.Code.RateKind == TaxRateKind.AmountPerUnit ? t.Rate * quantity : (decimal?)null);
                var amount = fixedAmount ?? (t.Code.CompoundBase ? net + included : net) * t.Rate / 100m;
                if (t.Code.IncludedInLaterBases)
                {
                    included += amount;
                }

                sum += amount;
            }

            return sum;
        }

        var g = Simulate(0);
        return (Simulate(1) - g, g);
    }

    private static void Spread(List<Work> work, TaxDiscount discount, bool inclusive, int decimals)
    {
        var weights = work.Sum(w => w.Weight);
        decimal amount;
        if (discount.Percent is > 0 and var pct)
        {
            if (pct > 100)
            {
                throw ApiException.Validation("documentDiscount.percent", TaxErrorCodes.InvalidDiscount);
            }

            amount = Round(weights * pct / 100m, decimals);
            foreach (var w in work)
            {
                w.GrossDiscount += (w.GrossLine - w.GrossDiscount) * pct / 100m;
            }
        }
        else if (discount.Amount is > 0 and var given)
        {
            // A tax-inclusive document discount is spread in gross terms, then each share is taken out of its line's taxes.
            if (inclusive)
            {
                var grossWeights = work.Select(w => w.GrossLine - w.GrossDiscount).ToList();
                if (given > grossWeights.Sum())
                {
                    throw ApiException.Validation("documentDiscount.amount", TaxErrorCodes.InvalidDiscount);
                }

                var grossShares = Allocate(given, grossWeights, decimals);
                for (var k = 0; k < work.Count; k++)
                {
                    work[k].GrossDiscount += grossShares[k];
                    work[k].Discount += Round(grossShares[k] / (1 + work[k].Factor), decimals);
                }

                return;
            }

            amount = Round(given, decimals);
        }
        else
        {
            return;
        }

        if (amount > weights)
        {
            throw ApiException.Validation("documentDiscount.amount", TaxErrorCodes.InvalidDiscount);
        }

        var shares = Allocate(amount, work.Select(w => w.Weight).ToList(), decimals);
        for (var k = 0; k < work.Count; k++)
        {
            work[k].Discount += shares[k];
        }
    }

    /// <summary>Splits <paramref name="amount"/> by <paramref name="weights"/>, rounded; the largest weight (the last of equals) takes the remainder.</summary>
    public static IReadOnlyList<decimal> Allocate(decimal amount, IReadOnlyList<decimal> weights, int decimals)
    {
        var total = weights.Sum();
        if (weights.Count == 0)
        {
            return [];
        }

        var shares = weights.Select(w => total == 0 ? 0 : Round(amount * w / total, decimals)).ToList();
        var residual = amount - shares.Sum();
        if (residual != 0)
        {
            var largest = 0;
            for (var k = 1; k < weights.Count; k++)
            {
                if (Math.Abs(weights[k]) >= Math.Abs(weights[largest]))
                {
                    largest = k;
                }
            }

            shares[largest] += residual;
        }

        return shares;
    }
}
