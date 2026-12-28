import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, fstatSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { createRequire } from "node:module";
createRequire(import.meta.url)("./test-scripts.cjs");
let kind = "none"; try { const s = fstatSync(0); kind = `fifo ${s.isFIFO()} file ${s.isFile()} socket ${s.isSocket()} char ${s.isCharacterDevice()}`; } catch (e) { kind = String(e); }
console.log("INPUT", process.argv[2] ?? "", kind);
if (process.argv[2] === "input") process.exit();
const real = execFileSync("where.exe", ["git"], { encoding: "utf8" }).split(/\r?\n/)[0];
console.log("GIT", real, execFileSync(real, ["--version"], { encoding: "utf8" }).trim());
const home = mkdtempSync(join(tmpdir(), "ccc-x-")), slash = p => '"' + p.replaceAll("\\", "/") + '"';
process.env.GIT_CONFIG_GLOBAL = join(home, ".gitconfig"); process.env.GIT_CONFIG_NOSYSTEM = "1";
writeFileSync(process.env.GIT_CONFIG_GLOBAL, "[user]\n name=T\n email=t@example.invalid\n");
const git = (...a) => { const r = spawnSync(real, a, { cwd: join(home, "r"), encoding: "utf8" }); console.log("$ git", a.join(" "), "->", r.status, r.stdout, r.stderr); };
mkdirSync(join(home, "r")); mkdirSync(join(home, "bin"));
writeFileSync(join(home, "bin/git"), `#!/bin/sh\nexec "${real}" "$@"\n`); chmodSync(join(home, "bin/git"), 0o755);
git("init", "-q"); writeFileSync(join(home, "r/.gitattributes"), "big filter=late\n"); writeFileSync(join(home, "r/big"), "x\n");
git("config", "--global", "filter.late.clean", "cat");
git("config", "--global", "filter.late.smudge", `echo HERE >&2; touch ${slash(join(home, "seen"))}; ls -la ${slash(home)} >&2; cat`);
git("config", "--global", "core.sshCommand", slash(join(home, "ssh")));
writeFileSync(join(home, "ssh"), `#!/bin/sh\necho "SSH $*" >&2\ncd "${home}/r" && pwd >&2 && exec git upload-pack "./"\n`);
git("add", "."); git("commit", "-qm", "x");
for (const how of ["real", "stand-in"]) {
    const path = how === "real" ? process.env.PATH : join(home, "bin") + delimiter + process.env.PATH, env = { ...process.env, PATH: path, GIT_TRACE: "1" };
    for (const args of [["worktree", "add", "-b", how, join(home, "copy-" + how)], ["ls-remote", "ssh://git@host:2222/team/app.git"]]) {
        const r = spawnSync("git", args, { cwd: join(home, "r"), encoding: "utf8", env, timeout: 60000 });
        console.log("==", how, args[0], r.status, r.error ?? "", "\n" + r.stdout + r.stderr);
        console.log("seen", existsSync(join(home, "seen")), readdirSync(home));
    }
}
