// reMona — bilgisayar kullanımı (masaüstü denetimi): ekran, fare, klavye,
// pencereler, pano ve uygulama başlatma.
//
// Neden ayrı modül ve neden böyle: Electron'da fare/klavyeyi BAŞKA bir
// pencerenin içine göndermenin yerleşik yolu YOKTUR (uiohook/robotjs gibi yerel
// eklentiler derlenip paketlenmeli; kurulum ve sürüm riski taşır). Windows'ta
// bunun desteklenen yolu USER32 `SendInput`'tır. Bunu Node'dan doğrudan
// çağıramayız; onun yerine TEK, uzun ömürlü bir PowerShell yardımcı süreci
// tutarız: önyüklemeyi bir kez yapar (Add-Type + DPI uyumu), sonra stdin'den
// satır satır JSON komut alır ve stdout'a JSON yanıt yazar. Böylece her eylem
// ~50 ms sürer (yeni süreç ~700 ms + Add-Type derlemesi 1-3 sn tutardu).
//
// KOORDİNAT SÖZLEŞMESİ (tek ve değişmez): **fiziksel ekran pikseli**, sanal
// masaüstü uzayında; (0,0) birincil ekranın sol üstü değil, SANAL ekranın sol
// üstüdür (ikincil ekran sola/yukarıdaysa negatif değer çıkar). `screen_info`
// bu uzayın `x/y/width/height` değerini döndürür; `screenshot` bu uzayın bir
// dikdörtgenini, `mouse_*` de aynı uzayda çalışır. Bunu garanti eden şey
// `EnumDisplayMonitors` (DPI farkındalığından BAĞIMSIZ fiziksel piksel
// döndürür) + süreç başında `SetProcessDPIAware`.
//
// Modül saf Node'dur (Electron gerektirmez): `tools/computer-check.mjs` saf
// node ile gerçek masaüstünde sınar. Electron dışında (test) ekran yakalama
// yine de çalışır — yakalama da PowerShell GDI üzerinden yapılır.
'use strict';

const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const IS_WIN = process.platform === 'win32';
const HELPER_BOOT_TIMEOUT_MS = 30000; // Add-Type derlemesi ilk seferde yavaştır
const CALL_TIMEOUT_MS = 45000;
const MAX_TYPED_CHARS = 2000;
const MAX_CAPTURE_PIXELS = 24 * 1000 * 1000; // 24 MP (4K+ çoklu monitör için tavan)
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;     // modele giden tek görüntü için tavan
const PNG_JPEG_FALLBACK = 4 * 1024 * 1024;   // bundan büyük PNG JPEG'e çevrilir
const SENTINEL = '@@REMONA@@';

// ---------------------------------------------------------------------------
// PowerShell yardımcı betiği
// ---------------------------------------------------------------------------
//
// Betik `-EncodedCommand` ile verilir (UTF-16LE base64): kaçış sırası, kesme
// satırı ve derleme hatası riski ortadan kalkar. C# gövdesi `Add-Type` ile
// bir kez derlenir; sonraki komutlar yalnız P/Invoke çağırır.

const CS_SOURCE = String.raw`
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;

public static class RemonaDesk
{
    [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }
    [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }

    [StructLayout(LayoutKind.Sequential)]
    public struct MOUSEINPUT { public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }

    [StructLayout(LayoutKind.Sequential)]
    public struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }

    [StructLayout(LayoutKind.Explicit)]
    public struct INPUTUNION { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }

    [StructLayout(LayoutKind.Sequential)]
    public struct INPUT { public uint type; public INPUTUNION u; }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    public struct MONITORINFOEX
    {
        public int cbSize;
        public RECT rcMonitor;
        public RECT rcWork;
        public uint dwFlags;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string szDevice;
    }

    public delegate bool MonitorProc(IntPtr hMon, IntPtr hdc, ref RECT rc, IntPtr data);
    public delegate bool WindowProc(IntPtr hWnd, IntPtr lParam);

    [DllImport("user32.dll", SetLastError = true)] public static extern uint SendInput(uint n, INPUT[] p, int cbSize);
    [DllImport("user32.dll", SetLastError = true)] public static extern bool SetCursorPos(int X, int Y);
    [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT lpPoint);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowTextLengthW(IntPtr hWnd);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowTextW(IntPtr hWnd, StringBuilder s, int n);
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool EnumWindows(WindowProc cb, IntPtr lParam);
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
    [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
    // Per-Monitor-V2 (Win10 1703+). Eski sistemlerde giriş noktası yoktur;
    // bu yüzden çağrı try/catch içinde ve başarısızsa sistem-farkında yola düşülür.
    [DllImport("user32.dll", SetLastError = true)] public static extern bool SetProcessDpiAwarenessContext(IntPtr ctx);
    [DllImport("shcore.dll")] public static extern int GetDpiForMonitor(IntPtr hmon, int type, out uint dpiX, out uint dpiY);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern uint MapVirtualKeyW(uint code, uint type);
    [DllImport("user32.dll")] public static extern bool EnumDisplayMonitors(IntPtr hdc, IntPtr clip, MonitorProc cb, IntPtr data);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern bool GetMonitorInfoW(IntPtr hMon, ref MONITORINFOEX mi);


    const uint INPUT_MOUSE = 0, INPUT_KEYBOARD = 1;
    const uint MDOWN = 0x0002, MUP = 0x0004;
    const uint RIGHTDOWN = 0x0008, RIGHTUP = 0x0010;
    const uint MIDDLEDOWN = 0x0020, MIDDLEUP = 0x0040;
    const uint WHEEL = 0x0800, HWHEEL = 0x1000;
    const uint KEYUP = 0x0002, UNICODE = 0x0004;
    const int SW_MINIMIZE = 6, SW_MAXIMIZE = 3, SW_RESTORE = 9;

    static void Key(ushort vk, bool up) { Key(vk, 0, up); }

    static void Key(ushort vk, ushort scan, bool up)
    {
        INPUT i = new INPUT();
        i.type = INPUT_KEYBOARD;
        i.u.ki.wVk = vk;
        i.u.ki.wScan = scan;
        // vk==0 is the Unicode path (TypeText): wScan carries the UTF-16 code
        // unit and KEYEVENTF_UNICODE MUST be set, or Windows sees a key with no
        // virtual key and drops the input. Normal keys never set UNICODE.
        uint flags = 0;
        if (vk == 0) flags |= UNICODE;
        if (up) flags |= KEYUP;
        i.u.ki.dwFlags = flags;
        SendInput(1, new INPUT[] { i }, Marshal.SizeOf(typeof(INPUT)));
    }

    static void Mouse(uint flags, int data)
    {
        INPUT i = new INPUT();
        i.type = INPUT_MOUSE;
        i.u.mi.dwFlags = flags;
        i.u.mi.mouseData = (uint)data;
        i.u.mi.dx = 0;
        i.u.mi.dy = 0;
        SendInput(1, new INPUT[] { i }, Marshal.SizeOf(typeof(INPUT)));
    }

    // Per-Monitor-V2: karisik olcekli monitorlerde SendInput/CopyFromScreen
    // koordinatlari fiziksel piksel uzayinda kalir. Giris noktasi yoksa
    // (Win7/8) sistem-farkinda yola dusulur; davranis eskisiyle ayni kalir.
    public static void Boot()
    {
        bool ok = false;
        try { ok = SetProcessDpiAwarenessContext(new IntPtr(-4)); } catch { }
        if (ok) return;
        try { SetProcessDPIAware(); } catch { }
    }

    // Sanal masaüstü + monitör listesi. EnumDisplayMonitors DPI farkındalığından
    // BAĞIMSIZ fiziksel piksel döndürür: SetCursorPos ile aynı uzaydır.
    public static string Screens()
    {
        List<string> outp = new List<string>();
        int vx = int.MaxValue, vy = int.MaxValue, vx2 = int.MinValue, vy2 = int.MinValue;
        MonitorProc cb = delegate(IntPtr hMon, IntPtr hdc, ref RECT rc, IntPtr data)
        {
            MONITORINFOEX mi = new MONITORINFOEX();
            mi.cbSize = Marshal.SizeOf(typeof(MONITORINFOEX));
            if (GetMonitorInfoW(hMon, ref mi))
            {
                bool primary = (mi.dwFlags & 1) != 0;
                // Monitor basina DPI: karisik olcekli kurulumda hangi ekranin
                // kac kat oldugunu ajana soyler. Koordinat YINE fiziksel piksel;
                // bu yalniz bilgidir (olcek donusumu yapilmaz).
                uint dpiX = 96, dpiY = 96;
                try { GetDpiForMonitor(hMon, 0, out dpiX, out dpiY); } catch { }
                string scaleTxt = ((double)dpiX / 96.0).ToString("0.##", System.Globalization.CultureInfo.InvariantCulture);
                // Aygıt adı ters eğik çizgiyle başlar (\\DISPLAY1 gibi);
                // JSON'da ters eğik çizgi İKİ kez kaçırılmalıdır.
                string nm = (mi.szDevice == null ? "" : mi.szDevice).Replace("\\", "\\\\").Replace("\"", "\\\"");
                outp.Add("{\"name\":\"" + nm + "\",\"x\":" + mi.rcMonitor.Left + ",\"y\":" + mi.rcMonitor.Top
                    + ",\"width\":" + (mi.rcMonitor.Right - mi.rcMonitor.Left) + ",\"height\":" + (mi.rcMonitor.Bottom - mi.rcMonitor.Top)
                    + ",\"primary\":" + (primary ? "true" : "false")
                    + ",\"dpi\":" + dpiX + ",\"scale\":" + scaleTxt + "}");
                if (mi.rcMonitor.Left < vx) vx = mi.rcMonitor.Left;
                if (mi.rcMonitor.Top < vy) vy = mi.rcMonitor.Top;
                if (mi.rcMonitor.Right > vx2) vx2 = mi.rcMonitor.Right;
                if (mi.rcMonitor.Bottom > vy2) vy2 = mi.rcMonitor.Bottom;
            }
            return true;
        };
        EnumDisplayMonitors(IntPtr.Zero, IntPtr.Zero, cb, IntPtr.Zero);
        if (vx > vx2) { vx = 0; vy = 0; vx2 = 0; vy2 = 0; }
        string head = "{\"x\":" + vx + ",\"y\":" + vy + ",\"width\":" + (vx2 - vx) + ",\"height\":" + (vy2 - vy) + ",\"monitors\":[";
        return head + string.Join(",", outp.ToArray()) + "]}";
    }

    public static string Cursor()
    {
        POINT p;
        GetCursorPos(out p);
        return p.X + "," + p.Y;
    }

    public static string ForegroundTitle()
    {
        IntPtr h = GetForegroundWindow();
        if (h == IntPtr.Zero) return "";
        int n = GetWindowTextLengthW(h);
        StringBuilder sb = new StringBuilder(n + 2);
        GetWindowTextW(h, sb, sb.Capacity);
        return sb.ToString();
    }

    public static void MoveTo(int x, int y) { SetCursorPos(x, y); }

    public static void Click(int x, int y, string button, int clicks)
    {
        if (x >= 0 || y >= 0) SetCursorPos(x, y);
        uint down = MDOWN, up = MUP;
        if (button == "right") { down = RIGHTDOWN; up = RIGHTUP; }
        else if (button == "middle") { down = MIDDLEDOWN; up = MIDDLEUP; }
        for (int i = 0; i < clicks; i++)
        {
            Mouse(down, 0);
            System.Threading.Thread.Sleep(24);
            Mouse(up, 0);
            if (i < clicks - 1) System.Threading.Thread.Sleep(50);
        }
    }

    public static void Drag(int x1, int y1, int x2, int y2, string button, int steps)
    {
        uint down = MDOWN, up = MUP;
        if (button == "right") { down = RIGHTDOWN; up = RIGHTUP; }
        else if (button == "middle") { down = MIDDLEDOWN; up = MIDDLEUP; }
        SetCursorPos(x1, y1);
        System.Threading.Thread.Sleep(30);
        Mouse(down, 0);
        System.Threading.Thread.Sleep(60);
        for (int i = 1; i <= steps; i++)
        {
            SetCursorPos(x1 + (x2 - x1) * i / steps, y1 + (y2 - y1) * i / steps);
            System.Threading.Thread.Sleep(16);
        }
        System.Threading.Thread.Sleep(40);
        Mouse(up, 0);
    }

    public static void Scroll(int x, int y, int dx, int dy)
    {
        if (x >= 0 || y >= 0) SetCursorPos(x, y);
        if (dy != 0) Mouse(WHEEL, -dy * 120);
        if (dx != 0) Mouse(HWHEEL, dx * 120);
    }

    // Unicode yazım: KEYEVENTF_UNICODE, tuş takımı düzeninden BAĞIMSIZ. Türkçe
    // karakterler ve emoji doğru girer. Surrogate çiftleri UTF-16 kod birimi
    // olarak tek tek gönderilir (Windows bunu birleştirir).
    public static void TypeText(string text)
    {
        foreach (char c in text)
        {
            Key(0, (ushort)c, false);
            System.Threading.Thread.Sleep(1);
            Key(0, (ushort)c, true);
            System.Threading.Thread.Sleep(1);
        }
    }

    public static void PressKey(int vk, int presses)
    {
        ushort scan = (ushort)MapVirtualKeyW((uint)vk, 0);
        for (int i = 0; i < presses; i++)
        {
            Key((ushort)vk, scan, false);
            System.Threading.Thread.Sleep(15);
            Key((ushort)vk, scan, true);
            if (i < presses - 1) System.Threading.Thread.Sleep(40);
        }
    }

    public static void Hotkey(int[] vks)
    {
        foreach (int vk in vks) { Key((ushort)vk, false); System.Threading.Thread.Sleep(12); }
        for (int i = vks.Length - 1; i >= 0; i--) { Key((ushort)vks[i], true); System.Threading.Thread.Sleep(12); }
    }

    // HoldKeys - hold_seconds semantigi: tuslari birlikte basili tut,
    // sure dolunca birak. Hotkey'den farki, arada yeniden basim yok.
    public static void HoldKeys(int[] vks, int ms)
    {
        foreach (int vk in vks) { Key((ushort)vk, false); System.Threading.Thread.Sleep(12); }
        System.Threading.Thread.Sleep(Math.Max(0, Math.Min(60000, ms)));
        for (int i = vks.Length - 1; i >= 0; i--) { Key((ushort)vks[i], true); System.Threading.Thread.Sleep(12); }
    }

    // KeyDown/KeyUp - modifier'lı tıklama için: Ctrl basılı tut, tıkla, bırak.
    public static void KeyDown(int vk) { Key((ushort)vk, false); }
    public static void KeyUp(int vk) { Key((ushort)vk, true); }

    public static string Windows()
    {
        List<string> outp = new List<string>();
        WindowProc cb = delegate(IntPtr h, IntPtr l)
        {
            if (!IsWindowVisible(h)) return true;
            int n = GetWindowTextLengthW(h);
            if (n <= 0) return true;
            StringBuilder sb = new StringBuilder(n + 2);
            GetWindowTextW(h, sb, sb.Capacity);
            uint pid;
            GetWindowThreadProcessId(h, out pid);
            string t = sb.ToString().Replace("\\", "\\\\").Replace("\"", "\\\"").Replace("\r", " ").Replace("\n", " ");
            outp.Add("{\"handle\":" + h.ToInt64() + ",\"pid\":" + pid + ",\"title\":\"" + t + "\"}");
            return true;
        };
        EnumWindows(cb, IntPtr.Zero);
        return "[" + string.Join(",", outp.ToArray()) + "]";
    }

    // Pencere bulma: başlık TAM eşleşme önce, sonra büyük/küçük harf duyarsız
    // ALT DİZİ. Bulunamazsa boş döner (caller hata üretir).
    public static long FindWindow(long handle, string title)
    {
        if (handle > 0) return handle;
        if (string.IsNullOrEmpty(title)) return 0;
        long found = 0;
        int mode = 0;
        WindowProc cb = delegate(IntPtr h, IntPtr l)
        {
            if (!IsWindowVisible(h)) return true;
            int n = GetWindowTextLengthW(h);
            if (n <= 0) return true;
            StringBuilder sb = new StringBuilder(n + 2);
            GetWindowTextW(h, sb, sb.Capacity);
            string t = sb.ToString();
            if (mode == 0)
            {
                if (string.Equals(t, title, StringComparison.OrdinalIgnoreCase)) { found = h.ToInt64(); return false; }
            }
            else if (t.IndexOf(title, StringComparison.OrdinalIgnoreCase) >= 0) { found = h.ToInt64(); return false; }
            return true;
        };
        EnumWindows(cb, IntPtr.Zero);
        if (found > 0) return found;
        mode = 1;
        EnumWindows(cb, IntPtr.Zero);
        return found;
    }

    public static string WindowOp(string action, long handle)
    {
        IntPtr h = new IntPtr(handle);
        if (h == IntPtr.Zero) return "0";
        if (action == "focus") { ShowWindow(h, SW_RESTORE); SetForegroundWindow(h); }
        else if (action == "minimize") { ShowWindow(h, SW_MINIMIZE); }
        else if (action == "maximize") { ShowWindow(h, SW_MAXIMIZE); }
        else if (action == "restore") { ShowWindow(h, SW_RESTORE); }
        else if (action == "close") { PostMessage(h, 0x0010, IntPtr.Zero, IntPtr.Zero); }
        return "1";
    }

    [DllImport("user32.dll")] static extern bool PostMessageW(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);
    static bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l) { return PostMessageW(h, m, w, l); }
}
`;

