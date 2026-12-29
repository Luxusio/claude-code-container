// A real browser and a real page. Skipped where no Chrome is installed.
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { chrome, program } from "../borrow/adapters/chrome.js";
import { featureDirectory } from "../feature-directory.js";
import type { Running, View } from "../borrow/ports/index.js";
import { startsManyProcesses } from "./helpers/limits.js";
import { homeForChrome } from "./helpers/chrome-home.js";

startsManyProcesses();
const installed = (() => { try { return program(); } catch { return undefined; } })();
const page = (cookie = "") => `<!doctype html><title>가게</title><h1>${cookie.includes("who=kim") ? "홍길동 님" : "로그인 안 됨"}</h1>
<form method="post" action="/order"><p id="sum">합계 1,000원</p><input aria-label="메모" name="memo"><input type="password" aria-label="비밀번호" value="geheim">
<select aria-label="크기" name="size"><option>작게</option><option>크게</option></select><button>주문</button></form>
<button onclick="if(confirm('정말 지울까요?'))document.title='지움'">지우기</button><a href="/two" target="_blank">새 창</a><div style="height:3000px"></div><button onclick="document.title='아래'">맨 아래</button>
<script>console.error("망가짐");fetch("/missing?token=abc")</script>`;
let home: string, server: Server, site: string, orders: string[], visits: string[], open: Running[];
beforeEach(async () => {
    home = homeForChrome();
    orders = [];
    visits = [];
    open = [];
    server = createServer((req,res) => {
        visits.push(req.url ?? "");
        if (req.url === "/order") { let body = ""; req.on("data",d => { body += d; }).on("end",() => { orders.push(decodeURIComponent(body)); res.setHeader("Content-Type","text/html; charset=utf-8"); res.end("<title>주문됨</title><p>주문했습니다</p>"); }); return; }
        if (req.url?.startsWith("/missing")) return void res.writeHead(404).end();
        if (req.url === "/bare") { res.setHeader("Content-Type","text/html; charset=utf-8"); return void res.end(`<title>가게</title><select><option>일반</option><option>새벽</option></select><button onclick="if(confirm('?'))document.title='지움'">지우기</button><button>조용히</button>`); }
        // A cookie that Chrome forgets with its window.
        const later = req.url === "/later" ? "<script>setTimeout(() => { sum.textContent = '합계 9,000원'; },800)</script>" : "";
        if (req.url === "/in") res.setHeader("Set-Cookie","who=kim; HttpOnly");
        res.setHeader("Content-Type","text/html; charset=utf-8");
        res.end(page(req.headers.cookie) + later);
    });
    await new Promise<void>(done => { server.listen(0,"127.0.0.1",done); });
    site = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
});
afterEach(async () => {
    for (const one of open) await one.close().catch(() => undefined);
    server.closeAllConnections();
    server.close();
    vi.unstubAllEnvs();
    rmSync(home,{recursive:true,force:true,maxRetries:5});
});
const start = async (gone = vi.fn()) => { const own = await chrome.start("one",() => true,gone); open.push(own); return own; };
const refOf = ({text}: View, name: string) => new RegExp('"' + name + '"[^\\n]*\\[ref=(\\w+)\\]').exec(text)![1];

