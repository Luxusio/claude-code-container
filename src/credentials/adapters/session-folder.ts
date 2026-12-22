import { sessionFolders } from "../domain/session-folder.js";
import type { Tool } from "./login.js";

// Shell scripts for the private folder of one session inside a container. Their arguments are always:
// $1 the folder in shared memory with the login, $2 the folder of the session, $3 where the shared folders are.

const gemini = "/home/ccc/.gemini", cli = ".gemini/antigravity-cli";
/** Name of the login inside $1. */
export const secret = "credential";
/** The CLI finds its login here, below the session folder. */
export const loginFiles: Record<Tool, string> = {agy:cli + "/antigravity-oauth-token",claude:".credentials.json",codex:"auth.json"};

/** Skips names that end with the session. Whatever holds a socket or pipe belongs to a running process, which can use another account. */
const skipEnded = (tool: Tool) => `case "$n" in ${sessionFolders[tool].ended.join("|")}) continue;; esac; `
    + `if [ -n "$(/usr/bin/find -H "$f" -maxdepth 2 '(' -type s -o -type p ')' 2>/dev/null)" ]; then continue; fi; `;

/** Links what the profile already has, unless the session folder has its own. Hidden files are never settings here. */
const link = (from: string, to: string, tool: Tool) => `for f in ${from}/*; do n="\${f##*/}"; `
    + `if [ ! -e "$f" ] || [ -e "${to}/$n" ] || [ -L "${to}/$n" ]; then continue; fi; `
    + skipEnded(tool)
    + `/bin/ln -s "$f" "${to}/$n"; done`;

/** Name of a copy that is not complete yet. The profile is shared with other containers, so it has the ID of the session. */
const partial = (folder: string) => ".ccc-keep-${" + folder.replace("$","") + "##*.ccc-session-}";
/** Exit code of a cleanup that could not copy everything. The session folder then still holds the only copy of the rest. */
export const unsaved = 29;
/** The opposite, at the end: moves what the CLI created itself. Nothing in the profile is replaced. Prints the names that the profile
 *  already has and sets `taken`. What could not be copied stays where it is and sets `unsaved`.
 *  Only for whoever holds the lock of the session folder: every incomplete copy of this session is then one that was broken off.
 *  An earlier CCC added a process number to its name. */
const keep = (from: string, to: string, tool: Tool, folder: string) => `p="${to}/${partial(folder)}"; /bin/rm -rf -- "$p" "$p"-*; `
    + `for f in ${from}/*; do n="\${f##*/}"; `
    + `if [ -L "$f" ] || [ ! -e "$f" ]; then continue; fi; `
    + skipEnded(tool)
    + `if [ -f "$f" ] && /usr/bin/cmp -s "$f" "${to}/$n"; then continue; fi; `
    + `if [ -e "${to}/$n" ] || [ -L "${to}/$n" ]; then echo "$n"; taken=1; continue; fi; `
    // Another file system, so the copy gets its name only when it is complete.
    + `if ! /bin/cp -RPp "$f" "$p"; then /bin/rm -rf -- "$p"; unsaved=1; continue; fi; `
    + `/bin/mv -nT "$p" "${to}/$n"; `
    // Moved. A later cleanup must not find it here again and take the one in the profile for another.
    + `if [ ! -e "$p" ]; then /bin/rm -rf -- "$f"; continue; fi; `
    + `/bin/rm -rf -- "$p"; `
    // Another session was faster, or the name could not be given.
    + `if [ -e "${to}/$n" ] || [ -L "${to}/$n" ]; then echo "$n"; taken=1; else unsaved=1; fi; done`;

/** One process at a time works on a session folder. The kernel ends the lock with the last program that has it, also a copy
 *  that outlives its shell. So nobody has to ask which process an incomplete copy belongs to. */
const locked = (folder: string, how: string, work: string) => `if [ -d "${folder}" ]; then ( ${how} || exit 1; ${work} ) 9<"${folder}"; fi`;

const keepAll = (tool: Tool, folder: string, store: string) => tool === "agy"
    ? keep(`"${folder}/.gemini"`,gemini,tool,folder) + "; " + keep(`"${folder}/${cli}"`,gemini + "/antigravity-cli",tool,folder)
    : keep(`"${folder}"`,store,tool,folder);

/** For whoever holds the lock. A CLI may have replaced the link to its login with a file, which must not stay with unsaved work. */
const finish = (tool: Tool, folder: string, work: string) => `unsaved=; /bin/rm -f -- "${folder}/${loginFiles[tool]}"; ${work}`
    + `if [ -n "$unsaved" ]; then exit ${unsaved}; fi; `;

