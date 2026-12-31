// How agents start on Windows, as far as another system can check it: what CCC looks for and what it would start.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { windowsHooks } from "../agent/adapters/hook-command.js";
import { nativeArguments } from "../agent/adapters/native.js";
import { program } from "../server/adapters/program.js";
import { terminalEnvironment } from "../terminal/adapters/shell.js";
import { temporaryHome } from "./helpers/terminal-owner.js";
import { trialHome } from "../../scripts/real-tests/trial-home.cjs";

let root: string;
beforeEach(() => { root = temporaryHome(); });
afterEach(() => { rmSync(root,{recursive:true,force:true}); });
function file(path: string, text = "") {
    mkdirSync(join(root,path,".."),{recursive:true});
    writeFileSync(join(root,path),text,{mode:0o755});
    return join(root,path);
}
/** What npm writes there. */
const shim = (target: string, before = '"%_prog%"  ') => `@ECHO off\r\nGOTO start\r\n:find_dp0\r\nSET dp0=%~dp0\r\nEXIT /b\r\n:start\r\nSETLOCAL\r\nCALL :find_dp0\r\n\r\n`
    + `IF EXIST "%dp0%\\node.exe" (\r\n  SET "_prog=%dp0%\\node.exe"\r\n) ELSE (\r\n  SET "_prog=node"\r\n)\r\n\r\n`
    + `endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & ${before}"%dp0%\\${target}" %*\r\n`;
const find = (name: string, ...folders: string[]) =>
    program(name,terminalEnvironment(root,{Path:folders.map(f => join(root,f)).join(";")},true),true);

it("finds a program by its ending in the order of the folders", () => {
    file("npm/claude","# sh");
    const own = file("local/claude.exe");
    file("other/claude.exe");
    expect(find("claude","npm","local","other")).toEqual({file:own,args:[]});
    expect(find("claude.exe","npm","local")).toEqual({file:own,args:[]});
    expect(() => find("codex","npm","local")).toThrow("codex is not installed");
});

it("finds a program in a folder that PATH names in quotes", () => {
    const own = file("Tools; new/claude.exe");
    expect(program("claude",terminalEnvironment(root,{Path:`/none;"${join(root,"Tools; new")}";/other`},true),true)).toEqual({file:own,args:[]});
});

it("starts the program behind a command file of npm or pnpm itself, and refuses one that it does not know", () => {
    file("npm/codex","# sh");
    file("npm/codex.cmd",shim("node_modules\\@openai\\codex\\bin\\codex.js"));
    expect(find("codex","npm")).toEqual({file:process.execPath,args:[join(root,"npm/node_modules/@openai/codex/bin/codex.js")]});
    file("npm/claude.cmd",shim("node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe",""));
    expect(find("claude","npm")).toEqual({file:join(root,"npm/node_modules/@anthropic-ai/claude-code/bin/claude.exe"),args:[]});
    file("pnpm/codex.cmd",'@IF EXIST "%~dp0\\node.exe" (\r\n  "%~dp0\\node.exe"  "%~dp0\\global\\5\\codex.js" %*\r\n) ELSE (\r\n  node  "%~dp0\\global\\5\\codex.js" %*\r\n)\r\n');
    expect(find("codex","pnpm")).toEqual({file:process.execPath,args:[join(root,"pnpm/global/5/codex.js")]});
    file("own/codex.cmd","@wsl codex %*");
    expect(() => find("codex","own")).toThrow("cannot start");
});

