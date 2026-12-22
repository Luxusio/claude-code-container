// What an outside author gets: guide, example, types and check from an installed CCC, up to a running extension.
//   npm run build (or tsc, assemble, build:web), then
//   PW=<playwright-core> BIN=<chromium> node scripts/real-tests/extension-author.mjs
// The npm archive and the installation are real and lie in a temporary folder. TypeScript and the types of Node.js
// come from this checkout instead of the registry. Nothing is published or installed globally.
import { strict as assert } from "node:assert";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { materializeUnixInstallPayload } from "../install.js";

const {sandbox} = createRequire(import.meta.url)("./web-support.cjs");
const source = process.cwd();

await sandbox(async t => {
    const env = {HOME:t.home,PATH:dirname(process.execPath) + ":/usr/bin:/bin"};
    const run = (cwd, ...args) => spawnSync(process.execPath,args,{cwd,env,encoding:"utf8"});

    // Both ways to install contain the same kit.
    const npm = realpathSync(execFileSync("/usr/bin/which",["npm"],{encoding:"utf8"}).trim()), packs = t.folder("packs");
    const packed = run(source,npm,"pack","--ignore-scripts","--json","--pack-destination",packs);
    assert.equal(packed.status,0,packed.stderr);
    execFileSync("/usr/bin/tar",["-xzf",join(packs,JSON.parse(packed.stdout)[0].filename),"-C",packs]);
    const installed = join(t.home,"ccc-dist"), kitOf = root => join(root,"dist/packages/extension-sdk");
    materializeUnixInstallPayload(source,installed);
    for (const root of [join(packs,"package"),installed])
        for (const file of ["README.md","check.mjs","example/ccc-extension.json","example/main.mjs","example/pages/notes.html","dist/index.d.ts","dist/operations.d.ts"])
            assert(existsSync(join(kitOf(root),file)),root + " " + file);
    assert(existsSync(join(packs,"package/doc/extension/GUIDE__extensions.md")),"the link in README.md has a target");
    console.log("PASS the npm archive and the installation contain guide, example, types and check");

    // The commands of the guide, with links in place of npm install.
    const kit = kitOf(installed), author = t.folder("author"), extension = join(author,"extension");
    cpSync(join(kit,"example"),extension,{recursive:true});
    let checked = run(author,join(kit,"check.mjs"),"extension");
    assert.equal(checked.status,0,checked.stdout + checked.stderr);
    assert.match(checked.stdout,/등록: steps sentence/);
    assert(!existsSync(join(t.home,".ccc")),"the check leaves the state of CCC alone");
    for (const scope of ["@ccc","@types"]) mkdirSync(join(author,"node_modules",scope),{recursive:true});
    symlinkSync(kit,join(author,"node_modules/@ccc/extension-sdk"));
    symlinkSync(join(source,"node_modules/@types/node"),join(author,"node_modules/@types/node"));
    const command = /^npx tsc (.+)$/m.exec(readFileSync(join(kit,"README.md"),"utf8"))[1].split(" ");
    const types = () => run(author,join(source,"node_modules/typescript/bin/tsc"),...command);
    assert.equal(types().status,0,types().stdout);
    const main = join(extension,"main.mjs"), original = readFileSync(main,"utf8");
    writeFileSync(main,original.replace("export function activate(context) {",'export function activate(context) {\n    void context.call("notices.raise",{title:"x"});'));
    assert.match(types().stdout,/main\.mjs\(\d+,\d+\): error/);
    const waits = original.replace("export function activate(context) {",'export async function activate(context) {\n    await context.call("projects.list");');
    writeFileSync(main,waits);
    const manifest = join(extension,"ccc-extension.json"), fields = readFileSync(manifest,"utf8");
    writeFileSync(manifest,JSON.stringify({...JSON.parse(fields),permissions:[...new Set([...JSON.parse(fields).permissions,"project.read"])]}));
    checked = run(author,join(kit,"check.mjs"),"extension");
    assert.equal(checked.status,0,checked.stdout + checked.stderr);
    assert.match(checked.stdout,/요청: projects\.list[^]*등록: steps sentence/);
    writeFileSync(manifest,fields);
    writeFileSync(main,original + "\nlet broken = ;\n");
    checked = run(author,join(kit,"check.mjs"),"extension");
    assert.equal(checked.status,1);
    assert.match(checked.stdout,/문제: main\.mjs:\d+ /);
    writeFileSync(main,original);
    console.log("PASS check and types accept the example and name a mistake");

    // The installed CCC shows where the kit is, and runs what the author wrote.
    process.chdir(installed);
    const server = await t.serve(t.folder("project")), {browser} = await t.browser();
    const page = await t.page(await browser.newContext(),server.url + "#v/extensions");
    await page.getByRole("button",{name:"확장 추가"}).click();
    await page.getByText("직접 만들려면").click();
    await page.getByText(kit).waitFor();
    await page.locator("[name=path]").fill(extension);
    await page.locator("dialog").getByRole("button",{name:"추가",exact:true}).click();
    await page.getByRole("button",{name:"확인하고 실행"}).click();
    await page.locator(".ext article").getByText("사용 중",{exact:true}).first().waitFor();
    assert.equal((await server.api("extensionQuery",{extension:"example.session-notes",query:"summary"})).value.version,"1.0.0");
    process.chdir(source);
    console.log("PASS the example runs in the installed CCC");
});
