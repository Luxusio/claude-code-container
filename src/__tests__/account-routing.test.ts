import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { reserveAccount } from "../credentials/adapters/account-routing.js";
import { cccHome, runDir } from "../home-layout.js";

let home: string;
beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "ccc-routing-"));
    vi.stubEnv("HOME", home);
    expect(cccHome()).toBe(join(home, ".ccc"));
});
afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
});

const unavailable = async () => undefined;
const mac = async () => ({ identity: createHash("sha256").update("A:user").digest("hex"), expiresAt: Date.now() + 60000 });
function codex(name: string, account: string, exp = Date.now() / 1000 + 600, refresh?: string) {
    const dir = join(cccHome(), "profiles", name, "codex");
    mkdirSync(dir, { recursive: true });
    const claims = { exp, "https://api.openai.com/auth": { chatgpt_account_id: account, chatgpt_user_id: "user" } };
    const token = "fake." + Buffer.from(JSON.stringify(claims)).toString("base64url") + ".fixture";
    writeFileSync(join(dir, "auth.json"), JSON.stringify({ tokens: { account_id: account, access_token: token, id_token: token, refresh_token: refresh } }));
}

describe("CLI account routing", () => {
    it("balances reservations, shares counts across aliases, and releases once", async () => {
        codex("default", "A");
        codex("work", "B");
        const reserve = () => reserveAccount("codex", "mac, default,work,mac", mac);
        const a = await reserve(), b = await reserve(), c = await reserve();
        expect([a.name, b.name, c.name]).toEqual(["mac", "work", "mac"]);
        expect(a.macIdentity).toBe((await mac()).identity);
        b.dispose(); b.dispose();
        const d = await reserve();
        expect(d.name).toBe("work");
        for (const lease of [a, c, d]) lease.dispose();
        expect(readdirSync(join(runDir(), "accounts-codex"))).toEqual([]);
    });
    it("ignores bad login material and considers native refresh eligibility", async () => {
        codex("expired", "A", 1);
        codex("ok", "A", 1, "refresh");
        const selected = await reserveAccount("codex", "missing,expired,mac,ok", async () => { throw new Error("sensitive"); });
        expect(selected.name).toBe("ok");
        selected.dispose();
        codex("expired", "B", 1);
        await expect(reserveAccount("codex", "expired,mac", async () => ({ ...await mac(), expiresAt: 1 }))).rejects.toThrow("No eligible");
    });
    it("rejects invalid pools before reading any accounts", async () => {
        const reader = vi.fn(mac);
        for (const value of ["mac,", "mac,../bad", "mac,UPPER", ""]) {
            await expect(reserveAccount("codex", value, reader)).rejects.toThrow("Invalid CCC");
        }
        expect(reader).not.toHaveBeenCalled();
    });
    it("rejects symlinked credentials and scrubs corrupt parser errors", async () => {
        codex("fixture", "A");
        symlinkSync("fixture", join(cccHome(), "profiles", "linked"));
        await expect(reserveAccount("codex", "linked", unavailable)).rejects.toThrow("No eligible");
        writeFileSync(join(cccHome(), "profiles", "fixture", "codex", "auth.json"), "sensitive");
        await expect(reserveAccount("codex", "linked,fixture", unavailable)).rejects.toThrow("No eligible");
    });
    it("reclaims only dead PID reservations", async () => {
        const first = await reserveAccount("codex", "mac", mac);
        const dir = join(runDir(), "accounts-codex");
        const lease = readdirSync(dir)[0];
        const stale = lease.replace(/^\d+/, "2147483647");
        writeFileSync(join(dir, stale), "");
        writeFileSync(join(dir, "other"), "");
        const next = await reserveAccount("codex", "mac", mac);
        next.dispose();
        expect(readdirSync(dir).sort()).toEqual([lease, "other"].sort());
        first.dispose();
    });
});
