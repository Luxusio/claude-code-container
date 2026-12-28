import * as net from "node:net";
import { once } from "node:events";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as runtimeFacade from "../../container-runtime.js";
import { normalizeNativeRuntimeCall, preloadNativeRuntimeFixture } from "../helpers/native-runtime-fixture.js";
import type { RuntimeName } from "../../runtime/domain/container-runtime.js";
import { createLocalhostProxy } from "../../network/application/localhost-proxy.js";
import { proxyConnection, startProxy, stopProxy, tryConnect, PROXY_PORT } from "../../localhost-proxy.js";
import { setupLocalhostProxy } from "../../localhost-proxy-setup.js";
import { canonicalWindowsPowerShellPath, hiddenWindowsPowerShellArgs } from "@ccc/device-lab/providers/state/windows-system-powershell.mjs";

const probe = vi.hoisted(() => ({ runtime: "docker", spawn: vi.fn(), reach: vi.fn(() => ({reachable:false,latencyMs:7})) }));
vi.mock("child_process", () => ({spawnSync:probe.spawn}));
vi.mock("../../container-runtime.js", async original => ({
    ...await original<typeof import("../../container-runtime.js")>(),
    runtimeCli:()=>probe.runtime,isContainerHostRemote:()=>true,
}));
vi.mock("../../network-reach.js", () => ({detectHostNetworkReach:probe.reach}));

