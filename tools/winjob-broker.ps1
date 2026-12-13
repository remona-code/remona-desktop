# reMona — Windows Job Object broker (PowerShell 5.1, P/Invoke).
#
# NEDEN: Node'un kendi API'si Job Object kurmaz; `taskkill /T` ise süreç
# ağacını ancak EBEVEYN HÂLÂ HAYATTAYKEN bulur. Job Object, çocuğun
# kendiliğinden doğurduğu torunları da kapsar ve `KILL_ON_JOB_CLOSE` ile
# handle kapandığında HEP BİRLİKTE ölürler.
#
# SÖZLEŞME (stdin/stdout, satır başına JSON):
#   giriş : {"id":1,"pid":1234,"memoryMB":8192,"maxProcs":512}
#   çıkış : {"id":1,"ok":true,"job":true}
#           {"id":1,"ok":false,"error":"..."}
# Broker süreç yaşadıkça iş listesi canlı kalır: atanan süreç ölünce handle
# KAPATILIR (KILL_ON_JOB_CLOSE → kalan torunlar ölür) ve kayıt düşer.
#
# NEDEN C# TEK PARÇA: P/Invoke'a `[ref]` ile yapı geçirmek PowerShell'de
# KOPYALANIR — ilk sürümde SetInformationJobObject "başarılı" dönüyor ama
# limitler yazılmıyordu (ölçüldü: QueryInformationJobObject 0 döndü). Bu
# yüzden tüm yapı işi C# içinde; PowerShell yalnız tam sayı/`long` handle
# taşır. `Create` AYRICA geri okuma yapar: limit gerçekten yazılmadıysa hata
# döner (sessiz "kuruldu" yalanı yok).

$ErrorActionPreference = 'Stop'

$cs = @'
using System;
using System.Runtime.InteropServices;

public static class RemonaJobApi
{
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern IntPtr CreateJobObject(IntPtr lpJobAttributes, string lpName);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool SetInformationJobObject(IntPtr hJob, int infoClass, ref JOBOBJECT_EXTENDED_LIMIT_INFORMATION lpInfo, int cbInfo);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool QueryInformationJobObject(IntPtr hJob, int infoClass, ref JOBOBJECT_EXTENDED_LIMIT_INFORMATION lpInfo, int cbInfo, IntPtr lpReturnLength);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool AssignProcessToJobObject(IntPtr hJob, IntPtr hProcess);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool TerminateJobObject(IntPtr hJob, uint uExitCode);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern IntPtr OpenProcess(int dwDesiredAccess, bool bInheritHandle, int dwProcessId);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool CloseHandle(IntPtr hObject);

    [StructLayout(LayoutKind.Sequential)]
    struct JOBOBJECT_BASIC_LIMIT_INFORMATION
    {
        public long PerProcessUserTimeLimit;
        public long PerJobUserTimeLimit;
        public uint LimitFlags;
        public UIntPtr MinimumWorkingSetSize;
        public UIntPtr MaximumWorkingSetSize;
        public uint ActiveProcessLimit;
        public UIntPtr Affinity;
        public uint PriorityClass;
        public uint SchedulingClass;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct IO_COUNTERS
    {
        public ulong ReadOperationCount;
        public ulong WriteOperationCount;
        public ulong OtherOperationCount;
        public ulong ReadTransferCount;
        public ulong WriteTransferCount;
        public ulong OtherTransferCount;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION
    {
        public JOBOBJECT_BASIC_LIMIT_INFORMATION BasicLimitInformation;
        public IO_COUNTERS IoInfo;
        public UIntPtr ProcessMemoryLimit;
        public UIntPtr JobMemoryLimit;
        public UIntPtr PeakProcessMemoryUsed;
        public UIntPtr PeakJobMemoryUsed;
    }

    const int JobObjectExtendedLimitInformation = 9;
    const uint LIMIT_PROCESS_MEMORY = 0x00000100;
    const uint LIMIT_ACTIVE_PROCESS = 0x00000008;
    const uint LIMIT_KILL_ON_JOB_CLOSE = 0x00002000;
    const int PROCESS_SET_QUOTA = 0x0100;
    const int PROCESS_TERMINATE = 0x0001;

    // Create — job'ı kurar, limitleri yazar ve GERİ OKUYARAK doğrular.
    // Döner: handle (0 = hata). `err` Win32 kodu ya da doğrulama metni.
    public static long Create(int memoryMB, int maxProcs, out string err)
    {
        err = "";
        IntPtr job = CreateJobObject(IntPtr.Zero, null);
        if (job == IntPtr.Zero) { err = "CreateJobObject Win32 " + Marshal.GetLastWin32Error(); return 0; }

        var info = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
        uint flags = LIMIT_KILL_ON_JOB_CLOSE | LIMIT_ACTIVE_PROCESS;
        if (memoryMB > 0)
        {
            flags |= LIMIT_PROCESS_MEMORY;
            info.ProcessMemoryLimit = new UIntPtr((ulong)memoryMB * 1024UL * 1024UL);
        }
        info.BasicLimitInformation.ActiveProcessLimit = (uint)maxProcs;
        info.BasicLimitInformation.LimitFlags = flags;

        int len = Marshal.SizeOf(typeof(JOBOBJECT_EXTENDED_LIMIT_INFORMATION));
        if (!SetInformationJobObject(job, JobObjectExtendedLimitInformation, ref info, len))
        {
            err = "SetInformationJobObject Win32 " + Marshal.GetLastWin32Error();
            CloseHandle(job);
            return 0;
        }

        // DOĞRULAMA: yazdığımız limit gerçekten okunuyor mu?
        var back = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
        if (!QueryInformationJobObject(job, JobObjectExtendedLimitInformation, ref back, len, IntPtr.Zero))
        {
            err = "QueryInformationJobObject Win32 " + Marshal.GetLastWin32Error();
            CloseHandle(job);
            return 0;
        }
        if (back.BasicLimitInformation.LimitFlags != flags)
        {
            err = "limit yazılmadı (istenen 0x" + flags.ToString("X") + ", okunan 0x" + back.BasicLimitInformation.LimitFlags.ToString("X") + ")";
            CloseHandle(job);
            return 0;
        }
        if (memoryMB > 0 && (ulong)back.ProcessMemoryLimit != (ulong)memoryMB * 1024UL * 1024UL)
        {
            err = "bellek tavanı yazılmadı (istenen " + memoryMB + " MB)";
            CloseHandle(job);
            return 0;
        }
        return job.ToInt64();
    }

    // Assign — PID'i job'a atar.
    public static bool Assign(long handle, int pid, out string err)
    {
        err = "";
        IntPtr job = new IntPtr(handle);
        IntPtr hProc = OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE, false, pid);
        if (hProc == IntPtr.Zero) { err = "OpenProcess Win32 " + Marshal.GetLastWin32Error(); return false; }
        try
        {
            if (!AssignProcessToJobObject(job, hProc))
            {
                err = "AssignProcessToJobObject Win32 " + Marshal.GetLastWin32Error();
                return false;
            }
            return true;
        }
        finally { CloseHandle(hProc); }
    }

