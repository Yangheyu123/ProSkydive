using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Web.Script.Serialization;
using System.Windows;
using System.Windows.Automation;

internal static class Program
{
    [DllImport("user32.dll")]
    private static extern IntPtr GetForegroundWindow();

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int maxCount);

    [DllImport("user32.dll")]
    private static extern int GetSystemMetrics(int index);

    [DllImport("user32.dll")]
    private static extern bool SetProcessDPIAware();

    [DllImport("user32.dll")]
    private static extern bool SetProcessDpiAwarenessContext(IntPtr value);

    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint processId);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr OpenProcess(uint access, bool inheritHandle, uint processId);

    [DllImport("kernel32.dll")]
    private static extern bool CloseHandle(IntPtr handle);

    [DllImport("advapi32.dll", SetLastError = true)]
    private static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);

    [DllImport("advapi32.dll", SetLastError = true)]
    private static extern bool GetTokenInformation(
        IntPtr token,
        int infoClass,
        out uint info,
        uint infoLength,
        out uint returnLength);

    private static readonly IntPtr DpiAwarenessContextPerMonitorAwareV2 = new IntPtr(-4);
    private const uint PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
    private const uint TOKEN_QUERY = 0x0008;
    private const int TOKEN_ELEVATION = 20;
    private const int ERROR_ACCESS_DENIED = 5;

    private sealed class Entry
    {
        public AutomationElement Element;
        public string Role;
        public string Name;
        public double X;
        public double Y;
        public double W;
        public double H;
        public long Hwnd;
    }

    private static readonly JavaScriptSerializer Json = CreateJson();
    private static readonly object WriteLock = new object();
    private static StreamWriter Output;
    private static Dictionary<int, Entry> Cache = new Dictionary<int, Entry>();
    private static long CacheHwnd;

    private static JavaScriptSerializer CreateJson()
    {
        JavaScriptSerializer serializer = new JavaScriptSerializer();
        serializer.MaxJsonLength = int.MaxValue;
        serializer.RecursionLimit = 100;
        return serializer;
    }

    private static int Main(string[] args)
    {
        try
        {
            InitializeDpiAwareness();
        }
        catch (Exception)
        {
        }
        Stream stdin = Console.OpenStandardInput();
        Stream stdout = Console.OpenStandardOutput();
        StreamReader reader = new StreamReader(stdin, new UTF8Encoding(false), false, 65536);
        Output = new StreamWriter(stdout, new UTF8Encoding(false), 65536);
        Output.AutoFlush = true;
        string line;
        while ((line = reader.ReadLine()) != null)
        {
            if (line.Trim().Length == 0) continue;
            ProcessLine(line);
        }
        return 0;
    }

    private static void InitializeDpiAwareness()
    {
        try
        {
            if (SetProcessDpiAwarenessContext(DpiAwarenessContextPerMonitorAwareV2)) return;
        }
        catch (Exception)
        {
        }
        try
        {
            SetProcessDPIAware();
        }
        catch (Exception)
        {
        }
    }

    private static void ProcessLine(string line)
    {
        object parsed;
        try
        {
            parsed = Json.DeserializeObject(line);
        }
        catch (Exception)
        {
            WriteResponse(null, ErrorResult("bad_json"));
            return;
        }
        Dictionary<string, object> req = parsed as Dictionary<string, object>;
        if (req == null)
        {
            WriteResponse(null, ErrorResult("bad_request"));
            return;
        }
        object id = req.ContainsKey("id") ? req["id"] : null;
        string cmd = GetString(req, "cmd");
        Dictionary<string, object> result;
        try
        {
            if (cmd == "snapshot") result = HandleSnapshot(req);
            else if (cmd == "invoke") result = HandleInvoke(req);
            else if (cmd == "setValue") result = HandleSetValue(req);
            else result = ErrorResult("unknown_command");
        }
        catch (Exception)
        {
            result = ErrorResult("internal_error");
        }
        WriteResponse(id, result);
    }

    private static void WriteResponse(object id, Dictionary<string, object> result)
    {
        Dictionary<string, object> response = new Dictionary<string, object>();
        response["id"] = id;
        foreach (KeyValuePair<string, object> pair in result)
            response[pair.Key] = pair.Value;
        string text = Json.Serialize(response);
        lock (WriteLock)
        {
            Output.WriteLine(text);
            Output.Flush();
        }
    }

    private static Dictionary<string, object> HandleSnapshot(Dictionary<string, object> req)
    {
        long hwnd = ParseHwnd(GetString(req, "hwnd"));
        if (hwnd == 0) hwnd = GetForegroundWindow().ToInt64();
        if (hwnd == 0) return ErrorResult("no_window");
        int maxNodes = Clamp(GetInt(req, "maxNodes", 200), 1, 500);
        int maxDepth = Clamp(GetInt(req, "maxDepth", 14), 0, 32);
        int screenWidth = GetSystemMetrics(0);
        int screenHeight = GetSystemMetrics(1);
        if (screenWidth <= 0) screenWidth = 1920;
        if (screenHeight <= 0) screenHeight = 1080;
        AutomationElement root;
        try
        {
            root = AutomationElement.FromHandle(new IntPtr(hwnd));
        }
        catch (Exception)
        {
            root = null;
        }
        if (root == null) return ErrorResult("window_not_found");
        string title = WindowTitle(new IntPtr(hwnd));
        if (title.Length == 0)
        {
            try
            {
                title = (root.Current.Name ?? "").Trim();
            }
            catch (Exception)
            {
            }
        }
        Dictionary<int, Entry> cache = new Dictionary<int, Entry>();
        List<object> elements = new List<object>();
        int nextId = 1;
        int visited = 0;
        TreeWalker walker = TreeWalker.ControlViewWalker;
        Traverse(root, 0, maxDepth, maxNodes, screenWidth, screenHeight, hwnd, walker, elements, cache, ref nextId, ref visited);
        Cache = cache;
        CacheHwnd = hwnd;
        Dictionary<string, object> result = new Dictionary<string, object>();
        result["ok"] = true;
        result["hwnd"] = hwnd.ToString(CultureInfo.InvariantCulture);
        result["title"] = title;
        result["elevated"] = IsWindowElevated(new IntPtr(hwnd & 0xFFFFFFFFL));
        result["screenWidth"] = screenWidth;
        result["screenHeight"] = screenHeight;
        result["elements"] = elements;
        return result;
    }

    private static void Traverse(
        AutomationElement el,
        int depth,
        int maxDepth,
        int maxNodes,
        int screenWidth,
        int screenHeight,
        long hwnd,
        TreeWalker walker,
        List<object> elements,
        Dictionary<int, Entry> cache,
        ref int nextId,
        ref int visited)
    {
        if (el == null || depth > maxDepth || nextId > maxNodes || visited > 12000) return;
        visited++;
        AutomationElement.AutomationElementInformation info;
        try
        {
            info = el.Current;
        }
        catch (Exception)
        {
            return;
        }
        bool isPassword;
        try
        {
            isPassword = info.IsPassword;
        }
        catch (Exception)
        {
            return;
        }
        if (isPassword) return;
        ControlType controlType;
        string name;
        string automationId;
        bool isOffscreen;
        Rect bounds;
        try
        {
            controlType = info.ControlType;
            name = (info.Name ?? "").Trim();
            automationId = (info.AutomationId ?? "").Trim();
            isOffscreen = info.IsOffscreen;
            bounds = info.BoundingRectangle;
        }
        catch (Exception)
        {
            return;
        }
        string role;
        bool include;
        Classify(controlType, name, out role, out include);
        bool rectValid = !bounds.IsEmpty
            && !double.IsNaN(bounds.X)
            && !double.IsNaN(bounds.Y)
            && !double.IsNaN(bounds.Width)
            && !double.IsNaN(bounds.Height)
            && !double.IsInfinity(bounds.X)
            && !double.IsInfinity(bounds.Y)
            && !double.IsInfinity(bounds.Width)
            && !double.IsInfinity(bounds.Height);
        if (include && !isOffscreen && rectValid && bounds.Width > 0 && bounds.Height > 0 && nextId <= maxNodes)
        {
            int id = nextId;
            nextId++;
            string cleanName = Truncate(name, 160);
            string cleanAutomationId = Truncate(automationId, 120);
            bool enabled = false;
            bool focusable = false;
            bool hasFocus = false;
            try
            {
                enabled = info.IsEnabled;
                focusable = info.IsKeyboardFocusable;
                hasFocus = info.HasKeyboardFocus;
            }
            catch (Exception)
            {
            }
            List<object> patterns = new List<object>();
            string value = null;
            object patternObject;
            try
            {
                if (el.TryGetCurrentPattern(InvokePattern.Pattern, out patternObject)) patterns.Add("invoke");
                if (el.TryGetCurrentPattern(TogglePattern.Pattern, out patternObject)) patterns.Add("toggle");
                if (el.TryGetCurrentPattern(SelectionItemPattern.Pattern, out patternObject)) patterns.Add("selectionitem");
                if (el.TryGetCurrentPattern(ExpandCollapsePattern.Pattern, out patternObject)) patterns.Add("expandcollapse");
                if (el.TryGetCurrentPattern(RangeValuePattern.Pattern, out patternObject)) patterns.Add("rangevalue");
                if (el.TryGetCurrentPattern(ScrollPattern.Pattern, out patternObject)) patterns.Add("scroll");
                if (el.TryGetCurrentPattern(ValuePattern.Pattern, out patternObject))
                {
                    patterns.Add("value");
                    if (!isPassword)
                    {
                        try
                        {
                            ValuePattern valuePattern = patternObject as ValuePattern;
                            if (valuePattern != null)
                            {
                                string currentValue = valuePattern.Current.Value;
                                if (currentValue != null) value = Truncate(currentValue, 200);
                            }
                        }
                        catch (Exception)
                        {
                        }
                    }
                }
            }
            catch (Exception)
            {
            }
            Dictionary<string, object> item = new Dictionary<string, object>();
            item["id"] = id;
            item["role"] = role;
            item["name"] = cleanName;
            item["automationId"] = cleanAutomationId;
            item["rect"] = RectMap(bounds.X, bounds.Y, bounds.Width, bounds.Height);
            item["norm"] = NormMap(bounds.X, bounds.Y, bounds.Width, bounds.Height, screenWidth, screenHeight);
            item["enabled"] = enabled;
            item["focusable"] = focusable;
            item["hasFocus"] = hasFocus;
            if (value != null) item["value"] = value;
            item["patterns"] = patterns;
            elements.Add(item);
            Entry entry = new Entry();
            entry.Element = el;
            entry.Role = role;
            entry.Name = cleanName;
            entry.X = bounds.X;
            entry.Y = bounds.Y;
            entry.W = bounds.Width;
            entry.H = bounds.Height;
            entry.Hwnd = hwnd;
            cache[id] = entry;
        }
        if (depth < maxDepth && nextId <= maxNodes && visited <= 12000)
        {
            AutomationElement child = null;
            try
            {
                child = walker.GetFirstChild(el);
            }
            catch (Exception)
            {
                child = null;
            }
            while (child != null && nextId <= maxNodes && visited <= 12000)
            {
                Traverse(child, depth + 1, maxDepth, maxNodes, screenWidth, screenHeight, hwnd, walker, elements, cache, ref nextId, ref visited);
                AutomationElement next = null;
                try
                {
                    next = walker.GetNextSibling(child);
                }
                catch (Exception)
                {
                    next = null;
                }
                child = next;
            }
        }
    }

    private static bool IsWindowElevated(IntPtr hwnd)
    {
        try
        {
            uint processId;
            if (GetWindowThreadProcessId(hwnd, out processId) == 0 || processId == 0) return false;
            return IsProcessElevated(processId);
        }
        catch (Exception)
        {
            return false;
        }
    }

    private static bool IsProcessElevated(uint processId)
    {
        IntPtr process = IntPtr.Zero;
        IntPtr token = IntPtr.Zero;
        try
        {
            process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, processId);
            if (process == IntPtr.Zero)
                return Marshal.GetLastWin32Error() == ERROR_ACCESS_DENIED;
            if (!OpenProcessToken(process, TOKEN_QUERY, out token))
                return Marshal.GetLastWin32Error() == ERROR_ACCESS_DENIED;
            uint elevation;
            uint returnLength;
            if (!GetTokenInformation(token, TOKEN_ELEVATION, out elevation, 4, out returnLength))
                return false;
            return elevation != 0;
        }
        catch (Exception)
        {
            return false;
        }
        finally
        {
            if (token != IntPtr.Zero) CloseHandle(token);
            if (process != IntPtr.Zero) CloseHandle(process);
        }
    }

    private static void Classify(ControlType controlType, string name, out string role, out bool include)
    {
        role = null;
        include = false;
        if (controlType == null) return;
        int id = controlType.Id;
        if (id == ControlType.Button.Id) { role = "button"; include = true; }
        else if (id == ControlType.Edit.Id) { role = "edit"; include = true; }
        else if (id == ControlType.Document.Id) { role = "document"; include = true; }
        else if (id == ControlType.Hyperlink.Id) { role = "hyperlink"; include = true; }
        else if (id == ControlType.MenuItem.Id) { role = "menuitem"; include = true; }
        else if (id == ControlType.TabItem.Id) { role = "tabitem"; include = true; }
        else if (id == ControlType.ListItem.Id) { role = "listitem"; include = true; }
        else if (id == ControlType.CheckBox.Id) { role = "checkbox"; include = true; }
        else if (id == ControlType.RadioButton.Id) { role = "radiobutton"; include = true; }
        else if (id == ControlType.ComboBox.Id) { role = "combobox"; include = true; }
        else if (id == ControlType.TreeItem.Id) { role = "treeitem"; include = true; }
        else if (id == ControlType.Slider.Id) { role = "slider"; include = true; }
        else if (id == ControlType.ToolBar.Id) { role = "toolbar"; include = true; }
        else if (id == ControlType.Text.Id) { role = "text"; include = name.Length > 0; }
    }

    private static Entry ValidateTarget(
        Dictionary<string, object> req,
        out Dictionary<string, object> error,
        out AutomationElement.AutomationElementInformation info)
    {
        error = null;
        info = default(AutomationElement.AutomationElementInformation);
        long hwnd = ParseHwnd(GetString(req, "hwnd"));
        int elementId = GetInt(req, "element", 0);
        Entry entry;
        if (hwnd == 0 || hwnd != CacheHwnd || elementId <= 0 || !Cache.TryGetValue(elementId, out entry))
        {
            error = ErrorResult("stale_target");
            return null;
        }
        AutomationElement el = entry.Element;
        try
        {
            info = el.Current;
        }
        catch (Exception)
        {
            error = ErrorResult("stale_target");
            return null;
        }
        bool isPassword;
        try
        {
            isPassword = info.IsPassword;
        }
        catch (Exception)
        {
            error = ErrorResult("stale_target");
            return null;
        }
        if (isPassword)
        {
            error = ErrorResult("password_protected");
            return null;
        }
        bool enabled;
        try
        {
            enabled = info.IsEnabled;
        }
        catch (Exception)
        {
            error = ErrorResult("stale_target");
            return null;
        }
        if (!enabled)
        {
            error = ErrorResult("disabled");
            return null;
        }
        long topHwnd = TopLevelHwnd(el);
        if (topHwnd != 0 && (topHwnd & 0xFFFFFFFFL) != (hwnd & 0xFFFFFFFFL))
        {
            error = ErrorResult("stale_target");
            return null;
        }
        string role;
        bool include;
        string name;
        Rect bounds;
        try
        {
            name = Truncate((info.Name ?? "").Trim(), 160);
            Classify(info.ControlType, name, out role, out include);
            bounds = info.BoundingRectangle;
        }
        catch (Exception)
        {
            error = ErrorResult("stale_target");
            return null;
        }
        if (role == null || role != entry.Role || name != entry.Name)
        {
            error = ErrorResult("stale_target");
            return null;
        }
        if (bounds.IsEmpty
            || double.IsNaN(bounds.X)
            || double.IsNaN(bounds.Y)
            || double.IsNaN(bounds.Width)
            || double.IsNaN(bounds.Height)
            || bounds.Width <= 0
            || bounds.Height <= 0)
        {
            error = ErrorResult("stale_target");
            return null;
        }
        double tolerance = Math.Max(16.0, 0.35 * Math.Max(Math.Max(entry.W, entry.H), 1.0));
        if (Math.Abs(bounds.X - entry.X) > tolerance
            || Math.Abs(bounds.Y - entry.Y) > tolerance
            || Math.Abs(bounds.Width - entry.W) > tolerance
            || Math.Abs(bounds.Height - entry.H) > tolerance)
        {
            error = ErrorResult("stale_target");
            return null;
        }
        entry.X = bounds.X;
        entry.Y = bounds.Y;
        entry.W = bounds.Width;
        entry.H = bounds.Height;
        return entry;
    }

    private static long TopLevelHwnd(AutomationElement el)
    {
        try
        {
            TreeWalker walker = TreeWalker.ControlViewWalker;
            AutomationElement current = el;
            for (int i = 0; i < 64; i++)
            {
                AutomationElement parent = walker.GetParent(current);
                if (parent == null || parent == AutomationElement.RootElement) break;
                current = parent;
            }
            int native = current.Current.NativeWindowHandle;
            if (native == 0) return 0;
            return (long)(uint)native;
        }
        catch (Exception)
        {
            return 0;
        }
    }

    private static Dictionary<string, object> HandleInvoke(Dictionary<string, object> req)
    {
        Dictionary<string, object> error;
        AutomationElement.AutomationElementInformation info;
        Entry entry = ValidateTarget(req, out error, out info);
        if (entry == null) return error;
        AutomationElement el = entry.Element;
        try
        {
            object patternObject;
            if (el.TryGetCurrentPattern(InvokePattern.Pattern, out patternObject))
            {
                ((InvokePattern)patternObject).Invoke();
                return ActionResult("invoke");
            }
            if (el.TryGetCurrentPattern(TogglePattern.Pattern, out patternObject))
            {
                ((TogglePattern)patternObject).Toggle();
                return ActionResult("toggle");
            }
            if (el.TryGetCurrentPattern(SelectionItemPattern.Pattern, out patternObject))
            {
                ((SelectionItemPattern)patternObject).Select();
                return ActionResult("select");
            }
            if (el.TryGetCurrentPattern(ExpandCollapsePattern.Pattern, out patternObject))
            {
                ExpandCollapsePattern expand = (ExpandCollapsePattern)patternObject;
                ExpandCollapseState state = expand.Current.ExpandCollapseState;
                if (state == ExpandCollapseState.Expanded)
                {
                    expand.Collapse();
                    return ActionResult("collapse");
                }
                expand.Expand();
                return ActionResult("expand");
            }
        }
        catch (Exception)
        {
        }
        return FallbackResult("click", entry);
    }

    private static Dictionary<string, object> HandleSetValue(Dictionary<string, object> req)
    {
        Dictionary<string, object> error;
        AutomationElement.AutomationElementInformation info;
        Entry entry = ValidateTarget(req, out error, out info);
        if (entry == null) return error;
        string text = GetString(req, "text");
        if (text == null) text = "";
        AutomationElement el = entry.Element;
        try
        {
            try
            {
                el.SetFocus();
            }
            catch (Exception)
            {
            }
            object patternObject;
            if (el.TryGetCurrentPattern(ValuePattern.Pattern, out patternObject))
            {
                ((ValuePattern)patternObject).SetValue(text);
                return ActionResult("setValue");
            }
        }
        catch (Exception)
        {
        }
        return FallbackResult("type", entry);
    }

    private static Dictionary<string, object> ActionResult(string action)
    {
        Dictionary<string, object> result = new Dictionary<string, object>();
        result["ok"] = true;
        result["action"] = action;
        return result;
    }

    private static Dictionary<string, object> FallbackResult(string fallback, Entry entry)
    {
        int screenWidth = GetSystemMetrics(0);
        int screenHeight = GetSystemMetrics(1);
        if (screenWidth <= 0) screenWidth = 1920;
        if (screenHeight <= 0) screenHeight = 1080;
        Dictionary<string, object> result = new Dictionary<string, object>();
        result["ok"] = true;
        result["fallback"] = fallback;
        result["rect"] = RectMap(entry.X, entry.Y, entry.W, entry.H);
        result["norm"] = NormMap(entry.X, entry.Y, entry.W, entry.H, screenWidth, screenHeight);
        result["role"] = entry.Role;
        result["name"] = entry.Name;
        return result;
    }

    private static Dictionary<string, object> ErrorResult(string code)
    {
        Dictionary<string, object> result = new Dictionary<string, object>();
        result["ok"] = false;
        result["error"] = code;
        return result;
    }

    private static Dictionary<string, object> RectMap(double x, double y, double w, double h)
    {
        Dictionary<string, object> rect = new Dictionary<string, object>();
        rect["x"] = (int)Math.Round(x);
        rect["y"] = (int)Math.Round(y);
        rect["w"] = (int)Math.Round(w);
        rect["h"] = (int)Math.Round(h);
        return rect;
    }

    private static Dictionary<string, object> NormMap(
        double x,
        double y,
        double w,
        double h,
        int screenWidth,
        int screenHeight)
    {
        Dictionary<string, object> norm = new Dictionary<string, object>();
        norm["x"] = Clamp((int)Math.Round(x / screenWidth * 1000.0), 0, 1000);
        norm["y"] = Clamp((int)Math.Round(y / screenHeight * 1000.0), 0, 1000);
        norm["w"] = Clamp((int)Math.Round(w / screenWidth * 1000.0), 0, 1000);
        norm["h"] = Clamp((int)Math.Round(h / screenHeight * 1000.0), 0, 1000);
        return norm;
    }

    private static string WindowTitle(IntPtr hwnd)
    {
        try
        {
            StringBuilder builder = new StringBuilder(512);
            int length = GetWindowText(hwnd, builder, builder.Capacity);
            if (length > 0) return builder.ToString().Trim();
        }
        catch (Exception)
        {
        }
        return "";
    }

    private static string GetString(Dictionary<string, object> req, string key)
    {
        object value;
        if (!req.TryGetValue(key, out value) || value == null) return null;
        string text = value as string;
        if (text != null) return text;
        return Convert.ToString(value, CultureInfo.InvariantCulture);
    }

    private static int GetInt(Dictionary<string, object> req, string key, int fallback)
    {
        object value;
        if (!req.TryGetValue(key, out value) || value == null) return fallback;
        try
        {
            if (value is int) return (int)value;
            if (value is long) return (int)(long)value;
            if (value is decimal) return (int)(decimal)value;
            if (value is double) return (int)(double)value;
            int parsed;
            if (int.TryParse(Convert.ToString(value, CultureInfo.InvariantCulture), NumberStyles.Integer, CultureInfo.InvariantCulture, out parsed))
                return parsed;
        }
        catch (Exception)
        {
        }
        return fallback;
    }

    private static long ParseHwnd(string value)
    {
        if (string.IsNullOrEmpty(value)) return 0;
        string text = value.Trim();
        long parsed;
        if (text.StartsWith("0x", StringComparison.OrdinalIgnoreCase))
        {
            if (long.TryParse(text.Substring(2), NumberStyles.HexNumber, CultureInfo.InvariantCulture, out parsed))
                return parsed;
            return 0;
        }
        if (long.TryParse(text, NumberStyles.Integer, CultureInfo.InvariantCulture, out parsed))
            return parsed;
        return 0;
    }

    private static int Clamp(int value, int min, int max)
    {
        if (value < min) return min;
        if (value > max) return max;
        return value;
    }

    private static string Truncate(string value, int max)
    {
        if (value == null) return "";
        if (value.Length <= max) return value;
        return value.Substring(0, max);
    }
}
