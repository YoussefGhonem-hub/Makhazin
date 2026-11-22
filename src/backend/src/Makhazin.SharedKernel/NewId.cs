namespace Makhazin.SharedKernel;

/// <summary>
/// Sequential GUIDs that SQL Server sorts in creation order (the same layout as EF Core's
/// SequentialGuidValueGenerator), so clustered indexes stay append-only. Every entity gets its key
/// from here, on the client: offline devices and the audit log need the key before the row is saved.
/// </summary>
public static class NewId
{
    private static long _counter = DateTime.UtcNow.Ticks;

    public static Guid Next()
    {
        var guidBytes = Guid.NewGuid().ToByteArray();
        var counterBytes = BitConverter.GetBytes(Interlocked.Increment(ref _counter));
        if (!BitConverter.IsLittleEndian)
        {
            Array.Reverse(counterBytes);
        }

        guidBytes[08] = counterBytes[1];
        guidBytes[09] = counterBytes[0];
        guidBytes[10] = counterBytes[7];
        guidBytes[11] = counterBytes[6];
        guidBytes[12] = counterBytes[5];
        guidBytes[13] = counterBytes[4];
        guidBytes[14] = counterBytes[3];
        guidBytes[15] = counterBytes[2];
        return new Guid(guidBytes);
    }
}
