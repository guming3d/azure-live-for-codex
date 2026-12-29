// Windows companion for InputExecutor. Only visible controls on the selected display are eligible.
using System;
using System.Collections.Generic;
using System.Collections.Concurrent;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Automation;
using Map = System.Collections.Generic.Dictionary<string, object>;

static partial class Desktop
{
    [StructLayout(LayoutKind.Sequential)] struct Rect { public int left, top, right, bottom; }
    [StructLayout(LayoutKind.Sequential)] struct Point { public int x, y; }
    [StructLayout(LayoutKind.Explicit, Size = 40)]
    struct Input
    {
        [FieldOffset(0)] public uint kind;
        [FieldOffset(8)] public ushort key;
        [FieldOffset(10)] public ushort scan;
        [FieldOffset(12)] public uint flags;
    }
    [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr value);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    delegate bool EnumProc(IntPtr hwnd, IntPtr arg);
    [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc callback, IntPtr arg);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr hwnd, StringBuilder text, int size);
    [DllImport("user32.dll")] static extern bool GetWindowDisplayAffinity(IntPtr hwnd, out uint affinity);
    [DllImport("user32.dll")] static extern bool IsWindowEnabled(IntPtr hwnd);
    [DllImport("advapi32.dll")] static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);
    [DllImport("advapi32.dll")] static extern bool GetTokenInformation(IntPtr token, int info, out int value, int size, out int length);
    [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, int processId);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
    [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr hwnd, int command);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr hwnd);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr hwnd, out Rect rect);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out int pid);
    [DllImport("user32.dll")] static extern short GetAsyncKeyState(int key);
#if FIXTURE
    static bool GetCursorPos(out Point p) { p = new Point { x = Fixture.PointerX }; return true; }
#else
    [DllImport("user32.dll")] static extern bool GetCursorPos(out Point p);
