using System;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Security.Cryptography;
using System.Windows.Forms;

[assembly: AssemblyTitle("OMNID Setup")]
[assembly: AssemblyProduct("OMNID")]
[assembly: AssemblyVersion("APP_VERSION")]

internal static class Setup {
    static void Extract(string path) {
        using (Stream input = Assembly.GetExecutingAssembly().GetManifestResourceStream("omnid.msi"))
        using (FileStream output = new FileStream(path, FileMode.CreateNew, FileAccess.ReadWrite, FileShare.None))
        using (var sha = SHA256.Create()) {
            input.CopyTo(output);
            output.Position = 0;
            if (BitConverter.ToString(sha.ComputeHash(output)).Replace("-", "") != "MSI_HASH")
                throw new InvalidDataException("Package integrity check failed.");
        }
    }

    [STAThread]
    static int Main(string[] args) {
        try {
            if (args.Length != 0) {
                if (args.Length != 2 || args[0] != "--extract" ||
                    !String.Equals(Path.GetExtension(args[1]), ".msi", StringComparison.OrdinalIgnoreCase)) return 87;
                Extract(args[1]);
                return 0;
            }
            if (MessageBox.Show("Install the unsigned OMNID APP_VERSION test build for this Windows account?\n\nClose OMNID first. Back up older profiles before upgrading.",
                    "OMNID Setup", MessageBoxButtons.OKCancel, MessageBoxIcon.Warning,
                    MessageBoxDefaultButton.Button2) != DialogResult.OK) return 1602;
            string file = Path.Combine(Path.GetTempPath(), "OMNID-" + Guid.NewGuid().ToString("N") + ".msi");
            try {
                Extract(file);
                var start = new ProcessStartInfo(Path.Combine(Environment.SystemDirectory, "msiexec.exe"),
                    "/i \"" + file + "\" /passive /norestart") { UseShellExecute = false };
                using (var process = Process.Start(start)) {
                    process.WaitForExit();
                    int code = process.ExitCode;
                    if (code != 0 && code != 3010 && code != 1602)
                        MessageBox.Show("Windows Installer returned " + code + ".", "OMNID Setup");
                    return code;
                }
            } finally { File.Delete(file); }
        } catch (Exception ex) {
            if (args.Length == 0) MessageBox.Show(ex.Message, "OMNID Setup");
            return 1;
        }
    }
}
