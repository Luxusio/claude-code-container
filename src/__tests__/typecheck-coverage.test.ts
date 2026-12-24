import { systemFolders } from "./helpers/programs.js";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { userInfo } from "node:os";
import { join, relative, resolve } from "node:path";
import ts from "typescript";
import { expect, it } from "vitest";

const root = resolve(import.meta.dirname,"../.."), folder = "src/__tests__/";
/** The files below src/__tests__ that had type errors when the check was extended to all tests, on 2026-12-22. Names only leave this list. */
const unchecked = [
    "android-emulator-e2e.cleanup.test.ts","clipboard-server.test.ts","device-lab-android-wait-budget.test.ts",
    "device-lab-ax-followup-inputs.test.ts","device-lab-ax-followup-waits.test.ts","device-lab-broker-capabilities.test.ts",
    "device-lab-broker.appium.test.ts","device-lab-broker.attach-cli.test.ts","device-lab-command-path.test.ts",
    "device-lab-desktop-providers.test.ts","device-lab-hyper-v-elevation-gate.test.ts","device-lab-hyper-v-linux-broker.test.ts",
    "device-lab-hyper-v-network.test.ts","device-lab-hyper-v-provider.test.ts","device-lab-hyper-v-status-adapter.test.ts",
    "device-lab-hyper-v-vm-create-adapter.test.ts","device-lab-input-clarity.test.ts","device-lab-ios-failure-evidence.test.ts",
    "device-lab-ios-wait-budget.test.ts","device-lab-ios-wait-for-app.test.ts","device-lab-list-files.test.ts",
    "device-lab-macos-failure-evidence.test.ts","device-lab-macos-start-readiness.test.ts","device-lab-macos-window-focus.test.ts",
    "device-lab-mcp.android-launcher.test.ts","device-lab-mcp.android-real-device.test.ts","device-lab-mcp.broker-routing.test.ts",
    "device-lab-mcp.broker.test.ts","device-lab-mcp.definitions.test.ts","device-lab-mcp.foundation.test.ts",
    "device-lab-mcp.ios-real-device-cleanup.test.ts","device-lab-mcp.ios-real-device.test.ts","device-lab-mcp.ios-simulator.test.ts",
    "device-lab-mcp.linux-vm-provider.test.ts","device-lab-mcp.macos-recorder-rollback.test.ts","device-lab-mcp.macos.test.ts",
    "device-lab-mcp.policy.test.ts","device-lab-mcp.real-linux-vm.test.ts","device-lab-mcp.windows.test.ts",
    "device-lab-owner-state-validation.test.ts","device-lab-preparation.test.ts","device-lab-process-identity.test.ts",
    "device-lab-public-journey.test.ts","device-lab-real-action-proof.test.ts","device-lab-real-tracing.test.ts","device-lab-result-matrix.test.ts",
    "device-lab-stabilization-inputs.test.ts","device-lab-stabilization-macos.test.ts","device-lab-state-optimization.test.ts",
    "device-lab-tool-contracts.test.ts","device-lab-unknown-input.test.ts","device-lab.real-android-emulator-e2e.test.ts",
    "device-lab.real-capability-coverage.test.ts","device-lab.real-destructive.test.ts","device-lab.real-ios-e2e.test.ts",
    "device-lab.real-macos-vm-e2e.test.ts","device-lab.real-windows-sandbox.test.ts","fake-ios-sdk-node-portability.test.ts",
    "hyper-v-windows-device-lab-adapter.test.ts","hyper-v-windows-guest-boot-type-contracts.ts","hyper-v-windows-lifecycle.test.ts",
    "hyper-v-windows-network-adapter.test.ts","hyper-v-windows-network-lifecycle.test.ts","level3-host-broker-status.test.ts",
    "nested-hyper-v-development.test.ts","nested-hyper-v-source.test.ts","nested-powershell-sources.test.ts","package.test.ts",
    "physical-lease-store.test.ts","shared-mutation-lock.test.ts","test-level-runner.test.ts",
];
const config = () => ts.readConfigFile(join(root,"tsconfig.tests.json"),file => readFileSync(file,"utf8")).config as {exclude: string[]};

