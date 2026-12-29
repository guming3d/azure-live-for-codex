// Display grants allow window management, never arbitrary shell commands, handles or coordinates.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Automation;
using Map = System.Collections.Generic.Dictionary<string, object>;

static partial class Desktop
{
    [StructLayout(LayoutKind.Sequential)] struct MonitorInfo { public int size; public Rect bounds, work; public int flags; }
    [StructLayout(LayoutKind.Sequential)] struct Placement {
        public int size, flags, show;
        public Point min, max;
        public Rect normal;
    }
    [DllImport("user32.dll")] static extern IntPtr MonitorFromWindow(IntPtr w, uint flags);
    [DllImport("user32.dll")] static extern bool GetMonitorInfo(IntPtr monitor, ref MonitorInfo info);
    [DllImport("user32.dll")] static extern bool GetWindowPlacement(IntPtr w, ref Placement placement);
    [DllImport("user32.dll")] static extern bool IsZoomed(IntPtr w);
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr w);
    [DllImport("user32.dll")] static extern bool ShowWindowAsync(IntPtr w, int show);
    [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr w, IntPtr after, int x, int y, int width, int height, uint flags);
    [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr hwnd, int attr, out Rect rect, int size);

    static bool desktop, fresh;
    const string NewOutlook = "new Outlook", ClassicOutlook = "classic Outlook";
    static bool IsOutlook(string name) { return name == NewOutlook || name == ClassicOutlook; }
    static int nextWindow;
    static Target source;
    static AutomationElement sourceTab, sourceDocument;
    static readonly List<Func<bool>> visibleData = new List<Func<bool>>();
    static Func<bool>[] sourceChecks;

    static bool SameWindow(Target a, Target b)
    {
        return a != null && b != null && a.Handle == b.Handle && a.Pid == b.Pid &&
            a.Started == b.Started && a.ContentPid == b.ContentPid && a.ContentStarted == b.ContentStarted &&
            a.App == b.App && a.Title == b.Title;
    }

    static bool ScopeValid() { return desktop && bound == null ? !stopped && !revoked : Current(false); }

    static bool SourceValid()
    {
        if (source == null) return true;
        try {
            return Matches(source) &&
                (sourceTab == null || ((SelectionItemPattern)sourceTab.GetCurrentPattern(SelectionItemPattern.Pattern)).Current.IsSelected) &&
                (sourceDocument == null || (!sourceDocument.Current.IsOffscreen && sourceDocument.Current.ControlType == ControlType.Document)) &&
                sourceChecks.All(check => !stopped && check()) && Matches(source);
        } catch (Exception) { return false; }
    }

    // Re-read the actual source controls after Run, not just a potentially unchanged page title.
    static void ObserveData(AutomationElement e, string name, string value)
    {
        var bounds = e.Cached.BoundingRectangle;
        visibleData.Add(() => {
            var current = e.Current;
            if (current.IsPassword || current.IsOffscreen || current.BoundingRectangle != bounds || current.Name != name) return false;
            return value == null || ((ValuePattern)e.GetCurrentPattern(ValuePattern.Pattern)).Current.Value == value;
        });
    }

    static void SelectTarget(Target t)
    {
        if (SameWindow(bound, t)) return;
        source = t == null ? null : bound;
        sourceTab = source == null ? null : selectedTab;
        sourceDocument = source == null ? null : document;
        sourceChecks = source == null ? null : visibleData.ToArray();
        ClearObservation();
        selectedTab = document = null;
        window = t == null ? IntPtr.Zero : t.Handle;
        pid = t == null ? 0 : t.Pid;
        app = t == null ? null : t.App;
        bound = t;
    }

    static void ResetDesktop()
    {
        SelectTarget(null);
        Candidates.Clear();
        fresh = false;
    }

    static bool MonitorHere(IntPtr w, out MonitorInfo info)
    {
        info = new MonitorInfo { size = Marshal.SizeOf(typeof(MonitorInfo)) };
        var monitor = MonitorFromWindow(w, 0);
        return monitor != IntPtr.Zero && GetMonitorInfo(monitor, ref info) &&
            info.bounds.left >= display.left && info.bounds.top >= display.top &&
            info.bounds.right <= display.right && info.bounds.bottom <= display.bottom;
    }

    static bool FrameHere(IntPtr w)
    {
        Rect r;
        // DWMWA_EXTENDED_FRAME_BOUNDS excludes the invisible resize border.
        if (DwmGetWindowAttribute(w, 9, out r, Marshal.SizeOf(typeof(Rect))) != 0 && !GetWindowRect(w, out r)) return false;
        return r.right > r.left && r.bottom > r.top && r.left >= display.left && r.top >= display.top &&
            r.right <= display.right && r.bottom <= display.bottom;
    }

    // Minimized HWNDs have sentinel screen coordinates. Check the restore rectangle in workspace units.
    static bool RestoresHere(IntPtr w)
    {
        MonitorInfo info;
        var place = new Placement { size = Marshal.SizeOf(typeof(Placement)) };
        int cloaked;
        if (!MonitorHere(w, out info) || !GetWindowPlacement(w, ref place) ||
            DwmGetWindowAttribute(w, 14, out cloaked, 4) != 0 || cloaked != 0) return false;
        int dx = info.work.left - info.bounds.left, dy = info.work.top - info.bounds.top;
        var r = place.normal;
        return r.right > r.left && r.bottom > r.top && r.left + dx >= info.bounds.left - 16 &&
            r.top + dy >= info.bounds.top - 16 && r.right + dx <= info.bounds.right + 16 && r.bottom + dy <= info.bounds.bottom + 16;
    }

    static List<object> DesktopWindows(bool overview, bool outlook)
    {
        var previous = Candidates.ToArray();
        Candidates.Clear();
        var windows = new List<object>();
        bool listed = EnumWindows((w, unused) => {
            if (stopped) return false;
            try {
                string reason;
                var t = Inspect(w, out reason, true);
                if (t == null || (IsOutlook(t.App) && !outlook)) return true;
                var id = previous.FirstOrDefault(item => SameWindow(item.Value, t)).Key ?? "W" + (++nextWindow);
                Candidates.Add(id, t);
                string label = t.App;
#if FIXTURE
                if (overview) label = w == Fixture.Window ? "Edge" : "Excel";
#endif
                windows.Add(new { id, app = label, title = t.Title, selected = SameWindow(bound, t),
                    minimized = t.Minimized, maximized = IsZoomed(w), foreground = GetForegroundWindow() == w });
            } catch (Exception) { /* A closed or inaccessible window is never a candidate. */ }
            return true;
        }, IntPtr.Zero);
        return listed && (bound == null || Candidates.Values.Any(t => SameWindow(t, bound))) ? windows : null;
    }

    // Verification can take seconds. No input is issued in this loop; re-arm takeover before the next action.
    static bool AwaitState(Func<bool> check, int polls = 24, int interval = 50)
    {
        if (!CanAct()) return false;
        lock (State) waitingForWindow = true;
        try {
#if FIXTURE
            Fixture.PointerX += 100;
#endif
            for (int i = 0; i < polls && !stopped; i++) {
                if (check()) return true;
                Thread.Sleep(interval);
            }
            return false;
        } finally {
            lock (State) {
                waitingForWindow = false;
                if (!stopped && !GetCursorPos(out origin)) PointerUnavailable();
            }
        }
    }

    static bool BringForward(Target t)
    {
        if (GetForegroundWindow() == t.Handle) return true;
        if (!Matches(t) || !ScopeValid() || !CanAct()) return false;
        SetForegroundWindow(t.Handle);
        return AwaitState(() => GetForegroundWindow() == t.Handle);
    }

    static object UseWindow(Target t, bool front, bool windowOnly = false)
    {
        if (t.Minimized || !Matches(t) || !ScopeValid() || !CanAct()) return Fail("changed");
        if (front && !BringForward(t)) return Fail("foreground");
        if (!Matches(t) || !ScopeValid() || !CanAct()) return Fail("changed");
        if (windowOnly || IsOutlook(t.App))
            return !front || GetForegroundWindow() == t.Handle ? (object)new { ok = true, verified = true } : Fail("foreground");
        SelectTarget(t);
        return Current(front) ? (object)new { ok = true, verified = true } : Fail("changed");
    }

    static bool Show(Target t, int command, bool minimized, bool maximized)
    {
        if (!Matches(t) || !CanAct() || !ShowWindowAsync(t.Handle, command)) return false;
        return AwaitState(() => {
            string reason;
            var current = Inspect(t.Handle, out reason, true);
            if (!SameWindow(t, current) || current.Minimized != minimized || (!minimized && IsZoomed(t.Handle) != maximized)) return false;
            t.Minimized = minimized;
            return true;
        });
    }

    static object Manage(Target t, string action, bool windowOnly)
    {
        if (IsOutlook(t.App) && (action != "switch" || !windowOnly)) return Fail("outlookOnly");
        var w = t.Handle;
        MonitorInfo info;
        if (!Matches(t) || !MonitorHere(w, out info) || !CanAct()) return Fail("changed");
        if (action == "minimize") {
            if (!t.Minimized && !Show(t, 6, true, false)) return Fail("unverified");
            if (SameWindow(bound, t)) SelectTarget(null);
        } else if (action == "maximize") {
            if ((t.Minimized || !IsZoomed(w)) && !Show(t, 3, false, true)) return Fail("unverified");
        } else {
            if (t.Minimized || (IsZoomed(w) && action != "switch" && action != "use")) {
                if (!RestoresHere(w)) return Fail("display");
                if (!Show(t, 1, false, false)) return Fail("unverified");
            }
            if (action == "switch" || action == "use") return UseWindow(t, action == "switch" || mode == "drive", windowOnly);
            if (action == "left" || action == "right") {
                var area = info.work;
                int mid = area.left + (area.right - area.left) / 2;
                int x = action == "left" ? area.left : mid, right = action == "left" ? mid : area.right;
                // Bring an explicitly requested pair above other windows without activating either.
                uint flags = windowOnly ? 0x4010u : 0x4014u;
                if (!Matches(t) || !CanAct() || !SetWindowPos(w, IntPtr.Zero, x, area.top, right - x, area.bottom - area.top, flags))
                    return Fail("unverified");
                if (!AwaitState(() => {
                    Rect r;
                    return GetWindowRect(w, out r) && Math.Abs(r.left - x) <= 2 && Math.Abs(r.right - right) <= 2 &&
                        Math.Abs(r.top - area.top) <= 2 && Math.Abs(r.bottom - area.bottom) <= 2 && Matches(t);
                })) return Fail("unverified");
            }
        }
        return Matches(t) ? (object)new { ok = true, verified = true } : Fail("changed");
    }

