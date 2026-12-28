// Tries the everyday tasks one after the other, each as a new user. From a built checkout:
//   DAILY_TOOLS=<folder> node scripts/daily/run.mjs [B2 C1 …]
// Installs CCC with npm into a folder of its own first, unless DAILY_CCC names one. A failed task is not repeated: a person has only one try.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const root = resolve(import.meta.dirname,"../.."), windows = process.platform === "win32";
const env = {...process.env,DAILY_OUT:resolve(process.env.DAILY_OUT ?? "results/daily")};
mkdirSync(env.DAILY_OUT,{recursive:true});
const npm = (...args) => {
    // npm is a script on Windows, which only a shell starts.
    const r = spawnSync(windows ? "npm.cmd" : "npm",windows ? args.map(a => /\s/.test(a) ? `"${a}"` : a) : args,{cwd:root,encoding:"utf8",shell:windows,maxBuffer:64 * 1024 * 1024});
    if (r.status !== 0) throw new Error("npm " + args[0] + ":\n" + r.stdout + r.stderr);
    return r.stdout;
};
if (!env.DAILY_CCC) {
    // The real name: /tmp is a link on a Mac, and Windows shortens the name of a user (RUNNER~1).
    env.DAILY_CCC = realpathSync.native(mkdtempSync(join(windows ? tmpdir() : "/tmp","ccc-p-")));
    const [{filename}] = JSON.parse(npm("pack","--json","--ignore-scripts","--pack-destination",env.DAILY_CCC));
    npm("install","--global","--prefix",env.DAILY_CCC,"--allow-scripts=node-pty",join(env.DAILY_CCC,filename));
    console.log("CCC is installed in " + env.DAILY_CCC);
}
const minutes = Number(env.DAILY_MINUTES) || 15, words = process.argv.slice(2), files = readdirSync(import.meta.dirname).filter(f => /^[A-G]\d+.*\.mjs$/.test(f)).sort((a,b) => a.localeCompare(b,"en",{numeric:true}));
const chosen = words.length ? files.filter(f => words.includes(/^[A-G]\d+/.exec(f)[0])) : files, rows = [];
for (const file of chosen) {
    const id = /^[A-G]\d+/.exec(file)[0], saved = join(env.DAILY_OUT,`${id}-${process.platform}.json`);
    rmSync(saved,{force:true});
    console.log("\n=== " + file);
    const child = spawn(process.execPath,[join(import.meta.dirname,file)],{cwd:root,env,stdio:"inherit"}), began = Date.now();
    let ended, written, stopped = "";
    child.on("exit",(code,signal) => { ended = signal ?? String(code); });
    child.on("error",error => { ended = String(error); });
    for (; ended === undefined; await delay(200)) {
        // The result is the last thing that a task writes.
        if (!written && existsSync(saved)) written = Date.now();
        stopped ||= written && Date.now() - written > 20_000 ? "the task file did not end by itself" : Date.now() - began > minutes * 60_000 ? `stopped after ${minutes} minutes` : "";
        if (stopped) child.kill("SIGKILL");
    }
    try { rows.push(JSON.parse(readFileSync(saved,"utf8"))); if (stopped) rows.at(-1).notes.push(stopped); }
    catch { rows.push({id,title:file,result:"failed",seconds:Math.round((Date.now() - began) / 1000),steps:[{ok:false,name:"finish",text:stopped || ended}],notes:[]}); }
}
const table = rows.map(r => `| ${r.id} | ${r.title} | ${r.result} | ${r.seconds} s | ${[...r.steps.filter(s => s.ok === false).map(s => s.name + ": " + (s.text ?? "").split("\n")[0]),...r.steps.filter(s => s.ok === null).map(s => "skipped " + s.name + ": " + s.text),...r.notes].join("; ").replaceAll("|","\\|")} |`).join("\n");
const text = `## ${process.platform} ${process.arch}\n\n| | Task | Result | Time | |\n|---|---|---|--:|---|\n${table}\n`;
writeFileSync(join(env.DAILY_OUT,`table-${process.platform}.md`),text);
console.log("\n" + text);
if (process.env.GITHUB_STEP_SUMMARY) writeFileSync(process.env.GITHUB_STEP_SUMMARY,text,{flag:"a"});
process.exitCode = rows.some(r => r.result === "failed") ? 1 : 0;
