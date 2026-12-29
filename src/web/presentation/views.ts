import { once } from "node:events";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { isViewDomain, typedNotice, type ViewDomains } from "../../plugin/domain/index.js";

function policy({connectDomains = [],resourceDomains = [],frameDomains = [],baseUriDomains = []}: ViewDomains, pages: string[]) {
    const from = resourceDomains.map(d => " " + d).join(""), only = (list: string[]) => list.join(" ") || "'none'";
    // The document of the view inherits all of this. `frame-src` also keeps it from leaving for another address.
    return ["default-src 'none'","script-src 'unsafe-inline'" + from,"style-src 'unsafe-inline'" + from,"img-src data: blob:" + from,
        "font-src data:" + from,"media-src data: blob:" + from,"connect-src " + only(connectDomains),"frame-src " + only(frameDomains),
        "base-uri " + only(baseUriDomains),"object-src 'none'","form-action 'none'","frame-ancestors " + pages.join(" ")].join("; ");
}
/** While CCC moves a panel, the browser does not draw it for a moment. If a frame notices that, it takes the focus from what had it, and nobody
 *  outside can see or undo that. What is left in any other way is left while the page is drawn. An observer reports as soon as it has a size again.
 *  The path names the field also inside a web component. */
const keepsFocus = `const root=document.documentElement;
addEventListener("focusout",e=>{if(root.checkVisibility())return;const field=e.composedPath()[0];
new ResizeObserver((_,shown)=>{shown.disconnect();
if(document.hasFocus()&&document.activeElement===document.body)field.focus({preventScroll:true})}).observe(root)},true);`;
/** Runs first in every view, so that CCC can say when something that the user typed may be gone. */
const inView = `<script>(()=>{addEventListener("input",()=>parent.postMessage({jsonrpc:"2.0",method:${JSON.stringify(typedNotice)}},"*"),{once:true,capture:true});
${keepsFocus}})()</script>`;
/** The view lies in a second frame without any origin. This one only passes messages on. */
const proxy = (pages: string[]) => `<!doctype html><meta charset="utf-8"><style>html,body,iframe{display:block;width:100%;height:100%;margin:0;border:0;background:transparent}</style><script>
const pages=${JSON.stringify(pages)},own="ui/notifications/sandbox-",first=${JSON.stringify(inView).replaceAll("</","<\\/")};let view,page;
addEventListener("message",({source,origin,data})=>{
if(source===parent&&pages.includes(origin)){page=origin;
if(data?.method===own+"resource-ready"){if(view)return;view=document.createElement("iframe");view.setAttribute("sandbox","allow-scripts allow-forms");
view.referrerPolicy="no-referrer";view.srcdoc=data.params.html.replace(/^(\\s|<!--[^]*?-->)*(<!doctype[^>]*>)?/i,start=>start+first);document.body.append(view)}
else view?.contentWindow.postMessage(data,"*")}
else if(view&&source===view.contentWindow&&!String(data?.method).startsWith(own))parent.postMessage(data,page)});
addEventListener("DOMContentLoaded",()=>pages.forEach(p=>parent.postMessage({jsonrpc:"2.0",method:own+"proxy-ready",params:{}},p)));
</script><body></body>`;

/** A second loopback address for the views of plugins. It serves this one empty frame: no key, no request, no file of CCC. */
export async function startViews(wanted: number | undefined, pages: string[]) {
    let host = "";
    /** `seen`: another computer shows the page, and leads its views here. */
    function answer(req: IncomingMessage, res: ServerResponse, seen?: {views: string; around: string[]; page: string}) {
        const own = seen ? seen.views.slice(7) : host, around = seen ? [seen.page,...seen.around] : pages;
        res.setHeader("Cache-Control","no-store");
        res.setHeader("Referrer-Policy","no-referrer");
        res.setHeader("X-Content-Type-Options","nosniff");
        // Another port alone is the same site, and browsers may give one process to a site. Then a view that never ends its work stops CCC too.
        res.setHeader("Origin-Agent-Cluster","?1");
        const url = URL.canParse(req.url ?? "","http://" + own) ? new URL(req.url!,"http://" + own) : undefined;
        if (req.method !== "GET" || req.headers.host !== own || url?.pathname !== "/view") return void res.writeHead(404).end();
        const domains = (name: string) => url.searchParams.getAll(name).filter(isViewDomain);
        res.setHeader("Content-Security-Policy",policy({connectDomains:domains("connect"),resourceDomains:domains("resource"),
            frameDomains:domains("frame"),baseUriDomains:domains("base")},around));
        res.writeHead(200,{"Content-Type":"text/html; charset=utf-8"}).end(proxy(seen ? [seen.page] : pages));
    }
    const server = createServer({maxHeaderSize:1024 * 1024},(req,res) => answer(req,res));
    const listen = async (port: number) => { server.listen(port,"127.0.0.1"); await once(server,"listening"); };
    if (wanted === undefined) await listen(0); else await listen(wanted).catch(() => listen(0));
    const {port} = server.address() as {port: number};
    host = "127.0.0.1:" + port;
    return {port,origin:"http://" + host,through:answer,
        address({connectDomains = [],resourceDomains = [],frameDomains = [],baseUriDomains = []}: ViewDomains) {
            const all = [["connect",connectDomains],["resource",resourceDomains],["frame",frameDomains],["base",baseUriDomains]] as const;
            return "http://" + host + "/view?" + new URLSearchParams(all.flatMap(([name,list]) => list.map(d => [name,d])));
        },
        close:() => new Promise<void>(done => {
            server.close(() => done());
            server.closeAllConnections();
        })};
}