const UIA_SOURCE = String.raw`
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Text;
using System.Windows.Automation;
using System.Windows.Automation.Text;

// RemonaUia - Windows UI Automation agacini okuyup modele "ekranda ne var"
// sorusunu KESIN kutularla cevaplar. Tespit modeli yok: kutu, ad, rol ve
// odaklanabilirlik zaten isletim sisteminin gercek verisidir.
//
// PERFORMANS (olculdu, 111 dugumluk Dosya Gezgini agaci):
//   GetSupportedPatterns() ile  : 8248 ms (ilk cagri), 364 ms (sicak)
//   desen sorgulamadan          :  229 ms (ilk cagri), 118 ms (sicak)
// Bu yuzden burada DESEN SORGULANMAZ. "Etkilesimli" filtresi ControlType +
// IsKeyboardFocusable ile yapilir; bu ikisi ucuz ve tamamen yereldir.
public static class RemonaUia
{
    [System.Runtime.InteropServices.DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();

    static string Esc(string s)
    {
        if (s == null) return "";
        return s.Replace("\\", "\\\\").Replace("\"", "\\\"").Replace("\r", " ").Replace("\n", " ");
    }

    static bool InteractiveRole(string role)
    {
        switch (role)
        {
            case "Button": case "Edit": case "CheckBox": case "RadioButton": case "ComboBox":
            case "ListItem": case "MenuItem": case "TabItem": case "TreeItem": case "Hyperlink":
            case "SplitButton": case "Slider": case "Spinner": case "Document":
                return true;
        }
        return false;
    }

    static AutomationElement TopLevelOf(AutomationElement e)
    {
        if (e == null) return null;
        AutomationElement cur = e;
        for (int i = 0; i < 40 && cur != null; i++)
        {
            AutomationElement parent = null;
            try { parent = TreeWalker.ControlViewWalker.GetParent(cur); } catch { }
            if (parent == null) break;
            bool isRoot = false;
            try { isRoot = object.ReferenceEquals(parent, AutomationElement.RootElement); } catch { }
            if (isRoot) break;
            cur = parent;
        }
        return cur;
    }

    static AutomationElement FindByTitle(string title)
    {
        if (string.IsNullOrEmpty(title)) return null;
        AutomationElementCollection kids;
        try { kids = AutomationElement.RootElement.FindAll(TreeScope.Children, Condition.TrueCondition); }
        catch { return null; }
        AutomationElement exact = null;
        AutomationElement partial = null;
        foreach (AutomationElement e in kids)
        {
            try
            {
                AutomationElement.AutomationElementInformation c = e.Current;
                if (c.IsOffscreen || c.Name == null) continue;
                if (string.Equals(c.Name, title, StringComparison.OrdinalIgnoreCase)) { exact = e; break; }
                if (partial == null && c.Name.IndexOf(title, StringComparison.OrdinalIgnoreCase) >= 0) partial = e;
            }
            catch { }
        }
        return exact != null ? exact : partial;
    }

    static string SafeName(AutomationElement e)
    {
        try { return e.Current.Name == null ? "" : e.Current.Name; } catch { return ""; }
    }

    static string SafeRect(AutomationElement e)
    {
        try
        {
            System.Windows.Rect r = e.Current.BoundingRectangle;
            return "[" + (int)r.X + "," + (int)r.Y + "," + (int)Math.Max(0, (int)r.Width) + "," + (int)Math.Max(0, (int)r.Height) + "]";
        }
        catch { return "[0,0,0,0]"; }
    }

    public static string Walk(string scope, long handle, string title, int px, int py, bool interactiveOnly, int limit)
    {
        Stopwatch sw = Stopwatch.StartNew();
        AutomationElement root = null;
        string scopeName = string.IsNullOrEmpty(scope) ? "foreground" : scope;
        try
        {
            if (scopeName == "window")
            {
                if (handle > 0) { try { root = AutomationElement.FromHandle(new IntPtr(handle)); } catch { } }
                if (root == null) root = FindByTitle(title);
            }
            else if (scopeName == "point")
            {
                AutomationElement at = null;
                try { at = AutomationElement.FromPoint(new System.Windows.Point(px, py)); } catch { }
                root = TopLevelOf(at);
            }
            else if (scopeName == "all")
            {
                root = AutomationElement.RootElement;
            }
            else
            {
                IntPtr h = GetForegroundWindow();
                if (h != IntPtr.Zero) { try { root = AutomationElement.FromHandle(h); } catch { } }
                if (root == null)
                {
                    AutomationElement fg = null;
                    try { fg = AutomationElement.FocusedElement; } catch { }
                    root = TopLevelOf(fg);
                }
            }
        }
        catch (Exception e)
        {
            return "{\"ok\":false,\"error\":\"" + Esc(e.Message) + "\"}";
        }
        if (root == null) return "{\"ok\":false,\"error\":\"hedef pencere bulunamadi\"}";

        bool isRoot = false;
        try { isRoot = object.ReferenceEquals(root, AutomationElement.RootElement); } catch { }

        List<string> items = new List<string>();
        Queue<AutomationElement> q = new Queue<AutomationElement>();
        q.Enqueue(root);
        int visited = 0;
        int offscreen = 0;
        bool truncated = false;

        while (q.Count > 0)
        {
            if (items.Count >= limit) { truncated = true; break; }
            if (visited >= 4000) { truncated = true; break; }
            AutomationElement e = q.Dequeue();
            visited++;

            AutomationElementCollection kids = null;
            try { kids = e.FindAll(TreeScope.Children, Condition.TrueCondition); } catch { }
            if (kids != null) { foreach (AutomationElement k in kids) q.Enqueue(k); }

            if (isRoot) continue;

            try
            {
                AutomationElement.AutomationElementInformation c = e.Current;
                System.Windows.Rect r = c.BoundingRectangle;
                string role = c.ControlType.ProgrammaticName.Replace("ControlType.", "");
                bool off = c.IsOffscreen || r.Width <= 0 || r.Height <= 0;

                // Ekran disi ogeler SESSIZCE ATILMAZ: isaretlenir, sayilir.
                if (off)
                {
                    if (interactiveOnly) continue;
                    offscreen++;
                    if (offscreen > 12) continue;
                }
                else if (interactiveOnly && !(InteractiveRole(role) || c.IsKeyboardFocusable))
                {
                    continue;
                }

                string name = c.Name == null ? "" : c.Name;
                // Sifre alani adi maskelenir: bu cikti gunluge ve panele gider.
                if (c.IsPassword && name.Length > 0) name = "";

                items.Add("{\"name\":\"" + Esc(name) + "\""
                    + ",\"role\":\"" + Esc(role) + "\""
                    + ",\"id\":\"" + Esc(c.AutomationId) + "\""
                    + ",\"rect\":[" + (int)r.X + "," + (int)r.Y + "," + (int)Math.Max(0, (int)r.Width) + "," + (int)Math.Max(0, (int)r.Height) + "]"
                    + ",\"password\":" + (c.IsPassword ? "true" : "false")
                    + ",\"enabled\":" + (c.IsEnabled ? "true" : "false")
                    + ",\"focusable\":" + (c.IsKeyboardFocusable ? "true" : "false")
                    + ",\"offscreen\":" + (off ? "true" : "false") + "}");
            }
            catch { }
        }

        sw.Stop();
        return "{\"ok\":true,\"scope\":\"" + Esc(scopeName) + "\",\"visited\":" + visited
            + ",\"ms\":" + sw.ElapsedMilliseconds + ",\"truncated\":" + (truncated ? "true" : "false")
            + ",\"window\":{\"name\":\"" + Esc(SafeName(root)) + "\",\"rect\":" + SafeRect(root) + "}"
            + ",\"items\":[" + string.Join(",", items.ToArray()) + "]}";
    }

    // ── Erişilebilirlik katmanı ────────────────────────────────────────────
    // get_app_state/list_apps/list_windows yüzeyi TEK bir pencerede
    // öğe indeksleri üretir; sonraki eylemler bu indekslerle çalışır. UIA
    // öğeleri serileştirilemediği için indeks → AutomationElement tablosu bu
    // süreçte, pid|hwnd anahtarıyla tutulur. Yeni bir WalkEx o pencereyi
    // tazeler; bayat indeks "stale_state" ile reddedilir (tahmin yok).
    [System.Runtime.InteropServices.StructLayout(System.Runtime.InteropServices.LayoutKind.Sequential)]
    struct RECTZ { public int Left; public int Top; public int Right; public int Bottom; }

    delegate bool EnumProc(IntPtr hWnd, IntPtr lParam);
    [System.Runtime.InteropServices.DllImport("user32.dll")] static extern bool EnumWindows(EnumProc cb, IntPtr data);
    [System.Runtime.InteropServices.DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
    [System.Runtime.InteropServices.DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hWnd);
    [System.Runtime.InteropServices.DllImport("user32.dll")] static extern bool IsIconic(IntPtr hWnd);
    [System.Runtime.InteropServices.DllImport("user32.dll", CharSet = System.Runtime.InteropServices.CharSet.Unicode)]
    static extern int GetWindowTextW(IntPtr hWnd, StringBuilder s, int n);
    [System.Runtime.InteropServices.DllImport("user32.dll", CharSet = System.Runtime.InteropServices.CharSet.Unicode)]
    static extern int GetClassNameW(IntPtr hWnd, StringBuilder s, int n);
    [System.Runtime.InteropServices.DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr hWnd, out RECTZ r);
    [System.Runtime.InteropServices.DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr hWnd);
    [System.Runtime.InteropServices.DllImport("user32.dll")] static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
    [System.Runtime.InteropServices.DllImport("user32.dll")] static extern bool BringWindowToTop(IntPtr hWnd);
    [System.Runtime.InteropServices.DllImport("user32.dll")] static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);

    static Dictionary<string, List<AutomationElement>> uiaStores = new Dictionary<string, List<AutomationElement>>();
    static Dictionary<int, string> uiaProcName = new Dictionary<int, string>();
    static Dictionary<int, string> uiaProcPath = new Dictionary<int, string>();
    static Dictionary<int, string> uiaProcProduct = new Dictionary<int, string>();

    static string StoreKey(int pid, long handle) { return pid + "|" + handle; }

    static string ProcName(int pid)
    {
        string v;
        if (uiaProcName.TryGetValue(pid, out v)) return v;
        try { v = Process.GetProcessById(pid).ProcessName; } catch { v = ""; }
        uiaProcName[pid] = v;
        return v;
    }

    static string ProcPath(int pid)
    {
        string v;
        if (uiaProcPath.TryGetValue(pid, out v)) return v;
        try { v = Process.GetProcessById(pid).MainModule.FileName; } catch { v = ""; }
        uiaProcPath[pid] = v;
        return v;
    }

    // ProcProduct - Windows'un uygulama adı (Start menüsünde görünen ad).
    // Süreç adı "chrome"/"explorer" gibi genel kalır; FileDescription
    // "Google Chrome"/"Windows Explorer" verir. Bulunamazsa süreç adına düşer.
    static string ProcProduct(int pid)
    {
        string v;
        if (uiaProcProduct.TryGetValue(pid, out v)) return v;
        v = "";
        try
        {
            string p = ProcPath(pid);
            if (!string.IsNullOrEmpty(p))
            {
                System.Diagnostics.FileVersionInfo info = System.Diagnostics.FileVersionInfo.GetVersionInfo(p);
                if (info != null)
                {
                    if (!string.IsNullOrEmpty(info.FileDescription)) v = info.FileDescription;
                    else if (!string.IsNullOrEmpty(info.ProductName)) v = info.ProductName;
                }
            }
        }
        catch { }
        if (string.IsNullOrEmpty(v)) v = ProcName(pid);
        uiaProcProduct[pid] = v;
        return v;
    }

    static string WinTitle(IntPtr h)
    {
        StringBuilder sb = new StringBuilder(1024);
        try { GetWindowTextW(h, sb, 1024); } catch { }
        return sb.ToString();
    }

    // WindowsAll - list_apps/list_windows'un ham kaynağı: her üst düzey
    // pencere (pid, hwnd, başlık, sınıf, dikdörtgen, görünür/minimize/önplan).
    public static string WindowsAll()
    {
        List<string> rows = new List<string>();
        IntPtr fg = GetForegroundWindow();
        EnumProc cb = delegate(IntPtr h, IntPtr l)
        {
            uint pid = 0;
            GetWindowThreadProcessId(h, out pid);
            RECTZ r;
            if (!GetWindowRect(h, out r)) return true;
            int w = r.Right - r.Left;
            int ht = r.Bottom - r.Top;
            if (w <= 0 || ht <= 0) return true;
            string cls = "";
            StringBuilder cb2 = new StringBuilder(256);
            try { GetClassNameW(h, cb2, 256); cls = cb2.ToString(); } catch { }
            rows.Add("{\"handle\":" + h.ToInt64()
                + ",\"pid\":" + pid
                + ",\"title\":\"" + Esc(WinTitle(h)) + "\""
                + ",\"class\":\"" + Esc(cls) + "\""
                + ",\"rect\":[" + r.Left + "," + r.Top + "," + w + "," + ht + "]"
                + ",\"visible\":" + (IsWindowVisible(h) ? "true" : "false")
                + ",\"minimized\":" + (IsIconic(h) ? "true" : "false")
                + ",\"foreground\":" + (h == fg ? "true" : "false")
                + ",\"process\":\"" + Esc(ProcName((int)pid)) + "\""
                + ",\"product\":\"" + Esc(ProcProduct((int)pid)) + "\""
                + ",\"path\":\"" + Esc(ProcPath((int)pid)) + "\"}");
            return true;
        };
        EnumWindows(cb, IntPtr.Zero);
        return "[" + string.Join(",", rows.ToArray()) + "]";
    }

    static AutomationElement RootFor(int pid, long handle)
    {
        if (handle > 0) { try { return AutomationElement.FromHandle(new IntPtr(handle)); } catch { } }
        IntPtr found = IntPtr.Zero;
        EnumProc cb = delegate(IntPtr h, IntPtr l)
        {
            uint p = 0;
            GetWindowThreadProcessId(h, out p);
            if ((int)p != pid || !IsWindowVisible(h)) return true;
            if (IsIconic(h)) return true;
            if (WinTitle(h).Length == 0) return true;
            found = h;
            return false;
        };
        EnumWindows(cb, IntPtr.Zero);
        if (found == IntPtr.Zero) return null;
        try { return AutomationElement.FromHandle(found); } catch { return null; }
    }

    public static string ForegroundPid()
    {
        IntPtr h = GetForegroundWindow();
        uint pid = 0;
        if (h != IntPtr.Zero) GetWindowThreadProcessId(h, out pid);
        return pid.ToString();
    }

    public static string FocusWindow(long handle)
    {
        IntPtr h = new IntPtr(handle);
        if (h == IntPtr.Zero || !IsWindowVisible(h)) return "0";
        try
        {
            // Windows ön plan kilidi: arka plandaki bir süreç SetForegroundWindow
            // çağırınca istek sessizce yok sayılabilir. Kısa bir Alt dokunuşu
            // "son giriş" sahipliğini bu sürece verir; sonra geri yükle + öne
            // getir + doğrula. Alt tap'ı kullanıcıya görünmez bir yan etkidir.
            keybd_event(0x12, 0, 0, UIntPtr.Zero);
            System.Threading.Thread.Sleep(25);
            keybd_event(0x12, 0, 2, UIntPtr.Zero);
            System.Threading.Thread.Sleep(25);
            ShowWindow(h, 9);
            BringWindowToTop(h);
            SetForegroundWindow(h);
        }
        catch { }
        System.Threading.Thread.Sleep(80);
        IntPtr fg = GetForegroundWindow();
        return fg == h ? "1" : "0";
    }

    static string ActionsForRole(string role)
    {
        // Desen sorgusu YÜRÜYÜŞTE YAPILMAZ (ölçülen 36× yavaşlık; bkz. Walk
        // yorumu). Rol tabanlı bu liste yalnızca modelin hangi eylemin
        // anlamlı olduğunu görmesi içindir; gerçek desen denemesi Act'ta
        // yapılır ve yoksa ACTION_UNAVAILABLE ile fail-closed döner.
        switch (role)
        {
            case "Button": case "Hyperlink": case "SplitButton":
                return "[\"Invoke\"]";
            case "CheckBox":
                return "[\"Toggle\"]";
            case "RadioButton": case "ListItem": case "TabItem": case "TreeItem":
                return "[\"Select\"]";
            case "MenuItem":
                return "[\"Invoke\",\"ExpandCollapse\"]";
            case "ComboBox":
                return "[\"ExpandCollapse\",\"Value\"]";
            case "Edit": case "Document": case "Spinner": case "Slider":
                return "[\"Value\",\"Text\"]";
            case "Tree":
                return "[\"ExpandCollapse\"]";
        }
        return "[]";
    }

    static bool SameElement(AutomationElement a, AutomationElement b)
    {
        if (a == null || b == null) return false;
        try
        {
            int[] x = a.GetRuntimeId();
            int[] y = b.GetRuntimeId();
            if (x == null || y == null || x.Length != y.Length) return false;
            for (int i = 0; i < x.Length; i++) if (x[i] != y[i]) return false;
            return true;
        }
        catch { return false; }
    }

    // WalkEx - get_app_state. Walk'ın aksine her öğe için deger ve (istenirse)
    // rol tabanlı eylem ipuçlarını dondurur; indeksleri bu pencerenin deposuna
    // yazar.
    public static string WalkEx(int pid, long handle, bool interactiveOnly, int limit, bool withActions)
    {
        Stopwatch sw = Stopwatch.StartNew();
        AutomationElement root = RootFor(pid, handle);
        if (root == null) return "{\"ok\":false,\"error\":\"uygulama penceresi bulunamadi\"}";
        long winHandle = handle;
        int winPid = pid;
        try { winHandle = new IntPtr(root.Current.NativeWindowHandle).ToInt64(); } catch { }
        try { if (winPid <= 0) winPid = root.Current.ProcessId; } catch { }

        List<AutomationElement> store = new List<AutomationElement>();
        List<string> items = new List<string>();
        Queue<KeyValuePair<AutomationElement, int>> q = new Queue<KeyValuePair<AutomationElement, int>>();
        q.Enqueue(new KeyValuePair<AutomationElement, int>(root, 0));
        int visited = 0;
        bool truncated = false;
        AutomationElement focusedEl = null;
        try { focusedEl = AutomationElement.FocusedElement; } catch { }

        while (q.Count > 0)
        {
            if (items.Count >= limit) { truncated = true; break; }
            if (visited >= 8000) { truncated = true; break; }
            KeyValuePair<AutomationElement, int> pair = q.Dequeue();
            AutomationElement e = pair.Key;
            int depth = pair.Value;
            visited++;

            AutomationElementCollection kids = null;
            try { kids = e.FindAll(TreeScope.Children, Condition.TrueCondition); } catch { }
            if (kids != null) { foreach (AutomationElement k in kids) q.Enqueue(new KeyValuePair<AutomationElement, int>(k, depth + 1)); }

            try
            {
                AutomationElement.AutomationElementInformation c = e.Current;
                System.Windows.Rect r = c.BoundingRectangle;
                string role = c.ControlType.ProgrammaticName.Replace("ControlType.", "");
                bool off = c.IsOffscreen || r.Width <= 0 || r.Height <= 0;

                // Ekran dışı öğeler sessizce atılmaz: işaretlenir. Etkileşimli
                // filtrede yalnız görünür ve etkileşimli olanlar listelenir.
                if (off && interactiveOnly && depth > 0) continue;
                if (interactiveOnly && depth > 0 && !(InteractiveRole(role) || c.IsKeyboardFocusable)) continue;

                string name = c.Name == null ? "" : c.Name;
                if (c.IsPassword && name.Length > 0) name = "";
                string val = "";
                try
                {
                    object vp;
                    if (e.TryGetCurrentPattern(ValuePattern.Pattern, out vp))
                        val = ((ValuePattern)vp).Current.Value == null ? "" : ((ValuePattern)vp).Current.Value;
                }
                catch { }
                if (c.IsPassword && val.Length > 0) val = "";

                string acts = withActions ? ActionsForRole(role) : "[]";

                int idx = store.Count + 1;
                store.Add(e);
                items.Add("{\"index\":" + idx
                    + ",\"depth\":" + depth
                    + ",\"name\":\"" + Esc(name) + "\""
                    + ",\"role\":\"" + Esc(role) + "\""
                    + ",\"id\":\"" + Esc(c.AutomationId) + "\""
                    + ",\"value\":\"" + Esc(val) + "\""
                    + ",\"rect\":[" + (int)r.X + "," + (int)r.Y + "," + (int)Math.Max(0, (int)r.Width) + "," + (int)Math.Max(0, (int)r.Height) + "]"
                    + ",\"password\":" + (c.IsPassword ? "true" : "false")
                    + ",\"enabled\":" + (c.IsEnabled ? "true" : "false")
                    + ",\"focusable\":" + (c.IsKeyboardFocusable ? "true" : "false")
                    + ",\"focused\":" + (SameElement(e, focusedEl) ? "true" : "false")
                    + ",\"offscreen\":" + (off ? "true" : "false")
                    + ",\"actions\":" + acts + "}");
            }
            catch { }
        }

        uiaStores[StoreKey(winPid, winHandle)] = store;
        // İstenen handle, UIA kökünün NativeWindowHandle'ından farklı olabilir
        // (UWP/child host). Eylemler JS'teki list_windows handle'ıyla geldiği
        // için aynı depoyu o anahtar altına da yaz.
        if (handle > 0 && handle != winHandle) uiaStores[StoreKey(winPid, handle)] = store;
        sw.Stop();
        return "{\"ok\":true,\"pid\":" + winPid + ",\"handle\":" + winHandle
            + ",\"ms\":" + sw.ElapsedMilliseconds + ",\"truncated\":" + (truncated ? "true" : "false")
            + ",\"window\":{\"name\":\"" + Esc(SafeName(root)) + "\",\"rect\":" + SafeRect(root) + "}"
            + ",\"items\":[" + string.Join(",", items.ToArray()) + "]}";
    }

    static TextPatternRange ZeroRange(TextPattern tp)
    {
        TextPatternRange whole = tp.DocumentRange;
        TextPatternRange r = whole.Clone();
        r.MoveEndpointByRange(TextPatternRangeEndpoint.End, whole, TextPatternRangeEndpoint.Start);
        return r;
    }

    // Act - indeksle gelen arayüz eylemi. Donus her zaman JSON; hatalar
    // "kod: aciklama" onekiyle firlatilir (JS bunu standart hata koduna cevirir).
    public static string Act(int pid, long handle, int index, string op, string value, int start, int length, string action, string direction, int amount)
    {
        List<AutomationElement> store;
        if (!uiaStores.TryGetValue(StoreKey(pid, handle), out store))
            throw new Exception("stale_state: bu pencere icin once get_app_state calistirilmali");
        if (index < 1 || index > store.Count)
            throw new Exception("element_unavailable: indeks " + index + " (1.." + store.Count + ")");
        AutomationElement e = store[index - 1];
        string o = (op == null ? "" : op.Trim().ToLowerInvariant());

        try
        {
            if (o == "rect")
            {
                System.Windows.Rect r = e.Current.BoundingRectangle;
                return "{\"x\":" + (int)r.X + ",\"y\":" + (int)r.Y + ",\"width\":" + (int)Math.Max(0, (int)r.Width) + ",\"height\":" + (int)Math.Max(0, (int)r.Height) + "}";
            }
            if (o == "value")
            {
                string v = "";
                object vp;
                if (e.TryGetCurrentPattern(ValuePattern.Pattern, out vp))
                    v = ((ValuePattern)vp).Current.Value == null ? "" : ((ValuePattern)vp).Current.Value;
                return "{\"value\":\"" + Esc(v) + "\"}";
            }
            // AccessibilityState.selected_text: odaklı öğenin
            // TextPattern seçimi. Desen yoksa boş metin döner — çağıran bunu
            // "seçim yok" olarak okur, hata saymaz.
            if (o == "selection")
            {
                object tps;
                if (!e.TryGetCurrentPattern(TextPattern.Pattern, out tps))
                    return "{\"text\":\"\"}";
                TextPattern selPattern = (TextPattern)tps;
                StringBuilder sel = new StringBuilder();
                try
                {
                    TextPatternRange[] ranges = selPattern.GetSelection();
                    if (ranges != null)
                    {
                        foreach (TextPatternRange rr in ranges)
                        {
                            try { sel.Append(rr.GetText(4000)); } catch { }
                        }
                    }
                }
                catch { }
                return "{\"text\":\"" + Esc(sel.ToString()) + "\"}";
            }
            if (o == "focus") { e.SetFocus(); return "{\"ok\":true}"; }
            if (o == "set_value")
            {
                object vp;
                if (!e.TryGetCurrentPattern(ValuePattern.Pattern, out vp))
                    throw new Exception("not_settable: ogede Value deseni yok");
                if (((ValuePattern)vp).Current.IsReadOnly)
                    throw new Exception("not_settable: oge salt okunur");
                ((ValuePattern)vp).SetValue(value == null ? "" : value);
                return "{\"ok\":true}";
            }
            if (o == "select_text")
            {
                object tp;
                if (!e.TryGetCurrentPattern(TextPattern.Pattern, out tp))
                    throw new Exception("not_selectable: ogede Text deseni yok");
                TextPattern pattern = (TextPattern)tp;
                TextPatternRange r = ZeroRange(pattern);
                int a = Math.Max(0, start);
                int n = Math.Max(0, length);
                if (a + n > 0)
                {
                    r.MoveEndpointByUnit(TextPatternRangeEndpoint.End, TextUnit.Character, a + n);
                    r.MoveEndpointByUnit(TextPatternRangeEndpoint.Start, TextUnit.Character, a);
                }
                r.Select();
                return "{\"ok\":true}";
            }
            if (o == "perform")
            {
                string a = (action == null ? "" : action.Trim().ToLowerInvariant()).Replace(" ", "").Replace("_", "").Replace("-", "");
                object p;
                if (a == "invoke" || a == "press" || a == "click")
                {
                    if (!e.TryGetCurrentPattern(InvokePattern.Pattern, out p)) throw new Exception("action_unavailable: Invoke");
                    ((InvokePattern)p).Invoke();
                    return "{\"ok\":true}";
                }
                if (a == "toggle")
                {
                    if (!e.TryGetCurrentPattern(TogglePattern.Pattern, out p)) throw new Exception("action_unavailable: Toggle");
                    ((TogglePattern)p).Toggle();
                    return "{\"ok\":true}";
                }
                if (a == "select" || a == "selectitem")
                {
                    if (!e.TryGetCurrentPattern(SelectionItemPattern.Pattern, out p)) throw new Exception("action_unavailable: Select");
                    ((SelectionItemPattern)p).Select();
                    return "{\"ok\":true}";
                }
                if (a == "expand" || a == "showmenu" || a == "open")
                {
                    if (!e.TryGetCurrentPattern(ExpandCollapsePattern.Pattern, out p)) throw new Exception("action_unavailable: Expand");
                    ((ExpandCollapsePattern)p).Expand();
                    return "{\"ok\":true}";
                }
                if (a == "collapse" || a == "close")
                {
                    if (!e.TryGetCurrentPattern(ExpandCollapsePattern.Pattern, out p)) throw new Exception("action_unavailable: Collapse");
                    ((ExpandCollapsePattern)p).Collapse();
                    return "{\"ok\":true}";
                }
                if (a == "focus" || a == "setfocus") { e.SetFocus(); return "{\"ok\":true}"; }
                if (a == "scrollintoview")
                {
                    if (!e.TryGetCurrentPattern(ScrollItemPattern.Pattern, out p)) throw new Exception("action_unavailable: ScrollIntoView");
                    ((ScrollItemPattern)p).ScrollIntoView();
                    return "{\"ok\":true}";
                }
                throw new Exception("action_unavailable: " + action);
            }
            if (o == "scroll")
            {
                object p;
                if (!e.TryGetCurrentPattern(ScrollPattern.Pattern, out p)) return "{\"ok\":false,\"fallback\":true}";
                ScrollPattern sp = (ScrollPattern)p;
                int times = Math.Max(1, Math.Min(100, amount));
                for (int i = 0; i < times; i++)
                {
                    if (direction == "up") sp.Scroll(ScrollAmount.NoAmount, ScrollAmount.LargeDecrement);
                    else if (direction == "down") sp.Scroll(ScrollAmount.NoAmount, ScrollAmount.LargeIncrement);
                    else if (direction == "left") sp.Scroll(ScrollAmount.LargeDecrement, ScrollAmount.NoAmount);
                    else if (direction == "right") sp.Scroll(ScrollAmount.LargeIncrement, ScrollAmount.NoAmount);
                    else throw new Exception("internal: gecersiz yon " + direction);
                }
                return "{\"ok\":true}";
            }
            throw new Exception("internal: bilinmeyen op " + op);
        }
        catch (Exception ex)
        {
            string m = ex.Message == null ? "" : ex.Message;
            if (m.StartsWith("not_", StringComparison.Ordinal) || m.StartsWith("action_", StringComparison.Ordinal)
                || m.StartsWith("element_", StringComparison.Ordinal) || m.StartsWith("stale_", StringComparison.Ordinal)
                || m.StartsWith("internal:", StringComparison.Ordinal))
                throw;
            throw new Exception("element_unavailable: " + m);
        }
    }
}
`;

