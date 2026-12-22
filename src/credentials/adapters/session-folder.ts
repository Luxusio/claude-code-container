import { sessionFolders } from "../domain/session-folder.js";
import type { Tool } from "./login.js";

// Shell scripts for the private folder of one session inside a container. Work of a session is never deleted: it moves into the
// profile, under its own name or under a second one in `ccc-kept`. An interruption at any step leaves the source or the
// finished copy, and the next run goes on from there. So whatever these scripts print is information, not a question.

const home = "/home/ccc", gemini = home + "/.gemini", cli = ".gemini/antigravity-cli";
/** Name of the login inside the folder in shared memory. */
export const secret = "credential";
/** The CLI finds its login here, below the session folder. */
export const loginFiles: Record<Tool, string> = {agy:cli + "/antigravity-oauth-token",claude:".credentials.json",codex:"auth.json"};
/** Exit code of a cleanup that could not copy everything. The session folder then still holds the only copy of the rest. */
export const unsaved = 29;
/** Lines that are no path of kept work. Those start with /home. */
export const stillUnsaved = "/unsaved", loginRemoved = "/login-removed";

const tools = ["claude","codex","agy"] as const;
/** Each kind of session folder is recognized by a link that every one of them has. Its target tells where the shared folders are. */
const recognized: Record<Tool, string> = {agy:cli + "/conversations",claude:"projects",codex:"sessions"};
/** Link in the folder of an Antigravity session to the settings that it uses. */
const settings = ".ccc-gemini";
/** What the sessions of one Antigravity account left in their home, below the folder that the container keeps per account. */
const accountHome = "home";

const holdsPipes = (path: string) => `[ -n "$(/usr/bin/find -H "${path}" -maxdepth 2 '(' -type s -o -type p ')' 2>/dev/null)" ]`;
const skipEnded = (tool: Tool) => `case "$n" in ${sessionFolders[tool].ended.join("|")}) continue;; esac; `;

/** Links what the profile already has, unless the session folder has its own. Hidden files are never settings here.
 *  Whatever holds a socket or pipe belongs to a running process, which can use another account. */
const link = (from: string, to: string, tool?: Tool) => `for f in ${from}/*; do n="\${f##*/}"; `
    + `if [ ! -e "$f" ] || [ -e "${to}/$n" ] || [ -L "${to}/$n" ]; then continue; fi; `
    + (tool ? skipEnded(tool) : "")
    + `if ${holdsPipes("$f")}; then continue; fi; `
    + `/bin/ln -s "$f" "${to}/$n"; done`;

/** Shell functions. They use $id, the name of the session, and $over, a name outside its folder for what nobody needs any more. */
const functions = [
    // A folder without write permission cannot be emptied.
    'wipe() { if [ ! -e "$1" ] && [ ! -L "$1" ]; then return; fi; '
        + 'if [ -d "$1" ] && [ ! -L "$1" ]; then /bin/chmod -R u+rwX "$1" 2>/dev/null; fi; /bin/rm -rf -- "$1"; }',
    // One rename, so nobody finds half of it at its old place and takes that for work.
    'discard() { wipe "$over"; /bin/mv -fT "$1" "$over"; wipe "$over"; }',
    // $1 what to move, $2 its folder in the profile or nothing if it has none, $3 the folder for a second name,
    // $4 not empty: only the newest version stays there, $5 another name.
    // The profile is another file system, so the copy gets its name only when it is complete.
    "save() { " + [
        'n="${5:-${1##*/}}"; place="${2:-$3}"; p="$place/.ccc-keep-$id"; second="${1%/*}/.ccc-second/$n"',
        // Under its own name later sessions would share it, and with it a process of this account. The process is over.
        // The mark is there before the first of them is gone, so a cleanup that goes on later decides the same.
        `if ${holdsPipes("$1")}; then if ! /bin/mkdir -p "$second"; then unsaved=1; return; fi; `
            + `/usr/bin/find "$1" '(' -type s -o -type p ')' -exec /bin/rm -f '{}' +; fi`,
        'if [ -d "$second" ]; then place="$3"; fi',
        // A folder without write permission cannot move, and on Docker Desktop its copy in the profile cannot be filled.
        `/usr/bin/find "$1" -type d ! -perm -700 -exec /bin/chmod u+rwx '{}' ';'`,
        'wipe "$p"',
        'if [ -e "$p" ] || ! /bin/mkdir -p "${p%/*}" || ! /bin/cp -RPp "$1" "$p"; then wipe "$p"; unsaved=1; return; fi',
        "while :; do " + [
            '/bin/mkdir -p "$place"; /bin/mv -nT "$p" "$place/$n"',
            'if [ ! -e "$p" ]; then break; fi',
            'if [ ! -e "$place/$n" ] && [ ! -L "$place/$n" ]; then wipe "$p"; unsaved=1; return; fi',
            // Also what this session moved before it was interrupted.
            'if /usr/bin/diff -r --no-dereference "$p" "$place/$n" >/dev/null 2>&1; then wipe "$p"; break; fi',
            'if [ "$place" = "$2" ]; then place="$3"; continue; fi',
            'if [ -z "$4" ]; then place="$place-more"; continue; fi',
            'if [ "$p" -nt "$place/$n" ]; then /bin/mv -fT "$p" "$place/$n"; else wipe "$p"; place="$2"; fi',
            'if [ -e "$p" ]; then wipe "$p"; unsaved=1; return; fi',
            "break",
        ].join("; ") + "; done",
        'discard "$1"',
        'if [ "$place" != "$2" ]; then echo "$place/$n"; fi',
    ].join("; ") + "; }",
].join("; ") + "; ";