    public static bool Close(long handle)
    {
        return CloseHandle(new IntPtr(handle));
    }

    public static bool Terminate(long handle)
    {
        return TerminateJobObject(new IntPtr(handle), 1);
    }

    // Describe — geri okunan limitler (kapı ve günlük için).
    public static string Describe(long handle)
    {
        var info = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
        int len = Marshal.SizeOf(typeof(JOBOBJECT_EXTENDED_LIMIT_INFORMATION));
        if (!QueryInformationJobObject(new IntPtr(handle), JobObjectExtendedLimitInformation, ref info, len, IntPtr.Zero))
            return "query-failed";
        return "flags=0x" + info.BasicLimitInformation.LimitFlags.ToString("X")
            + " mem=" + ((ulong)info.ProcessMemoryLimit / (1024UL * 1024UL)) + "MB"
            + " procs=" + info.BasicLimitInformation.ActiveProcessLimit;
    }
}
'@

Add-Type -TypeDefinition $cs -Language CSharp

$jobs = New-Object System.Collections.ArrayList

function Write-Line([string]$text) {
    [Console]::Out.WriteLine($text)
    [Console]::Out.Flush()
}

function Reap-Jobs() {
    for ($i = $jobs.Count - 1; $i -ge 0; $i--) {
        $entry = $jobs[$i]
        $alive = $false
        try { $alive = [bool](Get-Process -Id $entry.Pid -ErrorAction SilentlyContinue) } catch { $alive = $false }
        if (-not $alive) {
            # Handle kapanır → KILL_ON_JOB_CLOSE: hayatta kalan torunlar ölür.
            [void][RemonaJobApi]::Close($entry.Handle)
            $jobs.RemoveAt($i)
        }
    }
}

Write-Line '{"ready":true}'

$stdin = [Console]::OpenStandardInput()
$buffer = New-Object byte[] 65536
$text = ''
$pending = $null

while ($true) {
    if ($null -eq $pending) {
        $pending = $stdin.BeginRead($buffer, 0, $buffer.Length, $null, $null)
    }

    $got = $pending.AsyncWaitHandle.WaitOne(120)
    if ($got) {
        $n = 0
        try { $n = $stdin.EndRead($pending) } catch { $n = 0 }
        $pending = $null
        if ($n -le 0) { break }
        $text += [Text.Encoding]::UTF8.GetString($buffer, 0, $n)
        while ($true) {
            $nl = $text.IndexOf("`n")
            if ($nl -lt 0) { break }
            $line = $text.Substring(0, $nl).Trim()
            $text = $text.Substring($nl + 1)
            if (-not $line) { continue }
            $idOut = 0
            try {
                $msg = $line | ConvertFrom-Json
                $idOut = [int]$msg.id
                $procId = [int]$msg.pid
                $memMB = 0
                if ($null -ne $msg.memoryMB) { $memMB = [int]$msg.memoryMB }
                $maxProcs = 0
                if ($null -ne $msg.maxProcs) { $maxProcs = [int]$msg.maxProcs }
                $errText = ''
                $handle = [RemonaJobApi]::Create($memMB, $maxProcs, [ref]$errText)
                if ($handle -eq 0) { throw $errText }
                $assignErr = ''
                if (-not [RemonaJobApi]::Assign($handle, $procId, [ref]$assignErr)) {
                    [void][RemonaJobApi]::Close($handle)
                    throw $assignErr
                }
                [void]$jobs.Add([pscustomobject]@{ Pid = $procId; Handle = $handle })
                $desc = [RemonaJobApi]::Describe($handle)
                Write-Line ('{"id":' + $idOut + ',"ok":true,"job":true,"limits":"' + $desc + '"}')
            } catch {
                $esc = ($_.Exception.Message -replace '\\', '\\\\') -replace '"', '\"'
                Write-Line ('{"id":' + $idOut + ',"ok":false,"error":"' + $esc + '"}')
            }
        }
    }

    Reap-Jobs
}

# Kapanışta tüm işler bırakılır (handle kapanır → torunlar ölür).
foreach ($entry in $jobs) { [void][RemonaJobApi]::Close($entry.Handle) }