const VISION_SOURCE = String.raw`
using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Text;

// RemonaVision - kare uzerinde iki is:
//   1) DEGISIM IMZASI (Sig): 16x16 blok parlakligi + 64 bit dHash. "Ekran
//      degisti mi" sorusunu cevaplamak icin; kare modele GONDERILMEZ.
//   2) Numarali kutu cizimi (GrabMark): Set-of-Mark, tespit modeli YOK.
//      Kutular UIA'dan gelir, sadece cizilir.
public static class RemonaVision
{
    static Bitmap Grab(int x, int y, int w, int h)
    {
        Bitmap bmp = new Bitmap(w, h, PixelFormat.Format32bppArgb);
        Graphics g = Graphics.FromImage(bmp);
        try { g.CopyFromScreen(x, y, 0, 0, new Size(w, h), CopyPixelOperation.SourceCopy); }
        finally { g.Dispose(); }
        return bmp;
    }

    // Donus: "dhashHex,meanLuma,blocksHex"
    // blocksHex = 256 bayt (512 hex): JS degisen blok ORANINI buradan hesaplar.
    public static string Sig(int x, int y, int w, int h)
    {
        using (Bitmap bmp = Grab(x, y, w, h))
        using (Bitmap small = new Bitmap(16, 16, PixelFormat.Format32bppArgb))
        {
            using (Graphics gs = Graphics.FromImage(small))
            {
                gs.InterpolationMode = InterpolationMode.HighQualityBicubic;
                gs.PixelOffsetMode = PixelOffsetMode.HighQuality;
                gs.DrawImage(bmp, 0, 0, 16, 16);
            }
            byte[] grid = new byte[256];
            long sum = 0;
            for (int yy = 0; yy < 16; yy++)
            {
                for (int xx = 0; xx < 16; xx++)
                {
                    Color c = small.GetPixel(xx, yy);
                    int lum = (c.R * 299 + c.G * 587 + c.B * 114) / 1000;
                    if (lum < 0) lum = 0;
                    if (lum > 255) lum = 255;
                    grid[yy * 16 + xx] = (byte)lum;
                    sum += lum;
                }
            }
            int mean = (int)(sum / 256);

            ulong hash = 0;
            int bit = 0;
            for (int yy = 0; yy < 8; yy++)
            {
                for (int xx = 0; xx < 8; xx++)
                {
                    byte a = grid[(yy * 2) * 16 + (xx * 2)];
                    byte b = grid[(yy * 2) * 16 + (xx * 2) + 1];
                    if (a > b) hash |= (1UL << bit);
                    bit++;
                }
            }

            StringBuilder sb = new StringBuilder(512);
            for (int i = 0; i < 256; i++) sb.Append(grid[i].ToString("x2"));
            return hash.ToString("x16") + "," + mean + "," + sb.ToString();
        }
    }

    // boxes = "e1,x,y,w,h;e2,..." (ekran pikseli). Kare once kucultulur
    // (olcek), kutular AYNI olcekle cizilir: etiket konumu kaymaz.
    public static string GrabMark(int x, int y, int w, int h, string format, int quality, double sc, string boxes)
    {
        using (Bitmap full = Grab(x, y, w, h))
        {
            Bitmap canvas = full;
            bool owns = false;
            if (sc > 0.01 && sc < 0.999)
            {
                int nw = Math.Max(1, (int)Math.Round(w * sc));
                int nh = Math.Max(1, (int)Math.Round(h * sc));
                canvas = new Bitmap(nw, nh, PixelFormat.Format32bppArgb);
                owns = true;
                using (Graphics g2 = Graphics.FromImage(canvas))
                {
                    g2.InterpolationMode = InterpolationMode.HighQualityBicubic;
                    g2.PixelOffsetMode = PixelOffsetMode.HighQuality;
                    g2.DrawImage(full, 0, 0, nw, nh);
                }
            }

            try
            {
                float k = (float)(sc > 0.01 ? sc : 1.0);
                int drawn = 0;
                using (Graphics g = Graphics.FromImage(canvas))
                {
                    g.SmoothingMode = SmoothingMode.AntiAlias;
                    g.TextRenderingHint = System.Drawing.Text.TextRenderingHint.AntiAliasGridFit;
                    Pen pen = new Pen(Color.FromArgb(235, 255, 70, 70), 1.6f);
                    SolidBrush chip = new SolidBrush(Color.FromArgb(235, 12, 12, 12));
                    SolidBrush ink = new SolidBrush(Color.White);
                    SolidBrush shadow = new SolidBrush(Color.FromArgb(90, 0, 0, 0));
                    Font font = new Font("Segoe UI", 10.5f, FontStyle.Bold, GraphicsUnit.Pixel);
                    try
                    {
                        if (!string.IsNullOrEmpty(boxes))
                        {
                            foreach (string part in boxes.Split(';'))
                            {
                                if (part.Length == 0) continue;
                                string[] f = part.Split(',');
                                if (f.Length != 5) continue;
                                double bx, by, bw, bh;
                                if (!double.TryParse(f[1], System.Globalization.NumberStyles.Any, System.Globalization.CultureInfo.InvariantCulture, out bx)) continue;
                                if (!double.TryParse(f[2], System.Globalization.NumberStyles.Any, System.Globalization.CultureInfo.InvariantCulture, out by)) continue;
                                if (!double.TryParse(f[3], System.Globalization.NumberStyles.Any, System.Globalization.CultureInfo.InvariantCulture, out bw)) continue;
                                if (!double.TryParse(f[4], System.Globalization.NumberStyles.Any, System.Globalization.CultureInfo.InvariantCulture, out bh)) continue;

                                int rx = (int)Math.Round((bx - x) * k);
                                int ry = (int)Math.Round((by - y) * k);
                                int rw = Math.Max(2, (int)Math.Round(bw * k));
                                int rh = Math.Max(2, (int)Math.Round(bh * k));
                                if (rw < 3 || rh < 3) continue;
                                if (rx + rw < 0 || ry + rh < 0 || rx > canvas.Width || ry > canvas.Height) continue;

                                g.DrawRectangle(pen, rx, ry, rw, rh);
                                drawn++;

                                string label = f[0];
                                SizeF sz = g.MeasureString(label, font);
                                int cw = (int)Math.Ceiling(sz.Width) + 6;
                                int ch = (int)Math.Ceiling(sz.Height) + 2;
                                int cx = rx;
                                int cy = ry - ch - 1;
                                if (cy < 0) cy = ry + 1;
                                if (cx + cw > canvas.Width) cx = Math.Max(0, canvas.Width - cw);
                                if (cy + ch > canvas.Height) cy = Math.Max(0, canvas.Height - ch);
                                g.FillRectangle(shadow, cx + 1, cy + 1, cw, ch);
                                g.FillRectangle(chip, cx, cy, cw, ch);
                                g.DrawString(label, font, ink, cx + 3, cy + 1);
                            }
                        }
                    }
                    finally
                    {
                        pen.Dispose(); chip.Dispose(); ink.Dispose(); shadow.Dispose(); font.Dispose();
                    }
                }

                using (MemoryStream ms = new MemoryStream())
                {
                    if (format == "jpeg")
                    {
                        ImageCodecInfo enc = null;
                        foreach (ImageCodecInfo c in ImageCodecInfo.GetImageEncoders())
                            if (c.FormatID == ImageFormat.Jpeg.Guid) enc = c;
                        using (EncoderParameters ep = new EncoderParameters(1))
                        {
                            ep.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, (long)quality);
                            canvas.Save(ms, enc, ep);
                        }
                    }
                    else canvas.Save(ms, ImageFormat.Png);
                    return "drawn=" + drawn + "\n" + Convert.ToBase64String(ms.ToArray());
                }
            }
            finally
            {
                if (owns) canvas.Dispose();
            }
        }
    }
}
`;
const PS_SCRIPT = [
  '$ErrorActionPreference = "Stop"',
  '[Console]::InputEncoding = [Text.Encoding]::UTF8',
  '[Console]::OutputEncoding = [Text.Encoding]::UTF8',
  '$OutputEncoding = [Text.Encoding]::UTF8',
  'Add-Type -TypeDefinition @\'',
  CS_SOURCE,
  '\'@',
  'Add-Type -AssemblyName System.Drawing',
  '[RemonaDesk]::Boot()',
  'Add-Type -TypeDefinition @\'',
  'using System; using System.Runtime.InteropServices; using System.Drawing; using System.Drawing.Imaging; using System.IO;',
  'public static class RemonaShot {',
  '  [DllImport("user32.dll")] static extern IntPtr GetDesktopWindow();',
  '  public static string Grab(int x, int y, int w, int h, string format, int quality) {',
  '    string result = "";',
  '    try {',
  '      using (Bitmap bmp = new Bitmap(w, h, PixelFormat.Format32bppArgb))',
  '      using (Graphics g = Graphics.FromImage(bmp))',
  '      {',
  '        g.CopyFromScreen(x, y, 0, 0, new Size(w, h), CopyPixelOperation.SourceCopy);',
  '        g.Dispose();',
  '        result = Encode(bmp, format, quality);',
  '      }',
  '    } catch (Exception e) { throw new Exception(e.Message); }',
  '    return result;',
  '  }',
  '',
  '  // Encode - bicim secimi TEK yerde: Grab, GrabScaled ve olası yeni yakalayıcılar',
  '  // aynı kodlayıcıyı kullanır (yoksa biri jpeg kalitesini unutur).',
  '  public static string Encode(Bitmap bmp, string format, int quality) {',
  '    using (MemoryStream ms = new MemoryStream())',
  '    {',
  '      if (format == "jpeg")',
  '      {',
  '        ImageCodecInfo enc = null;',
  '        foreach (ImageCodecInfo c in ImageCodecInfo.GetImageEncoders()) if (c.FormatID == ImageFormat.Jpeg.Guid) enc = c;',
  '        using (EncoderParameters ep = new EncoderParameters(1))',
  '        {',
  '          ep.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, (long)quality);',
  '          bmp.Save(ms, enc, ep);',
  '        }',
  '      }',
  '      else bmp.Save(ms, ImageFormat.Png);',
  '      return Convert.ToBase64String(ms.ToArray());',
  '    }',
  '  }',

  '  // Pencere yakalama (C11b). PrintWindow pencereyi KENDI baglaminda cizer;',
  '  // ekran goruntusu icin pencereyi one getirmek gerekmez.',
  '  [DllImport("user32.dll")] static extern bool PrintWindow(IntPtr hwnd, IntPtr hdc, uint flags);',
  '  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr hwnd, out RECT rect);',
  '',
  '  [StructLayout(LayoutKind.Sequential)]',
  '  public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }',
  '',
  '  // "sol,ust,sag,alt" - genislik/yukseklik hesabi JS tarafinda TEK yerde kalsin.',
  '  public static string WindowRect(long hwnd) {',
  '    RECT r;',
  '    if (!GetWindowRect(new IntPtr(hwnd), out r)) throw new Exception("pencere dikdortgeni okunamadi");',
  '    return r.Left + "," + r.Top + "," + r.Right + "," + r.Bottom;',
  '  }',
  '',
  '  // PW_RENDERFULLCONTENT (2): DirectComposition kullanan pencerelerde sart.',
  '  public static string GrabWindow(long hwnd, string format, int quality) {',
  '    IntPtr h = new IntPtr(hwnd);',
  '    RECT r;',
  '    if (!GetWindowRect(h, out r)) throw new Exception("pencere dikdortgeni okunamadi");',
  '    int w = r.Right - r.Left;',
  '    int ht = r.Bottom - r.Top;',
  '    if (w <= 0 || ht <= 0) throw new Exception("pencere bos ya da kucultulmus");',
  '    using (Bitmap bmp = new Bitmap(w, ht, PixelFormat.Format32bppArgb)) {',
  '      using (Graphics g = Graphics.FromImage(bmp)) {',
  '        IntPtr hdc = g.GetHdc();',
  '        bool ok = false;',
  '        try { ok = PrintWindow(h, hdc, 2); } finally { g.ReleaseHdc(hdc); }',
  '        if (!ok) throw new Exception("PrintWindow basarisiz (pencere kendini cizemiyor)");',
  '      }',
  '      return Encode(bmp, format, quality);',
  '    }',
  '  }',
  '',
  '  // GrabScaled - bolgeyi alip HEDEF boyuta olcekler. Zoom icin: kucuk bolge',
  '  // BUYUTULUR, bu yuzden bicubic sart (nearest komsu metni tirtikli yapar).',
  '  public static string GrabScaled(int x, int y, int w, int h, string format, int quality, int outW, int outH) {',
  '    string result = "";',
  '    try {',
  '      using (Bitmap full = new Bitmap(w, h, PixelFormat.Format32bppArgb))',
  '      {',
  '        using (Graphics g = Graphics.FromImage(full))',
  '        {',
  '          g.CopyFromScreen(x, y, 0, 0, new Size(w, h), CopyPixelOperation.SourceCopy);',
  '        }',
  '        int ow = Math.Max(1, outW);',
  '        int oh = Math.Max(1, outH);',
  '        using (Bitmap scaled = new Bitmap(ow, oh, PixelFormat.Format32bppArgb))',
  '        {',
  '          using (Graphics g2 = Graphics.FromImage(scaled))',
  '          {',
  '            g2.InterpolationMode = System.Drawing.Drawing2D.InterpolationMode.HighQualityBicubic;',
  '            g2.PixelOffsetMode = System.Drawing.Drawing2D.PixelOffsetMode.HighQuality;',
  '            g2.DrawImage(full, 0, 0, ow, oh);',
  '          }',
  '          result = Encode(scaled, format, quality);',
  '        }',
  '      }',
  '    } catch (Exception e) { throw new Exception(e.Message); }',
  '    return result;',
  '  }',
  '}',
  '\'@ -ReferencedAssemblies "System.dll","System.Drawing.dll"',
  // UI Automation OPSIYONEL: yuklenemezse yardimci olmez; uia op net hata verir.
  '$script:uiaOk = $false',
  'try {',
  '  $uiaLoc = [System.Reflection.Assembly]::LoadWithPartialName("UIAutomationClient").Location',
  '  $uiaTypesLoc = [System.Reflection.Assembly]::LoadWithPartialName("UIAutomationTypes").Location',
  '  $wbLoc = [System.Reflection.Assembly]::LoadWithPartialName("WindowsBase").Location',
  '  if ($uiaLoc -and $uiaTypesLoc -and $wbLoc) {',
  '    Add-Type -TypeDefinition @\'',
  UIA_SOURCE,
  '\'@ -ReferencedAssemblies $uiaLoc, $uiaTypesLoc, $wbLoc',
  '    $script:uiaOk = $true',
  '  }',
  '} catch { $script:uiaOk = $false }',
  'Add-Type -TypeDefinition @\'',
  VISION_SOURCE,
  '\'@ -ReferencedAssemblies "System.dll","System.Drawing.dll"',
  'while ($true) {',
  '  $line = [Console]::In.ReadLine()',
  '  if ($null -eq $line) { break }',
  '  if ($line.Trim() -eq "") { continue }',
  '  try {',
  '    $req = $line | ConvertFrom-Json',
  '    $op = [string]$req.op',
  '    switch ($op) {',
  '      "screens" { $data = [RemonaDesk]::Screens() }',
  '      "cursor" { $data = [RemonaDesk]::Cursor() }',
  '      "foreground" { $data = [RemonaDesk]::ForegroundTitle() }',
  '      "move" { [RemonaDesk]::MoveTo([int]$req.x, [int]$req.y); $data = [RemonaDesk]::Cursor() }',
  '      "click" { [RemonaDesk]::Click([int]$req.x, [int]$req.y, [string]$req.button, [int]$req.clicks); $data = [RemonaDesk]::Cursor() }',
  '      "drag" { [RemonaDesk]::Drag([int]$req.x, [int]$req.y, [int]$req.tx, [int]$req.ty, [string]$req.button, [int]$req.steps); $data = [RemonaDesk]::Cursor() }',
  '      "scroll" { [RemonaDesk]::Scroll([int]$req.x, [int]$req.y, [int]$req.dx, [int]$req.dy); $data = "ok" }',
  '      "type" { [RemonaDesk]::TypeText([string]$req.text); $data = "ok" }',
  '      "key" { [RemonaDesk]::PressKey([int]$req.vk, [int]$req.presses); $data = "ok" }',
  '      "hotkey" { $vks = @(); foreach ($k in $req.keys) { $vks += [int]$k }; [RemonaDesk]::Hotkey([int[]]$vks); $data = "ok" }',
  '      "windows" { $data = [RemonaDesk]::Windows() }',
  '      "window" {',
  '        $h = [RemonaDesk]::FindWindow([long]$req.handle, [string]$req.title)',
  '        if ($h -eq 0) { $data = "0" } else { $data = [RemonaDesk]::WindowOp([string]$req.action, [long]$h) }',
  '      }',
  '      "clipboard_get" { $data = ""; try { $data = [string](Get-Clipboard -Raw) } catch { $data = "" }; $data = $data -replace "`r", "" }',
  '      "clipboard_set" { Set-Clipboard -Value ([string]$req.text); $data = "ok" }',
  '      "launch" {',
  '        $t = [string]$req.target',
  '        if ($t -match "^https?://") { Start-Process $t } else { Start-Process -FilePath $t }',
  '        $data = "ok"',
  '      }',
  '      "shot" { $data = [RemonaShot]::Grab([int]$req.x, [int]$req.y, [int]$req.w, [int]$req.h, [string]$req.format, [int]$req.quality) }',
  '      "shot_zoom" { $data = [RemonaShot]::GrabScaled([int]$req.x, [int]$req.y, [int]$req.w, [int]$req.h, [string]$req.format, [int]$req.quality, [int]$req.outW, [int]$req.outH) }',
  '      "shot_window" { $data = [RemonaShot]::GrabWindow([long]$req.handle, [string]$req.format, [int]$req.quality) }',
  '      "window_rect" { $data = [RemonaShot]::WindowRect([long]$req.handle) }',
  '      "find_window" { $data = [RemonaDesk]::FindWindow([long]$req.handle, [string]$req.title) }',
  '      "uia" {',
  '        if (-not $script:uiaOk) { throw "UI Automation bu makinede yuklenemedi" }',
  '        $data = [RemonaUia]::Walk([string]$req.scope, [long]$req.handle, [string]$req.title, [int]$req.px, [int]$req.py, [bool]$req.interactive, [int]$req.limit)',
  '      }',
  '      "windows_all" {',
  '        if (-not $script:uiaOk) { throw "UI Automation bu makinede yuklenemedi" }',
  '        $data = [RemonaUia]::WindowsAll()',
  '      }',
  '      "uia_ex" {',
  '        if (-not $script:uiaOk) { throw "UI Automation bu makinede yuklenemedi" }',
  '        $data = [RemonaUia]::WalkEx([int]$req.pid, [long]$req.handle, [bool]$req.interactive, [int]$req.limit, [bool]$req.actions)',
  '      }',
  '      "uia_act" {',
  '        if (-not $script:uiaOk) { throw "UI Automation bu makinede yuklenemedi" }',
  '        $data = [RemonaUia]::Act([int]$req.pid, [long]$req.handle, [int]$req.index, [string]$req.act, [string]$req.value, [int]$req.start, [int]$req.length, [string]$req.action, [string]$req.direction, [int]$req.amount)',
  '      }',
  '      "foreground_pid" { $data = [RemonaUia]::ForegroundPid() }',
  '      "focus_handle" { $data = [RemonaUia]::FocusWindow([long]$req.handle) }',
  '      "hold" {',
  '        $vks = @(); foreach ($k in $req.keys) { $vks += [int]$k }',
  '        [RemonaDesk]::HoldKeys([int[]]$vks, [int]$req.ms); $data = "ok"',
  '      }',
  '      "key_down" { [RemonaDesk]::KeyDown([int]$req.vk); $data = "ok" }',
  '      "key_up" { [RemonaDesk]::KeyUp([int]$req.vk); $data = "ok" }',
  '      "paste" {',
  '        $prev = $null',
  '        try { $prev = Get-Clipboard -Raw } catch { $prev = $null }',
  '        Set-Clipboard -Value ([string]$req.text)',
  '        Start-Sleep -Milliseconds 70',
  '        [RemonaDesk]::Hotkey([int[]]@(0x11, 0x56))',
  '        $w = $req.wait; if ($null -eq $w) { $w = 350 }',
  '        Start-Sleep -Milliseconds ([int]$w)',
  '        if ($null -eq $prev) { Set-Clipboard -Value "" } else { Set-Clipboard -Value ([string]$prev) }',
  '        $data = "ok"',
  '      }',
  '      "sig" { $data = [RemonaVision]::Sig([int]$req.x, [int]$req.y, [int]$req.w, [int]$req.h) }',
  '      "shot_mark" { $data = [RemonaVision]::GrabMark([int]$req.x, [int]$req.y, [int]$req.w, [int]$req.h, [string]$req.format, [int]$req.quality, [double]$req.scale, [string]$req.boxes) }',
  '      "ping" { $data = "pong" }',
  '      default { throw ("bilinmeyen işlem: " + $op) }',
  '    }',
  '    $payload = @{ id = [int]$req.id; ok = $true; data = $data }',
  '  } catch {',
  '    $payload = @{ id = [int]$req.id; ok = $false; error = $_.Exception.Message }',
  '  }',
  '  [Console]::Out.WriteLine("' + SENTINEL + '" + ($payload | ConvertTo-Json -Depth 4 -Compress))',
  '}',
  '[Environment]::Exit(0)',
].join('\n');

// ---------------------------------------------------------------------------
// Tuş adları → sanal tuş kodu (köprüdeki Go eşiyle birebir aynı küme)
// ---------------------------------------------------------------------------

const KEY_NAMES = {
  backspace: 0x08, bs: 0x08,
  tab: 0x09,
  enter: 0x0d, return: 0x0d, cr: 0x0d,
  shift: 0x10, ctrl: 0x11, control: 0x11, alt: 0x12, menu: 0x12,
  pause: 0x13, capslock: 0x14, esc: 0x1b, escape: 0x1b,
  space: 0x20, spacebar: 0x20,
  pageup: 0x21, pgup: 0x21, pagedown: 0x22, pgdn: 0x22,
  end: 0x23, home: 0x24,
  left: 0x25, up: 0x26, right: 0x27, down: 0x28,
  insert: 0x2d, ins: 0x2d, delete: 0x2e, del: 0x2e,
  win: 0x5b, lwin: 0x5b, rwin: 0x5c, meta: 0x5b, cmd: 0x5b, command: 0x5b, super: 0x5b,
  num0: 0x60, num1: 0x61, num2: 0x62, num3: 0x63, num4: 0x64,
  num5: 0x65, num6: 0x66, num7: 0x67, num8: 0x68, num9: 0x69,
  multiply: 0x6a, add: 0x6b, subtract: 0x6d, decimal: 0x6e, divide: 0x6f,
  numlock: 0x90, scrolllock: 0x91,
  semicolon: 0xba, plus: 0xbb, comma: 0xbc, minus: 0xbd,
  period: 0xbe, dot: 0xbe, slash: 0xbf, grave: 0xc0,
  bracketleft: 0xdb, backslash: 0xdc, bracketright: 0xdd, quote: 0xde,
};
for (let i = 1; i <= 24; i++) KEY_NAMES['f' + i] = 0x6f + i;
for (let c = 97; c <= 122; c++) KEY_NAMES[String.fromCharCode(c)] = c - 97 + 0x41;
for (let c = 48; c <= 57; c++) KEY_NAMES[String.fromCharCode(c)] = c - 48 + 0x30;

function vkForName(name) {
  const n = String(name == null ? '' : name).trim().toLowerCase();
  if (!n) return 0;
  if (Object.prototype.hasOwnProperty.call(KEY_NAMES, n)) return KEY_NAMES[n];
  if (n.length === 1) {
    const c = n.charCodeAt(0);
    if (c >= 97 && c <= 122) return c - 97 + 0x41;
    if (c >= 48 && c <= 57) return c - 48 + 0x30;
  }
  return 0;
}

const BUTTONS = new Set(['left', 'right', 'middle']);

// ---------------------------------------------------------------------------
// masaüstü (sky) tuş adları — X Window System keysym biçimi
// ---------------------------------------------------------------------------
//
// masaüstü `press_key` sözleşmesi keysym benzeri adlar kullanır: `Return`,
// `space`, `KP_0`, `Numpad_Add`, `Control_L+a`, `period`, `greater` … ve `+`
// çevresindeki BOŞLUK yok sayılır. Çözüm iki katmanlıdır: ÖNCE bu tablo,
// kalan adlar mevcut `vkForName` tablosuna düşer.
//
// Shift gerektiren keysym'ler (greater, question, colon …) fiziksel tuşa
// iner ve çağıran `Shift` yazmamışsa chord'a `shift` EKLENİR — böylece
// "greater" gerçekten `>` üretir, `.` değil.
const KEYSYM = {
  space: 'space', return: 'enter', enter: 'enter', tab: 'tab', escape: 'esc', esc: 'esc',
  backspace: 'backspace', delete: 'delete', insert: 'insert', home: 'home', end: 'end',
  prior: 'pageup', next: 'pagedown', page_up: 'pageup', page_down: 'pagedown',
  left: 'left', right: 'right', up: 'up', down: 'down',
  shift_l: 'shift', shift_r: 'shift', control_l: 'ctrl', control_r: 'ctrl',
  alt_l: 'alt', alt_r: 'alt', super_l: 'win', super_r: 'win', meta_l: 'win',
  caps_lock: 'capslock', num_lock: 'numlock', scroll_lock: 'scrolllock',
  pause: 'pause', print: 'printscreen', menu: 'apps',
  period: 'period', comma: 'comma', slash: 'slash', backslash: 'backslash',
  semicolon: 'semicolon', apostrophe: 'quote', grave: 'grave', minus: 'minus',
  equal: 'plus', bracketleft: 'bracketleft', bracketright: 'bracketright',
  multiply: 'multiply', add: 'add', subtract: 'subtract', decimal: 'decimal', divide: 'divide',
};
// Shift gerektiren keysym → fiziksel tuş adı.
const KEYSYM_SHIFTED = {
  greater: 'period', less: 'comma', question: 'slash', colon: 'semicolon',
  quotedbl: 'quote', asciitilde: 'grave', underscore: 'minus',
  exclam: 'num1', at: 'num2', numbersign: 'num3', dollar: 'num4',
  percent: 'num5', asciicircum: 'num6', ampersand: 'num7', asterisk: 'num8',
  parenleft: 'num9', parenright: 'num0', braceleft: 'bracketleft',
  braceright: 'bracketright', bar: 'backslash', plus: 'plus',
};
const NUMPAD_EXTRA = {
  add: 'add', subtract: 'subtract', multiply: 'multiply', divide: 'divide',
  decimal: 'decimal', enter: 'enter', equal: 'add',
};

