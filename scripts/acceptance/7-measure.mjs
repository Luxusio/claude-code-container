// Measurements of acceptance scenario 7, for the present page and for the page before the product build. Both run in the
// sandbox of scripts/real-tests/web-support.cjs with the same browser, shells and history.
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { loadavg } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { trialHome } from "../real-tests/trial-home.cjs";

export const sorted = list => [...list].sort((a,b) => a - b);
export const median = list => { const s = sorted(list), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
export const percentile = (list, p) => sorted(list)[Math.min(list.length - 1,Math.ceil(list.length * p) - 1)];
export const load = () => loadavg()[0].toFixed(0);
const tool = (file, ...args) => { try { return execFileSync(file,args,{encoding:"utf8",stdio:["ignore","pipe","ignore"]}); } catch { return ""; } };

/** A repository with `count` commits: a main line, short branches, six long ones that run beside it, and tags. */
export function history(root, home, count) {
    const env = {PATH:"/usr/bin:/bin",...trialHome(home),GIT_CONFIG_NOSYSTEM:"1"}, git = (args, input) => execFileSync("/usr/bin/git",args,{cwd:root,env,input,encoding:"utf8",maxBuffer:1 << 26,stdio:["pipe","pipe","ignore"]}).trim();
    writeFileSync(join(home,".gitconfig"),"[user]\n\tname = 김 개발\n\temail = dev@example.org\n[init]\n\tdefaultBranch = main\n");
    git(["init","-q"]);
    const out = [], long = new Map();
    let mark = 0;
    const commit = (branch, text, from, merge) => {
        const subject = `${text} ${++mark}`, body = `export const value = ${mark};\n`;
        out.push(`commit refs/heads/${branch}\nmark :${mark}\ncommitter 김 개발 <dev@example.org> ${1600000000 + mark * 60} +0900\ndata ${Buffer.byteLength(subject)}\n${subject}\n`
            + (from ? `from :${from}\n` : "") + (merge ? `merge :${merge}\n` : "") + `M 100644 inline part${mark % 40}.ts\ndata ${body.length}\n${body}\n`);
        return mark;
    };
    let main = commit("main","첫 커밋");
    for (let step = 1; mark < count; step++) {
        const name = "release/" + step % 6;
        if (step % 9 === 0) long.set(name,commit(name,"배포 수정",long.get(name) ?? main));
        else if (step % 500 === 1 && long.has(name)) { main = commit("main","배포 병합",main,long.get(name)); long.delete(name); }
        else if (step % 7 === 0 && count - mark > 3) { const side = commit("work","기능 작업",main); main = commit("main","본류 작업",main); main = commit("main","병합",main,side); }
        else main = commit("main","본류 작업",main);
        if (step % 1000 === 0) out.push(`reset refs/tags/v${step / 1000}\nfrom :${main}\n\n`);
    }
    git(["-c","core.compression=0","-c","pack.compression=0","fast-import","--quiet","--done","--depth=0"],out.join("") + "done\n");
    git(["reset","-q","--hard","main"]);
    return Number(git(["rev-list","--count","--all"]));
}

/** Runs in the page from its first moment: waits for each step to be on screen, notes the time and clicks like a user
 *  who does not hesitate. Times of the page itself, without the delay of the test program. */
export const follow = steps => {
    const seen = window.__seen = {};
    let i = 0;
    const tick = () => {
        for (; i < steps.length; i++) {
            const {name,css,text,click} = steps[i], node = document.querySelector(css);
            if (!node?.checkVisibility() || node.disabled || (text && !node.textContent.replaceAll("\u00a0"," ").includes(text))) break;
            seen[name] = performance.now();
            if (click) node.click();
        }
        if (i < steps.length) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
};
/** Opens the page in a new browser profile, so nothing is cached. Bytes are counted on the wire, with headers. */
export async function coldLoad(browser, url, steps) {
    const context = await browser.newContext({viewport:{width:1360,height:860}});
    try {
        const page = await context.newPage(), cdp = await context.newCDPSession(page), names = new Map(), sent = [];
        await cdp.send("Network.enable");
        cdp.on("Network.requestWillBeSent",e => names.set(e.requestId,new URL(e.request.url).pathname));
        cdp.on("Network.loadingFinished",e => sent.push({path:names.get(e.requestId) ?? "",bytes:e.encodedDataLength}));
        await page.addInitScript(follow,steps);
        await page.goto(url);
        const last = steps.at(-1).name;
        await page.waitForFunction(name => window.__seen?.[name],last,{timeout:30000,polling:50});
        await delay(400);
        const code = sent.filter(s => /\.(js|css)$/.test(s.path));
        return {seen:await page.evaluate(() => window.__seen),bytes:sent.reduce((n,s) => n + s.bytes,0),files:code.map(s => s.path.split("/").pop()),requests:sent.length};
    } finally { await context.close(); }
}

/** Distances between frames while `run` works, tasks over 50 ms, and how long rows without content were on screen. */
export async function frames(page, run, waiting) {
    await page.evaluate(css => {
        const r = window.__frames = {times:[],long:[],empty:0,on:true};
        r.watch = new PerformanceObserver(list => { for (const e of list.getEntries()) r.long.push(e.duration); });
        r.watch.observe({entryTypes:["longtask"]});
        const tick = now => { if (!r.on) return; if (css && document.querySelector(css)) r.empty++; r.times.push(now); requestAnimationFrame(tick); };
        requestAnimationFrame(tick);
    },waiting);
    const result = await run();
    const r = await page.evaluate(() => { const r = window.__frames; r.on = false; r.watch.disconnect(); delete window.__frames; return {times:r.times,long:r.long,empty:r.empty}; });
    const gaps = r.times.slice(1).map((t,i) => t - r.times[i]);
    return {result,gaps,median:median(gaps),p95:percentile(gaps,.95),worst:Math.max(...gaps),long:r.long.length,empty:r.empty / r.times.length};
}
export const frameText = f => `median ${f.median.toFixed(1)}, p95 ${f.p95.toFixed(1)}, worst ${f.worst.toFixed(0)} ms, ${f.gaps.length} frames, ${f.long} tasks over 50 ms`;

/** After forced garbage collection. Nodes that are not in the document are kept by some script. */
export async function memory(page) {
    for (let n = 0; n < 2; n++) { await page.cdp.send("HeapProfiler.collectGarbage"); await delay(60); }
    const {usedSize} = await page.cdp.send("Runtime.getHeapUsage"), {nodes,jsEventListeners,documents} = await page.cdp.send("Memory.getDOMCounters");
    const attached = await page.evaluate(() => {
        let n = 0;
        const walk = root => { const w = document.createTreeWalker(root,NodeFilter.SHOW_ALL); do { n++; if (w.currentNode.shadowRoot) walk(w.currentNode.shadowRoot); } while (w.nextNode()); };
        walk(document);
        return n;
    });
    return {heap:usedSize / 1048576,nodes,detached:nodes - attached,listeners:jsEventListeners,documents};
}
export const memoryText = m => `${m.heap.toFixed(1)} MiB, ${m.nodes} nodes (${m.detached} not in the document), ${m.listeners} listeners`;

/** CPU seconds and memory of processes. macOS reports CPU in steps of 10 ms. */
export function usage(pids) {
    const seconds = text => text.split(":").reduce((n,part) => n * 60 + Number(part),0);
    return pids.map(pid => { const [rss,time] = tool("/bin/ps","-o","rss=,time=","-p",String(pid)).trim().split(/\s+/); return {pid,rss:Number(rss) / 1024,cpu:seconds(time ?? "0")}; });
}
/** The server is the one child of this program that runs `agent serve`; the browser is the other. */
export const children = pid => tool("/usr/bin/pgrep","-P",String(pid)).trim().split("\n").filter(Boolean).map(Number);

/** What the page asks and what the processes use for some seconds while the user does nothing. */
export async function idle(page, calls, pids, seconds) {
    await delay(1500);
    const from = calls.length, before = usage(pids), began = performance.now();
    await delay(seconds * 1000);
    const took = (performance.now() - began) / 1000, list = calls.slice(from), after = usage(pids);
    const kinds = list.reduce((n,a) => ({...n,[a]:(n[a] ?? 0) + 1}),{});
    return {perMinute:Math.round(list.length * 60 / took),count:list.length,kinds,took,processes:after.map((a,i) => ({rss:a.rss,percent:(a.cpu - before[i].cpu) / took * 100}))};
}
export const idleText = i => `${i.perMinute} requests per minute ${JSON.stringify(i.kinds)} in ${i.took.toFixed(0)} s`;
export const processText = (names, i) => i.processes.map((p,n) => `${names[n]} ${p.rss.toFixed(0)} MiB, ${p.percent.toFixed(1)}% CPU`).join("; ");

/** Clicks through `targets` and waits until each is on screen. */
export async function changes(page, targets, count) {
    for (let n = 0; n < count; n++) {
        const {click,shown} = targets[n % targets.length];
        const button = page.locator(click).first();
        // A rarely used tool is behind one more button.
        if (await button.evaluate(b => !!b.closest("#more"))) await page.locator(".tools > [data-action=more]").click();
        await button.click();
        await page.locator(shown).first().waitFor();
    }
}
const wide = {viewport:{width:1360,height:860}}, tree = id => `.tree [data-key="s:${id}"]`;
/** The present page. `list` and `terminal` are what a user waits for when the page opens. */
export const present = {
    steps:(id, text) => [{name:"list",css:tree(id),click:true},{name:"terminal",css:'[data-panel="session"] .term-screen:not([hidden]) .xterm-rows',text}],
    async open(t, browser, url) { return t.page(await browser.newContext(wide),url); },
    async shell(t, page, word) { await t.start(page,"one"); await t.line(page,"echo " + word); await t.sees(page,word); },
    ids:async page => page.locator(".tree .session").evaluateAll(all => all.map(b => b.dataset.key.slice(2))),
    async side(page, name) { await page.locator(`[data-tool="${name}"]`).click(); },
    /** The same ten changes as `earlier`, as far as both pages have them. */
    targets:([a,b,c]) => {
        const shell = id => ({click:tree(id),shown:`${tree(id)}[aria-current]`}), tool = (name, shown) => ({click:`[data-tool="${name}"]`,shown:`[data-panel="${name}"] ${shown}`});
        return [shell(a),tool("git",".git-bar"),shell(b),tool("files",".file-list"),{click:'[data-key="v:home"]',shown:'[data-page="home"]'},
            shell(c),tool("git",".git-bar"),shell(a),{click:"#settings",shown:'[data-page="settings"]'},{click:'.tree .project [data-key^="p:"]',shown:".overview h1"}];
    },
};
/** The page before the product build: panels only for "로컬 작업", shells as tabs of one panel, no history. */
export const earlier = {
    steps:(id, text) => [{name:"list",css:"#localSession",click:true},{name:"tools",css:"#openTerminal",click:true},{name:"tabs",css:`[data-session="${id}"]`,click:true},
        {name:"terminal",css:".term-screen:not([hidden]) .xterm-rows",text}],
    async open(t, browser, url) {
        const context = await browser.newContext(wide), page = await context.newPage(), calls = [];
        page.on("request",r => { if (r.method() === "POST") calls.push(r.postDataJSON()?.action); });
        page.on("pageerror",error => t.problems.push(error.stack));
        await page.goto(url);
        await page.locator("#localSession").click();
        await page.locator("#openTerminal").click();
        return Object.assign(page,{calls,cdp:await context.newCDPSession(page)});
    },
    async shell(t, page, word) {
        const count = await page.locator("[data-session]").count();
        await page.locator("[data-start]").click();
        await t.until(async () => await page.locator("[data-session]").count() > count,"another shell");
        await page.locator(".term-screen:not([hidden]) textarea").focus();
        await t.line(page,"echo " + word);
        await page.locator(".term-screen:not([hidden]) .xterm-rows").getByText(word,{exact:true}).waitFor();
    },
    ids:async page => page.locator("[data-session]").evaluateAll(all => all.map(b => b.dataset.session)),
    async side(page, name) { await page.locator({git:"#openGit",files:"#files"}[name]).click(); },
    targets:([a,b,c]) => {
        const shell = id => ({click:`[data-session="${id}"]`,shown:`[data-session="${id}"][aria-pressed=true]`}), git = {click:"#openGit",shown:".git-panel .git-bar"}, local = {click:"#localSession",shown:"#docks"};
        return [shell(a),git,shell(b),{click:"#files",shown:"#explorer .file-bar"},{click:"#inbox",shown:"#queue"},local,shell(c),git,{click:"#settings",shown:"#preferences"},local];
    },
};