/** Moves what the CLI created itself. Links lead to the profile already. */
function keep(from: string, to: string, tool?: Tool, kept = to): string {
    const rewritten = tool ? sessionFolders[tool].rewritten : [];
    const copy = to + "/.ccc-keep-$id";
    // An earlier CCC added a process number to the name of a copy.
    return `for p in "${copy}" "${copy}"-*; do wipe "$p"; done; for f in "${from}"/*; do n="\${f##*/}"; `
        + 'if [ -L "$f" ] || [ ! -e "$f" ] || [ -S "$f" ] || [ -p "$f" ]; then continue; fi; '
        + (tool ? skipEnded(tool) : "")
        + (rewritten.length ? `case "$n" in ${rewritten.join("|")}) save "$f" "${to}" "${to}/ccc-kept/latest" newest; continue;; esac; ` : "")
        + `save "$f" "${to}" "${kept}/ccc-kept/$id"; done; `;
}
const keepAll = (tool: Tool) => tool === "agy"
    // An earlier CCC did not write the link.
    ? `g="$(/usr/bin/readlink "$session/${settings}")" || g=${gemini}; ` + keep("$session/.gemini","$g",tool)
        + keep(`$session/${cli}`,"$g/antigravity-cli",tool)
        // The home of the CLI, also with caches such as ~/go. It stays with the account, so later sessions use it again,
        // and CCC finds it before the container is removed.
        + keep("$session",`$store/${accountHome}`,undefined,"$g")
    : keep("$session","$store",tool);

const named = `id="\${session##*.ccc-session-}"; over="${home}/.ccc-over-$id"; `;
/** For whoever holds the lock. A CLI may have replaced the link to its login with a file, which must not stay with unsaved work.
 *  Every incomplete copy of this session is one that was broken off. */
const finish = (tool: Tool) => `unsaved=; /bin/rm -f -- "$session/${loginFiles[tool]}"; ` + keepAll(tool)
    + `if [ -n "$unsaved" ]; then exit ${unsaved}; fi; discard "$session"; `;

/** One process at a time works on a session folder. The kernel ends the lock with the last program that has it, also a copy
 *  that outlives its shell. So nobody has to ask which process an incomplete copy belongs to. */
const locked = (how: string, work: string) => `if [ -d "$session" ]; then ( ${how} || exit 1; ${work} ) 9<"$session"; fi`;

/** Does not end when nobody reads what it prints. */
const prelude = "umask 077; set +e; trap '' PIPE; " + functions;

/** Moves the work of earlier sessions. A container that was stopped keeps the folders of its sessions, but not their logins.
 *  Runs beside the new session, which must not wait for it: how long it takes depends on what the earlier ones left. */
export const retryEarlier = prelude
    + `for over in ${home}/.ccc-over-*; do wipe "$over"; done; `
    + `for session in ${home}/.ccc-session-*; do ${named}if [ -d "/dev/shm/ccc-login-$id" ]; then continue; fi; `
    // Another start may do the same right now. It needs no help.
    + locked("/usr/bin/flock -n 9",tools.map(tool => `if [ -L "$session/${recognized[tool]}" ]; then `
        + `store="$(/usr/bin/readlink "$session/${recognized[tool]}")"; store="\${store%/*}"; ${finish(tool)}exit 0; fi; `).join("")
        // A session that never started has no file. For any other the profile is unknown, so its folder stays in the container.
        + `if [ -z "$(/usr/bin/find "$session" -type f)" ]; then discard "$session"; exit 0; fi; `
        + tools.map(tool => `/bin/rm -f -- "$session/${loginFiles[tool]}"; `).join("")
        + `/bin/mkdir -p "${home}/ccc-kept"; if /bin/mv -nT "$session" "${home}/ccc-kept/$id"; then echo "${home}/ccc-kept/$id"; fi`)
    + `; if [ "$?" = ${unsaved} ]; then echo ${stillUnsaved}; fi; done`;