// parseKeyChord - "Control_L+Shift_L+period" gibi bir chord'u yerel tuş
// adlarına çevirir. `shifted: true` ise chord'a Shift eklenmesi gerekir.
function parseKeyChord(chord) {
  const parts = String(chord == null ? '' : chord)
    .split('+').map((t) => t.trim()).filter(Boolean);
  if (!parts.length) return { names: [], error: 'empty key chord' };
  const names = [];
  let needShift = false;
  for (const part of parts) {
    const low = part.toLowerCase().replace(/[-\s]+/g, '_');
    const flat = low.replace(/_/g, '');
    const num = /^(?:numpad|kp)_?(.+)$/.exec(flat);
    if (num && /^[0-9]$/.test(num[1])) { names.push('num' + num[1]); continue; }
    if (num && Object.prototype.hasOwnProperty.call(NUMPAD_EXTRA, num[1])) {
      names.push(NUMPAD_EXTRA[num[1]]);
      continue;
    }
    if (Object.prototype.hasOwnProperty.call(KEYSYM_SHIFTED, flat)) {
      names.push(KEYSYM_SHIFTED[flat]);
      needShift = true;
      continue;
    }
    if (Object.prototype.hasOwnProperty.call(KEYSYM, low)) { names.push(KEYSYM[low]); continue; }
    if (Object.prototype.hasOwnProperty.call(KEYSYM, flat)) { names.push(KEYSYM[flat]); continue; }
    // Yerel tabloda çözülebilen ad küçük harfe iner (`Shift` → `shift`);
    // çözülemeyen ad OLDUĞU GİBİ kalır ki hata mesajı kullanıcının yazdığını
    // göstersin ("bilinmeyen tuş: FnoSuchKey").
    names.push(vkForName(part) ? part.toLowerCase() : part);
  }
  if (needShift && !names.some((n) => String(n).toLowerCase() === 'shift')) names.unshift('shift');
  return { names, error: '' };
}

// ---------------------------------------------------------------------------
// Güvenlik sözleşmesi — yasak hedef listeleri
// ---------------------------------------------------------------------------
// Hedef süreç bir terminal, güvenlik/antivirüs ürünü, parola yöneticisi ya da
// reMona'nın kendi arayüzüyse eylem gönderilmez.
const DENY_PROCESS = /^(wt|windowsterminal|conhost|openconsole|cmd|powershell|pwsh|bash|wsl|wslhost|mintty|conemu|conemu64|alacritty|wezterm|hyper|tabby|terminus|fluentterminal|nushell|nu|zsh|fish)$/i;
const DENY_SECURITY = /^(securityhealthsystray|securityhealthservice|msmpeng|msascuil|mpcmdrun|avastui|avpui|avp|nortonsecurity|nortonsecurityui|mcshield|kavfs|bullguard)$/i;
const DENY_PASSWORD = /^(keepass|keepassxc|1password|onepassword|bitwarden|lastpass|dashlane|keeper|roboform|enpass|nordpass|protonpass)$/i;
const DENY_SELF = /^(remona)$/i;
const DENY_WINDOW_TITLE = /^(run|çalıştır|windows security|windows güvenliği|user account control|kullanıcı hesabı denetimi)$/i;
const LOCK_PROCESS = /^lockapp$/i;

// denyReasonForProcess - süreç adı yasaklıysa kategoriyi döndürür ('' = serbest).
function denyReasonForProcess(proc) {
  const name = String(proc == null ? '' : proc).replace(/\.exe$/i, '').trim();
  if (!name) return '';
  if (LOCK_PROCESS.test(name)) return 'locked';
  if (DENY_PROCESS.test(name)) return 'terminal';
  if (DENY_SECURITY.test(name)) return 'security';
  if (DENY_PASSWORD.test(name)) return 'password-manager';
  if (DENY_SELF.test(name)) return 'self-ui';
  return '';
}

// ---------------------------------------------------------------------------
// Yardımcı süreç yönetimi
// ---------------------------------------------------------------------------

const state = {
  proc: null,
  ready: null,
  pending: new Map(),
  seq: 0,
  stderr: '',
  queue: Promise.resolve(),
};

// ---------------------------------------------------------------------------
// Etkinlik yayını — "bilgisayar kontrol ediliyor" yüzeyinin tek veri kaynağı
// ---------------------------------------------------------------------------
//
// Neden ayrı katman: yardımcı sürece giden HER komut `run()` tek hunisinden
// geçer (aşağıda bkz.). Etkinliği orada yayınlamak, 15 ayrı yüzeye elle
// dokunmadan "şu an fare hareket ediyor" bilgisini eksiksiz üretir; yeni bir
// eylem eklendiğinde görünürlük kendiliğinden gelir.
//
// GİZLİLİK: yayınlanan kayıtta `type_text` ve `clipboard_get` içeriği ASLA
// bulunmaz — yalnız uzunluk. Yazılan metin bir parola olabilir, pano bir
// erişim jetonu taşıyabilir; ikisi de kullanıcıya gösterilen bir panelde
// görünür olmamalı.

const JOURNAL_LIMIT = 80;
const PANIC_MESSAGE =
  'bilgisayar kullanımı kullanıcı tarafından DURDURULDU — ajan artık fareye, ' +
  'klavyeye, pencereye ya da ekrana dokunamaz. Devam etmek için kullanıcının ' +
  'bilgisayar kullanımını yeniden açması gerekir.';

const bus = {
  listeners: new Set(),
  journal: [],
  active: null,
  last: null,
  count: 0,
  seq: 0,
  revoked: false,
  revokedAt: 0,
  lastError: '',
  helperUpAt: 0,
};

function emit(ev) {
  for (const fn of bus.listeners) {
    try { fn({ ...ev }); } catch { /* dinleyici hatası yayını bozmasın */ }
  }
}

function pushJournal(entry) {
  bus.journal.push(entry);
  if (bus.journal.length > JOURNAL_LIMIT) bus.journal.splice(0, bus.journal.length - JOURNAL_LIMIT);
}

// VK → okunur ad (ilk yazan kazanır: `esc` escape'den önce gelir).
const VK_LABELS = new Map();
for (const name of Object.keys(KEY_NAMES)) if (!VK_LABELS.has(KEY_NAMES[name])) VK_LABELS.set(KEY_NAMES[name], name);

function chars(text) {
  return [...String(text == null ? '' : text)].length;
}

function clipText(v, n) {
  const s = String(v == null ? '' : v).replace(/\s+/g, ' ').trim();
  return s.length > n ? s.slice(0, n) + '…' : s;
}

const BUTTON_LABEL = { left: 'sol', right: 'sağ', middle: 'orta' };

// op + parametre → { label, detail }. Gizli içerikler burada elenir.
function describeOp(op, params) {
  const p = params && typeof params === 'object' ? params : {};
  switch (op) {
    case 'screens': return { label: 'Ekran bilgisi', detail: 'monitörler okundu' };
    case 'cursor': return { label: 'İmleç konumu', detail: 'okundu' };
    case 'foreground': return { label: 'Aktif pencere', detail: 'başlık okundu' };
    case 'move': return { label: 'İmleç taşındı', detail: `(${p.x}, ${p.y})` };
    case 'click':
      return {
        label: 'Tıklama',
        detail: `${BUTTON_LABEL[p.button] || p.button || 'sol'} ×${p.clicks || 1} @(${p.x}, ${p.y})`,
      };
    case 'drag': return { label: 'Sürükleme', detail: `(${p.x}, ${p.y}) → (${p.tx}, ${p.ty})` };
    case 'scroll': return { label: 'Kaydırma', detail: `dx=${p.dx || 0} dy=${p.dy || 0}` };
    case 'type': return { label: 'Yazma', detail: `${chars(p.text)} karakter` };
    case 'key': return { label: 'Tuş', detail: `${VK_LABELS.get(Number(p.vk)) || p.vk} ×${p.presses || 1}` };
    case 'hotkey': return { label: 'Kısayol', detail: `${(p.keys || []).length} tuş birlikte` };
    case 'windows': return { label: 'Pencere listesi', detail: 'açık pencereler okundu' };
    case 'window': return { label: 'Pencere işlemi', detail: `${p.action || ''} ${clipText(p.title || p.handle, 48)}`.trim() };
    case 'clipboard_get': return { label: 'Pano okundu', detail: 'içerik gizlendi' };
    case 'clipboard_set': return { label: 'Pano yazıldı', detail: `${chars(p.text)} karakter` };
    case 'launch': return { label: 'Açma isteği', detail: clipText(p.target, 60) };
    case 'shot': return { label: 'Ekran görüntüsü', detail: `${p.w}×${p.h} @${p.x},${p.y}` };
    case 'shot_zoom': return { label: 'Bölge büyütme', detail: `${p.w}×${p.h} @${p.x},${p.y}` };
    case 'shot_window': return { label: 'Pencere görüntüsü', detail: 'pencere içeriği' };
    case 'find_window': return { label: 'Pencere arama', detail: clipText(p.title, 48) };
    case 'window_rect': return { label: 'Pencere konumu', detail: '' };
    case 'shot_mark': return { label: 'İşaretli kare', detail: `${p.w}×${p.h} @${p.x},${p.y} · %${Math.round((Number(p.scale) || 1) * 100)}` };
    case 'uia': return { label: 'Arayüz ağacı', detail: `${p.scope || 'foreground'} · tavan ${p.limit || 60}` };
    case 'windows_all': return { label: 'Uygulama ve pencere listesi', detail: 'üst düzey pencereler okundu' };
    case 'uia_ex': return { label: 'Uygulama arayüzü', detail: `pid ${p.pid || '?'} · tavan ${p.limit || 60}` };
    case 'uia_act': return { label: 'Arayüz eylemi', detail: `${p.act || ''} #${p.index || ''}`.trim() };
    case 'foreground_pid': return { label: 'Ön plan penceresi', detail: 'pid okundu' };
    case 'focus_handle': return { label: 'Pencereyi öne getir', detail: `#${p.handle || ''}` };
    case 'hold': return { label: 'Tuş basılı tutma', detail: `${(p.keys || []).length} tuş · ${p.ms || 0} ms` };
    case 'key_down': return { label: 'Tuş basılı', detail: String(VK_LABELS.get(Number(p.vk)) || p.vk) };
    case 'key_up': return { label: 'Tuş bırakıldı', detail: String(VK_LABELS.get(Number(p.vk)) || p.vk) };
    case 'paste': return { label: 'Yapıştırma', detail: `${chars(p.text)} karakter` };
    case 'sig': return { label: 'Değişim imzası', detail: `${p.w}×${p.h}` };
    case 'ping': return { label: 'Yardımcı sınaması', detail: '' };
    default: return { label: String(op || 'işlem'), detail: '' };
  }
}

// ---- gösterim geometrisi ---------------------------------------------------
// Ekran eyleminin EKRAN UZAYINDAKİ yeri. Yalnız kullanıcıya GÖSTERİM içindir:
// yardımcı sürece gönderilmez, yürütmeyi etkilemez, karar vermez. Paneldeki
// kare üzerinde işaret katmanı bu kayıttan çizilir; koordinat yoksa `null`
// döner — uydurulmuş bir nokta göstermek, olmayan bir yeri işaretlemek olurdu.
//
// "Nokta var mı" kuralı yardımcı süreçteki Click/MoveTo ile AYNIDIR: en az bir
// eksen negatif değilse nokta vardır (-1,-1 "imleci bırak" demektir; sol
// monitörde ise x negatif ama GERÇEK bir koordinattır).
function hasScreenPoint(x, y) {
  const nx = Number(x);
  const ny = Number(y);
  return Number.isFinite(nx) && Number.isFinite(ny) && (nx >= 0 || ny >= 0);
}

function geomOf(op, params) {
  const p = params && typeof params === 'object' ? params : {};
  const pt = (x, y) => (hasScreenPoint(x, y)
    ? { x: Math.round(Number(x)), y: Math.round(Number(y)) } : null);
  switch (op) {
    case 'move': {
      const a = pt(p.x, p.y);
      return a ? { kind: 'point', x: a.x, y: a.y, act: 'move' } : null;
    }
    case 'click': {
      const a = pt(p.x, p.y);
      if (!a) return null;
      const button = String(p.button || 'left').toLowerCase();
      return {
        kind: 'point', x: a.x, y: a.y, act: 'click',
        button: ['left', 'right', 'middle'].includes(button) ? button : 'left',
        clicks: Math.max(1, Math.min(3, Number(p.clicks) || 1)),
      };
    }
    case 'scroll': {
      const a = pt(p.x, p.y);
      return a ? { kind: 'point', x: a.x, y: a.y, act: 'scroll' } : null;
    }
    case 'drag': {
      const a = pt(p.x, p.y);
      const b = pt(p.tx, p.ty);
      return a && b ? { kind: 'drag', from: a, to: b } : null;
    }
    // Kare/varlık dikdörtgenleri: kullanıcı "ajan neyi gördü" sorusunu
    // kareyi çizmeden de yanıtlayabilsin.
    case 'shot':
    case 'shot_zoom':
    case 'shot_mark':
    case 'sig': {
      const w = Math.round(Number(p.w) || 0);
      const h = Math.round(Number(p.h) || 0);
      if (!(w > 0) || !(h > 0)) return null;
      return {
        kind: 'rect',
        x: Math.round(Number(p.x) || 0), y: Math.round(Number(p.y) || 0), w, h,
      };
    }
    default: return null;
  }
}

function beginActivity(op, params, geom) {
  // `ping` iç bir hazır olma sınamasıdır, kullanıcı eylemi değil: günlüğe
  // yazılmaz, yayınlanmaz. Aksi hâlde her açılışta panelde "Yardımcı
  // sınaması" satırı birikirdi ve gerçek eylemleri gizlerdi.
  if (op === 'ping') return null;
  const info = describeOp(op, params);
  const entry = {
    type: 'activity', seq: ++bus.seq, op, phase: 'start', at: Date.now(),
    label: info.label, detail: info.detail, ms: 0, error: '',
    geom: geom === undefined ? geomOf(op, params) : geom,
  };
  bus.count += 1;
  bus.active = entry;
  pushJournal(entry);
  emit(entry);
  return entry;
}

function endActivity(entry, err) {
  if (!entry) return;
  entry.phase = err ? 'error' : 'done';
  entry.ms = Date.now() - entry.at;
  if (err) entry.error = String((err && err.message) || err);
  if (bus.active === entry) bus.active = null;
  bus.last = entry;
  if (err) bus.lastError = entry.error;
  const i = bus.journal.lastIndexOf(entry);
  if (i >= 0) bus.journal[i] = entry;
  emit(entry); // emit kopyalar; günlük satırı yerinde güncel kaldı
}

// onActivity - etkinlik dinleyicisi. Verilmemişse etkinlik YİNE de günlüğe
// yazılır; yüzey sonradan açılırsa `status().journal` ile geriye dönük dolar.
function onActivity(fn) {
  if (typeof fn !== 'function') return () => {};
  bus.listeners.add(fn);
  return () => bus.listeners.delete(fn);
}

// status - "şu an ne oluyor" anlık görüntüsü. Renderer bu yüzeyi açılışta ve
// her etkinlikten sonra okur; kayıt listesi kopyalanır (dinleyici yazamaz).
function status() {
  return {
    supported: IS_WIN,
    ready: state.proc !== null,
    helperUpAt: bus.helperUpAt,
    revoked: bus.revoked,
    revokedAt: bus.revokedAt,
    active: bus.active ? { ...bus.active } : null,
    last: bus.last ? { ...bus.last } : null,
    count: bus.count,
    lastError: bus.lastError,
    journal: bus.journal.map((e) => ({ ...e })),
  };
}

// panic - kullanıcı denetimi geri alır. İki şey birden olur: süreç öldürülür
// (bekleyen çağrılar reddedilir) VE geri alma damgası basılır; kuyrukta
// bekleyen ya da sonraki her eylem net sebeple düşer. `resume()` açmadan
// araç yeniden çalışmaz — "bir kez basıp geç" bir güvenlik deliği olurdu.
function panic(why) {
  bus.revoked = true;
  bus.revokedAt = Date.now();
  const reason = clipText(why, 120);
  bus.lastError = reason || PANIC_MESSAGE;
  stop();
  emit({ type: 'revoked', at: bus.revokedAt, reason: bus.lastError });
  return status();
}

function resume() {
  if (!bus.revoked) return status();
  bus.revoked = false;
  bus.revokedAt = 0;
  emit({ type: 'resumed', at: Date.now() });
  return status();
}

function helperScriptUnused() {}

// Yardımcı betik bir dosyaya yazılıp `-File` ile çalıştırılır. `-EncodedCommand`
// denendi ama komut satırı sınırına takıldı: betik ~25 KB, UTF-16LE base64'i
// ~110 KB ve Windows 32 KB sınırını çok aşıyor. Dosya yolu tek sınır bırakır
// (PowerShell'in kendi yol uzunluğu sınırı) ve betik kaldırılabilir.
function helperScriptPath() {
  const dir = path.join(os.tmpdir(), 'remona-computer');
  const file = path.join(dir, 'helper-' + crypto.createHash('sha1').update(PS_SCRIPT).digest('hex').slice(0, 12) + '.ps1');
  try {
    if (!fs.existsSync(file)) {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(file, PS_SCRIPT, 'utf8');
    }
  } catch {
    return null; // yazılamadıysa çağıran hatayı döner
  }
  return file;
}

function startHelper(log) {
  if (state.proc) return state.ready;
  if (!IS_WIN) {
    state.ready = Promise.reject(new Error('bilgisayar kullanımı yalnız Windows\'ta çalışır'));
    return state.ready;
  }
  const script = helperScriptPath();
  if (!script) {
    state.ready = Promise.reject(new Error('yardımcı betik geçici klasöre yazılamadı: ' + os.tmpdir()));
    return state.ready;
  }
  const proc = spawn(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-STA', '-File', script],
    { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] }
  );
  state.proc = proc;
  bus.helperUpAt = Date.now();
  state.stderr = '';

  proc.stdout.setEncoding('utf8');
  proc.stderr.setEncoding('utf8');
  proc.stderr.on('data', (d) => {
    state.stderr = (state.stderr + d).slice(-4000);
  });

  let buf = '';
  proc.stdout.on('data', (chunk) => {
    buf += chunk;
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      const at = line.indexOf(SENTINEL);
      if (at < 0) continue; // PowerShell'in kendi gürültüsü
      let parsed = null;
      try { parsed = JSON.parse(line.slice(at + SENTINEL.length)); } catch { parsed = null; }
      const id = Number((parsed && parsed.id) || 0);
      const job = state.pending.get(id);
      if (!job) continue;
      state.pending.delete(id);
      clearTimeout(job.timer);
      if (parsed && parsed.ok === true) job.resolve(parsed.data);
      else job.reject(new Error(String((parsed && parsed.error) || 'yardımcı yanıt vermedi')));
    }
  });

  const fail = (why) => {
    const err = new Error(why + (state.stderr ? ' — ' + state.stderr.trim().split('\n').slice(-2).join(' ') : ''));
    for (const [, job] of state.pending) { clearTimeout(job.timer); job.reject(err); }
    state.pending.clear();
    if (state.proc === proc) { state.proc = null; state.ready = null; }
  };
  proc.on('error', (e) => fail('yardımcı süreç başlatılamadı: ' + String((e && e.message) || e)));
  proc.on('exit', (code) => fail('yardımcı süreç kapandı (kod ' + code + ')'));

  state.ready = new Promise((resolve, reject) => {
    const boot = setTimeout(() => reject(new Error('yardımcı süreç hazır olmadı (' + HELPER_BOOT_TIMEOUT_MS + ' ms)')), HELPER_BOOT_TIMEOUT_MS);
    // Add-Type her süreç başında yeniden derlenir (derleme önbelleği yok); bu
    // ilk "ping" birkaç saniye sürebilir. İlk denemede yanıt gelmezse iki kez
    // daha soruyoruz — yoksa uygulama her açılışta "zaman aşımı" derdi.
    let tries = 0;
    const ping = () => {
      call('ping', {}, 15000).then(() => { clearTimeout(boot); resolve(true); }).catch(() => {
        if (++tries >= 3) { clearTimeout(boot); reject(new Error('yardımcı sürece ulaşılamadı')); return; }
        setTimeout(ping, 400);
      });
    };
    setTimeout(ping, 120);
  });
  if (typeof log === 'function') log('bilgisayar yardımcısı başlatıldı');
  return state.ready;
}

function call(op, params, timeoutMs) {
  const t = Math.max(500, Math.min(120000, Number(timeoutMs) || CALL_TIMEOUT_MS));
  return new Promise((resolve, reject) => {
    if (!state.proc) { reject(new Error('yardımcı süreç yok')); return; }
    const id = ++state.seq;
    const timer = setTimeout(() => {
      state.pending.delete(id);
      reject(new Error('masaüstü işlemi zaman aşımına uğradı: ' + op));
    }, t);
    state.pending.set(id, { resolve, reject, timer });
    try {
      state.proc.stdin.write(JSON.stringify(Object.assign({ op, id }, params || {})) + '\n');
    } catch (e) {
      clearTimeout(timer);
      state.pending.delete(id);
      reject(new Error('yardımcıya yazılamadı: ' + String((e && e.message) || e)));
    }
  });
}

// run - komutları TEK KUYRUK'tan geçirir. Masaüstü tek bir fiziksel kaynaktır:
// eşzamanlı iki tıklama imleci/klavye durumunu birbirine karıştırır (aynı
// sebeple tarayıcı komutları da sıraya girer).
//
// Bu huni aynı zamanda ETKİNLİK YAYINI ve GERİ ALMA KAPISIDIR:
//   · kullanıcı denetimi geri aldıysa (`revoked`) hiçbir komut sürece UĞRAMAZ —
//     yardımcı süreç yeniden doğmaz, net sebeple reddedilir;
//   · her komut başında/sonunda beginActivity/endActivity çağrılır, yani
//     "bilgisayar kontrol ediliyor" yüzeyi eylem eylem beslenir.
// `geom` (4. argüman) yalnız GÖSTERİM geometrisidir: erişilebilirlik yolundan
// yapılan bir tıklamada gerçek pointer olmasa da hedefin ekrandaki yeri
// bilinir. Verilmezse parametrelerden çıkarılır (bkz. geomOf).
function run(op, params, timeoutMs, geom) {
  const job = () => {
    if (bus.revoked) throw new Error(PANIC_MESSAGE);
    const entry = beginActivity(op, params, geom);
    return startHelper()
      .then(() => call(op, params, timeoutMs))
      .then(
        (data) => { endActivity(entry, null); return data; },
        (e) => { endActivity(entry, e); throw e; }
      );
  };
  state.queue = state.queue.then(job, job);
  return state.queue;
}

function stop() {
  const proc = state.proc;
  state.proc = null;
  state.ready = null;
  for (const [, job] of state.pending) { clearTimeout(job.timer); job.reject(new Error('bilgisayar kullanımı kapatıldı')); }
  state.pending.clear();
  if (!proc) return;
  try { proc.stdin.end(); } catch { /* yoksay */ }
  try { proc.kill(); } catch { /* yoksay */ }
}

// --------------------------------------------------------------- dış yüzey ----

// ----------------------------------------------------------- çerçeve ----
// Kare küçültme hedefleri (Messages computer-use-demo MAX_SCALING_TARGETS
// ile aynı fikir): model küçük karede düşünür, sunucu fiziksel piksele çevirir.
const FRAME_TARGETS = [[1024, 768], [1280, 800], [1366, 768]];

// pickCaptureScale - en-boy oranına en yakın hedefi seçer, sonra o hedefe
// sığacak kadar küçültür. Asla BÜYÜTMEZ (üst sınır 1).
function pickCaptureScale(w, h) {
  const W = Number(w);
  const H = Number(h);
  if (!(W > 0) || !(H > 0)) return 1;
  const ar = W / H;
  let best = FRAME_TARGETS[0];
  let bestDiff = Infinity;
  for (const target of FRAME_TARGETS) {
    const d = Math.abs(Math.log(ar / (target[0] / target[1])));
    if (d < bestDiff) { bestDiff = d; best = target; }
  }
  // AŞAĞI yuvarlama (floor) şart: yukarı yuvarlama hedefi bir piksel aşabiliyor
  // (3840×0.356 = 1367 > 1366). Kırpma olmadan model 1367x769 boyutunda bir çerçeve
  // görür, sunucu ise 1366'ya göre hizalar; tek piksellik kayma kenardaki hedefi
  // vurur. 4 ondalık, ölçeği asla hedefin üstüne çıkarmaz.
  const s = Math.min(best[0] / W, best[1] / H, 1);
  const floored = Math.floor(s * 10000) / 10000;
  return floored >= 0.9999 ? 1 : floored;
}

