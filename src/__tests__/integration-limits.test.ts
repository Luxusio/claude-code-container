import { once } from "node:events";
import { createServer, request, type RequestListener, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, expect, it, vi } from "vitest";
import { addedService } from "../integration/adapters/contributed.js";
import { httpClient } from "../integration/adapters/http.js";
import { startPage } from "../web/presentation/server.js";

/** Data from services, plugins and programs of this computer that is larger or other than allowed. */
const servers: Server[] = [];
afterEach(() => {
    for (const server of servers.splice(0)) {
        server.closeAllConnections();
        server.close();
    }
});
const connection = {id:"1",kind:"jira-server" as const,name:"테스트",baseUrl:""};
async function client(answer: RequestListener) {
    const server = createServer(answer);
    servers.push(server);
    server.listen(0,"127.0.0.1");
    await once(server,"listening");
    const root = "http://127.0.0.1:" + (server.address() as AddressInfo).port + "/api";
    return httpClient(connection,root,() => ({}),{timeoutMs:60000});
}

it("shows only web addresses without a login, whatever a plugin answers", async () => {
    let url: unknown;
    const tracker = {id:"x/work",title:"Work",settings:[],plugin:{id:"x",version:"1",revision:"r"},search:async () => [],
        get:async () => ({key:"A-1",title:"",status:"",fields:{},url}) as never};
    const kind = {kind:"x/work" as const,plugin:"x",title:"Work",settings:[],tracker};
    const service = addedService({...connection,kind:"x/work"},{kind:() => kind,shared:() => ({}),secrets:() => ({})});
    const shown = async (value: unknown) => {
        url = value;
        return (await service.get("A-1",[])).url;
    };
    for (const value of ["javascript:alert(1)","JavaScript:alert(1)","data:text/html,x","file:///etc/passwd","ftp://x.example/","vscode://x/y",
        "https://user:password@x.example/","https://user@x.example/","https://x.example/" + "a".repeat(1000),"x","",undefined,7,{href:"https://x.example"}])
        expect(await shown(value),String(value)).toBe("");
    for (const value of ["https://x.example/A-1","http://x.example/A-1"]) expect(await shown(value)).toBe(value);
});

it("sends no request for a name that would lead to another place of the service", async () => {
    const asked = vi.fn(), call = await client((req,res) => { asked(req.url); res.end("{}"); });
    for (const name of ["",".",".."]) {
        await expect(call({path:"/repos/{0}/{1}",segments:["team",name]}),name).rejects.toMatchObject({code:"invalid"});
        await expect(call({path:"/repos/{0}/{1}",segments:[name,"app"]}),name).rejects.toMatchObject({code:"invalid"});
    }
    expect(asked).not.toHaveBeenCalled();
    await call({path:"/repos/{0}/{1}",segments:["../x","a?b"]});
    expect(asked).toHaveBeenCalledExactlyOnceWith("/api/repos/..%2Fx/a%3Fb");
});

it("stops reading an answer of a service that has no end", async () => {
    let closed: Promise<unknown> | undefined, sent = 0;
    const block = Buffer.alloc(65536,"x"), call = await client((_req,res) => {
        closed = once(res,"close");
        const more = () => {
            do sent += block.length; while (!res.destroyed && res.write(block));
        };
        res.on("drain",more);
        more();
    });
    await expect(call({path:"/issues"})).rejects.toMatchObject({code:"failed",message:expect.stringContaining("너무 큽니다")});
    await closed;
    // What the two ends keep in between is a small part of this.
    expect(sent).toBeLessThan(32 * 1024 * 1024);
});

it("stops reading a request to the page that says no length and is too large", async () => {
    const page = await startPage({assets:{build:"b",integrity:{}} as never}), path = new URL(page.url).pathname;
    servers.push(page.server);
    const image = vi.fn(async () => ({status:200,body:{}})), api = vi.fn(async () => ({status:200,body:{}}));
    page.serve({api,image});
    /** Sends blocks until the server answers, at most the given number of bytes. */
    const send = (to: string, type: string, most: number) => new Promise<{status?: number; body: any; sent: number}>((done,fail) => {
        let sent = 0, answered = false;
        const block = Buffer.alloc(Math.min(65536,most),"1"), req = request(page.origin + to,{method:"POST",headers:{Origin:page.origin,"Content-Type":type}});
        req.on("response",async res => {
            answered = true;
            let text = "";
            for await (const chunk of res) text += String(chunk);
            req.destroy();
            done({status:res.statusCode,body:JSON.parse(text),sent});
        });
        // After the answer the server may close the connection while the rest is still on its way.
        req.on("error",error => { if (!answered) fail(error); });
        const more = () => {
            while (!answered && sent < most) {
                sent += block.length;
                if (!req.write(block)) return void req.once("drain",more);
            }
            if (!answered) req.end();
        };
        more();
    });
    const megabyte = 1024 * 1024;
    const large = [["/probe","application/json",2048],[path + "/image/p/s","image/png",24 * megabyte],
        [path + "/api","application/json",24 * megabyte]] as const;
    for (const [to,type,most] of large) expect((await send(to,type,most)).body,to).toMatchObject({code:"request-large"});
    expect(image).not.toHaveBeenCalled();
    expect(api).not.toHaveBeenCalled();
    expect(await send(path + "/image/p/s","image/png",megabyte)).toMatchObject({status:200});
});

