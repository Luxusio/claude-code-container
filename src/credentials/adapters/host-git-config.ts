import { spawnSync } from "child_process";
import { hostProgram } from "@ccc/device-lab/program-search.js";
import { containerGitConfig, writtenGitConfig } from "../../container/domain/git-config.js";
import { insteadOfGit } from "../../process/adapters/git-places.js";
import { gitSigningKeyRewriteShell } from "./ssh-material.js";

export const stagedGitConfig = "/tmp/ccc-host-gitconfig";
/** In the container: the settings of this computer as they were at the last start. */
const last = "/usr/local/lib/ccc/host-gitconfig";
/** An earlier image copies this file over ~/.gitconfig whenever the container starts. Mostly it is empty. */
const former = "/host-stage/gitconfig";

/** The program ends with this if a Git in the container holds the settings, and prints the file that says so. */
export const gitConfigLocked = 75;

/** Brings ~/.gitconfig up to date. Only values that nobody changed in the container follow this computer.
 *  The changes are made in a copy, which takes the place of the file in one step. Whatever fails before that changes nothing, and the next start tries again. */
const mergeProgram = String.raw`
import fcntl, os, shutil, signal, stat, subprocess, sys, time
staged, last, own, written, former = sys.argv[1:]
home = os.stat(os.path.dirname(own))
root = os.geteuid() == 0
def as_user(on):
    # The file, or where a link of it leads, belongs to the user. Root must not write there.
    # Only root may change the groups, so a second time in a row must do nothing.
    if not root or on == (os.geteuid() != 0): return
    if on: os.setgroups([]); os.setegid(home.st_gid); os.seteuid(home.st_uid)
    else: os.seteuid(0); os.setegid(0)
def late(*_): raise TimeoutError("the Git settings took too long")
signal.signal(signal.SIGALRM, late)
signal.alarm(30)
def git(file, *args): return subprocess.run(["git", "config", "--file", file, *args], stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
def change(*args): git(work, *args).check_returncode()
def entries(file):
    if not os.path.exists(file): return {}
    found = git(file, "--no-includes", "-z", "--list")
    if found.returncode: return None
    result = {}
    for item in found.stdout.split(b"\0")[:-1]:
        key, _, value = item.partition(b"\n")
        result.setdefault(key, []).append(value if _ else b"true")
    return result
def read(file):
    with open(os.open(file, os.O_RDONLY | os.O_NONBLOCK), "rb") as opened:
        if not stat.S_ISREG(os.fstat(opened.fileno()).st_mode): raise OSError(file + " is no ordinary file")
        return opened.read()
def remove(file):
    if os.path.lexists(file): os.remove(file)
def put(file, data):
    remove(file + ".next")
    with open(os.open(file + ".next", os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "wb") as out: out.write(data)
    os.replace(file + ".next", file)
def keep(data):
    place, n = own + ".ccc-earlier", 1
    while os.path.lexists(place):
        n += 1
        place = own + ".ccc-earlier-" + str(n)
    with open(os.open(place, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "wb") as out: out.write(data)
    return place

# One start at a time.
alone = os.open(last + ".lock", os.O_RDWR | os.O_CREAT, 0o600)
fcntl.flock(alone, fcntl.LOCK_EX)
content = read(staged)
new, old = entries(staged), entries(last) if os.path.exists(last) else None
if new is None: sys.exit(1)
folder = last + ".work"
shutil.rmtree(folder, ignore_errors=True)
os.mkdir(folder, 0o700)
work = os.path.join(folder, "gitconfig")

as_user(True)
target, linked = os.path.realpath(own), os.path.islink(own)
# Git takes this name while it changes the file. The second name tells which one CCC left behind when it was stopped.
lock, following = target + ".lock", target + ".ccc-next"
if os.path.lexists(following):
    if os.path.lexists(lock) and os.path.samestat(os.lstat(following), os.lstat(lock)): os.remove(lock)
    os.remove(following)
held = False
try:
    out = open(os.open(following, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "wb")
    until = time.monotonic() + 2
    while not held:
        try:
            os.link(following, lock)
            held = True
        except FileExistsError:
            if time.monotonic() > until:
                print(lock)
                sys.exit(${gitConfigLocked})
            time.sleep(0.05)
    before = read(target) if os.path.exists(target) else None
    mode = stat.S_IMODE(os.stat(target).st_mode) if before is not None else 0o600
    as_user(False)
    if before is not None: put(work, before)
    now, replaced = entries(work), False
    if now and os.path.exists(former):
        # What is missing was lost at the start of the container. Nobody deleted it.
        lost = entries(former)
        if lost is not None and now == {**lost, b"safe.directory": [*lost.get(b"safe.directory", []), b"*"]}: old = None
    include = last.encode()
    if now and include in now.get(b"include.path", []):
        # An earlier CCC included the settings of the computer.
        rest = [path for path in now.pop(b"include.path") if path != include]
        change("--unset-all", "include.path")
        for path in rest: change("--add", "include.path", path)
        if rest: now[b"include.path"] = rest
        old = {}
    if now is None or old is None and not linked and all(new.get(key) == values for key, values in now.items()):
        replaced = now is None
        put(work, content)
        mode = 0o600
    else:
        if old is None:
            # A still earlier one wrote over the file at every start, so its values of the computer can be out of date.
            old = {} if linked else {key: now[key] for key in new if key in now}
            replaced = any(new[key] != values for key, values in old.items())
        elif not any(now.get(key) == values for key, values in old.items()):
            # Another file than before.
            old = {}
        for key in list(dict.fromkeys([*new, *old])):
            if now.get(key) != old.get(key) or new.get(key) == now.get(key): continue
            if key in now: change("--unset-all", key)
            for value in new.get(key, []): change("--add", key, value)
    after = read(work) if os.path.exists(work) else None
    ours = not linked and entries(work) == new
    as_user(True)
    if after != before:
        out.write(after)
        out.flush()
        os.fchmod(out.fileno(), mode)
        os.fsync(out.fileno())
        place = keep(before) if replaced else None
        try: os.replace(lock, target)
        except BaseException:
            if place: os.remove(place)
            raise
        held = False
        if place: print(place)
finally:
    as_user(True)
    if held: os.remove(lock)
    remove(following)
    as_user(False)
    shutil.rmtree(folder, ignore_errors=True)
if ours: put(written, after or b"")
else: remove(written)
put(last, content)
try: remove(former)
except OSError: pass  # a mount of a still earlier CCC
`;