it("gives Claude its hooks without a shell, and Codex a line for every shell of Windows", () => {
    const home = join(root,"First Last"), hooks = windowsHooks(join(home,".ccc/hooks/1"),"C:\\CCC app\\node.exe",home), script = join(home,".ccc/hooks/1/hook.mjs");
    const claude = nativeArguments("claude","http://x",undefined,undefined,[],{hooks}), settings = JSON.parse(claude[claude.indexOf("--settings") + 1]);
    expect(settings.hooks.Interrupt).toEqual([{hooks:[{type:"command",command:"C:\\CCC app\\node.exe",args:[script,"activity"],timeout:2}]}]);
    // The folder has a space, which Git Bash cannot start without quotes.
    expect(settings.statusLine.command).toBe("powershell.exe -NoProfile -Command '& $env:CCC_HOOK_STATUS'");
    expect(hooks.env.CCC_HOOK_STATUS).toBe(join(home,".ccc/hooks/1/status.cmd"));
    const plain = "C:\\Users\\Luxus";
    expect(windowsHooks(join(plain,".ccc/hooks/1"),"node.exe",plain).status).toBe("~/.ccc/hooks/1/status.cmd");
    const line = `cmd.exe /d /s /c "%CCC_HOOK_COMMAND% activity"`;
    expect(hooks.env.CCC_HOOK_COMMAND).toBe(`"C:\\CCC app\\node.exe" "${script}"`);
    expect(nativeArguments("codex","http://x",undefined,undefined,[],{hooks}).find(a => a.startsWith("hooks.state="))).toContain(String.raw`"C:\\<session-flags>\\config.toml:interrupt:0:0"={trusted_hash="sha256:`);
    expect(nativeArguments("codex","http://x",undefined,undefined,[],{hooks})).toContain(`hooks.Interrupt=[{hooks=[{type="command",command=${JSON.stringify(line)},timeout=2}]}]`);
    const agy = nativeArguments("antigravity","http://x",undefined,undefined,[],{hooks});
    expect(JSON.parse(agy[agy.indexOf("--settings") + 1])).toEqual({
        statusLine:{type:"command",command:`cmd.exe /d /s /c "%CCC_HOOK_COMMAND% agy-status"`,enabled:true,stack_with_default:true},
    });
    expect(nativeArguments("antigravity","http://x",undefined,{text:"job",mode:"job"},[],{hooks})).not.toContain("--settings");
});

it("names a folder in the rules of Claude as Claude does on Windows", () => {
    const args = nativeArguments("claude","http://x",undefined,undefined,[],{readable:"C:\\Users\\a"});
    // The other separators follow the system that this runs on.
    expect(args[args.indexOf("--settings") + 1]).toContain(process.platform === "win32" ? "Read(//c/Users/a/**)" : "Read(//c\\\\Users");
});

const gitBash = "C:\\Program Files\\Git\\bin\\bash.exe", powershell = ["powershell.exe","-NoProfile","-Command"];
const shells: [string,string[],string][] = [["PowerShell",powershell,"Write-Output mine"],...(existsSync(gitBash) ? [["Git Bash",[gitBash,"-c"],"cat >/dev/null; echo mine"] as [string,string[],string]] : [])];
it.runIf(process.platform === "win32").each(shells.flatMap(([name,shell,own]) => ["Luxus","First Last","김경재"].map(user => ({name,shell,own,user}))))(
    "passes on what is left of the account and shows the status line of the user, from $name for $user", async ({shell,own,user}) => {
        const home = join(root,user), folder = join(home,".ccc/hooks/1"), heard: string[] = [];
        cpSync(join(import.meta.dirname,"../../scripts/agent-hooks"),folder,{recursive:true});
        const server = createServer((req,res) => { let body = ""; req.on("data",c => { body += c; }).on("end",() => { heard.push(req.url + body); res.end("{}"); }); });
        server.listen(0,"127.0.0.1");
        await once(server,"listening");
        try {
            const hooks = windowsHooks(folder,process.execPath,home);
            const show = async () => {
                const child = spawn(shell[0],[...shell.slice(1),hooks.status],{cwd:home,windowsHide:true,stdio:["pipe","pipe","ignore"],
                    env:{...process.env,/* Set by the Git Bash that these tests may run in. */ MSYSTEM:"",...trialHome(home),CLAUDE_CONFIG_DIR:"",CCC_AGENT_URL:"http://127.0.0.1:" + (server.address() as AddressInfo).port,CCC_AGENT_KEY:"k",...hooks.env}});
                let out = "";
                child.stdout.setEncoding("utf8").on("data",text => { out += text; });
                child.stdin.on("error",() => undefined).end(JSON.stringify({rate_limits:{five_hour:{used_percentage:20}},workspace:{project_dir:home}}));
                const [code] = await once(child,"close");
                return [code,out.trim()];
            };
            expect(await show()).toEqual([0,""]);
            mkdirSync(join(home,".claude"),{recursive:true});
            writeFileSync(join(home,".claude/settings.json"),JSON.stringify({statusLine:{type:"command",command:own}}));
            expect(await show()).toEqual([0,"mine"]);
            expect(heard).toEqual(Array(2).fill('/limits{"five_hour":{"used_percentage":20}}'));
        } finally { server.close(); server.closeAllConnections(); }
    });

