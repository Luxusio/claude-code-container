import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { validateProfileName } from "../home/application/profile-catalog.js";
import { nativeFolders } from "../project/adapters/folders.js";
import { inside } from "../server/adapters/session-folders.js";
import { compileNativeRuntimeInvocation, captureNativeRuntimeInvocation } from "../runtime/adapters/container-runtime-invocation.js";
import { NATIVE_RUNTIME_SELECTOR_KEYS, type NativeRuntimeInvocation, type NativeRuntimeSelectors } from "../runtime/ports/container-runtime-invocation.js";
import { sanitizedGitRepositoryEnvironment } from "../workspace/adapters/repository-identity.js";
import { createWorkspaceBranchValidation } from "../workspace/application/workspace-branch-validation.js";
import { nativePlaces } from "../repository/adapters/places.js";
import { sessionApi } from "../server/presentation/api.js";
import { createPageFeature } from "../web/presentation/feature.js";
import { createEvents } from "../server/application/events.js";
import type { FeatureContext } from "../server/presentation/feature.js";
import { usageSummary } from "../../web/app/usage.js";
import { toolName } from "../../web/sessions/parts/state.js";

const dirs: string[] = [];
afterEach(() => {
    vi.unstubAllEnvs();
    for (const d of dirs.splice(0)) rmSync(d,{recursive:true,force:true});
});