/** Puts the staged settings in their place. Settings that Git cannot read change nothing. Prints where it kept a file that it had to replace. */
export const gitConfigInstallShell = [
    "set -e",
    // Neither the tools and settings of the project nor those of root count here.
    "cd /",
    "export PATH=/usr/bin:/bin:/usr/sbin:/sbin HOME=/nonexistent GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null",
    `trap 'rm -f ${stagedGitConfig}' EXIT`,
    `git config --file ${stagedGitConfig} --list >/dev/null`,
    `git config --file ${stagedGitConfig} --add safe.directory '*'`,
    gitSigningKeyRewriteShell(),
    "mkdir -p /usr/local/lib/ccc",
    "umask 077",
    `/usr/bin/python3 -I - ${stagedGitConfig} ${last} ${containerGitConfig} ${writtenGitConfig} ${former} <<'CCC_GIT_CONFIG'${mergeProgram}CCC_GIT_CONFIG`,
].join("\n");

const git = (args: string[]) => {
    const env = { ...process.env };
    const stripped = new Set(["GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR", "GIT_INDEX_FILE"]);
    if (process.platform === "win32") {
        for (const actual of Object.keys(env)) if (stripped.has(actual.toUpperCase())) delete env[actual];
    } else for (const name of stripped) delete env[name];
    return spawnSync(hostProgram("git"), args, { env, encoding: "utf8", timeout: 10_000, windowsHide: true });
};

/** Writes into the copy who commits in this project, also if another file says so that this one includes. */
export function withIncludedIdentity(file: string, project: string): void {
    if (!project || insteadOfGit(project,{})) return;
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
