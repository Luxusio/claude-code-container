import { createServer, get } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, expect, it, vi } from "vitest";
import { closingAgent } from "../closing-agent.js";
import { createSignInReturns, returnAddress } from "../clipboard/adapters/sign-in-return.js";

const at = (redirect: string, page = "https://login.example/authorize") => `${page}?client_id=x&redirect_uri=${encodeURIComponent(redirect)}`;
/** A port that nobody has. */
const free = () => new Promise<number>(done => { const s = createServer().listen(0,"127.0.0.1",() => { const {port} = s.address() as AddressInfo; s.close(() => done(port)); }); });
const browse = (port: number, path: string, headers = {}) => new Promise<{status?: number; location?: string; policy?: unknown; body: string}>((done,fail) => {
    get({host:"127.0.0.1",port,path,headers:{Host:`localhost:${port}`,...headers},agent:closingAgent},res => {
        let body = ""; res.on("data",chunk => { body += chunk; });
        res.on("end",() => done({status:res.statusCode,location:res.headers.location,policy:res.headers["content-security-policy"],body}));
    }).on("error",fail);
});
let returns = createSignInReturns(60_000,50);
afterEach(() => { returns.close(); returns = createSignInReturns(60_000,50); });
const wait = async (opened: string, own = returns) => {
    const found = await own.expect(opened);
    if (typeof found !== "object") throw new Error(`No wait: ${found}`);
    return found.id;
};
const text = (value: string) => Buffer.from(value).toString("base64");

it("waits only for a sign-in that comes back to this computer", () => {
    expect(returnAddress(at("http://localhost:45335/callback"))).toEqual({port:45335,path:"/callback"});
    expect(returnAddress(at("http://127.0.0.1:1455/auth/callback"))).toEqual({port:1455,path:"/auth/callback"});
    for (const other of [at("https://platform.example/callback"),at("http://example.com:4000/x"),at("http://localhost/x"),at("http://localhost:80/x"),at("http://localhost:4000/x","http://login.example/"),"https://example.com/","x"])
        expect(returnAddress(other)).toBeUndefined();
});

it("hands the visit to the container and its answer to the browser, then closes the port", async () => {
    const port = await free(), id = await wait(at(`http://localhost:${port}/callback`));
    expect(await returns.next(id)).toBeNull();
    expect((await browse(port,"/other")).status).toBe(404);
    expect((await browse(port,"/callback?code=c",{Host:`evil.example:${port}`})).status).toBe(404);
    const visit = browse(port,"/callback?code=c&state=s");
    expect(await returns.next(id)).toEqual({port,target:"/callback?code=c&state=s"});
    expect(returns.answer(id,{status:302,location:"https://login.example/done",body:""})).toBe(false);
    expect(await visit).toMatchObject({status:302,location:"https://login.example/done"});
    await expect.poll(async () => await returns.next(id)).toBeUndefined();
    await expect(browse(port,"/callback")).rejects.toThrow();
});

it("follows the CLI to another page of its own and shows that without its scripts", async () => {
    const port = await free(), id = await wait(at(`http://localhost:${port}/auth/callback`)), first = browse(port,"/auth/callback?code=c");
    await returns.next(id);
    expect(returns.answer(id,{status:302,location:"/success?a=1"})).toBe(true);
    expect((await first).location).toBe(`http://localhost:${port}/success?a=1`);
    const second = browse(port,"/success?a=1");
    expect(await returns.next(id)).toMatchObject({target:"/success?a=1"});
    returns.answer(id,{status:200,type:"text/html",body:text("<p>done</p>")});
    expect(await second).toMatchObject({status:200,body:"<p>done</p>",policy:expect.stringContaining("sandbox") as unknown});
});

it("stays open after a visit that the CLI refused, and gives the port to a second try", async () => {
    const port = await free(), wanted = at(`http://localhost:${port}/callback`), id = await wait(wanted), wrong = browse(port,"/callback?state=wrong");
    await returns.next(id);
    returns.answer(id,{status:400,body:text("no")});
    expect((await wrong).status).toBe(400);
    expect(await returns.next(id)).toBeNull();
    const again = await returns.expect(wanted);
    expect(again).toBeDefined();
    expect(await returns.next(id)).toBeUndefined();
});

it("leaves a port alone that somebody has, and ends by itself", async () => {
    const taken = createServer().listen(0,"127.0.0.1"); await new Promise(done => taken.once("listening",done));
    expect(await returns.expect(at(`http://localhost:${(taken.address() as AddressInfo).port}/callback`))).toBeUndefined();
    taken.close();
    const short = createSignInReturns(80,20), id = await wait(at(`http://localhost:${await free()}/callback`),short);
    await expect.poll(async () => await short.next(id)).toBeUndefined();
});

it("says so if the port cannot be had and nobody answers there", async () => {
    // Stands for a port that the system keeps.
    const kept = createServer(), port = await free();
    const {Socket} = await import("node:net"), connect = vi.spyOn(Socket.prototype,"connect").mockImplementation(function (this: InstanceType<typeof Socket>) { queueMicrotask(() => this.destroy(new Error("refused"))); return this; });
    await new Promise<void>(done => kept.listen(port,"127.0.0.1",() => done()));
    try { expect(await returns.expect(at(`http://localhost:${port}/callback`))).toBe("unreachable"); }
    finally { connect.mockRestore(); kept.close(); }
});

it("answers the browser soon when the container is gone", async () => {
    const own = createSignInReturns(60_000,50,{alone:60,asked:60});
    try {
        // Nobody asks any more.
        const first = await free(), id = await wait(at(`http://localhost:${first}/callback`),own);
        expect(await own.next(id)).toBeNull();
        expect(await browse(first,"/callback?error=access_denied")).toMatchObject({status:504,body:expect.stringContaining("sign-in is over") as unknown});
        expect(await own.next(id)).toBeUndefined();
        // It took the visit and never brought the answer.
        const second = await free(), other = await wait(at(`http://localhost:${second}/callback`),own), visit = browse(second,"/callback?code=c");
        expect(await own.next(other)).toMatchObject({port:second});
        expect((await visit).status).toBe(504);
    } finally { own.close(); }
});

it("keeps a visit for the next question when the one before was given up", async () => {
    const own = createSignInReturns(60_000,5_000);
    try {
        const port = await free(), id = await wait(at(`http://localhost:${port}/callback`),own), left = new AbortController(), given = own.next(id,left.signal);
        left.abort();
        expect(await given).toBeNull();
        const visit = browse(port,"/callback?code=c");
        expect(await own.next(id)).toEqual({port,target:"/callback?code=c"});
        own.answer(id,{status:200,body:text("done")});
        expect(await visit).toMatchObject({status:200,body:"done"});
    } finally { own.close(); }
});

it("does not end a sign-in for which the container came in time, whether or not the browser waited", async () => {
    const own = createSignInReturns(60_000,300,{alone:80,asked:5_000});
    try {
        const port = await free(), id = await wait(at(`http://localhost:${port}/callback`),own);
        const gone = get({host:"127.0.0.1",port,path:"/callback?code=a",headers:{Host:`localhost:${port}`},agent:closingAgent}).on("error",() => { /* given up below */ });
        await new Promise(done => setTimeout(done,30));
        gone.destroy();
        await new Promise(done => setTimeout(done,20));
        // Longer than the time for a visit that nobody comes for.
        expect(await own.next(id)).toBeNull();
        expect(await own.next(id)).toBeNull();
    } finally { own.close(); }
});
