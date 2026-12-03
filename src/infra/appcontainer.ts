/**
 * Windows AppContainer launch of worker processes: the process, and everything it spawns, carries an AppContainer
 * token whose only network capability is `internetClient`.
 *
 * Windows grants `internetClient` outbound access to the Internet and withholds local network access, so a worker's
 * own code cannot reach the panel on 127.0.0.1, the LAN, or the cloud metadata address no matter how it opens a socket
 * (shell, `net.connect`, a native module, an absolute path to another binary). This is the kernel-side counterpart of
 * the `outbound.ts` decision table, which can only judge the addresses that reach it through a command argument.
 *
 * The launcher is a small C# program compiled by `setup` with the csc.exe that every Windows install carries; no
 * extra toolchain is downloaded. On platforms other than Windows this module is inert.
 */
import { join, dirname, win32 } from 'node:path'
import { existsSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'

const WINDOWS = process.platform === 'win32'

/** The AppContainer profile every worker process runs under; the SID it yields is what the grants name. */
export const APP_CONTAINER_PROFILE = 'dsh-superagent-worker'

/**
 * Raised when the host cannot put worker processes in the AppContainer and the operator did not opt out: an ordinary
 * token cannot create a process under an AppContainer token, so running workers anyway would drop the sandbox silently.
 */
export class SandboxUnavailableError extends Error {}

/**
 * `DSH_SANDBOX=off` (or `disabled`) is the one way to accept unconfined workers: an explicit, per-host statement rather
 * than an inferred one. Without it a start that cannot confide workers stops and says why.
 */
export function sandboxOptOut(environment: NodeJS.ProcessEnv = process.env): boolean {
  const value = (environment.DSH_SANDBOX ?? '').trim().toLowerCase()
  return value === 'off' || value === 'disabled'
}

/**
 * A short fingerprint of the launcher source, stored in `ready.json` beside the SID. A launcher compiled from an older
 * source keeps running the older behaviour — its own elevation check, its own diagnostics — until something rebuilds it,
 * so a source change must invalidate the proof instead of trusting a binary that answers the smoke test.
 */
export function launcherFingerprint(): string {
  return createHash('sha256').update(LAUNCHER_SOURCE).digest('hex').slice(0, 16)
}
/** Capability SID Windows defines for outbound Internet access without local network access. */
export const INTERNET_CLIENT = 'S-1-15-3-1'
/** Where `setup` compiles the launcher; beside the worker shims, under the deployment state directory. */
export const sandboxLauncher = (stateDir: string): string => join(stateDir, 'worker-sandbox', 'dsh-worker-sandbox.exe')

/**
 * The SID of the registered AppContainer profile, written beside the launcher.
 *
 * 'CreateAppContainerProfile', the only call that reports on a profile, answers `E_ACCESSDENIED` on a token without
 * administrator rights — for a profile that already exists as much as for a new one — so a worker start cannot
 * register or read it. setup runs the launcher's '--sid' under elevation once and records the answer here; every
 * ordinary worker start reads it instead of calling into AppModel.
 */
/// The one directory under the state directory the container may write, because `fetch_page` lands each response
/// there before the host reads it back. Exported so the tool and the grant cannot drift apart.
export const pageScratchDir = (stateDir: string): string => join(stateDir, '.fetch-page')

export const sandboxSidFile = (stateDir: string): string => join(stateDir, 'worker-sandbox', 'sid.txt')

/**
 * The argument list that puts the profile on Windows' loopback exemption list, which is what a sandboxed worker needs
 * to reach the panel and the model proxy on 127.0.0.1. Exported so a test pins the profile it names.
 */
export const loopbackExemptArgv = (profile: string = APP_CONTAINER_PROFILE): string[] =>
  ['LoopbackExempt', '-a', `-n=${profile}`]

/**
 * The csc.exe that ships with .NET Framework 4, which every Windows install carries. `setup` compiles the launcher
 * with it so a deployment needs no SDK, no compiler install, and no network fetch.
 */
export function sandboxCompiler(env: Record<string, string | undefined> = process.env): string | undefined {
  const root = env.SystemRoot ?? env.windir ?? 'C:\\Windows'
  for (const framework of ['Framework64', 'Framework']) {
    const compiler = join(root, 'Microsoft.NET', framework, 'v4.0.30319', 'csc.exe')
    if (existsSync(compiler)) return compiler
  }
  return undefined
}

/** The argv a sandboxed run becomes: the launcher, then the program and its arguments unchanged. */
export const sandboxedArgv = (launcher: string, argv: readonly string[], cwd?: string): string[] =>
  cwd === undefined ? [launcher, ...argv] : [launcher, '--cwd', cwd, ...argv]

/**
 * The launcher source. '--sid' prints the profile SID so setup can name it in grants; every other invocation runs the
 * given program inside the AppContainer, inheriting this process's standard handles and returning its exit code.
 *
 * Compile-time constraint: the deployment compiles this with the csc.exe from .NET Framework 4, which is C# 5, so the
 * source uses no string interpolation, no expression-bodied members, and no null-conditional operators.
 */
export const LAUNCHER_SOURCE = String.raw`using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Principal;
using System.Text;

public class DshWorkerSandbox
{
    const uint STARTF_USESTDHANDLES = 0x00000100;
    const uint EXTENDED_STARTUPINFO_PRESENT = 0x00080000;
    const uint GENERIC_WRITE = 0x40000000;
    const int PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES = 0x00020009;
    const uint SE_GROUP_ENABLED = 0x00000004;
    const int STD_INPUT = -10;
    const int STD_OUTPUT = -11;
    const int STD_ERROR = -12;

    [StructLayout(LayoutKind.Sequential)]
    struct STARTUPINFO
    {
        public int cb;
        public IntPtr lpReserved;
        public IntPtr lpDesktop;
        public IntPtr lpTitle;
        public int dwX, dwY, dwXSize, dwYSize, dwXCountChars, dwYCountChars, dwFillAttribute, dwFlags;
        public short wShowWindow, cbReserved2;
        public IntPtr lpReserved2, hStdInput, hStdOutput, hStdError;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct STARTUPINFOEX
    {
        public STARTUPINFO si;
        public IntPtr lpAttributeList;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct SECURITY_CAPABILITIES
    {
        public IntPtr AppContainerSid;
        public IntPtr Capabilities;
        public int CapabilityCount;
        public int Reserved;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct SID_AND_ATTRIBUTES
    {
        public IntPtr Sid;
        public uint Attributes;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct PROCESS_INFORMATION
    {
        public IntPtr hProcess, hThread;
        public int dwProcessId, dwThreadId;
    }

    [DllImport("userenv.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern int CreateAppContainerProfile(string name, string displayName, string description, IntPtr caps, uint count, out IntPtr sid);

    [DllImport("userenv.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern int DeriveAppContainerSidFromAppContainerName(string name, out IntPtr sid);

    [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern bool ConvertStringSidToSid(string strSid, out IntPtr sid);

    [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern bool ConvertSidToStringSid(IntPtr sid, out IntPtr str);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern IntPtr GetStdHandle(int which);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool DuplicateHandle(IntPtr from, IntPtr handle, IntPtr to, out IntPtr copy, uint access, bool inherit, uint options);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern IntPtr GetCurrentProcess();

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern bool CreateProcess(string app, StringBuilder cmd, IntPtr pa, IntPtr ta, bool inherit, uint flags, IntPtr env, string cwd, ref STARTUPINFOEX si, out PROCESS_INFORMATION pi);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool InitializeProcThreadAttributeList(IntPtr list, int count, int flags, ref IntPtr size);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool UpdateProcThreadAttribute(IntPtr list, int flags, IntPtr attr, IntPtr value, IntPtr size, IntPtr prev, IntPtr ret);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern void DeleteProcThreadAttributeList(IntPtr list);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern uint WaitForSingleObject(IntPtr h, uint ms);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool GetExitCodeProcess(IntPtr h, out uint code);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool CloseHandle(IntPtr h);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool SetHandleInformation(IntPtr h, uint mask, uint flags);

    // Creating a process under an AppContainer token needs an elevated token on this machine: an ordinary token gets
    // ERROR_ACCESSDENIED from CreateProcess. A command that cannot be confined therefore stops with exit 125 instead of
    // running outside the container, unless DSH_SANDBOX=off says the operator accepts an unconfined worker here.
    static bool Elevated()
    {
        return new WindowsPrincipal(WindowsIdentity.GetCurrent()).IsInRole(WindowsBuiltInRole.Administrator);
    }

    // The opt-out is read per command so that a service started without rights fails loudly on the first worker
    // command instead of quietly dropping the sandbox for the life of the process.
    static bool OptOut()
    {
        string value = Environment.GetEnvironmentVariable("DSH_SANDBOX");
        if (String.IsNullOrEmpty(value)) return false;
        value = value.Trim();
        return String.Equals(value, "off", StringComparison.OrdinalIgnoreCase)
            || String.Equals(value, "disabled", StringComparison.OrdinalIgnoreCase);
    }

    static string ProfileName()
    {
        string name = Environment.GetEnvironmentVariable("DSH_WORKER_APPCONTAINER");
        return String.IsNullOrEmpty(name) ? "dsh-superagent-worker" : name;
    }

    // A registered profile is only reachable through 'CreateAppContainerProfile', which refuses every token without
    // administrator rights — including for a profile that already exists — so a worker start cannot ask it anything.
    // setup runs '--sid' once under elevation and writes the answer here; an ordinary start only ever reads it. A name
    // that was never registered would derive a SID that makes 'CreateProcess' block inside the AppModel instead of
    // failing, so a missing file stops the launcher instead of guessing.
    static IntPtr PreparedProfile()
    {
        string executable = System.Reflection.Assembly.GetExecutingAssembly().Location;
        if (String.IsNullOrEmpty(executable)) return IntPtr.Zero;
        string path = Path.Combine(Path.GetDirectoryName(executable), "sid.txt");
        if (!File.Exists(path)) return IntPtr.Zero;
        string text = File.ReadAllText(path).Trim();
        IntPtr sid = IntPtr.Zero;
        if (!ConvertStringSidToSid(text, out sid)) return IntPtr.Zero;
        return sid;
    }

    static IntPtr MakeInheritable(IntPtr source)
    {
        if (source == IntPtr.Zero || source == new IntPtr(-1)) return IntPtr.Zero;
        IntPtr copy = IntPtr.Zero;
        if (!DuplicateHandle(GetCurrentProcess(), source, GetCurrentProcess(), out copy, 0, true, 0x00000002)) return IntPtr.Zero;
        return copy;
    }

    // Windows splits a command line by its own rules: an argument survives intact only when it is wrapped in
    // quotes and every quote inside it is escaped for the recipient's parser. Quoting on spaces alone handed a
    // -Command string to pwsh with its quotes eaten, so Write-Output ("LAD=" + $x) arrived as Write-Output
    // (LAD= + $x) and failed to parse. This is the standard CommandLineToArgvW inverse.
    static string Quote(string value)
    {
        if (value.Length > 0 && value.IndexOfAny(new char[] { ' ', '\t', '\n', '\v', '"' }) < 0) return value;
        StringBuilder quoted = new StringBuilder();
        quoted.Append('"');
        int backslashes = 0;
        for (int i = 0; i < value.Length; i++)
        {
            char c = value[i];
            if (c == '\\') { backslashes++; continue; }
            if (c == '"')
            {
                quoted.Append('\\', backslashes * 2 + 1);
                quoted.Append('"');
                backslashes = 0;
                continue;
            }
            if (backslashes > 0) quoted.Append('\\', backslashes);
            backslashes = 0;
            quoted.Append(c);
        }
        if (backslashes > 0) quoted.Append('\\', backslashes * 2);
        quoted.Append('"');
        return quoted.ToString();
    }

    static string SearchPath(string program)
    {
        if (program.IndexOf('\\') >= 0 || program.IndexOf('/') >= 0) return program;
        string path = Environment.GetEnvironmentVariable("PATH");
        if (path == null) return program;
        string[] extensions = new string[] { "", ".exe", ".com", ".cmd", ".bat" };
        foreach (string raw in path.Split(';'))
        {
            string directory = raw.Trim().Trim('"');
            if (directory.Length == 0) continue;
            foreach (string extension in extensions)
            {
                string candidate = Path.Combine(directory, program + extension);
                if (File.Exists(candidate)) return candidate;
            }
        }
        return program;
    }

    static int Fail(string message)
    {
        Console.Error.WriteLine("dsh-worker-sandbox: " + message);
        return 125;
    }

    public static int Main(string[] args)
    {
        IntPtr capability = IntPtr.Zero;
        IntPtr capabilityList = IntPtr.Zero;
        ConvertStringSidToSid("S-1-15-3-1", out capability);
        SID_AND_ATTRIBUTES attribute = new SID_AND_ATTRIBUTES();
        attribute.Sid = capability;
        attribute.Attributes = SE_GROUP_ENABLED;
        capabilityList = Marshal.AllocHGlobal(Marshal.SizeOf(typeof(SID_AND_ATTRIBUTES)));
        Marshal.StructureToPtr(attribute, capabilityList, false);

        if (args.Length >= 1 && args[0] == "--sid")
        {
            // Registration is the one step that needs administrator rights, and setup runs this subcommand while it
            // holds them. A profile that is already registered answers 0x800700B7, and its SID derives without them.
            IntPtr registered = IntPtr.Zero;
            int created = CreateAppContainerProfile(ProfileName(), ProfileName(), "dsh-superagent worker", capabilityList, 1, out registered);
            if (created < 0)
            {
                if ((uint)created != 0x800700B7u)
                    return Fail("cannot register the AppContainer profile: 0x" + created.ToString("X8") + " (run setup with administrator rights)");
                int derived = DeriveAppContainerSidFromAppContainerName(ProfileName(), out registered);
                if (derived < 0) return Fail("cannot open the AppContainer profile, 0x" + derived.ToString("X8"));
            }
            IntPtr rendered = IntPtr.Zero;
            if (!ConvertSidToStringSid(registered, out rendered)) return Fail("cannot render the profile SID");
            Console.WriteLine(Marshal.PtrToStringUni(rendered));
            return 0;
        }
        // A shell executor needs the caller's working directory, which an inherited one cannot supply: the service runs
        // from its own directory, so every command would otherwise start in the wrong place. The option is consumed
        // before the program so that a program literally named "--cwd" is still reachable after a "--" free argv.
        string workingDirectory = null;
        int first = 0;
        while (first + 1 < args.Length && String.Equals(args[first], "--cwd", StringComparison.OrdinalIgnoreCase))
        {
            workingDirectory = args[first + 1];
            first += 2;
        }
        if (first >= args.Length) return Fail("no program given");

        bool elevated = Elevated();
        IntPtr profile = IntPtr.Zero;
        if (elevated)
        {
            profile = PreparedProfile();
            if (profile == IntPtr.Zero)
                return Fail("the AppContainer profile is not prepared next to this launcher; run setup with administrator rights");
        }
        else
        {
            // A token without administrator rights cannot create a process under the AppContainer token at all, so
            // running the command anyway would drop the sandbox while the panel kept looking healthy. It stops here
            // unless the operator wrote DSH_SANDBOX=off, which is the same opt-out the TypeScript side reads.
            if (!OptOut())
                return Fail("the host process is not elevated, so this command cannot run inside the AppContainer; start the service with administrator rights, or set DSH_SANDBOX=off to run it unconfined on purpose");
            Console.Error.WriteLine("dsh-worker-sandbox: DSH_SANDBOX=off, so this command runs outside the AppContainer");
        }
        string program = SearchPath(args[first]);
        bool throughShell = program.EndsWith(".cmd", StringComparison.OrdinalIgnoreCase) || program.EndsWith(".bat", StringComparison.OrdinalIgnoreCase);
        string application = throughShell ? Path.Combine(Environment.GetEnvironmentVariable("SystemRoot"), "System32", "cmd.exe") : program;
        StringBuilder command = new StringBuilder();
        if (throughShell) command.Append(Quote(application)).Append(" /d /c ").Append(Quote(program));
        else command.Append(Quote(program));
        for (int i = first + 1; i < args.Length; i++) command.Append(' ').Append(Quote(args[i]));

        SECURITY_CAPABILITIES sandbox = new SECURITY_CAPABILITIES();
        IntPtr size = IntPtr.Zero;
        IntPtr list = IntPtr.Zero;
        IntPtr sandboxPointer = IntPtr.Zero;
        if (elevated)
        {
            sandbox.AppContainerSid = profile;
            sandbox.Capabilities = capabilityList;
            sandbox.CapabilityCount = 1;
            sandbox.Reserved = 0;
            InitializeProcThreadAttributeList(IntPtr.Zero, 1, 0, ref size);
            list = Marshal.AllocHGlobal((int)size);
            if (!InitializeProcThreadAttributeList(list, 1, 0, ref size)) return Fail("cannot size the attribute list");
            sandboxPointer = Marshal.AllocHGlobal(Marshal.SizeOf(typeof(SECURITY_CAPABILITIES)));
            Marshal.StructureToPtr(sandbox, sandboxPointer, false);
            if (!UpdateProcThreadAttribute(list, 0, new IntPtr(PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES), sandboxPointer, new IntPtr(Marshal.SizeOf(typeof(SECURITY_CAPABILITIES))), IntPtr.Zero, IntPtr.Zero))
                return Fail("cannot attach the AppContainer token");
        }

        STARTUPINFOEX info = new STARTUPINFOEX();
        info.si.cb = Marshal.SizeOf(typeof(STARTUPINFOEX));
        info.lpAttributeList = list;
        info.si.dwFlags = (int)STARTF_USESTDHANDLES;
        info.si.hStdInput = MakeInheritable(GetStdHandle(STD_INPUT));
        info.si.hStdOutput = MakeInheritable(GetStdHandle(STD_OUTPUT));
        info.si.hStdError = MakeInheritable(GetStdHandle(STD_ERROR));

        PROCESS_INFORMATION process;
        // A new console is the wrong parent for a shell: the console-hosted interpreters attach to it instead of the
        // inherited handles, so their output never reaches the caller. CREATE_NO_WINDOW keeps the inherited pipes in
        // charge, which is what makes a confined pwsh return its stdout at all.
        uint flags = 0x00000400 | 0x08000000;
        if (elevated) flags |= EXTENDED_STARTUPINFO_PRESENT;
        if (!CreateProcess(application, command, IntPtr.Zero, IntPtr.Zero, true, flags, IntPtr.Zero, workingDirectory, ref info, out process))
        {
            int error = Marshal.GetLastWin32Error();
            string detail = new Win32Exception(error).Message;
            return Fail("cannot start " + program + ": " + detail + " (" + error + ")");
        }
        WaitForSingleObject(process.hProcess, 0xFFFFFFFF);
        uint code = 1;
        GetExitCodeProcess(process.hProcess, out code);
        CloseHandle(process.hThread);
        CloseHandle(process.hProcess);
        if (elevated) DeleteProcThreadAttributeList(list);
        return (int)code;
    }
}
`

/** A worker command runner: resolves with the combined output, rejects with `CliError` on a non-zero exit. */
export type SandboxRun = (argv: string[], timeoutMs?: number) => Promise<string>

/**
 * Every directory between a path and its drive root, root included, e.g.
 * `C:\Users\Admin\.dsh` → `C:\Users\Admin`, `C:\Users`, `C:\`.
 *
 * NTFS checks each of these for traverse rights when the container opens a file under `stateDir`. None of them carry
 * `ALL APPLICATION PACKAGES`, so `setup` grants each one a traverse-only rule; without it the grant on `stateDir`
 * itself is unreachable and every worker command dies with `Permission denied`.
 */
export function ancestorsOf(directory: string): string[] {
  const result: string[] = []
  let current = win32.dirname(directory)
  while (win32.dirname(current) !== current) {
    result.push(current)
    current = win32.dirname(current)
  }
  result.push(current)
  return result
}

export interface PreparedSandbox {
  /** The compiled launcher every worker command goes through. */
  launcher: string
  /** The AppContainer profile SID, which the worktree grants name. */
  sid: string
}

const SID_PATTERN = /^S-1-15-2-\d+(-\d+)+$/

/**
 * Builds the AppContainer launcher and makes the deployment state directory readable to it.
 *
 * Every path that would end without the sandbox ends in `withoutSandbox`: the operator wrote `DSH_SANDBOX=off`, or the
 * start fails with `SandboxUnavailableError`. That covers an ordinary token, no csc.exe, a compile that fails, a profile
 * that cannot be put on the loopback exemption list, a scratch directory the container cannot write, and a smoke test
 * that does not start. Running workers anyway is a silent downgrade — the panel looks healthy while the worker holds the
 * service's own network authority — so it is never inferred, only chosen out loud.
 */
export async function prepareAppContainer(stateDir: string, run: SandboxRun, log: (message: string) => void): Promise<PreparedSandbox | undefined> {
  if (!WINDOWS) return undefined
  const withoutSandbox = (reason: string): undefined => {
    // The setup problem code collapses every cause into one message, so a missing compiler and a failed smoke test
    // used to look identical from the panel. Log the real reason before deciding.
    process.stderr.write(`dsh-superagent: sandbox unavailable: ${reason}\n`)
    log(`sandbox unavailable: ${reason}`)
    if (sandboxOptOut()) {
      log('DSH_SANDBOX=off, so workers run without the sandbox')
      return undefined
    }
    throw new SandboxUnavailableError(`${reason}; set DSH_SANDBOX=off to run workers unconfined on purpose`)
  }
  // Registering the AppContainer profile the first time needs administrator rights, and on a token without them the
  // AppModel blocks inside 'CreateAppContainerProfile' instead of returning an error. Asking first keeps a service
  // that was not elevated, or a plain `dsh start`, from waiting on a call that can only fail.
  const elevated = await run(['powershell.exe', '-NoProfile', '-NonInteractive', '-Command',
    '([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)'])
    .then(output => output.trim())
    .catch((error: unknown) => {
      process.stderr.write(`dsh-superagent: elevation probe threw: ${error instanceof Error ? error.message : String(error)}\n`)
      return 'False'
    })
  process.stderr.write(`dsh-superagent: elevation probe returned [${elevated}]\n`)
  if (elevated !== 'True') return withoutSandbox(
    'the host service does not hold administrator rights, so no worker command can be confined to the AppContainer; start the service elevated')
  const compiler = sandboxCompiler()
  if (!compiler) return withoutSandbox('there is no csc.exe under %SystemRoot%\\Microsoft.NET, so the AppContainer launcher cannot be built')
  const launcher = sandboxLauncher(stateDir)
  const sidFile = sandboxSidFile(stateDir)
  const directory = dirname(launcher)
  const readyFile = join(directory, 'ready.json')
  // A worker command that a previous setup started inside the container is the cheapest proof the grants still hold:
  // one `git --version` and one listing, instead of re-compiling and re-applying `icacls` to every ancestor on each
  // boot. The difference is not cosmetic — `icacls` on a drive root can block for minutes, and a timeout there used
  // to tear down a sandbox that was already working.
  const reuse = async (): Promise<PreparedSandbox | undefined> => {
    if (!existsSync(launcher)) return undefined
    const sid = await readFile(sidFile, 'utf8').then(text => text.trim(), () => '')
    const proven = await readFile(readyFile, 'utf8')
      .then(text => JSON.parse(text) as { sid?: string; source?: string }, () => undefined)
    // The fingerprint is what keeps a source change from trusting the previous compile: the smoke test would pass on a
    // launcher that still carries the old behaviour, so the proof covers the source it was built from.
    if (!sid || proven?.sid !== sid || proven.source !== launcherFingerprint()) return undefined
    try {
      await run([launcher, 'git', '--version'])
      // `dir` reads the working directory the run already sets. Passing the path here failed twice over: cmd
      // treats `D:/...` as a switch and reports "the filename, directory name, or volume label syntax is
      // incorrect", and a quoted path would need cmd's own escaping rather than the C runtime's.
      const listing = await run([launcher, join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'cmd.exe'), '/d', '/c', 'dir /b'])
      if (!listing.trim()) throw new Error('the container listed nothing in the state directory')
    } catch (error) {
      log(`the launcher on disk no longer starts a worker command, so it is rebuilt: ${error instanceof Error ? error.message : String(error)}`)
      await rm(readyFile, { force: true })
      return undefined
    }
    return { launcher, sid }
  }
  const reused = await reuse()
  if (reused) return reused
  // A failure below leaves the launcher and its SID on disk: they are reused only when `ready.json` matches and the
  // smoke test passes, so a pair that never worked is rebuilt rather than deleted under a working deployment.
  const discard = async (): Promise<void> => {
    await rm(readyFile, { force: true })
  }
  await mkdir(directory, { recursive: true })
  const source = join(directory, 'dsh-worker-sandbox.cs')
  await writeFile(source, LAUNCHER_SOURCE)
  const temporary = `${launcher}.${process.pid}.tmp.exe`
  try {
    await run([compiler, '/nologo', '/target:exe', `/out:${temporary}`, source])
  } catch (error) {
    await rm(temporary, { force: true })
    return withoutSandbox(`the AppContainer launcher did not compile: ${error instanceof Error ? error.message : String(error)}`)
  }
  let sid: string
  try {
    sid = (await run([temporary, '--sid'])).trim()
  } catch (error) {
    await rm(temporary, { force: true })
    return withoutSandbox(`the AppContainer profile could not be opened: ${error instanceof Error ? error.message : String(error)}`)
  }
  if (!SID_PATTERN.test(sid)) {
    await rm(temporary, { force: true })
    return withoutSandbox(`the AppContainer profile reported an unusable SID (${sid})`)
  }
  await rm(launcher, { force: true })
  await rename(temporary, launcher)
  await writeFile(sidFile, `${sid}\n`)
  // The container reads the state directory — the git config, the shims, the repository cache and the ticket
  // worktrees — and writes nothing here; write access to a worktree is granted per ticket by `ensureWorkspaceGrant`.
  await run(['icacls', stateDir, '/grant', `*${sid}:(OI)(CI)(RX)`, '/T', '/C']).catch((error: unknown) => {
    log(`the state directory grant did not apply: ${error instanceof Error ? error.message : String(error)}`)
  })
  // `fetch_page` lands each response in this directory, and the container writes it through `curl --output`. The
  // state directory is read-only to the profile on purpose, so the scratch directory needs its own write rule; it
  // is created here, while the rights are held, because a directory the host creates later inherits read-only.
  const scratch = pageScratchDir(stateDir)
  try {
    await mkdir(scratch, { recursive: true })
    await run(['icacls', scratch, '/grant', `*${sid}:(OI)(CI)(M)`, '/T', '/C'])
  } catch (error) {
    await discard()
    return withoutSandbox(`the page scratch directory is not writable by the container: ${error instanceof Error ? error.message : String(error)}`)
  }
  const systemRoot = process.env.SystemRoot ?? 'C:\\Windows'
  // NTFS checks every directory on the way to `stateDir` for the container's token as well, and the drive root and the
  // user's own directory carry no rule for `ALL APPLICATION PACKAGES`: without these the grant above is unreachable
  // and every worker command fails with `Permission denied`. Traverse only, no inheritance, so the state directory's
  // own rule stays the one that decides what the container reads under it.
  const ancestors = ancestorsOf(stateDir)
  const root = ancestors[ancestors.length - 1]
  for (const ancestor of ancestors) {
    try {
      // icacls reads a forward slash as the start of one of its own options, so `D:/dsh-superagent` arrives as
      // `D:` plus the flag `/dsh-superagent` and exits 1 without touching an ACL. Native tools get native paths.
      const target = ancestor.replace(/\//g, '\\')
      await run(['icacls', target, '/grant', `*${sid}:(RX)`], 30_000)
    } catch (error) {
      // The drive root usually already lets every package traverse `\`, and `icacls` on it can block for minutes on a
      // busy volume. A failure there is left to the smoke test below — which is what actually decides whether the
      // container reaches the deployment — instead of turning the sandbox off for a grant that was probably redundant.
      if (ancestor !== root) {
        await discard()
        return withoutSandbox(`the AppContainer cannot traverse ${ancestor}: ${error instanceof Error ? error.message : String(error)}`)
      }
      log(`the grant on ${ancestor} did not apply; the smoke test below decides whether workers still reach the deployment: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  // Starting `git` under the profile token is the proof that matters: it is the one program no worker runs without,
  // and it fails when the profile was never registered, when a directory on the way to it denies the container, or
  // when the AppModel refuses the token. Listing the state directory proves the same token reaches the files a worker
  // actually works on — `git --version` alone passes on an install under Program Files while every path under the
  // deployment is still denied. Any failure keeps the sandbox off instead of breaking every worker.
  try {
    await run([launcher, 'git', '--version'])
    const listing = await run([launcher, join(systemRoot, 'System32', 'cmd.exe'), '/d', '/c', 'dir /b'])
    if (!listing.trim()) throw new Error('the container listed nothing in the state directory')
  } catch (error) {
    await discard()
    return withoutSandbox(`the AppContainer sandbox did not start a worker command: ${error instanceof Error ? error.message : String(error)}`)
  }
  const isolation = join(systemRoot, 'System32', 'CheckNetIsolation.exe')
  const listed = async (): Promise<boolean> => {
    const listing = await run([isolation, 'LoopbackExempt', '-s']).catch(() => '')
    return listing.includes(APP_CONTAINER_PROFILE) || listing.includes(sid)
  }
  // A worker reaches the panel and the model proxy over 127.0.0.1, which an AppContainer withholds until its profile
  // is on the loopback exemption list. setup already holds the rights, so it adds the entry once rather than leaving
  // every deployment to an operator's manual step; when that does not take, the sandbox stays off below.
  if (!await listed()) {
    await run([isolation, ...loopbackExemptArgv()]).catch((error: unknown) => {
      log(`the loopback exemption did not apply: ${error instanceof Error ? error.message : String(error)}`)
    })
  }
  if (!await listed()) {
    await discard()
    return withoutSandbox(
      `the AppContainer profile is still not loopback-exempt; an administrator enables it once with CheckNetIsolation.exe LoopbackExempt -a -n=${APP_CONTAINER_PROFILE}`)
  }
  // Written last, and only after the smoke test and the exemption list passed: the next setup trusts this file plus
  // one live check, so it must never describe a sandbox that was not seen working.
  await writeFile(readyFile, `${JSON.stringify({ sid, source: launcherFingerprint(), provenAt: new Date().toISOString() })}\n`)
  return { launcher, sid }
}
