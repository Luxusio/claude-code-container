// The `ccc` command as it lies on a Windows computer that used it before the app came, for the task that goes from one version to another.
// The installer writes the PATH of the user, so this runs only on a computer that is thrown away afterwards.
import { strict as assert } from "node:assert";
import { spawn, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { alive, delay, kill, until } from "./kit.mjs";

const root = resolve(import.meta.dirname,"../.."), {version} = JSON.parse(readFileSync(join(root,"package.json"),"utf8"));
const launcher = `const { readFileSync } = require("node:fs"), { join } = require("node:path"), { spawn } = require("node:child_process");
const { releaseId } = JSON.parse(readFileSync(join(__dirname, "current.json"), "utf8"));
const child = spawn(process.execPath, [join(__dirname, "releases", releaseId, "dist", "index.js"), ...process.argv.slice(2)], { stdio: "inherit" });
child.on("close", code => process.exit(code ?? 1));
`;
// Stands in for a session that is open for days: it answers with a file that it reads only then.
const program = `import { readFileSync, writeFileSync } from "node:fs";
if (process.argv[2] === "--version") console.log(JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version);
else {
    writeFileSync(process.argv[2] + ".pid", process.pid + "");
    setInterval(async () => { try { const n = readFileSync(process.argv[2], "utf8"); writeFileSync(process.argv[2] + ".answer", (await import("../node_modules/late/" + n + ".js")).default); } catch {} }, 200);
}
`;

/** `earlier`: the checkout of the version that is installed now. */
export function windowsCommandBefore(t, earlier) {
    const folder = join(t.env.LOCALAPPDATA,"Programs","ccc"), command = join(folder,"ccc.cmd"), asked = join(t.home,"asked"), releases = () => readdirSync(join(folder,"releases")).sort();
    const old = Array.from({length:4},() => "release-" + crypto.randomUUID()), current = old[3];
    let window, number = 0;
    const ccc = (...args) => spawnSync(process.env.ComSpec ?? "cmd.exe",["/d","/s","/c",`""${command}" ${args.join(" ")}"`],{cwd:t.home,env:t.env,encoding:"utf8",windowsHide:true,windowsVerbatimArguments:true,timeout:60_000});
    const says = () => { const r = ccc("--version"); return (r.stdout + r.stderr).trim(); };
    function install(from, name) {
        const began = Date.now(), r = spawnSync(process.execPath,["scripts/install.js","--skip-image"],{cwd:from,env:{...process.env,LOCALAPPDATA:t.env.LOCALAPPDATA},encoding:"utf8",windowsHide:true,timeout:15 * 60_000,maxBuffer:64 * 1024 * 1024});
        assert.equal(r.status,0,r.stdout + r.stderr);
        t.note(`${name}: ${Math.round((Date.now() - began) / 1000)} s; releases: ${releases().join(", ")}; files: ${readdirSync(folder).join(", ")}`);
    }
    const pid = () => Number(readFileSync(asked + ".pid","utf8"));
    /** The old session goes on with files of its own release that it did not need so far. */
    async function lives() {
        const n = ++number; writeFileSync(asked,String(n));
        await until(() => existsSync(asked + ".answer") && readFileSync(asked + ".answer","utf8") === "late " + n,"the old session answers " + n,10000);
        for (const name of ["launcher.cjs","current.json"]) assert(existsSync(join(folder,name)),name + " stays while it is used");
        assert(releases().includes(current),"the release of the old session stays");
    }
    process.once("exit",() => { for (const id of [window?.pid,existsSync(asked + ".pid") && pid()]) if (id && alive(id)) kill(id); });
    return {
        lives,
        async begin() {
            for (const id of old) {
                const release = join(folder,"releases",id), late = join(release,"node_modules/late");
                mkdirSync(join(release,"dist"),{recursive:true}); mkdirSync(late,{recursive:true});
                writeFileSync(join(release,"package.json"),JSON.stringify({name:"claude-code-container",version:"1.0.0",type:"module"})); writeFileSync(join(release,"dist/index.js"),program);
                writeFileSync(join(late,"package.json"),'{"type":"module"}'); for (let n = 1; n < 20; n++) writeFileSync(join(late,n + ".js"),`export default "late ${n}";\n`);
            }
            // As many files as a real one has.
            cpSync(join(earlier,"node_modules"),join(folder,"releases",old[0],"node_modules"),{recursive:true});
            writeFileSync(join(folder,"launcher.cjs"),launcher); writeFileSync(join(folder,"current.json"),JSON.stringify({releaseId:current})); writeFileSync(command,'@echo off\r\nnode "%~dp0launcher.cjs" %*\r\n');
            assert.equal(says(),"1.0.0");
            window = spawn(process.env.ComSpec ?? "cmd.exe",["/d","/s","/c",`""${command}" "${asked}""`],{cwd:t.home,env:t.env,stdio:"ignore",windowsHide:true,windowsVerbatimArguments:true});
            await until(() => existsSync(asked + ".pid"),"the old session",20000);
            await lives();
        },
        async untouched() { assert.equal(says(),"1.0.0"); assert.deepEqual(releases(),[...old].sort()); await lives(); },
        async present(name) { install(root,name); assert.equal(says(),version); await lives(); },
        async back() { install(earlier,"the earlier command"); assert.equal(says(),JSON.parse(readFileSync(join(earlier,"package.json"),"utf8")).version); await lives(); },
        version() { return says(); },
        async after() {
            const id = pid(); kill(id); await until(() => !alive(id) && !alive(window.pid),"the old session ends",10000); await delay(1000);
            install(root,"after the old session ended"); assert.equal(says(),version);
            const left = releases(); assert.deepEqual(left.filter(r => old.includes(r)),[],"the old releases are gone");
            assert.deepEqual(["launcher.cjs","current.json"].filter(n => existsSync(join(folder,n))),[]);
            t.note("left at the end: " + left.join(", "));
        },
        ccc,
    };
}
