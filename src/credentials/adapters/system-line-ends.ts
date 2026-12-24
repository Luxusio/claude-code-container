import { spawnSync } from "child_process";
import { homedir } from "os";
import { hostProgram } from "@ccc/device-lab/program-search.js";

/** Git for Windows keeps the ends of lines in the settings of the computer. Without them Git in the container would
 *  see every file of a usual Windows checkout as changed, and commit all of them with other ends.
 *  The answer is a part of a Git configuration, empty if there is nothing to hand on. */
export function systemLineEnds(): string {
    if (process.platform !== "win32") return "";
    const asked = spawnSync(hostProgram("git"), ["config", "--system", "--get-regexp", "^core\\.(autocrlf|eol|safecrlf)$"],
        { cwd: homedir(), encoding: "utf8", timeout: 10000, windowsHide: true });
    const lines = asked.status !== 0 ? [] : asked.stdout.split(/\r?\n/)
        .flatMap(line => /^core\.(autocrlf|eol|safecrlf) (true|false|input|lf|crlf|native|warn)$/.exec(line)?.slice(1, 3).join(" = ") ?? []);
    return lines.length ? "[core]\n" + lines.map(line => "\t" + line + "\n").join("") : "";
}
