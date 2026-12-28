import { repairWindowsCodexPrivateState } from "./credentials/adapters/windows-credential-access.js";
import { lstatSync, readFileSync, realpathSync } from "fs";
import { dirname, isAbsolute, join, resolve, sep } from "path";
import { writeJsonFileAtomically } from "@ccc/device-lab/device-lab-shared-state.js";
import { getCodexDir } from "./utils.js";
import { bindMountSpec, selinuxRunArgs, getRuntimeInfo, runtimeCli, runtimeSpawnSync, getRuntimeInvocation, runWithNativeRuntimeInvocation, type NativeRuntimeInvocation } from "./container-runtime.js";
import { CccError } from "./failure/domain/index.js";
import { cccHome, runDir } from "./home-layout.js";
import { beginRuntimeBindCreation, settleRuntimeBindCreation, withRuntimeBindGuard } from "./runtime/adapters/runtime-bind-authority.js";
import type { RuntimeBindGuard } from "./runtime/ports/runtime-bind-authority.js";
import { createCodexStateOwnershipMigration } from "./credentials/application/codex-state-ownership.js";
import type { ActiveCodexStateContainer, CodexStateMount, PreviousCodexStateContainer } from "./credentials/domain/codex-state-ownership.js";
import { normalizeImageId, type ContainerIdentity } from "./container-identity.js";

interface Mount { Type?: string; Source?: string; Destination?: string }
interface PreviousContainer { Image?: string; Mounts?: Mount[] }

/** Only the migration ends like this, so nothing of it goes on. Any other end can also be one of the client. */
const refused = 87;

function checked(args: string[], input?: string, ended?: (status: number) => void): string {
    const result = runtimeSpawnSync(args, { encoding: "utf-8", input, timeout: 300_000, maxBuffer: 4 * 1024 * 1024 });
    if (!result.error && result.status) ended?.(result.status);
    if (result.error || result.status !== 0) {
        throw new Error(`Codex state ownership check failed: ${result.error?.message || result.stderr || `exit ${result.status}`}`);
    }
    return result.stdout.trim();
}

