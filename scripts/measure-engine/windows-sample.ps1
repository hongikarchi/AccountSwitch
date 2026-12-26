# Windows: memory and CPU time of the processes scripts/measure-engine.mjs started. A line of process
# numbers comes in; a line of JSON goes out, one row for each of them and for everything below them.
#
# CPU time is counted in processor cycles: Windows counts time in steps of about 16 ms, and a program
# at rest is awake for less than one.
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.Globalization;
using System.Runtime.InteropServices;

public static class Sampler {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct Entry {
    public uint Size, Usage, Id; public IntPtr Heap; public uint Module, Threads, Parent;
    public int Priority; public uint Flags;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string File;
  }
  [StructLayout(LayoutKind.Sequential)]
  struct Memory {
    public uint Size, Faults;
    public UIntPtr PeakWorkingSet, WorkingSet, PeakPaged, Paged, PeakNonPaged, NonPaged,
      Pagefile, PeakPagefile, Private, PrivateWorkingSet;
    public ulong SharedCommit;
  }
  [DllImport("kernel32", SetLastError = true)]
  static extern IntPtr CreateToolhelp32Snapshot(uint flags, uint id);
  [DllImport("kernel32", CharSet = CharSet.Unicode)]
  static extern bool Process32FirstW(IntPtr list, ref Entry entry);
  [DllImport("kernel32", CharSet = CharSet.Unicode)]
  static extern bool Process32NextW(IntPtr list, ref Entry entry);
  [DllImport("kernel32", SetLastError = true)]
  static extern IntPtr OpenProcess(uint access, bool inherit, uint id);
  [DllImport("kernel32", SetLastError = true)]
  static extern bool K32GetProcessMemoryInfo(IntPtr process, ref Memory memory, uint size);
  [DllImport("kernel32", SetLastError = true)]
  static extern bool QueryProcessCycleTime(IntPtr process, out ulong cycles);
  [DllImport("kernel32")] static extern bool CloseHandle(IntPtr handle);
  [DllImport("kernel32")] static extern IntPtr GetCurrentProcess();

  // How many cycles make a millisecond: what this process counts while one thread works for 200 ms.
  public static double CyclesPerMs() {
    ulong before, after;
    QueryProcessCycleTime(GetCurrentProcess(), out before);
    var clock = Stopwatch.StartNew();
    while (clock.ElapsedMilliseconds < 200) { }
    QueryProcessCycleTime(GetCurrentProcess(), out after);
    return (after - before) / clock.Elapsed.TotalMilliseconds;
  }

  public static string Read(string line, double cyclesPerMs) {
    var root = new Dictionary<uint, uint>();
    foreach (var id in line.Split(' ')) root[uint.Parse(id)] = uint.Parse(id);
    var all = new List<Entry>();
    var list = CreateToolhelp32Snapshot(2, 0);
    var entry = new Entry { Size = (uint)Marshal.SizeOf(typeof(Entry)) };
    for (var more = Process32FirstW(list, ref entry); more; more = Process32NextW(list, ref entry))
      all.Add(entry);
    CloseHandle(list);
    for (var found = true; found;) {
      found = false;
      foreach (var one in all)
        if (root.ContainsKey(one.Parent) && !root.ContainsKey(one.Id)) {
          root[one.Id] = root[one.Parent];
          found = true;
        }
    }
    var rows = new List<string>();
    foreach (var one in all) {
      if (!root.ContainsKey(one.Id)) continue;
      var process = OpenProcess(0x1000, false, one.Id); // PROCESS_QUERY_LIMITED_INFORMATION
      if (process == IntPtr.Zero) continue; // It ended since the list was made.
      var memory = new Memory { Size = (uint)Marshal.SizeOf(typeof(Memory)) };
      ulong cycles;
      if (!K32GetProcessMemoryInfo(process, ref memory, memory.Size) ||
          !QueryProcessCycleTime(process, out cycles))
        throw new Win32Exception();
      CloseHandle(process);
      rows.Add(string.Format(CultureInfo.InvariantCulture,
        "{{\"root\":{0},\"pid\":{1},\"name\":\"{2}\",\"memory\":{3},\"private\":{4},\"cpuMs\":{5},\"all\":{6}}}",
        root[one.Id], one.Id, one.File, memory.PrivateWorkingSet, memory.Private,
        cycles / cyclesPerMs, memory.WorkingSet));
    }
    return "[" + string.Join(",", rows) + "]";
  }
}
'@
$cyclesPerMs = [Sampler]::CyclesPerMs()
[Console]::Out.WriteLine('ready')
while ($null -ne ($line = [Console]::In.ReadLine())) {
  [Console]::Out.WriteLine([Sampler]::Read($line, $cyclesPerMs))
}
