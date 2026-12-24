import { once } from "node:events";
import { createServer, type RequestListener, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, expect, it } from "vitest";
import { askLocal } from "../local-request.js";

const servers: Server[] = [];
afterEach(() => { for (const s of servers.splice(0)) { s.closeAllConnections(); s.close(); } });
async function serve(listener: RequestListener) {
    const server = createServer(listener);
    servers.push(server);
    await once(server.listen(0,"127.0.0.1"),"listening");
    return (server.address() as AddressInfo).port;
}

it("sends the key and the body and reads the answer", async () => {
    const port = await serve(async (req,res) => {
        let body = "";
        for await (const part of req) body += String(part);
        res.writeHead(req.url === "/no" ? 409 : 200).end(JSON.stringify({body,key:req.headers.authorization,method:req.method}));
    });
    const answer = await askLocal(port,"/yes","k",{text:"한글"});
    expect([answer.ok,await answer.json()]).toEqual([true,{body:'{"text":"한글"}',key:"Bearer k",method:"POST"}]);
    const refused = await askLocal(port,"/no","k",{});
    expect([refused.ok,await refused.text()]).toEqual([false,expect.stringContaining("Bearer k")]);
});

it("does not follow a redirect", async () => {
    const seen: string[] = [], port = await serve((req,res) => { seen.push(req.url!); res.writeHead(302,{Location:"/other"}).end(); });
    expect((await askLocal(port,"/first","k",{})).ok).toBe(false);
    expect(seen).toEqual(["/first"]);
});

it("tells a time limit, a missing server and a server that dies from each other", async () => {
    const silent = await serve(() => undefined);
    await expect(askLocal(silent,"/","k",{},AbortSignal.timeout(50))).rejects.toMatchObject({name:"TimeoutError"});
    const dying = await serve(req => req.socket.destroy());
    await expect(askLocal(dying,"/","k",{})).rejects.toMatchObject({code:"ECONNRESET"});
    const half = await serve((req,res) => { res.write("{"); setTimeout(() => req.socket.destroy(),20); });
    await expect((await askLocal(half,"/","k",{})).text()).rejects.toMatchObject({code:"ECONNRESET"});
    const gone = servers.at(-1)!;
    gone.closeAllConnections();
    await new Promise(done => gone.close(done));
    await expect(askLocal(half,"/","k",{})).rejects.toMatchObject({code:"ECONNREFUSED"});
});

// If the server closed first, Windows would lose many of these answers.
it("closes the connection itself, and gets every answer", async () => {
    const asked: (string | undefined)[] = [], port = await serve((req,res) => { asked.push(req.headers.connection); req.resume().on("end",() => res.end("{}")); });
    for (let i = 0; i < 100; i++) expect(await (await askLocal(port,"/","k",{i})).json()).toEqual({});
    expect(new Set(asked)).toEqual(new Set(["keep-alive"]));
    // None stays open for a next request.
    await expect.poll(() => new Promise(done => { servers[0].getConnections((_error,count) => done(count)); })).toBe(0);
});
