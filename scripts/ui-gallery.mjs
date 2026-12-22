// Shows every part of web/ui and of the domains in every state. For development, never part of the shipped page.
//   node scripts/ui-gallery.mjs [port]
import { createServer } from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild-wasm";
import { pageStyles } from "./lib/page-styles.mjs";

const entry = join(dirname(fileURLToPath(import.meta.url)),"../web/gallery/gallery.ts");
const bundle = () => build({entryPoints:[entry],bundle:true,write:false,format:"esm",target:"es2022",platform:"browser",plugins:[pageStyles],logLevel:"error"});
const page = "<!doctype html><html lang=ko><meta charset=utf-8><meta name=viewport content='width=device-width'>"
    + "<title>CCC 부품</title><body><script type=module src=/gallery.js></script>";
const server = createServer(async (req,res) => {
    try {
        // Built anew for each visit, so a reload shows the present sources.
        if (req.url === "/gallery.js") res.writeHead(200,{"Content-Type":"text/javascript"}).end((await bundle()).outputFiles[0].contents);
        else if (req.url === "/") res.writeHead(200,{"Content-Type":"text/html"}).end(page);
        else res.writeHead(404).end();
    } catch (error) { console.error(error.message); res.writeHead(500).end(); }
});
server.listen(Number(process.argv[2] ?? 0),"127.0.0.1",() => console.log("http://127.0.0.1:" + server.address().port + "/"));
