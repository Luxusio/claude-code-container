import { execFileSync } from "node:child_process";
import { expect, it, vi } from "vitest";
import { sandbox } from "../automation/adapters/sandbox.js";
import type { Json } from "../automation/domain/json.js";

/** Lines of the number of the parent and the command of every process. */
const processes: [string,string[]] = process.platform === "win32"
    ? ["powershell.exe",["-NoProfile","-Command","Get-CimInstance Win32_Process | ForEach-Object { [string]$_.ParentProcessId + ' ' + $_.CommandLine }"]]
    : ["/bin/ps",["-A","-o","ppid=,command="]];
const main = (body: string) => "export default async function (ccc: any): Promise<unknown> { " + body + " }";
const run = (source: string, call = vi.fn(async (_operation: string, input: Json): Promise<Json> => ({got:input})), limits = {}) =>
    sandbox({ownTime:1500,...limits}).run({source,input:{a:1},event:{type:"t"},now:5,signal:new AbortController().signal,call});

it("runs typed code that only sees its input and the offered requests", async () => {
    const call = vi.fn(async (_operation: string, input: Json): Promise<Json> => ({got:input}));
    expect(await run(main("const r: any = await ccc.call('x/y',{n:ccc.input.a}); return {r,now:ccc.now,type:ccc.event.type as string};"),call)).toEqual({r:{got:{n:1}},now:5,type:"t"});
    expect(call).toHaveBeenCalledExactlyOnceWith("x/y",{n:1});
    expect(sandbox().check("export default (a: ) => 1")).toContain("코드를 읽을 수 없습니다");
    await expect(run("export default 3")).rejects.toThrow(/export default async function/);
    await expect(run(main("throw new Error('내 오류')"))).rejects.toThrow("내 오류");
});

it("keeps environment, files, programs, network and modules away", async () => {
    vi.stubEnv("SECRET_FOR_TEST","do-not-leak");
    try {
        expect(await run(main("return [typeof process,typeof require,typeof fetch,typeof setTimeout,typeof console,typeof ArrayBuffer,typeof WebAssembly]"))).toEqual(Array(7).fill("undefined"));
        for (const module of ["node:fs","node:child_process","node:net"]) await expect(run(`import x from "${module}";` + main("return typeof x"))).rejects.toThrow(/import/);
        await expect(run(main("const fs = await import('node:fs'); return fs.readFileSync('/etc/hosts','utf8')"))).rejects.toThrow();
        await expect(run(main("return (globalThis as any).constructor.constructor('return process')().env"))).rejects.toThrow(/Code generation/);
        // Errors made by Node are objects of the other side. They must not open a way to it either.
        await expect(run(main("try { await import('node:fs') } catch (e: any) { return e.constructor.constructor('return process')().env }"))).rejects.toThrow(/Code generation/);
        await expect(run(main("return ccc.call.constructor('return process')()"))).rejects.toThrow(/Code generation/);
    } finally { vi.unstubAllEnvs(); }
});

it("ends loops, floods and large memory use, and leaves no process behind", async () => {
    await expect(run(main("for (;;);"))).rejects.toMatchObject({code:"time-limit"});
    await expect(run("for (;;); export default 1")).rejects.toMatchObject({code:"time-limit"});
    await expect(run(main("await new Promise(() => {})"))).rejects.toMatchObject({code:"time-limit"});
    await expect(run(main("return 'x'.repeat(3e6)"))).rejects.toMatchObject({code:"too-large"});
    await expect(run(main("for (let i = 0; i < 1e5; i++) void ccc.call('a/b',{}); await new Promise(() => {})"),vi.fn(() => new Promise<Json>(() => {})))).rejects.toMatchObject({code:"limit"});
    await expect(run(main("const a = []; for (;;) a.push('x'.repeat(100) + a.length);"),undefined,{ownTime:20000})).rejects.toThrow(/메모리/);
    const abort = new AbortController();
    const task = sandbox().run({source:main("for (;;);"),input:{},event:{},now:1,signal:abort.signal,call:async () => 1});
    setTimeout(() => abort.abort(),200);
    await expect(task).rejects.toMatchObject({code:"cancelled"});
    await vi.waitFor(() => expect(execFileSync(...processes,{encoding:"utf8",maxBuffer:64 * 1024 * 1024}).split("\n").filter(l => l.trim().startsWith(process.pid + " ") && l.includes("--permission"))).toEqual([]),5000);
});
