import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { realPath, typedPlace } from "../real-path.js";
import { nativeFolders } from "../project/adapters/folders.js";
import { browseFolders } from "../project/adapters/browse.js";
import { environment } from "../plugin/adapters/process.js";
import { createNativeHostCredentialRefreshPorts } from "../credentials/adapters/host-refresh.js";
import { encodeSessionClaim } from "../session/domain/session-claims.js";
import { sessionLockLiveness } from "../session-lock-liveness.js";
import { readStableProcessStart } from "@ccc/device-lab/device-lab-process-identity.js";
import { below, typedFolder } from "../../web/app/folders.js";
import { markdown } from "../../web/assistant/markdown.js";
import { inPage, standInPage } from "./helpers/page-elements.js";

const windows = process.platform === "win32";

describe("lists of an agent", () => {
    beforeEach(standInPage);
    afterEach(() => { vi.unstubAllGlobals(); });
    it("keep the numbers that the agent gave, with the points below them in lists of their own", () => {
        const [list,...others] = markdown("1. 백업\n   - 어제 것까지\n   - 압축해서\n2. 삭제\n   더 있음\n5. 재시작").map(inPage) as unknown as {children: {value?: number; textContent: string; children: {children: unknown[]}[]}[]}[];
        expect(others).toEqual([]);
        expect(list.children.map(c => c.value)).toEqual([1,2,5]);
        expect(list.children[0].children.at(-1)!.children).toHaveLength(2);
        expect(list.children[1].textContent).toBe("삭제 더 있음");
    });
    it("end where a list of the other kind begins", () => {
        expect(markdown("- a\n- b\n1. c\n\n2. d")).toHaveLength(3);
    });
});

it("reads the folders that people type on Windows", () => {
    const home = "C:\\Users\\kim";
    expect(typedFolder("d:",home)).toEqual({path:"D:\\"});
    expect(typedFolder("\"C:\\Users\\kim\\내 문서\"",home)).toEqual({path:"C:\\Users\\kim\\내 문서"});
    expect(typedFolder("바탕 화면",home)).toEqual({blocked:expect.stringContaining("D:\\")});
    expect(below("\\","D:\\")).toBe("D:\\");
});

it.runIf(windows)("shows the drives above a drive", async () => {
    const top = await browseFolders([],"C:\\");
    expect(top.parent).toBe("\\");
    expect(await browseFolders([],top.parent)).toMatchObject({path:"\\",entries:expect.arrayContaining([{name:"C:\\",repository:false}])});
});

it("names the search path of plugins the same everywhere", () => {
    expect(Object.keys(environment()).filter(key => key.toUpperCase() === "PATH")).toEqual(["PATH"]);
});

it.runIf(windows)("a claim for another process is taken for that process", () => {
    const start = readStableProcessStart(process.pid);
    expect(start).toMatch(/^windows:\d{4}-/);
    expect(sessionLockLiveness(encodeSessionClaim(process.pid,start))).toBe("active");
    expect(sessionLockLiveness(encodeSessionClaim(process.pid,"windows:2020-01-01T00:00:00.0000000Z"))).toBe("stale");
});

it.runIf(windows)("hands the ends of lines of this computer to Git in a container", () => {
    let copied = "";
    const ports = createNativeHostCredentialRefreshPorts(() => "docker",((args: readonly string[]) => { copied = readFileSync(args[1],"utf8"); return {status:0}; }) as never);
    const system = execFileSync("git",["config","--system","--list"],{encoding:"utf8"}).split("\n").find(l => l.startsWith("core.autocrlf="))?.split("=")[1];
    if (!system) return;
    expect(ports.hostGitConfigExists()).toBe(true);
    expect(ports.stageHostGitConfig("box").status).toBe(0);
    const directory = mkdtempSync(join(tmpdir(),"ccc-t-"));
    try {
        writeFileSync(join(directory,"config"),copied);
        expect(execFileSync("git",["config","--file",join(directory,"config"),"core.autocrlf"],{encoding:"utf8"}).trim()).toBe(system);
    } finally { rmSync(directory,{recursive:true,force:true}); }
});

it.runIf(windows)("gives a folder one spelling, however it was typed", () => {
    const folder = realPath(mkdtempSync(join(tmpdir(),"ccc-Spelled-")));
    try {
        for (const typed of [folder.toLowerCase(),folder.toUpperCase(),folder[0].toLowerCase() + folder.slice(1),folder.replaceAll("\\","/")]) {
            expect(realPath(typed),typed).toBe(folder);
            expect(typedPlace(typed),typed).toBe(folder);
            expect(nativeFolders.canonical(typed).path,typed).toBe(folder);
        }
        // Saved by an earlier version, and still the same folder.
        expect(nativeFolders.observe(folder.toLowerCase())).toEqual(nativeFolders.observe(folder));
    } finally { rmSync(folder,{recursive:true,force:true}); }
});
