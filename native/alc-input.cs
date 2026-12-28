// Windows companion for InputExecutor. Only visible controls on the selected display are eligible.
using System;
using System.Collections.Generic;
using System.Collections.Concurrent;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Automation;
using Map = System.Collections.Generic.Dictionary<string, object>;

static class Desktop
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
    static readonly Dictionary<AutomationElement, Tuple<string, ControlType>> Observed = new Dictionary<AutomationElement, Tuple<string, ControlType>>();
    static readonly Dictionary<string, string> Apps = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase) {
        {"notepad", "Notepad"}, {"CalculatorApp", "Calculator"}, {"Calculator", "Calculator"},
        {"EXCEL", "Excel"}, {"WINWORD", "Word"}, {"msedge", "Edge"}, {"explorer", "File Explorer"},
        {"chrome", "Chrome"}, {"firefox", "Firefox"}, {"POWERPNT", "PowerPoint"}
    };
    static Rect display;
    static IntPtr window;
    static int pid, owner;
    static string app, title;
    static IntPtr pinned;
    static AutomationElement editor, focused;
    static volatile bool watching, busy, stopped;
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
        return r.right > r.left && r.bottom > r.top && r.left >= display.left - 16 && r.top >= display.top - 16
            && r.right <= display.right + 16 && r.bottom <= display.bottom + 16;
    }

    static string App(IntPtr w)
    {
#if FIXTURE
        return w == Fixture.Window && Visible(w) ? "Fixture" : null;
#else
        if (!Visible(w) || Pid(w) == owner) return null;
        var cls = new StringBuilder(128);
        GetClassName(w, cls, cls.Capacity);
        if (cls.ToString() == "#32770") return null;
        string name;
        using (var p = Process.GetProcessById(Pid(w))) {
            if (!Apps.TryGetValue(p.ProcessName, out name)) return null;
        }
        if (name == "File Explorer" && cls.ToString() != "CabinetWClass") return null;
        return name;
#endif
    }

    static IntPtr Find(string wanted)
    {
        var front = GetForegroundWindow();
        var w = GetWindow(front, 0);
        for (int i = 0; w != IntPtr.Zero && i < 512; i++, w = GetWindow(w, 2)) {
            try {
                var name = App(w);
                if (name != null && (wanted == null || name == wanted)) return w;
            } catch (ArgumentException) { /* closed during enumeration */ }
        }
        return IntPtr.Zero;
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

    static object List()
    {
        Controls.Clear();
        Observed.Clear();
        editor = focused = null;
#if FIXTURE
        window = Fixture.Window;
#else
        var front = GetForegroundWindow();
        window = pinned != IntPtr.Zero ? pinned : Pid(front) == owner ? Find(null) : front;
#endif
        app = App(window);
        if (app == null) {
            window = IntPtr.Zero;
            pid = 0;
            return new { ok = true, list = new { app = "Windows", pid, window = "", elements = new object[0] } };
        }
        pid = Pid(window);
        var root = AutomationElement.FromHandle(window);
        title = root.Current.Name;
        var elements = new List<object>();
        var texts = new List<object>();
        var walk = TreeWalker.ControlViewWalker;
        var queue = new Queue<AutomationElement>();
        queue.Enqueue(root);
        var timer = Stopwatch.StartNew();
        int remaining = 650;
        while (!stopped && queue.Count > 0 && elements.Count < 150 && remaining > 0 && timer.ElapsedMilliseconds < 2500) {
            var parent = queue.Dequeue();
            for (var e = walk.GetFirstChild(parent); e != null && remaining-- > 0 && elements.Count < 150; e = walk.GetNextSibling(e)) {
                if (stopped || timer.ElapsedMilliseconds > 2500) break;
                var c = e.Current;
                if (c.IsPassword) continue;
                queue.Enqueue(e);
                var b = c.BoundingRectangle;
                if (c.IsOffscreen || b.IsEmpty || b.Width < 1 || b.Height < 1 ||
                    b.Left < display.left || b.Top < display.top || b.Right > display.right || b.Bottom > display.bottom) continue;
                string role = Role(c.ControlType);
                if (role == "AXPane" || role == "AXGroup" || role == "AXTitleBar" || role == "AXCustom") continue;
                string original = c.Name;
                string name = original.Trim();
                if (name.Length > 100) name = name.Substring(0, 100);
                if (name == "") name = role.Substring(2);
                string label = name;
                for (int i = 2; Controls.ContainsKey(label); i++) label = name + " (" + i + ")";
                int x = (int)b.X, y = (int)b.Y;
                if (role == "AXStaticText") {
                    if (texts.Count < 60) texts.Add(new { text = name, x, y });
                    continue;
                }
                string value = null;
                object pattern;
                if (Editable(e)) {
                    if (c.HasKeyboardFocus || (editor == null && app == "Notepad")) editor = e;
                    if (e.TryGetCurrentPattern(ValuePattern.Pattern, out pattern)) {
                        string v = ((ValuePattern)pattern).Current.Value;
                        value = v.Substring(0, Math.Min(160, v.Length));
                    }
                }
                Controls.Add(label, e);
                Observed.Add(e, Tuple.Create(original, c.ControlType));
                if (c.HasKeyboardFocus) focused = e;
                elements.Add(new { name = label, role, x, y, w = (int)b.Width, h = (int)b.Height, enabled = c.IsEnabled, value });
            }
        }
        return new { ok = true, list = new { app, pid, window = title, elements, texts, focusedEditable = editor != null } };
    }

    static bool Current(bool foreground)
    {
        return !stopped && window != IntPtr.Zero && Pid(window) == pid && App(window) == app &&
            (!foreground || GetForegroundWindow() == window) && AutomationElement.FromHandle(window).Current.Name == title;
    }

    static bool Belongs(AutomationElement e)
    {
        Tuple<string, ControlType> seen;
        if (stopped || e == null || !Observed.TryGetValue(e, out seen) || e.Current.IsPassword ||
            !e.Current.IsEnabled || e.Current.IsOffscreen || e.Current.Name != seen.Item1 || e.Current.ControlType != seen.Item2) return false;
        var b = e.Current.BoundingRectangle;
        if (b.IsEmpty || b.Width < 1 || b.Height < 1 || b.Left < display.left || b.Top < display.top ||
            b.Right > display.right || b.Bottom > display.bottom) return false;
        var root = AutomationElement.FromHandle(window);
        for (int i = 0; i < 45 && e != null; i++, e = TreeWalker.RawViewWalker.GetParent(e)) {
            if (e.Current.IsPassword) return false;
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
        return !stopped && SendInput((uint)keys.Count, keys.ToArray(), 40) == keys.Count;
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

    static object Act(Map cmd)
    {
        bool drive = (bool)cmd["activate"];
        if (Number(cmd, "pid") != pid || !Current(drive)) return Fail("changed");
        var steps = (object[])cmd["steps"];
        foreach (Map step in steps) {
            if (!Current(drive)) return Fail("changed");
            object pattern;
            if (step.ContainsKey("press")) {
                AutomationElement e;
                if (!Controls.TryGetValue((string)step["press"], out e) || !Belongs(e)) return Fail("changed");
                if (Editable(e)) { editor = e; continue; }
                if (steps.Length != 1) return Fail("not editable");
                var role = Role(e.Current.ControlType);
                if (role == "AXTab" && e.TryGetCurrentPattern(SelectionItemPattern.Pattern, out pattern)) {
                    if (!Current(drive) || !Belongs(e)) return Fail("changed");
                    ((SelectionItemPattern)pattern).Select();
                } else if (new[] { "AXButton", "AXLink", "AXMenuItem", "AXRow", "AXCell", "AXCheckBox", "AXRadioButton" }.Contains(role)) {
                    if (!e.TryGetCurrentPattern(InvokePattern.Pattern, out pattern) &&
                        !e.TryGetCurrentPattern(SelectionItemPattern.Pattern, out pattern) &&
                        !e.TryGetCurrentPattern(TogglePattern.Pattern, out pattern) &&
                        !e.TryGetCurrentPattern(ExpandCollapsePattern.Pattern, out pattern)) return Fail("unsupported control");
                    if (!Current(drive) || !Belongs(e)) return Fail("changed");
                    if (pattern is InvokePattern) ((InvokePattern)pattern).Invoke();
                    else if (pattern is SelectionItemPattern) ((SelectionItemPattern)pattern).Select();
                    else if (pattern is TogglePattern) ((TogglePattern)pattern).Toggle();
                    else ((ExpandCollapsePattern)pattern).Expand();
                } else return Fail("unsupported control");
            } else if (step.ContainsKey("type")) {
                string text = (string)step["type"];
                if (!Editable(editor) || !Belongs(editor) || text.Length > 4000) return Fail("secure");
                bool replace = step.ContainsKey("replace") && (bool)step["replace"];
                if (editor.TryGetCurrentPattern(ValuePattern.Pattern, out pattern) && !((ValuePattern)pattern).Current.IsReadOnly) {
                    var p = (ValuePattern)pattern;
                    if (!replace) text = p.Current.Value + text;
                    if (!Current(drive) || !Belongs(editor)) return Fail("changed");
                    p.SetValue(text);
                } else if (drive && !text.Any(char.IsControl)) {
                    editor.SetFocus();
                    var keys = new List<Input>();
                    if (replace) { Key(keys,17,false); Key(keys,65,false); Key(keys,65,true); Key(keys,17,true); }
                    foreach (char ch in text) {
                        keys.Add(new Input { kind = 1, scan = ch, flags = 4 });
                        keys.Add(new Input { kind = 1, scan = ch, flags = 6 });
                    }
                    if (!Send(keys, editor)) return Fail("changed");
                } else return Fail("needs foreground");
            } else if (step.ContainsKey("key")) {
                if (!drive || !Keyboard(step)) return Fail("key unavailable");
            } else if (step.ContainsKey("scroll")) {
                var el = Controls.Values.FirstOrDefault(e => e.TryGetCurrentPattern(ScrollPattern.Pattern, out pattern));
                if (el == null || !Belongs(el) || !el.TryGetCurrentPattern(ScrollPattern.Pattern, out pattern)) return Fail("not scrollable");
                bool down = (string)step["scroll"] == "down";
                ((ScrollPattern)pattern).Scroll(ScrollAmount.NoAmount, down ? ScrollAmount.LargeIncrement : ScrollAmount.LargeDecrement);
            } else return Fail("unsupported step");
        }
        return new { ok = true };
    }

    static object Open(Map cmd)
    {
        string name = (string)cmd["name"];
        string file;
        string system = Environment.SystemDirectory;
        switch (name) {
            case "Calculator": file = Path.Combine(system, "calc.exe"); break;
            case "Notepad": file = Path.Combine(system, "notepad.exe"); break;
            case "File Explorer": file = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Windows), "explorer.exe"); break;
            case "Edge": file = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), @"Microsoft\Edge\Application\msedge.exe"); break;
            case "Word":
            case "Excel":
                file = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), @"Microsoft Office\root\Office16", name == "Excel" ? "EXCEL.EXE" : "WINWORD.EXE");
                break;
            default: return Fail("unsupported application");
        }
        var target = Find(name);
        if (target == IntPtr.Zero) {
            if (stopped || !File.Exists(file)) return Fail("application unavailable");
            using (Process.Start(new ProcessStartInfo(file) { UseShellExecute = false })) {}
            for (int i = 0; i < 40 && !stopped && target == IntPtr.Zero; i++) { Thread.Sleep(150); target = Find(name); }
        }
        if (target == IntPtr.Zero || stopped) return Fail("bring the app to the shared display");
        if ((bool)cmd["activate"] && GetForegroundWindow() != target) {
            AutomationElement.FromHandle(target).SetFocus();
            if (GetForegroundWindow() != target) return Fail("bring the target to the foreground");
        }
        pinned = target;
        return new { ok = true };
    }

    // Only new, unsaved documents. No macros, user-supplied formulas, paths or shell commands.
    static object Office(Map cmd)
    {
        var name = (string)cmd["app"];
        if (name != "Word" && name != "Excel") return Fail("unknown app");
        dynamic office = Activator.CreateInstance(Type.GetTypeFromProgID(name + ".Application", true));
        if (stopped) return Fail("stopped");
        office.Visible = true;
        if (stopped) return Fail("stopped");
        if (name == "Word") {
            dynamic doc = office.Documents.Add();
            pinned = new IntPtr((int)doc.ActiveWindow.Hwnd);
            if (stopped || !Visible(pinned)) return Fail("move Word onto the shared display");
            doc.Content.Text = (string)cmd["text"];
        } else {
            dynamic book = office.Workbooks.Add();
            pinned = new IntPtr((int)office.Hwnd);
            if (stopped || !Visible(pinned)) return Fail("move Excel onto the shared display");
            dynamic sheet = book.Worksheets[1];
            var labels = (object[])cmd["labels"];
            var values = (object[])cmd["values"];
            int rows = labels.Length + 1;
            if (rows < 2 || rows > 101 || labels.Length != values.Length) return Fail("invalid rows");
            var cells = new object[rows, 2];
            cells[0,0] = "Period"; cells[0,1] = "'" + (string)cmd["title"];
            for (int i = 1; i < rows; i++) { cells[i,0] = "'" + (string)labels[i-1]; cells[i,1] = Convert.ToDouble(values[i-1]); }
            dynamic data = sheet.Range["A1:B" + rows];
            if (stopped || !Visible(pinned)) return Fail("changed");
            data.Value2 = cells;
            if (stopped) return Fail("stopped");
            if ((bool)cmd["growth"] && rows > 2) {
                sheet.Range["C1"].Value2 = "Growth";
                dynamic growth = sheet.Range["C3:C" + rows];
                growth.FormulaR1C1 = "=IFERROR(RC[-1]/R[-1]C[-1]-1,\"\")";
                growth.NumberFormat = "0.0%";
            }
            if (stopped) return Fail("stopped");
            sheet.Range["A1:C1"].Font.Bold = true;
            sheet.Columns["A:C"].AutoFit();
            if ((bool)cmd["chart"] && !stopped) {
                dynamic chart = sheet.ChartObjects().Add(260, 20, 480, 280).Chart;
                chart.SetSourceData(data, 2);
                chart.ChartType = 51; // xlColumnClustered
                chart.HasTitle = true;
                chart.ChartTitle.Text = (string)cmd["title"];
            }
        }
        return new { ok = !stopped };
    }

    static void Stop()
    {
        lock (State) { stopVersion++; stopped = true; busy = false; }
    }

    static void Watch()
    {
        bool esc = false, moving = false;
        Point origin = new Point();
        while (watching) {
            bool down = GetAsyncKeyState(27) < 0;
            if (down && !esc) Reply(new { @event = "esc" });
            esc = down;
            Point p;
            if (GetCursorPos(out p)) {
                if (!busy || !moving) origin = p;
                else if (Math.Abs(p.x - origin.x) + Math.Abs(p.y - origin.y) > 40) {
                    Stop(); Reply(new { @event = "user" });
                }
                moving = busy;
            }
            Thread.Sleep(16);
        }
    }

    static object Run(Map cmd)
    {
        string op = (string)cmd["op"];
        if (op == "watch") {
            if (!watching) {
                bool acquired;
                lease = new Mutex(true, @"Local\AzureLiveForCodexSkydive", out acquired);
                if (!acquired) return Fail("busy");
            }
            owner = Number(cmd, "owner");
            display = new Rect { left = Number(cmd,"x"), top = Number(cmd,"y") };
            display.right = display.left + Number(cmd,"width"); display.bottom = display.top + Number(cmd,"height");
            if (!watching) {
                watching = true;
                new Thread(Watch) { IsBackground = true }.Start();
            }
            return new { ok = true };
        }
        if (!watching) return Fail("not armed");
        if (op == "busy") {
            lock (State) {
                if (Number(cmd, "version") != stopVersion) return Fail("stopped");
                if ((bool)cmd["value"] && (bool)cmd["begin"]) {
                    stopped = false;
                    window = pinned = IntPtr.Zero;
                    Controls.Clear();
                    Observed.Clear();
                }
                if (stopped) return Fail("stopped");
                busy = (bool)cmd["value"];
            }
            return new { ok = true };
        }
        if (stopped || !busy) return Fail("stopped");
        if (op == "list") return List();
        if (op == "open") return Open(cmd);
        if (op == "act") return Act(cmd);
        if (op == "office") return Office(cmd);
        return Fail("unknown operation");
    }

    [STAThread]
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
                if ((string)cmd["op"] == "stopnow") Stop();
                else {
                    lock (State) cmd["version"] = stopVersion;
                    commands.Add(cmd);
                }
            }
            Stop();
            commands.CompleteAdding();
        }) { IsBackground = true }.Start();
        foreach (Map command in commands.GetConsumingEnumerable()) {
            try { Reply(Run(command)); }
            catch (Exception e) { Reply(Fail(e.GetType().Name)); }
        }
        watching = false;
        if (lease != null) lease.Dispose();
    }
}
