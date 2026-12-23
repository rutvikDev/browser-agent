using System;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Win32;

[assembly: AssemblyTitle("Smart Browser Assistant Tab Reader Setup")]

internal static class OpenTabsSetup
{
    private const string HostName = "com.smartbrowser.open_tabs";
    private const string OriginPrefix = "chrome-extension://";
    private const string RegistryPath = @"Software\Google\Chrome\NativeMessagingHosts\" + HostName;
    private static readonly Regex ExtensionIdPattern = new Regex(@"\A[a-p]{32}\z");
    private static readonly Regex OriginPattern = new Regex(@"\Achrome-extension://[a-p]{32}/\z");
    private static readonly Encoding Utf8 = new UTF8Encoding(false);

    [STAThread]
    private static void Main()
    {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        using (var form = new Form
        {
            Text = "Install Windows Tab Reader",
            StartPosition = FormStartPosition.CenterScreen,
            ClientSize = new Size(500, 210),
            FormBorderStyle = FormBorderStyle.FixedDialog,
            MaximizeBox = false,
            Font = SystemFonts.MessageBoxFont,
        })
        {
            var layout = new TableLayoutPanel
            {
                Dock = DockStyle.Fill,
                ColumnCount = 1,
                RowCount = 5,
                Padding = new Padding(16),
            };
            for (var row = 0; row < layout.RowCount; row++)
                layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));

            var downloadedName = Path.GetFileNameWithoutExtension(Application.ExecutablePath);
            var downloadedId = Regex.Match(downloadedName, @"\Ainstall-tab-reader-([a-p]{32})(?: \(\d+\))?\z");
            var intro = new Label
            {
                AutoSize = true,
                MaximumSize = new Size(460, 0),
                Text = "Connect the Windows tab reader to Smart Browser Assistant in Chrome.",
            };
            var label = new Label { AutoSize = true, Text = "Chrome extension ID" };
            var extensionId = new TextBox
            {
                AccessibleName = label.Text,
                Dock = DockStyle.Fill,
                Text = downloadedId.Success ? downloadedId.Groups[1].Value : "",
            };
            var install = new Button { Text = "Install", AutoSize = true };
            var status = new Label
            {
                AutoSize = true,
                MaximumSize = new Size(460, 0),
                Text = downloadedId.Success ? "" : "Copy the ID from the Smart Browser Assistant card in chrome://extensions.",
            };
            layout.Controls.Add(intro, 0, 0);
            layout.Controls.Add(label, 0, 1);
            layout.Controls.Add(extensionId, 0, 2);
            layout.Controls.Add(install, 0, 3);
            layout.Controls.Add(status, 0, 4);
            form.Controls.Add(layout);
            form.AcceptButton = install;

            install.Click += (sender, args) =>
            {
                if (install.Text == "Done")
                {
                    form.Close();
                    return;
                }

                var id = extensionId.Text.Trim();
                if (!ExtensionIdPattern.IsMatch(id))
                {
                    status.ForeColor = Color.Firebrick;
                    status.Text = "Enter the 32-letter extension ID shown in Chrome.";
                    extensionId.Focus();
                    return;
                }

                try
                {
                    Register(id);
                    status.ForeColor = SystemColors.ControlText;
                    status.Text = "Installed. In Smart Browser Assistant, open Tryst and scan again.";
                    extensionId.ReadOnly = true;
                    install.Text = "Done";
                }
                catch (Exception error)
                {
                    status.ForeColor = Color.Firebrick;
                    status.Text = "The tab reader could not be installed. " + error.Message;
                }
            };
            Application.Run(form);
        }
    }

    private static void Register(string id)
    {
        byte[] executable;
        using (var payload = Assembly.GetExecutingAssembly().GetManifestResourceStream("OpenTabsHost"))
        using (var bytes = new MemoryStream())
        {
            if (payload == null)
                throw new InvalidOperationException("The tab reader is missing from this installer.");
            payload.CopyTo(bytes);
            executable = bytes.ToArray();
        }

        var folder = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "SmartBrowserAssistant", "OpenTabs");
        string version;
        using (var hash = SHA256.Create())
            version = BitConverter.ToString(hash.ComputeHash(executable)).Replace("-", "").ToLowerInvariant();
        var readerFolder = Path.Combine(folder, "reader-" + version);
        Directory.CreateDirectory(readerFolder);
        var reader = Path.Combine(readerFolder, "open-tabs.exe");
        if (!File.Exists(reader))
            WriteAtomically(reader, executable);

        var manifest = Path.Combine(folder, "native-host.json");
        var serializer = new JavaScriptSerializer();
        var origins = ReadOrigins(manifest, serializer);
        origins.Add(OriginPrefix + id + "/");
        var json = serializer.Serialize(new
        {
            name = HostName,
            description = "Smart Browser Assistant Windows tab reader",
            path = reader,
            type = "stdio",
            allowed_origins = origins,
        });
        WriteAtomically(manifest, Utf8.GetBytes(json));

        var registryViews = Environment.Is64BitOperatingSystem
            ? new[] { RegistryView.Registry32, RegistryView.Registry64 } : new[] { RegistryView.Registry32 };
        foreach (var view in registryViews)
        {
            using (var user = RegistryKey.OpenBaseKey(RegistryHive.CurrentUser, view))
            using (var key = user.CreateSubKey(RegistryPath))
                key.SetValue("", manifest, RegistryValueKind.String);
        }
    }

    private static HashSet<string> ReadOrigins(string manifest, JavaScriptSerializer serializer)
    {
        var origins = new HashSet<string>(StringComparer.Ordinal);
        if (!File.Exists(manifest))
            return origins;
        try
        {
            var existing = serializer.Deserialize<Dictionary<string, object>>(File.ReadAllText(manifest, Utf8));
            object name, values;
            if (existing != null && existing.TryGetValue("name", out name) && Equals(name, HostName) &&
                existing.TryGetValue("allowed_origins", out values) && values is object[])
            {
                foreach (var item in (object[])values)
                {
                    var origin = item as string;
                    if (origin != null && OriginPattern.IsMatch(origin))
                        origins.Add(origin);
                }
            }
        }
        catch (ArgumentException) { /* A broken manifest can be replaced by this installer. */ }
        catch (InvalidOperationException) { /* A broken manifest can be replaced by this installer. */ }
        return origins;
    }

    private static void WriteAtomically(string path, byte[] contents)
    {
        var staged = path + "." + Guid.NewGuid().ToString("N") + ".tmp";
        try
        {
            File.WriteAllBytes(staged, contents);
            if (File.Exists(path))
                File.Replace(staged, path, null);
            else
                File.Move(staged, path);
        }
        finally { File.Delete(staged); }
    }
}