/** All descriptors are pinned before the first ownership write, including symlinks. */
export const codexStateMigrationScript = String.raw`
import ctypes, os, stat, sys
root, old_uid, old_gid, new_uid, new_gid, expected_dev, expected_ino = sys.argv[1:]
old_uid, old_gid, new_uid, new_gid = map(int, (old_uid, old_gid, new_uid, new_gid))
def ended(*error):
    sys.__excepthook__(*error)
    sys.stderr.flush()
    os._exit(${refused})
sys.excepthook = ended
def fail(message):
    raise RuntimeError(message)
def signature(s):
    return (s.st_dev, s.st_ino, s.st_mode, s.st_uid, s.st_gid, s.st_nlink)
def mount_path(value):
    import re
    return re.sub(r'\\([0-7]{3})', lambda m: chr(int(m[1], 8)), value)
root = os.path.abspath(root)
with open('/proc/self/mountinfo') as mounts:
    if any(mount_path(line.split()[4]).startswith(root + '/') for line in mounts):
        fail('Nested mount in Codex state; stop and unmount it before retrying')
root_fd = os.open(root, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
root_stat = os.fstat(root_fd)
if (root_stat.st_dev, root_stat.st_ino) != (int(expected_dev), int(expected_ino)):
    fail('Codex state root identity changed before helper startup')
if root_stat.st_uid != new_uid or root_stat.st_gid != new_gid or root_stat.st_mode & 0o022:
    fail('Codex state root is not a trusted host-owned directory')
entries = []
memberships = []
def visit(directory_fd, relative):
    names = selected_names(directory_fd, relative)
    memberships.append((directory_fd, relative, names))
    for name in names:
        fd = os.open(name, os.O_PATH | os.O_NOFOLLOW, dir_fd=directory_fd)
        s = os.fstat(fd)
        path = relative + '/' + name
        if relative == root and name in ('auth.json', 'config.toml') and not (stat.S_ISREG(s.st_mode) or stat.S_ISLNK(s.st_mode)):
            fail('Invalid Codex credential file: ' + path)
        if s.st_dev != root_stat.st_dev:
            fail('Filesystem boundary in Codex state: ' + path)
        if not stat.S_ISDIR(s.st_mode) and s.st_nlink != 1:
            fail('Multiply linked Codex state entry: ' + path)
        if s.st_mode & (stat.S_ISUID | stat.S_ISGID):
            fail('Set-ID Codex state entry: ' + path)
        if not (stat.S_ISDIR(s.st_mode) or stat.S_ISREG(s.st_mode) or stat.S_ISLNK(s.st_mode) or stat.S_ISSOCK(s.st_mode)):
            fail('Unsupported Codex state entry: ' + path)
        entries.append((fd, directory_fd, name, s, path))
        if stat.S_ISDIR(s.st_mode):
            child_fd = os.open('.', os.O_RDONLY | os.O_DIRECTORY, dir_fd=fd)
            directory_fds.append(child_fd)
            visit(child_fd, path)
def selected_names(directory_fd, relative):
    names = sorted(os.listdir(directory_fd))
    if relative == root:
        return [name for name in names if name in ('auth.json', 'config.toml', 'app-server-control', 'app-server-daemon', 'tmp')]
    return names
directory_fds = [root_fd]
def validate_memberships():
    if signature(os.lstat(root)) != signature(root_stat) or signature(os.fstat(root_fd)) != signature(root_stat):
        fail('Codex state root changed during migration')
    for fd, path, names in memberships:
        if selected_names(fd, path) != names:
            fail('Codex state directory membership changed: ' + path)
try:
    visit(root_fd, root)
    # A second complete validation still precedes every ownership write.
    validate_memberships()
    for fd, parent_fd, name, before, path in entries:
        if signature(os.stat(name, dir_fd=parent_fd, follow_symlinks=False)) != signature(before):
            fail('Codex state changed during preflight: ' + path)
    libc = ctypes.CDLL(None, use_errno=True)
    libc.fchownat.argtypes = [ctypes.c_int, ctypes.c_char_p, ctypes.c_uint, ctypes.c_uint, ctypes.c_int]
    libc.fchownat.restype = ctypes.c_int
    changed = 0
    for fd, parent_fd, name, before, path in entries:
        if signature(os.fstat(fd)) != signature(before) or signature(os.stat(name, dir_fd=parent_fd, follow_symlinks=False)) != signature(before):
            fail('Codex state changed during migration: ' + path)
        uid = new_uid if before.st_uid == old_uid else before.st_uid
        gid = new_gid if before.st_gid == old_gid else before.st_gid
        if (uid, gid) == (before.st_uid, before.st_gid):
            continue
        # AT_EMPTY_PATH | AT_SYMLINK_NOFOLLOW changes the pinned inode itself.
        if libc.fchownat(fd, b'', uid, gid, 0x1000 | 0x100):
            error = ctypes.get_errno()
            raise OSError(error, os.strerror(error), path)
        after = os.fstat(fd)
        if after.st_mode != before.st_mode or (after.st_uid, after.st_gid) != (uid, gid):
            fail('Codex state metadata verification failed: ' + path)
        changed += 1
    validate_memberships()
    for fd, parent_fd, name, before, path in entries:
        uid = new_uid if before.st_uid == old_uid else before.st_uid
        gid = new_gid if before.st_gid == old_gid else before.st_gid
        expected = (before.st_dev, before.st_ino, before.st_mode, uid, gid, before.st_nlink)
        if signature(os.fstat(fd)) != expected or signature(os.stat(name, dir_fd=parent_fd, follow_symlinks=False)) != expected:
            fail('Codex state changed before final verification: ' + path)
    print('Migrated %d Codex state entries' % changed)
finally:
    for fd, *_ in entries:
        os.close(fd)
    for fd in directory_fds:
        os.close(fd)
`;

function mountFacts(mount: Mount, destination = mount.Destination || ""): CodexStateMount {
    return {
        get kind() { return mount.Type === "bind" ? "bind" : "other"; },
        destination,
        get source() {
            const source = mount.Source;
            return typeof source === "string" ? source : "";
        },
    } as CodexStateMount;
}

