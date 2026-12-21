import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import * as nodeModule from "node:module";
import { AutomationError, type Json } from "../domain/json.js";
import type { CodeRequest, CodeRunner } from "../ports/engine.js";

export interface SandboxLimits { ownTime: number; memory: number; output: number; cpu: number }
const defaults: SandboxLimits = {ownTime:10000,memory:64,output:1048576,cpu:15};

/** Runs in the child. The code gets its own global object without process, network, timers or modules.
 *  Only text crosses the border, so no object of this process can be reached from the code. */
const boot = `
import vm from "node:vm";
const context = vm.createContext({},{codeGeneration:{strings:false,wasm:false}});
const write = process.stdout.write.bind(process.stdout);
const start = vm.runInContext(\`(() => {
  "use strict";
  for (const name of ["console","ArrayBuffer","SharedArrayBuffer","DataView","Atomics","WebAssembly","Int8Array","Uint8Array","Uint8ClampedArray","Int16Array","Uint16Array",
    "Int32Array","Uint32Array","Float16Array","Float32Array","Float64Array","BigInt64Array","BigUint64Array"]) delete globalThis[name];
  const {parse,stringify} = JSON, P = Promise, E = Error, S = String;
  const waiting = new Map(), get = waiting.get.bind(waiting), set = waiting.set.bind(waiting), drop = waiting.delete.bind(waiting);
  return write => {
    let count = 0;
    const send = value => write(stringify(value) + "\\\\n");
    const fail = error => { let message = "failed"; try { message = S(error && error.message || error).slice(0,1000); } catch {} send({type:"error",message}); };
    return {
      reply(text) { const {id,output} = parse(text); const done = get(id); drop(id); if (done) done(output); },
      run(main,text) {
        const {input,event,now} = parse(text);
        const ccc = Object.freeze({input,event,now,call:(operation,value) => new P(done => { const id = count++; set(id,done); send({type:"call",id,operation:S(operation),input:value === undefined ? {} : value}); })});
        if (typeof main !== "function") return fail(new E("export default async function (ccc) { ... } 형식으로 작성하세요."));
        (async () => main(ccc))().then(output => send({type:"done",output:output === undefined ? {} : output})).catch(fail);
      },
    };
  };
})()\`,context)(text => { write(text); });
let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("end",() => process.exit(0));
process.stdin.on("data",async chunk => {
  buffer += chunk;
  for (let at; (at = buffer.indexOf("\\n")) >= 0;) {
    const line = buffer.slice(0,at); buffer = buffer.slice(at + 1);
    const message = JSON.parse(line);
    if (message.type !== "start") { start.reply(line); continue; }
    try {
      const code = new vm.SourceTextModule(message.source,{context,identifier:"automation.ts"});
      await code.link(() => { throw new Error("import는 사용할 수 없습니다. ccc.call을 사용하세요."); });
      await code.evaluate();
      start.run(code.namespace.default,JSON.stringify({input:message.input,event:message.event,now:message.now}));
    } catch (error) { write(JSON.stringify({type:"error",message:String(error?.message ?? error).slice(0,1000)}) + "\\n"); }
  }
});
`;

type Strip = (source: string) => string;
// Older Node versions neither remove types nor restrict a process, so code steps stay off there.
// eslint-disable-next-line n/no-unsupported-features/node-builtins -- checked before every use
const strip = (nodeModule as unknown as Record<string,Strip | undefined>)["stripTypeScriptTypes"];
export const codeSupported = () => !!strip && process.allowedNodeEnvironmentFlags.has("--permission");
const unsupported = "코드 단계에는 Node.js 22.13 이상이 필요합니다.";
function compile(source: string) {
    if (!codeSupported()) throw new AutomationError("unsupported",unsupported);
    try { return strip!(source); }
    catch (error) { throw new AutomationError("code","코드를 읽을 수 없습니다: " + (error as Error).message.split("\n").filter(Boolean).slice(0,3).join(" ").slice(0,400)); }
}