#if FIXTURE
    static string[] OutlookEditions() { return new[] { NewOutlook, ClassicOutlook }; }
#else
    const string OutlookFamily = "Microsoft.OutlookForWindows_8wekyb3d8bbwe";
    const string CalculatorFamily = "Microsoft.WindowsCalculator_8wekyb3d8bbwe";
    [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr parent, EnumProc callback, IntPtr arg);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
    static extern bool QueryFullProcessImageName(IntPtr process, uint flags, StringBuilder name, ref uint size);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
    static extern int GetPackagesByPackageFamily(string family, ref uint count, IntPtr names, ref uint size, IntPtr buffer);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
    static extern int GetPackageFamilyName(IntPtr process, ref uint size, StringBuilder family);
    [ComImport, Guid("45BA127D-10A8-46EA-8AB7-56EA9078943C")] class ApplicationActivationManager {}
    [ComImport, Guid("2e941141-7f97-4756-ba1d-9decde894a3d"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IApplicationActivationManager {
        [PreserveSig] int ActivateApplication([MarshalAs(UnmanagedType.LPWStr)] string id,
            [MarshalAs(UnmanagedType.LPWStr)] string arguments, uint options, out uint processId);
    }

    static string ClassicPath()
    {
        return new[] { Environment.SpecialFolder.ProgramFiles, Environment.SpecialFolder.ProgramFilesX86 }
            .Select(folder => Path.Combine(Environment.GetFolderPath(folder), @"Microsoft Office\root\Office16\OUTLOOK.EXE"))
            .FirstOrDefault(File.Exists);
    }

    static string[] OutlookEditions()
    {
        var editions = new List<string>();
        uint count = 0, size = 0;
        if (GetPackagesByPackageFamily(OutlookFamily, ref count, IntPtr.Zero, ref size, IntPtr.Zero) == 122 && count > 0)
            editions.Add(NewOutlook);
        if (ClassicPath() != null) editions.Add(ClassicOutlook);
        return editions.ToArray();
    }

    static bool HasPackage(int id, string expected)
    {
        var process = OpenProcess(0x1000, false, id);
        if (process == IntPtr.Zero) return false;
        try {
            uint size = 128;
            var family = new StringBuilder((int)size);
            return GetPackageFamilyName(process, ref size, family) == 0 && family.ToString() == expected;
        } finally { CloseHandle(process); }
    }

    static bool OutlookProcess(Process p, string name)
    {
        return name == ClassicOutlook
            ? String.Equals(p.MainModule.FileName, ClassicPath(), StringComparison.OrdinalIgnoreCase)
            : HasPackage(p.Id, OutlookFamily);
    }

    static bool ActivateNewOutlook()
    {
        var manager = (IApplicationActivationManager)new ApplicationActivationManager();
        try {
            uint id;
            return CanAct() && manager.ActivateApplication(OutlookFamily + "!Microsoft.OutlookforWindows", null, 0, out id) >= 0;
        } finally { Marshal.ReleaseComObject(manager); }
    }

    static string WindowClass(IntPtr w)
    {
        var cls = new StringBuilder(128);
        GetClassName(w, cls, cls.Capacity);
        return cls.ToString();
    }

    // Filter before constructing Process objects: launch verification scans many unrelated windows.
    static string WindowApp(IntPtr w, int id, out int contentPid)
    {
        contentPid = 0;
        var process = OpenProcess(0x1000, false, id);
        if (process == IntPtr.Zero) return null;
        var file = new StringBuilder(1024);
        uint length = (uint)file.Capacity;
        try {
            if (!QueryFullProcessImageName(process, 0, file, ref length)) return null;
        } finally { CloseHandle(process); }
        string name;
        if (Apps.TryGetValue(Path.GetFileNameWithoutExtension(file.ToString()), out name)) return name;

        // A UWP frame is not itself an allowed app. Verify the hosted Calculator package, not the title.
        if (!String.Equals(file.ToString(), Path.Combine(Environment.SystemDirectory, "ApplicationFrameHost.exe"),
            StringComparison.OrdinalIgnoreCase) || WindowClass(w) != "ApplicationFrameWindow") return null;
        int childPid = 0;
        EnumChildWindows(w, (child, unused) => {
            if (WindowClass(child) != "Windows.UI.Core.CoreWindow") return true;
            int next = Pid(child);
            if (next == owner || (childPid != 0 && childPid != next) || !HasPackage(next, CalculatorFamily)) {
                childPid = 0;
                return false;
            }
            childPid = next;
            return true;
        }, IntPtr.Zero);
        contentPid = childPid;
        return childPid == 0 ? null : "Calculator";
    }

    // Never ask a single-instance app to activate an existing, out-of-scope window.
    static bool AlreadyOpen(string name)
    {
        bool found = false;
        EnumWindows((w, unused) => {
            if (!IsWindowVisible(w) || GetWindow(w, 4) != IntPtr.Zero) return true;
            try {
                int contentPid;
                found = WindowApp(w, Pid(w), out contentPid) == name &&
                    (name != "File Explorer" || WindowClass(w) == "CabinetWClass");
            } catch (Exception) { /* window closed */ }
            return !found;
        }, IntPtr.Zero);
        return found;
    }

    static bool ShellWindow(IntPtr w, string process)
    {
        if (w == IntPtr.Zero || Pid(w) == owner || !Visible(w) || !IsWindowEnabled(w)) return false;
        using (var p = Process.GetProcessById(Pid(w)))
            return p.ProcessName.Equals(process, StringComparison.OrdinalIgnoreCase) && !Restricted(w, p);
    }

    static object OpenStart()
    {
        IntPtr bar = IntPtr.Zero;
        EnumWindows((w, unused) => {
            string cls = WindowClass(w);
            if ((cls == "Shell_TrayWnd" || cls == "Shell_SecondaryTrayWnd") && ShellWindow(w, "explorer")) bar = w;
            return bar == IntPtr.Zero;
        }, IntPtr.Zero);
        if (bar == IntPtr.Zero) return Fail("unsupported control");
        if (ShellWindow(GetForegroundWindow(), "StartMenuExperienceHost")) return new { ok = true, verified = true };
        var start = AutomationElement.FromHandle(bar).FindFirst(TreeScope.Descendants, new AndCondition(
            new PropertyCondition(AutomationElement.AutomationIdProperty, "Start"),
            new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Button)));
        object invoke;
        if (start == null || !start.Current.IsEnabled || start.Current.IsOffscreen || start.Current.IsPassword ||
            !start.TryGetCurrentPattern(InvokePattern.Pattern, out invoke)) return Fail("unsupported control");
        var b = start.Current.BoundingRectangle;
        if (b.IsEmpty || b.Left < display.left || b.Right > display.right || b.Top < display.top || b.Bottom > display.bottom ||
            !ShellWindow(bar, "explorer") || !CanAct()) return Fail("changed");
        ((InvokePattern)invoke).Invoke();
        return new { ok = true, verified = AwaitState(() => ShellWindow(GetForegroundWindow(), "StartMenuExperienceHost"), 50) };
    }

    static object OpenSettings(string page)
    {
        string uri;
        string[] markers;
        switch (page) {
            case "display": uri = "ms-settings:display"; markers = new[] { "Scale & layout", "缩放和布局", "Display resolution", "显示分辨率" }; break;
            case "sound": uri = "ms-settings:sound"; markers = new[] { "Output", "输出", "Choose where to play sound", "选择播放声音的位置" }; break;
            case "bluetooth": uri = "ms-settings:bluetooth"; markers = new[] { "Add device", "添加设备" }; break;
            default: return Fail("unsupported application");
        }
        foreach (var p in Process.GetProcessesByName("SystemSettings")) {
            using (p) {
                var w = p.MainWindowHandle;
                if (w != IntPtr.Zero && !ShellWindow(w, "SystemSettings")) return Fail("display");
            }
        }
        if (!CanAct()) return Fail("stopped");
        using (Process.Start(new ProcessStartInfo(uri) { UseShellExecute = true })) {}
        bool verified = AwaitState(() => {
            var w = GetForegroundWindow();
            if (!ShellWindow(w, "SystemSettings")) return false;
            var root = AutomationElement.FromHandle(w);
            var marker = root.FindFirst(TreeScope.Descendants, new OrCondition(
                markers.Select(h => new PropertyCondition(AutomationElement.NameProperty, h)).ToArray()));
            return marker != null && !marker.Current.IsOffscreen && !marker.Current.IsPassword && GetForegroundWindow() == w;
        }, 50);
        return new { ok = true, verified };
    }
#endif

    static object DesktopAction(Map cmd)
    {
        var action = (string)cmd["action"];
        switch (action) {
            case "launch": return Launch(cmd);
#if !FIXTURE
            case "start": return OpenStart();
            case "settings": return OpenSettings((string)cmd["page"]);
#endif
            case "use": case "switch": case "minimize": case "maximize": case "restore": case "left": case "right":
                Target t;
                if (!Candidates.TryGetValue((string)cmd["target"], out t)) return Fail("changed");
                return Manage(t, action, cmd.ContainsKey("windowOnly") && (bool)cmd["windowOnly"]);
            default: return Fail("unsupported step");
        }
    }
}