// zoomTargetSize - küçük bir bölgeyi okunabilir hedefe BÜYÜTÜR.
// pickCaptureScale'den farkı: üst sınır 1 DEĞİL. Kare küçültmek modelin
// düşünme alanını korur; zoom ise gözle okumak için büyütmek zorundadır.
function zoomTargetSize(w, h) {
  const W = Number(w);
  const H = Number(h);
  if (!(W > 0) || !(H > 0)) throw new Error('zoom için geçerli bir bölge gerekli');
  const ar = W / H;
  let best = FRAME_TARGETS[0];
  let bestDiff = Infinity;
  for (const target of FRAME_TARGETS) {
    const d = Math.abs(Math.log(ar / (target[0] / target[1])));
    if (d < bestDiff) { bestDiff = d; best = target; }
  }
  const k = Math.min(best[0] / W, best[1] / H);
  // AŞAĞI yuvarlama: yukarı yuvarlama hedefi bir piksel aşabiliyor (768.4 -> 769)
  // ve model var olmayan bir satırı okumaya çalışıyor.
  return {
    width: Math.max(1, Math.floor(W * k)),
    height: Math.max(1, Math.floor(H * k)),
    zoom: k,
    target: best,
  };
}

// normalizeOrigin - kare çerçevesinin fiziksel ekrandaki sol-üst köşesi.
// screenshot bir BÖLGEYLE alındıysa (region / monitor:N) köken 0,0 DEĞİLDİR;
// kare koordinatı fiziksel piksele çevrilirken bu köşe eklenmek zorundadır,
// yoksa eylem bölgenin genişliği kadar yanlış noktaya düşer.
function normalizeOrigin(origin) {
  const o = origin && typeof origin === 'object' ? origin : {};
  return { x: Math.round(Number(o.x) || 0), y: Math.round(Number(o.y) || 0) };
}

