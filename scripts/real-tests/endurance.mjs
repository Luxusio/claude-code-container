// Repeats what a user does all day against the built server and looks for what grows with every repetition.
//   PW=<playwright-core> BIN=<chromium> node scripts/real-tests/endurance.mjs [rounds, 8 by default] [steps, all by default]
// To find what leaks, name one or more steps: endurance.mjs 40 panels,connection
// Real: server, terminal owner, PTYs, extension host, Chromium. Stand-ins: the provider CLIs. Temporary HOME, no logins.
import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const {sandbox,center} = createRequire(import.meta.url)("./web-support.cjs");
const rounds = Number(process.argv[2] ?? 8);
assert(Number.isInteger(rounds) && rounds >= 4,"rounds: a whole number from 4");
const only = process.argv[3]?.split(",");
const probe = pathToFileURL(join(import.meta.dirname,"fixtures/endurance-probe.mjs")).href;
/** Growth per round that is no leak: noise of the garbage collection and of what is kept up to a limit. The heap of the page
 *  fills for about 20 rounds and then stays. Its nodes and listeners show a leak sooner. */
const allowed = {fds:0.2,sockets:0.9,kqueues:0.2,children:0.1,ptys:0.1,timers:0.2,handles:0.2,listeners:0.1,functions:20,promises:10,heap:60e3,external:30e3,
    files:0.2,bytes:3000,pageHeap:200e3,pageNodes:10,pageListeners:5,pageIntervals:0.1};
const standIn = `const args=process.argv.slice(2),name=require("node:path").basename(process.argv[1]);
if(args.includes("-p")||args[0]==="exec"){const text="done";
console.log(JSON.stringify(name==="claude"?{type:"result",result:text}:name==="codex"?{type:"item.completed",item:{type:"agent_message",text}}:{response:text}))}
else{process.stdout.write("ready\\n");process.stdin.once("data",() => process.exit())}`;

/** Parent of every process, by ID only. A command line or an environment can hold secrets. */
function descendants(root) {
    const parents = execFileSync("/bin/ps",["-axo","pid=,ppid="],{encoding:"utf8"}).trim().split("\n").map(line => line.trim().split(/\s+/).map(Number));
    const found = new Set([root]);
    for (let size = 0; size !== found.size;) {
        size = found.size;
        for (const [pid,parent] of parents) if (found.has(parent)) found.add(pid);
    }
    return found.size - 1;
}
function descriptors(pid) {
    const lines = execFileSync("/usr/sbin/lsof",["-nP","-p",String(pid),"-F","ftn"],{encoding:"utf8"}).split("\n");
    const kqueues = lines.filter(line => line === "tKQUEUE").length;
    // The browser keeps a changing number of connections open.
    const sockets = lines.filter(line => /^tIPv[46]$/.test(line)).length;
    return {fds:lines.filter(line => /^f\d/.test(line)).length - kqueues - sockets,sockets,kqueues,ptys:lines.filter(line => line === "n/dev/ptmx").length};
}
function files(root) {
    const all = {files:0,bytes:0}, places = {};
    const walk = (path, place) => {
        for (const entry of readdirSync(path,{withFileTypes:true})) {
            const full = join(path,entry.name), below = place ? place.split("/").length < 3 ? place + "/" + entry.name : place : entry.name;
            if (entry.isDirectory()) {
                walk(full,below);
                continue;
            }
            const size = entry.isFile() ? statSync(full,{throwIfNoEntry:false})?.size : undefined;
            if (size === undefined) continue;
            all.files++;
            all.bytes += size;
            const here = places[below] ??= {files:0,bytes:0};
            here.files++;
            here.bytes += size;
        }
    };
    walk(root,"");
    return {...all,places};
}