it("leaves no test unchecked except the older ones that are named, and takes a repaired one off for good", () => {
    const names = config().exclude.map(name => name.replace(folder,""));
    expect(names.filter(name => !unchecked.includes(name)),"Repair the types of this test instead of excluding it").toEqual([]);
    expect(unchecked.filter(name => !names.includes(name)),"Repaired: take these names off this list too").toEqual([]);
    expect(unchecked.filter(name => !existsSync(join(root,folder,name))),"No such file").toEqual([]);
});

it("checks every other TypeScript file below src/__tests__", () => {
    const {fileNames,errors} = ts.parseJsonConfigFileContent(config(),ts.sys,root);
    expect(errors).toEqual([]);
    const all = readdirSync(join(root,folder),{recursive:true,encoding:"utf8"}).map(name => name.replaceAll("\\","/")).filter(name => /\.[cm]?ts$/.test(name));
    const checked = new Set(fileNames.map(name => relative(join(root,folder),name).replaceAll("\\","/")));
    expect(all.filter(name => !checked.has(name)).sort()).toEqual([...unchecked].sort());
});

/** Whether TypeScript itself finds a comment here that switches its check off. It takes several forms, also behind code and in a block. */
function switchedOff(text: string) {
    if (!/@ts-(?:nocheck|ignore)/.test(text)) return false;
    // The parser keeps them, but its public types do not name them. The test below notices if that changes.
    const {commentDirectives = [],checkJsDirective} = ts.createSourceFile("x.ts",text,ts.ScriptTarget.Latest) as ts.SourceFile
        & {commentDirectives?: {range: ts.TextRange}[]; checkJsDirective?: {enabled: boolean}};
    return checkJsDirective?.enabled === false || commentDirectives.some(({range}) => text.slice(range.pos,range.end).includes("@ts-ignore"));
}
it("lets no test switch its check off", () => {
    const wrong = "const n: string = 5;";
    for (const comment of ["// @ts-ignore","/// @ts-ignore","/* @ts-ignore */","/**\n * @ts-ignore */","f(); // @ts-ignore","// @ts-nocheck"])
        expect(switchedOff(comment + "\n" + wrong),comment).toBe(true);
    for (const other of ["// @ts-expect-error it is refused","const text = '// @ts-ignore';"]) expect(switchedOff(other + "\n" + wrong),other).toBe(false);
    const files = readdirSync(join(root,folder),{recursive:true,encoding:"utf8"}).filter(name => /\.[cm]?ts$/.test(name));
    expect(files.filter(name => switchedOff(readFileSync(join(root,folder,name),"utf8")))).toEqual([]);
});