/** Not a boundary against an attacker who can break V8 or Node itself. It has the same OS user. */
export function sandbox(limits: Partial<SandboxLimits> = {}): CodeRunner {
    const {ownTime,memory,output:largest,cpu} = {...defaults,...limits};
    return {
        check(source) { try { compile(source); return undefined; } catch (error) { return (error as Error).message; } },
        run({source,input,event,now,signal,call}: CodeRequest): Promise<Json> {
            const code = compile(source);
            // Nothing of the installed files is used, only Node.js itself. Its update may remove the running one.
            if (!existsSync(process.execPath)) throw new AutomationError("restart-needed","Node.js가 새로 설치되어 코드를 실행할 수 없습니다. 설정의 서버에서 서버를 다시 시작한 뒤 시도하세요.");
            const args = ["--permission","--max-old-space-size=" + memory,"--experimental-vm-modules","--disallow-code-generation-from-strings","--no-warnings","--input-type=module","-e",boot];
            // Without its parent an endless loop could not be stopped by the time limit below. The system ends it.
            const [file,all] = process.platform === "win32" ? [process.execPath,args]
                : ["/bin/sh",["-c",`ulimit -t ${cpu}; exec "$0" "$@"`,process.execPath,...args]];
            return new Promise<Json>((done,fail) => {
                const child = spawn(file,all,{cwd:process.platform === "win32" ? undefined : "/",stdio:["pipe","pipe","pipe"],windowsHide:true,
                    env:process.platform === "win32" ? {SystemRoot:process.env.SystemRoot} : {}});
                let left = ownTime, since = Date.now(), open = 0, received = 0, text = "", problem = "", over = false;
                let timer: NodeJS.Timeout | undefined;
                const finish = (end: () => void) => {
                    if (over) return;
                    over = true;
                    clearTimeout(timer);
                    signal.removeEventListener("abort",stop);
                    child.kill("SIGKILL");
                    end();
                };
                const refuse = (code: string, message: string) => finish(() => fail(new AutomationError(code,message)));
                const stop = () => refuse("cancelled","코드 실행을 멈췄습니다.");
                // Only the time of the code counts, not the time CCC needs to answer it.
                const resume = () => { since = Date.now(); timer = setTimeout(() => refuse("time-limit",`코드가 ${ownTime / 1000}초 안에 끝나지 않았습니다.`),Math.max(1,left)); };
                const hold = () => { clearTimeout(timer); left -= Date.now() - since; };
                const send = (value: object) => { if (!over) child.stdin.write(JSON.stringify(value) + "\n"); };
                function receive(line: string) {
                    let message: {type?: string; id?: unknown; operation?: unknown; input?: Json; output?: Json; message?: unknown};
                    try { message = JSON.parse(line) as typeof message; } catch { return refuse("code","코드가 잘못된 응답을 보냈습니다."); }
                    if (message.type === "done") return finish(() => done(message.output ?? {}));
                    if (message.type === "error") return refuse("code",String(message.message).slice(0,1000));
                    if (message.type !== "call" || typeof message.operation !== "string") return refuse("code","코드가 잘못된 요청을 보냈습니다.");
                    const {id} = message;
                    if (open++ === 0) hold();
                    if (open > 100) return refuse("limit","코드가 작업을 너무 많이 요청했습니다.");
                    call(message.operation,message.input ?? {}).then(output => { if (--open === 0 && !over) resume(); send({type:"reply",id,output}); },
                        (error: unknown) => finish(() => fail(error)));
                }
                child.on("error",error => refuse("code","코드를 실행할 수 없습니다: " + error.message));
                child.stdin.on("error",() => { /* its exit says why */ });
                child.stderr.on("data",(chunk: Buffer) => { if (problem.length < 4000) problem += String(chunk); });
                child.stdout.setEncoding("utf8");
                child.stdout.on("data",(chunk: string) => {
                    if (over) return;
                    received += chunk.length;
                    if (received > largest) return refuse("too-large","코드가 너무 많은 내용을 보냈습니다.");
                    text += chunk;
                    for (let at; !over && (at = text.indexOf("\n")) >= 0;) { const line = text.slice(0,at); text = text.slice(at + 1); receive(line); }
                });
                child.on("close",(_code,ended) => refuse("code",/heap|memory/i.test(problem) ? `코드가 메모리 ${memory}MB를 넘었습니다.` : ended === "SIGXCPU" || ended === "SIGKILL" ? "코드가 CPU 한도를 넘었습니다."
                    : "코드가 결과 없이 끝났습니다."));
                signal.addEventListener("abort",stop);
                if (signal.aborted) return stop();
                resume();
                send({type:"start",source:code,input,event,now});
            });
        },
    };
}