#endif
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr hwnd, StringBuilder name, int size);
    [DllImport("user32.dll")] static extern uint SendInput(uint count, Input[] input, int size);
    [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr hwnd, int attr, out int value, int size);

    static readonly JavaScriptSerializer Json = new JavaScriptSerializer();
    static readonly object Output = new object();
    static readonly object State = new object();
    static readonly Dictionary<string, AutomationElement> Controls = new Dictionary<string, AutomationElement>();
    static readonly Dictionary<AutomationElement, string> Values = new Dictionary<AutomationElement, string>();
    static readonly Dictionary<AutomationElement, Tuple<string, ControlType, System.Windows.Rect>> Observed = new Dictionary<AutomationElement, Tuple<string, ControlType, System.Windows.Rect>>();
    sealed class Target {
        public IntPtr Handle;
        public string App, Title;
        public int Pid, ContentPid;
        public long Started, ContentStarted;
        public bool Minimized;
    }
    static readonly Dictionary<string, Target> Candidates = new Dictionary<string, Target>();
    static volatile Target bound;
    static string scope, mode;
    static bool once, used, inRequest;
    static volatile bool revoked;
    static int snapshot;
    static DateTime offered;
    static AutomationElement selectedTab, document;
    static AutomationElement calcResult, calcExpression;
    static readonly Dictionary<string, string> Apps = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase) {
        {"notepad", "Notepad"}, {"CalculatorApp", "Calculator"}, {"Calculator", "Calculator"},
        {"EXCEL", "Excel"}, {"WINWORD", "Word"}, {"msedge", "Edge"}, {"explorer", "File Explorer"},
        {"chrome", "Chrome"}, {"firefox", "Firefox"}, {"POWERPNT", "PowerPoint"},
        {"olk", NewOutlook}, {"OUTLOOK", ClassicOutlook}
    };
    static Rect display;
    static IntPtr window;
    static int pid, owner;
    static string app;
    static AutomationElement editor, focused;
    static volatile bool watching, busy, stopped;
    static volatile bool acting;
    static bool waitingForWindow;
    static Point origin;
    static int stopVersion;
    static Mutex lease;

    static void Reply(object data) { lock (Output) Console.WriteLine(Json.Serialize(data)); }
    static object Fail(string why) { return new { ok = false, refused = why, error = why }; }
    static int Number(Map m, string k) { return Convert.ToInt32(m[k]); }
    static int Pid(IntPtr w) { int id; GetWindowThreadProcessId(w, out id); return id; }
    static bool Visible(IntPtr w)
    {
        Rect r;
        int cloaked;
        if (w == IntPtr.Zero || !IsWindowVisible(w) || IsIconic(w) || !GetWindowRect(w, out r)) return false;
        if (DwmGetWindowAttribute(w, 14, out cloaked, 4) == 0 && cloaked != 0) return false;
        // Maximized windows have invisible resize borders outside the monitor.
        if (desktop) return FrameHere(w);
        return r.right > r.left && r.bottom > r.top && r.left >= display.left - 16 && r.top >= display.top - 16
            && r.right <= display.right + 16 && r.bottom <= display.bottom + 16;
    }

    static string Caption(IntPtr w)
    {
        var text = new StringBuilder(1024);
        int n = GetWindowText(w, text, text.Capacity);
        return n == 0 || n == text.Capacity - 1 ? null : text.ToString();
    }

    static bool Restricted(IntPtr w, Process p)
    {
        uint affinity;
        if (GetWindowDisplayAffinity(w, out affinity) && affinity != 0) return true;
        IntPtr token;
        var process = OpenProcess(0x1000, false, p.Id); // PROCESS_QUERY_LIMITED_INFORMATION
        if (process == IntPtr.Zero) return true;
        try { if (!OpenProcessToken(process, 8, out token)) return true; }
        finally { CloseHandle(process); }
        try {
            int elevated, length;
            return !GetTokenInformation(token, 20, out elevated, 4, out length) || elevated != 0;
        } finally { CloseHandle(token); }
    }

    static Target Inspect(IntPtr w, out string reason, bool includeMinimized = false, string expected = null)
    {
        reason = "unsupported";
        if (w == IntPtr.Zero || !IsWindowVisible(w) || GetWindow(w, 4) != IntPtr.Zero) return null;
        int id = Pid(w), contentPid = 0;
        if (id == 0 || id == owner) return null;
        string name;
#if FIXTURE
        if (w != Fixture.Window && w != Fixture.Second) return null;
        name = w == Fixture.Window ? "Fixture" : "Destination";
#else
        name = WindowApp(w, id, out contentPid);
        if (name == null || (expected != null && name != expected) || (IsOutlook(name) && !desktop)) return null;
        string cls = WindowClass(w);
        if (cls == "#32770" || (name == "File Explorer" && cls != "CabinetWClass")) return null;
#endif
        using (var p = Process.GetProcessById(id)) {
#if !FIXTURE
            if (IsOutlook(name) && (!OutlookProcess(p, name) ||
                (name == ClassicOutlook && cls != "rctrl_renwnd32"))) return null;
#endif
            bool minimized = IsIconic(w);
            if (minimized ? !includeMinimized || !RestoresHere(w) : !Visible(w)) { reason = "display"; return null; }
            reason = "protected";
            if (!IsWindowEnabled(w) || Restricted(w, p)) return null;
            long contentStarted = 0;
            if (contentPid != 0) {
                using (var content = Process.GetProcessById(contentPid)) {
                    if (Restricted(w, content)) return null;
                    contentStarted = content.StartTime.Ticks;
                }
            }
            var caption = IsOutlook(name) ? "" : Caption(w);
            if (caption == null || Pid(w) != id) { reason = "changed"; return null; }
            return new Target { Handle = w, Pid = id, Started = p.StartTime.Ticks, ContentPid = contentPid,
                ContentStarted = contentStarted, App = name, Title = caption, Minimized = minimized };
        }
    }

    static bool Matches(Target t)
    {
        if (t == null || Pid(t.Handle) != t.Pid) return false;
        string reason;
        var now = Inspect(t.Handle, out reason, t.Minimized);
        return SameWindow(t, now) && now.Minimized == t.Minimized;
    }

    static void ClearObservation()
    {
        visibleData.Clear();
        Controls.Clear();
        Observed.Clear();
        Values.Clear();
        editor = focused = calcResult = calcExpression = null;
    }

    static void Forget()
    {
        ResetDesktop();
        desktop = false;
        inRequest = false;
        scope = null;
    }

    static object BeginScope(Map cmd, bool automatic)
    {
        string nextMode = automatic ? "auto" : (string)cmd["mode"];
        if (!automatic && !new[] { "background", "drive", "guide", "dryRun" }.Contains(nextMode)) return Fail("mode");
        lock (State) {
            if (Number(cmd,"version") != stopVersion) return Fail("stopped");
            Forget();
            busy = stopped = revoked = false;
            scope = (string)cmd["scope"];
            mode = nextMode;
            if (automatic) {
                desktop = true;
                once = used = false;
                return new { ok = true };
            }
        }
        string refusal = "unsupported";
        var targets = new List<object>();
        bool listed = EnumWindows((w, unused) => {
            if (stopped) return false;
            string reason = "unsupported";
            try {
                var t = Inspect(w, out reason);
                if (t != null) {
                    var id = Guid.NewGuid().ToString("N");
                    Candidates.Add(id, t);
                    targets.Add(new { id, app = t.App, title = t.Title });
                    return true;
                }
            } catch (ArgumentException) { /* window closed */ }
              catch (InvalidOperationException) { /* process exited */ }
              catch (System.ComponentModel.Win32Exception) { reason = "protected"; }
            if (reason != "unsupported") refusal = reason;
            return true;
        }, IntPtr.Zero);
        if (!listed || stopped) return Fail(stopped ? "stopped" : "provider");
        offered = DateTime.UtcNow;
        return new { ok = true, targets, refused = targets.Count > 0 ? null : refusal };
    }

    static object Bind(Map cmd)
    {
        Target t;
        if (stopped || bound != null || !Candidates.TryGetValue((string)cmd["target"], out t) || !Matches(t)) return Fail("changed");
        Candidates.Clear();
        SelectTarget(t);
        once = (bool)cmd["once"];
        used = false;
        return new { ok = !stopped };
    }

    static string Role(ControlType t)
    {
        if (t == ControlType.Edit) return "AXTextField";
        if (t == ControlType.Document) return "AXTextArea";
        if (t == ControlType.Button) return "AXButton";
        if (t == ControlType.Hyperlink) return "AXLink";
        if (t == ControlType.ListItem || t == ControlType.TreeItem) return "AXRow";
        if (t == ControlType.TabItem) return "AXTab";
        if (t == ControlType.DataItem) return "AXCell";
        if (t == ControlType.Text) return "AXStaticText";
        return "AX" + t.ProgrammaticName.Substring("ControlType.".Length);
    }

    static bool Editable(AutomationElement e)
    {
        return e != null && !e.Current.IsPassword && e.Current.IsEnabled &&
            (e.Current.ControlType == ControlType.Edit || e.Current.ControlType == ControlType.Document);
    }

    static readonly Dictionary<AutomationProperty, string> Patterns = new Dictionary<AutomationProperty, string> {
        { AutomationElement.IsInvokePatternAvailableProperty, "invoke" },
        { AutomationElement.IsSelectionItemPatternAvailableProperty, "select" },
        { AutomationElement.IsTogglePatternAvailableProperty, "toggle" },
        { AutomationElement.IsExpandCollapsePatternAvailableProperty, "expand" },
        { AutomationElement.IsScrollPatternAvailableProperty, "scroll" },
        { AutomationElement.IsValuePatternAvailableProperty, "value" },
        { AutomationElement.IsTextPatternAvailableProperty, "text" }
    };

    static bool SamePage()
    {
        if (selectedTab != null && !((SelectionItemPattern)selectedTab.GetCurrentPattern(SelectionItemPattern.Pattern)).Current.IsSelected) return false;
        return document == null || (!document.Current.IsOffscreen && document.Current.ControlType == ControlType.Document);
    }

    static object List(Map cmd)
    {
        if (!ScopeValid()) return Fail("changed");
        ClearObservation();
        snapshot++;
        bool overview = desktop && cmd.ContainsKey("overview") && (bool)cmd["overview"];
        bool outlook = overview && cmd.ContainsKey("outlook") && (bool)cmd["outlook"];
        var windows = desktop ? DesktopWindows(overview, outlook) : null;
        if (desktop && (windows == null || !ScopeValid())) return Fail("changed");
        if (desktop && (bound == null || overview)) {
            fresh = true;
            return new { ok = true, list = new {
                app = "Desktop", pid = 0, window = "", windows, elements = new object[0], snapshot,
                outlook = outlook ? OutlookEditions() : null } };
        }
        if (IsOutlook(app)) return Fail("outlookOnly");
        var root = AutomationElement.FromHandle(window);
        if (root.Current.IsPassword || !root.Current.IsEnabled) return Fail("protected");
        var elements = new List<object>();
        var texts = new List<object>();
        var walk = TreeWalker.ControlViewWalker;
        var cache = new CacheRequest();
        foreach (var prop in new[] { AutomationElement.NameProperty, AutomationElement.ControlTypeProperty, AutomationElement.AutomationIdProperty,
            AutomationElement.BoundingRectangleProperty, AutomationElement.IsOffscreenProperty, AutomationElement.IsPasswordProperty,
            AutomationElement.IsEnabledProperty, AutomationElement.HasKeyboardFocusProperty }.Concat(Patterns.Keys)) cache.Add(prop);
        var queue = new Queue<AutomationElement>();
        queue.Enqueue(root);
        var timer = Stopwatch.StartNew();
        int remaining = 650, skipped = 0;
        while (!stopped && queue.Count > 0 && elements.Count < 150 && remaining > 0 && timer.ElapsedMilliseconds < 2500) {
            var parent = queue.Dequeue();
            AutomationElement next;
            try { next = walk.GetFirstChild(parent, cache); }
            catch (ElementNotAvailableException) { if (parent == root) throw; skipped++; continue; }
            catch (COMException) { if (parent == root) throw; skipped++; continue; }
            while (next != null && remaining-- > 0 && elements.Count < 150 && !stopped && timer.ElapsedMilliseconds < 2500) {
                var e = next;
                try { next = walk.GetNextSibling(e, cache); }
                catch (ElementNotAvailableException) { next = null; skipped++; }
                catch (COMException) { next = null; skipped++; }
                try {
                var c = e.Cached;
                if (c.IsPassword) continue;
                queue.Enqueue(e);
                var b = c.BoundingRectangle;
                if (c.IsOffscreen || b.IsEmpty || b.Width < 1 || b.Height < 1 ||
                    b.Left < display.left || b.Top < display.top || b.Right > display.right || b.Bottom > display.bottom) continue;
                string role = Role(c.ControlType);
                if (app == "Calculator") {
                    if (c.AutomationId == "CalculatorResults") calcResult = e;
                    if (c.AutomationId == "CalculatorExpression") calcExpression = e;
                }
                if (role == "AXPane" || role == "AXGroup" || role == "AXTitleBar" || role == "AXCustom") continue;
                string original = c.Name;
                string name = original.Trim();
                if (name.Length > 100) name = name.Substring(0, 100);
                if (name == "") name = role.Substring(2);
                int x = (int)b.X, y = (int)b.Y;
                if (role == "AXStaticText") {
                    if (texts.Count < 60) {
                        texts.Add(new { text = name, x, y });
                        if (desktop) ObserveData(e, original, null);
                    }
                    continue;
                }
                string value = null;
                object pattern;
                var patterns = Patterns.Where(k => true.Equals(e.GetCachedPropertyValue(k.Key))).Select(k => k.Value).ToArray();
                if (role == "AXTab" && selectedTab == null && patterns.Contains("select") &&
                    e.TryGetCurrentPattern(SelectionItemPattern.Pattern, out pattern) && ((SelectionItemPattern)pattern).Current.IsSelected) selectedTab = e;
                if (role == "AXTextArea" && document == null && (app == "Edge" || app == "Chrome" || app == "Firefox")) document = e;
                bool editable = c.IsEnabled && (role == "AXTextField" || role == "AXTextArea");
                if (editable && patterns.Contains("value") && e.TryGetCurrentPattern(ValuePattern.Pattern, out pattern)) {
                    var p = (ValuePattern)pattern;
                    editable = !p.Current.IsReadOnly;
                    if (editable && !e.Current.IsPassword) {
                        string v = p.Current.Value;
                        Values[e] = v;
                        value = v.Substring(0, Math.Min(160, v.Length));
                    }
                }
                if (editable && (c.HasKeyboardFocus || (editor == null && app == "Notepad"))) editor = e;
                if (desktop && (!String.IsNullOrEmpty(value) || role == "AXCell" || role == "AXRow" || role == "AXLink"))
                    ObserveData(e, original, value == null ? null : Values[e]);
                var id = snapshot + ":" + elements.Count;
                bool arithmetic = app == "Calculator" && role == "AXButton" && Arithmetic.IsMatch(c.AutomationId);
                Observed[e] = Tuple.Create(original, c.ControlType, b);
                Controls.Add(id, e);
                if (c.HasKeyboardFocus) focused = e;
                elements.Add(new { id, name, role, x, y, w = (int)b.Width, h = (int)b.Height, enabled = c.IsEnabled, value, editable, patterns, arithmetic });
                } catch (ElementNotAvailableException) { skipped++; }
                  catch (InvalidOperationException) { skipped++; }
                  catch (COMException) { skipped++; }
            }
        }
        if (!Current(false)) return Fail("changed");
        if (!desktop && elements.Count == 0 && texts.Count == 0) return Fail(timer.ElapsedMilliseconds >= 2500 ? "timeout" : skipped > 0 ? "provider" : "empty");
        fresh = desktop;
        return new { ok = true, list = new { app, pid, foreground = GetForegroundWindow() == window,
            window = bound.Title, windows, elements, texts, snapshot, skipped, focusedEditable = editor != null && editor == focused } };
    }

    static bool Current(bool foreground)
    {
        try {
            return !stopped && !revoked && Matches(bound) && (!foreground || GetForegroundWindow() == window) && SamePage();
        } catch (Exception) { return false; }
    }

    static bool Belongs(AutomationElement e)
    {
        Tuple<string, ControlType, System.Windows.Rect> seen;
        if (stopped || e == null || !Observed.TryGetValue(e, out seen) || e.Current.IsPassword ||
            !e.Current.IsEnabled || e.Current.IsOffscreen || e.Current.Name != seen.Item1 || e.Current.ControlType != seen.Item2) return false;
        var b = e.Current.BoundingRectangle;
        if (b != seen.Item3 || b.IsEmpty || b.Width < 1 || b.Height < 1 || b.Left < display.left || b.Top < display.top ||
            b.Right > display.right || b.Bottom > display.bottom) return false;
        var root = AutomationElement.FromHandle(window);
        for (int i = 0; i < 45 && e != null; i++, e = TreeWalker.RawViewWalker.GetParent(e)) {
            if (e.Current.IsPassword || !e.Current.IsEnabled) return false;
            if (Automation.Compare(root, e)) return !stopped;
        }
        return false;
    }

    static void Key(List<Input> keys, int key, bool up)
    {
        keys.Add(new Input { kind = 1, key = (ushort)key, flags = up ? 2u : 0u });
    }

    static bool Send(List<Input> keys, AutomationElement target)
    {
        if (!Current(true) || !Belongs(target) || !target.Current.HasKeyboardFocus ||
            new[] { 16, 17, 18, 91, 92 }.Any(v => GetAsyncKeyState(v) < 0)) return false;
        return CanAct() && GetForegroundWindow() == window && SendInput((uint)keys.Count, keys.ToArray(), 40) == keys.Count;
    }

    static bool Keyboard(Map step)
    {
        var focus = focused;
        if (!Belongs(focus) || !focus.Current.HasKeyboardFocus) return false;
        var keys = new List<Input>();
        var mods = step.ContainsKey("mods") ? (object[])step["mods"] : new object[0];
        string k = (string)step["key"];
        if (mods.Length == 1 && (string)mods[0] == "ctrl" && new[] {"n", "l", "t", "f", "a"}.Contains(k)) {
            Key(keys, 17, false); Key(keys, char.ToUpperInvariant(k[0]), false);
            Key(keys, char.ToUpperInvariant(k[0]), true); Key(keys, 17, true);
        } else {
            var allowed = new Dictionary<string, int> { {"return",13}, {"tab",9}, {"left",37}, {"up",38}, {"right",39}, {"down",40}, {"home",36}, {"end",35} };
            if (mods.Length != 0 || !allowed.ContainsKey(k)) return false;
            Key(keys, allowed[k], false); Key(keys, allowed[k], true);
        }
        return Send(keys, focus);
    }

    static bool ReadBack(Func<bool> check)
    {
        try {
            for (int i = 0; i < 8 && !stopped; i++) {
                if (check()) return true;
                Thread.Sleep(50);
            }
        } catch (Exception) { /* The control disappeared after input. Never repeat the write. */ }
        return false;
    }

    static string TextOf(AutomationElement e)
    {
        object pattern;
        if (!Belongs(e)) return null;
        if (e.TryGetCurrentPattern(ValuePattern.Pattern, out pattern)) return ((ValuePattern)pattern).Current.Value;
        if (e.TryGetCurrentPattern(TextPattern.Pattern, out pattern))
            return ((TextPattern)pattern).DocumentRange.GetText(16001).TrimEnd('\r');
        return null;
    }

    static readonly Regex Arithmetic = new Regex(@"^(num[0-9]|plus|minus|multiply|divide|equal)Button$");
    static string DisplayText(AutomationElement e)
    {
        return e == null || e.Current.IsPassword || e.Current.IsOffscreen ? "" : e.Current.Name.Trim();
    }

    // Invoke alone proves nothing. Check Calculator's display or pending expression, never another button.
    static bool Invoke(AutomationElement e, InvokePattern invoke, bool drive)
    {
        var key = app == "Calculator" ? e.Current.AutomationId : "";
        bool arithmetic = Arithmetic.IsMatch(key);
        var prior = arithmetic ? DisplayText(calcResult) : "";
        var expression = arithmetic ? DisplayText(calcExpression) : "";
        if (!Belongs(e) || !Current(drive) || !CanAct()) return false;
        invoke.Invoke();
        if (!arithmetic) return false;
        return ReadBack(() => {
            if (!Current(drive)) return false;
            string result = DisplayText(calcResult);
            if (key.StartsWith("num")) return result != prior && result.EndsWith(key[3].ToString());
            // Calculator creates the expression element only after the first operator is pressed.
            if (calcExpression == null)
                calcExpression = AutomationElement.FromHandle(window).FindFirst(TreeScope.Descendants,
                    new PropertyCondition(AutomationElement.AutomationIdProperty, "CalculatorExpression"));
            string current = DisplayText(calcExpression);
            if (current == "" || current == expression) return false;
            if (key == "equalButton") return current.EndsWith("=") && Regex.IsMatch(result, @"\d$");
            if (key == "plusButton") return current.EndsWith("+");
            if (key == "minusButton") return current.EndsWith("-") || current.EndsWith("−");
            if (key == "multiplyButton") return current.EndsWith("×");
            return key == "divideButton" && current.EndsWith("÷");
        });
    }

    // UI Automation stays in the background. Only focus-dependent input activates a window.
    static bool FocusForInput(AutomationElement field)
    {
        if (!Current(false) || !SourceValid() || !CanAct() || !BringForward(bound)) return false;
        if (!Current(true) || !SourceValid() || !CanAct()) return false;
        if (field != null) {
            if (!Belongs(field)) return false;
            if (!field.Current.HasKeyboardFocus) field.SetFocus();
        } else if (focused == null) {
            // An inactive window has no keyboard focus. Only accept a control in the approved snapshot.
            focused = Controls.Values.FirstOrDefault(e => e.Current.HasKeyboardFocus);
        }
        var target = field ?? focused;
        return Belongs(target) && target.Current.HasKeyboardFocus && Current(true) && SourceValid() && CanAct();
    }

    static object Act(Map cmd)
    {
        bool drive = (bool)cmd["activate"];
        bool automatic = desktop && mode == "auto";
        if (drive != (mode == "drive") || Number(cmd, "pid") != pid || Number(cmd, "snapshot") != snapshot || !Current(false)) return Fail("changed");
        if (drive && GetForegroundWindow() != window) return Fail("foreground");
        var steps = (object[])cmd["steps"];
        if (steps.Length != 1 && !(steps.Length == 2 && ((Map)steps[0]).ContainsKey("press") && ((Map)steps[1]).ContainsKey("type"))) return Fail("unsupported step");
        bool verified = steps.Length > 0;
        foreach (Map step in steps) {
            if (!Current(drive)) return Fail("changed");
            object pattern;
            if (step.ContainsKey("press")) {
                AutomationElement e;
                if (!Controls.TryGetValue((string)step["press"], out e) || !Belongs(e)) return Fail("changed");
                if (Editable(e)) {
                    editor = e;
                    if (steps.Length == 1) {
                        if (automatic) {
                            if (!FocusForInput(e)) return Fail("foreground");
                            continue;
                        }
                        // Background selection is for a subsequent type step; it never takes focus.
                        if (!drive) { verified = false; continue; }
                        if (!CanAct() || !Current(true)) return Fail("changed");
                        e.SetFocus();
                        verified = e.Current.HasKeyboardFocus;
                    }
                    continue;
                }
                if (steps.Length != 1) return Fail("not editable");
                var role = Role(e.Current.ControlType);
                if (role == "AXTab") {
                    if (!e.TryGetCurrentPattern(SelectionItemPattern.Pattern, out pattern)) return Fail("unsupported control");
                } else if (!new[] { "AXButton", "AXLink", "AXMenuItem", "AXRow", "AXCell", "AXCheckBox", "AXRadioButton" }.Contains(role) ||
                    (!e.TryGetCurrentPattern(InvokePattern.Pattern, out pattern) &&
                     !e.TryGetCurrentPattern(SelectionItemPattern.Pattern, out pattern) &&
                     !e.TryGetCurrentPattern(TogglePattern.Pattern, out pattern) &&
                     !e.TryGetCurrentPattern(ExpandCollapsePattern.Pattern, out pattern))) return Fail("unsupported control");
                if (!Belongs(e) || !Current(drive) || !CanAct()) return Fail("changed");
                if (pattern is InvokePattern) {
                    verified = Invoke(e, (InvokePattern)pattern, drive);
                } else if (pattern is SelectionItemPattern) {
                    var selection = (SelectionItemPattern)pattern;
                    selection.Select();
                    verified = ReadBack(() => selection.Current.IsSelected);
                } else if (pattern is TogglePattern) {
                    var toggle = (TogglePattern)pattern;
                    var before = toggle.Current.ToggleState;
                    if (!CanAct() || !Current(drive)) return Fail("changed");
                    toggle.Toggle();
                    verified = ReadBack(() => toggle.Current.ToggleState != before);
                } else {
                    var expand = (ExpandCollapsePattern)pattern;
                    expand.Expand();
                    verified = ReadBack(() => expand.Current.ExpandCollapseState == ExpandCollapseState.Expanded);
                }
            } else if (step.ContainsKey("type")) {
                string text = (string)step["type"];
                if (editor == null || !Editable(editor)) return Fail("not editable");
                if (!Belongs(editor) || text.Length > 4000) return Fail("changed");
                bool replace = step.ContainsKey("replace") && (bool)step["replace"];
                if (editor.TryGetCurrentPattern(ValuePattern.Pattern, out pattern)) {
                    var p = (ValuePattern)pattern;
                    if (p.Current.IsReadOnly) return Fail("not editable");
                    string prior;
                    if (!Values.TryGetValue(editor, out prior) || prior != p.Current.Value) return Fail("changed");
                    if (!replace) text = prior + text;
                    if (!Belongs(editor) || !Current(drive) || !CanAct()) return Fail("changed");
                    p.SetValue(text);
                    verified = ReadBack(() => Belongs(editor) && p.Current.Value == text);
                } else if ((drive || automatic) && !text.Any(char.IsControl) && (editor.Current.ControlType == ControlType.Edit || app == "Notepad")) {
                    if (automatic && !FocusForInput(editor)) return Fail("foreground");
                    if (!Current(true) || !editor.Current.HasKeyboardFocus || !CanAct()) return Fail("foreground");
                    string before = replace ? "" : TextOf(editor);
                    var keys = new List<Input>();
                    if (replace) { Key(keys,17,false); Key(keys,65,false); Key(keys,65,true); Key(keys,17,true); }
                    foreach (char ch in text) {
                        keys.Add(new Input { kind = 1, scan = ch, flags = 4 });
                        keys.Add(new Input { kind = 1, scan = ch, flags = 6 });
                    }
                    if (!Send(keys, editor)) return Fail("changed");
                    verified = before != null && before.Length <= 16000 && ReadBack(() => TextOf(editor) == before + text);
                } else return Fail("needs foreground");
            } else if (step.ContainsKey("key")) {
                if (automatic && !FocusForInput(null)) return Fail("foreground");
                if ((!drive && !automatic) || !Keyboard(step)) return Fail("key unavailable");
                verified = false;
            } else if (step.ContainsKey("scroll")) {
                var el = Controls.Values.FirstOrDefault(e => e.TryGetCurrentPattern(ScrollPattern.Pattern, out pattern));
                if (el == null || !Belongs(el) || !el.TryGetCurrentPattern(ScrollPattern.Pattern, out pattern)) return Fail("not scrollable");
                string direction = (string)step["scroll"];
                if (direction != "up" && direction != "down") return Fail("not scrollable");
                bool down = direction == "down";
                var scroll = (ScrollPattern)pattern;
                var before = scroll.Current.VerticalScrollPercent;
                if (!scroll.Current.VerticallyScrollable) return Fail("not scrollable");
                if (!Current(drive) || !CanAct()) return Fail("changed");
                scroll.Scroll(ScrollAmount.NoAmount, down ? ScrollAmount.LargeIncrement : ScrollAmount.LargeDecrement);
                verified = ReadBack(() => down ? scroll.Current.VerticalScrollPercent > before : scroll.Current.VerticalScrollPercent < before);
            } else return Fail("unsupported step");
        }
        if (stopped) return Fail("stopped");
        if (!Current(false)) {
            Stop(true);
            return new { ok = true, verified, scopeEnded = true };
        }
        return new { ok = true, verified };
    }

    static object Launch(Map cmd)
    {
#if FIXTURE
        return Fail("unsupported application");
#else
        string name = (string)cmd["name"];
        bool windowOnly = desktop && cmd.ContainsKey("windowOnly") && (bool)cmd["windowOnly"];
        if (IsOutlook(name) && !windowOnly) return Fail("outlookOnly");
        string file;
        string system = Environment.SystemDirectory;
        switch (name) {
            case "Calculator": file = Path.Combine(system, "calc.exe"); break;
            case "Notepad": file = Path.Combine(system, "notepad.exe"); break;
            case "File Explorer": file = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Windows), "explorer.exe"); break;
            case "Edge": file = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), @"Microsoft\Edge\Application\msedge.exe"); break;
            case NewOutlook: file = null; break;
            case ClassicOutlook: file = ClassicPath(); break;
            case "Word":
            case "Excel":
                file = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), @"Microsoft Office\root\Office16", name == "Excel" ? "EXCEL.EXE" : "WINWORD.EXE");
                break;
            default: return Fail("unsupported application");
        }
        var before = Candidates.Values.Select(t => t.Handle).ToArray();
        if (desktop && AlreadyOpen(name)) return Fail("display");
        if (name == NewOutlook) {
            if (!ActivateNewOutlook()) return Fail("application unavailable");
        } else {
            if (!File.Exists(file) || !CanAct()) return Fail("application unavailable");
            using (Process.Start(new ProcessStartInfo(file) { UseShellExecute = false, CreateNoWindow = true })) {}
        }
        Target candidate = null;
        string failure = null, excluded = null;
        // Count enumeration time too. The caller's watchdog must not kill the helper for a missing window.
        var elapsed = Stopwatch.StartNew();
        const int verifyMs = 6000;
        bool appeared = AwaitState(() => {
            var found = new List<Target>();
            bool complete = EnumWindows((w, unused) => {
                if (stopped || elapsed.ElapsedMilliseconds >= verifyMs) return false;
                if (before.Contains(w)) return true;
                try {
                    string reason;
                    var t = Inspect(w, out reason, false, name);
                    if (t != null) found.Add(t);
                    else if (reason == "display" || reason == "protected") excluded = reason;
                } catch (Exception) { /* closed or unavailable */ }
                return true;
            }, IntPtr.Zero);
            if (!complete || elapsed.ElapsedMilliseconds >= verifyMs) {
                failure = failure ?? excluded ?? "launchTimeout";
                return true;
            }
            // Startup can briefly expose several windows. Never pick one from an ambiguous scan.
            if (found.Count > 1) {
                candidate = null;
                failure = IsOutlook(name) ? "ambiguousOutlook" : "ambiguous";
                return false;
            }
            var next = found.SingleOrDefault();
            bool stable = SameWindow(candidate, next);
            candidate = next;
            if (stable) failure = null;
            return stable;
        }, verifyMs / 150, 150);
        if (failure != null) return Fail(failure);
        if (!appeared || candidate == null) return Fail(excluded ?? "launchTimeout");
        return desktop ? UseWindow(candidate, IsOutlook(name) || mode == "drive", windowOnly) : (object)new { ok = true };
