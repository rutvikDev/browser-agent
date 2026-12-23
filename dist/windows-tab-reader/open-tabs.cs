using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Automation;
using System.Windows.Forms;

internal static class OpenTabs
{
    private const int MaxMessageSize = 1024 * 1024;
    private const int InteractiveScanMilliseconds = 25000;
    private const string TrystDomain = "tryst.link";
    private const string Unavailable = "{\"status\":\"unavailable\"}";
    private static readonly Encoding Utf8 = new UTF8Encoding(false, true);
    private static readonly Condition BrowserWindowClass = new OrCondition(
        ClassName("Chrome_WidgetWin_1"), ClassName("MozillaWindowClass"));
    private static readonly Condition TabControl = new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Tab);
    private static readonly Condition TabItem = new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.TabItem);
    private static readonly Condition SelectedTab = new AndCondition(TabItem,
        new PropertyCondition(SelectionItemPattern.IsSelectedProperty, true));
    private static readonly Condition AddressBar = new AndCondition(
        new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Edit),
        new OrCondition(ClassName("OmniboxViewViews"),
            new PropertyCondition(AutomationElement.AutomationIdProperty, "urlbar-input")));
    private static readonly Condition Document = new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Document);
    private static readonly Condition TabSearchDocument = new AndCondition(Document,
        new PropertyCondition(AutomationElement.NameProperty, "Tab Search"));
    private static readonly Condition TabSearchInput = new PropertyCondition(AutomationElement.AutomationIdProperty, "searchInput");
    private static readonly Condition TabSearchList = new PropertyCondition(AutomationElement.AutomationIdProperty, "tabsList");
    private static readonly Condition TabSearchRow = new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.ListItem);
    private static readonly Condition TabSearchClose = new PropertyCondition(AutomationElement.AutomationIdProperty, "closeButton");
    private static readonly Regex TabSearchHost = new Regex(
        @"(?<=\s)(?:[a-z0-9-]+\.)*tryst\.link\.?\s+(?:\d+\s+(?:secs?|mins?|hrs?|days?|wks?|mos?|yrs?|seconds?|minutes?|hours?|weeks?|months?|years?)\s+ago|just now)\s+Open Tab\z",
        RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);
    private static readonly Regex TrystTabTitle = new Regex(@"\btryst(?:\.link)?\b",
        RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);
    private static readonly Condition BrowserTabStrip = new AndCondition(TabControl,
        new OrCondition(ClassName("TabContainer"), ClassName("TabStrip"),
            ClassName("VerticalTabStripRegionView"), ClassName("VerticalTabStripView"),
            ClassName("EdgeTabStripRegionView"), ClassName("EdgeTabContainerImpl"),
            new PropertyCondition(AutomationElement.AutomationIdProperty, "tabbrowser-tabs")));
    private static readonly Dictionary<string, string> BrowserNames = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase)
    {
        { "chrome", "Chrome" },
        { "chromium", "Chromium" },
        { "msedge", "Microsoft Edge" },
        { "firefox", "Firefox" },
        { "brave", "Brave" },
        { "opera", "Opera" },
        { "opera_gx", "Opera GX" },
        { "vivaldi", "Vivaldi" },
        { "SunBrowser", "AdsPower SunBrowser" },
        { "FlowerBrowser", "AdsPower FlowerBrowser" },
        { "waterfox", "Waterfox" },
        { "librewolf", "LibreWolf" },
        { "floorp", "Floorp" },
        { "zen", "Zen Browser" },
        { "arc", "Arc" },
    };

    private sealed class BrowserWindow
    {
        public string Browser { get; set; }
        public string[] Titles { get; set; }
        public AutomationElement Window { get; set; }
        public AutomationElement Strip { get; set; }
        public IntPtr Handle { get; set; }
        public int ProcessId { get; set; }
        public string ProcessName { get; set; }
        public bool Profile { get; set; }
        public bool DashboardProfile { get; set; }
    }

    [StructLayout(LayoutKind.Sequential, Pack = 4)]
    private struct PropertyKey
    {
        public Guid FormatId;
        public uint PropertyId;
    }

    [StructLayout(LayoutKind.Explicit)]
    private struct PropertyValue
    {
        [FieldOffset(0)] public ushort Type;
        [FieldOffset(8)] public IntPtr Pointer;
        [FieldOffset(8)] private NativeBlob layout;

        [StructLayout(LayoutKind.Sequential)]
        private struct NativeBlob
        {
            public uint Size;
            public IntPtr Bytes;
        }
    }

    [ComImport, Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IPropertyStore
    {
        [PreserveSig] int GetCount(out uint count);
        [PreserveSig] int GetAt(uint index, out PropertyKey key);
        [PreserveSig] int GetValue(ref PropertyKey key, out PropertyValue value);
    }

    [DllImport("shell32.dll")]
    private static extern int SHGetPropertyStoreForWindow(IntPtr window, ref Guid iid, out IPropertyStore store);

    [DllImport("ole32.dll")]
    private static extern int PropVariantClear(ref PropertyValue value);

    [DllImport("user32.dll")]
    private static extern IntPtr GetForegroundWindow();

    [DllImport("user32.dll")]
    private static extern IntPtr GetAncestor(IntPtr window, uint flags);

    [DllImport("user32.dll")]
    private static extern bool SetForegroundWindow(IntPtr window);

    [DllImport("user32.dll")]
    private static extern bool IsIconic(IntPtr window);

    private static bool HasBrowserFocus(IntPtr browser)
    {
        const uint rootOwner = 3;
        var foreground = GetForegroundWindow();
        return foreground == browser || GetAncestor(foreground, rootOwner) == browser;
    }

    [STAThread]
    private static void Main(string[] args)
    {
        if (args.Length == 0)
        {
            ShowDesktopWindow();
            return;
        }
        if (!Regex.IsMatch(args[0], @"\Achrome-extension://[a-p]{32}/\z"))
            return;

        using (var input = new BinaryReader(Console.OpenStandardInput(), Utf8))
        using (var output = new BinaryWriter(Console.OpenStandardOutput(), Utf8))
        {
            var reply = Unavailable;
            try
            {
                var serializer = new JavaScriptSerializer();
                var request = serializer.Deserialize<Dictionary<string, string>>(Read(input));
                string action;
                if (request != null && request.TryGetValue("action", out action) && action == "list-tryst")
                {
                    var scan = Task.Run(() =>
                    {
                        var windows = ReadTrystWindows(args);
                        return new
                        {
                            status = "ok",
                            windows = windows.Select(window => window.Titles),
                            browsers = windows.Select(window => window.Browser),
                            profiles = windows.Select(window => window.Profile),
                            dashboardProfile = windows.Select(window => window.DashboardProfile),
                        };
                    });
                    if (scan.Wait(35000))
                        reply = serializer.Serialize(scan.Result);
                }
            }
            catch (Exception) { /* Chrome receives a status if the desktop scan cannot finish. */ }
            Write(output, reply);
        }
    }

    private static PropertyCondition ClassName(string name)
    {
        return new PropertyCondition(AutomationElement.ClassNameProperty, name);
    }

    private static IntPtr CallingWindow(string[] args)
    {
        const string parentArgument = "--parent-window=";
        var argument = args.FirstOrDefault(value => value.StartsWith(parentArgument, StringComparison.Ordinal));
        long handle;
        return argument != null && long.TryParse(argument.Substring(parentArgument.Length), out handle)
            ? new IntPtr(handle) : IntPtr.Zero;
    }

    private static string BrowserProfileKey(BrowserWindow browser)
    {
        var iid = typeof(IPropertyStore).GUID;
        IPropertyStore store;
        if (SHGetPropertyStoreForWindow(browser.Handle, ref iid, out store) < 0 || store == null)
            return null;
        try
        {
            var key = new PropertyKey { FormatId = new Guid("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3"), PropertyId = 5 };
            PropertyValue value;
            if (store.GetValue(ref key, out value) < 0)
                return null;
            try
            {
                // VT_LPWSTR, the window's AppUserModelID.
                var id = value.Type == 31 ? Marshal.PtrToStringUni(value.Pointer) : null;
                return string.IsNullOrEmpty(id) ? null : browser.ProcessId + ":" + id;
            }
            finally { PropVariantClear(ref value); }
        }
        finally { Marshal.ReleaseComObject(store); }
    }

    private static bool SupportsTabSearch(string processName)
    {
        return string.Equals(processName, "chrome", StringComparison.OrdinalIgnoreCase) ||
            string.Equals(processName, "chromium", StringComparison.OrdinalIgnoreCase) ||
            string.Equals(processName, "SunBrowser", StringComparison.OrdinalIgnoreCase) ||
            string.Equals(processName, "brave", StringComparison.OrdinalIgnoreCase);
    }

    private static List<BrowserWindow> ReadTrystWindows(string[] args)
    {
        var caller = CallingWindow(args);
        var windows = ReadBrowserWindows(true);
        var profiles = windows.GroupBy(window => SupportsTabSearch(window.ProcessName)
            ? BrowserProfileKey(window) ?? "window:" + window.Handle : "window:" + window.Handle);
        var windowCounts = windows.GroupBy(window => window.ProcessId).ToDictionary(group => group.Key, group => group.Count());
        var results = new List<BrowserWindow>();
        var focused = caller;
        var time = Stopwatch.StartNew();
        try
        {
            foreach (var profile in profiles.OrderByDescending(group => group.Any(window => window.Handle == caller))
                .ThenByDescending(group => SupportsTabSearch(group.First().ProcessName)))
            {
                bool dashboardProfile = profile.Any(window => window.Handle == caller);
                var representative = profile.OrderByDescending(window => window.Handle == caller)
                    .ThenBy(window => IsIconic(window.Handle)).First();
                List<string> searched = null;
                if (SupportsTabSearch(representative.ProcessName) && focused != IntPtr.Zero &&
                    (dashboardProfile || !profile.Key.StartsWith("window:", StringComparison.Ordinal) ||
                        windowCounts[representative.ProcessId] == 1) &&
                    HasBrowserFocus(focused) && time.ElapsedMilliseconds < InteractiveScanMilliseconds)
                {
                    var target = representative.Handle;
                    // Prefer a visible window from the same profile so the scan can leave minimized windows alone.
                    if (!IsIconic(target) && FocusBrowser(target))
                    {
                        focused = target;
                        searched = ReadChromeTabSearch(representative);
                    }
                }
                if (searched != null && searched.Count > 0)
                {
                    var listed = new List<string>(searched);
                    foreach (var title in profile.SelectMany(window => window.Titles))
                    {
                        if (!listed.Remove(title))
                            searched.Add(title);
                    }
                    if (searched.Count > 0)
                        results.Add(new BrowserWindow { Browser = representative.Browser, Titles = searched.ToArray(),
                            Profile = true, DashboardProfile = dashboardProfile });
                    continue;
                }

                foreach (var window in profile)
                {
                    if (focused != IntPtr.Zero && HasBrowserFocus(focused) && time.ElapsedMilliseconds < InteractiveScanMilliseconds)
                    {
                        window.Titles = ReadCandidateTabs(window, focused, time);
                        if (HasBrowserFocus(window.Handle))
                            focused = window.Handle;
                    }
                    window.DashboardProfile = dashboardProfile;
                    if (window.Titles.Length > 0)
                        results.Add(window);
                }
            }
        }
        finally
        {
            if (focused != IntPtr.Zero && focused != caller && HasBrowserFocus(focused))
                FocusBrowser(caller);
        }
        return results;
    }

    private static bool FocusBrowser(IntPtr handle)
    {
        if (HasBrowserFocus(handle))
            return true;
        if (!SetForegroundWindow(handle))
            return false;
        var wait = Stopwatch.StartNew();
        while (!HasBrowserFocus(handle) && wait.ElapsedMilliseconds < 400)
            Thread.Sleep(20);
        return HasBrowserFocus(handle);
    }

    private static List<string> ReadChromeTabSearch(BrowserWindow browser)
    {
        var matches = new List<string>();
        var parentWindow = browser.Handle;
        var window = browser.Window;
        bool opened = false;
        try
        {
            object pattern;
            if (FindTabSearchPanel(window) != null || !HasBrowserFocus(parentWindow))
                return null;

            // Use Chrome's own Tab Search UI to inspect its background tabs.
            SendKeys.SendWait("^+a");
            opened = true;
            var input = WaitForTabSearchElement(window, TabSearchInput);
            if (input == null || !HasBrowserFocus(parentWindow) ||
                !input.TryGetCurrentPattern(ValuePattern.Pattern, out pattern))
                return null;
            ((ValuePattern)pattern).SetValue(TrystDomain);

            var wait = Stopwatch.StartNew();
            while (wait.ElapsedMilliseconds < 1600 && HasBrowserFocus(parentWindow))
            {
                var status = input.Current.Name;
                if (status.IndexOf("No tabs found", StringComparison.OrdinalIgnoreCase) >= 0)
                    return matches;
                if (status.EndsWith("For '" + TrystDomain + "'", StringComparison.OrdinalIgnoreCase))
                    break;
                Thread.Sleep(40);
            }
            if (!HasBrowserFocus(parentWindow))
                return null;
            var list = WaitForTabSearchElement(window, TabSearchList);
            if (list == null)
                return null;

            foreach (AutomationElement row in list.FindAll(TreeScope.Children, TabSearchRow))
            {
                var match = ReadTabSearchRow(row);
                if (match != null)
                    matches.Add(match);
            }
            return matches;
        }
        catch (ElementNotAvailableException) { /* The browser or its search panel closed. */ }
        catch (InvalidOperationException) { /* This browser does not expose the Tab Search controls. */ }
        catch (COMException) { /* Windows could not reach the Tab Search controls. */ }
        finally
        {
            if (opened && HasBrowserFocus(parentWindow))
            {
                try
                {
                    if (FindTabSearchPanel(window) != null)
                        SendKeys.SendWait("{ESC}");
                }
                catch (ElementNotAvailableException) { }
                catch (InvalidOperationException) { }
                catch (COMException) { }
            }
        }
        return null;
    }

    private static AutomationElement FindTabSearchPanel(AutomationElement window)
    {
        var popup = window.FindFirst(TreeScope.Descendants, ClassName("WebUIBubbleDialogView"));
        return popup == null ? null : popup.FindFirst(TreeScope.Descendants, TabSearchDocument);
    }

    private static AutomationElement WaitForTabSearchElement(AutomationElement window, Condition condition)
    {
        var wait = Stopwatch.StartNew();
        while (wait.ElapsedMilliseconds < 1400)
        {
            var panel = FindTabSearchPanel(window);
            if (panel != null)
            {
                var element = panel.FindFirst(TreeScope.Descendants, condition);
                if (element != null)
                    return element;
            }
            Thread.Sleep(40);
        }
        return null;
    }

    private static string ReadTabSearchRow(AutomationElement row)
    {
        var label = row.Current.Name;
        var host = TabSearchHost.Match(label);
        if (!host.Success)
            return null;
        var close = row.FindFirst(TreeScope.Descendants, TabSearchClose);
        const string closeLabel = "Close Tab ";
        var name = close == null ? "" : close.Current.Name;
        if (!name.StartsWith(closeLabel, StringComparison.Ordinal))
            return null;
        var title = name.Substring(closeLabel.Length).Trim();
        var titleStart = label.IndexOf(title, StringComparison.Ordinal);
        if (titleStart < 0 || titleStart + title.Length >= host.Index)
            return null;
        return TabTitle(title);
    }

    private static bool IsBrowserControl(AutomationElement element, AutomationElement window)
    {
        var walker = TreeWalker.ControlViewWalker;
        for (var parent = walker.GetParent(element); parent != null; parent = walker.GetParent(parent))
        {
            if (parent.Equals(window))
                return true;
            if (parent.Current.ControlType == ControlType.Document)
                return false;
        }
        return false;
    }

    private static IEnumerable<AutomationElement> BrowserControls(AutomationElement root)
    {
        var parents = new Queue<AutomationElement>();
        parents.Enqueue(root);
        while (parents.Count > 0)
        {
            var parent = parents.Dequeue();
            foreach (AutomationElement child in parent.FindAll(TreeScope.Children, Automation.ControlViewCondition))
            {
                if (child.Current.ControlType == ControlType.Document)
                    continue;
                yield return child;
                if (child.Current.ControlType != ControlType.TabItem)
                    parents.Enqueue(child);
            }
        }
    }

    private static AutomationElement FindOtherTabStrip(AutomationElement window)
    {
        // Custom browser toolbars may expose the tab role without a standard class or ID.
        return BrowserControls(window).FirstOrDefault(control => control.Current.ControlType == ControlType.Tab &&
            BrowserControls(control).Any(child => child.Current.ControlType == ControlType.TabItem));
    }

    private static string ReadActiveAddress(AutomationElement window)
    {
        var addressBar = window.FindFirst(TreeScope.Descendants, AddressBar);
        if (addressBar != null && IsBrowserControl(addressBar, window) && !addressBar.Current.HasKeyboardFocus)
        {
            var address = addressBar.GetCurrentPropertyValue(ValuePattern.ValueProperty, true) as string;
            if (!string.IsNullOrWhiteSpace(address))
                return address;
        }

        var document = window.FindFirst(TreeScope.Descendants, Document);
        return document == null ? null : document.GetCurrentPropertyValue(ValuePattern.ValueProperty, true) as string;
    }

    private static bool IsTrystAddress(string address)
    {
        if (string.IsNullOrWhiteSpace(address))
            return false;
        // Some Chromium address bars omit the scheme for an HTTPS page.
        address = address.Trim();
        if (!address.Contains("://"))
            address = "https://" + address;
        Uri uri;
        if (!Uri.TryCreate(address, UriKind.Absolute, out uri) ||
            (uri.Scheme != Uri.UriSchemeHttps && uri.Scheme != Uri.UriSchemeHttp))
            return false;
        var host = uri.IdnHost.TrimEnd('.');
        return host.Equals(TrystDomain, StringComparison.OrdinalIgnoreCase) ||
            host.EndsWith("." + TrystDomain, StringComparison.OrdinalIgnoreCase);
    }

    private static string[] ReadMatchingTab(AutomationElement window, AutomationElement strip)
    {
        var address = ReadActiveAddress(window);
        if (!IsTrystAddress(address))
            return new string[0];

        var selected = strip.FindAll(TreeScope.Descendants, SelectedTab);
        var title = selected.Count == 1 ? TabTitle(selected[0].Current.Name) : TabTitle(window.Current.Name);
        return address == ReadActiveAddress(window) ? new[] { title } : new string[0];
    }

    private static string[] ReadCandidateTabs(BrowserWindow window, IntPtr focused, Stopwatch time)
    {
        var titles = new List<string>(window.Titles);
        SelectionItemPattern original = null;
        SelectionItemPattern checkedTab = null;
        try
        {
            var selected = window.Strip.FindAll(TreeScope.Descendants, SelectedTab);
            object pattern;
            if (selected.Count != 1 || !selected[0].TryGetCurrentPattern(SelectionItemPattern.Pattern, out pattern))
                return window.Titles;
            original = (SelectionItemPattern)pattern;

            // Where Tab Search is unavailable, verify title candidates in the address bar.
            foreach (AutomationElement candidate in window.Strip.FindAll(TreeScope.Descendants, TabItem))
            {
                if (time.ElapsedMilliseconds >= InteractiveScanMilliseconds ||
                    (!HasBrowserFocus(focused) && !HasBrowserFocus(window.Handle)))
                    break;
                if (candidate.Equals(selected[0]) || !TrystTabTitle.IsMatch(candidate.Current.Name) ||
                    !candidate.TryGetCurrentPattern(SelectionItemPattern.Pattern, out pattern))
                    continue;
                if (checkedTab != null && !checkedTab.Current.IsSelected && !original.Current.IsSelected)
                    break;

                var selection = (SelectionItemPattern)pattern;
                selection.Select();
                checkedTab = selection;
                Thread.Sleep(120);
                if (checkedTab.Current.IsSelected && IsTrystAddress(ReadActiveAddress(window.Window)))
                    titles.Add(TabTitle(candidate.Current.Name));
            }
        }
        catch (ElementNotAvailableException) { /* The window or tab closed during the scan. */ }
        catch (InvalidOperationException) { /* The browser declined the selection. */ }
        catch (COMException) { /* Windows could not reach this tab. */ }
        finally
        {
            if (original != null && checkedTab != null)
            {
                try
                {
                    if (checkedTab.Current.IsSelected)
                        original.Select();
                }
                catch (ElementNotAvailableException) { }
                catch (InvalidOperationException) { }
                catch (COMException) { }
            }
        }
        return titles.ToArray();
    }

    private static List<BrowserWindow> ReadBrowserWindows(bool trystOnly = false)
    {
        var windows = new List<BrowserWindow>();
        var cache = new CacheRequest { AutomationElementMode = AutomationElementMode.None };
        cache.Add(AutomationElement.NameProperty);

        foreach (AutomationElement window in AutomationElement.RootElement.FindAll(TreeScope.Children, BrowserWindowClass))
        {
            try
            {
                using (var process = Process.GetProcessById(window.Current.ProcessId))
                {
                    string browser;
                    BrowserNames.TryGetValue(process.ProcessName, out browser);
                    var strip = window.FindFirst(TreeScope.Descendants, BrowserTabStrip);
                    bool standardStrip = strip != null && IsBrowserControl(strip, window);
                    if (!standardStrip)
                        strip = browser == null ? null : FindOtherTabStrip(window);
                    if (strip == null)
                        continue;

                    string[] titles;
                    if (trystOnly)
                        titles = ReadMatchingTab(window, strip);
                    else if (standardStrip)
                    {
                        AutomationElementCollection tabs;
                        using (cache.Activate())
                            tabs = strip.FindAll(TreeScope.Descendants, TabItem);
                        titles = tabs.Cast<AutomationElement>().Select(tab => TabTitle(tab.Cached.Name)).ToArray();
                    }
                    else
                        titles = BrowserControls(strip).Where(control => control.Current.ControlType == ControlType.TabItem)
                            .Select(tab => TabTitle(tab.Current.Name)).ToArray();

                    if (trystOnly || titles.Length > 0)
                        windows.Add(new BrowserWindow
                        {
                            Browser = browser ?? process.ProcessName,
                            Titles = titles,
                            Window = window,
                            Strip = strip,
                            Handle = new IntPtr(window.Current.NativeWindowHandle),
                            ProcessId = process.Id,
                            ProcessName = process.ProcessName,
                        });
                }
            }
            catch (ElementNotAvailableException) { /* The window closed during the scan. */ }
            catch (ArgumentException) { /* The browser exited before the window could be checked. */ }
            catch (COMException) { /* Windows could not reach this window's accessibility provider. */ }
        }

        return windows;
    }

    private static string TabTitle(string name)
    {
        if (string.IsNullOrWhiteSpace(name))
            return "Untitled tab";
        return Regex.Replace(name, @" - Memory usage - [\d.,]+\s*(?:[KMGT]B|bytes?)\z", "").Trim();
    }

    private static void ShowDesktopWindow()
    {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        using (var form = new Form
        {
            Text = "Chrome Tab Titles",
            StartPosition = FormStartPosition.CenterScreen,
            ClientSize = new Size(720, 520),
            MinimumSize = new Size(420, 300),
            Font = SystemFonts.MessageBoxFont,
        })
        {
            var layout = new TableLayoutPanel { Dock = DockStyle.Fill, RowCount = 3, ColumnCount = 1, Padding = new Padding(12) };
            layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            layout.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
            var scan = new Button { Text = "Scan browser windows", AutoSize = true };
            var status = new Label { AutoSize = true, Text = "Read tab titles from open browser windows on this desktop." };
            var titles = new TextBox
            {
                AccessibleName = "Open tab titles", Dock = DockStyle.Fill,
                ReadOnly = true, Multiline = true, ScrollBars = ScrollBars.Vertical,
            };
            layout.Controls.Add(scan, 0, 0);
            layout.Controls.Add(status, 0, 1);
            layout.Controls.Add(titles, 0, 2);
            form.Controls.Add(layout);
            form.AcceptButton = scan;
            scan.Click += async (sender, args) =>
            {
                scan.Enabled = false;
                titles.Clear();
                status.Text = "Reading browser tab titles…";
                try
                {
                    var windows = await Task.Run(() => ReadBrowserWindows());
                    if (form.IsDisposed)
                        return;
                    var tabCount = windows.Sum(window => window.Titles.Length);
                    status.Text = windows.Count == 0 ? "No browser tab titles found." :
                        string.Format("{0} {1} in {2} browser {3}", tabCount, tabCount == 1 ? "tab" : "tabs",
                            windows.Count, windows.Count == 1 ? "window" : "windows");
                    titles.Text = string.Join(Environment.NewLine + Environment.NewLine, windows.Select((window, index) =>
                        string.Join(Environment.NewLine, new[] { window.Browser + " window " + (index + 1) }.Concat(window.Titles))));
                }
                catch (Exception)
                {
                    if (!form.IsDisposed)
                        status.Text = "Windows could not read the browser tab strips. Try again.";
                }
                finally
                {
                    if (!form.IsDisposed)
                        scan.Enabled = true;
                }
            };
            Application.Run(form);
        }
    }

    private static string Read(BinaryReader input)
    {
        int length = input.ReadInt32();
        if (length < 2 || length > MaxMessageSize)
            throw new InvalidDataException();
        byte[] bytes = input.ReadBytes(length);
        if (bytes.Length != length)
            throw new EndOfStreamException();
        return Utf8.GetString(bytes);
    }

    private static void Write(BinaryWriter output, string message)
    {
        byte[] bytes = Utf8.GetBytes(message);
        if (bytes.Length > MaxMessageSize)
            bytes = Utf8.GetBytes(Unavailable);
        output.Write(bytes.Length);
        output.Write(bytes);
        output.Flush();
    }
}
