import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { readMacLogin, stageMacLogin } from "../credentials/adapters/mac-login.js";
import type { BoundNativeRuntimeRunner } from "../container-runtime.js";

const native = vi.hoisted(() => ({
    spawn: vi.fn(), read: vi.fn(), lock: vi.fn((_file, fn) => fn()),
}));
vi.mock("node:child_process", () => ({ spawnSync: native.spawn }));
vi.mock("node:fs", () => ({ readFileSync: native.read, mkdirSync: vi.fn(), existsSync: () => true }));
vi.mock("@ccc/device-lab/device-lab-shared-state.js", () => ({ withSharedMutationLock: native.lock }));
vi.mock("../home-layout.js", () => ({ runDir: () => "/fake" }));

const platform = process.platform;
let account: string;
let access: string;
let expiry: number;
const runner = { spawnSync: vi.fn(() => ({ status: 0 })) } as unknown as BoundNativeRuntimeRunner;

beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    Object.defineProperty(process, "platform", { value: "darwin" });
    account = "alice";
    access = "initial";
    expiry = Date.now() + 3600_000;
    native.read.mockImplementation(file => {
        if (file.endsWith(".claude.json")) return JSON.stringify({ oauthAccount: { accountUuid: account, organizationUuid: "org" } });
        const jwt = "x." + Buffer.from(JSON.stringify({
            "https://api.openai.com/auth": { chatgpt_account_id: account, chatgpt_user_id: account },
            exp: Math.floor(expiry / 1000), iat: Math.floor(expiry / 1000) - 3600,
        })).toString("base64url") + "." + access;
        return JSON.stringify({ tokens: { account_id: account, access_token: jwt, id_token: jwt, refresh_token: "never-copy" } });
    });
    native.spawn.mockImplementation((file, args) => {
        if (file === "/usr/bin/security" && args.includes("antigravity-unified")) {
            const data = JSON.stringify({ id_token_email: account, token: {
                access_token: access, expiry: new Date(expiry).toISOString(), refresh_token: "never-copy",
            } });
            return { status: 0, stdout: "go-keyring-base64:" + Buffer.from(data).toString("base64") };
        }
        if (file === "/usr/bin/security") return { status: 0, stdout: JSON.stringify({ claudeAiOauth: {
            accessToken: access, refreshToken: "never-copy", expiresAt: expiry,
        } }) };
        access = "renewed";
        expiry = Date.now() + 3600_000;
        return { status: 0 };
    });
});

afterEach(() => {
    Object.defineProperty(process, "platform", { value: platform });
    vi.useRealTimers();
    vi.restoreAllMocks();
});

for (const tool of ["claude", "codex", "agy"] as const) {
    it(tool + " stages access only via stdin, rotates and refuses account changes", () => {
        const login = readMacLogin(tool)!;
        const session = stageMacLogin(tool, login.identity, "pinned", runner);
        const calls = vi.mocked(runner.spawnSync).mock.calls;
        expect(calls[0][0].slice(0, 3)).toEqual(["exec", "-i", "pinned"]);
        expect(JSON.stringify([session.environment, calls[0][0]])).not.toContain("initial");
        expect(calls[0][1]?.input).toContain("initial");
        if (tool === "agy") {
            expect(calls[0][0].join(" ")).toContain("conversations brain media_cas");
            vi.spyOn(console, "error").mockImplementation(() => {});
        }
        expiry = Date.now() + (tool === "agy" ? 380000 : 120000);
        vi.advanceTimersByTime(60000);
        expect(calls[1][1]?.input).toContain("renewed");
        expect(native.lock).toHaveBeenCalledOnce();
        expect(JSON.stringify(calls)).not.toContain("never-copy");
        const [, args, opts] = native.spawn.mock.calls.find(([file]) => file.endsWith("/" + tool))!;
        if (tool === "codex") {
            expect(opts.input).toContain('"refreshToken":false');
        } else if (tool === "agy") expect(args).toEqual(["--no-server", "usage", "--json"]);
        else expect(args).toEqual(["auth", "status"]);
        account = "bob";
        vi.spyOn(console, "error").mockImplementation(() => {});
        vi.advanceTimersByTime(60000);
        expect(calls).toHaveLength(2);
        session.dispose();
        expect(calls[2][0]).toContain(session.environment[0][1]);
        vi.advanceTimersByTime(60000);
        expect(calls).toHaveLength(3);
    });
}

it("redacts runner errors and cleans up after a failed stage", () => {
    const login = readMacLogin("claude")!;
    vi.mocked(runner.spawnSync).mockImplementationOnce(() => { throw new Error(login.payload); });
    expect(() => stageMacLogin("claude", login.identity, "id", runner)).toThrow(/^Could not stage macOS login/);
    expect(runner.spawnSync).toHaveBeenCalledTimes(2);
});

it("fails closed if native credential parsing fails", () => {
    native.read.mockReturnValue("not JSON");
    expect(readMacLogin("codex")).toBeUndefined();
    expect(readMacLogin("claude")).toBeUndefined();
});


it("does not send a near-expiry token when native Antigravity renewal fails", () => {
    expiry = Date.now() + 299_000;
    native.spawn.mockImplementation(file => file === "/usr/bin/security"
        ? { status: 0, stdout: JSON.stringify({ id_token_email: account, token: {
            access_token: access, expiry: new Date(expiry).toISOString(),
        } }) }
        : { status: 1 });
    expect(readMacLogin("agy")).toBeUndefined();
    expect(native.lock).toHaveBeenCalledOnce();
    expect(runner.spawnSync).not.toHaveBeenCalled();
});
