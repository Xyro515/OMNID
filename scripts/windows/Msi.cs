using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;

internal static class Msi
{
    private const string InstallDir = "INSTALLFOLDER";
    private const string IconName = "OMNID.ico";
    private const string CabinetName = "payload.cab";
    private const string OlderProducts = "OMNID_OLDER_PRODUCTS";
    private const string NewerProducts = "OMNID_NEWER_PRODUCTS";
    private static readonly CultureInfo Invariant = CultureInfo.InvariantCulture;
    private static readonly Encoding Utf8 = new UTF8Encoding(false, true);

    private sealed class PayloadFile
    {
        internal FileInfo Source;
        internal string Parent;
        internal Guid Component;
        internal string Key { get { return "F" + Component.ToString("N"); } }
    }

    private sealed class PayloadDirectory
    {
        internal string Name;
        internal string Key;
        internal string Parent;
    }

    private sealed class Payload
    {
        internal readonly List<PayloadFile> Files = new List<PayloadFile>();
        internal readonly List<PayloadDirectory> Directories = new List<PayloadDirectory>();
        private readonly Guid upgradeCode;

        internal Payload(string stage, Guid upgradeCode)
        {
            this.upgradeCode = upgradeCode;
            ReadDirectory(new DirectoryInfo(stage), InstallDir, "");
        }

        private void ReadDirectory(DirectoryInfo directory, string key, string relativePath)
        {
            RejectReparsePoint(directory);
            foreach (var entry in directory.GetFileSystemInfos().OrderBy(item => item.Name, StringComparer.OrdinalIgnoreCase))
            {
                RejectReparsePoint(entry);
                string relative = relativePath + entry.Name;
                var child = entry as DirectoryInfo;
                if (child != null)
                {
                    string childKey = "D" + NamedGuid(upgradeCode, "directory:" + relative.ToUpperInvariant()).ToString("N");
                    Directories.Add(new PayloadDirectory { Name = entry.Name, Key = childKey, Parent = key });
                    ReadDirectory(child, childKey, relative + "\\");
                }
                else
                {
                    Files.Add(new PayloadFile {
                        Source = (FileInfo)entry,
                        Parent = key,
                        Component = NamedGuid(upgradeCode, "component:" + relative.ToUpperInvariant())
                    });
                }
            }
        }

        internal PayloadFile RootFile(string name)
        {
            var file = Files.SingleOrDefault(item => item.Parent == InstallDir &&
                string.Equals(item.Source.Name, name, StringComparison.OrdinalIgnoreCase));
            if (file == null) throw new IOException("Stage must contain " + name + " at its root.");
            return file;
        }
    }

    private sealed class ShortNames
    {
        private readonly HashSet<string> used;
        private int next;

        internal ShortNames(Payload payload)
        {
            used = new HashSet<string>(payload.Directories.Select(item => item.Name)
                .Concat(payload.Files.Select(item => item.Source.Name)), StringComparer.OrdinalIgnoreCase);
        }

        internal string Format(string name, bool directory)
        {
            if (name.Length > 255 || name.Any(char.IsControl) || name.Contains("|") || name.Contains(":"))
                throw new IOException("Unsupported MSI payload name: " + name);
            if (Regex.IsMatch(name, @"^[a-zA-Z0-9_]{1,8}(\.[a-zA-Z0-9_]{1,3})?\z"))
                return name;

            string alias;
            do
            {
                alias = "O" + (++next).ToString("X7", Invariant) + (directory ? "" : ".OMF");
            } while (!used.Add(alias));
            if (alias.Length + 1 + name.Length > 255)
                throw new IOException("MSI short and long names exceed the column length: " + name);
            return alias + "|" + name;
        }
    }

