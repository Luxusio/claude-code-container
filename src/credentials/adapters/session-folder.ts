import { antigravityLogins, sessionFolders } from "../domain/session-folder.js";
import type { Tool } from "./login.js";

// Shell scripts for what an earlier CCC left in containers. It gave each session with a connected account a private folder there, because it
// handed the login over itself. Now every session works in its profile, and nothing makes such a folder any more.
// Work of a session is never deleted: it moves into the
// profile, under its own name or under a second one in `ccc-kept`. An interruption at any step leaves the source or the
// finished copy, and the next run goes on from there. So whatever these scripts print is information, not a question.
// Antigravity had no folder per session: it takes its folder from HOME, so all sessions of an account shared one home.

const home = "/home/ccc", gemini = home + "/.gemini", cli = ".gemini/antigravity-cli";
type FolderTool = Exclude<Tool, "agy">;
/** The CLI finds its login here, below the session folder. */
const loginFiles: Record<Tool, string> = {agy:cli + "/antigravity-oauth-token",claude:".credentials.json",codex:"auth.json"};
/** Exit code of a cleanup that could not copy everything. The session folder then still holds the only copy of the rest. */
const unsaved = 29;
/** Starts a line with the path of a hidden file that stays in the container, because it can hold a login. */
export const leftOut = "/left-out";

const tools = ["claude","codex"] as const;
/** Each kind of session folder is recognized by a link that every one of them has. Its target tells where the shared folders are. */
const recognized: Record<FolderTool, string> = {claude:"projects",codex:"sessions"};
/** The home of the Antigravity sessions of one account, below the folder that the container keeps per account. */
const accountHome = "home";
/** Folder in shared memory that all Antigravity sessions of one account use. It has one mark per session. */
const accountMemory = "/dev/shm/ccc-login-";

const holdsPipes = (path: string) => `[ -n "$(/usr/bin/find -H "${path}" -maxdepth 2 '(' -type s -o -type p ')' 2>/dev/null)" ]`;
const skipEnded = (tool: Tool) => `case "$n" in ${sessionFolders[tool].ended.join("|")}) continue;; esac; `;

// A folder without write permission cannot be emptied.
const wipe = 'wipe() { if [ ! -e "$1" ] && [ ! -L "$1" ]; then return; fi; '
    + 'if [ -d "$1" ] && [ ! -L "$1" ]; then /bin/chmod -R u+rwX "$1" 2>/dev/null; fi; /bin/rm -rf -- "$1"; }';

/** Shell functions. They use $id, the name of the session, and $over, a name outside its folder for what nobody needs any more. */
const functions = [
    wipe,
    // One rename, so nobody finds half of it at its old place and takes that for work.
    'discard() { wipe "$over"; /bin/mv -fT "$1" "$over"; wipe "$over"; }',
    'copy() { /bin/cp -RPp "$1" "$2"; }',
    // $1 what to move, $2 its folder in the profile or nothing if it has none, $3 the folder for a second name,
    // $4 not empty: only the newest version stays there, $5 another name, $6 what copies it, $7 what takes the source away at the end.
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
        'if [ -e "$p" ] || ! /bin/mkdir -p "${p%/*}" || ! "${6:-copy}" "$1" "$p"; then wipe "$p"; unsaved=1; return; fi',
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
        '"${7:-discard}" "$1"',
        'if [ "$place" != "$2" ]; then echo "$place/$n"; fi',
    ].join("; ") + "; }",
].join("; ") + "; ";

/** Moves what the CLI created itself. Links lead to the profile already. */
function keep(tool: FolderTool): string {
    const {rewritten} = sessionFolders[tool];
    const copy = "$store/.ccc-keep-$id";
    // An earlier CCC added a process number to the name of a copy.
    return `for p in "${copy}" "${copy}"-*; do wipe "$p"; done; for f in "$session"/*; do n="\${f##*/}"; `
        + 'if [ -L "$f" ] || [ ! -e "$f" ] || [ -S "$f" ] || [ -p "$f" ]; then continue; fi; '
        + skipEnded(tool)
        + `case "$n" in ${rewritten.join("|")}) save "$f" "$store" "$store/ccc-kept/latest" newest; continue;; esac; `
        + 'save "$f" "$store" "$store/ccc-kept/$id"; done; ';
}

const named = `id="\${session##*.ccc-session-}"; over="${home}/.ccc-over-$id"; `;
/** For whoever holds the lock. A CLI may have replaced the link to its login with a file, which must not stay with unsaved work.
 *  Every incomplete copy of this session is one that was broken off. */