/** For a container that is about to be removed: also what it keeps per account. $1 names the folder for it. */
export const emptyContainer = retryEarlier + `; id="$1"; over="${home}/.ccc-over-$id"; for f in ${home}/.ccc-mac-*; do `
    + 'if [ ! -d "$f" ]; then continue; fi; if [ -z "$(/usr/bin/find "$f" -type f)" ]; then discard "$f"; continue; fi; '
    + 'to=; if [ -d "$f/projects" ]; then to=.claude; elif [ -d "$f/sessions" ]; then to=.codex; elif [ -d "$f/conversations" ]; then to=.gemini; fi; '
    + `if [ -z "$to" ]; then continue; fi; to="${home}/$to/ccc-kept/$id"; save "$f" "" "$to" "" "account-\${f##*.ccc-mac-}"; done`;

/** Creates the folder with links, so a credential write cannot reach the shared profile.
 *  $1 the folder in shared memory with the login, $2 the folder of the session, $3 where the shared folders are. */
export function prepareFolder(tool: Tool, shared: boolean): string {
    const {folders,files} = sessionFolders[tool];
    const inside = tool === "agy" ? "$2/" + cli : "$2";
    const own = shared ? gemini : "$3/.gemini";
    return [
        "umask 077",
        '/bin/mkdir "$1"; /bin/mkdir "$2"; /bin/mkdir -p "$3"',
        ...(tool === "agy" ? [`/bin/mkdir -p "${inside}"; /bin/ln -s ${home}/.local "$2/.local"; /bin/ln -s "${own}" "$2/${settings}"`] : []),
        ...(tool === "codex" ? [`/bin/ln -s ${home}/.codex/packages "$2/packages"`] : []),
        // A link of the user to a folder that the container does not have. Only the conversations are worth refusing the session.
        `for d in ${folders.join(" ")}; do if [ "$d" != ${recognized[tool].split("/").at(-1)} ] && [ -L "$3/$d" ] && [ ! -e "$3/$d" ]; then continue; fi; `
            + `/bin/mkdir -p "$3/$d"; /bin/ln -s "$3/$d" "${inside}/$d"; done`,
        ...(files.length ? [`for f in ${files.join(" ")}; do /bin/ln -s "$3/$f" "$2/$f"; done`] : []),
        ...(tool !== "agy" ? [link('"$3"',"$2",tool)] : []),
        ...(tool === "agy" && shared ? [`if [ -e ${home}/.agents ]; then /bin/ln -s ${home}/.agents "$2/.agents"; fi`] : []),
        // This folder is the home of the CLI. It also sees what earlier sessions of the account left there, and the home of the container.
        ...(tool === "agy" ? [link(`"${own}"`,"$2/.gemini",tool),link(`"${own}/antigravity-cli"`,inside,tool),
            link(`"$3/${accountHome}"`,"$2"),link(home,"$2")] : []),
        `/bin/ln -s "$1/${secret}" "$2/${loginFiles[tool]}"`,
    ].join("; ");
}

/** Removes the login at once, moves what the CLI created, then removes the rest. Until then the folder in shared memory
 *  tells other sessions that this one is still being cleaned up. Can run twice, also at the same time. Fails if something is left:
 *  with `unsaved` if it is work that could not be copied. The next start of a session in this container tries that again.
 *  Prints where it put work whose own name was taken. The arguments are those of `prepareFolder`. */
export function endFolder(tool: Tool): string {
    return [prelude + `/bin/rm -f -- "$1/${secret}" "$1"/.pending-*`,`if [ ! -e "$1/${secret}" ]; then echo ${loginRemoved}; fi`,
        `session="$2"; store="$3"; ${named}` + locked("/usr/bin/flock 9",finish(tool)),"ended=$?",
        '/bin/rm -rf -- "$1"',`if [ "$ended" = ${unsaved} ]; then exit ${unsaved}; fi`,'[ ! -e "$1" ] && [ ! -e "$2" ]'].join("; ");
}
