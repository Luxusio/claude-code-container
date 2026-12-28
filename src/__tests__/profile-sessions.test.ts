import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const home = vi.hoisted(() => ({ path: "" }));
vi.mock("os", async original => ({ ...await original<typeof import("os")>(), homedir: () => home.path }));
import { liveSessionsOfProfile } from "../profile-sessions.js";

beforeEach(() => { home.path = mkdtempSync(join(tmpdir(), "ccc-profile-sessions-")); });
afterEach(() => rmSync(home.path, { recursive: true, force: true }));

it("finds the live sessions of one profile in every project", () => {
    expect(liveSessionsOfProfile("work")).toEqual({ sessions: [], kept: [] });
    const locks = join(home.path, ".ccc/run/locks");
    mkdirSync(locks, { recursive: true });
    const claim = (name: string, pid: number) => { writeFileSync(join(locks, name), String(pid)); return name; };
    const live = [claim("api-a1b2c3d4e5f6--p--work--1.lock", process.pid), claim("web-a1b2c3d4e5f7--p--work--2.lock", process.pid)];
    claim("web-a1b2c3d4e5f7--p--work--3.lock", 2 ** 22 + 1);
    claim("web-a1b2c3d4e5f7--4.lock", process.pid);
    claim("web-a1b2c3d4e5f7--p--homework--5.lock", process.pid);
    claim("web-a1b2c3d4e5f7--p--work-2--6.lock", process.pid);
    const { sessions, kept } = liveSessionsOfProfile("work");
    expect([sessions.sort(), kept]).toEqual([live, []]);
});
