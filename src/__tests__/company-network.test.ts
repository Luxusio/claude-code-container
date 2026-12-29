import { once } from "node:events";
import { rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, expect, it, vi } from "vitest";
import { passageProblem } from "../git/domain/connection.js";
import { httpClient } from "../integration/adapters/http.js";
import { useProxy } from "../local-connections.js";
import { serverWith } from "./helpers/plugins.js";
import { slackPlugin } from "./helpers/slack.js";
import { temporaryHome } from "./helpers/terminal-owner.js";

const servers: Server[] = [];
let back: (() => void) | undefined;
afterEach(() => {
    back?.();
    back = undefined;
    for (const server of servers.splice(0)) { server.closeAllConnections(); server.close(); }
});
const portOf = (server: Server) => (server.address() as AddressInfo).port;
/** A proxy that answers every request for a connection with this status. */
async function proxy(status: number) {
    const asked: string[] = [], server = createServer((req,res) => { asked.push(req.url!); res.writeHead(status).end(); });
    server.on("connect",(req,socket) => { asked.push(req.url!); socket.end(`HTTP/1.1 ${status} No\r\nContent-Length: 0\r\n\r\n`); });
    servers.push(server);
    server.listen(0,"127.0.0.1");
    await once(server,"listening");
    return {asked,address:"http://hong:pa55word@127.0.0.1:" + portOf(server)};
}
const connection = {id:"1",kind:"jira-server" as const,name:"회사 Jira",baseUrl:""};
const ask = (root = "https://jira.corp.test") => httpClient(connection,root,() => ({}),{timeoutMs:60000})({path:"/x",body:{},write:true}).catch((e: unknown) => e) as Promise<{code: string; message: string}>;
const slack = async () => {
    const {ask} = await import(slackPlugin + "/client.mjs") as {ask(settings: object, method: string, input: object, more: object): Promise<unknown>};
    return ask({token:"xoxb",url:"https://slack.corp.test"},"chat.postMessage",{},{write:true}).catch((e: unknown) => e);
};

it("asks a service through the proxy of the user, and says what the proxy wants: nothing was sent", async () => {
    for (const [status,words] of [[407,/프록시가 로그인을 요구.*HTTPS_PROXY/],[403,/프록시가 .*막았습니다.*관리자/],[502,/프록시가 .*연결하지 못했습니다.*다시 시도/]] as const) {
        const {asked,address} = await proxy(status);
        back = useProxy({HTTPS_PROXY:address});
        for (const error of [await ask(),await slack()]) {
            expect(error).toMatchObject({code:"unreachable",message:expect.stringMatching(words)});
            expect((error as Error).message).not.toContain("pa55word");
        }
        expect(asked).toEqual(["jira.corp.test:443","slack.corp.test:443"]);
        back!();
    }
});

it("lets the Slack plugin say it too, from its own process", async () => {
    const {address} = await proxy(407), home = temporaryHome();
    vi.stubEnv("HOME",home);
    vi.stubEnv("HTTPS_PROXY",address); vi.stubEnv("https_proxy",address);
    const s = serverWith();
    try {
        await s.connect(slackPlugin);
        await s.call("pluginSettings",{plugin:"slack",values:{url:"https://slack.corp.test"},secrets:{token:"xoxb-test"}});
        const send = s.service.get("steps","slack/send")!;
        await expect(send.execute({to:"C00000001",text:"끝"},{run:"r",step:"s",requestId:"q",settings:{},signal:new AbortController().signal,call:async () => undefined} as never))
            .rejects.toMatchObject({code:"unreachable",message:expect.stringMatching(/프록시가 로그인을 요구/)});
    } finally { await s.feature.stop?.(); vi.unstubAllEnvs(); rmSync(home,{recursive:true,force:true}); }
});

