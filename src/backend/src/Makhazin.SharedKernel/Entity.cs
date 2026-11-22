namespace Makhazin.SharedKernel;

/// <summary>Base of every persisted entity. The key is set on creation (see <see cref="NewId"/>).</summary>
public abstract class Entity
{
    public Guid Id { get; set; } = NewId.Next();
}

/// <summary>Entities deleted through the recycle bin: kept for 30 days, hidden by a global query filter.</summary>
public interface ISoftDeletable
{
    DateTimeOffset? DeletedAt { get; set; }
    Guid? DeletedBy { get; set; }
}

/// <summary>A DbContext that can really delete soft-deletable rows (recycle-bin purges).</summary>
public interface ISupportsHardDelete
{
    bool HardDeleteMode { get; set; }
}

/// <summary>Optimistic concurrency with a SQL Server rowversion column.</summary>
public interface IHasRowVersion
{
    byte[] RowVersion { get; set; }
}

/// <summary>Creation and last-change stamps, filled by the auditing interceptor.</summary>
public interface IHasTimestamps
{
    DateTimeOffset CreatedAt { get; set; }
    Guid? CreatedBy { get; set; }
    DateTimeOffset? UpdatedAt { get; set; }
    Guid? UpdatedBy { get; set; }
}

/// <summary>Entities that are never written to the audit log (the log itself, the outbox, caches).</summary>
[AttributeUsage(AttributeTargets.Class)]
public sealed class NotAuditedAttribute : Attribute;

/// <summary>A property whose value is never written to the audit log (hashes, secrets).</summary>
[AttributeUsage(AttributeTargets.Property)]
public sealed class AuditMaskAttribute : Attribute;

/// <summary>A name kept in both languages (SPEC §3: names are written in Arabic and English).</summary>
public interface IBilingualName
{
    string NameAr { get; }
    string NameEn { get; }
}
