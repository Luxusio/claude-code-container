import { mkdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { keepOwnFolders } from "../container/adapters/own-folders.js";
import { temporaryHome } from "./helpers/terminal-owner.js";

let home: string;
beforeEach(() => { home = temporaryHome(); });
afterEach(() => { rmSync(home, { recursive: true, force: true }); });

it("makes a folder that is gone before the engine does, for the user alone, and leaves the others", () => {
    const ssh = join(home, ".ssh"), git = join(home, ".config", "git");
    mkdirSync(ssh, { mode: 0o755 });
    writeFileSync(join(ssh, "config"), "Host *");
    keepOwnFolders([ssh, git]);
    expect(statSync(git).isDirectory()).toBe(true);
    if (process.platform !== "win32") expect([statSync(git).mode & 0o777, statSync(ssh).mode & 0o777]).toEqual([0o700, 0o755]);
    expect(statSync(join(ssh, "config")).size).toBe(6);
});
