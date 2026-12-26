using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

class Reader
{
    [DllImport("msi.dll", CharSet = CharSet.Unicode)]
    static extern int MsiOpenDatabase(string path, IntPtr mode, out uint database);
    [DllImport("msi.dll", CharSet = CharSet.Unicode)]
    static extern int MsiDatabaseOpenView(uint database, string sql, out uint view);
    [DllImport("msi.dll")] static extern int MsiViewExecute(uint view, uint record);
    [DllImport("msi.dll")] static extern int MsiViewFetch(uint view, out uint record);
    [DllImport("msi.dll")] static extern uint MsiRecordGetFieldCount(uint record);
    [DllImport("msi.dll", CharSet = CharSet.Unicode)]
    static extern int MsiRecordGetString(uint record, uint field, StringBuilder value, ref uint length);
    [DllImport("msi.dll")] static extern int MsiRecordReadStream(uint record, uint field, byte[] data, ref uint length);
    [DllImport("msi.dll", CharSet = CharSet.Unicode)]
    static extern int MsiGetSummaryInformation(uint database, string path, uint updates, out uint summary);
    [DllImport("msi.dll", CharSet = CharSet.Unicode)]
    static extern int MsiSummaryInfoGetProperty(uint summary, uint property, out uint type,
        out int number, IntPtr time, StringBuilder value, ref uint length);
    [DllImport("msi.dll")] static extern int MsiCloseHandle(uint handle);

    static void Check(int result)
    {
        if (result != 0) throw new Exception("Windows Installer error " + result);
    }

    static void Main(string[] args)
    {
        Console.OutputEncoding = new UTF8Encoding(false);
        uint database;
        Check(MsiOpenDatabase(args[0], IntPtr.Zero, out database));
        if (args[1] == "summary")
        {
            uint summary;
            Check(MsiGetSummaryInformation(database, null, 0, out summary));
            foreach (uint property in new uint[] { 7, 9, 14, 15 })
            {
                var value = new StringBuilder(2048);
                uint length = (uint)value.Capacity, type;
                int number;
                Check(MsiSummaryInfoGetProperty(summary, property, out type,
                    out number, IntPtr.Zero, value, ref length));
                Console.WriteLine(type == 30 ? value.ToString() : number.ToString());
            }
            MsiCloseHandle(summary);
        }
        else
        {
            uint view, record;
            Check(MsiDatabaseOpenView(database, args[1], out view));
            Check(MsiViewExecute(view, 0));
            int result;
            while ((result = MsiViewFetch(view, out record)) == 0)
            {
                if (args.Length == 3)
                {
                    using (var stream = File.Create(args[2]))
                    {
                        byte[] buffer = new byte[65536];
                        uint length;
                        do
                        {
                            length = (uint)buffer.Length;
                            Check(MsiRecordReadStream(record, 1, buffer, ref length));
                            stream.Write(buffer, 0, (int)length);
                        } while (length != 0);
                    }
                }
                else
                {
                    for (uint i = 1; i <= MsiRecordGetFieldCount(record); i++)
                    {
                        if (i != 1) Console.Write('\t');
                        var value = new StringBuilder(2048);
                        uint length = (uint)value.Capacity;
                        Check(MsiRecordGetString(record, i, value, ref length));
                        Console.Write(value);
                    }
                    Console.WriteLine();
                }
                MsiCloseHandle(record);
            }
            if (result != 259) Check(result);
            MsiCloseHandle(view);
        }
        MsiCloseHandle(database);
    }
}