const sockets = new Set<net.Socket>(); const servers = new Set<net.Server>();
beforeEach(() => {
    probe.runtime = "docker";
    preloadNativeRuntimeFixture(runtimeFacade);
});
/** Tests that end connections on purpose: on Windows the other side often sees a reset, also after the test. `once` still reports one that a test waits on. */
function track(socket: net.Socket) { sockets.add(socket); socket.on("error", () => undefined); return socket; }
const fixtureHost = "::1";
const canRunContainerBash = process.platform !== "win32" && existsSync("/bin/bash");
const failedDialHolders = new Set<() => Promise<void>>();
async function listen(connection: (socket: net.Socket) => void) {
    const server = net.createServer(socket => connection(track(socket))); servers.add(server);
    server.listen(0, fixtureHost); await once(server, "listening");
    const address = server.address(); if (!address || typeof address === "string") throw new Error("Missing private listener");
    return { server, port: address.port };
}
// Keep the failed-dial allocation bound until all native dials finish. Linux
// refuses the connection; Darwin drops its SYN until the existing dial deadline.
// IPv4 localhost may be redirected by the container's existing proxy rules.
const failedDialProgram = String.raw`
import socket, sys, os, json, time
root, nonce = sys.argv[1:]
if os.getcwd() != root or not (sys.flags.isolated and sys.flags.no_site):
    raise RuntimeError('invalid private failed-dial holder startup')
sock = socket.socket(socket.AF_INET6, socket.SOCK_STREAM, socket.IPPROTO_TCP)
try:
    sock.setsockopt(socket.IPPROTO_IPV6, socket.IPV6_V6ONLY, 1)
    sock.bind(('::1', 0))
    generation = open('/proc/self/stat').read().split()[21] if sys.platform.startswith('linux') else str(time.monotonic_ns())
    print(json.dumps({'type':'ready','pid':os.getpid(),'pgid':os.getpgid(0) if hasattr(os, 'getpgid') else None,
        'generation':generation,'root':root,'nonce':nonce,'descriptor':sock.fileno(),
        'address':sock.getsockname(),'phase':'bound','socketType':sock.getsockopt(socket.SOL_SOCKET,socket.SO_TYPE),'protocol':sock.proto,
        'soError':sock.getsockopt(socket.SOL_SOCKET,socket.SO_ERROR)}), flush=True)
    if sys.stdin.readline().strip() != nonce:
        raise RuntimeError('unauthenticated private failed-dial holder stop')
    print(json.dumps({'type':'before-close','nonce':nonce,'descriptor':sock.fileno(),
        'address':sock.getsockname(),'socketType':sock.getsockopt(socket.SOL_SOCKET,socket.SO_TYPE),'protocol':sock.proto,
        'soError':sock.getsockopt(socket.SOL_SOCKET,socket.SO_ERROR)}), flush=True)
finally:
    sock.close()
print(json.dumps({'type':'closed','nonce':nonce,'descriptor':sock.fileno()}), flush=True)
`;
// Windows has a system .NET runtime but need not have Python. Bind a real TCP
// socket without Listen, retaining the allocation through the same stop nonce.
const failedDialWindowsProgram = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$root = $env:CCC_PRIVATE_FAILED_DIAL_ROOT
$nonce = $env:CCC_PRIVATE_FAILED_DIAL_NONCE
if (-not [string]::Equals([Environment]::CurrentDirectory, $root, [StringComparison]::OrdinalIgnoreCase) -or -not $nonce) {
    throw 'invalid private failed-dial holder startup'
}
$socket = [Net.Sockets.Socket]::new([Net.Sockets.AddressFamily]::InterNetworkV6, [Net.Sockets.SocketType]::Stream, [Net.Sockets.ProtocolType]::Tcp)
function Write-HeldSocketFrame([string]$type) {
    $endpoint = $socket.LocalEndPoint
    $frame = @{
        type = $type; nonce = $nonce; descriptor = $socket.Handle.ToInt64()
        address = @($endpoint.Address.ToString(), $endpoint.Port, 0, 0)
        socketType = [int]$socket.SocketType; protocol = [int]$socket.ProtocolType
        soError = [int]$socket.GetSocketOption([Net.Sockets.SocketOptionLevel]::Socket, [Net.Sockets.SocketOptionName]::Error)
    }
    if ($type -eq 'ready') {
        $frame.pid = $PID; $frame.pgid = $null; $frame.root = $root; $frame.phase = 'bound'
        $frame.generation = [Diagnostics.Process]::GetCurrentProcess().StartTime.ToUniversalTime().Ticks.ToString([Globalization.CultureInfo]::InvariantCulture)
    }
    [Console]::Out.WriteLine(($frame | ConvertTo-Json -Compress))
    [Console]::Out.Flush()
}
try {
    $socket.DualMode = $false
    $socket.ExclusiveAddressUse = $true
    $socket.Bind([Net.IPEndPoint]::new([Net.IPAddress]::IPv6Loopback, 0))
    Write-HeldSocketFrame 'ready'
    if ([Console]::In.ReadLine() -cne $nonce) { throw 'unauthenticated private failed-dial holder stop' }
    Write-HeldSocketFrame 'before-close'
} finally { $socket.Dispose() }
$disposed = $false
try { [void]$socket.GetSocketOption([Net.Sockets.SocketOptionLevel]::Socket, [Net.Sockets.SocketOptionName]::Error) }
catch {
    $failure = $_.Exception
    while ($failure.InnerException) { $failure = $failure.InnerException }
    if ($failure -is [ObjectDisposedException]) { $disposed = $true } else { throw }
}
if (-not $disposed) { throw 'private failed-dial holder socket remained open' }
[Console]::Out.WriteLine((@{ type = 'closed'; nonce = $nonce; descriptor = -1 } | ConvertTo-Json -Compress))
[Console]::Out.Flush()
`;
interface FailedDialReceipt {
    type: string; pid: number; pgid: number | null; generation: string;
    root: string; nonce: string; descriptor: number; address: [string, number, number, number];
    phase: "bound"; socketType: number; protocol: number; soError: number;
}
async function failedDialPort() {
    const directory = mkdtempSync(join(tmpdir(), "ccc-proxy-failed-dial-"));
    const nonce = randomBytes(24).toString("hex");
    const native = await vi.importActual<typeof import("child_process")>("child_process");
    const windows = process.platform === "win32";
    const executable = windows ? canonicalWindowsPowerShellPath() : "/usr/bin/python3";
    if (!executable) throw new Error(`Private IPv6 failed-dial fixture requires trusted system PowerShell; retained ${directory}`);
    const args = windows ? hiddenWindowsPowerShellArgs(["-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand",
        Buffer.from(failedDialWindowsProgram, "utf16le").toString("base64")])
        : ["-I", "-S", "-c", failedDialProgram, directory, nonce];
    const env: NodeJS.ProcessEnv = windows ? {
        SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR,
        CCC_PRIVATE_FAILED_DIAL_ROOT: directory, CCC_PRIVATE_FAILED_DIAL_NONCE: nonce,
    } : {};
    const options = { cwd: directory, env, stdio: ["pipe", "pipe", "pipe"] as ["pipe", "pipe", "pipe"], windowsHide: true, shell: false };
    const child = native.spawn(executable, args, options);
    let stdout = "", stderr = "", stopped = false;
    let readyResolve!: (value: FailedDialReceipt) => void;
    let readyReject!: (error: Error) => void;
    const ready = new Promise<FailedDialReceipt>((resolve, reject) => { readyResolve = resolve; readyReject = reject; });
    child.stdout.on("data", chunk => {
        stdout += chunk.toString();
        if (stdout.includes("\n")) {
            try { readyResolve(JSON.parse(stdout.split("\n")[0])); }
            catch (error) { readyReject(error as Error); }
        }
    });
    child.stderr.on("data", chunk => { stderr += chunk.toString(); });
    child.stdin.on("error", error => { stderr += `stdin: ${error.message}\n`; readyReject(error); });
    child.on("error", error => readyReject(new Error(`Private IPv6 failed-dial fixture requires ${executable}: ${error.message}; retained ${directory}`)));
    const joined = new Promise<{code:number|null; signal:NodeJS.Signals|null}>(resolve => child.on("close", (code, signal) => {
        readyReject(new Error(`Private IPv6 failed-dial holder closed before READY: ${stderr}; retained ${directory}`));
        resolve({code, signal});
    }));
    const stop = async () => {
        if (stopped) return;
        stopped = true;
        child.stdin.end(nonce + "\n");
        const result = await joined;
        writeFileSync(join(directory, "receipt.json"), JSON.stringify({executable,args,options,pid:child.pid,stdout,stderr,result}));
        try {
            expect(result).toEqual({code:0,signal:null}); expect(stderr).toBe("");
            const frames = stdout.trim().split("\n").map(line => JSON.parse(line));
            expect(frames).toHaveLength(3);
            expect(frames[1]).toMatchObject({type:"before-close",nonce,descriptor:frames[0].descriptor,address:frames[0].address,socketType:1,protocol:6,soError:0});
            expect(frames[2]).toEqual({type:"closed",nonce,descriptor:-1});
        } catch (error) { throw new Error(`Private failed-dial holder cleanup failed; retained ${directory}: ${String(error)}`); }
        failedDialHolders.delete(stop);
        rmSync(directory, {recursive:true,force:true});
    };
    failedDialHolders.add(stop);
    const receipt = await ready;
    expect(receipt).toMatchObject({type:"ready",pid:child.pid,root:directory,nonce,phase:"bound",socketType:1,protocol:6,soError:0});
    expect(receipt.descriptor).toBeGreaterThanOrEqual(0);
    expect(receipt.generation).toMatch(/^\d+$/);
    if (process.platform !== "win32") expect(receipt.pgid).toBeGreaterThan(0);
    expect(receipt.address[0]).toBe(fixtureHost); expect(receipt.address[1]).toBeGreaterThan(0);
    return receipt.address[1] as number;
}
afterEach(async () => {
    probe.spawn.mock.calls.forEach(call => normalizeNativeRuntimeCall(call));
    for (const socket of sockets) socket.destroy(); sockets.clear();
    await Promise.all([...servers].map(server => server.listening ? new Promise<void>(resolve => server.close(() => resolve())) : Promise.resolve())); servers.clear();
    await Promise.all([...failedDialHolders].map(stop => stop()));
    vi.restoreAllMocks(); vi.clearAllMocks();
});
it.each([false, true])("actual native Socket forwarding is bidirectional with fallback=%s", async fallback => {
    const received: Buffer[] = []; let remote!: net.Socket;
    const upstream = await listen(socket => { remote = socket; socket.on("data", chunk => { received.push(chunk); socket.write(Buffer.from("reply:" + chunk.toString())); }); });
    const localPort = fallback ? await failedDialPort() : upstream.port;
    const proxy = await listen(socket => { void proxyConnection(socket, localPort, fixtureHost, fixtureHost, upstream.port); });
    const client = track(net.createConnection({ host: fixtureHost, port: proxy.port }));
    await once(client, "connect"); const response = once(client, "data"); client.write(Buffer.from("raw"));
    expect((await response)[0].toString()).toBe("reply:raw"); expect(Buffer.concat(received).toString()).toBe("raw");
    const unsolicited = once(client, "data"); remote.write(Buffer.from("from-upstream"));
    expect((await unsolicited)[0].toString()).toBe("from-upstream");
});

it.each(["close-delivered", "destroyed-before-close"] as const)("a native client terminated with %s sends no buffered bytes to a late connected upstream", async termination => {
    const owned = new Set<net.Socket>(); const observedClosures: Promise<void>[] = [];
    const received: Buffer[] = []; let releaseDial!: () => void;
    const dialBarrier = new Promise<void>(resolve => { releaseDial = resolve; });
    let resolveDial!: (socket: net.Socket) => void;
    const connectedDial = new Promise<net.Socket>(resolve => { resolveDial = resolve; });
    let resolveRemote!: (socket: net.Socket) => void;
    const acceptedRemote = new Promise<net.Socket>(resolve => { resolveRemote = resolve; });
    let resolveClient!: (socket: net.Socket) => void;
    const acceptedClient = new Promise<net.Socket>(resolve => { resolveClient = resolve; });
    let resolveInput!: () => void;
    const bufferedInput = new Promise<void>(resolve => { resolveInput = resolve; });
    let forwarding: Promise<void> | undefined;
    const own = (socket: net.Socket) => { owned.add(socket); return socket; };
    const closed = (socket: net.Socket) => {
        const result = new Promise<void>(resolve => socket.once("close", () => resolve()));
        observedClosures.push(result); return result;
    };
    try {
        const upstream = await listen(socket => {
            own(socket); socket.on("data", chunk => received.push(chunk)); resolveRemote(socket);
        });
        const application = createLocalhostProxy<Buffer, net.Socket>({connect: async (host, port) => {
            const socket = own(track(net.createConnection({host, port})));
            await once(socket, "connect"); resolveDial(socket);
            await dialBarrier; return socket;
        }});
        const proxy = await listen(socket => {
            own(socket); socket.once("data", () => resolveInput());
            forwarding = application.proxyConnection(socket, upstream.port, fixtureHost);
            resolveClient(socket);
        });
        const frontend = own(track(net.createConnection({host: fixtureHost, port: proxy.port})));
        await once(frontend, "connect"); frontend.write(Buffer.from("must-stay-private"));
        const [client, dial, remote] = await Promise.all([acceptedClient, connectedDial, acceptedRemote]);
        await bufferedInput;
        let closeDelivered = false;
        client.once("close", () => { closeDelivered = true; });
        const clientClosed = closed(client); const dialClosed = closed(dial);
        const remoteClosed = closed(remote); const frontendClosed = closed(frontend);
        if (termination === "close-delivered") {
            client.destroy(); await clientClosed;
        } else {
            client.destroy(new Error("native pending client failure"));
            expect(client.destroyed).toBe(true);
            expect(closeDelivered).toBe(false);
            expect(client.readableEnded).toBe(false);
        }
        releaseDial();
        if (!forwarding) throw new Error("Missing owned forwarding operation");
        await forwarding;
        await Promise.all([clientClosed, dialClosed, remoteClosed, frontendClosed]);
        expect(dial.destroyed).toBe(true);
        expect(Buffer.concat(received)).toHaveLength(0);
    } finally {
        releaseDial();
        for (const socket of owned) socket.destroy();
        await Promise.allSettled([...(forwarding ? [forwarding] : []), ...observedClosures]);
    }
});

it.each(["docker","podman"])("actual setup selects %s and exact 5000ms proc inspection without any TCP probe", runtime => {
    probe.runtime=runtime; preloadNativeRuntimeFixture(runtimeFacade, {runtime: runtime as RuntimeName});
    probe.spawn.mockReturnValue({status:0}); const warn=vi.spyOn(console,"warn").mockImplementation(()=>{});
    setupLocalhostProxy("private-container"); expect(probe.reach).toHaveBeenCalledWith("private-container",{timeoutMs:1500});
    const [command,args,options]=normalizeNativeRuntimeCall(probe.spawn.mock.calls[0]) as [string, string[], unknown]; expect(command).toBe(runtime);
    expect(args.slice(0,4)).toEqual(["exec","private-container","bash","-c"]);
    expect(args[4]).toBe('while read -r slot local_address remote_address state rest; do if [[ "$local_address" == "0100007F:4E1F" && "$state" == "0A" ]]; then exit 0; fi; done < /proc/net/tcp; exit 1');
    expect(options).toEqual({encoding:"utf-8",stdio:["pipe","pipe","pipe"],timeout:5000}); expect(warn).not.toHaveBeenCalled();
});
it.skipIf(!canRunContainerBash).each([
    ["0100007F:4E1F","0A",0], ["00000000:4E1F","0A",1], ["0200007F:4E1F","0A",1],
    ["0100007F:4E20","0A",1], ["0100007F:14E1F","0A",1], ["0100007F:4E1F","01",1],
])("actual production proc script inspects private table %s %s", async (address,state,status) => {
    probe.spawn.mockReturnValue({status:0}); setupLocalhostProxy("private-container");
    const script = (normalizeNativeRuntimeCall(probe.spawn.mock.calls[0])[1] as string[])[4];
    const actual = await vi.importActual<typeof import("child_process")>("child_process");
    const directory=mkdtempSync(join(tmpdir(),"ccc-proxy-proc-")); const table=join(directory,"tcp");
    try {
        writeFileSync(table,`sl local_address rem_address st rest\n0: ${address} 00000000:0000 ${state} rest\n`);
        const result=actual.spawnSync("/bin/bash",["-c",script.replace("/proc/net/tcp",'"$CCC_PRIVATE_TCP_TABLE"')],{
            encoding:"utf-8",timeout:1000,env:{...process.env,PATH:"",BASH_ENV:"",CCC_PRIVATE_TCP_TABLE:table},
        });
        expect(result.error).toBeUndefined(); expect(result.status).toBe(status); expect(result.stderr).toBe("");
    } finally {rmSync(directory,{recursive:true,force:true});}
});
it.each([{status:127},{status:null,error:new Error("timeout")},{status:0,error:new Error("spawn failure")}])("actual setup warns on native observation failure %o", result => {
    probe.runtime="podman"; preloadNativeRuntimeFixture(runtimeFacade, {runtime: "podman"});
    probe.spawn.mockReturnValue(result); const warn=vi.spyOn(console,"warn").mockImplementation(()=>{});
    setupLocalhostProxy("private-container"); expect(warn.mock.calls).toEqual([
        ["[ccc] WARNING: localhost proxy daemon not detected — host port access may fail."],
        ["[ccc]   check `podman logs private-container` for entrypoint errors."],
    ]);
});
it("both failed private allocated dials close the actual native client", async () => {
    const local = await failedDialPort(); const host = await failedDialPort();
    const proxy = await listen(socket => { void proxyConnection(socket, local, fixtureHost, fixtureHost, host); });
    const client = track(net.createConnection({ host: fixtureHost, port: proxy.port })); const closed = once(client, "close");
    await closed; expect(client.destroyed).toBe(true);
});
it("actual native dial returns the same connected Socket and preserves the native failed-dial outcome", async () => {
    const upstream = await listen(() => {}); const socket = track(await tryConnect(fixtureHost, upstream.port));
    expect(socket).toBeInstanceOf(net.Socket); expect(socket.remotePort).toBe(upstream.port);
    const port = await failedDialPort();
    const pending = tryConnect(fixtureHost, port);
    if (process.platform === "darwin") {
        await expect(pending).rejects.toMatchObject({ message: `Connection timeout to ${fixtureHost}:${port}` });
        await expect(pending).rejects.not.toHaveProperty("code");
    } else await expect(pending).rejects.toMatchObject({ code: "ECONNREFUSED" });
});
it("public start/stop binds an allocated loopback port and refuses missing original metadata", async () => {
    expect(PROXY_PORT).toBe(19999); const server = await startProxy(0); servers.add(server);
    const address = server.address(); if (!address || typeof address === "string") throw new Error("Missing proxy address");
    expect(address.address).toBe("127.0.0.1"); expect(address.port).toBeGreaterThan(0);
    const client = track(net.createConnection({ host: "127.0.0.1", port: address.port }));
    // Windows can report the refusal as a reset. It is one either way.
    await new Promise(done => client.once("close", done));
    expect(stopProxy(server)).toBeUndefined(); expect(server.listening).toBe(false);
});
