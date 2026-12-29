// A CCC server with a page and an AI session that somebody else leads, for trials by people who do not know it. Throwaway.
import { spawn, execFileSync } from "node:child_process";
import { once } from "node:events";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { join } from "node:path";
import { sandbox, terminals } from "./messages-support.mjs";
const [out,port,setup] = process.argv.slice(2);
mkdirSync(out,{recursive:true});
const {chromium} = createRequire(import.meta.url)("playwright-core"), BIN = process.env.BIN;
const screen = spawn("Xvfb",["-displayfd","3","-screen","0","1280x900x24"],{stdio:["ignore","ignore","ignore","pipe"]});
process.env.DISPLAY = ":" + String((await once(screen.stdio[3],"data"))[0]).trim();
await new Promise(d => setTimeout(d,500));
if (existsSync("/usr/bin/openbox")) spawn("openbox",{stdio:"ignore"});
await sandbox(async ({serve,home,root,env}) => {
    env.DISPLAY = process.env.DISPLAY;
    if (process.env.ANDROID_HOME) env.ANDROID_HOME = process.env.ANDROID_HOME;
    const chrome = join(home,"bin/google-chrome");
    writeFileSync(chrome,`#!/bin/sh\nexec ${BIN} ${process.getuid() === 0 ? "--no-sandbox " : ""}"$@"\n`); chmodSync(chrome,0o755);
    const more = setup && await import(setup); if (more) await more.default({home,root,env});
    const server = await serve(), project = (await server.api("projectList")).projects[0].id, one = await terminals(() => server,project).open("claude");
    const vars = Object.fromEntries(readFileSync("/proc/" + one.pid + "/environ","utf8").split("\0").map(l => [l.slice(0,l.indexOf("=")),l.slice(l.indexOf("=") + 1)]));
    const post = async (path,body) => fetch(vars.CCC_AGENT_URL + path,{method:"POST",headers:{Authorization:"Bearer " + vars.CCC_AGENT_KEY,"Content-Type":"application/json",Accept:"application/json, text/event-stream"},body:JSON.stringify(body)});
    let n = 0; const waiting = new Map(), log = line => { writeFileSync(join(out,"log.txt"),new Date().toISOString() + " " + line + "\n",{flag:"a"}); };
    const rpc = async (method,params) => (await (await post("/mcp",{jsonrpc:"2.0",id:1,method,params})).json()).result;
    const browser = await chromium.launch({executablePath:BIN,headless:true,args:process.getuid() === 0 ? ["--no-sandbox"] : []}), ui = await browser.newPage({viewport:{width:1360,height:900}});
    ui.setDefaultTimeout(5000);
    await ui.goto(server.url + "#p/" + project + "/" + one.id); await ui.reload();
    const talk = ui.getByRole("button",{name:"대화로 보기"}); await ui.waitForTimeout(1500); if (await talk.isVisible()) await talk.click();
    const late = (promise,ms) => Promise.race([promise,new Promise(d => setTimeout(() => d(undefined),ms))]);
    const call = async (tool,args) => {
        const id = ++n, began = Date.now(); log("AI " + id + " " + tool + " " + JSON.stringify(args));
        const work = rpc("tools/call",{name:tool,arguments:args}).then(r => {
            const parts = (r.content ?? []).map(c => { if (c.type === "text") return c.text; const file = "ai-" + id + (c.mimeType === "image/png" ? ".png" : ".jpg"); writeFileSync(join(out,file),Buffer.from(c.data,"base64")); return "[picture: " + file + "]"; });
            log("AI " + id + " took " + (Date.now() - began) + " ms: " + parts.join(" ").slice(0,300));
            return (r.isError ? "ERROR " : "") + parts.join("\n").replace(/\\n/g,"\n");
        },e => "ERROR " + e.message);
        waiting.set(id,work);
        return await late(work,6000) ?? "(call " + id + " still runs; get its answer with: ai wait " + id + ")";
    };
    const find = async text => { for (const l of [ui.getByRole("button",{name:text,exact:true}),ui.getByRole("menuitem",{name:text}),ui.getByText(text,{exact:true}),ui.getByRole("button",{name:text}),ui.getByText(text)]) for (const e of await l.all()) if (await e.isVisible()) return e; throw new Error("Nothing on the page is called " + text); };
    const picture = async () => { const file = "user-" + (++n) + ".png"; await ui.screenshot({path:join(out,file)}); return "[picture: " + file + "]\n" + (await ui.locator("body").innerText()).replace(/\n{2,}/g,"\n").slice(0,5000); };
    const users = {
        look:picture,
        async click(text) { const at = /^(\d+),(\d+)$/.exec(text); if (at) await ui.mouse.click(+at[1],+at[2]); else await (await find(text)).click(); await ui.waitForTimeout(700); return picture(); },
        async type(text) { await ui.keyboard.type(text); await ui.waitForTimeout(300); return picture(); },
        async key(key) { await ui.keyboard.press(key); await ui.waitForTimeout(500); return picture(); },
        async scroll(by) { await ui.mouse.wheel(0,+by); await ui.waitForTimeout(400); return picture(); },
        // Windows on the screen of the computer, such as the one for signing in.
        async screen() { const file = "screen-" + (++n) + ".png"; execFileSync("import",["-window","root",join(out,file)],{env:process.env}); return "[picture: " + file + "]"; },
        async screenclick(at) { const [x,y] = at.split(","); execFileSync("xdotool",["mousemove",x,y,"click","1"],{env:process.env}); await ui.waitForTimeout(1200); return users.screen(); },
        async screentype(text) { execFileSync("xdotool",["type","--delay","30",text],{env:process.env}); await ui.waitForTimeout(500); return users.screen(); },
        // The phone in the hand of the person.
        async phone() { const file = "phone-" + (++n) + ".png"; writeFileSync(join(out,file),await more.phone.link.bytes("screencap -p",30_000)); return "[picture: " + file + "]\n" + await more.phone.link.shell("dumpsys window windows | grep -E '^  Window #|isVisible=true|mAttrs|mCurrentFocus' | cut -c1-160; dumpsys window displays | grep mCurrentFocus",30_000,true); },
        async phonetap(at) { await more.phone.link.shell("input tap " + at.replace(","," "),30_000,true); await ui.waitForTimeout(1500); return users.phone(); },
        async phonetype(text) { await more.phone.link.shell("input text '" + text.replace(/'/g,"").replace(/ /g,"%s") + "'",30_000,true); return users.phone(); },
        async phonekey(key) { await more.phone.link.shell("input keyevent " + key,30_000,true); await ui.waitForTimeout(1200); return users.phone(); },
        async screenkey(key) { execFileSync("xdotool",["key",key],{env:process.env}); await ui.waitForTimeout(1200); return users.screen(); },
    };
    const run = async ({who,what,value}) => {
        try {
            if (who === "user") { log("USER " + what + " " + (value ?? "")); return await users[what](value); }
            if (what === "wait") return await late(waiting.get(+value) ?? Promise.resolve("no such call"),25_000) ?? "(still runs)";
            if (what === "messages") return await (await post("/inbox",{confirm:true})).text();
            if (what === "tools") return (await rpc("tools/list",{})).tools.filter(t => /borrow/.test(t.name)).map(t => "## " + t.name + "\n" + t.description + "\n" + JSON.stringify(t.inputSchema.properties)).join("\n\n");
            return await call(what,JSON.parse(value || "{}"));
        } catch (e) { return "ERROR " + e.message.split("\n")[0]; }
    };
    const done = new Promise(d => { createServer(async (req,res) => { let body = ""; for await (const c of req) body += c; const ask = JSON.parse(body); if (ask.who === "stop") { res.end("bye"); d(); return; } res.end(await run(ask)); }).listen(+port,"127.0.0.1"); });
    console.log("READY " + port);
    await done; await browser.close(); await more?.phone?.close();
});
screen.kill(); process.exit(0);
