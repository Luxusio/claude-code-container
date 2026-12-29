import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { readLink } from "../../git/adapters/files.js";
import { hostGit } from "../../git/adapters/host-git.js";
import { sanitizedGitRepositoryEnvironment } from "./repository-identity.js";
import { workspaceRepositoryNames } from "./repository-scan.js";
import { pasteableArgument, terminalSafe, terminalSafeLiteral } from "./terminal-text.js";

// Repositories with data of their own that go with the folder of a workspace: clones, copies, bare ones and submodules.
// The commits of the workspace itself are in its source and stay.

/** The Git data below a folder: `stores` hold commits, `links` are folders whose `.git` file leads to data elsewhere. */
export function gitDataBelow(folder: string): { stores: string[]; links: string[] } {
    const stores: string[] = [], links: string[] = [], open = [folder];
    for (let place; (place = open.pop()) !== undefined;) {
        let entries;
        try { entries = readdirSync(place, { withFileTypes: true }); } catch { continue; }
        const names = new Set(entries.map(({ name }) => name));
        if (["HEAD", "objects", "refs"].every(name => names.has(name))) {
            stores.push(place);
            if (names.has("modules")) open.push(join(place, "modules"));
            continue;
        }
        for (const entry of entries) {
            if (entry.isDirectory()) open.push(join(place, entry.name));
            else if ((process.platform === "win32" ? entry.name.toLowerCase() === ".git" : entry.name === ".git") && entry.isFile()) links.push(place);
        }
    }
    return { stores, links };
}

/** `counterpart`: the same repository in the source, which stays. */
interface Store { name: string; path: string; directory: string; counterpart?: string }

/** `links`: the folder of each submodule, by the place of its data. */
function storesOf(sourcePath: string, workspacePath: string): { stores: Store[]; links: Map<string, string> } {
    const below = gitDataBelow(workspacePath), inFolder = below.stores.map((directory): Store => {
        const path = (process.platform === "win32" ? basename(directory).toLowerCase() === ".git" : basename(directory) === ".git") ? dirname(directory) : directory, name = relative(workspacePath, path);
        const link = readLink(join(sourcePath, name)), same = join(sourcePath, relative(workspacePath, directory));
        return { name, path, directory, counterpart: path !== directory && link.kind !== "none" && link.kind !== "broken" ? link.common : same };
    });
    // Git keeps the data of a submodule beside the registration of the working tree, and deletes both together.
    const submodules = ["", ...workspaceRepositoryNames(sourcePath)].flatMap(repository => {
        const link = readLink(join(workspacePath, repository));
        if (link.kind !== "worktree") return [];
        return gitDataBelow(join(link.directory, "modules")).stores.map((directory): Store => {
            const name = relative(join(link.directory, "modules"), directory);
            return { name: join(repository, name), path: directory, directory, counterpart: join(link.common, "modules", name) };
        });
    });
    const stores = [...inFolder, ...submodules].map(store => store.counterpart && existsSync(join(store.counterpart, "HEAD")) ? store : { ...store, counterpart: undefined });
    return { stores, links: new Map(below.links.flatMap(path => { const link = readLink(path); return link.kind === "repository" ? [[link.directory, path]] : []; })) };
}

function read(directory: string, ...args: string[]): string[] {
    const result = hostGit("git", args, {
        // Named, because the folder that belongs to a submodule may be gone.
        cwd: directory, encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"], env: { ...sanitizedGitRepositoryEnvironment(), GIT_DIR: directory },
    });
    if (result.error || result.status !== 0) throw new Error(result.stderr?.trim() || result.error?.message || "Git gave no answer.");
    return result.stdout.split("\n").filter(Boolean);
}

/** What somebody did in this repository, by its logs. */
function logged(directory: string) {
    const registrations = join(directory, "worktrees");
    const logs = [directory, ...(existsSync(registrations) ? readdirSync(registrations).map(name => join(registrations, name)) : [])]
        .map(place => join(place, "logs", "HEAD")).filter(existsSync);
    const entries = logs.flatMap(log => readFileSync(log, "utf-8").split("\n")).flatMap(line => {
        const [, commit, at, action] = /^\S+ (\S+) .*> (\d+) \S+\t(\w*)/.exec(line) ?? [];
        return commit ? [{ commit, at: Number(at), action }] : [];
    });
    return {
        any: logs.length > 0, made: new Set(entries.filter(({ action }) => !["checkout", "clone", "fetch", "pull", "reset"].includes(action)).map(({ commit }) => commit)),
        // Git writes this file once. In a copy it is younger than the first entry of the log.
        since: [join(directory, "description")].filter(existsSync).map(file => statSync(file).mtimeMs / 1000).concat(entries.map(({ at }) => at)).reduce((first, at) => Math.min(first, at), Infinity),
    };
}

/** All stashes. `refs/stash` itself holds only the newest one. */
const stashes = (directory: string) => read(directory, "for-each-ref", "refs/stash").length > 0 ? read(directory, "rev-list", "-g", "refs/stash") : [];