function observePreviousContainer(previous: PreviousContainer): PreviousCodexStateContainer {
    const mounts = previous.Mounts;
    if (!Array.isArray(mounts)) throw new Error("Cannot inspect previous container mounts.");
    const decodedMounts: CodexStateMount[] = [];
    const length = mounts.length;
    for (let index = 0; index < length; index++) {
        const mount = mounts[index];
        if (!mount || typeof mount !== "object") throw new Error("Cannot inspect previous container mounts.");
        const destination = mount.Destination;
        if (typeof destination !== "string" || !destination) throw new Error("Cannot inspect previous container mounts.");
        // Nonmanaged mounts do not grant authority or require their other getters.
        decodedMounts.push(destination === "/home/ccc/.codex" ? mountFacts(mount, destination)
            : { kind: "other", destination });
    }
    return {
        mounts: decodedMounts,
        // Preserve image getter admission after exact managed-source proof.
        get image() { return previous.Image || ""; },
    };
}

const knownAccounts = () => join(runDir(), "image-accounts.json");
/** An image never changes, so it is asked only once whose account is in it. */
function observePreviousAccount(image: string) {
    let known: Record<string, unknown> = {};
    try {
        const saved: unknown = JSON.parse(readFileSync(knownAccounts(), "utf8"));
        if (saved && typeof saved === "object" && !Array.isArray(saved)) known = saved as Record<string, unknown>;
    } catch { /* Not asked yet, or it is asked again. */ }
    const before = known[image];
    const remembered = typeof before === "string" && /^(\d+):(\d+)$/.test(before);
    const account = remembered ? before : checked(["run", "--rm", "--network", "none", "--user", "root", "--entrypoint", "/bin/sh", image,
        "-c", 'set -eu; printf "%s:%s" "$(id -u ccc)" "$(id -g ccc)"']);
    const match = /^(\d+):(\d+)$/.exec(account);
    if (!match) throw new Error("Cannot establish previous ccc UID/GID for Codex state migration.");
    if (!remembered && /^sha256:[a-f0-9]{64}$/.test(image)) {
        // Only the last few images: nobody removes them from here.
        try { writeJsonFileAtomically(knownAccounts(), Object.fromEntries([...Object.entries(known).slice(-19), [image, account]])); }
        catch { /* A disk that is full is no reason to refuse the start. */ }
    }
    return { uid: Number(match[1]), gid: Number(match[2]) };
}

function observeActiveContainers(): ActiveCodexStateContainer[] {
    const ids = checked(["ps", "-q"]).split(/\s+/).filter(Boolean);
    if (!ids.length) return [];
    const inspected: Array<{ Id?: string; Mounts?: Mount[] }> = JSON.parse(checked(["inspect", ...ids]));
    if (!Array.isArray(inspected) || inspected.length !== ids.length) throw new Error("Cannot inspect active Codex state users.");
    return inspected.map(container => {
        if (!Array.isArray(container.Mounts)) throw new Error("Cannot inspect active container mounts.");
        return { id: container.Id || "unknown", mounts: container.Mounts.map(mount => mountFacts(mount)) };
    });
}

function ownershipMigration(bindGuard: RuntimeBindGuard, invocation: NativeRuntimeInvocation) {
    return createCodexStateOwnershipMigration({
        managedRoot: getCodexDir,
        nestedContainerMarker: () => process.env.container,
        runtime: getRuntimeInfo,
        platform: () => process.platform,
        effectiveUid: () => process.geteuid?.(),
        effectiveGid: () => process.getegid?.(),
        normalizeImage: normalizeImageId,
        previousAccount: observePreviousAccount,
        directory: path => lstatSync(path, { bigint: true }),
        parent: dirname,
        activeContainers: observeActiveContainers,
        isAbsolute,
        realpath: realpathSync,
        separator: sep,
        migrate: (root, image, oldUid, oldGid, newUid, newGid, receipt) => {
            const ticket = beginRuntimeBindCreation(bindGuard, invocation);
            checked(["run", "--rm", "--network", "none", "--user", "root", ...selinuxRunArgs(), "--mount", bindMountSpec(root, "/state"),
                "--entrypoint", "python3", image, "-I", "-c", codexStateMigrationScript,
                "/state", oldUid, oldGid, newUid, newGid, receipt.dev, receipt.ino], undefined,
                status => { if (status === refused) settleRuntimeBindCreation(bindGuard, ticket); });
            settleRuntimeBindCreation(bindGuard, ticket);
            return undefined;
        },
    });
}

