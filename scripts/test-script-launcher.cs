// Windows cannot start a script by its first line. The tests write programs like `docker` as scripts, so each gets this
// program beside it as `docker.exe`: it reads the first line, starts the interpreter and ends together with it.
using System;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;

static class Launcher {
    [StructLayout(LayoutKind.Sequential)] struct Limits { public long A, B; public uint Flags; public UIntPtr C, D; public uint E; public UIntPtr F; public uint G, H; public ulong I, J, K, L, M, N; public UIntPtr O, P, Q, R; }
    [DllImport("kernel32.dll")] static extern IntPtr CreateJobObject(IntPtr security, string name);
    [DllImport("kernel32.dll")] static extern bool SetInformationJobObject(IntPtr job, int kind, ref Limits value, int size);
    [DllImport("kernel32.dll")] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);

    static int Main() {
        string own = Process.GetCurrentProcess().MainModule.FileName, script = own.Substring(0, own.Length - 4), line = Environment.CommandLine;
        string rest = line.StartsWith("\"") ? line.Substring(line.IndexOf('"', 1) + 1) : line.IndexOf(' ') < 0 ? "" : line.Substring(line.IndexOf(' '));
        string first;
        using (var reader = new StreamReader(script)) first = (reader.ReadLine() ?? "").Substring(2).Trim();
        string sh = Environment.GetEnvironmentVariable("CCC_TEST_SH"), node = Environment.GetEnvironmentVariable("CCC_TEST_NODE");
        string program = first.EndsWith("node") ? node ?? "node" : first.EndsWith("sh") ? sh ?? "sh" : first;
        // What ends this program ends the script too, as if they were one.
        var limits = new Limits { Flags = 0x2000 };
        IntPtr job = CreateJobObject(IntPtr.Zero, null);
        SetInformationJobObject(job, 9, ref limits, Marshal.SizeOf(limits));
        AssignProcessToJobObject(job, Process.GetCurrentProcess().Handle);
        var start = new ProcessStartInfo(program, "\"" + script + "\"" + rest) { UseShellExecute = false };
        // The shell would change arguments that look like a Unix path.
        start.EnvironmentVariables["MSYS_NO_PATHCONV"] = "1";
        start.EnvironmentVariables["MSYS2_ARG_CONV_EXCL"] = "*";
        // Otherwise it takes braces and stars in the arguments for patterns: HEAD^{commit} would become HEAD^commit.
        start.EnvironmentVariables["MSYS"] = "noglob";
        // Its tools, such as mkdir and cat, are beside the shell. A test may give a PATH without them.
        if (sh != null && program == sh) start.EnvironmentVariables["PATH"] = start.EnvironmentVariables["PATH"] + ";" + Path.GetDirectoryName(sh);
        try { using (var child = Process.Start(start)) { child.WaitForExit(); return child.ExitCode; } }
        catch (Exception error) { Console.Error.WriteLine(script + ": " + error.Message); return 127; }
    }
}
