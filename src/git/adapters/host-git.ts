import { spawnSync } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { devNull } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { CccError } from "../../failure/domain/index.js";
import { insteadOfGit } from "../../process/adapters/git-places.js";
import { awayText, isOwnDirectory, namedFrom } from "./files.js";
import { strayIn } from "./links.js";
import { missing, neverStarted, withoutCommandAddresses, withoutSubmodules } from "./process.js";
import { commandsIn, notAllowed, refusedFilters, settingsFrom, viewOf, type Setting } from "./settings.js";

/** How `ccc` in a terminal runs Git: synchronously, and with the same rules as the Git panel. */

/** Neither these programs nor the hooks of a repository ever start from here. */
const NEVER_STARTED = [...neverStarted, `core.hooksPath=${devNull}`].flatMap(setting => ["-c", setting]);
/** Git commands that, without hooks and without a connection, start no program that settings can name. */
const PROGRAM_FREE_COMMANDS = new Set([
    "config", "init", "ls-files", "remote", "rev-parse", "show-ref", "--git-dir", "worktree add", "worktree list", "worktree repair",
]);
/** They need nothing from another computer. */
const LOCAL_COMMANDS = new Set(["branch", "read-tree", "symbolic-ref", "update-ref"]);
/** These write nothing in a repository that is there already. */
const QUIET_COMMANDS = new Set([
    "cat-file", "check-ref-format", "diff", "for-each-ref", "init", "log", "ls-files", "ls-tree", "merge-base", "remote", "rev-list", "rev-parse",
    "show", "show-ref", "status", "--git-dir", "worktree list",
]);
/** Options with which these two only answer, or work on another file. */
const ANSWERS: Record<string, RegExp> = { config: /^(--get.*|--list|-l|--blob|--file|-f)$/, "symbolic-ref": /^(--quiet|-q)$/ };
const isIn = (commands: Set<string>, args: string[]) => commands.has(args[0]) || commands.has(`${args[0]} ${args[1]}`);
const changes = (args: string[]) => !isIn(QUIET_COMMANDS, args) && !args.some((arg) => ANSWERS[args[0]]?.test(arg));
/** Newer versions of Git also take hooks from the settings. */
const HOOK_EVENTS = ["reference-transaction", "post-checkout", "post-index-change"];

export type GitOptions = { cwd?: string; env?: NodeJS.ProcessEnv };
/** What Git answers when it cannot do something. */
const failure = (message: string) => ({ pid: 0, output: [null, "", message], stdout: "", stderr: message, status: 128, signal: null });
/** Without the option a server on Windows shows a black window for each of them. */
const startProgram = ((command: string, args: string[], options: GitOptions) => {
    if (command === "git") {
        // Every call begins with these options.
        const own = args.slice(NEVER_STARTED.length), [first, second] = own, directory = first === "--git-dir" ? second : /^--git-dir=(.*)$/s.exec(first)?.[1];
        const instead = insteadOfGit(options.cwd ?? ".", { ...(options.env ?? process.env), ...(directory === undefined ? {} : { GIT_DIR: directory }) },
            directory === undefined ? own : own.slice(first === "--git-dir" ? 2 : 1));
        if (instead) return instead.list === undefined ? failure(`${awayText(instead.away)}\n`) : { ...failure(""), stdout: instead.list, status: 0 };
    }
    return spawnSync(command, args, { windowsHide: true, ...options });
}) as typeof spawnSync;

/** What the caller's own Git repository set for itself does not apply to another one. */
const SELECTORS = ["GIT_ALTERNATE_OBJECT_DIRECTORIES", "GIT_COMMON_DIR", "GIT_DIR", "GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY", "GIT_WORK_TREE"];
const environmentOfNoRepository = () => Object.fromEntries(Object.entries(process.env).filter(([name]) => !SELECTORS.includes(name)));
/** A name out of a repository, so that a terminal shows it instead of obeying it. */
const shown = (name: string) => JSON.stringify(name).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, (character) => {
    const code = character.codePointAt(0)!;
    return code > 0xffff ? `\\u{${code.toString(16)}}` : `\\u${code.toString(16).padStart(4, "0")}`;
});
function submodulesIn(root: string): string[] {
    const listed = startProgram("git", [...NEVER_STARTED, "ls-files", "--stage", "-z"], {
        cwd: root, env: withoutCommandAddresses({ ...process.env }), encoding: "utf-8", maxBuffer: Number.POSITIVE_INFINITY,
    });
    if (listed.error || listed.status !== 0) throw listed.error ?? new Error((listed.stderr ?? "").trim() || `Unable to list the files of '${root}'.`);
    return listed.stdout.split("\0").flatMap((line) => /^160000 [0-9a-f]+ 0\t(.+)$/is.exec(line)?.[1] ?? [])
        // The index is a file that a container can write.
        .filter((name) => !isAbsolute(name) && !name.split(/[\\/]/).includes(".."));
}

