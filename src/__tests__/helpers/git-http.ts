import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { join } from "node:path";

/** A stand-in for a company Git server on this computer: Git's own HTTP service for one folder. */
export async function gitServer(root: string) {
    const backend = join(execFileSync("git",["--exec-path"],{encoding:"utf8"}).trim(),"git-http-backend");
    const requests: string[] = [];
    const server = createServer((req,res) => {
        const url = new URL(req.url!,"http://localhost");
        requests.push(req.method + " " + url.pathname);
        const child = spawn(backend,{env:{PATH:process.env.PATH,GIT_PROJECT_ROOT:root,GIT_HTTP_EXPORT_ALL:"1",GIT_CONFIG_NOSYSTEM:"1",GIT_CONFIG_GLOBAL:"/dev/null",PATH_INFO:url.pathname,QUERY_STRING:url.search.slice(1),
            REQUEST_METHOD:req.method,CONTENT_TYPE:req.headers["content-type"] ?? "",...(req.headers["content-encoding"] ? {HTTP_CONTENT_ENCODING:req.headers["content-encoding"]} : {}),
            ...(req.headers["git-protocol"] ? {GIT_PROTOCOL:String(req.headers["git-protocol"])} : {})}});
        req.pipe(child.stdin);
        child.stdin.on("error",() => undefined);
        const chunks: Buffer[] = [];
        child.stdout.on("data",chunk => chunks.push(chunk));
        child.on("close",() => {
            const all = Buffer.concat(chunks), end = all.indexOf("\r\n\r\n");
            let status = 200;
            for (const line of all.subarray(0,end).toString().split("\r\n")) { const [name,value] = line.split(": "); if (name === "Status") status = Number.parseInt(value); else if (name) res.setHeader(name,value); }
            res.writeHead(status).end(all.subarray(end + 4));
        });
    });
    server.listen(0,"127.0.0.1");
    await once(server,"listening");
    return {url:"http://127.0.0.1:" + (server.address() as {port: number}).port,requests,close:() => { server.closeAllConnections(); server.close(); }};
}
