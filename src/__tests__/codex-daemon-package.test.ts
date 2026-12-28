import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CODEX_DAEMON_PACKAGE_BOOTSTRAP, prepareCodexDaemonPackage } from "../codex/adapters/codex-daemon-package.js";
import type { BoundNativeSpawnSync } from "../container-runtime.js";
import { temporaryHome } from "./helpers/terminal-owner.js";

let home: string, root: string;
beforeEach(() => { home = temporaryHome(); root = join(home,".codex/packages/app-server-daemon"); });
afterEach(() => { vi.restoreAllMocks(); rmSync(home,{recursive:true,force:true}); });

/** An installed Codex, and mise that finds it. */
function installed() {
    const put = (path: string, text: string) => { const file = join(home,path); mkdirSync(join(file,".."),{recursive:true}); writeFileSync(file,text,{mode:0o755}); };
    const native = "node/lib/codex/node_modules/@openai/codex-linux-" + (process.arch === "arm64" ? "arm64" : "x64") + "/vendor/linux/";
    put("node/lib/codex/package.json",'{"name":"@openai/codex"}');
    put("node/lib/codex/bin/codex.js","");
    put(native + "codex-package.json",'{"entrypoint":"bin/codex","target":"linux","variant":"codex","version":"1.2.3"}');
    put(native + "bin/codex","#!/bin/sh\necho codex-cli 1.2.3\n");
    mkdirSync(join(home,"node/bin"));
    symlinkSync("../lib/codex/bin/codex.js",join(home,"node/bin/codex"));
    put(".local/bin/mise",`#!/bin/sh\ncase "$*" in *--help*) echo "Usage: codex app-server daemon start";; *) echo "${home}/node/bin/node";; esac\n`);
}
const run = () => spawnSync("python3",["-I","-"],{input:CODEX_DAEMON_PACKAGE_BOOTSTRAP.replaceAll("/home/ccc",home),encoding:"utf8"});

it.skipIf(process.platform !== "linux")("clears copies that were cut off, and replaces a choice whose package is gone", () => {
    installed();
    mkdirSync(join(root,".ccc-package-cut/bin"),{recursive:true});
    symlinkSync("ccc-cli-1.0.0",join(root,"current"));
    const {status,stderr} = run();
    expect([status,stderr]).toEqual([0,""]);
    expect(readdirSync(root).sort()).toEqual([".ccc-package.lock","ccc-cli-1.2.3","current"]);
    expect(readFileSync(join(root,"current/bin/codex"),"utf8")).toContain("1.2.3");
});

it.skipIf(process.platform !== "linux")("leaves a choice alone that CCC did not make", () => {
    installed();
    mkdirSync(root,{recursive:true});
    symlinkSync("mine",join(root,"current"));
    expect(run().status).toBe(1);
    expect([readlinkSync(join(root,"current")),existsSync(join(root,"ccc-cli-1.2.3"))]).toEqual(["mine",false]);
});

it("only tells that the background server could not be prepared, because Codex runs without it", () => {
    const warn = vi.spyOn(console,"error").mockImplementation(() => {});
    prepareCodexDaemonPackage("docker","box",(() => ({status:1,stderr:"Traceback\nRuntimeError: Installed Codex package layout is ambiguous\n"})) as unknown as BoundNativeSpawnSync);
    prepareCodexDaemonPackage("docker","box",(() => ({status:124,stderr:""})) as unknown as BoundNativeSpawnSync);
    expect(warn.mock.calls.flat()).toEqual([expect.stringContaining("(RuntimeError: Installed Codex package layout is ambiguous)"),expect.stringContaining("longer than 90 seconds")]);
});