it("tells a change that never left from one without an answer", async () => {
    const write = {path:"/x",body:{},write:true}, at = (root: string, options = {}) => httpClient(connection,root,() => ({}),{timeoutMs:60000,...options});
    const gone = createServer();
    gone.listen(0,"127.0.0.1");
    await once(gone,"listening");
    const {port} = gone.address() as AddressInfo;
    await new Promise(done => gone.close(done));
    for (const host of ["127.0.0.1","localhost"]) await expect(at("http://" + host + ":" + port)(write),host).rejects.toMatchObject({code:"unreachable"});
    await expect(at("https://name.invalid")(write)).rejects.toMatchObject({code:"unreachable"});
    const asked = vi.fn(), call = await client(req => { asked(); req.socket.destroy(); });
    await expect(call({...write,signal:AbortSignal.abort()})).rejects.toMatchObject({code:"unreachable"});
    expect(asked).not.toHaveBeenCalled();
    await expect(call(write)).rejects.toMatchObject({code:"unconfirmed"});
    expect(asked).toHaveBeenCalledOnce();
});
it("says that a certificate is not trusted before anything was sent", async () => {
    const fetched = vi.spyOn(globalThis,"fetch");
    try {
        const failing = async (cause: object) => {
            fetched.mockRejectedValueOnce(new TypeError("fetch failed",{cause}));
            return httpClient(connection,"https://x.example",() => ({}))({path:"/x",body:{},write:true}).catch((e: {code?: string}) => e.code);
        };
        for (const code of ["DEPTH_ZERO_SELF_SIGNED_CERT","CERT_HAS_EXPIRED","ERR_TLS_CERT_ALTNAME_INVALID","UNABLE_TO_VERIFY_LEAF_SIGNATURE","UND_ERR_CONNECT_TIMEOUT"]) expect(await failing({code}),code).toBe("unreachable");
        for (const cause of [{code:"ECONNRESET",syscall:"read"},{code:"UND_ERR_SOCKET"},{code:"UND_ERR_HEADERS_TIMEOUT"},{code:"EPIPE",syscall:"write"},{errors:[{syscall:"connect"},{syscall:"read"}]},{}]) expect(await failing(cause),JSON.stringify(cause)).toBe("unconfirmed");
    } finally { fetched.mockRestore(); }
});
it("takes the second limit of GitHub for a limit, and not for a missing permission", async () => {
    let answer: [number,object,string] = [200,{},"{}"];
    const ask = async (...now: typeof answer) => {
        answer = now;
        const call = await client((_req,res) => { res.writeHead(answer[0],{...answer[1]}).end(answer[2]); });
        return await call({path:"/x"}).catch((e: unknown) => e) as {code: string; retryAt?: number};
    };
    const said = (message: string) => JSON.stringify({message}), later = {"x-ratelimit-remaining":"4000","x-ratelimit-reset":String(Math.floor(Date.now() / 1000) + 3000)};
    for (const [status,text] of [[403,"You have exceeded a secondary rate limit. Please wait a few minutes before you try again."],[403,"You have triggered an abuse detection mechanism."],[429,"x"]] as const) {
        const {code,retryAt} = await ask(status,later,said(text));
        expect(code,text).toBe("limited");
        // The time in the answer belongs to the other limit.
        expect(retryAt! - Date.now(),text).toBeLessThanOrEqual(60000);
        expect(retryAt! - Date.now(),text).toBeGreaterThan(50000);
    }
    expect((await ask(403,{...later,"x-ratelimit-remaining":"0"},said("API rate limit exceeded"))).retryAt! - Date.now()).toBeGreaterThan(2000000);
    expect((await ask(403,later,said("Resource not accessible by personal access token"))).code).toBe("refused");
});