const finish = (tool: FolderTool) => `unsaved=; /bin/rm -f -- "$session/${loginFiles[tool]}"; ` + keep(tool)
    + `if [ -n "$unsaved" ]; then exit ${unsaved}; fi; discard "$session"; `;

/** One process at a time works on a session folder. The kernel ends the lock with the last program that has it, also a copy
 *  that outlives its shell. So nobody has to ask which process an incomplete copy belongs to. */
const locked = (how: string, work: string) => `if [ -d "$session" ]; then ( ${how} || exit 1; ${work} ) 9<"$session"; fi`;

/** Removes every login from the home $h of an Antigravity account, whichever program wrote it. For when no session of the account runs. */
const forgetLogins = `forget_logins() { for l in "$h"/.gemini/* "$h"/.gemini/.* "$h/${cli}"/* "$h/${cli}"/.*; do `
    + `case "\${l##*/}" in .|..) ;; ${antigravityLogins.join("|")}) wipe "$l";; esac; done; }; `;

/** The settings files of Antigravity belong to the profile. A CLI that saves by rename replaces the link in $h with a file. When no
 *  session runs ($others is empty), that file goes to the profile, unless somebody else changed the one there meanwhile: then both stay.
 *  $1 the file below .gemini, $2 a copy of what the profile had at the last look. Without that copy this home does not use the profile. */
const settleFile = "settle_file() { " + [
    `own="$h/.gemini/$1"; shared="${gemini}/$1"`,
    'if [ ! -e "$2" ]; then return 0; fi',
    'if [ -z "$others" ] && [ -f "$own" ] && [ ! -L "$own" ] && [ ! -L "$shared" ]; then '
        + 'if /usr/bin/cmp -s "$own" "$shared"; then /bin/rm -f -- "$own"; '
        + 'elif [ ! -e "$shared" ] || /usr/bin/cmp -s "$shared" "$2"; then '
        // The profile is another file system, so the copy gets its name only when it is complete.
        + 'if new="$(/usr/bin/mktemp "${shared%/*}/.ccc-keep-XXXXXX")"; then '
        + 'if /bin/cp -p "$own" "$new" && /bin/mv -fT "$new" "$shared"; then /bin/rm -f -- "$own"; else /bin/rm -f -- "$new"; fi; fi; fi; fi',
    'if [ ! -e "$own" ] && [ ! -L "$own" ]; then '
        // A link of the user to a place that the container does not have. Through it, the CLI could not write the file.
        + 'if [ ! -e "$shared" ] && { [ -L "$shared" ] || [ ! -d "${shared%/*}" ]; }; then return 0; fi; '
        + '/bin/ln -s "$shared" "$own" || return 0; fi',
    'if [ ! -L "$own" ]; then return 0; fi',
    'if [ -e "$shared" ]; then /bin/cp "$shared" "$2" || :; else : > "$2"; fi',
].join("; ") + "; }; ";
/** The copies are beside the short name of the home, so they are no work of the account. */
const seenFile = (name: string, file: string) => `"${name}-${file.replaceAll("/", "-")}"`;
const settle = (name: string) => sessionFolders.agy.files.map(file => `settle_file "${file}" ${seenFile(name,file)}`).join("; ");

/** Does not end when nobody reads what it prints. */
const prelude = "umask 077; set +e; trap '' PIPE; " + functions;

/** Moves the work of earlier sessions. A container that was stopped keeps the folders of its sessions, but not their logins.
 *  Runs beside the new session, which must not wait for it: how long it takes depends on what the earlier ones left. */
export const retryEarlier = prelude + forgetLogins
    + `for over in ${home}/.ccc-over-*; do wipe "$over"; done; `
    + `for session in ${home}/.ccc-session-*; do ${named}if [ -d "/dev/shm/ccc-login-$id" ]; then continue; fi; `
    // Another start may do the same right now. It needs no help.
    + locked("/usr/bin/flock -n 9",tools.map(tool => `if [ -L "$session/${recognized[tool]}" ]; then `
        + `store="$(/usr/bin/readlink "$session/${recognized[tool]}")"; store="\${store%/*}"; ${finish(tool)}exit 0; fi; `).join("")
        // A session that never started has no file. For any other the profile is unknown, so its folder stays in the container.
        + `if [ -z "$(/usr/bin/find "$session" -type f)" ]; then discard "$session"; exit 0; fi; `
        + Object.values(loginFiles).map(file => `/bin/rm -f -- "$session/${file}"; `).join("")
        + `/bin/mkdir -p "${home}/ccc-kept"; if /bin/mv -nT "$session" "${home}/ccc-kept/$id"; then echo "${home}/ccc-kept/$id"; fi`)
    + "; done; "
    // Programs can have put logins of their own there. No session of that account runs.
    + `for f in ${home}/.ccc-mac-*; do if [ -d "$f/${accountHome}" ]; then `
        + `( /usr/bin/flock 9; if [ ! -d "${accountMemory}\${f##*.ccc-mac-}" ]; then `
        + `h="$f/${accountHome}"; forget_logins; fi ) 9<"$f"; fi; done`;

