// What Codex can do in a folder that it may only read, with and without the sandbox of Windows.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import * as codex from "../real-tests/fixtures/codex-model.mjs";
let cmd = "";
const m = await codex.model(({request,use}) => { const last = request.input.at(-1); return last.type === "function_call_output" ? "OUT " + (typeof last.output === "string" ? last.output : JSON.stringify(last.output)).slice(0,300).replaceAll("\n"," ") : use("exec_command",{cmd}); });
const home = mkdtempSync(join(tmpdir(),"cx-")), project = join(home,"가게 shop"); mkdirSync(project); writeFileSync(join(project,"README.md"),"# shop\n"); writeFileSync(join(home,"config.toml"),codex.settings(m.port,"/nowhere"));
const bin = join(process.env.DAILY_TOOLS,"node_modules/@openai/codex/bin/codex.js");
for (const more of [[],["-c",'windows.sandbox="unelevated"']]) for (cmd of ["Get-Content README.md","Get-ChildItem -Recurse | Select-String shop","git log -3","rg shop","node -e \"console.log(1+1)\"","Get-Content README.md; Set-Content made x"]) {
    const from = Date.now(); let out = "";
    await new Promise(done => { const c = spawn(process.execPath,[bin,"exec","--json","--sandbox=read-only","--skip-git-repo-check",...more,"x"],{cwd:project,env:{...process.env,CODEX_HOME:home},stdio:["ignore","pipe","pipe"],windowsHide:true}); c.stdout.on("data",d => { out += d; }); c.stderr.on("data",d => { out += d; }); c.on("exit",done); setTimeout(() => c.kill(),90000); });
    console.log("CX",more.at(-1) ?? "plain","|",cmd,"|",/"text":"(OUT[^\n]*)"/.exec(out)?.[1] ?? out.slice(-400),"| made",existsSync(join(project,"made")),(Date.now() - from) + " ms"); rmSync(join(project,"made"),{force:true});
}
process.exit(0);
