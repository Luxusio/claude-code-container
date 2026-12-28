// Shows every part of web/ui and of the domains in every state. For development, never part of the shipped page.
//   node scripts/ui-gallery.mjs [port]      / shows all of them, /sheet?theme=light one picture of the most used ones
import { createServer } from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild-wasm";
import { pageStyles } from "./lib/page-styles.mjs";

const folder = join(dirname(fileURLToPath(import.meta.url)),"../web/gallery");
const bundle = name => build({entryPoints:[join(folder,name + ".ts")],bundle:true,write:false,format:"esm",target:"es2022",platform:"browser",plugins:[pageStyles],logLevel:"error"});
const page = name => "<!doctype html><html lang=ko><meta charset=utf-8><meta name=viewport content='width=device-width'>"
    + "<title>CCC 부품</title><body><script type=module src=/" + name + ".js></script>";
const server = createServer(async (req,res) => {
    try {
        // Built anew for each visit, so a reload shows the present sources.
        const {pathname} = new URL(req.url,"http://x"), script = /^\/(gallery|sheet)\.js$/.exec(pathname)?.[1], name = {"/":"gallery","/sheet":"sheet"}[pathname];
        if (script) { const {outputFiles} = await bundle(script); res.writeHead(200,{"Content-Type":"text/javascript"}).end(outputFiles[0].contents); }
        else if (name) res.writeHead(200,{"Content-Type":"text/html"}).end(page(name));
        else res.writeHead(404).end();
    } catch (error) { console.error(error.message); if (!res.headersSent) res.writeHead(500); res.end(); }
});
server.listen(Number(process.argv[2] ?? 0),"127.0.0.1",() => console.log("http://127.0.0.1:" + server.address().port + "/"));
