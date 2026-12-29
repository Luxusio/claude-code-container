// The network of a company, on this computer only: a proxy that is the one way out, services behind it with a certificate of the company, and Git over HTTPS.
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { connect } from "node:net";
import { join } from "node:path";
import { createServer as secureServer } from "node:tls";

const listening = server => new Promise(done => { server.listen(0,"127.0.0.1",() => done(server.address().port)); });

/** A certificate for `*.corp.test`, and the file of the company that vouches for it. */
export function certificate(folder) {
    mkdirSync(folder,{recursive:true});
    const at = name => join(folder,name), openssl = (...args) => execFileSync("openssl",args,{stdio:"pipe"});
    writeFileSync(at("names"),"subjectAltName=DNS:*.corp.test\n");
    openssl("req","-x509","-newkey","rsa:2048","-nodes","-days","2","-subj","/CN=Company Root","-addext","keyUsage=critical,keyCertSign","-keyout",at("root.key"),"-out",at("root.crt"));
    openssl("req","-newkey","rsa:2048","-nodes","-subj","/CN=corp.test","-keyout",at("web.key"),"-out",at("web.csr"));
    openssl("x509","-req","-days","2","-in",at("web.csr"),"-CA",at("root.crt"),"-CAkey",at("root.key"),"-CAcreateserial","-extfile",at("names"),"-out",at("web.crt"));
    return {root:at("root.crt"),key:readFileSync(at("web.key")),cert:readFileSync(at("web.crt"))};
}

/** `hosts`: the port on this computer behind each name. `login`: `user:password` that the proxy asks for.
 *  `mood`: "open", "closed" refuses every host, "silent" takes requests and never answers. `seen`: what was asked of it. */
export async function proxy(certificate, hosts, login) {
    const state = {mood:"open",seen:[]}, tunnels = new Set(), all = [], wanted = login && "Basic " + Buffer.from(login).toString("base64");
    // Ends the encryption of all services. Their name comes with the connection.
    const fronts = {};
    for (const [host,port] of Object.entries(hosts)) {
        const front = secureServer(certificate,socket => { const to = connect(port,"127.0.0.1"); socket.pipe(to).pipe(socket); for (const end of [socket,to]) end.on("error",() => { socket.destroy(); to.destroy(); }); });
        front.on("tlsClientError",() => undefined);
        fronts[host] = await listening(front);
        all.push(front);
    }
    const refusal = (target, headers) => state.mood === "silent" ? undefined : wanted && headers["proxy-authorization"] !== wanted ? 407 : state.mood === "closed" || !fronts[target.split(":")[0]] ? 403 : 200;
    const server = createServer((req,res) => {
        state.seen.push(req.url);
        const status = refusal(URL.canParse(req.url) ? new URL(req.url).host : req.url,req.headers);
        if (status) res.writeHead(status === 200 ? 502 : status,status === 407 ? {"Proxy-Authenticate":'Basic realm="company"'} : {}).end("<html>company proxy</html>");
    });
    server.on("connect",(req,socket) => {
        state.seen.push(req.url);
        socket.on("error",() => undefined);
        tunnels.add(socket);
        socket.on("close",() => tunnels.delete(socket));
        const status = refusal(req.url,req.headers);
        if (!status) return;
        if (status !== 200) return socket.end(`HTTP/1.1 ${status} Refused\r\n${status === 407 ? 'Proxy-Authenticate: Basic realm="company"\r\n' : ""}Content-Length: 0\r\nConnection: close\r\n\r\n`);
        const to = connect(fronts[req.url.split(":")[0]],"127.0.0.1",() => { socket.write("HTTP/1.1 200 OK\r\n\r\n"); to.pipe(socket).pipe(to); });
        for (const end of [socket,to]) end.on("close",() => { socket.destroy(); to.destroy(); });
        to.on("error",() => socket.destroy());
    });
    state.port = await listening(server);
    state.close = () => { server.close(); server.closeAllConnections(); for (const front of all) front.close(); };
    /** A new mood. What is connected ends, as it does when the rules of a proxy change or the network is gone for a moment. */
    state.turn = mood => { state.mood = mood; for (const socket of tunnels) socket.destroy(); };
    return state;
}

/** `git http-backend` for the bare repositories of a folder, with the right to push. */
export async function gitServer(folder, env) {
    const server = createServer((req,res) => {
        const {pathname,search} = new URL(req.url,"http://x");
        const child = spawn("git",["-c","http.receivepack=true","http-backend"],{env:{...env,GIT_PROJECT_ROOT:folder,GIT_HTTP_EXPORT_ALL:"1",PATH_INFO:decodeURIComponent(pathname),QUERY_STRING:search.slice(1),
            REQUEST_METHOD:req.method,CONTENT_TYPE:req.headers["content-type"] ?? "",HTTP_CONTENT_ENCODING:req.headers["content-encoding"] ?? "",HTTP_GIT_PROTOCOL:req.headers["git-protocol"] ?? ""}});
        req.pipe(child.stdin);
        child.stdin.on("error",() => undefined);
        let head = Buffer.alloc(0), begun = false;
        child.stdout.on("data",chunk => {
            if (begun) return void res.write(chunk);
            head = Buffer.concat([head,chunk]);
            const end = head.indexOf("\r\n\r\n");
            if (end < 0) return;
            begun = true;
            const headers = Object.fromEntries(head.subarray(0,end).toString().split("\r\n").map(line => line.split(/: (.*)/s).slice(0,2))), {Status:status,...rest} = headers;
            res.writeHead(parseInt(status ?? "200"),rest);
            res.write(head.subarray(end + 4));
        });
        child.on("close",() => res.end());
    });
    return {port:await listening(server),close:() => { server.close(); server.closeAllConnections(); }};
}