/** Runs code in a process of its own, prepared like a test file, whose HOME was deleted again. */
function withoutHome(code: string, env: NodeJS.ProcessEnv = {}) {
    const scripts = ["test-temp-root.cjs","test-home-guard.cjs"].flatMap(name => ["--require",join(root,"scripts",name)]);
    const {status,stdout,stderr} = spawnSync(process.execPath,[...scripts,"--input-type=module","-e",`
        import * as fs from "node:fs";
        import { readFile } from "node:fs/promises";
        import { homedir, userInfo } from "node:os";
        import { join } from "node:path";
        delete process.env.HOME;
        const tell = value => process.stdout.write(JSON.stringify(value));
        const refused = action => { try { action(); return false; } catch (error) { return error.code; } };
        ${code}`],{encoding:"utf8",env:{...process.env,...env}});
    expect(status,stderr).toBe(0);
    return JSON.parse(stdout) as unknown;
}
// Every name here is one that nobody has, so nothing real is touched even without the guard.
it.skipIf(process.platform === "win32")("makes a test fail that reads or writes the real home of the user", () => {
    expect(withoutHome(`
        const file = (...names) => join(homedir(),...names,"ccc-test-no-such-entry/x");
        tell([homedir() === userInfo().homedir,
            refused(() => fs.readFileSync(file(".ccc"))),refused(() => fs.existsSync(file(".claude"))),refused(() => fs.writeFileSync(file(".codex"),"")),
            refused(() => fs.renameSync("/nonexistent/x",file(".ssh"))),await readFile(file(".gemini")).catch(error => error.code),
            refused(() => fs.realpathSync.native(file(".ccc"))),refused(() => fs.realpath.native(file(".ccc"),() => {}))]);`))
        .toEqual([true,...Array(7).fill("REAL_HOME")]);
});
it.skipIf(process.platform === "win32")("reports an access that was swallowed, in a test and in the cleanup of the file", () => {
    const own = mkdtempSync("/tmp/ccc-guard-"), secret = join(userInfo().homedir,".ccc/ccc-test-no-such-entry");
    const swallow = `() => { try { fs.readFileSync(${JSON.stringify(secret)}); } catch {} }`;
    const setupFiles = ["test-temp-root.cjs","test-home-guard.cjs"].map(name => join(root,"scripts",name));
    try {
        writeFileSync(join(own,"vitest.config.mjs"),`export default ${JSON.stringify({test:{globals:true,setupFiles}})};`);
        const outcome = (body: string) => {
            writeFileSync(join(own,"probe.test.js"),`import fs from "node:fs";\n${body}`);
            const {status,stdout,stderr} = spawnSync(process.execPath,[join(root,"node_modules/vitest/vitest.mjs"),"run","--root",own],
                {encoding:"utf8",env:{PATH:process.env.PATH,HOME:own}});
            return {status,told:(stdout + stderr).includes("A test used the real home folder")};
        };
        expect(outcome(`it("x",() => {});`)).toEqual({status:0,told:false});
        expect(outcome(`it("x",${swallow});`)).toEqual({status:1,told:true});
        expect(outcome(`afterAll(${swallow}); it("x",() => {});`)).toEqual({status:1,told:true});
    } finally { rmSync(own,{recursive:true,force:true}); }
});
it.skipIf(process.platform === "win32")("leaves the repository, other folders and a home of the test alone", () => {
    expect(withoutHome(`
        const own = fs.mkdtempSync("/tmp/ccc-own-home-");
        fs.mkdirSync(join(own,".ccc"));
        const found = fs.existsSync(join(own,".ccc"));
        fs.rmSync(own,{recursive:true});
        tell([found,fs.existsSync(${JSON.stringify(join(root,"package.json"))}),refused(() => fs.existsSync(join(homedir(),"ccc-test-no-such-entry")))]);`))
        .toEqual([true,true,false]);
});
it.skipIf(process.platform === "win32")("takes variables away that name a place in the real home", () => {
    const code = `tell([process.env.CODEX_HOME ?? "gone",process.env.CCC_TEST_OTHER])`;
    expect(withoutHome(code,{CODEX_HOME:join(userInfo().homedir,".codex/ccc-test-no-such-entry"),CCC_TEST_OTHER:"/tmp/x"})).toEqual(["gone","/tmp/x"]);
});
it.skipIf(process.platform === "win32")("lets a test find and link a program whose folder is in the real home, without touching it", () => {
    const programs = join(userInfo().homedir,".claude/ccc-test-no-such-entry");
    expect(withoutHome(`
        const own = fs.mkdtempSync("/tmp/ccc-own-home-"), link = join(own,"tool");
        fs.symlinkSync(${JSON.stringify(join(programs,"tool"))},link);
        const target = fs.readlinkSync(link);
        fs.rmSync(own,{recursive:true});
        tell([target,process.env.PATH.endsWith(${JSON.stringify(programs + systemFolders)}),refused(() => fs.symlinkSync("/tmp/x",${JSON.stringify(join(programs,"link"))})),
            refused(() => fs.linkSync(${JSON.stringify(join(programs,"tool"))},"/nonexistent/x"))]);`,{PATH:programs + systemFolders}))
        .toEqual([join(programs,"tool"),true,"REAL_HOME","REAL_HOME"]);
});
it.skipIf(process.platform === "win32")("lets code look for a program in a folder of PATH, but not read, change or look below it", () => {
    const programs = join(userInfo().homedir,".claude/ccc-test-no-such-entry"), tool = JSON.stringify(join(programs,"tool"));
    expect(withoutHome(`
        tell([refused(() => fs.accessSync(${tool},fs.constants.X_OK)),fs.existsSync(${tool}),
            refused(() => fs.readFileSync(${tool})),refused(() => fs.writeFileSync(${tool},"")),refused(() => fs.existsSync(${tool} + "/x"))]);`,{PATH:"/usr/bin:/bin:" + programs}))
        .toEqual(["ENOENT",false,"REAL_HOME","REAL_HOME","REAL_HOME"]);
});
