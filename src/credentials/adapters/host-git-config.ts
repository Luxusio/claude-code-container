import { spawnSync } from "child_process";
import { hostProgram } from "@ccc/device-lab/program-search.js";
import { gitSigningKeyRewriteShell } from "./ssh-material.js";

export const stagedGitConfig = "/tmp/ccc-host-gitconfig";
/** Both in the container. The settings of this computer as they were at the last start, and ~/.gitconfig as long as it holds only them. */
const last = "/usr/local/lib/ccc/host-gitconfig";
export const writtenGitConfig = "/usr/local/lib/ccc/gitconfig", containerGitConfig = "/home/ccc/.gitconfig";

/** Brings ~/.gitconfig up to date. Only values that nobody changed in the container follow this computer. */
const mergeProgram = String.raw`
import os, shutil, subprocess, sys
staged, last, own, written = sys.argv[1:]
home = os.stat(os.path.dirname(own))
root = os.geteuid() == 0
def as_user(on):
    # The file, or where a link of it leads, belongs to the user. Root must not write there.
    if not root: return
    if on: os.setgroups([]); os.setegid(home.st_gid); os.seteuid(home.st_uid)
    else: os.seteuid(0); os.setegid(0)
def git(file, *args): return subprocess.run(["git", "config", "--file", file, *args], stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
def entries(file):
    if not os.path.exists(file): return {}
    found = git(file, "--no-includes", "-z", "--list")
    if found.returncode: return None
    result = {}
    for item in found.stdout.split(b"\0")[:-1]:
        key, _, value = item.partition(b"\n")
        result.setdefault(key, []).append(value if _ else b"true")
    return result
def put(file, data):
    if os.path.lexists(file + ".next"): os.remove(file + ".next")
    with os.fdopen(os.open(file + ".next", os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "wb") as out: out.write(data)
    os.replace(file + ".next", file)
def keep():
    place, n = own + ".ccc-earlier", 1
    while os.path.lexists(place):
        n += 1
        place = own + ".ccc-earlier-" + str(n)
    shutil.copyfile(own, place)
    os.chmod(place, 0o600)
    print(place)
with open(staged, "rb") as file: content = file.read()
new, old = entries(staged), entries(last) if os.path.exists(last) else None
if new is None: sys.exit(1)
as_user(True)
now = entries(own)
include = last.encode()
if now and include in now.get(b"include.path", []):
    # An earlier CCC included the settings of the computer.
    rest = [path for path in now.pop(b"include.path") if path != include]
    git(own, "--unset-all", "include.path")
    for path in rest: git(own, "--add", "include.path", path)
    if rest: now[b"include.path"] = rest
    old = {}
if now is None or old is None and not os.path.islink(own) and all(new.get(key) == values for key, values in now.items()):
    if now is None: keep()
    put(own, content)
else:
    if old is None:
        # A still earlier one wrote over the file at every start, so its values of the computer can be out of date.
        old = {} if os.path.islink(own) else {key: now[key] for key in new if key in now}
        if any(new[key] != values for key, values in old.items()): keep()
    elif not any(now.get(key) == values for key, values in old.items()):
        # Another file than before.
        old = {}
    for key in list(dict.fromkeys([*new, *old])):
        if now.get(key) != old.get(key) or new.get(key) == now.get(key): continue
        if key in now: git(own, "--unset-all", key)
        for value in new.get(key, []): git(own, "--add", key, value)
result = None
if not os.path.islink(own) and entries(own) == new:
    with open(own, "rb") as file: result = file.read()
as_user(False)
if result is not None: put(written, result)
elif os.path.lexists(written): os.remove(written)
put(last, content)
`;

/** Puts the staged settings in their place. Settings that Git cannot read change nothing. Prints where it kept a file that it had to replace. */
export const gitConfigInstallShell = [
    "set -e",
    `trap 'rm -f ${stagedGitConfig}' EXIT`,
    `git config --file ${stagedGitConfig} --list >/dev/null`,
    `git config --file ${stagedGitConfig} --add safe.directory '*'`,
    gitSigningKeyRewriteShell(),
    "mkdir -p /usr/local/lib/ccc",
    "umask 077",
    `python3 -I - ${stagedGitConfig} ${last} ${containerGitConfig} ${writtenGitConfig} <<'CCC_GIT_CONFIG'${mergeProgram}CCC_GIT_CONFIG`,
].join("\n");

const git = (args: string[]) => {
    const env = { ...process.env };
    for (const name of ["GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR", "GIT_INDEX_FILE"]) delete env[name];
    return spawnSync(hostProgram("git"), args, { env, encoding: "utf8", timeout: 10_000, windowsHide: true });
};

/** Writes into the copy who commits in this project, also if another file says so that this one includes. */
export function withIncludedIdentity(file: string, project: string): void {
    if (!project) return;
    const asked = git(["-C", project, "config", "--show-scope", "-z", "--get-regexp", "^(user\\.(name|email|signingkey)|gpg\\.format)$"]);
    if (asked.status !== 0) return;
    const values = new Map<string, string>(), parts = asked.stdout.split("\0");
    for (let i = 0; i + 1 < parts.length; i += 2) {
        const at = parts[i + 1].indexOf("\n");
        // What the repository itself says is in the container too.
        if (at > 0 && (parts[i] === "global" || parts[i] === "system")) values.set(parts[i + 1].slice(0, at), parts[i + 1].slice(at + 1));
    }
    for (const [key, value] of values) git(["config", "--file", file, "--replace-all", key, value]);
}