// normalizeZoom - bölgeyi (screen ya da shot çerçevesinde) FİZİKSEL piksel
// dikdörtgene çevirir ve SANAL EKRAN sınırına kırpar. Saf: masaüstü gerekmez.
function normalizeZoom(region, screen, frame, scale, origin) {
  const org = normalizeOrigin(origin);
  const sx = Math.round(Number(screen && screen.x) || 0);
  const sy = Math.round(Number(screen && screen.y) || 0);
  const sw = Math.max(1, Math.round(Number(screen && screen.width) || 0));
  const sh = Math.max(1, Math.round(Number(screen && screen.height) || 0));
  const toShot = frame === 'shot';
  if (toShot && !(Number(scale) > 0)) {
    throw new Error('frame:"shot" için önce screenshot{scale:"auto"} alınmalı (ölçek bilinmiyor)');
  }

  let r;
  if (Array.isArray(region) && region.length === 4) {
    const x0 = Number(region[0]);
    const y0 = Number(region[1]);
    const x1 = Number(region[2]);
    const y1 = Number(region[3]);
    if (![x0, y0, x1, y1].every((n) => Number.isFinite(n))) {
      throw new Error('zoom region dört sayı olmalı: [x0,y0,x1,y1]');
    }
    r = {
      x: Math.min(x0, x1), y: Math.min(y0, y1),
      width: Math.abs(x1 - x0), height: Math.abs(y1 - y0),
    };
  } else if (region && typeof region === 'object') {
    const x = Number(region.x);
    const y = Number(region.y);
    const w = Number(region.width != null ? region.width : region.w);
    const h = Number(region.height != null ? region.height : region.h);
    if (![x, y, w, h].every((n) => Number.isFinite(n))) {
      throw new Error('zoom region {x,y,w,h} olmalı');
    }
    r = { x, y, width: Math.abs(w), height: Math.abs(h) };
  } else {
    throw new Error('zoom için region gerekli: [x0,y0,x1,y1] ya da {x,y,w,h}');
  }

  if (toShot) {
    // Shot çerçevesi → fiziksel piksel. İki köşe ayrı çevrilir; yuvarlama
    // farkı genişliğe eklenmez, aksi hâlde bölge bir piksel şişerdi.
    const a = shotToScreen(r.x, r.y, scale, org);
    const b = shotToScreen(r.x + r.width, r.y + r.height, scale, org);
    r = { x: a.x, y: a.y, width: Math.max(1, b.x - a.x), height: Math.max(1, b.y - a.y) };
  }

  // Ekran sınırına kırp: dışarı taşan bölge siyah bant üretir ve model
  // "burada bir şey yok" sanır. Kırpma SONRASI en az 8×8 kalmalı.
  //
  // Kırpma SANAL EKRAN uzayında yapılır, [0..w] aralığında DEĞİL: ikinci
  // monitör birincinin solunda/üstünde olabilir ve sanal masaüstünün köşesi
  // negatiftir. Eskiden negatif kökenli ekrandaki her bölge 0'a kırpılıyor,
  // yani zoom sessizce YANLIŞ yeri büyütüyordu (ya da "çok küçük" diyordu).
  const x0 = Math.max(sx, Math.min(sx + sw - 1, Math.round(r.x)));
  const y0 = Math.max(sy, Math.min(sy + sh - 1, Math.round(r.y)));
  const x1 = Math.max(x0 + 1, Math.min(sx + sw, Math.round(r.x + r.width)));
  const y1 = Math.max(y0 + 1, Math.min(sy + sh, Math.round(r.y + r.height)));
  let out = { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
  if (out.width < 8 || out.height < 8) {
    throw new Error(
      `zoom bölgesi çok küçük (${out.width}×${out.height}); en az 8×8 gerekli — ` +
      'büyütmek istediğiniz öğeyi biraz daha geniş çerçeveleyin'
    );
  }
  return out;
}

// shotToScreen - "shot" çerçevesindeki koordinatı fiziksel piksele çevirir.
// `origin` çerçevenin ekrandaki köşesidir; kare küçültmede ölçek böler, köken
// EKLENİR (bölgeyle alınan karede iki dönüşüm birlikte gerekir).
function shotToScreen(x, y, scale, origin) {
  const k = Number(scale);
  if (!(k > 0)) {
    throw new Error('kare ölçeği bilinmiyor; önce screenshot{scale:"auto"} alın');
  }
  const org = normalizeOrigin(origin);
  return { x: Math.round(Number(x) / k) + org.x, y: Math.round(Number(y) / k) + org.y };
}

// --------------------------------------------------------------- ref ----
// Ref tablosu: elements sonucundaki numaralar → UIA dikdörtgeni. Damga
// kuralı: her EYLEM damgayı artırır; o andan sonra eski ref REDDEDİLİR
// (tahmin edilmez). Amaç: bayat ref ile yanlış öğeye tıklamayı imkânsız kılmak.
const refStore = new Map();
let refStamp = 0;

const REF_STORE_LIMIT = 400;
function bumpRefs() {
  refStamp += 1;
  // Kayitlar SILINMEZ: silinseydi eski ref "yok" derdi ve model onu hic
  // gormemis gibi davranirdi. Damga karsilastirmasi "bayat" der; dogru teshis bu.
  if (refStore.size > REF_STORE_LIMIT) refStore.clear();
}

function normalizeRef(v) {
  const s = String(v == null ? '' : v).trim().toLowerCase();
  const m = /^e?(\d{1,3})$/.exec(s);
  return m ? 'e' + Number(m[1]) : '';
}

function resolveRef(v) {
  const key = normalizeRef(v);
  if (!key) {
    throw new Error('geçersiz ref: ' + String(v) + ' (elements sonucundaki "e3" biçiminde olmalı)');
  }
  const e = refStore.get(key);
  if (!e) {
    throw new Error('ref ' + key + ' yok (elements çağrılmamış ya da ref listesi yenilenmiş); elements ile yenile');
  }
  if (e.stamp !== refStamp) {
    throw new Error('ref ' + key + ' bayat (son eylemden sonra ekran değişti); elements çağırıp yenile');
  }
  return {
    ...e,
    cx: e.rect[0] + Math.floor(e.rect[2] / 2),
    cy: e.rect[1] + Math.floor(e.rect[3] / 2),
  };
}

// resolveName - metinle hedef. Sıra: tam → baştan → içerir. Birden çok
// eşleşme TAHMİN EDİLMEZ: hepsi ref listesiyle döner, çağıran seçer.
function resolveName(name) {
  const q = String(name == null ? '' : name).trim();
  if (!q) throw new Error('boş isim');
  if (!refStore.size) throw new Error('ref tablosu boş; önce elements çağırın');
  const all = [...refStore.values()];
  const norm = (s) => String(s || '').toLocaleLowerCase('tr');
  const target = norm(q);
  const tiers = [
    all.filter((e) => norm(e.name) === target),
    all.filter((e) => norm(e.name).startsWith(target)),
    all.filter((e) => norm(e.name).includes(target)),
  ];
  for (const tier of tiers) {
    if (tier.length === 1) return resolveRef(tier[0].ref);
    if (tier.length > 1) {
      const list = tier.slice(0, 8).map((e) => e.ref + ' (' + e.role + ') ' + (e.name || '—')).join(', ');
      throw new Error('"' + q + '" için ' + tier.length + ' eşleşme var: ' + list + ' — ref ile seçin');
    }
  }
  const near = all.slice(0, 8).map((e) => e.ref + ' ' + (e.name || e.role)).join(', ');
  throw new Error('"' + q + '" bulunamadı; ekranda: ' + (near || 'öğe yok'));
}

// -------------------------------------------------- değişim imzası ----
// Sig op çıktısı: "dhashHex,meanLuma,blocksHex". Bu ayrıştırma SAF'tır:
// tools/computer-check.mjs masaüstü olmadan sınar.
function parseSig(raw) {
  const parts = String(raw == null ? '' : raw).trim().split(',');
  if (parts.length !== 3) return null;
  const hash = parts[0];
  const hex = parts[2];
  if (!/^[0-9a-f]{16}$/.test(hash)) return null;
  if (!/^[0-9a-f]{512}$/.test(hex)) return null;
  const mean = Number(parts[1]);
  return { hash, mean: Number.isFinite(mean) ? mean : null, blocks: Buffer.from(hex, 'hex') };
}

function hammingHex(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return 64;
  let d = 0;
  for (let i = 0; i < a.length; i += 1) {
    let x = parseInt(a[i], 16) ^ parseInt(b[i], 16);
    while (x) { d += x & 1; x >>>= 1; }
  }
  return d;
}

// diffState - iki imzayı karşılaştırır. "Değişmedi" ancak dHash mesafesi
// küçük VE değişen blok oranı düşükse söylenir (ikisi birlikte).
function diffState(before, after, opts = {}) {
  if (!before || !after || !before.blocks || !after.blocks) return null;
  const blockThreshold = Number.isFinite(Number(opts.blockThreshold)) ? Number(opts.blockThreshold) : 6;
  const ratioThreshold = Number.isFinite(Number(opts.ratioThreshold)) ? Number(opts.ratioThreshold) : 0.005;
  const distanceThreshold = Number.isFinite(Number(opts.distanceThreshold)) ? Number(opts.distanceThreshold) : 2;
  let changedBlocks = 0;
  for (let i = 0; i < 256; i += 1) {
    if (Math.abs(before.blocks[i] - after.blocks[i]) > blockThreshold) changedBlocks += 1;
  }
  const ratio = changedBlocks / 256;
  const distance = hammingHex(before.hash, after.hash);
  return {
    changed: distance > distanceThreshold || ratio >= ratioThreshold,
    distance,
    ratio,
    changedBlocks,
    hashBefore: before.hash,
    hashAfter: after.hash,
    meanBefore: before.mean,
    meanAfter: after.mean,
  };
}

function asPoint(x, y) {
  const hasX = Number.isFinite(Number(x));
  const hasY = Number.isFinite(Number(y));
  if (!hasX || !hasY) return null;
  return { x: Math.round(Number(x)), y: Math.round(Number(y)) };
}

function normalizeRegion(region, screen) {
  if (region && typeof region === 'object') {
    const x = Math.round(Number(region.x) || 0);
    const y = Math.round(Number(region.y) || 0);
    const width = Math.round(Number(region.width) || 0);
    const height = Math.round(Number(region.height) || 0);
    if (width > 0 && height > 0) return { x, y, width, height };
  }
  return { x: screen.x, y: screen.y, width: screen.width, height: screen.height };
}

function screenOf(raw) {
  let s;
  try { s = JSON.parse(String(raw || '')); } catch { s = null; }
  if (!s || typeof s !== 'object') {
    return { x: 0, y: 0, width: 1920, height: 1080, monitors: [] };
  }
  return {
    x: Number(s.x) || 0,
    y: Number(s.y) || 0,
    width: Number(s.width) || 0,
    height: Number(s.height) || 0,
    monitors: Array.isArray(s.monitors) ? s.monitors : [],
  };
}

// createComputer - ajan `computer` aracının çağırdığı yüzey. Hata sözleşmesi
// `{ok, error}` değil, doğrudan `Error`: çağıran (executeTool) hatayı modele
// düz metin olarak döner ve model uyarıya göre düzelir.
function createComputer({ log = () => {} } = {}) {
  // targetOf - tek hedef çözümleyici. Öncelik: ref → name → x/y (+çerçeve).
  // Koordinat verilmezse mevcut imleç konumu kullanılır (eski davranış).
  function targetOf(x, y, opts) {
    const o = opts && typeof opts === 'object' ? opts : {};
    if (o.ref != null && String(o.ref).trim() !== '') {
      const r = resolveRef(o.ref);
      const note = (Number.isFinite(Number(x)) || Number.isFinite(Number(y)))
        ? 'ref verildi; x/y yok sayıldı' : '';
      return { x: r.cx, y: r.cy, via: 'ref', ref: r.ref, name: r.name, role: r.role, note };
    }
    if (o.name) {
      const r = resolveName(o.name);
      return { x: r.cx, y: r.cy, via: 'name', ref: r.ref, name: r.name, role: r.role, note: '' };
    }
    const p = asPoint(x, y);
    if (!p) return { x: -1, y: -1, via: 'cursor', note: '' };
    const frame = String(o.frame || 'screen').toLowerCase();
    if (frame === 'shot') {
      const f = state.frame;
      if (!f || !(f.scale > 0)) {
        throw new Error('frame:"shot" için önce screenshot{scale:"auto"} alınmalı; şu an kare ölçeği yok');
      }
      const s = shotToScreen(p.x, p.y, f.scale, f.origin);
      return { x: s.x, y: s.y, via: 'shot', note: '' };
    }
    if (frame !== 'screen') throw new Error('frame "screen" ya da "shot" olmalı: ' + frame);
    return { x: p.x, y: p.y, via: 'screen', note: '' };
  }

  // markBoxes - ref tablosunu, fotoğrafa çizilecek "eN,x,y,w,h;" dizisine çevirir.
  // Şifre alanları çizilmez (görsel sızıntı olmasın).
  function markBoxes(region, limit) {
    const out = [];
    for (const e of refStore.values()) {
      if (out.length >= limit) break;
      if (e.offscreen || e.password) continue;
      const [bx, by, bw, bh] = e.rect;
      if (bw < 3 || bh < 3) continue;
      if (bx + bw < region.x || by + bh < region.y) continue;
      if (bx > region.x + region.width || by > region.y + region.height) continue;
      out.push(e.ref + ',' + bx + ',' + by + ',' + bw + ',' + bh);
    }
    return out.join(';');
  }

  // ═══════════════════════════════════════════════════════════════════════
  // Masaüstü kontrol yüzeyi (14 ana araç)
  // ═══════════════════════════════════════════════════════════════════════
  // Erişilebilirlik önce gelir: öğe indeksi semantik ve arka planda çalışır;
  // koordinat yalnızca UIA'nın göremediği yüzeyler için son çaredir.
  const Z_READ = new Set([
    'list_apps', 'list_windows', 'get_app_state', 'get_window', 'get_window_state',
    'request_access', 'stop_computer_control',
  ]);
  const cuaStates = new Map(); // "pid|hwnd" → { id, elements, sigs, text, app, window }
  const zshots = new Map(); // "pid|hwnd" → { id, at, rect, handle }
  let zshotSeq = 0;
  let cuaSeq = 0;
  let zwinCache = { at: 0, rows: [] };

  function zerror(code, message, actionSent, details) {
    const e = new Error(String(message == null ? code : message));
    const sent = actionSent === true;
    const reobserve = new Set(['ELEMENT_UNAVAILABLE', 'STALE_STATE', 'STRUCTURED_STATE_UNAVAILABLE']);
    const never = new Set(['CONTROLLER_BUSY', 'CONTROL_STOPPED', 'PERMISSION_DENIED', 'NOT_AUTHORIZED', 'VERSION_MISMATCH', 'ACTION_UNAVAILABLE', 'NOT_SETTABLE', 'NOT_SELECTABLE']);
    e.cua = {
      code: code || 'INTERNAL',
      actionSent: sent,
      dispatchStatus: sent ? 'possibly_sent' : 'not_sent',
      retry: sent ? 'reobserve' : (never.has(code) ? 'never' : (reobserve.has(code) ? 'reobserve' : 'retry')),
      details: details && typeof details === 'object' ? { ...details } : {},
    };
    return e;
  }

  function zmapBrokerError(e, actionSent) {
    if (e && e.cua) return e;
    const m = String((e && e.message) || e || '');
    if (/DURDURULDU/.test(m)) return zerror('CONTROL_STOPPED', m, actionSent);
    if (/stale_state/i.test(m)) return zerror('STALE_STATE', m, actionSent);
    if (/element_unavailable/i.test(m)) return zerror('ELEMENT_UNAVAILABLE', m, actionSent);
    if (/not_settable/i.test(m)) return zerror('NOT_SETTABLE', m, actionSent);
    if (/not_selectable/i.test(m)) return zerror('NOT_SELECTABLE', m, actionSent);
    if (/action_unavailable/i.test(m)) return zerror('ACTION_UNAVAILABLE', m, actionSent);
    if (/timed out|zaman aşımı/i.test(m)) return zerror('TIMEOUT', m, actionSent);
    if (/yardımcı|helper/i.test(m)) return zerror('HELPER_UNAVAILABLE', m, actionSent);
    return zerror('INTERNAL', m, actionSent);
  }

  function zcheckAlive() {
    if (bus.revoked) {
      throw zerror('CONTROL_STOPPED', PANIC_MESSAGE);
    }
  }

  // ── masaüstü uyumu: güvenlik kapısı, tuş çözümü, yapısal durum ─────────────
  // Yasak süreç tabloları modül kapsamındadır (denyReasonForProcess): kapı ve
  // `tools/computer-check.mjs` AYNI tabloyu okur, kopya liste yoktur.
  async function zappProcess(app) {
    try {
      const rows = await zwindowsAll();
      const row = rows.find((r) => Number(r.pid) === Number(app.pid) && String(r.process || ''));
      if (row) return String(row.process || '').replace(/\.exe$/i, '');
    } catch { /* aşağıdaki yola düş */ }
    const base = String(app.bundle_id || '').replace(/\\/g, '/').split('/').pop() || '';
    return base.replace(/\.exe$/i, '');
  }

  function zdeny(proc, why, action) {
    return zerror('SECURITY_DENIED',
      `computer: ${proc} ${why} — bu uygulama otomasyon için YASAK (güvenlik sözleşmesi). `
      + 'Kullanıcıdan bu adımı kendisi yapmasını iste; başka bir UI otomasyon teknolojisine geçme.',
      false, { action, process: proc });
  }

  // zassertAllowed — hedef süreç/pencere yasak listesinde mi? Kilit ekranı
  // ayrı kodla (SCREEN_LOCKED) döner: orada yapılacak tek şey kullanıcıyı
  // uyarmaktır, kilit ekranıyla etkileşmek değil.
  async function zassertAllowed(app, win, action) {
    const proc = await zappProcess(app);
    const kind = denyReasonForProcess(proc);
    if (kind === 'locked') {
      throw zerror('SCREEN_LOCKED',
        'Windows masaüstü kilitli (LockApp.exe). Kullanıcıdan masaüstünü açmasını iste; kilit ekranıyla etkileşme.',
        false, { action });
    }
    if (kind === 'terminal') throw zdeny(proc, 'bir terminal uygulaması', action);
    if (kind === 'security') throw zdeny(proc, 'bir güvenlik/antivirüs uygulaması', action);
    if (kind === 'password-manager') throw zdeny(proc, 'bir parola yöneticisi', action);
    if (kind === 'self-ui') throw zdeny(proc, 'reMona arayüzü', action);
    const title = String((win && win.title) || '').trim();
    if (title && DENY_WINDOW_TITLE.test(title)) {
      throw zerror('SECURITY_DENIED',
        `computer: "${title}" penceresi (Çalıştır / UAC / Windows güvenliği) otomasyona kapalı. `
        + 'Kullanıcıdan bu adımı kendisi yapmasını iste.',
        false, { action, title });
    }
  }

  // zassertChord — Windows tuşu ve Win ile başlayan kısayollar yasak: Win+L
  // masaüstünü kilitler, Win+R Çalıştır'ı açar, Win+X sistem menüsünü açar.
  function zassertChord(tokens, raw) {
    const bad = (tokens || [])
      .filter((t) => /^(win|meta|cmd|command|super|os|lwin|rwin|windows)$/i.test(String(t || '').trim()));
    if (bad.length) {
      throw zerror('SECURITY_DENIED',
        `computer: Windows tuşu / "${String(raw || '')}" kısayolu yasak (güvenlik sözleşmesi: `
        + 'sistem menüsü, Çalıştır ve kilit ekranı). Başka bir yol seç.',
        false);
    }
  }

  // zcheckShot — masaüstü koordinat sözleşmesi. Model eski bir kare kimliğiyle
  // koordinat gönderirse eylem düşer: eski rasterdaki piksel bugün başka bir
  // yere denk gelir.
  function zcheckShot(a, state) {
    const want = a && (a.screenshotId != null ? a.screenshotId : a.screenshot_id);
    if (want == null || want === '') return;
    const have = state && state.shot_id;
    if (!have) {
      throw zerror('STALE_STATE',
        'screenshotId needs an observation of this window first: call get_window_state and use the id it returned.',
        false);
    }
    if (String(want) !== String(have)) {
      throw zerror('STALE_STATE',
        `screenshotId ${want} is not the latest observation (${have}). Coordinates from an older raster are not valid; take a new get_window_state.`,
        false);
    }
  }

  // zaccessibility - masaüstü `AccessibilityState`: ağaç metnine ek olarak odak,
  // belge metni ve seçim alanları AYRI alanlardır (model ağacın tamamını
  // okumak zorunda kalmadan odak sorusunu cevaplayabilsin).
  function zaccessibility(items) {
    const focused = items.find((e) => e.focused === true) || null;
    const texts = [];
    for (const e of items) {
      if (!e.name) continue;
      if (/^(text|statictext|document|paragraph)$/i.test(String(e.role || ''))) texts.push(e.name);
    }
    let documentText = null;
    if (focused && /^(document|pane|edit|text)$/i.test(String(focused.role || '')) && focused.value) {
      documentText = focused.value;
    }
    if (!documentText && texts.length) documentText = texts.join('\n').slice(0, 4000);
    return {
      tree: items.map((e) => zline(e, '')).join('\n'),
      focused_element: focused ? zline(focused, '') : null,
      selected_text: null,
      selected_elements: [],
      document_text: documentText,
    };
  }

  // masaüstü "related transient UI": menüler, araç ipuçları ve açılır listeler
  // hedef pencerenin DIŞINA taşar. Bu yüzden kare yalnız pencereyle sınırlı
  // tutulmaz; aynı sürecin geçici üst düzey pencereleri AYRI kare olarak,
  // hedef pencereye GÖRE origin ile döner (originX/originY negatif olabilir).
  const TRANSIENT_CLASS = /^(#3276[89]|tooltips_class32|combolbox|dropdown|menu|xaml_popup)$/i;

  async function ztransientShots(app, win, prefix, budget = 3) {
    let rows = [];
    try { rows = await zwindowsAll(); } catch { rows = []; }
    const wr = win.rect.map(Number);
    const out = [];
    for (const r of rows) {
      if (out.length >= budget) break;
      if (Number(r.pid) !== Number(app.pid)) continue;
      if (Number(r.handle) === Number(win.handle)) continue;
      if (r.visible !== true) continue;
      if (Number(r.rect[2]) <= 0 || Number(r.rect[3]) <= 0) continue;
      if (zisShellWindow(r)) continue;
      const cls = String(r.class || '');
      if (!TRANSIENT_CLASS.test(cls) && r.foreground !== true) continue;
      let b64 = '';
      try {
        b64 = String(await run('shot_window', { handle: Number(r.handle), format: 'jpeg', quality: 70 }, 30000) || '');
      } catch { b64 = ''; }
      if (!b64) continue;
      out.push({
        id: prefix + '_t' + (out.length + 1),
        url: 'data:image/jpeg;base64,' + b64,
        width: Number(r.rect[2]), height: Number(r.rect[3]),
        originX: Number(r.rect[0]) - wr[0], originY: Number(r.rect[1]) - wr[1],
        zIndex: out.length + 1,
        class: cls,
        title: String(r.title || ''),
      });
    }
    return out;
  }

  // masaüstü (sky) adları → yerel yüzey. İki sözleşme AYNI yürütücüyü paylaşır;
  // eşleme yalnız ad ve argüman biçimini çevirir, davranış eklemez.
  const Z_ALIAS = {
    click: 'left_click',
    press_key: 'key',
    type_text: 'type',
    drag: 'left_click_drag',
    perform_secondary_action: 'perform_action',
  };

  function cuaName(method) {
    const m = String(method || '').trim().toLowerCase();
    return Z_ALIAS[m] || m;
  }

  function cuaArgs(rawMethod, args) {
    const a = args && typeof args === 'object' && !Array.isArray(args) ? { ...args } : {};
    const raw = String(rawMethod || '').trim().toLowerCase();
    const elem = (v) => ({ type: 'element', index: Math.round(Number(v) || 0) });
    const coord = (x, y) => ({ type: 'coordinate', x: Math.round(Number(x) || 0), y: Math.round(Number(y) || 0) });
    if (a.mouse_button != null) {
      const mb = String(a.mouse_button).trim().toLowerCase();
      a.mouse_button = mb === 'l' ? 'left' : mb === 'r' ? 'right' : mb === 'm' ? 'middle' : mb;
    }
    if (raw === 'click' && a.target == null) {
      if (a.element_index != null) a.target = elem(a.element_index);
      else if (a.x != null && a.y != null) a.target = coord(a.x, a.y);
    }
    if (raw === 'set_value' && a.element_index != null && a.target == null) a.target = elem(a.element_index);
    if (raw === 'press_key' && a.key != null && a.text == null) a.text = String(a.key);
    if (raw === 'drag') {
      if (a.from_target == null && a.from_x != null && a.from_y != null) a.from_target = coord(a.from_x, a.from_y);
      if (a.to == null && a.to_x != null && a.to_y != null) a.to = coord(a.to_x, a.to_y);
    }
    if (raw === 'perform_secondary_action') {
      if (a.action_name == null) a.action_name = String(a.action == null ? '' : a.action);
      if (a.element_index != null && a.target == null) a.target = elem(a.element_index);
    }
    if (raw === 'launch_app' && a.app == null && a.target != null) a.app = a.target;
    if (raw === 'scroll') {
      const sy = Number(a.scrollY != null ? a.scrollY : a.scroll_y);
      const sx = Number(a.scrollX != null ? a.scrollX : a.scroll_x);
      if (Number.isFinite(sy) || Number.isFinite(sx)) {
        const y = Number.isFinite(sy) ? sy : 0;
        const x = Number.isFinite(sx) ? sx : 0;
        if (a.target == null && a.x != null && a.y != null) a.target = coord(a.x, a.y);
        // masaüstü işareti: scrollY pozitif AŞAĞI, scrollX pozitif SAĞA.
        a.scroll_direction = Math.abs(y) >= Math.abs(x) ? (y < 0 ? 'up' : 'down') : (x < 0 ? 'left' : 'right');
        a.scroll_amount = Math.max(1, Math.min(100, Math.round(Math.max(Math.abs(x), Math.abs(y)) / 120) || 1));
      }
    }
    return a;
  }

  // zwindowsAll — yardımcı süreçteki tüm üst düzey pencereler; kısa ömürlü
  // önbellek list_apps/list_windows/get_app_state arasında tutarlılık verir.
  async function zwindowsAll() {
    if (Date.now() - zwinCache.at < 700 && zwinCache.rows.length) return zwinCache.rows;
    const raw = String(await run('windows_all', {}, 25000) || '[]');
    let rows = [];
    try { rows = JSON.parse(raw); } catch { rows = []; }
    if (!Array.isArray(rows)) rows = [];
    zwinCache = { at: Date.now(), rows };
    return rows;
  }

  async function zlistApps() {
    zcheckAlive();
    const rows = await zwindowsAll();
    const map = new Map();
    for (const r of rows) {
      if (!r || r.visible !== true || !String(r.title || '').trim()) continue;
      const pid = Number(r.pid) || 0;
      if (!pid) continue;
      let app = map.get(pid);
      if (!app) {
        // reMona list_apps'in Windows karşılığı: Start menüsünde görünen ad
        // (FileDescription), yoksa süreç adı. Sistem ikililerinin ortak
        // "Microsoft Windows Operating System" açıklaması ad olarak işe
        // yaramaz; o durumda süreç adına düşülür.
        const product = String(r.product || '').trim();
        const generic = /microsoft.*windows.*operating system/i.test(product);
        const label = String((product && !generic ? product : r.process) || r.title || ('pid ' + pid))
          .replace(/\.exe$/i, '');
        app = {
          pid,
          name: label,
          bundle_id: String(r.path || ''),
          active: false,
          _windows: 0,
        };
        map.set(pid, app);
      }
      if (r.foreground === true) app.active = true;
      if (!app.bundle_id && r.path) app.bundle_id = String(r.path);
      app._windows += 1;
    }
    return [...map.values()]
      .map((a) => ({ pid: a.pid, name: a.name, bundle_id: a.bundle_id, active: a.active }))
      .sort((a, b) => (b.active ? 1 : 0) - (a.active ? 1 : 0) || a.name.localeCompare(b.name));
  }

  async function zresolveApp(appRef) {
    zcheckAlive();
    const ref = appRef && typeof appRef === 'object' && !Array.isArray(appRef)
      ? appRef
      : { name: String(appRef == null ? '' : appRef) };
    const pid = Math.round(Number(ref.pid) || 0);
    if (pid > 0) {
      // Adı yalnız `pid 123` diye değil, list_apps'in verdiği gerçek adla
      // döndür: aktif pencere seçimi ve hata mesajları okunur kalmalı.
      let known = null;
      try { known = (await zlistApps()).find((a) => a.pid === pid) || null; } catch { known = null; }
      return {
        pid,
        name: String(ref.name || (known && known.name) || ('pid ' + pid)),
        bundle_id: String(ref.bundle_id || (known && known.bundle_id) || ''),
        window_id: Math.round(Number(ref.window_id) || 0),
      };
    }
    const wantedName = String(ref.name || '').trim();
    const wantedId = String(ref.bundle_id || '').trim();
    if (!wantedName && !wantedId) {
      throw zerror('INVALID_APP', 'app_ref needs {name}, {bundle_id} or {pid}');
    }
    const apps = await zlistApps();
    const norm = (s) => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();
    let hits = [];
    if (wantedId) {
      hits = apps.filter((a) => norm(a.bundle_id) === norm(wantedId)
        || norm(a.bundle_id).endsWith('\\' + norm(wantedId)) || norm(a.bundle_id).endsWith('/' + norm(wantedId)));
    }
    if (!hits.length && wantedName) {
      hits = apps.filter((a) => norm(a.name) === norm(wantedName));
      if (!hits.length) hits = apps.filter((a) => norm(a.name).includes(norm(wantedName)));
    }
    if (hits.length > 1) {
      // Aynı ada sahip birden çok pid: tahmin etme, adayları söyle.
      const names = hits.slice(0, 8).map((a) => `${a.name} (pid ${a.pid})`).join(', ');
      throw zerror('AMBIGUOUS_APP', `app_ref "${wantedName || wantedId}" matched ${hits.length} running apps: ${names}. Pass {pid} to choose one.`);
    }
    if (!hits.length) {
      // reMona getApp çalışmayan uygulamayı arka planda başlatır. Windows'ta
      // bundle_id bir exe yoluysa aynı davranışı ver; ada göre başlatma yok.
      if (wantedId && /[\\/]/.test(wantedId)) {
        try {
          await run('launch', { target: wantedId }, 30000);
          await new Promise((r) => setTimeout(r, 900));
          zwinCache.at = 0;
          return await zresolveApp(ref);
        } catch { /* aşağıda APP_NOT_FOUND */ }
      }
      throw zerror('APP_NOT_FOUND', `no running app matched ${wantedName ? JSON.stringify(wantedName) : JSON.stringify(wantedId)}. Call list_apps and pass an exact name, {pid}, or an exe path as {bundle_id}.`);
    }
    const app = hits[0];
    return {
      pid: app.pid,
      name: app.name,
      bundle_id: app.bundle_id,
      window_id: Math.round(Number(ref.window_id) || 0),
    };
  }

  function zisShellWindow(r) {
    // Kabuk yüzeyleri (masaüstü, görev çubuğu, tepsi) uygulamanın "ana
    // penceresi" değildir; UIA ağaçları da kullanıcıya iş yaptırmaz.
    return /^(Progman|WorkerW|Shell_TrayWnd|Shell_SecondaryTrayWnd|NotifyIconOverflowWindow|Windows\.UI\.Core\.CoreWindow)$/i
      .test(String((r && r.class) || ''));
  }

  function zwindowScore(r) {
    return (r.foreground === true ? 1e12 : 0)
      + (r.minimized === true ? 0 : 1e9)
      + (String(r.title || '').trim() ? 1e8 : 0)
      + Number(r.rect[2]) * Number(r.rect[3]);
  }

  async function zresolveWindow(app, windowId) {
    const all = (await zwindowsAll()).filter((r) => Number(r.pid) === app.pid && r.visible === true
      && Number(r.rect && r.rect[2]) >= 60 && Number(r.rect && r.rect[3]) >= 40);
    const usable = all.filter((r) => !zisShellWindow(r));
    // Başlıklı pencereler varsa başlıksız kabuk/host yüzeylerini gizle: aksi
    // hâlde list_windows'ta masaüstü host'u "ana pencere" gibi görünür.
    const titled = usable.filter((r) => String(r.title || '').trim());
    const rows = titled.length ? titled : (usable.length ? usable : all);
    if (windowId) {
      const hit = rows.find((r) => Number(r.handle) === Number(windowId))
        || all.find((r) => Number(r.handle) === Number(windowId));
      if (!hit) {
        throw zerror('STALE_STATE', `window ${windowId} of ${app.name} no longer exists. Call list_windows and use a fresh window_id.`);
      }
      return hit;
    }
    if (!rows.length) {
      throw zerror('APP_NOT_FOUND', `${app.name} (pid ${app.pid}) has no visible window. Ask the user to open one, or call list_windows for another app.`);
    }
    return rows.slice().sort((a, b) => zwindowScore(b) - zwindowScore(a))[0];
  }

  function zelementSig(e) {
    return [e.role, e.name, e.id, e.value, e.rect.join(','), e.actions.join(',')].join('|');
  }

  function zidentity(e) {
    // Kimlik: rol + automation id (varsa) + ad. Konum/ad değişimi "changed"
    // olarak raporlanır; kimlik değişimi added/removed olarak kalır.
    return [e.role, e.id || '', e.name].join('|');
  }

  function zline(e, marker) {
    const bits = [];
    bits.push(`[${e.index}]`);
    if (e.depth > 0) bits.push('  '.repeat(Math.min(e.depth, 12)));
    bits.push(e.role || 'Element');
    if (e.name) bits.push(JSON.stringify(e.name));
    if (e.value) bits.push(`value=${JSON.stringify(e.value)}`);
    bits.push(`@${e.rect[0]},${e.rect[1]} ${e.rect[2]}x${e.rect[3]}`);
    if (e.actions && e.actions.length) bits.push(`actions=[${e.actions.join(',')}]`);
    if (e.password) bits.push('password');
    if (e.focused) bits.push('focused');
    if (e.offscreen) bits.push('offscreen');
    if (e.enabled === false) bits.push('disabled');
    return (marker ? marker + ' ' : '') + bits.join(' ');
  }

  async function zobserve(a) {
    zcheckAlive();
    const opts = a && typeof a === 'object' ? a : {};
    const app = await zresolveApp(opts.app_ref);
    const win = await zresolveWindow(app, Math.round(Number(opts.window_id) || app.window_id || 0));
    // masaüstü güvenlik kapısı OKUMA yolunda da geçerli: bir terminalin, güvenlik
    // ürününün ya da parola yöneticisinin erişilebilirlik ağacını okumak
    // otomasyonun ilk adımıdır (ve ekrandaki sırları okumak demektir).
    await zassertAllowed(app, win, 'get_app_state');
    let parsed = null;
    try {
      const raw = String(await run('uia_ex', {
        pid: app.pid,
        handle: Number(win.handle),
        // reMona ağacı YALNIZ etkileşimli öğeleri değil, okunabilir metni de
        // taşır: iletişim kutusu başlığı/etiketi çoğu zaman etkileşimli
        // değildir. Bu yüzden varsayılan TAM ağaç; isteyen `interactive_only`
        // ile daraltabilir.
        interactive: opts.interactive_only === true,
        limit: Math.max(1, Math.min(200, Number(opts.limit) || 120)),
        actions: opts.include_actions !== false,
      }, 60000) || '');
      parsed = JSON.parse(raw);
    } catch (e) {
      throw zmapBrokerError(e, false);
    }
    if (!parsed || parsed.ok !== true) {
      throw zerror('STRUCTURED_STATE_UNAVAILABLE', String((parsed && parsed.error) || 'get_app_state returned no usable accessibility state'));
    }
    const items = Array.isArray(parsed.items) ? parsed.items.map((it) => ({
      index: Number(it.index) || 0,
      depth: Number(it.depth) || 0,
      name: String(it.name || ''),
      role: String(it.role || ''),
      id: String(it.id || ''),
      value: String(it.value || ''),
      rect: Array.isArray(it.rect) ? it.rect.map(Number) : [0, 0, 0, 0],
      password: it.password === true,
      enabled: it.enabled !== false,
      focusable: it.focusable === true,
      focused: it.focused === true,
      offscreen: it.offscreen === true,
      actions: Array.isArray(it.actions) ? it.actions.map(String) : [],
    })) : [];
    const key = `${app.pid}|${Number(win.handle)}`;
    const prev = cuaStates.get(key);
    const stateId = 's' + (++cuaSeq);
    const sigs = new Map();
    for (const e of items) sigs.set(zidentity(e), zelementSig(e));

    let mode = 'full';
    let body = items.map((e) => zline(e, ''));
    if (!opts.disable_diffing && prev) {
      mode = 'delta';
      const cur = new Map();
      for (const e of items) cur.set(zidentity(e), e);
      const lines = [];
      for (const e of items) {
        const ident = zidentity(e);
        const oldSig = prev.sigs.get(ident);
        if (oldSig === undefined) lines.push(zline(e, '+'));
        else if (oldSig !== zelementSig(e)) lines.push(zline(e, '~'));
      }
      for (const old of prev.elements) {
        if (!cur.has(zidentity(old))) lines.push(zline(old, '-'));
      }
      body = lines.length ? lines : ['(no changes since the last observation)'];
    }

    const header = [
      `app: ${JSON.stringify(app.name)} (pid ${app.pid})`,
      `window: ${JSON.stringify(String(win.title || ''))} (window_id ${Number(win.handle)}, ` +
        `${win.rect[2]}x${win.rect[3]} @${win.rect[0]},${win.rect[1]})`,
      `state_id: ${stateId}`,
      `snapshot: ${mode}${parsed.truncated ? ' · indices are sparse (tree trimmed)' : ''}`,
      `elements: ${items.length}`,
    ].join('\n');
    const text = header + '\n\n' + body.join('\n');

    const state = { id: stateId, elements: items, sigs, text, app, window: win };
    const shotId = 'p' + (++zshotSeq);
    state.shot_id = shotId;
    zshots.set(key, { id: shotId, at: Date.now(), rect: win.rect.map(Number), handle: Number(win.handle) });
    cuaStates.set(key, state);

    let screenshot = null;
    let screenshotNote = '';
    if (opts.include_screenshot === true) {
      try {
        // captureWindow nesne metodudur, bu kapsamdan çıplak çağrılamaz.
        // Aynı sözleşmeyi doğrudan yardımcı op'larıyla kur: önce PrintWindow,
        // başarısızsa pencereden ekran kopyası.
        let b64 = '';
        let warning = '';
        try {
          b64 = String(await run('shot_window', { handle: Number(win.handle), format: 'jpeg', quality: 70 }, 45000) || '');
        } catch (e) {
          warning = 'PrintWindow başarısız; ekrandan kopyalandı';
          b64 = String(await run('shot', {
            x: Number(win.rect[0]), y: Number(win.rect[1]),
            w: Number(win.rect[2]), h: Number(win.rect[3]), format: 'jpeg', quality: 70,
          }, 60000) || '');
        }
        if (b64) {
          screenshot = 'data:image/jpeg;base64,' + b64;
          screenshotNote = `\nscreenshot: ${win.rect[2]}x${win.rect[3]} (window raster; coordinates are pixels of THIS image, ` +
            `0<=x<${win.rect[2]}, 0<=y<${win.rect[3]})` + (warning ? ` — ${warning}` : '');
        } else {
          screenshotNote = '\n[screenshot unavailable: empty raster] The accessibility tree above is complete — act on element indices.';
        }
      } catch (e) {
        screenshotNote = `\n[screenshot unavailable: ${String((e && e.message) || e).slice(0, 160)}] The accessibility tree above is complete — act on element indices.`;
      }
    }
    return {
      state_id: stateId,
      app: { pid: app.pid, name: app.name, bundle_id: app.bundle_id },
      window: {
        window_id: Number(win.handle),
        title: String(win.title || ''),
        bounds: win.rect.map(Number),
        main: win.foreground === true,
        focused: win.foreground === true,
        onscreen: true,
        minimized: win.minimized === true,
      },
      elements: items,
      text: text + screenshotNote,
      screenshot,
      snapshot_mode: mode,
      action_sent: false,
      dispatch_status: 'not_sent',
    };
  }

  function ztarget(target, state, win) {
    if (target == null) throw zerror('INTERNAL', 'target required: {type:"element", index} or {type:"coordinate", x, y}');
    let kind = '';
    let index = 0;
    let x = 0;
    let y = 0;
    if (typeof target === 'number') { kind = 'element'; index = target; }
    else if (Array.isArray(target) && target.length === 2) { kind = 'coordinate'; x = Number(target[0]); y = Number(target[1]); }
    else if (typeof target === 'object') {
      kind = String(target.type || '').toLowerCase();
      if (!kind) { kind = target.index != null ? 'element' : 'coordinate'; }
      index = Number(target.index);
      x = Number(target.x);
      y = Number(target.y);
    }
    if (kind === 'element') {
      if (!Number.isInteger(index) || index < 1) {
        throw zerror('INTERNAL', 'element target index must be a positive integer (indices come from get_app_state)');
      }
      if (!state) {
        throw zerror('STALE_STATE', 'element indices need a fresh get_app_state before they can be resolved. Call get_app_state, then act in the same step.');
      }
      const el = state.elements.find((e) => e.index === index);
      if (!el) throw zerror('ELEMENT_UNAVAILABLE', `element ${index} is not in the latest state of this window; observe again and re-pick the index.`);
      const [ex, ey, ew, eh] = el.rect;
      if (ew <= 0 || eh <= 0) throw zerror('ELEMENT_UNAVAILABLE', `element ${index} has no drawable bounds (offscreen or collapsed).`);
      return { kind: 'element', index, el, x: Math.round(ex + ew / 2), y: Math.round(ey + eh / 2), screenshotX: 0, screenshotY: 0 };
    }
    if (!Number.isInteger(x) || !Number.isInteger(y)) {
      throw zerror('INTERNAL', 'coordinate target must be two integer pixels of the latest returned raster');
    }
    if (win && win.rect) {
      // reMona sözleşmesi: koordinat, pencerenin son karesinin pikselidir.
      // Önceki bir gözlem şart değil — pencere dikdörtgeni biliniyor; ama
      // raster boyutu dışına çıkan koordinat fail-closed reddedilir.
      const w = Number(win.rect[2]);
      const h = Number(win.rect[3]);
      if (x < 0 || y < 0 || x >= w || y >= h) {
        throw zerror('INTERNAL', `coordinate (${x}, ${y}) is outside the latest window raster ${w}x${h}; take a screenshot and pick from it`);
      }
      return { kind: 'coordinate', x: Number(win.rect[0]) + x, y: Number(win.rect[1]) + y, screenshotX: x, screenshotY: y };
    }
    return { kind: 'coordinate', x, y, screenshotX: x, screenshotY: y };
  }

  // zgeom - ztarget sonucu → gösterim geometrisi. Erişilebilirlik yolunda
  // gerçek pointer olmasa da hedefin EKRANDAKİ yeri gösterilir; öğe hedefli
  // eylemlerde kutu da taşınır. Öğe METNİ taşınmaz (ekrandaki içerik olabilir,
  // panel onu sızdırmamalı) — yalnız rol ve indeks.
  function zgeom(point) {
    if (!point || typeof point !== 'object') return null;
    if (point.kind === 'element' && point.el) {
      const rect = (point.el.rect || [0, 0, 0, 0]).map(Number).slice(0, 4);
      return {
        kind: 'element', x: point.x, y: point.y, rect,
        role: String(point.el.role || ''), index: Number(point.index) || 0,
      };
    }
    return hasScreenPoint(point.x, point.y)
      ? { kind: 'point', x: point.x, y: point.y } : null;
  }

  async function zensureForeground(app) {
    let fg = 0;
    try { fg = Number(await run('foreground_pid', {}, 10000)) || 0; } catch { fg = 0; }
    if (fg !== app.pid) {
      throw zerror('FOREGROUND_REQUIRED', `strategy "event" needs ${app.name} (pid ${app.pid}) to be frontmost; the foreground pid is ${fg || 'unknown'}. Target an element index instead — accessibility works on a background app.`);
    }
  }

  // Global fare/klavye girişi Windows'ta ÖN PLAN penceresine gider. Hedef
  // pencere önde değilse koordinat tıklaması üstteki pencereye, yazma da
  // yanlış uygulamaya düşer. Bu yüzden pointer/klavye yolundan önce pencereyi
  // öne getirip pid'i doğrularız; getirilemiyorsa fail-closed.
  async function zensureWindowForeground(app, win) {
    let fg = 0;
    try { fg = Number(await run('foreground_pid', {}, 10000)) || 0; } catch { fg = 0; }
    if (fg === app.pid) return;
    try { await run('focus_handle', { handle: Number(win.handle) }, 10000); } catch { /* aşağıda doğrulanır */ }
    await new Promise((r) => setTimeout(r, 120));
    try { fg = Number(await run('foreground_pid', {}, 10000)) || 0; } catch { fg = 0; }
    if (fg !== app.pid) {
      throw zerror('FOREGROUND_REQUIRED', `could not bring ${app.name} (pid ${app.pid}) to the foreground (foreground pid ${fg || 'unknown'}). Windows sends global mouse/keyboard input to the foreground window; bring the window forward yourself, or target an element index that uses an accessibility action.`);
    }
  }

  function zkeyTokens(chord) {
    const aliases = {
      return: 'enter', kp_enter: 'enter', control_l: 'ctrl', control_r: 'ctrl',
      control: 'ctrl', alt_l: 'alt', alt_r: 'alt', meta_l: 'alt', metaleft: 'alt',
      shift_l: 'shift', shift_r: 'shift', escape: 'esc', prior: 'pageup',
      next: 'pagedown', cmd: 'win', command: 'win', super: 'win', super_l: 'win', super_r: 'win',
    };
    return String(chord || '').split('+').map((raw) => {
      const t = raw.trim();
      const low = t.toLowerCase();
      return aliases[low] || t;
    }).filter(Boolean);
  }

  async function zstateFor(app, win) {
    return cuaStates.get(`${app.pid}|${Number(win.handle)}`) || null;
  }

  async function zreturnState(a, app, win) {
    if (!a || !a.return_state || a.return_state === 'none') return '';
    try {
      const st = await zobserve({ app_ref: { pid: app.pid }, window_id: Number(win.handle), disable_diffing: true });
      return '\n\n' + st.text;
    } catch (e) {
      return `\n\n[return_state unavailable: ${String((e && e.message) || e)}]`;
    }
  }

  async function zclickTarget(app, win, state, target, strategy, button, count, modifiers) {
    const point = ztarget(target, state, win);
    const mods = modifiers ? zkeyTokens(modifiers) : [];
    if (strategy === 'event') await zensureForeground(app);
    if (point.kind === 'element' && (strategy === 'auto' || strategy === 'a11y') && button === 'left' && count === 1 && mods.length === 0) {
      // Erişilebilirlik önce: öğenin DUYURDUĞU anlamsal eylemi kullan
      // (Invoke / Select / Toggle / Expand). Öğe anlamsal eylem sunmuyorsa
      // (veya strateji auto ve eylem başarısızsa) merkeze gerçek tıklama.
      const acts = (point.el.actions || []).map((x) => String(x).toLowerCase());
      const preferred = acts.includes('invoke') ? 'Invoke'
        : acts.includes('select') ? 'Select'
          : acts.includes('toggle') ? 'Toggle'
            : acts.includes('expandcollapse') ? 'Expand' : '';
      if (preferred) {
        try {
          await run('uia_act', {
            pid: app.pid, handle: Number(win.handle), index: point.index,
            act: 'perform', action: preferred, value: '', start: 0, length: 0, direction: '', amount: 0,
          }, 30000, zgeom(point));
          return { method: 'accessibility:' + preferred, point };
        } catch (e) {
          if (strategy === 'a11y') throw zmapBrokerError(e, false);
        }
      } else if (strategy === 'a11y') {
        throw zerror('ACTION_UNAVAILABLE', `element ${point.index} advertises no semantic action (actions: ${JSON.stringify(point.el.actions || [])}); strategy "a11y" refuses a coordinate click. Use strategy "auto" or an element that supports Invoke/Select/Toggle.`);
      }
    }
    // Pointer yolu: hedef pencere önde olmalı (aksi hâlde tıklama üstteki
    // pencereye gider). Semantik erişilebilirlik yolu bunu gerektirmez.
    await zensureWindowForeground(app, win);
    for (const m of mods) {
      const vk = vkForName(m);
      if (!vk) throw zerror('INTERNAL', 'unknown modifier: ' + m);
      await run('key_down', { vk }, 10000);
    }
    try {
      await run('click', { x: point.x, y: point.y, button, clicks: count }, 20000, zgeom(point));
    } finally {
      for (const m of mods.slice().reverse()) {
        const vk = vkForName(m);
        if (vk) { try { await run('key_up', { vk }, 10000); } catch { /* yut */ } }
      }
    }
    return { method: 'pointer', point };
  }

  async function cua(method, args) {
    const raw = String(method || '').trim().toLowerCase();
    const m = cuaName(raw);
    const a = cuaArgs(raw, args);
    zcheckAlive();
    if (m === 'list_apps') {
      return { apps: await zlistApps() };
    }
    if (m === 'list_windows') {
      const app = await zresolveApp(a.app_ref);
      const all = (await zwindowsAll()).filter((r) => Number(r.pid) === app.pid && r.visible === true
        && Number(r.rect && r.rect[2]) >= 60 && Number(r.rect && r.rect[3]) >= 40);
      const usable = all.filter((r) => !zisShellWindow(r));
      const titled = usable.filter((r) => String(r.title || '').trim());
      const rows = (titled.length ? titled : (usable.length ? usable : all))
        .slice().sort((x, y) => zwindowScore(y) - zwindowScore(x));
      return rows.map((r, i) => ({
        window_id: Number(r.handle),
        title: String(r.title || ''),
        subrole: null,
        bounds: r.rect.map(Number),
        main: i === 0,
        focused: r.foreground === true,
        onscreen: true,
        minimized: r.minimized === true,
        index: i,
      }));
    }
    if (m === 'get_app_state') {
      return await zobserve(a);
    }
    if (m === 'request_access') {
      let usable = true;
      let detail = '';
      try {
        const raw = String(await run('windows_all', {}, 15000) || '[]');
        JSON.parse(raw);
      } catch (e) {
        usable = false;
        detail = String((e && e.message) || e).slice(0, 160);
      }
      return {
        ready: usable,
        accessibility: usable ? 'granted' : 'denied',
        screenRecording: usable ? 'granted' : 'denied',
        platform: 'windows',
        ...(detail ? { message: detail } : {}),
      };
    }
    if (m === 'stop_computer_control') {
      const reason = String(a.reason || 'the model called stop_computer_control');
      panic(reason);
      return { stopped: true, reason, status: status() };
    }

    // ── masaüstü (sky) yüzeyi ─────────────────────────────────────────────────
    // `get_window_state` masaüstü gözlem aracıdır: varsayılan olarak YALNIZ
    // kare döner (erişilebilirliği zayıf masaüstü uygulamaları için doğru
    // varsayılan), `include_text` ağacı da ekler.
    if (m === 'get_window') {
      const id = Math.round(Number(a.window_id != null ? a.window_id : a.id) || 0);
      if (!id) throw zerror('INTERNAL', 'get_window needs window_id from list_windows or list_apps');
      zwinCache.at = 0;
      const rows = await zwindowsAll();
      const row = rows.find((r) => Number(r.handle) === id && r.visible === true);
      if (!row) {
        throw zerror('STALE_STATE', `window ${id} is no longer open; call list_windows and pick a fresh window_id.`);
      }
      return {
        window_id: Number(row.handle),
        title: String(row.title || ''),
        bounds: row.rect.map(Number),
        pid: Number(row.pid),
        app: {
          pid: Number(row.pid),
          name: String(row.product || row.process || ('pid ' + row.pid)),
          bundle_id: String(row.path || ''),
        },
      };
    }

    if (m === 'get_window_state') {
      const app = await zresolveApp(a.app_ref);
      const win = await zresolveWindow(app, Math.round(Number(a.window_id) || app.window_id || 0));
      await zassertAllowed(app, win, m);
      const wantShot = a.include_screenshot !== false;
      const wantText = a.include_text === true;
      const key = `${app.pid}|${Number(win.handle)}`;
      let stateId = null;
      let shotId = '';
      let accessibility = null;
      if (wantText) {
        const st = await zobserve({
          app_ref: { pid: app.pid }, window_id: Number(win.handle),
          include_screenshot: false, disable_diffing: true,
        });
        stateId = st.state_id;
        shotId = (zshots.get(key) || {}).id || '';
        accessibility = zaccessibility(st.elements);
        const focused = st.elements.find((e) => e.focused === true) || null;
        if (focused) {
          try {
            const rawSel = String(await run('uia_act', {
              pid: app.pid, handle: Number(win.handle), index: focused.index,
              act: 'selection', value: '', start: 0, length: 0, action: '', direction: '', amount: 0,
            }, 15000) || '');
            const parsedSel = JSON.parse(rawSel);
            if (parsedSel && typeof parsedSel.text === 'string') accessibility.selected_text = parsedSel.text || null;
          } catch { /* seçim okunamadı: alan null kalır, ağaç yine geçerli */ }
        }
      } else {
        shotId = 'p' + (++zshotSeq);
        zshots.set(key, { id: shotId, at: Date.now(), rect: win.rect.map(Number), handle: Number(win.handle) });
      }
      const screenshots = [];
      if (wantShot) {
        let b64 = '';
        try {
          b64 = String(await run('shot_window', { handle: Number(win.handle), format: 'jpeg', quality: 70 }, 45000) || '');
        } catch {
          try {
            b64 = String(await run('shot', {
              x: Number(win.rect[0]), y: Number(win.rect[1]),
              w: Number(win.rect[2]), h: Number(win.rect[3]), format: 'jpeg', quality: 70,
            }, 60000) || '');
          } catch { b64 = ''; }
        }
        if (b64) {
          screenshots.push({
            id: shotId,
            url: 'data:image/jpeg;base64,' + b64,
            width: Number(win.rect[2]), height: Number(win.rect[3]),
            originX: 0, originY: 0, zIndex: 0,
          });
        }
        const extra = await ztransientShots(app, win, shotId || ('p' + zshotSeq), 3);
        for (const s of extra) screenshots.push(s);
      }
      return {
        window: {
          id: Number(win.handle),
          app: { pid: app.pid, name: app.name, bundle_id: app.bundle_id },
          title: String(win.title || ''),
        },
        screenshots,
        accessibility,
        state_id: stateId,
        screenshot_id: shotId,
        action_sent: false,
        dispatch_status: 'not_sent',
      };
    }

    if (m === 'activate_window') {
      const app = await zresolveApp(a.app_ref
        || (a.pid != null ? { pid: Math.round(Number(a.pid) || 0) } : undefined));
      const win = await zresolveWindow(app, Math.round(Number(a.window_id) || app.window_id || 0));
      await zassertAllowed(app, win, m);
      let ok = '0';
      try { ok = String(await run('focus_handle', { handle: Number(win.handle) }, 15000) || '0'); }
      catch (e) { throw zmapBrokerError(e, false); }
      if (String(ok) !== '1') {
        throw zerror('FOREGROUND_REQUIRED',
          `could not bring ${app.name} to the foreground — Windows refused the foreground switch. `
          + 'Element-index and set_value paths still work on a background window.',
          false);
      }
      return {
        ok: true,
        window: { window_id: Number(win.handle), title: String(win.title || '') },
        action_sent: false,
        dispatch_status: 'sent',
      };
    }

    if (m === 'launch_app') {
      const target = String(a.app == null ? '' : a.app).trim();
      if (!target) {
        throw zerror('INTERNAL',
          'launch_app needs app = an app id/path returned by list_apps, or an explicit .exe path');
      }
      const base = (target.replace(/\\/g, '/').split('/').pop() || '').replace(/\.exe$/i, '');
      if (base && denyReasonForProcess(base)) {
        throw zdeny(base, 'başlatılması', m);
      }
      try { await run('launch', { target }, 30000); } catch (e) { throw zmapBrokerError(e, false); }
      zwinCache.at = 0;
      return { ok: true, launched: target, action_sent: false, dispatch_status: 'sent' };
    }

    // ── eylemler: app + window + (gerekliyse) son gözlem ────────────────
    const app = await zresolveApp(a.app_ref);
    const win = await zresolveWindow(app, Math.round(Number(a.window_id) || app.window_id || 0));
    // masaüstü güvenlik kapısı: terminal / güvenlik ürünü / parola yöneticisi /
    // kendi arayüzümüz hedefse eylem YÜRÜTÜCÜDE reddedilir, model metniyle
    // değil.
    await zassertAllowed(app, win, m);
    const state = await zstateFor(app, win);
    zcheckShot(a, state);
    const strategy = String(a.strategy || 'auto').toLowerCase();
    const button = String(a.mouse_button || 'left').toLowerCase();
    const count = Math.max(1, Math.min(3, Number(a.click_count) || 1));
    let receipt = null;

    if (m === 'left_click') {
      if (!['left', 'right', 'middle'].includes(button)) throw zerror('INTERNAL', 'mouse_button must be left, right or middle');
      if (!['auto', 'a11y', 'event'].includes(strategy)) throw zerror('INTERNAL', 'strategy must be auto, a11y or event');
      try {
        receipt = await zclickTarget(app, win, state, a.target, strategy, button, count, a.modifiers);
      } catch (e) {
        throw zmapBrokerError(e, true);
      }
    } else if (m === 'left_click_drag') {
      const from = ztarget(a.from_target, state, win);
      const to = ztarget(a.to, state, win);
      // Sürükleme her zaman global pointer girişidir: hedef pencere önde olmalı.
      await zensureWindowForeground(app, win);
      try {
        await run('drag', { x: from.x, y: from.y, tx: to.x, ty: to.y, button: 'left', steps: 14 }, 30000);
      } catch (e) {
        throw zmapBrokerError(e, true);
      }
      receipt = { from: { x: from.x, y: from.y }, to: { x: to.x, y: to.y }, method: 'pointer' };
    } else if (m === 'scroll') {
      const dir = String(a.scroll_direction || '').toLowerCase();
      if (!['up', 'down', 'left', 'right'].includes(dir)) throw zerror('INTERNAL', 'scroll_direction must be up, down, left or right');
      const amount = Math.max(0, Math.min(100, Number(a.scroll_amount == null ? 1 : a.scroll_amount) || 0));
      const point = ztarget(a.target, state, win);
      let method = 'wheel';
      // event stratejisi erişilebilirlik desenini KULLANMAZ; doğrudan tekerlek.
      if (point.kind === 'element' && point.index && strategy !== 'event') {
        try {
          const raw = String(await run('uia_act', {
            pid: app.pid, handle: Number(win.handle), index: point.index,
            act: 'scroll', action: '', value: '', start: 0, length: 0, direction: dir, amount,
          }, 30000, zgeom(point)) || '');
          let ok = false;
          try { ok = JSON.parse(raw).ok === true; } catch { ok = false; }
          if (ok) method = 'accessibility:Scroll';
        } catch (e) {
          if (strategy === 'a11y') throw zmapBrokerError(e, true);
        }
      }
      if (method === 'wheel') {
        await zensureWindowForeground(app, win);
        const unit = 120 * Math.max(1, amount);
        const dx = dir === 'left' ? -unit : dir === 'right' ? unit : 0;
        const dy = dir === 'up' ? unit : dir === 'down' ? -unit : 0;
        try { await run('scroll', { x: point.x, y: point.y, dx, dy }, 20000); } catch (e) { throw zmapBrokerError(e, true); }
      }
      receipt = { direction: dir, amount, method };
    } else if (m === 'type') {
      const text = String(a.text == null ? '' : a.text);
      if (!text) throw zerror('INTERNAL', 'type requires text');
      if (a.target != null) {
        // Hedefi GERÇEK tıklamayla odakla: semantik Invoke bir düğmeyi
        // tetikler, yazı alanını odaklamaz.
        try { await zclickTarget(app, win, state, a.target, 'focus', 'left', 1, ''); }
        catch (e) { throw zmapBrokerError(e, true); }
      } else {
        await zensureWindowForeground(app, win);
      }
      try { await run('type', { text }, 60000); } catch (e) { throw zmapBrokerError(e, true); }
      receipt = { chars: [...text].length };
    } else if (m === 'set_value') {
      if (typeof a.value !== 'string') throw zerror('INTERNAL', 'set_value requires a string value');
      const point = ztarget(a.target, state, win);
      if (point.kind !== 'element') throw zerror('NOT_SETTABLE', 'set_value needs an element target; coordinates cannot name a field');
      try {
        await run('uia_act', {
          pid: app.pid, handle: Number(win.handle), index: point.index,
          act: 'set_value', value: a.value, start: 0, length: 0, action: '', direction: '', amount: 0,
        }, 30000, zgeom(point));
      } catch (e) { throw zmapBrokerError(e, true); }
      receipt = { value_chars: [...a.value].length };
    } else if (m === 'select_text') {
      const point = ztarget(a.target, state, win);
      if (point.kind !== 'element') throw zerror('NOT_SELECTABLE', 'select_text needs an element target');
      let start = 0;
      let length = 0;
      if (Array.isArray(a.text_range) && a.text_range.length >= 1) {
        start = Math.max(0, Math.round(Number(a.text_range[0]) || 0));
        length = Math.max(0, Math.round(Number(a.text_range[1]) || 0));
      } else {
        // reMona: aralık verilmezse tüm değer seçilir.
        try {
          const raw = String(await run('uia_act', {
            pid: app.pid, handle: Number(win.handle), index: point.index,
            act: 'value', value: '', start: 0, length: 0, action: '', direction: '', amount: 0,
          }, 20000) || '');
          const v = JSON.parse(raw);
          length = [...String(v.value || '')].length;
        } catch { length = 0; }
      }
      try {
        await run('uia_act', {
          pid: app.pid, handle: Number(win.handle), index: point.index,
          act: 'select_text', value: '', start, length, action: '', direction: '', amount: 0,
        }, 30000, zgeom(point));
      } catch (e) { throw zmapBrokerError(e, true); }
      receipt = { range: [start, length] };
    } else if (m === 'key') {
      // masaüstü keysym adları (`KP_0`, `Numpad_Add`, `greater`, boşluklu `+`)
      // ÖNCE çözülür; kalan adlar mevcut yerel tabloya düşer.
      const chord = parseKeyChord(a.text);
      const parsed = chord.names.length ? chord.names
        : String(a.text == null ? '' : a.text).split('+').map((t) => t.trim()).filter(Boolean);
      const tokens = parsed.map((t) => zkeyTokens(t)[0] || t);
      zassertChord(tokens, a.text);
      if (!tokens.length) throw zerror('INTERNAL', 'key requires a key or chord, e.g. "Return", "ctrl+c"');
      const vks = tokens.map((t) => vkForName(t));
      if (vks.some((v) => !v)) {
        const bad = tokens.filter((t, i) => !vks[i]);
        throw zerror('INTERNAL', 'unknown key(s): ' + bad.join(', '));
      }
      if (a.target != null) {
        try { await zclickTarget(app, win, state, a.target, 'focus', 'left', 1, ''); }
        catch (e) { throw zmapBrokerError(e, true); }
      } else {
        await zensureWindowForeground(app, win);
      }
      const repeat = Math.max(1, Math.min(50, Number(a.repeat) || 1));
      const holdMs = Number(a.hold_seconds);
      if (Number.isFinite(holdMs) && holdMs > 0) {
        try { await run('hold', { keys: vks, ms: Math.min(60000, Math.round(holdMs * 1000)) }, 70000); }
        catch (e) { throw zmapBrokerError(e, true); }
      } else if (vks.length === 1) {
        try { await run('key', { vk: vks[0], presses: repeat }, 30000); }
        catch (e) { throw zmapBrokerError(e, true); }
      } else {
        try {
          for (let i = 0; i < repeat; i++) await run('hotkey', { keys: vks }, 30000);
        } catch (e) { throw zmapBrokerError(e, true); }
      }
      receipt = { text: tokens.join('+'), repeat };
    } else if (m === 'perform_action') {
      const action = String(a.action_name || a.actionName || '').trim();
      if (!action) throw zerror('ACTION_UNAVAILABLE', 'perform_action needs an action advertised by the element; do not guess one');
      const point = ztarget(a.target, state, win);
      if (point.kind !== 'element') throw zerror('ACTION_UNAVAILABLE', 'perform_action needs an element target');
      // masaüstü `perform_secondary_action` etiketleri: "Scroll Up/Down/Left/
      // Right" gerçek Scroll desenine, "Raise"/"SetFocus" odak yoluna gider.
      // Etiket eşleşmesi BÜYÜK/küçük harf ve boşluk duyarsızdır.
      const label = action.toLowerCase().replace(/[\s_-]+/g, '');
      const scrollDir = label === 'scrollup' ? 'up' : label === 'scrolldown' ? 'down'
        : label === 'scrollleft' ? 'left' : label === 'scrollright' ? 'right' : '';
      if (scrollDir) {
        try {
          await run('uia_act', {
            pid: app.pid, handle: Number(win.handle), index: point.index,
            act: 'scroll', action: '', value: '', start: 0, length: 0, direction: scrollDir, amount: 1,
          }, 30000, zgeom(point));
        } catch (e) { throw zmapBrokerError(e, true); }
        return {
          ok: true,
          app: { pid: app.pid, name: app.name, bundle_id: app.bundle_id },
          window: { window_id: Number(win.handle), title: String(win.title || '') },
          action,
          state_id: state ? state.id : undefined,
          action_sent: true,
          dispatch_status: 'sent',
        };
      }
      if (label === 'raise' || label === 'setfocus') {
        try {
          await run('uia_act', {
            pid: app.pid, handle: Number(win.handle), index: point.index,
            act: 'focus', action: '', value: '', start: 0, length: 0, direction: '', amount: 0,
          }, 30000, zgeom(point));
        } catch (e) { throw zmapBrokerError(e, true); }
        receipt = { action };
      } else {
      try {
        await run('uia_act', {
          pid: app.pid, handle: Number(win.handle), index: point.index,
          act: 'perform', action, value: '', start: 0, length: 0, direction: '', amount: 0,
        }, 30000, zgeom(point));
      } catch (e) { throw zmapBrokerError(e, true); }
      receipt = { action };
      }
    } else if (m === 'paste') {
      const text = String(a.text == null ? '' : a.text);
      if (!text) throw zerror('INTERNAL', 'paste requires text');
      if (a.target != null) {
        try { await zclickTarget(app, win, state, a.target, 'focus', 'left', 1, ''); }
        catch (e) { throw zmapBrokerError(e, true); }
      } else {
        await zensureWindowForeground(app, win);
      }
      try { await run('paste', { text, wait: 350 }, 30000); }
      catch (e) { throw zmapBrokerError(e, true); }
      receipt = { chars: [...text].length, format: String(a.format || 'text') };
    } else {
      throw zerror('INTERNAL', `unknown computer-use tool: ${method}`);
    }

    if (receipt && a.return_state && a.return_state !== 'none') {
      receipt.return_state = await zreturnState(a, app, win);
    }
    return {
      ok: true,
      app: { pid: app.pid, name: app.name, bundle_id: app.bundle_id },
      window: { window_id: Number(win.handle), title: String(win.title || '') },
      ...receipt,
      state_id: state ? state.id : undefined,
      action_sent: true,
      dispatch_status: 'sent',
    };
  }

  return {
    supported: IS_WIN,
    stop,

    // Masaüstü otomasyon yüzeyi (14 ana araç). Tek giriş: cua(method, args).
    cua,
    cuaReadTools: Z_READ,

    // Görünürlük ve geri alma yüzeyleri. `onActivity` her eylemde bir olay
    // verir; `status` o anın anlık görüntüsüdür; `panic` kullanıcı denetimi
    // anında geri alır (süreç ölür + sonraki her eylem net sebeple düşer).
    onActivity,
    status,
    panic,
    resume,

    async screenInfo() {
      const [screens, cursor, foreground] = await Promise.all([
        run('screens', {}, 20000),
        run('cursor', {}, 20000),
        run('foreground', {}, 20000),
      ]);
      const s = screenOf(screens);
      const [cx, cy] = String(cursor || '0,0').split(',').map((n) => Number(n) || 0);
      return { screen: s, cursor: { x: cx, y: cy }, activeWindow: String(foreground || '') };
    },

    async listWindows() {
      const raw = await run('windows', {}, 20000);
      let list = [];
      try { list = JSON.parse(String(raw || '[]')); } catch { list = []; }
      return list.filter((w) => w && typeof w === 'object' && w.title);
    },

    async mouseMove(x, y, opts = {}) {
      const where = targetOf(x, y, opts);
      // targetOf koordinat bulamazsa imleci 'olduğu yerde bırak' demek ister;
      // ama gönderilecek nokta yoktur ve eskiden (-1,-1) gidiyordu — imleç
      // sessizce sol üst köşeye park ediyordu. Sessiz yanlış > açık hata.
      if (where.via === 'cursor') {
        throw new Error('mouse_move için x ve y gerekli (ya da ref/name ile hedef verin)');
      }
      await run('move', { x: where.x, y: where.y }, 20000);
      return { x: where.x, y: where.y, via: where.via, ref: where.ref || null, note: where.note };
    },

    async mouseClick(x, y, opts = {}) {
      const button = String(opts.button || 'left').toLowerCase();
      if (!BUTTONS.has(button)) throw new Error('geçersiz fare düğmesi: ' + button);
      const clicks = Math.max(1, Math.min(3, Number(opts.clicks) || 1));
      const where = targetOf(x, y, opts);
      await run('click', { x: where.x, y: where.y, button, clicks }, 20000);
      bumpRefs();
      return {
        where: where.via === 'cursor' ? null : { x: where.x, y: where.y },
        via: where.via,
        ref: where.ref || null,
        name: where.name || '',
        button,
        clicks,
        note: where.note,
      };
    },

    async mouseDrag(x, y, toX, toY, opts = {}) {
      const button = String(opts.button || 'left').toLowerCase();
      if (!BUTTONS.has(button)) throw new Error('geçersiz fare düğmesi: ' + button);
      const from = targetOf(x, y, { ref: opts.from_ref || opts.ref, frame: opts.frame });
      const to = targetOf(toX, toY, { ref: opts.to_ref, frame: opts.frame });
      // Hata, modelin DÜZELTEBİLECEĞİ adı söyler: hangi alan eksikse o.
      if (to.via === 'cursor') {
        throw new Error('mouse_drag için to_x ve to_y gerekli (ya da to_ref ile hedef verin)');
      }
      if (from.via === 'cursor') {
        throw new Error('mouse_drag için başlangıç gerekli: x/y, ref ya da from_ref');
      }
      await run('drag', { x: from.x, y: from.y, tx: to.x, ty: to.y, button, steps: 14 }, 25000);
      bumpRefs();
      return { from: { x: from.x, y: from.y }, to: { x: to.x, y: to.y }, via: from.via + '→' + to.via, button };
    },

    async mouseScroll(x, y, dx, dy, opts = {}) {
      const ddx = Math.max(-2000, Math.min(2000, Math.round(Number(dx) || 0)));
      const ddy = Math.max(-2000, Math.min(2000, Math.round(Number(dy) || 0)));
      const hasPoint = Number.isFinite(Number(x)) || Number.isFinite(Number(y));
      const o = opts && typeof opts === 'object' ? opts : {};
      const hasRef = o.ref != null || Boolean(o.name);
      if (!hasPoint && !hasRef && !ddx && !ddy) throw new Error('mouse_scroll için x, y ya da dx/dy gerekli');
      let where = { x: -1, y: -1, via: 'cursor' };
      if (hasRef) where = targetOf(null, null, { ref: o.ref, name: o.name });
      else if (hasPoint) where = targetOf(x, y, { frame: o.frame });
      await run('scroll', { x: where.x, y: where.y, dx: ddx, dy: ddy }, 20000);
      bumpRefs();
      return { dx: ddx, dy: ddy, where: where.via === 'cursor' ? null : { x: where.x, y: where.y }, via: where.via };
    },

    async clipboardGet() {
      return String(await run('clipboard_get', {}, 20000) || '');
    },

    async clipboardSet(text) {
      await run('clipboard_set', { text: String(text == null ? '' : text) }, 20000);
      return { chars: String(text == null ? '' : text).length };
    },

    async launch(target) {
      const t = String(target || '').trim();
      if (!t) throw new Error('launch için target gerekli');
      if (/^[a-z][a-z0-9+.-]*:\/\//i.test(t) && !/^https?:\/\//i.test(t)) {
        throw new Error('yalnız http(s) bağlantıları ya da yerel uygulama/yol açılabilir: ' + t.slice(0, 80));
      }
      await run('launch', { target: t }, 30000);
      return { target: t };
    },
    async typeText(text, opts = {}) {
      const s = String(text == null ? '' : text);
      if (!s) throw new Error('type_text için text gerekli');
      if ([...s].length > MAX_TYPED_CHARS) {
        throw new Error(`metin ${[...s].length} karakter (tavan ${MAX_TYPED_CHARS}); daha küçük parçalar halinde gönderin`);
      }
      const o = opts && typeof opts === 'object' ? opts : {};
      let via = 'focus';
      if (o.ref != null || o.name) {
        // Hedef öğeye önce tıkla: yazı nereye gideceği belli olsun.
        const where = targetOf(null, null, { ref: o.ref, name: o.name });
        await run('click', { x: where.x, y: where.y, button: 'left', clicks: 1 }, 20000);
        via = where.via;
        bumpRefs();
      }
      await run('type', { text: s }, 60000);
      return { chars: [...s].length, via };
    },

    

    async keyPress(key, presses) {
      const vk = vkForName(key);
      if (!vk) throw new Error('bilinmeyen tuş: ' + String(key));
      const n = Math.max(1, Math.min(50, Number(presses) || 1));
      await run('key', { vk, presses: n }, 30000);
      return { key: String(key), presses: n };
    },

    async keyHotkey(keys, opts = {}) {
      const list = (Array.isArray(keys) ? keys : []).map(String).filter(Boolean);
      if (!list.length) throw new Error('key_hotkey için keys gerekli, ör. ["ctrl","c"]');
      if (list.length > 4) throw new Error('key_hotkey en fazla 4 tuş destekler');
      const vks = [];
      for (const k of list) {
        const vk = vkForName(k);
        if (!vk) throw new Error('bilinmeyen tuş: ' + k);
        vks.push(vk);
      }
      const o = opts && typeof opts === 'object' ? opts : {};
      let via = '';
      if (o.ref != null || o.name) {
        const where = targetOf(null, null, { ref: o.ref, name: o.name });
        await run('click', { x: where.x, y: where.y, button: 'left', clicks: 1 }, 20000);
        via = where.via;
        bumpRefs();
      }
      await run('hotkey', { keys: vks }, 30000);
      return { keys: list, via };
    },

    async windowOp(action, target) {
      const act = String(action || '').toLowerCase();
      if (!['focus', 'minimize', 'maximize', 'restore', 'close'].includes(act)) {
        throw new Error('window_action focus/minimize/maximize/restore/close olmalı');
      }
      const handle = Number(target && target.handle) || 0;
      const title = String((target && target.title) || '');
      if (!handle && !title) throw new Error('window_action için title veya handle gerekli');
      const raw = await run('window', { action: act, handle, title }, 20000);
      if (String(raw) !== '1') throw new Error('pencere bulunamadı: ' + (title || '#' + handle));
      return { action: act, handle, title };
    },

    // elements - UIA ağacını okur ve NUMARALI ref tablosu üretir. Model artık
    // koordinat tahmin etmek zorunda değil: numarayı seçer.
    async elements(opts = {}) {
      const o = opts && typeof opts === 'object' ? opts : {};
      const scope = ['foreground', 'window', 'point', 'all'].includes(String(o.scope || 'foreground'))
        ? String(o.scope || 'foreground') : 'foreground';
      const limit = Math.max(1, Math.min(200, Number(o.limit) || 60));
      const interactive = String(o.filter || 'interactive') !== 'all';
      const point = scope === 'point' ? asPoint(o.x, o.y) : null;
      if (scope === 'point' && !point) throw new Error('scope:"point" için x ve y gerekli');
      const params = {
        scope,
        handle: Number(o.handle) || 0,
        title: String(o.title || ''),
        px: point ? point.x : 0,
        py: point ? point.y : 0,
        interactive,
        limit,
      };
      const raw = String(await run('uia', params, 30000) || '');
      let parsed;
      try { parsed = JSON.parse(raw); } catch { parsed = null; }
      if (!parsed || parsed.ok !== true) {
        throw new Error('arayüz ağacı okunamadı: ' + String((parsed && parsed.error) || raw.slice(0, 140)));
      }
      // Yeni liste = yeni damga: eski ref'ler artık geçersiz.
      refStamp += 1;
      refStore.clear();
      const items = [];
      for (const it of parsed.items || []) {
        const ref = 'e' + (items.length + 1);
        const entry = {
          ref,
          name: String(it.name || ''),
          role: String(it.role || ''),
          id: String(it.id || ''),
          rect: Array.isArray(it.rect) ? it.rect.map(Number) : [0, 0, 0, 0],
          password: it.password === true,
          enabled: it.enabled !== false,
          focusable: it.focusable === true,
          offscreen: it.offscreen === true,
          stamp: refStamp,
        };
        refStore.set(ref, entry);
        items.push(entry);
      }
      return {
        window: parsed.window || null,
        scope,
        filter: interactive ? 'interactive' : 'all',
        visited: Number(parsed.visited) || 0,
        ms: Number(parsed.ms) || 0,
        truncated: parsed.truncated === true,
        stamp: refStamp,
        items,
      };
    },

    // signature - ekranın değişim imzası. Eylemden ÖNCE ve SONRA alınıp
    // diffState ile karşılaştırılır; kare modele gönderilmez.
    async signature() {
      const info = await this.screenInfo();
      const s = info.screen;
      const raw = String(await run('sig', { x: s.x, y: s.y, w: s.width, h: s.height }, 30000) || '');
      const sig = parseSig(raw);
      if (!sig) throw new Error('değişim imzası okunamadı: ' + raw.slice(0, 120));
      return sig;
    },

    // C9 — bölge büyütme: küçük yazıyı/ikonu okumak için.
    //
    // DEĞİŞMEZ KURAL: zoom karesi ASLA yeni bir koordinat çerçevesi DEĞİLDİR.
    // Her bölge farklı oranda büyür; kare başına ölçek ajanın kafasında birikir
    // ve yanlış piksele tıklar. Tıklama yine screen/shot çerçevesinde verilir.
    // (Messages computer.py: "the zoom image itself is never a coordinate frame".)
    async zoom(region, opts = {}) {
      const o = opts && typeof opts === 'object' ? opts : {};
      const info = await this.screenInfo();
      const frame = String(o.frame || 'screen').toLowerCase() === 'shot' ? 'shot' : 'screen';
      const scale = frame === 'shot' ? (state.frame && state.frame.scale) || 0 : 1;
      // Bölgeyle alınmış karede çerçevenin köşesi 0,0 değildir; zoom bölgesi
      // de aynı kökene göre çevrilmeli.
      const origin = frame === 'shot' ? (state.frame && state.frame.origin) || null : null;

      const rect = normalizeZoom(region, info.screen, frame, scale, origin);
      const px = rect.width * rect.height;
      if (px > MAX_CAPTURE_PIXELS) {
        throw new Error(
          `zoom bölgesi ${px} piksel (tavan ${MAX_CAPTURE_PIXELS}); daha küçük bir region verin`
        );
      }

      let format = String(o.format || '').toLowerCase();
      if (format === 'jpg') format = 'jpeg';
      if (format !== 'png' && format !== 'jpeg') format = 'png';
      const quality = Math.max(1, Math.min(100, Number(o.quality) || 85));

      const size = zoomTargetSize(rect.width, rect.height);

      let b64 = '';
      try {
        b64 = String(await run('shot_zoom', {
          x: rect.x, y: rect.y, w: rect.width, h: rect.height,
          format, quality, outW: size.width, outH: size.height,
        }, 60000) || '');
      } catch (e) {
        throw new Error(
          `zoom yakalanamadı (${rect.width}x${rect.height} @${rect.x},${rect.y}) — ` +
          `masaüstü pikselleri okunamadı. Teknik: ${String((e && e.message) || e).slice(0, 120)}`
        );
      }
      if (!b64) throw new Error('zoom yakalanamadı (boş görüntü)');

      let mime = format === 'jpeg' ? 'image/jpeg' : 'image/png';
      if (format === 'png' && Buffer.from(b64, 'base64').length > PNG_JPEG_FALLBACK) {
        const j = String(await run('shot_zoom', {
          x: rect.x, y: rect.y, w: rect.width, h: rect.height,
          format: 'jpeg', quality, outW: size.width, outH: size.height,
        }, 60000) || '');
        if (j && j.length < b64.length) {
          b64 = j;
          mime = 'image/jpeg';
        }
      }

      const data = Buffer.from(b64, 'base64');
      if (data.length > MAX_IMAGE_BYTES) {
        throw new Error(
          `zoom görüntüsü ${(data.length / 1048576).toFixed(1)} MB (tavan ${MAX_IMAGE_BYTES / 1048576} MB); ` +
          'daha küçük bir bölge verin'
        );
      }

      // state.frame DEĞİŞMEZ: zoom çerçeveyi kaydırmaz (C9 kabul ölçütü).
      return {
        mime,
        ext: mime === 'image/jpeg' ? 'jpg' : 'png',
        data,
        width: size.width,
        height: size.height,
        zoom: Math.round(size.zoom * 100) / 100,
        frame,
        region: rect,
        screen: info.screen,
        cursor: info.cursor,
        note: `zoom ×${Math.round(size.zoom * 100) / 100} (${rect.width}×${rect.height} → ` +
          `${size.width}×${size.height}); bu kare YALNIZ okumak içindir, tıklama koordinatları ` +
          `${frame} çerçevesinde verilir`,
      };
    },
    // C11b — pencere yakalama: ÖRTÜK/arka plan penceresinin içeriğini okur.
    // PrintWindow(PW_RENDERFULLCONTENT) ile çizilir. Başarısız olursa ekrandan
    // kopyalanır ve DURUM SÖYLENİR — sessiz siyah kare dönmek, ajanı "pencere boş"
    // sanıp yanlış eyleme iter.
    async captureWindow(o) {
      const opts = o && typeof o === 'object' ? o : {};
      let handle = Math.round(Number(opts.handle) || 0);
      const title = opts.title == null ? '' : String(opts.title);

      if (!handle && title) {
        handle = Math.round(Number(await run('find_window', { handle: 0, title }, 15000)) || 0);
        if (!handle) {
          let near = '';
          try {
            const wins = await this.listWindows();
            near = wins.slice(0, 12).map((w) => '"' + w.title + '"').join(', ');
          } catch { near = ''; }
          throw new Error(
            'pencere bulunamadı: ' + JSON.stringify(title) +
            (near ? '; açık pencereler: ' + near : '; açık pencereler okunamadı')
          );
        }
      }
      if (!handle) throw new Error('pencere yakalamak için handle ya da title gerekli');

      let format = String(opts.format || '').toLowerCase();
      if (format === 'jpg') format = 'jpeg';
      if (format !== 'png' && format !== 'jpeg') format = 'png';
      const quality = Math.max(1, Math.min(100, Number(opts.quality) || 85));

      const rawRect = String(await run('window_rect', { handle }, 15000) || '');
      const m = /^(-?\d+),(-?\d+),(-?\d+),(-?\d+)$/.exec(rawRect.trim());
      if (!m) throw new Error('pencere dikdörtgeni okunamadı: ' + rawRect.slice(0, 80));
      const rect = {
        x: Number(m[1]), y: Number(m[2]),
        width: Number(m[3]) - Number(m[1]), height: Number(m[4]) - Number(m[2]),
      };
      if (rect.width < 1 || rect.height < 1) {
        throw new Error(`pencere boş ya da küçültülmüş (${rect.width}x${rect.height})`);
      }
      if (rect.width * rect.height > MAX_CAPTURE_PIXELS) {
        throw new Error(
          `pencere ${rect.width}x${rect.height} (tavan ${MAX_CAPTURE_PIXELS} piksel); ` +
          'region ile bir bölümünü alın'
        );
      }

      let b64 = '';
      let warning = '';
      try {
        b64 = String(await run('shot_window', { handle, format, quality }, 45000) || '');
      } catch (e) {
        const why = String((e && e.message) || e).slice(0, 120);
        b64 = String(await run('shot', {
          x: rect.x, y: rect.y, w: rect.width, h: rect.height, format, quality,
        }, 60000) || '');
        warning = 'PrintWindow başarısız (' + why + '); ekrandan kopyalandı — ' +
          'pencere örtükse içerik eksik olabilir';
      }
      if (!b64) throw new Error('pencere yakalanamadı (boş görüntü)');

      const data = Buffer.from(b64, 'base64');
      if (data.length > MAX_IMAGE_BYTES) {
        throw new Error(
          `görüntü ${(data.length / 1048576).toFixed(1)} MB (tavan ${MAX_IMAGE_BYTES / 1048576} MB); ` +
          'format:"jpeg" kullanın'
        );
      }

      const mime = format === 'jpeg' ? 'image/jpeg' : 'image/png';
      // Pencere karesi KOORDİNAT ÇERÇEVESİ DEĞİLDİR: koordinatlar yine EKRAN
      // pikselidir (state.frame'e dokunulmaz), tıklama screen çerçevesinde verilir.
      return {
        mime,
        ext: mime === 'image/jpeg' ? 'jpg' : 'png',
        data,
        width: rect.width,
        height: rect.height,
        frame: { w: rect.width, h: rect.height, scale: 1, mode: 'native' },
        window: { handle, title, rect },
        note: warning ? ' (' + warning + ')' : '',
      };
    },
    // capture - ekranı PNG/JPEG olarak yakalar ve base64 döndürür. `region`
    // verilmezse tüm sanal masaüstü. `format` png|jpeg, `quality` 1-100.
    //
    // `scale` (C2): "raw" (varsayılan) bugünkü davranıştır — koordinat çerçevesi
    // değişmez. "auto" kareyi FRAME_TARGETS'e sığacak kadar küçültür; dönen
    // `frame` alanı modelin koordinat vereceği çerçeveyi söyler. Model "shot"
    // çerçevesinde koordinat verir, sunucu 1/scale ile fiziksel piksele çevirir.
    // `mark` (C5): elements ref kutularını kareye NUMARALI çizer (Set-of-Mark).
    async capture(opts = {}) {
      const o = opts && typeof opts === 'object' ? opts : {};
      // C11b: hedef seçimi. "window" kendi yolundan gider (örtük pencere),
      // monitor:N ise tüm sanal ekran yerine TEK monitörü alır.
      const target = String(o.target || 'screen').toLowerCase();
      if (target === 'window') return await this.captureWindow(o);
      if (target !== 'screen') throw new Error('target "screen" ya da "window" olmalı: ' + target);
      const info = await this.screenInfo();
      let region = normalizeRegion(o.region, info.screen);
      const monIdx = o.monitor == null ? -1 : Math.round(Number(o.monitor));
      if (monIdx >= 0) {
        const mons = (info.screen && info.screen.monitors) || [];
        const mon = mons[monIdx];
        if (!mon) {
          throw new Error('monitor ' + monIdx + ' yok; ' + mons.length +
            ' monitör var (0..' + (mons.length - 1) + ')');
        }
        region = { x: mon.x, y: mon.y, width: mon.width, height: mon.height };
      }
      const px = region.width * region.height;
      if (px <= 0) throw new Error('ekran çözünürlüğü okunamadı (region geçersiz)');
      if (px > MAX_CAPTURE_PIXELS) {
        throw new Error(
          `bölge ${px} piksel (tavan ${MAX_CAPTURE_PIXELS}); daha küçük bir region verin`
        );
      }

      let format = String(o.format || '').toLowerCase();
      // Çağıran biçimi AÇIKÇA istediyse kazanır: png isteyene jpeg dönmek
      // sözleşmeyi bozar. JPEG'e düşüş yalnız "biçim verilmedi" durumunda,
      // PNG taşıma sınırını aştığında devreye girer.
      const explicitFormat = format === 'png' || format === 'jpeg' || format === 'jpg';
      if (format === 'jpg') format = 'jpeg';
      if (format !== 'png' && format !== 'jpeg') format = 'png';
      const quality = Math.max(1, Math.min(100, Number(o.quality) || 85));

      // --- C2: çerçeve ---
      const scaleMode = String(o.scale == null ? 'raw' : o.scale).toLowerCase();
      if (scaleMode !== 'raw' && scaleMode !== 'auto') {
        throw new Error('scale "raw" ya da "auto" olmalı: ' + scaleMode);
      }
      const k = scaleMode === 'auto' ? pickCaptureScale(region.width, region.height) : 1;
      const outW = Math.max(1, Math.round(region.width * k));
      const outH = Math.max(1, Math.round(region.height * k));

      // --- C5: işaretleme ---
      const mark = o.mark === true || o.mark === 'true';
      const boxes = mark ? markBoxes(region, 60) : '';
      const marked = mark && boxes.length > 0;

      const resample = k < 0.999 || marked;
      let shots = null;
      let drawn = 0;
      try {
        if (resample) {
          // Tek geçişte küçült + çiz: iki ayrı yakalama arasında ekran
          // değişirse kutu ile fotoğraf kayardı.
          const packed = String(await run('shot_mark', {
            x: region.x, y: region.y, w: region.width, h: region.height,
            format, quality, scale: k, boxes,
          }, 60000) || '');
          const nl = packed.indexOf('\n');
          if (nl < 0) throw new Error('işaretli kare beklenmedik biçimde döndü');
          const m = /^drawn=(\d+)$/.exec(packed.slice(0, nl));
          drawn = m ? Number(m[1]) : 0;
          shots = packed.slice(nl + 1);
        } else {
          shots = await run('shot', {
            x: region.x, y: region.y, w: region.width, h: region.height, format, quality,
          }, 60000);
        }
      } catch (e) {
        // "İşleyici geçersiz" (ArgumentException) CopyFromScreen pikselleri
        // OKUYAMADIĞINDA oluşur: kilitli oturum, ekran koruma, donanım
        // ivmelenmiş/UAC güvenli masaüstü. Ham menya kullanıcıya yardım etmez.
        throw new Error(
          `ekran yakalanamadı (${region.width}x${region.height} @${region.x},${region.y}) — ` +
          'masaüstü pikselleri okunamadı; oturum kilitliyse açın, ekran koruma/UAC ' +
          `istemcisine düşülmüşse onu kapatın. Teknik: ${String((e && e.message) || e).slice(0, 120)}`
        );
      }

      let b64 = String(shots || '');
      if (!b64) throw new Error('ekran yakalanamadı (boş görüntü)');
      let mime = format === 'jpeg' ? 'image/jpeg' : 'image/png';
      const notes = [];

      // PNG UI metnini keskin tutar ama çok büyür; pratik sınırı aşınca JPEG'e
      // düşülür ve DURUM MODELE BİLDİRİLİR (sessiz biçim değişimi kafa karıştırır).
      // Küçültülmüş karede PNG zaten küçük olduğu için bu yol kapalıdır.
      if (!resample && !explicitFormat && format === 'png' && Buffer.from(b64, 'base64').length > PNG_JPEG_FALLBACK) {
        const j = String(await run('shot', {
          x: region.x, y: region.y, w: region.width, h: region.height, format: 'jpeg', quality,
        }, 60000) || '');
        if (j && j.length < b64.length) {
          b64 = j;
          mime = 'image/jpeg';
          notes.push('png 4 MB üzerine çıktığı için jpeg olarak yeniden kodlandı');
        }
      }

      if (k < 0.999) {
        notes.push(`kare %${Math.round(k * 100)} ölçeklendi (${region.width}×${region.height} → ${outW}×${outH}); ` +
          'koordinatları bu karede verip frame:"shot" deyin');
      }
      if (mark) {
        notes.push(marked
          ? `${drawn} numaralı kutu çizildi; tıklamak için mouse_click{ref:"eN"} kullanın`
          : 'işaret isteği geldi ama ref tablosu boş — önce elements çağırın');
      }

      const data = Buffer.from(b64, 'base64');
      if (data.length > MAX_IMAGE_BYTES) {
        throw new Error(
          `görüntü ${(data.length / 1048576).toFixed(1)} MB (tavan ${MAX_IMAGE_BYTES / 1048576} MB); daha küçük bir region ya da format:"jpeg" kullanın`
        );
      }

      // `origin` kare çerçevesinin fiziksel ekrandaki köşesidir. Bölgeyle
      // alınan karede 0,0 olmadığı için koordinat dönüşümü kökene bağlıdır;
      // bu alan çerçevenin TANIMIDIR, sonradan değişmez.
      const origin = { x: region.x, y: region.y };
      const frame = { w: outW, h: outH, scale: k, mode: k < 0.999 ? 'scaled' : 'native', origin };
      state.frame = { ...frame, at: Date.now() };

      return {
        mime,
        ext: mime === 'image/jpeg' ? 'jpg' : 'png',
        note: notes.length ? ' (' + notes.join('; ') + ')' : '',
        data,
        width: outW,
        height: outH,
        frame,
        marked: drawn,
        markedBoxes: drawn,
        refs: refStore.size,
        region,
        screen: info.screen,
        cursor: info.cursor,
      };
    },

    

    _log: log,
  };
}

module.exports = {
  createComputer,
  // Görünürlük katmanı — computer-live-check bunları doğrudan sınar.
  onActivity,
  status,
  panic,
  resume,
  describeOp,
  JOURNAL_LIMIT,
  PANIC_MESSAGE,
  vkForName,
  keyNames: KEY_NAMES,
  // masaüstü (sky) uyumu — saf yardımcılar, kapılar masaüstüne dokunmadan sınar.
  parseKeyChord,
  denyReasonForProcess,
  safetyTables: { DENY_PROCESS, DENY_SECURITY, DENY_PASSWORD, DENY_SELF, DENY_WINDOW_TITLE, LOCK_PROCESS },
  MAX_TYPED_CHARS,
  MAX_IMAGE_BYTES,
  MAX_CAPTURE_PIXELS,
  IS_WIN,
  // Saf yardımcılar — computer-check bunları masaüstü olmadan sınar.
  FRAME_TARGETS,
  pickCaptureScale,
  shotToScreen,
  zoomTargetSize,
  normalizeZoom,
  normalizeOrigin,
  geomOf,
  hasScreenPoint,
  parseSig,
  hammingHex,
  diffState,
  normalizeRef,
  resolveName,
  // Test dikişi — yalnızca kapılar kullanır (masaüstüne dokunmadan ref
  // tablosunun bayatlama/temizleme davranışını sınamak için).
  // `beginActivity`/`endActivity` burada: gösterim geometrisinin kayda nasıl
  // yazıldığı masaüstüne dokunmadan sınanabilsin (kapılar kullanır).
  __test: { refStore, bumpRefs, refStamp: () => refStamp, resolveRef, beginActivity, endActivity },
};