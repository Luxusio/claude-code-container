// Builds the app: node build/build.mjs [darwin-arm64|darwin-x64|win32-x64|win32-arm64 ...] [--built]
//   --test-installer   also makes the installer that test/installer.mjs needs
//   --built   CCC itself was built already (`npm run build` in the folder above)
// Every target can be built on a Mac, only the installer for Windows needs Windows. The result is in out/. Nothing is signed for other computers.
import { build } from "esbuild-wasm";
import { packager } from "@electron/packager";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { list, pack, thin, usbPart } from "./pack.mjs";

const desktop = dirname(import.meta.dirname), root = dirname(desktop), work = join(desktop,".work"), out = join(desktop,"out");
const node = {version:"24.24.0",files:{
    "darwin-arm64":["darwin-arm64.tar.gz","a729e07b7a04780eaf657544ab0a6d6c25a64a06f835cbc4caf50d9fe4126e14"],
    "darwin-x64":["darwin-x64.tar.gz","584e8ea7a28ae61bd74d550c23883026b6febf7c0def35588a0ff62128875272"],
    "win32-x64":["win-x64.zip","97cde0e6f2bfc44422cdb37ea507ca06f257b8bd70852ee532d44684e46561fc"],
    "win32-arm64":["win-arm64.zip","e182bd1026a6811c5ef22d8380dcc0bbb78006f752ee911f830f9b418e0da22f"],
}};
// The tar of macOS and Windows reads and writes zip files too. Git for Windows brings another one, which does not and can come first in PATH.
const tar = process.platform === "win32" ? join(process.env.SystemRoot ?? "C:\\Windows","System32","tar.exe") : "tar";
const nsis = {version:"3.13",sum:"ba63dffc4410ee89193e1cb5a41989991bd77c61068da17e3156d136b7b0b3d8"};
const json = path => JSON.parse(readFileSync(path,"utf8"));
const npm = (...args) => execFileSync("npm",args,{cwd:root,encoding:"utf8",maxBuffer:1 << 27,stdio:["ignore","pipe","inherit"],shell:process.platform === "win32"});
const wanted = process.argv.slice(2).filter(a => !a.startsWith("--"));
const targets = wanted.length ? wanted : [process.platform + "-" + process.arch];
for (const target of targets) if (!node.files[target]) throw new Error("Unknown target: " + target);

if (!process.argv.includes("--built")) npm("run","build");
const {version} = json(join(root,"package.json"));
rmSync(join(work,"app"),{recursive:true,force:true});
rmSync(join(work,"ccc"),{recursive:true,force:true});

/** Exactly what the npm package contains, with the dependencies of package-lock.json. */
function installation() {
    const report = JSON.parse(npm("pack","--dry-run","--json","--ignore-scripts")), [{files}] = Array.isArray(report) ? report : Object.values(report);
    const to = join(work,"ccc");
    for (const {path} of files) cpSync(join(root,path),join(to,path));
    for (const path of npm("ls","--omit=dev","--all","--parseable").trim().split("\n").slice(1)) {
        // The packages of this repository are in dist/packages.
        if (lstatSync(path).isSymbolicLink() || !relative(root,path).startsWith("node_modules")) continue;
        cpSync(path,join(to,relative(root,path)),{recursive:true,filter:file => !/\.(pdb|map)$/.test(file) && !relative(path,file).split(/[\\/]/).includes("node_modules")});
    }
    return to;
}
async function load(url, sum) {
    const response = await fetch(url);
    if (!response.ok) throw new Error(url + ": HTTP " + response.status);
    const bytes = Buffer.from(await response.arrayBuffer());
    // npm writes its sums in another way.
    const found = sum.startsWith("sha512-") ? "sha512-" + createHash("sha512").update(bytes).digest("base64") : createHash("sha256").update(bytes).digest("hex");
    if (found !== sum) throw new Error("This is not the expected file: " + url);
    return bytes;
}
async function nodeProgram(target) {
    const [name,sum] = node.files[target], file = `node-v${node.version}-${name}`, archive = join(work,file), folder = join(work,"node-" + node.version + "-" + target);
    if (existsSync(folder)) return folder;
    mkdirSync(work,{recursive:true});
    writeFileSync(archive,await load(`https://nodejs.org/dist/v${node.version}/${file}`,sum));
    const unpacked = folder + ".part", inside = join(unpacked,file.replace(/\.(tar\.gz|zip)$/,""));
    rmSync(unpacked,{recursive:true,force:true});
    mkdirSync(unpacked);
    execFileSync(tar,["-xf",archive,"-C",unpacked]);
    const windows = target.startsWith("win32"), kept = join(unpacked,"kept"), program = windows ? "node.exe" : "bin/node";
    cpSync(join(inside,program),join(kept,program));
    cpSync(join(inside,"LICENSE"),join(kept,"LICENSE-node"));
    if (!windows) chmodSync(join(kept,program),0o755);
    renameSync(kept,folder);
    rmSync(unpacked,{recursive:true,force:true});
    rmSync(archive);
    return folder;
}