    public static int Main(string[] args)
    {
        try
        {
            Guid upgradeCode;
            if (args.Length != 4 || !Guid.TryParseExact(args[3], "B", out upgradeCode) ||
                args[3].Length != 38 || upgradeCode == Guid.Empty)
                throw new ArgumentException("Usage: Msi.exe <absolute stage directory> <absolute new output MSI> <version> <braced UpgradeCode GUID>");

            string stage = AbsolutePath(args[0]);
            string output = AbsolutePath(args[1]);
            string outputDirectory = Path.GetDirectoryName(output);
            string version = ProductVersion(args[2]);
            if (!Directory.Exists(stage)) throw new DirectoryNotFoundException("Stage directory does not exist.");
            if (outputDirectory == null || !Directory.Exists(outputDirectory))
                throw new DirectoryNotFoundException("Output parent directory does not exist.");
            if (File.Exists(output) || Directory.Exists(output)) throw new IOException("Output already exists.");

            var payload = new Payload(stage, upgradeCode);
            var exe = payload.RootFile("OMNID.exe");
            var icon = payload.RootFile(IconName);
            if (payload.Files.Count > short.MaxValue)
                throw new IOException("Stage exceeds the MSI file sequence limit.");

            string scratch = Path.Combine(outputDirectory, ".omnid-msi-" + Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(scratch);
            try
            {
                var sizes = MakeCabinet(payload, scratch);
                string package = Path.Combine(scratch, "package.msi");
                BuildDatabase(package, payload, sizes, exe, icon, version, upgradeCode);
                File.Move(package, output);
            }
            finally
            {
                Directory.Delete(scratch, true);
            }
            return 0;
        }
        catch (Exception error)
        {
            Console.Error.WriteLine("Msi: " + error.Message);
            return 1;
        }
    }

    private static string AbsolutePath(string value)
    {
        if (!Regex.IsMatch(value, @"^(?:[a-zA-Z]:[\\/]|[\\/]{2}[^?./\\][^/\\]*[\\/][^/\\]+)"))
            throw new ArgumentException("Stage and output paths must be absolute.");
        return Path.GetFullPath(value);
    }

    private static string ProductVersion(string input)
    {
        var parts = input.Split('.');
        int[] numbers = new int[3];
        int[] maxima = { 255, 255, 65535 };
        if (parts.Length != numbers.Length)
            throw new ArgumentException("Version must use Windows Installer X.Y.Z syntax.");
        for (int i = 0; i < parts.Length; i++)
        {
            if (!int.TryParse(parts[i], NumberStyles.None, Invariant, out numbers[i]) || numbers[i] > maxima[i])
                throw new ArgumentException("Version components must be decimal integers in the ranges 0-255, 0-255 and 0-65535.");
        }
        return string.Join(".", numbers.Select(Number));
    }

    private static string Number(int value)
    {
        return value.ToString(Invariant);
    }

    private static string Braced(Guid value)
    {
        return value.ToString("B").ToUpperInvariant();
    }

    private static Guid NamedGuid(Guid upgradeCode, string name)
    {
        // Use a name-based UUIDv8 with the normalized upgrade code and a SHA-256 digest.
        using (var sha = SHA256.Create())
        {
            var bytes = sha.ComputeHash(Utf8.GetBytes(upgradeCode.ToString("N") + ":" + name)).Take(16).ToArray();
            bytes[7] = (byte)((bytes[7] & 0x0f) | 0x80);
            bytes[8] = (byte)((bytes[8] & 0x3f) | 0x80);
            return new Guid(bytes);
        }
    }

    private static void RejectReparsePoint(FileSystemInfo entry)
    {
        if ((entry.Attributes & FileAttributes.ReparsePoint) != 0)
            throw new IOException("Stage contains a reparse point: " + entry.FullName);
    }

    private static List<int> MakeCabinet(Payload payload, string scratch)
    {
        string inputs = Path.Combine(scratch, "files");
        Directory.CreateDirectory(inputs);
        var sizes = new List<int>();
        // MakeCab reads an ANSI directive file. Use ASCII file keys for both source copies and cabinet members.
        using (var directives = new StreamWriter(Path.Combine(scratch, "payload.ddf"), false, Encoding.ASCII))
        {
            directives.WriteLine(".Set Cabinet=ON");
            directives.WriteLine(".Set Compress=ON");
            directives.WriteLine(".Set CompressionType=MSZIP");
            directives.WriteLine(".Set DiskDirectoryTemplate=.");
            directives.WriteLine(".Set CabinetNameTemplate=" + CabinetName);
            directives.WriteLine(".Set MaxDiskSize=0");
            directives.WriteLine(".Set MaxCabinetSize=0");
            foreach (var file in payload.Files)
            {
                file.Source.Refresh();
                RejectReparsePoint(file.Source);
                string copy = Path.Combine(inputs, file.Key);
                using (var source = new FileStream(file.Source.FullName, FileMode.Open, FileAccess.Read, FileShare.Read))
                {
                    if (source.Length > int.MaxValue) throw new IOException("File exceeds MSI size limit: " + file.Source.Name);
                    using (var destination = File.Create(copy)) source.CopyTo(destination);
                    sizes.Add((int)source.Length);
                }
                directives.WriteLine("files\\" + file.Key + " " + file.Key);
            }
        }

        var start = new ProcessStartInfo(Path.Combine(Environment.SystemDirectory, "makecab.exe"), "/V0 /F payload.ddf") {
            WorkingDirectory = scratch, UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true
        };
        using (var process = Process.Start(start))
        {
            string result = process.StandardOutput.ReadToEnd();
            process.WaitForExit();
            if (process.ExitCode != 0 || !File.Exists(Path.Combine(scratch, CabinetName)))
                throw new IOException("MakeCab failed (" + Number(process.ExitCode) + "): " + result.Trim());
        }
        return sizes;
    }

    private static void BuildDatabase(string path, Payload payload, List<int> sizes, PayloadFile exe,
        PayloadFile icon, string version, Guid upgradeCode)
    {
        string upgrade = Braced(upgradeCode);
        string product = Braced(NamedGuid(upgradeCode, "product:" + version));
        var shortNames = new ShortNames(payload);
        using (var db = new Database(path))
        {
            db.ImportCodePage();
            db.Import("Property", "Property Value", "s72 l0", "Property", new[] {
                new[] { "ProductName", "OMNID" },
                new[] { "Manufacturer", "OMNID" },
                new[] { "ProductLanguage", "1033" },
                new[] { "ProductVersion", version },
                new[] { "ProductCode", product },
                new[] { "UpgradeCode", upgrade },
                new[] { "ARPPRODUCTICON", IconName },
                new[] { "SecureCustomProperties", OlderProducts + ";" + NewerProducts }
            });

            var directories = new List<string[]> {
                new[] { "TARGETDIR", "", "SourceDir" },
                new[] { "LocalAppDataFolder", "TARGETDIR", "." },
                new[] { "ProgramMenuFolder", "TARGETDIR", "." },
                new[] { "ProgramsFolder", "LocalAppDataFolder", "Programs" },
                new[] { InstallDir, "ProgramsFolder", "OMNID" }
            };
            directories.AddRange(payload.Directories.Select(item =>
                new[] { item.Key, item.Parent, shortNames.Format(item.Name, true) }));
            db.Import("Directory", "Directory Directory_Parent DefaultDir", "s72 S72 l255", "Directory", directories);

            var components = new List<string[]>();
            var files = new List<string[]>();
            var registry = new List<string[]>();
            var featureComponents = new List<string[]>();
            for (int i = 0; i < payload.Files.Count; i++)
            {
                var file = payload.Files[i];
                string id = file.Component.ToString("N");
                string component = "C" + id;
                string anchor = "R" + id;
                // 64-bit components under the user profile use HKCU registry key paths.
                components.Add(new[] { component, Braced(file.Component), file.Parent, "260", "", anchor });
                registry.Add(new[] { anchor, "1", @"Software\OMNID\Installer\" + upgrade, id, "1", component });
                files.Add(new[] { file.Key, component, shortNames.Format(file.Source.Name, false),
                    Number(sizes[i]), "", "", "16896", Number(i + 1) });
                featureComponents.Add(new[] { "Main", component });
            }
            db.Import("Component", "Component ComponentId Directory_ Attributes Condition KeyPath",
                "s72 S38 s72 i2 S255 S72", "Component", components);
            db.Import("Registry", "Registry Root Key Name Value Component_",
                "s72 i2 l255 L255 L0 s72", "Registry", registry);
            db.Import("File", "File Component_ FileName FileSize Version Language Attributes Sequence",
                "s72 s72 l255 i4 S72 S20 I2 i2", "File", files);
            db.Import("Feature", "Feature Feature_Parent Title Description Display Level Directory_ Attributes",
                "s38 S38 L64 L255 I2 i2 S72 i2", "Feature", new[] {
                    new[] { "Main", "", "OMNID", "", "1", "1", InstallDir, "0" }
                });
            db.Import("FeatureComponents", "Feature_ Component_", "s38 s72", "Feature_ Component_", featureComponents);
            db.Import("Media", "DiskId LastSequence DiskPrompt Cabinet VolumeLabel Source",
                "i2 i4 L64 S255 S32 S72", "DiskId", new[] {
                    new[] { "1", Number(payload.Files.Count), "", "#" + CabinetName, "", "" }
                });
            db.Import("Shortcut", "Shortcut Directory_ Name Component_ Target Arguments Description Hotkey Icon_ IconIndex ShowCmd WkDir DisplayResourceDLL DisplayResourceId DescriptionResourceDLL DescriptionResourceId",
                "s72 s72 l128 s72 s72 S255 L255 I2 S72 I2 I2 S72 S255 I2 S255 I2", "Shortcut", new[] {
                    new[] { "StartMenuShortcut", "ProgramMenuFolder", "OMNID", "C" + exe.Component.ToString("N"),
                        "[#" + exe.Key + "]", "", "OMNID", "", IconName, "0", "1", InstallDir, "", "", "", "" }
                });
            db.Import("Upgrade", "UpgradeCode VersionMin VersionMax Language Attributes Remove ActionProperty",
                "s38 S20 S20 S255 i4 S255 s72", "UpgradeCode VersionMin VersionMax Language Attributes", new[] {
                    new[] { upgrade, "", version, "", "0", "", OlderProducts },
                    new[] { upgrade, version, "", "", "2", "", NewerProducts }
                });
            db.Import("LaunchCondition", "Condition Description", "s255 l255", "Condition", new[] {
                new[] { "NOT " + NewerProducts, "A newer version of OMNID is already installed." },
                new[] { "NOT ALLUSERS", "OMNID must be installed for the current user." }
            });

            WriteSequences(db);
            db.Import("Icon", "Name Data", "s72 v0", "Name", new string[0][]);
            db.InsertStream("Icon", IconName, Path.Combine(db.Folder, "files", icon.Key));
            db.InsertStream("_Streams", CabinetName, Path.Combine(db.Folder, CabinetName));
            db.WriteSummary();
            db.Commit();
        }
    }

    private static void WriteSequences(Database db)
    {
        db.Sequence("InstallUISequence", new[] {
            "FindRelatedProducts 25", "LaunchConditions 100", "CostInitialize 800",
            "FileCost 900", "CostFinalize 1000", "ExecuteAction 1300"
        });
        db.Sequence("InstallExecuteSequence", new[] {
            "FindRelatedProducts 25", "LaunchConditions 100", "CostInitialize 800", "FileCost 900",
            "CostFinalize 1000", "InstallValidate 1400", "InstallInitialize 1500",
            "RemoveExistingProducts 1501", "ProcessComponents 1600", "UnpublishFeatures 1800",
            "RemoveRegistryValues 2600", "RemoveShortcuts 3200", "RemoveFiles 3500", "RemoveFolders 3600",
            "InstallFiles 4000", "CreateShortcuts 4500", "WriteRegistryValues 5000",
            "RegisterUser 6000", "RegisterProduct 6100", "PublishFeatures 6300",
            "PublishProduct 6400", "InstallFinalize 6600"
        });
        db.Sequence("AdminUISequence", new[] {
            "CostInitialize 800", "FileCost 900", "CostFinalize 1000", "ExecuteAction 1300"
        });
        db.Sequence("AdminExecuteSequence", new[] {
            "CostInitialize 800", "FileCost 900", "CostFinalize 1000", "InstallValidate 1400",
            "InstallInitialize 1500", "InstallAdminPackage 3900", "InstallFiles 4000", "InstallFinalize 6600"
        });
    }

    private sealed class Database : IDisposable
    {
        private readonly uint handle;
        internal readonly string Folder;

        internal Database(string path)
        {
            Folder = Path.GetDirectoryName(path);
            Check(Native.MsiOpenDatabase(path, new IntPtr(3), out handle), "create database");
        }

        internal void ImportCodePage()
        {
            const string name = "_ForceCodepage.idt";
            File.WriteAllText(Path.Combine(Folder, name), "\r\n\r\n65001\t_ForceCodepage\r\n", Encoding.ASCII);
            Check(Native.MsiDatabaseImport(handle, Folder, name), "set database code page");
        }

        internal void Import(string table, string columns, string types, string keys, IEnumerable<string[]> rows)
        {
            string name = table + ".idt";
            using (var file = new StreamWriter(Path.Combine(Folder, name), false, Utf8))
            {
                file.WriteLine(columns.Replace(' ', '\t'));
                file.WriteLine(types.Replace(' ', '\t'));
                file.WriteLine(table + "\t" + keys.Replace(' ', '\t'));
                foreach (var row in rows) file.WriteLine(string.Join("\t", row));
            }
            Check(Native.MsiDatabaseImport(handle, Folder, name), "import " + table);
        }

        internal void Sequence(string table, IEnumerable<string> actions)
        {
            Import(table, "Action Condition Sequence", "s72 S255 I2", "Action", actions.Select(action => {
                var parts = action.Split(' ');
                return new[] { parts[0], "", parts[1] };
            }));
        }

        internal void InsertStream(string table, string name, string source)
        {
            uint view;
            // The name and data columns are common to the Icon table and the embedded-cabinet stream.
            string sql = string.Format(Invariant, "INSERT INTO `{0}` (`Name`, `Data`) VALUES (?, ?)", table);
            Check(Native.MsiDatabaseOpenView(handle, sql, out view), "open " + table + " view");
            uint record = Native.MsiCreateRecord(2);
            try
            {
                Check(Native.MsiRecordSetString(record, 1, name), "name stream " + name);
                Check(Native.MsiRecordSetStream(record, 2, source), "read stream " + name);
                Check(Native.MsiViewExecute(view, record), "insert stream " + name);
            }
            finally
            {
                Native.MsiCloseHandle(record);
                Native.MsiCloseHandle(view);
            }
        }

        internal void WriteSummary()
        {
            uint summary;
            Check(Native.MsiGetSummaryInformation(handle, null, 11, out summary), "open summary information");
            try
            {
                SetSummary(summary, 1, 2, 1252, null);
                SetSummary(summary, 2, 30, 0, "Installation Database");
                SetSummary(summary, 3, 30, 0, "OMNID");
                SetSummary(summary, 4, 30, 0, "OMNID");
                SetSummary(summary, 7, 30, 0, "x64;1033");
                SetSummary(summary, 9, 30, 0, Braced(Guid.NewGuid()));
                SetSummary(summary, 14, 3, 500, null);
                SetSummary(summary, 15, 3, 10, null); // Compressed source, no elevated privileges.
                SetSummary(summary, 18, 30, 0, "OMNID");
                SetSummary(summary, 19, 3, 2, null);
                Check(Native.MsiSummaryInfoPersist(summary), "persist summary information");
            }
            finally
            {
                Native.MsiCloseHandle(summary);
            }
        }

        private static void SetSummary(uint summary, uint property, uint type, int number, string value)
        {
            Check(Native.MsiSummaryInfoSetProperty(summary, property, type, number, IntPtr.Zero, value),
                "set summary property " + Number((int)property));
        }

        internal void Commit() { Check(Native.MsiDatabaseCommit(handle), "commit database"); }
        public void Dispose() { Native.MsiCloseHandle(handle); }

        private static void Check(uint result, string operation)
        {
            if (result != 0)
                throw new IOException(operation + " failed (Windows Installer error " + result.ToString(Invariant) + ").");
        }
    }

    private static class Native
    {
        [DllImport("msi.dll", CharSet = CharSet.Unicode)]
        internal static extern uint MsiOpenDatabase(string path, IntPtr mode, out uint database);
        [DllImport("msi.dll", CharSet = CharSet.Unicode)]
        internal static extern uint MsiDatabaseImport(uint database, string folder, string file);
        [DllImport("msi.dll", CharSet = CharSet.Unicode)]
        internal static extern uint MsiDatabaseOpenView(uint database, string query, out uint view);
        [DllImport("msi.dll")]
        internal static extern uint MsiCreateRecord(uint fields);
        [DllImport("msi.dll", CharSet = CharSet.Unicode)]
        internal static extern uint MsiRecordSetString(uint record, uint field, string value);
        [DllImport("msi.dll", CharSet = CharSet.Unicode)]
        internal static extern uint MsiRecordSetStream(uint record, uint field, string path);
        [DllImport("msi.dll")]
        internal static extern uint MsiViewExecute(uint view, uint record);
        [DllImport("msi.dll", CharSet = CharSet.Unicode)]
        internal static extern uint MsiGetSummaryInformation(uint database, string path, uint updates, out uint summary);
        [DllImport("msi.dll", CharSet = CharSet.Unicode)]
        internal static extern uint MsiSummaryInfoSetProperty(uint summary, uint property, uint type,
            int number, IntPtr time, string value);
        [DllImport("msi.dll")]
        internal static extern uint MsiSummaryInfoPersist(uint summary);
        [DllImport("msi.dll")]
        internal static extern uint MsiDatabaseCommit(uint database);
        [DllImport("msi.dll")]
        internal static extern uint MsiCloseHandle(uint handle);
    }
}