it("keeps this computer away from the proxy, also when NO_PROXY does not name it", async () => {
    const {asked,address} = await proxy(502), service = createServer((_req,res) => { res.end("{}"); });
    servers.push(service);
    service.listen(0,"127.0.0.1");
    await once(service,"listening");
    const env: NodeJS.ProcessEnv = {HTTP_PROXY:address,HTTPS_PROXY:address,NO_PROXY:".intra.test"};
    back = useProxy(env);
    for (const host of ["127.0.0.1","localhost"]) expect(await ask("http://" + host + ":" + portOf(service))).toMatchObject({value:{}});
    expect(asked).toEqual([]);
    // Git and whatever else it starts.
    expect(env.NO_PROXY).toBe(".intra.test,127.0.0.1,::1,[::1],localhost,host.docker.internal");
});

it("names a proxy that is not there, and leaves an address alone that Node.js cannot read", async () => {
    back = useProxy({HTTPS_PROXY:"http://hong:pa55word@127.0.0.1:1"});
    expect(await ask()).toMatchObject({code:"unreachable",message:expect.stringMatching(/프록시에 연결할 수 없어.*HTTPS_PROXY/)});
    for (const HTTPS_PROXY of ["","proxy:3128","socks5://127.0.0.1:1"]) expect(useProxy({HTTPS_PROXY}),HTTPS_PROXY).toBeUndefined();
});

it("says which certificate is missing", async () => {
    const fetched = vi.spyOn(globalThis,"fetch");
    try {
        for (const [code,words] of [["UNABLE_TO_VERIFY_LEAF_SIGNATURE",/NODE_EXTRA_CA_CERTS/],["CERT_HAS_EXPIRED",/만료/]] as const) {
            fetched.mockRejectedValueOnce(new TypeError("fetch failed",{cause:{code}}));
            expect((await ask()).message).toMatch(words);
        }
        fetched.mockRejectedValueOnce(new TypeError("fetch failed",{cause:{code:"SELF_SIGNED_CERT_IN_CHAIN"}}));
        expect(await slack()).toMatchObject({code:"unreachable",message:expect.stringContaining("NODE_EXTRA_CA_CERTS")});
    } finally { fetched.mockRestore(); }
});

it("reads from the words of Git what stands between here and the remote", () => {
    const git = (why: string) => passageProblem(`fatal: unable to access 'https://git.corp.test/x.git/': ${why}\n`);
    for (const why of ["CONNECT tunnel failed, response 407","Received HTTP code 407 from proxy after CONNECT","The requested URL returned error: 407"]) expect(git(why),why).toMatch(/로그인을 요구/);
    expect(git("CONNECT tunnel failed, response 403")).toMatch(/막았습니다/);
    expect(git("Could not resolve proxy: proxy.corp.test")).toMatch(/프록시 주소/);
    for (const why of ["SSL certificate problem: unable to get local issuer certificate","server certificate verification failed. CAfile: none CRLfile: none","error setting certificate file: /gone.crt"]) expect(git(why),why).toMatch(/http\.sslCAInfo/);
    for (const why of ["The requested URL returned error: 403","Could not resolve host: git.corp.test","Failed to connect to git.corp.test port 443"]) expect(git(why),why).toBeUndefined();
    expect(passageProblem("fatal: '/work/SSL certificate problem' does not appear to be a git repository")).toBeUndefined();
});

it("says that a range in NO_PROXY does not count, when the proxy refuses", async () => {
    const {address} = await proxy(403);
    vi.stubEnv("NO_PROXY","10.0.0.0/8");
    back = useProxy({HTTPS_PROXY:address});
    try { expect((await ask()).message).toContain("범위(10.0.0.0/8) 대신"); } finally { vi.unstubAllEnvs(); }
});

it("asks a server of this computer past the proxy, also by its address with colons", async () => {
    const {asked,address} = await proxy(502), own = createServer((_,res) => { res.end("{}"); });
    servers.push(own);
    // A computer without IPv6 has no such address.
    if (!await new Promise(resolve => { own.once("error",() => { resolve(false); }).listen(0,"::1",() => { resolve(true); }); })) return;
    back = useProxy({HTTP_PROXY:address,http_proxy:address});
    await ask("http://[::1]:" + portOf(own));
    expect(asked).toEqual([]);
});
