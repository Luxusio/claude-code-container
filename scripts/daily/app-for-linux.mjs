// node scripts/daily/app-for-linux.mjs <folder> <installation>: puts the desktop app together for DAILY_APP, see app.mjs.
// <installation>: where `npm install --prefix` put CCC, such as the /tmp/ccc-p-* that run.mjs leaves. Before: `npm ci --ignore-scripts` in desktop/,
// then `node node_modules/electron/install.js` there.
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname,"../.."), [,,to,from] = process.argv;
if (!to || !from) throw new Error("Usage: node scripts/daily/app-for-linux.mjs <new folder> <installation of CCC>");
// Fails for a folder that exists: nothing of another build may be left in it.
mkdirSync(to);
const own = join(to,"resources"), {name,version} = JSON.parse(readFileSync(join(root,"desktop/package.json"),"utf8"));
cpSync(join(root,"desktop/node_modules/electron/dist"),to,{recursive:true});
rmSync(join(own,"default_app.asar"),{force:true});
mkdirSync(join(own,"app"));
execFileSync(process.execPath,[join(root,"node_modules/esbuild-wasm/bin/esbuild"),join(root,"desktop/src/main.ts"),"--bundle","--platform=node","--format=esm","--target=node24","--external:electron","--outfile=" + join(own,"app/main.js")],{stdio:"inherit"});
cpSync(join(root,"desktop/src/start.html"),join(own,"app/start.html"));
writeFileSync(join(own,"app/package.json"),JSON.stringify({name,productName:"CCC",version,type:"module",main:"main.js"}));
mkdirSync(join(own,"runtime/bin"),{recursive:true});
cpSync(process.execPath,join(own,"runtime/bin/node"));
cpSync(join(from,"lib/node_modules/claude-code-container"),join(own,"runtime/ccc"),{recursive:true});
