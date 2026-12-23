import { once } from "node:events";
import { createServer } from "node:http";
import { isViewDomain, type ViewDomains } from "../../plugin/domain/index.js";

function policy({connectDomains = [],resourceDomains = [],frameDomains = [],baseUriDomains = []}: ViewDomains, page: string) {
    const from = resourceDomains.map(d => " " + d).join(""), only = (list: string[]) => list.join(" ") || "'none'";
    // The document of the view inherits all of this. `frame-src` also keeps it from leaving for another address.
    return ["default-src 'none'","script-src 'unsafe-inline'" + from,"style-src 'unsafe-inline'" + from,"img-src data: blob:" + from,
        "font-src data:" + from,"media-src data: blob:" + from,"connect-src " + only(connectDomains),"frame-src " + only(frameDomains),
        "base-uri " + only(baseUriDomains),"object-src 'none'","form-action 'none'","frame-ancestors " + page].join("; ");
}
/** The view lies in a second frame without any origin. This one only passes messages on. */
const proxy = (page: string) => `<!doctype html><meta charset="utf-8"><style>html,body,iframe{display:block;width:100%;height:100%;margin:0;border:0;background:transparent}</style><script>
const page=${JSON.stringify(page)},own="ui/notifications/sandbox-";let view;
addEventListener("message",({source,origin,data})=>{
if(source===parent&&origin===page){
if(data?.method===own+"resource-ready"){if(view)return;view=document.createElement("iframe");view.setAttribute("sandbox","allow-scripts allow-forms");
view.referrerPolicy="no-referrer";view.srcdoc=data.params.html;document.body.append(view)}
else view?.contentWindow.postMessage(data,"*")}
else if(view&&source===view.contentWindow&&!String(data?.method).startsWith(own))parent.postMessage(data,page)});
addEventListener("DOMContentLoaded",()=>parent.postMessage({jsonrpc:"2.0",method:own+"proxy-ready",params:{}},page));
</script><body></body>`;

/** A second loopback address for the views of plugins. It serves this one empty frame: no key, no request, no file of CCC. */
export async function startViews(wanted: number | undefined, page: () => string) {
    let host = "";
    const server = createServer((req,res) => {
        res.setHeader("Cache-Control","no-store");
        res.setHeader("Referrer-Policy","no-referrer");
        res.setHeader("X-Content-Type-Options","nosniff");
        const url = URL.canParse(req.url ?? "","http://" + host) ? new URL(req.url!,"http://" + host) : undefined;
        if (req.method !== "GET" || req.headers.host !== host || url?.pathname !== "/view") return void res.writeHead(404).end();
        const domains = (name: string) => url.searchParams.getAll(name).filter(isViewDomain);
        res.setHeader("Content-Security-Policy",policy({connectDomains:domains("connect"),resourceDomains:domains("resource"),
            frameDomains:domains("frame"),baseUriDomains:domains("base")},page()));
        res.writeHead(200,{"Content-Type":"text/html; charset=utf-8"}).end(proxy(page()));
    });
    const listen = async (port: number) => { server.listen(port,"127.0.0.1"); await once(server,"listening"); };
    if (wanted === undefined) await listen(0); else await listen(wanted).catch(() => listen(0));
    const {port} = server.address() as {port: number};
    host = "127.0.0.1:" + port;
    return {port,origin:"http://" + host,
        address({connectDomains = [],resourceDomains = [],frameDomains = [],baseUriDomains = []}: ViewDomains) {
            const all = [["connect",connectDomains],["resource",resourceDomains],["frame",frameDomains],["base",baseUriDomains]] as const;
            return "http://" + host + "/view?" + new URLSearchParams(all.flatMap(([name,list]) => list.map(d => [name,d])));
        },
        close:() => new Promise<void>(done => {
            server.close(() => done());
            server.closeAllConnections();
        })};
}