it.skipIf(!installed)("shows a page without passwords and tokens, and does exactly what was agreed", async () => {
    const browser = await start();
    await browser.open(site + "/in");
    await browser.open(site + "/");
    const view = await browser.see();
    expect(view.text).toContain("홍길동 님");
    expect(view.text).not.toContain("geheim");
    expect(view.picture!.length).toBeGreaterThan(1000);
    expect((await browser.log()).join("\n")).toMatch(/error: 망가짐[^]*404: GET \S+\/missing\?token=…$/m);
    const plan = await browser.plan([{do:"type",ref:refOf(view,"메모"),text:"안녕 & 잘 가"},{do:"choose",ref:refOf(view,"크기"),text:"크게"},{do:"tap",ref:refOf(view,"주문")}]);
    expect(plan.steps.map(s => [s.do,s.name,s.text])).toEqual([["type","메모","안녕 & 잘 가"],["choose","크기","크게"],["tap","주문",undefined]]);
    expect(plan.pictures).toHaveLength(1);
    expect(plan.steps[2].at).toMatchObject({picture:0});
    expect(orders).toEqual([]);
    expect(await plan.run()).toEqual({done:3});
    expect(orders).toEqual(["memo=안녕+&+잘+가&size=크게"]);
    expect((await browser.see()).title).toBe("주문됨");
});
it.skipIf(!installed)("does nothing if the page changed while the user was thinking", async () => {
    const browser = await start();
    await browser.open(site + "/");
    const view = await browser.see(), plan = await browser.plan([{do:"tap",ref:refOf(view,"주문")}]);
    // Another step, as a page changes by itself.
    await (await browser.plan([{do:"type",ref:refOf(view,"메모"),text:"x"}])).run();
    expect(orders).toEqual([]);
    await browser.open(site + "/");
    expect(await plan.run()).toMatchObject({done:0,stopped:expect.stringContaining("not the same")});
    expect(orders).toEqual([]);
    await browser.open(site + "/later");
    const cheap = await browser.plan([{do:"tap",ref:refOf(await browser.see(),"주문")}]);
    await vi.waitFor(async () => { expect((await browser.see()).text).toContain("9,000"); },5000);
    expect(await cheap.run()).toMatchObject({done:0,stopped:expect.stringContaining("not the same")});
    expect(orders).toEqual([]);
    await expect(browser.plan([{do:"tap",ref:"e999"}])).rejects.toThrow("no place");
});
it.skipIf(!installed)("asks for places in several pictures, answers questions of a page and follows a new tab", async () => {
    const browser = await start();
    await browser.open(site + "/");
    const view = await browser.see(), far = await browser.plan([{do:"tap",ref:refOf(view,"맨 아래")},{do:"tap",ref:refOf(view,"지우기")}]);
    expect(far.pictures).toHaveLength(2);
    expect(await far.run()).toEqual({done:2});
    expect(await browser.see()).toMatchObject({dialog:"정말 지울까요?"});
    await expect(browser.plan([{do:"key",text:"Enter"}])).rejects.toThrow("정말 지울까요?");
    const yes = await browser.plan([{do:"answer",text:"yes"}]);
    expect(yes.steps).toEqual([{do:"answer",name:"정말 지울까요?",text:"yes"}]);
    expect(await yes.run()).toEqual({done:1});
    const after = await browser.see();
    expect(after.title).toBe("지움");
    await (await browser.plan([{do:"tap",ref:refOf(after,"새 창")}])).run();
    await vi.waitFor(async () => { expect((await browser.see()).address).toBe(site + "/two"); });
    expect((await browser.see()).tabs).toEqual(["0: " + site + "/","1: " + site + "/two (this one)"]);
    expect((await browser.see(0)).address).toBe(site + "/");
});
it.skipIf(!installed)("answers what a step makes the page ask, and names a list by what it shows now", async () => {
    const browser = await start();
    await browser.open(site + "/bare");
    const view = await browser.see(), list = /combobox[^\n]*\[ref=(\w+)\]/.exec(view.text)![1];
    const plan = await browser.plan([{do:"choose",ref:list,text:"새벽"},{do:"tap",ref:refOf(view,"지우기")},{do:"answer",text:"yes"}]);
    expect(plan.steps.map(s => s.name)).toEqual(["일반","지우기",undefined]);
    expect(await plan.run()).toEqual({done:3});
    expect((await browser.see()).title).toBe("지움");
    const quiet = await browser.plan([{do:"tap",ref:refOf(await browser.see(),"조용히")},{do:"answer",text:"yes"}]);
    expect(await quiet.run()).toMatchObject({done:1,stopped:expect.stringContaining("asked nothing")});
});
it.skipIf(!installed)("keeps the sign-in for the next time, opens no port, and nobody else gets the folder meanwhile", async () => {
    const gone = vi.fn(), browser = await start(gone);
    await browser.open(site + "/in");
    expect(await chrome.inUse("one")).toBe(true);
    expect(() => { chrome.remove("one"); }).toThrow("still open");
    const folder = join(home,".ccc","server","borrow","browsers","one");
    expect(existsSync(join(folder,"DevToolsActivePort"))).toBe(false);
    if (process.platform === "linux") {
        const lines = execFileSync("ps",["-eo","pid,args"],{encoding:"utf8"}).split("\n").filter(l => l.includes(folder));
        expect(lines.length).toBeGreaterThan(0);
        expect(lines.join("\n")).not.toContain("--remote-debugging-port");
    }
    await browser.close();
    expect(gone).toHaveBeenCalled();
    expect(await chrome.inUse("one")).toBe(false);
    const again = await start();
    await again.open(site + "/");
    expect((await again.see()).text).toContain("홍길동 님");
    await again.close();
    chrome.remove("one");
    expect(readdirSync(join(folder,".."))).toEqual([]);
});
it.runIf(process.platform === "linux")("says that a browser could not start, for the user and for an agent", async () => {
    const programs = join(home,"programs"), refused = {code:"browser-start"}, folder = join(featureDirectory("borrow"),"browsers","one");
    mkdirSync(programs); mkdirSync(folder,{recursive:true});
    writeFileSync(join(programs,"google-chrome"),"#!/bin/sh\necho 'No usable sandbox!' >&2\nexit 1\n",{mode:0o755});
    vi.stubEnv("PATH",programs + ":" + process.env.PATH); vi.stubEnv("DISPLAY",":9");
    await expect(chrome.signIn("one",site,() => undefined)).rejects.toMatchObject(refused);
    // Its folder was made ready before.
    writeFileSync(join(folder,"ccc-prepared-2"),"");
    await expect(chrome.signIn("one",site,() => undefined)).rejects.toMatchObject(refused);
    expect(await chrome.inUse("one")).toBe(false);
    await expect(chrome.start("one",() => true,() => undefined)).rejects.toMatchObject(refused);
});
it.skipIf(process.platform === "win32")("a folder is free if another program has the number that its Chrome had", async () => {
    const folder = join(home,".ccc","server","borrow","browsers","one"), lock = join(folder,"SingletonLock");
    mkdirSync(folder,{recursive:true});
    symlinkSync("computer-" + process.pid,lock);
    expect(await chrome.inUse("one")).toBe(false);
    const holder = spawn(process.execPath,["-e","setInterval(() => {},1000)","--","--user-data-dir=" + folder],{stdio:"ignore"});
    try {
        await once(holder,"spawn");
        rmSync(lock);
        symlinkSync("computer-" + holder.pid,lock);
        await vi.waitFor(async () => { expect(await chrome.inUse("one")).toBe(true); });
    } finally { holder.kill("SIGKILL"); }
});

// The window needs a screen. On Linux the page check borrow-page.mjs has one.
it.skipIf(!installed || process.platform === "linux")("closes the window in which the user signed in, and has that sign-in afterwards", async () => {
    const closed = vi.fn();
    await chrome.signIn("one",site + "/in",closed);
    expect(await chrome.inUse("one")).toBe(true);
    await vi.waitFor(() => { expect(visits).toContain("/in"); },30_000);
    // Chrome writes a new cookie down only when it closes.
    await chrome.finish("one");
    expect([closed.mock.calls.length,await chrome.inUse("one")]).toEqual([1,false]);
    const browser = await start();
    expect(await chrome.inUse("one")).toBe(true);
    await browser.open(site + "/");
    expect((await browser.see()).text).toContain("홍길동 님");
    await browser.close();
    chrome.remove("one");
});