/** Each kind of session folder is recognized by a link that every one of them has. Its target tells where the shared folders are. */
const recognized: Record<Tool, string> = {agy:cli + "/conversations",claude:"projects",codex:"sessions"};
/** Lines of `retryEarlier` that end what it says about one folder. No file name has a slash. */
export const stillUnsaved = "/unsaved", asksToRemove = "/remove";
/** Moves the work of earlier sessions. A container that was stopped keeps the folders of its sessions, but not their logins.
 *  Runs beside the new session, which must not wait for it: how long it takes depends on what the earlier ones left.
 *  Before it removes work whose name the profile has by now, it prints the names and waits for a line that says that they
 *  were shown. Without one the folder stays for the next start. */
export const retryEarlier = "umask 077; set +e; "
    + 'for d in /home/ccc/.ccc-session-*; do if [ -d "/dev/shm/ccc-login-${d##*.ccc-session-}" ]; then continue; fi; '
    // Another start may do the same right now. It needs no help.
    + locked("$d","/usr/bin/flock -n 9","taken=; " + (["claude","codex","agy"] as const).map(tool => `if [ -L "$d/${recognized[tool]}" ]; then `
        + `s="$(/usr/bin/readlink "$d/${recognized[tool]}")"; s="\${s%/*}"; `
        + `${finish(tool,"$d",keepAll(tool,"$d","$s") + "; ")}fi; `).join("")
        + `if [ -n "$taken" ]; then echo ${asksToRemove}; read -r shown || exit 0; fi; /bin/rm -rf -- "$d"`)
    + `; if [ "$?" = ${unsaved} ]; then echo ${stillUnsaved}; fi; done`;

/** Creates the folder with links, so a credential write cannot reach the shared profile. */
export function prepareFolder(tool: Tool, shared: boolean): string {
    const {folders,files} = sessionFolders[tool];
    const inside = tool === "agy" ? "$2/" + cli : "$2";
    return [
        "umask 077",
        '/bin/mkdir "$1"; /bin/mkdir "$2"; /bin/mkdir -p "$3"',
        ...(tool === "agy" ? [`/bin/mkdir -p "${inside}"; /bin/ln -s /home/ccc/.local "$2/.local"`] : []),
        ...(tool === "codex" ? ['/bin/ln -s /home/ccc/.codex/packages "$2/packages"'] : []),
        // A link of the user to a folder that the container does not have. Only the conversations are worth refusing the session.
        `for d in ${folders.join(" ")}; do if [ "$d" != ${recognized[tool].split("/").at(-1)} ] && [ -L "$3/$d" ] && [ ! -e "$3/$d" ]; then continue; fi; `
            + `/bin/mkdir -p "$3/$d"; /bin/ln -s "$3/$d" "${inside}/$d"; done`,
        ...(files.length ? [`for f in ${files.join(" ")}; do /bin/ln -s "$3/$f" "$2/$f"; done`] : []),
        ...(tool !== "agy" ? [link('"$3"',"$2",tool)] : []),
        ...(tool === "agy" && shared ? ['if [ -e /home/ccc/.agents ]; then /bin/ln -s /home/ccc/.agents "$2/.agents"; fi',
            link(gemini,"$2/.gemini",tool),link(gemini + "/antigravity-cli",inside,tool)] : []),
        `/bin/ln -s "$1/${secret}" "$2/${loginFiles[tool]}"`,
    ].join("; ");
}

/** Removes the login at once, keeps what the CLI created, then removes everything. Until then the folder in shared memory
 *  tells other sessions that this one is still being cleaned up. Can run twice, also at the same time. Fails if something is left:
 *  with `unsaved` if it is work that could not be copied. The next start of a session in this container tries that again.
 *  If nobody reads the names that it prints, it also leaves such work to that start, which can show them. */
export function endFolder(tool: Tool, shared: boolean, read = true): string {
    const kept = tool === "agy" && !shared ? "" : "taken=; " + keepAll(tool,"$2","$3") + "; "
        + (read ? "" : 'if [ -n "$taken" ]; then unsaved=1; fi; ');
    return ["set +e",`/bin/rm -f -- "$1/${secret}" "$1"/.pending-*`,
        locked("$2","/usr/bin/flock 9",finish(tool,"$2",kept) + '/bin/rm -rf -- "$2"'),"ended=$?",
        '/bin/rm -rf -- "$1"',`if [ "$ended" = ${unsaved} ]; then exit ${unsaved}; fi`,'[ ! -e "$1" ] && [ ! -e "$2" ]'].join("; ");
}