/** The settings of a folder and which of them name commands that the user has not allowed for the repository `common`. */
function observeRepositorySettings(cwd: string | undefined, env: NodeJS.ProcessEnv, common: string, prefix = "") {
    const listed = startProgram("git", [...NEVER_STARTED, "config", "--list", "--show-scope", "--null"], {
        cwd, env, encoding: "utf-8", maxBuffer: 16 * 1024 * 1024,
    });
    if (listed.error || listed.status !== 0) {
        throw new Error(`Unable to read the Git settings of '${cwd ?? "."}': ${(listed.stderr ?? "").trim() || listed.error?.message}`);
    }
    const settings = settingsFrom(listed.stdout);
    const refused = notAllowed(common, commandsIn(settings).map(([key, ...rest]): Setting => [prefix + key, ...rest]))
        .map(([key, ...rest]): Setting => [key.slice(prefix.length), ...rest]);
    return { own: settings.own, refused };
}

/** Git also looks into populated submodules, with the settings that are there. */
function refusedSubmoduleFilters(root: string, common: string, prefix = ""): string[] {
    return submodulesIn(root).flatMap((name) => {
        const path = join(root, name);
        if (!existsSync(join(path, ".git"))) return [];
        // Git does not enter one whose link leads nowhere, as in a workspace that was moved aside to be removed.
        // Asked from inside: Git for Windows follows a relative link from the wrong folder when the path has a backslash.
        const populated = startProgram("git", [...NEVER_STARTED, "rev-parse", "--resolve-git-dir", ".git"], {
            cwd: path, env: environmentOfNoRepository(), encoding: "utf-8",
        });
        if (populated.error) throw populated.error;
        if (populated.status !== 0) return [];
        const { own, refused } = observeRepositorySettings(path, environmentOfNoRepository(), common, `${prefix}${name}: `);
        return [...refusedFilters(own, refused), ...refusedSubmoduleFilters(path, common, `${prefix}${name}/`)];
    });
}

/** Settings for Git and for every Git that it starts. Through the environment, because a name can contain `=`. */
function withSettings(env: NodeJS.ProcessEnv, settings: [name: string, value: string][]): NodeJS.ProcessEnv {
    const result = { ...env };
    let count = Number(env.GIT_CONFIG_COUNT) || 0;
    for (const [name, value] of settings) {
        result[`GIT_CONFIG_KEY_${count}`] = name;
        result[`GIT_CONFIG_VALUE_${count++}`] = value;
    }
    return count ? { ...result, GIT_CONFIG_COUNT: String(count) } : result;
}
function withoutFilters(env: NodeJS.ProcessEnv, names: string[]): NodeJS.ProcessEnv {
    return withSettings(env, [...new Set(names)].flatMap(name =>
        ([["clean", ""], ["smudge", ""], ["process", ""], ["required", "false"]] as const).map(([setting, value]): [string, string] => [`filter.${name}.${setting}`, value])));
}
/** `worktree add` needs the real settings, because it writes some of them into the new folder. */
function withoutSettingHooks(env: NodeJS.ProcessEnv, own: readonly Setting[]): NodeJS.ProcessEnv {
    const names = own.flatMap(([key]) => /^hook\.(.+)\.[^.]+$/s.exec(key)?.[1] ?? []);
    return withSettings(env, [...new Set([...HOOK_EVENTS, ...names])].map((name): [string, string] => [`hook.${name}.enabled`, "false"]));
}
/** Packages have paths beyond the usual limit of Windows. */
const withLongPaths = (env: NodeJS.ProcessEnv) => process.platform === "win32" ? withSettings(env, [["core.longpaths", "true"]]) : env;

/**
 * Every Git call of `worktree.ts` goes through here. A session in a container can write the settings and hooks of a repository,
 * and Git would start the programs they name on the host. The rule of git/adapters/settings.ts applies: without hooks, and
 * without commands that the user has not allowed. The page also comes here, without asking.
 */