describe("Batch 10B cross-cut Windows, validation, and API fixes", () => {
    it("rejects Windows reserved device names and trailing dots in validateProfileName and nativeFolders.named", () => {
        for (const bad of ["con","nul","prn","aux","com0","com1","lpt1","con.foo","work."]) {
            expect(validateProfileName(bad),bad).toBe(false);
        }
        expect(validateProfileName("work")).toBe(true);
        expect(validateProfileName("my.profile")).toBe(true);

        for (const bad of ["CON","NUL","PRN","AUX","COM1","LPT1","con.txt","CON .txt"]) {
            expect(() => nativeFolders.named(bad),bad).toThrow(/cannot be the name of a folder/);
        }
    });

    it("rejects trailing .lock case-insensitively in workspace validation and any .lock segment in repository branchName", () => {
        const validate = createWorkspaceBranchValidation({utf8ByteLength:s => Buffer.byteLength(s,"utf8")});
        for (const bad of ["feature.lock","feature.LOCK","a/feature.Lock"]) {
            expect(() => validate(bad),bad).toThrow(/\.lock/);
        }
        expect(validate("feature/ok-lock")).toBe("feature/ok-lock");
        expect(validate("foo.lock/bar")).toBe("foo.lock/bar");
        for (const bad of ["a/foo.lock/b","feature.LOCK","dir.Lock/sub"]) {
            expect(() => nativePlaces.branchName(bad),bad).toThrow();
        }
    });

    it("strips case-insensitive env vars on Windows in container-runtime-invocation and repository-identity", () => {
        const base = homedir();
        const invocation: NativeRuntimeInvocation = {
            version:1,
            runtime:"docker",
            executable:join(base,process.platform === "win32" ? "docker.exe" : "docker"),
            transport:{kind:"docker",host:"tcp://127.0.0.1:2375",configDirectory:join(base,".docker"),tls:{enabled:false,verify:false,caFile:null,certFile:null,keyFile:null}},
            selectors:Object.fromEntries(NATIVE_RUNTIME_SELECTOR_KEYS.map(k => [k,null])) as NativeRuntimeSelectors,
        };
        const compiled = compileNativeRuntimeInvocation(invocation,["ps"],{
            DOCKER_HOST:"tcp://bad:2375",
            ...(process.platform === "win32" ? {docker_host:"tcp://lower:2375",Docker_Context:"bad"} : {}),
        });
        expect(compiled.env.DOCKER_HOST).toBeUndefined();
        if (process.platform === "win32") {
            expect(compiled.env.docker_host).toBeUndefined();
            expect(compiled.env.Docker_Context).toBeUndefined();
        }

        // captureNativeRuntimeInvocation falls back to homedir() when USERPROFILE is absent on win32 (reaches docker metadata call, not captureFailed).
        if (process.platform === "win32") {
            const fakeBin = mkdtempSync(join(tmpdir(),"ccc-winbin-"));
            dirs.push(fakeBin);
            writeFileSync(join(fakeBin,"docker.exe"),"");
            expect(() => captureNativeRuntimeInvocation("docker",{platform:"win32",env:{PATH:fakeBin,PATHEXT:".EXE"},cwd:fakeBin})).not.toThrow("Unable to capture");
        }

        if (process.platform === "win32") {
            vi.stubEnv("git_dir","C:\\bogus");
            const clean = sanitizedGitRepositoryEnvironment();
            expect(Object.keys(clean).some(k => k.toLowerCase() === "git_dir")).toBe(false);
        }
    });

    it("matches session-folders inside() case-insensitively on Windows", () => {
        if (process.platform === "win32") {
            expect(inside("C:\\Work\\Proj","c:\\work\\proj\\sub")).toBe(true);
            expect(inside("C:\\Work\\Proj","c:\\work\\proj")).toBe(true);
            expect(inside("C:\\Work\\Proj","c:\\work\\proj2")).toBe(false);
        } else {
            expect(inside("/work/proj","/work/proj/sub")).toBe(true);
            expect(inside("/work/proj","/work/proj2")).toBe(false);
        }
    });

    it("enforces 100-char limit on projectRename and publishes settings.changed from pageSettingsApply", async () => {
        const home = mkdtempSync(join(tmpdir(),"ccc-10b-"));
        dirs.push(home);
        vi.stubEnv("HOME",home);
        vi.stubEnv("USERPROFILE",home);
        vi.stubEnv("CCC_HOME",join(home,".ccc"));
        vi.stubEnv("CCC_TEST_HOME",home);

        const events = createEvents(Date.now,vi.fn());
        const published: {type: string}[] = [];
        events.subscribe(e => { published.push(e); });
        const pageFeature = createPageFeature()({sessions:{list:async () => ({sessions:[]})},services:{},events} as unknown as FeatureContext);
        const api = sessionApi({
            projects:{rename:vi.fn(),look:async () => undefined,list:() => []},
            sessions:{list:async () => ({sessions:[]})},
            events,
            features:[pageFeature],
            changed:async () => undefined,
        } as unknown as Parameters<typeof sessionApi>[0]);

        const tooLong = await api({action:"projectRename",project:"11111111-1111-4111-8111-111111111111",name:"a".repeat(101)});
        expect(tooLong.status).toBe(400);

        const before = await api({action:"pageSettings"});
        expect(before.status).toBe(200);
        const current = before.body as Record<string,unknown>;
        const applied = await api({action:"pageSettingsApply",expected:current,candidate:{...current,defaultTool:"codex"}});
        expect(applied.status).toBe(200);
        expect(published.some(e => e.type === "settings.changed")).toBe(true);
    });

    it("uses own-property lookup in toolName and hides raw plugin runtime IDs in usageSummary", () => {
        expect(toolName("constructor")).toBe("constructor");
        expect(toolName("acme/custom-tool")).toBe("acme/custom-tool");
        expect(toolName("claude")).toBe("Claude");
        expect(usageSummary({
            runtime:"acme/custom-tool",
            at:Date.now(),
            warningPercent:20,
            account:"me",
            accounts:[{profile:"me",state:"ready",windows:[{label:"5시간",remaining:50}]}],
        })).toBe("플러그인 · me · 5시간 50% 남음");
    });

    it("handles CRLF packed-refs and mixed-case forward-slash worktree paths in insteadOfGit", async () => {
        const home = mkdtempSync(join(tmpdir(),"ccc-gitp-"));
        dirs.push(home);
        const repo = join(home,"repo"), gitDir = join(repo,".git");
        const wtLocalDir = join(gitDir,"worktrees","w1"), wtAwayDir = join(gitDir,"worktrees","w2");
        const wtPath = join(home,"wt-1");
        mkdirSync(wtLocalDir,{recursive:true});
        mkdirSync(wtAwayDir,{recursive:true});
        mkdirSync(wtPath,{recursive:true});
        writeFileSync(join(gitDir,"HEAD"),"ref: refs/heads/main\r\n");
        writeFileSync(join(gitDir,"packed-refs"),"1".repeat(40) + " refs/heads/main\r\n");
        writeFileSync(join(wtLocalDir,"HEAD"),"2".repeat(40) + "\r\n");
        writeFileSync(join(wtLocalDir,"gitdir"),join(wtPath,".git").replaceAll("\\","/") + "\r\n");
        writeFileSync(join(wtAwayDir,"HEAD"),"3".repeat(40) + "\r\n");
        writeFileSync(join(wtAwayDir,"gitdir"),"\\\\remote-host\\share\\away\\.git\r\n");
        const { insteadOfGit } = await import("../process/adapters/git-places.js");
        if (process.platform === "win32") {
            const listed = insteadOfGit(repo,{},["worktree","list","--porcelain"]);
            expect(listed?.list).toBeDefined();
            expect(listed!.list).toContain("HEAD " + "1".repeat(40) + "\n");
            expect(listed!.list).not.toContain("\r");
            // Mixed-case & backslash arg matches forward-slash registered local worktree and allows Git to run.
            expect(insteadOfGit(repo,{},["worktree","remove",wtPath.toUpperCase()])).toBeUndefined();
        } else {
            expect(insteadOfGit(repo,{},["worktree","list"])).toBeUndefined();
        }
    });

    it("guards pressing() and whenMoved() against detached elements", async () => {
        const winListeners = new Map<string,Set<EventListenerOrEventListenerObject>>();
        const docListeners = new Map<string,Set<EventListenerOrEventListenerObject>>();
        const add = (map: Map<string,Set<EventListenerOrEventListenerObject>>) => (type: string, fn: EventListenerOrEventListenerObject, opts?: AddEventListenerOptions | boolean) => {
            if (!map.has(type)) map.set(type,new Set());
            map.get(type)!.add(fn);
            const sig = typeof opts === "object" ? opts?.signal : undefined;
            sig?.addEventListener("abort",() => { map.get(type)?.delete(fn); });
        };
        const fire = (map: Map<string,Set<EventListenerOrEventListenerObject>>, type: string, event: unknown) => {
            for (const fn of [...(map.get(type) ?? [])]) {
                if (typeof fn === "function") fn(event as Event); else fn.handleEvent(event as Event);
            }
        };
        const prevWin = globalThis.window, prevDoc = globalThis.document, prevAdd = globalThis.addEventListener;
        const winAdd = add(winListeners), docAdd = add(docListeners);
        try {
            Object.defineProperty(globalThis,"window",{value:{addEventListener:winAdd},configurable:true});
            Object.defineProperty(globalThis,"addEventListener",{value:winAdd,configurable:true});
            Object.defineProperty(globalThis,"document",{value:{addEventListener:docAdd},configurable:true});
            const { pressing } = await import("../../web/ui/organisms/late.js");
            const { whenMoved } = await import("../../web/ui/molecules/float.js");

            // 1) pressing() does not call ended() after box is detached.
            const boxListeners = new Map<string,Set<EventListenerOrEventListenerObject>>();
            const box = {isConnected:true,addEventListener:add(boxListeners)} as unknown as HTMLElement;
            const ended = vi.fn();
            const isPressed = pressing(box,ended);
            fire(boxListeners,"pointerdown",{button:0});
            expect(isPressed()).toBe(true);
            (box as unknown as {isConnected: boolean}).isConnected = false;
            fire(winListeners,"pointerup",{pointerType:"mouse"});
            await new Promise(r => setTimeout(r,20));
            expect(isPressed()).toBe(false);
            expect(ended).not.toHaveBeenCalled();

            // 2) whenMoved() aborts its own listeners and skips close() when opener is detached.
            const opener = {isConnected:false} as unknown as Element;
            const close = vi.fn();
            whenMoved(opener,close);
            expect(winListeners.get("resize")?.size ?? 0).toBe(1);
            fire(winListeners,"resize",{});
            expect(close).not.toHaveBeenCalled();
            expect(winListeners.get("resize")?.size ?? 0).toBe(0);
            expect(docListeners.get("scroll")?.size ?? 0).toBe(0);
        } finally {
            Object.defineProperty(globalThis,"window",{value:prevWin,configurable:true});
            Object.defineProperty(globalThis,"addEventListener",{value:prevAdd,configurable:true});
            Object.defineProperty(globalThis,"document",{value:prevDoc,configurable:true});
        }
    });
});