await sandbox(async t => {
    for (const name of ["claude","codex","agy"]) t.program(name,standIn);
    const one = t.folder("one"), source = t.folder("probe");
    writeFileSync(join(one,"note.txt"),"hello\n");
    execFileSync("/usr/bin/git",["init","-q",one],{env:{HOME:t.home,PATH:"/usr/bin:/bin"}});
    const publish = version => {
        writeFileSync(join(source,"main.mjs"),`export function activate(c) {
            c.register("settings",{key:"a",title:"A ${version}",type:"text"});
            c.register("sessionListeners",{id:"ended",events:["session.started","session.ended"],handle() {}});
            c.register("panels",{id:"notes",title:"기록",place:"right",page:"notes.html"}); }`);
        writeFileSync(join(source,"ccc-extension.json"),JSON.stringify({manifest:1,id:"test.probe",name:"탐침",version,sdk:"1.0",main:"main.mjs",
            capabilities:["settings","sessionListeners","panels"],permissions:["session.events"]}));
    };
    writeFileSync(join(source,"notes.html"),"<!doctype html><title>notes</title><p>notes</p>");
    publish("1.0.0");
    const server = await t.serve(one,{NODE_OPTIONS:"--import=" + probe}), {api} = server;
    const project = (await api("projectList")).projects[0].id, extension = "test.probe", client = randomUUID();
    const start = (more = {}) => api("sessionStart",{project,environment:"local",runtime:"shell",client,requestId:randomUUID(),cols:80,rows:24,...more});
    const listed = async () => (await api("sessionList",{project})).sessions;
    const ended = id => t.until(async () => (await listed()).find(s => s.id === id)?.state !== "running","the session ends");
    const current = async () => (await api("extensionList")).extensions[0];
    await api("extensionConnect",{path:source});
    const {waiting:{revision,permissions}} = await current();
    await api("extensionApprove",{extension,revision,permissions});

    // These stay open the whole time, as with a user.
    const first = await start(), second = await start(), {browser} = await t.browser();
    const context = await browser.newContext({viewport:{width:1360,height:860}});
    await context.addInitScript(() => {
        const open = globalThis.openIntervals = new Set(), {setInterval:set,clearInterval:clear} = globalThis;
        globalThis.setInterval = (...args) => { const id = set(...args); open.add(id); return id; };
        globalThis.clearInterval = id => { open.delete(id); clear(id); };
    });
    const page = await t.page(context,server.url);
    const show = async id => {
        await page.locator(`.tree [data-key="s:${id}"]`).click();
        await page.locator(center + " .stage[data-owner]").waitFor();
    };
    const task = async runtime => {
        const {id} = await api("delegateStart",{project,session:first.id,requestId:randomUUID(),runtime,mode:"job",task:"work"});
        await t.until(async () => (await api("delegateResult",{project,session:id})).phase === "completed","the task ends");
        await ended(id);
    };
    const pages = ["inbox","graph","dashboard","automation","extensions","accounts","integrations","settings-file","environments","system","settings"];
    let version = 0, terminalsEnded = 0;
    const steps = {
        async pages() {
            const other = await context.newPage();
            await other.goto(server.url);
            await other.locator("footer .line[hidden]").waitFor({state:"attached"});
            await other.close();
        },
        async terminals() {
            for (const {id} of [first,second]) {
                await show(id);
                await page.locator(center + " [data-action=claim]:visible").click({timeout:100}).catch(() => undefined);
            }
        },
        async sessions() {
            // Ended by the page, and ended by itself. A shell and an agent.
            for (const runtime of ["shell","codex"]) for (const itself of [false,true]) {
                const {id} = await start({runtime});
                await api("sessionClaim",{project,id,client});
                if (!itself) await show(id);
                await api("sessionInput",{project,id,client,data:runtime === "shell" && itself ? "exit\r" : "hello\r"});
                if (!itself) await api("sessionStop",{project,id,client});
                await ended(id);
                terminalsEnded++;
            }
            await show(first.id);
        },
        async tasks() {
            for (const runtime of ["claude","codex"]) await task(runtime);
        },
        async extension() {
            const next = `1.0.${++version}`;
            publish(next);
            await t.until(async () => { const e = await current(); return e.versions.find(v => v.revision === e.active)?.version === next; },"the new version runs").catch(async error => {
                const {state,problem,waiting,active,versions} = await current();
                const seen = versions.slice(0,3).map(v => v.version + (v.revision === active ? " active" : ""));
                throw new Error(error.message + " " + JSON.stringify({next,state,problem:problem?.code,waiting:!!waiting,seen}),{cause:error});
            });
            for (const enabled of [false,true]) await api("extensionEnable",{extension,enabled});
        },
        async panels() {
            for (const name of pages) {
                await page.evaluate(to => { location.hash = "#v/" + to; },name);
                await page.locator(".pages > :visible").first().waitFor();
                await t.delay(60);
            }
            await show(first.id);
            for (const name of ["files","git","repositories","messages","terminal","editor",extension + "/notes"]) {
                await t.tool(page,name);
                await t.delay(60);
            }
            await t.tool(page,"layout");
        },
        async connection() {
            await context.setOffline(true);
            await t.delay(150);
            await context.setOffline(false);
            await t.until(() => page.evaluate(() => navigator.onLine),"the page is online");
            await show(second.id);
        },
    };
    const chosen = Object.entries(steps).filter(([name]) => !only || only.includes(name)), times = {};
    assert.equal(chosen.length,only?.length ?? Object.keys(steps).length,"steps: " + Object.keys(steps).join(", "));
    const round = async () => {
        for (const [name,step] of chosen) {
            const from = performance.now();
            try { await step(); }
            catch (error) { throw new Error(name + ": " + error.message,{cause:error}); }
            times[name] = (times[name] ?? 0) + performance.now() - from;
        }
        // macOS has 511 terminal devices for all programs together. A leak must not take them from the user.
        const {ptys} = descriptors(Number(readFileSync(join(t.home,"probe-owner.pid"),"utf8")));
        assert(ptys < 150,"the terminal owner holds " + ptys + " terminal devices");
    };

    const asked = {server:0,owner:0};
    async function inside(role) {
        const pid = Number(readFileSync(join(t.home,`probe-${role}.pid`),"utf8")), file = join(t.home,`probe-${role}.json`), wanted = ++asked[role];
        process.kill(pid,"SIGUSR2");
        const {asked:_,kinds,...values} = await t.until(() => {
            const value = existsSync(file) && JSON.parse(readFileSync(file,"utf8"));
            return value?.asked === wanted && value;
        },role + " measures itself");
        return {numbers:{...values,...descriptors(pid),children:descendants(pid)},kinds};
    }
    async function measure() {
        await show(first.id);
        await t.delay(1500);
        const [own,owner] = [await inside("server"),await inside("owner")], {places,...stored} = files(join(t.home,".ccc"));
        const pageHeap = await t.heap(page) * 1048576, durations = [];
        await page.cdp.send("Performance.enable");
        const {metrics} = await page.cdp.send("Performance.getMetrics"), metric = name => metrics.find(m => m.name === name).value;
        for (let n = 0; n < 60; n++) {
            const from = performance.now();
            await listed();
            durations.push(performance.now() - from);
        }
        const values = {pageHeap,pageNodes:metric("Nodes"),pageListeners:metric("JSEventListeners"),pageIntervals:await page.evaluate(() => globalThis.openIntervals.size),...stored};
        for (const [role,{numbers}] of [["server",own],["owner",owner]]) for (const [name,value] of Object.entries(numbers)) values[role + "." + name] = value;
        return {values,places,kinds:{server:own.kinds,owner:owner.kinds},request:durations.sort((a,b) => a - b)[30]};
    }

    // CCC keeps the latest 256 agents, 1000 events and some notices. Full from the start, they do not look like a leak.
    let filled = 0;
    if (chosen.some(([name]) => /sessions|tasks/.test(name))) await Promise.all(Array.from({length:8},async () => { while (filled++ < 260) await task("claude"); }));
    // The first rounds load every module and fill what is kept once.
    for (let n = 0; n < 3; n++) await round();
    // node-pty 1.1.0 for macOS never closes the kqueue with which it waits for the end of a terminal's program. No more than that.
    const known = {"owner.kqueues":terminalsEnded / 3};
    const half = Math.floor(rounds / 2), taken = [await measure()];
    for (let part = 0; part < 2; part++) {
        for (let n = 0; n < half; n++) await round();
        taken.push(await measure());
    }
    const [before,middle,after] = taken, grown = [];
    console.log(`rounds ${2 * half}, ${Math.round(Object.values(times).reduce((a,b) => a + b) / 1000)} s of repetitions`);
    console.log("ms per round: " + Object.entries(times).map(([name,ms]) => name + " " + Math.round(ms / (2 * half + 3))).join(", "));
    for (const name of Object.keys(after.values)) {
        const [a,b,c] = taken.map(m => m.values[name]), limit = allowed[name.split(".").at(-1)] + (known[name] ?? 0);
        // Both halves grow: what is filled once, or up to a limit, stops doing so.
        const leaks = (b - a) / half > limit && (c - b) / half > limit;
        console.log((leaks ? "GROWS " : "      ") + name.padEnd(18),[a,b,c].map(value => String(Math.round(value)).padStart(10)).join(""));
        if (leaks) grown.push(name);
    }
    console.log("      request, median ms",taken.map(m => m.request.toFixed(2)).join(" "));
    for (const [place,{files:count,bytes}] of Object.entries(after.places)) {
        const from = middle.places[place] ?? {files:0,bytes:0};
        if (count > from.files || bytes > from.bytes + 200) console.log(`      ${place}: files ${from.files} -> ${count}, bytes ${from.bytes} -> ${bytes}`);
    }
    // Said by the browser while the check itself keeps the page offline.
    t.problems.splice(0,t.problems.length,...t.problems.filter(text => !text.includes("ERR_INTERNET_DISCONNECTED")));
    if (grown.length) console.log("handles",JSON.stringify([before.kinds,after.kinds]));
    assert(after.request < before.request * 2 + 5,"a simple request became slow");
    assert.deepEqual(grown,[],"grows with every repetition");
    console.log("PASS nothing grows with the number of repetitions");
});