/** Removes links that CCC made in the home $h of an Antigravity account. The user's own ones stay. $1 not empty: only those without a target. */
const unlinkHome = `unlink_home() { for l in "$h/.local" "$h/.agents" "$h"/.gemini/* "$h/${cli}"/*; do if [ ! -L "$l" ]; then continue; fi; `
    + `case "$(/usr/bin/readlink "$l")" in "\${h%/*}"/*|${gemini}/*|${home}/.local|${home}/.agents|/dev/shm/*) ;; *) continue;; esac; `
    + 'if [ -z "$1" ] || [ ! -e "$l" ]; then /bin/rm -f -- "$l"; fi; done; }; ';

/** Names in the folder $f of an account and in its home $h that can hold a login. Every container can read the place of the copy
 *  on this computer, so they stay in this one. */
const hidden = `'(' -path "$f/.*" -o -path "$h/.*" ! -path "$h/.gemini" ! -path "$h/.gemini/*" `
    + `-o -path "$h/.gemini/.*" -o -path "$h/${cli}/.*" ')'`;

const accountFunctions = [
    // Copies the folder $1 to the new name $2 without the hidden names. A pattern with * does not match them.
    'copy_shown() { /bin/mkdir "$2" || return 1; for c in "$1"/* "$h/.gemini"; do ' + [
        'if [ "${c%/*}" != "$1" ]; then continue; fi',
        'if [ ! -e "$c" ] && [ ! -L "$c" ]; then continue; fi',
        `case "$c" in "$h"|"$h/.gemini"|"$h/${cli}") if [ -d "$c" ] && [ ! -L "$c" ]; then `
            + 'copy_shown "$c" "$2/${c##*/}" || return 1; continue; fi;; esac',
        '/bin/cp -RPp "$c" "$2/" || return 1',
    ].join("; ") + "; done; }",
    // Only for a folder whose copy is complete. One rename, so a home either has all its files or is not there.
    "set_aside() { " + [
        `if [ -z "$(/usr/bin/find "$1" ${hidden} -prune -print)" ]; then discard "$1"; return; fi`,
        `aside="${home}/.ccc-hidden-\${1##*.ccc-mac-}"`,
        'while [ -e "$aside" ]; do aside="$aside-more"; done',
        '/bin/mv -nT "$1" "$aside"',
        'if [ -e "$1" ]; then return; fi',
        'f="$aside"; h="$f/' + accountHome + '"',
        `/usr/bin/find "$f" ${hidden} -prune -print | /usr/bin/sed 's|^|${leftOut}|'`,
    ].join("; ") + "; }",
].join("; ") + "; ";

/** For a container that is about to be removed: also what it keeps per account. $1 names the folder for it.
 *  If the copy fails, the container stays, so the files of the user stay where they are until it is complete. */
export const emptyContainer = unlinkHome + settleFile + accountFunctions + retryEarlier + `; id="$1"; over="${home}/.ccc-over-$id"; `
    + `for f in ${home}/.ccc-mac-*; do `
    // Its programs ended when it stopped, so nobody uses a socket any more, and not every file system can take one.
    + 'if [ ! -d "$f" ]; then continue; fi; /usr/bin/find "$f" \'(\' -type s -o -type p \')\' -exec /bin/rm -f \'{}\' +; '
    + `h="$f/${accountHome}"; others=; at="${home}/.ccc-agy-$(printf %.16s "\${f##*.ccc-mac-}")"; ${settle("$at")}; unlink_home; forget_logins; `
    + `if [ -z "$(/usr/bin/find "$f" ${hidden} -prune -o -type f -print)" ]; then set_aside "$f"; continue; fi; `
    + 'to=; if [ -d "$f/projects" ]; then to=.claude; elif [ -d "$f/sessions" ]; then to=.codex; elif [ -d "$f/conversations" ]; then to=.gemini; fi; '
    + `if [ -z "$to" ]; then continue; fi; to="${home}/$to/ccc-kept/$id"; `
    + 'save "$f" "" "$to" "" "account-${f##*.ccc-mac-}" copy_shown set_aside; done';