/** Only the one that this app can load. */
async function usbFor(target, ccc) {
    const {name,url,sum} = usbPart(json(join(root,"package-lock.json")),target), folder = join(ccc,name), archive = join(work,"usb-" + target + ".tgz");
    rmSync(dirname(folder),{recursive:true,force:true});
    mkdirSync(folder,{recursive:true});
    writeFileSync(archive,await load(url,sum));
    execFileSync(tar,["-xzf",archive,"-C",folder,"--strip-components=1"]);
    rmSync(archive);
}
/** The program that makes installers. */
async function makensis() {
    const folder = join(work,"nsis-" + nsis.version), program = join(folder,"makensis.exe");
    if (existsSync(program)) return program;
    const unpacked = folder + ".part", archive = unpacked + ".zip";
    rmSync(unpacked,{recursive:true,force:true});
    mkdirSync(unpacked,{recursive:true});
    // SourceForge sends everybody to some mirror, and now and then to one that does not answer.
    const address = `https://downloads.sourceforge.net/project/nsis/NSIS%203/${nsis.version}/nsis-${nsis.version}.zip`;
    writeFileSync(archive,await load(address,nsis.sum).catch(() => load(address + "?use_mirror=netcologne",nsis.sum)).catch(() => load(address + "?use_mirror=psychz",nsis.sum)));
    execFileSync(tar,["-xf",archive,"-C",unpacked]);
    renameSync(join(unpacked,"nsis-" + nsis.version),folder);
    rmSync(unpacked,{recursive:true,force:true});
    rmSync(archive);
    return program;
}
function kilobytes(folder) {
    return Math.ceil(readdirSync(folder,{recursive:true,withFileTypes:true}).reduce((sum,entry) => entry.isFile() ? sum + statSync(join(entry.parentPath,entry.name)).size : sum,0) / 1024);
}
async function installer(folder, target, test = false) {
    const file = join(out,`CCC-${test ? "Test-" : ""}Setup-${version}-${target.slice("win32-".length)}.exe`), [numbers] = /^\d+\.\d+\.\d+/.exec(version) ?? ["0.0.0"];
    rmSync(file,{force:true});
    execFileSync(await makensis(),["/V2","/WX","/INPUTCHARSET","UTF8","/DVERSION=" + version,"/DNUMBERS=" + numbers + ".0","/DFILES=" + folder,"/DSIZE=" + kilobytes(folder),
        "/DICON=" + join(desktop,"build","icon.ico"),"/DTO=" + file,...(test ? ["/DID=com.github.luxusio.ccc.test"] : []),join(desktop,"build","installer.nsi")],{stdio:["ignore","inherit","inherit"]});
    return file;
}

const ccc = installation();
await pack(ccc);
thin(ccc);
const app = join(work,"app");
mkdirSync(app,{recursive:true});
await build({entryPoints:[join(desktop,"src/main.ts")],outfile:join(app,"main.js"),bundle:true,platform:"node",format:"esm",target:"node24",external:["electron"],absWorkingDir:desktop});
cpSync(join(desktop,"src/start.html"),join(app,"start.html"));
const own = json(join(desktop,"package.json"));
writeFileSync(join(app,"package.json"),JSON.stringify({name:own.name,productName:own.productName,version,description:own.description,author:"Luxusio",license:own.license,type:"module",main:own.main}));

for (const target of targets) {
    const [platform,arch] = target.split("-"), runtime = join(work,target,"runtime");
    rmSync(join(work,target),{recursive:true,force:true});
    cpSync(await nodeProgram(target),runtime,{recursive:true});
    cpSync(ccc,join(runtime,"ccc"),{recursive:true});
    // On Windows the app copies this folder under this name, see src/program.ts.
    writeFileSync(join(runtime,"build"),version + "-" + randomUUID().slice(0,8));
    // Its sources and the libraries of other systems are of no use here.
    const pty = join(runtime,"ccc/node_modules/node-pty");
    for (const name of readdirSync(pty)) if (!["lib","prebuilds","package.json","LICENSE"].includes(name)) rmSync(join(pty,name),{recursive:true});
    for (const name of readdirSync(join(pty,"prebuilds"))) if (name !== target) rmSync(join(pty,"prebuilds",name),{recursive:true});
    await usbFor(target,join(runtime,"ccc"));
    if (platform === "win32") writeFileSync(join(runtime,"files"),JSON.stringify(list(runtime)));
    const [folder] = await packager({dir:app,out,overwrite:true,platform,arch,electronVersion:json(join(desktop,"node_modules/electron/package.json")).version,
        name:own.productName,executableName:own.productName,appBundleId:"com.github.luxusio.ccc",appCategoryType:"public.app-category.developer-tools",icon:join(desktop,"build/icon"),
        asar:true,prune:false,extraResource:[runtime],quiet:true,win32metadata:{CompanyName:"Luxusio",FileDescription:"CCC"},
        // Shown when a terminal or an agent opens such a folder first. Without it macOS refuses without a question.
        extendInfo:Object.fromEntries(Object.entries({NSDesktopFolder:"데스크탑",NSDocumentsFolder:"문서",NSDownloadsFolder:"다운로드",NSRemovableVolumes:"이동식 디스크",NSNetworkVolumes:"네트워크 폴더"})
            .map(([key,place]) => [key + "UsageDescription",`CCC에서 연 터미널과 AI가 ${place}의 파일을 읽고 씁니다.`]))});
    if (platform === "darwin") {
        const bundle = join(folder,"CCC.app");
        // Only for this computer. The Node.js inside keeps the signature of its makers.
        const signed = spawnSync("codesign",["--force","--deep","--sign","-",bundle],{encoding:"utf8"});
        if (signed.status !== 0) throw new Error("codesign: " + signed.stderr);
        execFileSync("codesign",["--verify","--strict",bundle]);
        console.log(bundle);
    } else {
        const archive = join(out,`CCC-${version}-${target}.zip`);
        rmSync(archive,{force:true});
        execFileSync(tar,["-a","-cf",archive,"-C",dirname(folder),relative(out,folder)]);
        console.log(archive);
        if (process.platform === "win32") {
            console.log(await installer(folder,target));
            if (process.argv.includes("--test-installer")) console.log(await installer(folder,target,true));
        }
        else console.log("No installer: build it on Windows");
    }
}