it.runIf(process.platform === "win32").each([["cmd.exe",["cmd.exe","/d","/s","/c"]],["PowerShell",powershell]] as [string,string[]][])("runs the line for Codex in %s", async (_name,shell) => {
    const folder = join(root,"First Last (x86)","hooks");
    cpSync(join(import.meta.dirname,"../../scripts/agent-hooks"),folder,{recursive:true});
    const heard: string[] = [], server = createServer((req,res) => { heard.push(req.url!); req.resume().on("end",() => res.end("{}")); });
    server.listen(0,"127.0.0.1");
    await once(server,"listening");
    try {
        const hooks = windowsHooks(folder,process.execPath,root), line = hooks.line("conversation"), isCmd = shell[0] === "cmd.exe";
        const child = spawn(shell[0],[...shell.slice(1),isCmd ? `"${line}"` : line],{windowsHide:true,windowsVerbatimArguments:isCmd,stdio:["pipe","ignore","ignore"],
            env:{...process.env,CCC_AGENT_URL:"http://127.0.0.1:" + (server.address() as AddressInfo).port,CCC_AGENT_KEY:"k",...hooks.env}});
        child.stdin.on("error",() => undefined).end(JSON.stringify({session_id:"a"}));
        expect(await once(child,"close")).toEqual([0,null]);
        expect(heard).toEqual(["/conversation"]);
    } finally { server.close(); server.closeAllConnections(); }
});

it.runIf(process.platform === "win32").each(["Luxus","First Last","김경재"])(
    "runs the Antigravity statusLine hook in cmd.exe for %s and forwards user statusLine", async user => {
        const home = join(root,"agy-" + user), folder = join(home,".ccc/hooks/1"), binDir = join(home,"bin");
        mkdirSync(binDir,{recursive:true});
        cpSync(join(import.meta.dirname,"../../scripts/agent-hooks"),folder,{recursive:true});
        const sample = JSON.stringify({status:"SUCCESS",command:{name:"usage",data:{groups:[{name:"Gemini Models",buckets:[{window:"5h",remaining_fraction:0.75}]}]}}});
        writeFileSync(join(binDir,"agy.cjs"),`process.stdout.write(${JSON.stringify(sample)});`);
        writeFileSync(join(binDir,"agy.cmd"),`@"${process.execPath}" "%~dp0agy.cjs" %*\r\n`);
        const heard: string[] = [];
        const server = createServer((req,res) => {
            let body = "";
            req.on("data",c => { body += c; }).on("end",() => {
                heard.push(req.url + body);
                res.end(body === "{}" ? JSON.stringify({wanted:true}) : "{}");
            });
        });
        server.listen(0,"127.0.0.1");
        await once(server,"listening");
        try {
            const hooks = windowsHooks(folder,process.execPath,home), line = hooks.line("agy-status");
            const userScript = join(home,"my status.cjs");
            writeFileSync(userScript,`let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const p=JSON.parse(s);process.stdout.write("agy-user:"+p.model.id);});`);
            mkdirSync(join(home,".gemini/antigravity-cli"),{recursive:true});
            writeFileSync(join(home,".gemini/antigravity-cli/settings.json"),JSON.stringify({statusLine:{type:"command",command:`"${process.execPath}" "${userScript}"`}}));
            const child = spawn("cmd.exe",["/d","/s","/c",`"${line}"`],{cwd:home,windowsHide:true,windowsVerbatimArguments:true,stdio:["pipe","pipe","ignore"],
                env:{...process.env,...trialHome(home),PATH:binDir + ";" + process.env.PATH,CCC_AGENT_URL:"http://127.0.0.1:" + (server.address() as AddressInfo).port,CCC_AGENT_KEY:"k",...hooks.env}});
            let out = "";
            child.stdout.setEncoding("utf8").on("data",text => { out += text; });
            child.stdin.on("error",() => undefined).end(JSON.stringify({workspace:{project_dir:home},model:{id:"gemini"}}));
            expect(await once(child,"close")).toEqual([0,null]);
            expect(out.trim()).toBe("agy-user:gemini");
            expect(heard).toEqual(['/limits{}',expect.stringContaining('"Gemini Models"')]);
        } finally { server.close(); server.closeAllConnections(); }
    });
