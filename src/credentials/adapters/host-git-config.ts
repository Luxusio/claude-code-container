import { spawnSync } from "child_process";
import { hostProgram } from "@ccc/device-lab/program-search.js";
import { gitSigningKeyRewriteShell } from "./ssh-material.js";

export const stagedGitConfig = "/tmp/ccc-host-gitconfig";
/** The settings of this computer inside a container. CCC writes them again at every start. */
const installed = "/usr/local/lib/ccc/host-gitconfig", own = "/home/ccc/.gitconfig";

/** Puts the staged settings in their place. The ones of the container include them, come later and win, so nothing that was set there is lost.
 *  Settings that Git cannot read change nothing. */
export const gitConfigInstallShell = [
    "set -e",
    `trap 'rm -f ${stagedGitConfig} ${installed}.next ${own}.next' EXIT`,
    `git config --file ${stagedGitConfig} --list >/dev/null`,
    `git config --file ${stagedGitConfig} --add safe.directory '*'`,
    gitSigningKeyRewriteShell(),
    "mkdir -p /usr/local/lib/ccc",
    "umask 077",
    `cp ${stagedGitConfig} ${installed}.next`,
    `chown ccc:ccc ${installed}.next`,
    `mv -f ${installed}.next ${installed}`,
    `if ! git config --file ${own} --get-all include.path 2>/dev/null | grep -qxF ${installed}; then`,
    // An earlier CCC copied the settings of the computer there. Whatever else it holds was set in the container.
    `  if [ -s ${own} ]; then`,
    `    known=$(git config --file ${installed} --list)`,
    `    if ! found=$(git config --file ${own} --list) || printf '%s\\n' "$found" | grep -qvxF -e "$known"; then`,
    `      cp ${own} ${own}.ccc-earlier; chown ccc:ccc ${own}.ccc-earlier`,
    "    fi",
    "  fi",
    `  printf '# The settings of your computer. What you set here stays in this container and wins.\\n[include]\\n\\tpath = ${installed}\\n' > ${own}.next`,
    `  chown ccc:ccc ${own}.next`,
    `  mv -f ${own}.next ${own}`,
    "fi",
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