/** A held caller passes its guard; direct callers use bounded standalone admission. */
export function prepareCodexStateOwnership(previous: PreviousContainer, imageId: string, identity: ContainerIdentity, profile?: string, proveSource?: (source: string) => boolean, bindGuard?: RuntimeBindGuard): void {
    const invocation = getRuntimeInvocation();
    runWithNativeRuntimeInvocation(invocation, () => {
        const migrate = (guard: RuntimeBindGuard) => {
            if (guard.root !== resolve(cccHome())) throw new Error("Codex state migration requires the current CCC home's bind-publication guard.");
            return ownershipMigration(guard, invocation).run(() => observePreviousContainer(previous), imageId, identity, profile, proveSource);
        };
        if (bindGuard) migrate(bindGuard);
        else withRuntimeBindGuard(cccHome(), migrate, { waitMs: 0 });
    });
}

export const codexStateAccessScript = String.raw`
import os, stat
root = '/home/ccc/.codex'
uid = os.geteuid()
def fail(message):
    raise RuntimeError(message)
def descendant(path):
    return bool(path) and os.path.abspath(path).startswith(root + os.sep)
def entry_stat(path):
    try:
        return os.lstat(path)
    except FileNotFoundError:
        if descendant(path):
            return None
        raise
def check_root():
    try:
        valid = stat.S_ISDIR(os.lstat(root).st_mode)
    except FileNotFoundError:
        valid = False
    if not valid:
        fail('Codex state root is missing or symlinked')
def walk_error(error):
    if isinstance(error, FileNotFoundError) and descendant(error.filename):
        return
    raise error
check_root()
for directory, dirs, files in os.walk(root, followlinks=False, onerror=walk_error):
    info = entry_stat(directory)
    if info is None:
        continue
    if not os.access(directory, os.R_OK | os.W_OK | os.X_OK):
        if entry_stat(directory) is None:
            continue
        fail('Inaccessible Codex state directory: ' + directory)
    relative = os.path.relpath(directory, root)
    top = relative.split('/')[0]
    private = top in ('app-server-daemon', 'app-server-control', 'tmp')
    # Runtime records are updated in place. Plugin and Harness repository files
    # may legitimately be read-only (notably .git objects and packaged assets).
    mutable = relative == '.' or top in ('app-server-daemon', 'app-server-control', 'tmp', 'sessions', 'archived_sessions', 'log', 'logs', 'shell_snapshots', 'sqlite', 'memories')
    if private and info.st_uid != uid:
        fail('Codex private directory belongs to another user: ' + directory)
    for name in files:
        path = os.path.join(directory, name)
        info = entry_stat(path)
        if info is None:
            continue
        if stat.S_ISREG(info.st_mode) and not os.access(path, os.R_OK):
            if entry_stat(path) is None:
                continue
            fail('Unreadable Codex state file: ' + path)
        if mutable and stat.S_ISREG(info.st_mode) and not os.access(path, os.W_OK):
            if entry_stat(path) is None:
                continue
            fail('Unwritable Codex runtime state file: ' + path)
        if private and not stat.S_ISLNK(info.st_mode) and info.st_uid != uid:
            fail('Codex private file belongs to another user: ' + path)
check_root()
`;

export function assertCodexStateAccessible(containerName: string, profile?: string): void {
    return runWithNativeRuntimeInvocation(getRuntimeInvocation(), () => {
        const CODEX_DIR = getCodexDir(profile);
        try {
            if (getRuntimeInfo().dockerDesktop) repairWindowsCodexPrivateState(runtimeCli(), containerName, runtimeSpawnSync);
            checked(["exec", "-w", "/home/ccc", containerName, "python3", "-I", "-c", codexStateAccessScript]);
        } catch (error) {
            throw new CccError("not-permitted", `${error instanceof Error ? error.message : error}\nCCC-managed Codex state (${CODEX_DIR}) is inaccessible. Stop containers using it and repair its confirmed previous UID/GID ownership. Project-folder chown does not repair this separate store; CCC will not guess the previous owner.`);
        }
    });
}