/** What the last fetch brought. Without a branch for it nothing else in the repository says where it is from. */
function fetched(directory: string): string[] {
    const heads = join(directory, "FETCH_HEAD");
    return existsSync(heads) ? readFileSync(heads, "utf-8").split("\n").flatMap(line => /^([0-9a-f]{40,64})\t/.exec(line)?.[1] ?? []).slice(0, 500) : [];
}

/** The names and commits that nothing else has: no remote branch, and not the same repository in the source. */
function onlyIn({ directory, counterpart }: Store): Map<string, string> {
    const beyond = ["--not", "--remotes", ...fetched(directory), "--"], stashed = stashes(directory);
    const all = [...read(directory, "rev-list", "--ignore-missing", "--all", "--format=%H %ct %ce", ...beyond).filter(row => !row.startsWith("commit ")), ...stashed]
        .map(row => row.split(" "));
    if (all.length === 0) return new Map();
    const kept = new Set(counterpart ? [...read(counterpart, "rev-list", "--all", "--"), ...stashes(counterpart)] : []);
    let lost = new Set(all.map(([commit]) => commit).filter(commit => !kept.has(commit)));
    if (lost.size > 0 && read(directory, "remote").length > 0) {
        const { any, made, since } = logged(directory), own = new Set([...made, ...stashed]);
        const settings = read(directory, "config", "--list");
        // In a mirror every branch is one of the remote.
        const mirror = settings.some(line => /^remote\..*\.fetch=.*:refs\/(?:heads\/.*|\*)$/.test(line));
        if (!mirror) {
            for (const commit of read(directory, "rev-list", "--ignore-missing", "--branches", "--glob=refs/stas[h]", ...beyond)) own.add(commit);
            // The log of a working tree goes with it. The user may have made there what is younger than this repository.
            const user = process.env.GIT_COMMITTER_EMAIL ?? settings.filter(line => line.startsWith("user.email=")).at(-1)?.slice("user.email=".length);
            for (const [commit, at, by] of all) if (by && by === user && Number(at) > since) own.add(commit);
        }
        // Tags and the commit of a submodule are often on no branch any more. They were fetched, unless they were made here.
        lost = new Set([...lost].filter(commit => own.has(commit) || !any && !mirror));
    }
    const names = new Map<string, string>();
    for (const row of read(directory, "for-each-ref", "--format=%(refname:short) %(if)%(*objectname)%(then)%(*objectname)%(else)%(objectname)%(end)")) {
        const [name, commit] = row.split(" ");
        if (lost.has(commit)) names.set(commit, name);
    }
    for (const [i, commit] of stashed.entries()) if (lost.has(commit)) names.set(commit, `stash@{${i}}`);
    for (const row of read(directory, "worktree", "list", "--porcelain")) {
        const commit = /^HEAD (.+)$/.exec(row)?.[1];
        if (commit && lost.has(commit) && !names.has(commit)) names.set(commit, "HEAD");
    }
    const [first] = lost;
    return first !== undefined && names.size === 0 ? new Map([[first, "HEAD"]]) : names;
}

/** Test data that the repository itself tracks is in its commits. */
function isTracked(directory: string): boolean {
    const found = hostGit("git", ["ls-files", "--", `:(literal)${basename(directory)}/HEAD`], {
        cwd: dirname(directory), encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"], env: sanitizedGitRepositoryEnvironment(),
    });
    return !found.error && found.status === 0 && found.stdout !== "";
}

/** Commits that would be lost with the workspace, also with `-f`, and how to save them. */
export function commitsOnlyHere(sourcePath: string, workspacePath: string): string[] {
    const { stores, links } = storesOf(sourcePath, workspacePath);
    return stores.flatMap(store => {
        const { name, path, directory, counterpart } = store, checkout = links.has(directory) ? ` and ${terminalSafe(links.get(directory)!)}` : "";
        const start = `${terminalSafeLiteral(name)}: `, end = ` To lose them, delete ${terminalSafe(path)}${checkout} yourself. Then run this command again.`;
        try {
            const only = onlyIn(store);
            if (only.size === 0 || isTracked(directory)) return [];
            const shown = [...only].slice(0, 5).map(([commit, ref]) => `${terminalSafeLiteral(ref)} ${commit.slice(0, 12)}`).join(", ") + (only.size > 5 ? ` and ${only.size - 5} more` : "");
            const way = counterpart
                ? `Push them, or keep them in the source with: git --git-dir=${pasteableArgument(counterpart)} fetch ${pasteableArgument(directory)} `
                    + [...only.keys()].map(commit => `${commit}:refs/heads/kept-${commit.slice(0, 12)}`).join(" ") + " ."
                : checkout ? "Push them to keep them." : `Move ${terminalSafe(path)} elsewhere to keep them, or push them.`;
            return [`${start}holds commits that ccc finds nowhere else (${shown}), so it does not delete them, also not with -f. ${way}${end}`];
        } catch (error) {
            if (isTracked(directory)) return [];
            return [`${start}Git cannot read this repository, so ccc does not know what would be lost, and does not delete it, also not with -f: `
                + `${terminalSafe((error as Error).message)}${checkout ? "" : ` Move ${terminalSafe(path)} elsewhere to keep it.`}${end}`];
        }
    });
}
