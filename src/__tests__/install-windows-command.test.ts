import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { spawn, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { windowsCommand } from "../../scripts/install/domain.mjs";
import { windowsEntryContent } from "../../scripts/install.js";
import { currentEntry } from "../system/adapters/installation.js";

const windows = process.platform === "win32";
let base: string, source: string, folder: string;
/** The answer about running programs. Without it the real PowerShell is asked. */
let users: string[] | "unknown" | undefined;
const releases = () => existsSync(join(folder, "releases")) ? readdirSync(join(folder, "releases")).sort() : [];
const current = () => fileURLToPath(JSON.parse(/^const entry = (".*");$/m.exec(readFileSync(join(folder, "ccc.mjs"), "utf8"))![1]) as string);

/** The real installer in a small CCC. Only the build, PATH and the container engine are stand-ins. */
function install(version: string, ...args: string[]) {
    if (!args.includes("--uninstall")) {
        mkdirSync(join(source, "dist"), { recursive: true });
        writeFileSync(join(source, "package.json"), JSON.stringify({ type: "module", version }));
        writeFileSync(join(source, "dist/part.js"), `export const version = ${JSON.stringify(version)};`);
        // One that waits loads its other half only later, as CCC does.
        writeFileSync(join(source, "dist/index.js"), `if (process.argv[2] === "wait") { console.log("waiting"); await new Promise(done => process.stdin.once("data", done)); }\nconsole.log((await import("./part.js")).version, ...process.argv.slice(2));\nprocess.exit(0);\n`);
    }
    const answer = users === "unknown" ? "nothing" : users && Buffer.from(JSON.stringify(users)).toString("base64");
    const child = `import * as real from "node:child_process";
        export const execSync = () => undefined;
        export const execFileSync = (file, args, options) => {
            const script = args.at(-1);
            if (script.includes(".GetValue(")) return Buffer.from("C:\\\\Tools").toString("base64");
            if (script.includes("SetValue(")) return "";
            return ${answer === undefined ? "real.execFileSync(file, args, options)" : JSON.stringify(answer)};
        };
        export const spawnSync = (file, args) => {
            if (args[0] === "build") console.log("BUILD");
            return { status:0, stdout:args[0] === "inspect" ? "another\\n" : "" };
        };`;
    const loader = join(base, "loader.mjs"), system = join(base, "system.mjs");
    writeFileSync(system, 'if (process.platform !== "win32") Object.defineProperty(process, "platform", { value:"win32" });');
    writeFileSync(loader, `import { registerHooks } from "node:module";
        registerHooks({ resolve:(name, context, next) => name === "child_process" && context.parentURL?.endsWith("/scripts/install.js")
            ? { url:${JSON.stringify("data:text/javascript;base64," + Buffer.from(child).toString("base64"))}, shortCircuit:true } : next(name, context) });`);
    const result = spawnSync(process.execPath, ["--import", pathToFileURL(system).href, "--import", pathToFileURL(loader).href, join(source, "scripts/install.js"), ...args],
        { encoding: "utf8", timeout: 120_000, env: { ...process.env, LOCALAPPDATA: join(base, "Local"), CCC_RUNTIME: "docker", GITHUB_TOKEN: "" } });
    expect(result.status, result.stdout + result.stderr).toBe(0);
    return result.stdout;
}
const ccc = (...args: string[]) => spawnSync(process.execPath, [join(folder, "ccc.mjs"), ...args], { encoding: "utf8" }).stdout.trim();

/** A program that the user started with the command and has not ended yet. */
function run() {
    const child = spawn(`"${join(folder, "ccc.cmd")}" wait`, { shell: true, stdio: ["pipe", "pipe", "inherit"], windowsHide: true });
    let out = "";
    child.stdout!.on("data", data => { out += String(data); });
    const ended = new Promise<string>(done => { child.once("exit", () => done(out)); });
    return { child, ended, waits: async () => { while (!out.includes("waiting")) await delay(50); } };
}

beforeEach(() => {
    base = realpathSync(mkdtempSync(join(tmpdir(), "ccc 명령 100% ")));
    source = join(base, "source");
    folder = join(base, "Local", "Programs", "ccc");
    users = [];
    mkdirSync(join(source, "scripts"), { recursive: true });
    cpSync(resolve("scripts/install.js"), join(source, "scripts/install.js"));
    cpSync(resolve("scripts/install"), join(source, "scripts/install"), { recursive: true });
    cpSync(resolve("packages/device-lab/providers"), join(source, "packages/device-lab/providers"), { recursive: true });
    if (!windows) writeFileSync(join(source, "packages/device-lab/providers/state/windows-system-powershell.mjs"), `export * from ${JSON.stringify(pathToFileURL(resolve("packages/device-lab/providers/state/windows-system-powershell.mjs")).href)}; export const canonicalWindowsPowerShellPath = () => "powershell"; export const hiddenWindowsPowerShellArgs = args => args;`);
    for (const file of ["Dockerfile", "Containerfile", "Dockerfile.distribution", "package-lock.json", "tsconfig.json"]) writeFileSync(join(source, file), "{}");
    for (const place of ["src", "device-lab-mcp", "scripts/clipboard-shims"]) mkdirSync(join(source, place), { recursive: true });
    for (const name of ["xclip", "xsel", "wl-paste", "wl-copy", "pbpaste"]) writeFileSync(join(source, "scripts/clipboard-shims", name), "");
});
afterEach(() => { rmSync(base, { recursive: true, force: true, maxRetries: 10 }); });

describe("the ccc command on Windows", () => {
    it("runs from a complete folder of its own, whatever happens to the source", () => {
        expect(install("1.0.0", "--skip-image")).toContain("CLI installed.");
        expect(releases()).toEqual([expect.stringMatching(/^release-1\.0\.0-1-\d{14}-held$/)]);
        expect(current()).toBe(join(folder, "releases", releases()[0], "dist", "index.js"));
        expect(readFileSync(join(folder, "ccc.cmd"), "utf8")).toBe(windowsCommand);
        rmSync(join(source, "dist"), { recursive: true });
        expect(ccc("a b")).toBe("1.0.0 a b");
        expect(readdirSync(folder).filter(name => name.endsWith(".part"))).toEqual([]);
    });

    it("removes the version before only if nobody uses it", () => {
        install("1.0.0", "--skip-image");
        const [first] = releases();
        users = "unknown";
        install("1.1.0", "--skip-image");
        expect(ccc()).toBe("1.1.0");
        expect(releases()).toHaveLength(2);
        users = [`node C:\\x\\releases\\${first}\\dist\\terminal\\owner-process.js`];
        install("1.3.0", "--skip-image");
        expect(releases()).toEqual([first, expect.stringContaining("1.3.0")]);
        users = [];
        expect(install("", "--uninstall")).toContain("Removed:");
        expect(readdirSync(folder)).toEqual([]);
    });

    it("keeps the version that runs after an installation was cut off before the change to its own", () => {
        install("1.0.0", "--skip-image");
        const [first] = releases(), command = readFileSync(join(folder, "ccc.mjs"));
        install("1.1.0", "--skip-image");
        // As if this one had ended before its last step, with its half written file.
        mkdirSync(join(folder, "releases", first, "dist"), { recursive: true });
        writeFileSync(join(folder, "ccc.mjs"), command);
        writeFileSync(join(folder, "ccc.mjs.123.part"), "const");
        users = [`node C:\\x\\releases\\${first}\\dist\\index.js`];
        install("1.2.0", "--skip-image");
        expect(releases()).toEqual([first, expect.stringContaining("1.2.0")]);
        expect(readdirSync(folder)).not.toContain("ccc.mjs.123.part");
    });

    it("clears the earlier form of the command once it has ended", () => {
        mkdirSync(join(folder, "releases", "release-abc"), { recursive: true });
        for (const name of ["launcher.cjs", "current.json", "ccc.cmd"]) writeFileSync(join(folder, name), "earlier");
        users = ['node "C:\\x\\launcher.cjs"'];
        install("1.0.0", "--skip-image");
        expect(ccc()).toBe("1.0.0");
        expect(releases()).toContain("release-abc");
        expect(existsSync(join(folder, "launcher.cjs"))).toBe(true);
        users = [];
        install("1.1.0", "--skip-image");
        expect(releases()).toEqual([expect.stringContaining("1.1.0")]);
        expect(readdirSync(folder).sort()).toEqual(["ccc.cmd", "ccc.mjs", "releases"]);
    });

    it("clears what an uninstallation left that was cut off, and says what to do meanwhile", () => {
        install("1.0.0", "--skip-image");
        rmSync(join(folder, "ccc.cmd"));
        rmSync(join(folder, "releases"), { recursive: true });
        const tried = spawnSync(process.execPath, [join(folder, "ccc.mjs")], { encoding: "utf8" });
        expect(tried.status).toBe(1);
        expect(tried.stderr).toMatch(/^CCC cannot start: this file of it is missing: .*index\.js\nIf CCC is being installed .* Otherwise install CCC again\.\n$/);
        expect(install("", "--uninstall")).toContain("Removed:");
        expect(readdirSync(folder)).toEqual([]);
        install("1.0.0", "--skip-image");
        rmSync(join(folder, "releases"), { recursive: true });
        install("1.1.0", "--skip-image");
        expect(ccc()).toBe("1.1.0");
    });

    /** Makes the installed version one of claude/cause-third: neither its name nor its entry knows of holding. */
    function earlierRelease() {
        const [name] = releases(), earlier = name.replace(/-held$/, ""), entry = pathToFileURL(join(folder, "releases", earlier, "dist", "index.js")).href;
        renameSync(join(folder, "releases", name), join(folder, "releases", earlier));
        writeFileSync(join(folder, "ccc.mjs"), `import { fileURLToPath } from "node:url";\nconst entry = ${JSON.stringify(entry)};\nprocess.argv[1] = fileURLToPath(entry);\nawait import(entry);\n`);
        expect(ccc()).toBe("1.0.0");
        return earlier;
    }
    it("keeps a version whose programs do not hold it as long as any program of the command runs", () => {
        install("1.0.0", "--skip-image");
        const earlier = earlierRelease();
        users = ['"C:\\node.exe" "C:\\x\\ccc.mjs" claude'];
        install("1.1.0", "--skip-image");
        install("1.2.0", "--skip-image");
        expect(releases()).toEqual([earlier, expect.stringContaining("1.2.0")]);
        users = [];
        install("1.3.0", "--skip-image");
        expect(releases()).toEqual([expect.stringContaining("1.3.0")]);
    });

    it.skipIf(windows)("holds the version that runs open until it ends", async () => {
        install("1.0.0", "--skip-image");
        const child = spawn(process.execPath, [join(folder, "ccc.mjs"), "wait"], { stdio: ["pipe", "pipe", "inherit"] }), entry = realpathSync(current());
        await new Promise(done => child.stdout.once("data", done));
        // Linux shows what is open. That Windows then keeps the folder is tried there below.
        if (process.platform === "linux") expect(readdirSync(`/proc/${child.pid}/fd`).map(fd => { try { return realpathSync(`/proc/${child.pid}/fd/${fd}`); } catch { return ""; } })).toContain(entry);
        child.stdin.end("\n");
        await new Promise(done => child.once("exit", done));
    });

    it("makes a new container image in place of another one only if asked", () => {
        const said = install("1.0.0");
        expect(said).not.toContain("BUILD");
        expect(said).toContain("npm run install:global -- --image");
        expect(install("1.0.0", "--image")).toContain("BUILD");
    });

    it.runIf(windows).each(["the real programs", "no program at all"])("keeps a running program whole while two newer versions are installed and Windows tells of %s", async told => {
        // Without a word about it, only the open file keeps the version that runs.
        users = told === "the real programs" ? undefined : [];
        install("1.0.0", "--skip-image");
        const [first] = releases();
        const old = run();
        await old.waits();
        install("1.1.0", "--skip-image");
        install("1.2.0", "--skip-image");
        expect(releases()).toContain(first);
        expect(ccc()).toBe("1.2.0");
        old.child.stdin!.end("\n");
        expect((await old.ended).split(/\r?\n/)).toEqual(["waiting", "1.0.0 wait", ""]);
        install("1.3.0", "--skip-image");
        expect(releases()).toEqual([expect.stringContaining("1.3.0")]);
    }, 240_000);

    it.runIf(windows)("keeps a session whole that was started with a version of before", async () => {
        users = undefined;
        install("1.0.0", "--skip-image");
        const earlier = earlierRelease(), session = run();
        await session.waits();
        install("1.1.0", "--skip-image");
        expect(releases()).toContain(earlier);
        session.child.stdin!.end("\n");
        expect((await session.ended).split(/\r?\n/)).toEqual(["waiting", "1.0.0 wait", ""]);
        install("1.2.0", "--skip-image");
        expect(releases()).toEqual([expect.stringContaining("1.2.0")]);
    }, 240_000);
});

describe("the current version", () => {
    it("is what a running server offers and starts next", () => {
        const [old, next] = ["release-1", "release-2"].map(name => join(folder, "releases", name, "dist", "index.js"));
        for (const file of [old, next]) { mkdirSync(join(file, ".."), { recursive: true }); writeFileSync(file, ""); }
        expect(currentEntry(old)).toBe(old);
        writeFileSync(join(folder, "ccc.mjs"), windowsEntryContent(next));
        expect(currentEntry(old)).toBe(next);
        rmSync(next);
        expect(currentEntry(old)).toBe(old);
        expect(currentEntry(join(base, "dist", "index.js"))).toBe(join(base, "dist", "index.js"));
    });
});