#endif
    }

    // Only new, unsaved documents. No macros, user-supplied formulas, paths or shell commands.
    static bool OfficeWindow(IntPtr handle, string name)
    {
        string reason;
        var t = Inspect(handle, out reason);
        return t != null && t.App == name && CanAct();
    }

    static object Office(Map cmd)
    {
        var name = (string)cmd["app"];
        if ((name != "Word" && name != "Excel") || name != app || !Matches(bound) || !CanAct()) return Fail("changed");
        object[,] table = null;
        if (cmd.ContainsKey("rows")) {
            if (!desktop || source == null || name != "Excel") return Fail("permission");
            var rows = cmd["rows"] as object[];
            if (rows == null || rows.Length == 0 || rows.Length > 100) return Fail("invalid rows");
            for (int i = 0; i < rows.Length; i++) {
                var row = rows[i] as object[];
                if (row == null || row.Length == 0 || row.Length > 12) return Fail("invalid rows");
                if (i == 0) table = new object[rows.Length, row.Length];
                if (row.Length != table.GetLength(1)) return Fail("invalid rows");
                for (int j = 0; j < row.Length; j++) {
                    var s = row[j] as string;
                    if (s != null) {
                        if (String.IsNullOrWhiteSpace(s) || s.Length > 120 || Regex.IsMatch(s, @"^\s*[=+\-@]|[\x00-\x1f]")) return Fail("invalid rows");
                        table[i,j] = "'" + s;
                    } else if (row[j] is int || row[j] is long || row[j] is double || row[j] is decimal) {
                        table[i,j] = Convert.ToDouble(row[j]);
                    } else return Fail("invalid rows");
                }
            }
        }
        if (!Matches(bound) || !CanAct()) return Fail("changed");
        dynamic office = Activator.CreateInstance(Type.GetTypeFromProgID(name + ".Application", true));
        if (!CanAct()) return Fail("stopped");
        office.Visible = true;
        if (!CanAct()) return Fail("stopped");
        bool verified;
        if (name == "Word") {
            dynamic doc = office.Documents.Add();
            var handle = new IntPtr((int)doc.ActiveWindow.Hwnd);
            if (!OfficeWindow(handle, name)) return Fail("move Word onto the shared display");
            var text = (string)cmd["text"];
            doc.Content.Text = text;
            verified = OfficeWindow(handle, name) && ((string)doc.Content.Text).TrimEnd('\r') == text.Replace("\r\n", "\r").Replace('\n','\r').TrimEnd('\r');
        } else {
            dynamic book = office.Workbooks.Add();
            var handle = new IntPtr((int)book.Windows[1].Hwnd);
            if (!OfficeWindow(handle, name)) return Fail("move Excel onto the shared display");
            dynamic sheet = book.Worksheets[1];
            if (table != null) return WriteTable(sheet, handle, table);
            var labels = (object[])cmd["labels"];
            var values = (object[])cmd["values"];
            int rows = labels.Length + 1;
            if (rows < 2 || rows > 101 || labels.Length != values.Length) return Fail("invalid rows");
            var cells = new object[rows, 2];
            cells[0,0] = "Period"; cells[0,1] = "'" + (string)cmd["title"];
            for (int i = 1; i < rows; i++) { cells[i,0] = "'" + (string)labels[i-1]; cells[i,1] = Convert.ToDouble(values[i-1]); }
            dynamic data = sheet.Range["A1:B" + rows];
            if (!OfficeWindow(handle, name)) return Fail("changed");
            data.Value2 = cells;
            if (!OfficeWindow(handle, name)) return Fail("stopped");
            var actual = (object[,])data.Value2;
            verified = (string)actual[1,2] == (string)cmd["title"];
            for (int i = 1; i < rows; i++)
                verified &= (string)actual[i+1,1] == (string)labels[i-1] && Equals(actual[i+1,2], cells[i,1]);
            if ((bool)cmd["growth"] && rows > 2) {
                sheet.Range["C1"].Value2 = "Growth";
                dynamic growth = sheet.Range["C3:C" + rows];
                if (!OfficeWindow(handle, name)) return Fail("stopped");
                growth.FormulaR1C1 = "=IFERROR(RC[-1]/R[-1]C[-1]-1,\"\")";
                if (!OfficeWindow(handle, name)) return Fail("stopped");
                growth.NumberFormat = "0.0%";
                verified &= (bool)growth.HasFormula;
            }
            if (!OfficeWindow(handle, name)) return Fail("stopped");
            sheet.Range["A1:C1"].Font.Bold = true;
            if (!OfficeWindow(handle, name)) return Fail("stopped");
            sheet.Columns["A:C"].AutoFit();
            if ((bool)cmd["chart"]) {
                if (!OfficeWindow(handle, name)) return Fail("stopped");
                dynamic chart = sheet.ChartObjects().Add(260, 20, 480, 280).Chart;
                if (!OfficeWindow(handle, name)) return Fail("stopped");
                chart.SetSourceData(data, 2);
                if (!CanAct()) return Fail("stopped");
                chart.ChartType = 51; // xlColumnClustered
                if (!CanAct()) return Fail("stopped");
                chart.HasTitle = true;
                if (!CanAct()) return Fail("stopped");
                chart.ChartTitle.Text = (string)cmd["title"];
                verified &= (int)chart.ChartType == 51 && (string)chart.ChartTitle.Text == (string)cmd["title"] && (int)chart.SeriesCollection().Count > 0;
            }
            verified &= OfficeWindow(handle, name);
        }
        return new { ok = !stopped, verified };
    }

    static object WriteTable(dynamic sheet, IntPtr handle, object[,] table)
    {
        int height = table.GetLength(0), width = table.GetLength(1);
        dynamic range = sheet.Range["A1:" + (char)('A' + width - 1) + height];
        if (!OfficeWindow(handle, "Excel")) return Fail("changed");
        range.Value2 = table;
        if (!OfficeWindow(handle, "Excel")) return Fail("changed");
        object values = range.Value2;
        bool verified = false.Equals((object)range.HasFormula);
        for (int i = 0; i < height; i++) {
            for (int j = 0; j < width; j++) {
                object cell = height * width == 1 ? values : ((object[,])values)[i + 1,j + 1];
                var text = table[i,j] as string;
                verified &= Equals(cell, text == null ? table[i,j] : text.Substring(1));
            }
        }
        return new { ok = !stopped, verified = verified && OfficeWindow(handle, "Excel") };
    }

    static object OfficeOnSta(Map cmd)
    {
        object result = Fail("provider");
        var thread = new Thread(() => {
            try { result = Office(cmd); }
            catch (Exception) { result = Fail("unverified"); }
        }) { IsBackground = true };
        thread.SetApartmentState(ApartmentState.STA);
        thread.Start();
        thread.Join();
        return result;
    }

    static void Stop(bool revoke = false)
    {
        lock (State) {
            stopVersion++;
            stopped = true;
            busy = false;
            if (revoke) revoked = true;
        }
    }

    static void PointerUnavailable()
    {
        Stop();
        Reply(new { @event = "cursor" });
    }

    // The session stays armed while reading/planning. Only a native action owns the pointer.
    static bool CanAct()
    {
        lock (State) {
            if (stopped || !acting) return false;
            if (waitingForWindow) return true;
            Point p;
            if (!GetCursorPos(out p)) { PointerUnavailable(); return false; }
            if (Math.Abs(p.x - origin.x) + Math.Abs(p.y - origin.y) <= 40) return true;
            Stop();
        }
        Reply(new { @event = "user" });
        return false;
    }

    static void Watch()
    {
        bool esc = false;
        int tick = 0;
        while (watching) {
            bool down = GetAsyncKeyState(27) < 0;
            if (down && !esc) Reply(new { @event = "esc" });
            esc = down;
            CanAct();
            var t = bound;
            if (++tick % 20 == 0 && t != null && !revoked && !acting) {
                bool valid;
                try { valid = Matches(t); } catch (Exception) { valid = false; }
                if (!valid) {
                    lock (State) {
                        if (bound == t && !revoked && !acting) {
                            Stop(true);
                            Reply(new { @event = "changed", scope });
                        }
                    }
                }
            }
            Thread.Sleep(16);
        }
    }

    static object Run(Map cmd)
    {
        string op = (string)cmd["op"];
        if (op == "watch") {
            if (watching) return Fail("busy");
            bool acquired;
            lease = new Mutex(true, @"Local\AzureLiveForCodexSkydive", out acquired);
            if (!acquired) return Fail("busy");
            owner = Number(cmd, "owner");
            display = new Rect { left = Number(cmd,"x"), top = Number(cmd,"y") };
            display.right = display.left + Number(cmd,"width"); display.bottom = display.top + Number(cmd,"height");
            watching = true;
            new Thread(Watch) { IsBackground = true }.Start();
            return new { ok = true };
        }
        if (!watching) return Fail("not armed");
        if (!cmd.ContainsKey("scope") || String.IsNullOrEmpty((string)cmd["scope"])) return Fail("permission");
        if (op == "discover" || op == "enableDesktop") return BeginScope(cmd, op == "enableDesktop");
        if (revoked || scope != (string)cmd["scope"] || Number(cmd,"version") != stopVersion) return Fail("permission");
        if (op == "bind" || op == "bindDisplay" || op == "launch") {
            if (desktop || bound != null || stopped || (DateTime.UtcNow - offered).TotalSeconds >= 30) return Fail("permission");
            offered = DateTime.MinValue;
            if (op == "bind") return Bind(cmd);
            if (op == "bindDisplay") {
                if (cmd.ContainsKey("target") || (mode != "drive" && mode != "background")) return Fail("permission");
                ResetDesktop();
                desktop = true;
                once = (bool)cmd["once"];
                used = false;
                return new { ok = !stopped };
            }
        } else if (!desktop && bound == null) return Fail("permission");
        if (op == "busy") {
            lock (State) {
                if (Number(cmd, "version") != stopVersion || revoked || stopped) return Fail("stopped");
                if ((bool)cmd["value"] && (bool)cmd["begin"]) {
                    if (once && used) return Fail("permission");
                    used = inRequest = true;
                    if (desktop) ResetDesktop();
                    else ClearObservation();
                }
                if (!inRequest) return Fail("permission");
                busy = (bool)cmd["value"];
                if (!busy && cmd.ContainsKey("end") && (bool)cmd["end"]) {
                    inRequest = false;
                    if (desktop) ResetDesktop();
                }
            }
            return ScopeValid() ? (object)new { ok = true, foreground = bound != null && GetForegroundWindow() == window } : Fail("changed");
        }
        if (op == "resume") {
            lock (State) {
                if (once || !stopped || revoked || Number(cmd,"version") != stopVersion) return Fail("permission");
                inRequest = false;
                if (desktop) ResetDesktop();
                stopped = false;
            }
            return ScopeValid() ? (object)new { ok = true } : Fail("changed");
        }
        if (stopped || (!busy && op != "launch")) return Fail("stopped");
        if (op == "check") return Current(false) ? (object)new { ok = true, foreground = GetForegroundWindow() == window } : Fail("changed");
#if FIXTURE
        if (op == "move") { Fixture.PointerX += 100; return new { ok = true }; }
        if (op == "changeSource" && desktop) { Fixture.ChangeSource(); return new { ok = true }; }
#endif
        if (op == "list") {
            fresh = false;
            return List(cmd);
        }
        if (mode != "drive" && mode != "background" && !(desktop && mode == "auto")) return Fail("permission");
        if (op == "desktop" && !desktop) return Fail("permission");
        if (op != "desktop" && op != "launch" && op != "act" && op != "office") return Fail("unknown operation");
        if (desktop) {
            if (!fresh || !cmd.ContainsKey("snapshot") || Number(cmd,"snapshot") != snapshot || !ScopeValid()) return Fail("changed");
            fresh = false;
            if (op != "desktop" && (bound == null || !SourceValid())) return Fail("changed");
        }
        if (op == "act" && (app == "Excel" || app == "Word")) return Fail("unsupported control");
        if (op == "office" && (Number(cmd,"snapshot") != snapshot || !Current(mode == "drive"))) return Fail("changed");
        lock (State) {
            if (stopped) return Fail("stopped");
            if (!GetCursorPos(out origin)) { PointerUnavailable(); return Fail("stopped"); }
            acting = true;
        }
        try {
#if FIXTURE
            if (cmd.ContainsKey("moveDuringAction")) Fixture.PointerX += 100;
#endif
            if (!CanAct()) return Fail("stopped");
            var result = op == "desktop" ? DesktopAction(cmd) : op == "launch" ? Launch(cmd) : op == "act" ? Act(cmd) : OfficeOnSta(cmd);
            return (revoked || CanAct()) ? result : Fail("stopped");
        } catch (Exception) {
            return Fail("unverified");
        } finally { lock (State) acting = false; }
    }

    [MTAThread]
    public static void Main()
    {
        SetProcessDpiAwarenessContext(new IntPtr(-4));
        Console.InputEncoding = Console.OutputEncoding = new UTF8Encoding(false);
        var commands = new BlockingCollection<Map>();
        new Thread(() => {
            var reader = new JavaScriptSerializer();
            string line;
            while ((line = Console.ReadLine()) != null) {
                var cmd = (Map)reader.DeserializeObject(line);
                if ((string)cmd["op"] == "stopnow") {
                    Stop(cmd.ContainsKey("revoke") && (bool)cmd["revoke"]);
                    if (revoked) commands.Add(cmd);
                }
                else {
                    lock (State) cmd["version"] = stopVersion;
                    commands.Add(cmd);
                }
            }
            Stop();
            commands.CompleteAdding();
        }) { IsBackground = true }.Start();
        foreach (Map command in commands.GetConsumingEnumerable()) {
            if ((string)command["op"] == "stopnow") { Forget(); continue; }
            try { Reply(Run(command)); }
            catch (UnauthorizedAccessException) { Reply(Fail("protected")); }
            catch (Exception) { Reply(Fail("provider")); }
        }
        watching = false;
        if (lease != null) lease.Dispose();
    }
}