export const hostGit = ((command: string, args: string[], options: GitOptions = {}) => {
    if (command !== "git") return startProgram(command, args, options);
    // The lists of a large repository outgrow the usual 1 MB, and a cut list would look like a failed command.
    options = { maxBuffer: Number.POSITIVE_INFINITY, ...options } as GitOptions;
    const env = withoutCommandAddresses({ ...(options.env ?? process.env) });
    const start = (environment: NodeJS.ProcessEnv) =>
        startProgram("git", [...NEVER_STARTED, ...args], { ...options, env: withLongPaths(environment.GIT_DIR ? { ...environment, GIT_DIR: namedFrom(resolve(options.cwd ?? "."), environment.GIT_DIR) } : environment) });
    const isFree = isIn(PROGRAM_FREE_COMMANDS, args), writes = changes(args);
    // A missing object would otherwise be fetched, with the programs that the settings name.
    const local = { ...env, GIT_ALLOW_PROTOCOL: "", GIT_NO_LAZY_FETCH: "1" };
    if (isFree && !writes) return start(local);
    const located = startProgram("git", [...NEVER_STARTED, "rev-parse", "--git-dir", "--git-common-dir"], { cwd: options.cwd, env, encoding: "utf-8" });
    if (located.error || located.status !== 0) return located;
    const cwd = resolve(options.cwd ?? ".");
    const directories = located.stdout.replace(/\r?\n$/, "").split(/\r?\n/).map((path) => resolve(cwd, path));
    if (directories.length !== 2) throw new Error(`Unable to locate the Git directory of '${cwd}'.`);
    const [directory, common] = directories;
    const main = realpathSync(common), own = realpathSync(directory);
    if (!isOwnDirectory(own, main)) return failure(`fatal: ${shown(directory)} names another Git directory, as only the one of a working copy may. Delete the file commondir in it.\n`);
    const stray = writes ? strayIn({ commonDir: main, gitDir: own }) : undefined;
    if (stray) return failure(stray.to === undefined
        ? `fatal: Git cannot safely write here: ${shown(stray.path)}. Delete it or put a real file in its place.\n`
        : `fatal: Git would change files outside of this repository through the link ${shown(stray.path)} to ${shown(stray.to)}. If you want that, make a change in the Git panel of CCC and allow the link there. Otherwise delete it.\n`);
    const { own: settings, refused } = observeRepositorySettings(cwd, env, common);
    if (isFree) return start(withoutSettingHooks(local, settings));
    const filters = refusedFilters(settings, refused);
    if (args[0] === "checkout" && filters.length > 0) {
        console.warn(`[ccc] The settings of this repository name filters that you have not allowed. Files were created without them: ${
            filters.map(shown).join(", ")}. Allow them in the Git panel of CCC, then create the workspace again.`);
    }
    const entersSubmodules = ["add", "commit", "status", "submodule"].includes(args[0]) && !args.includes("--ignore-submodules=all");
    const guarded = withoutFilters(LOCAL_COMMANDS.has(args[0]) ? local : env, entersSubmodules ? refusedSubmoduleFilters(cwd, common) : []);
    // This one writes settings, so it needs the real file.
    if (args[0] === "submodule") return start(withoutFilters(guarded, filters));
    // A command that is added from now on has no effect either.
    const view = { ...guarded, ...viewOf({ directory, common }, cwd, settings, refused) };
    return start(args[0] === "checkout" ? withSettings(view, [withoutSubmodules.split("=") as [string, string]]) : view);
}) as typeof startProgram;

/** Before a command that is nothing without Git. Otherwise its first question would fail with the words of the system. */
export function requireGit(): void {
    // The question is about the program, so it is asked where no repository can be: the folder of the user may be one that Git must not enter.
    const { error, status, stderr } = startProgram("git", ["--version"], { cwd: dirname(process.execPath), encoding: "utf-8", stdio: ["ignore", "ignore", "pipe"], timeout: 15_000, killSignal: "SIGKILL" });
    if (error && missing(error)) throw new CccError("git-missing", "Workspaces need Git, which was not found on PATH. Nothing was changed. Install it from https://git-scm.com/downloads, then run the same command again.");
    if (!error && status === 0) return;
    const said = (stderr ?? "").trim().split(/\r?\n/)[0].slice(0, 300) || error?.message;
    throw new CccError("git-failed", `Workspaces need Git, which is installed but does not run${said ? ` (${said})` : ""}. Nothing was changed. `
        + "Check it with: git --version. If that fails as well, install Git again, then run the same command again.");
}
