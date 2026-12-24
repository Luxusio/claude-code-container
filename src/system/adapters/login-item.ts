import { execFile } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { featureDirectory } from "../../server/adapters/json-store.js";
import type { LoginItem } from "../ports/system.js";
import { lessMemory, nodeProgram, serverProcess } from "./installation.js";

const label = "claude-code-container.server";
const program = /<key>ProgramArguments<\/key>\s*<array>\s*<string>([^<]*)<\/string>/;
const unescape = (text: string) => text.replace(/&lt;/g,"<").replace(/&gt;/g,">").replace(/&amp;/g,"&");
const escape = (text: string) => text.replace(/[&<>]/g,c => ({"&":"&amp;","<":"&lt;",">":"&gt;"})[c]!);

function launchAgent(entry: string, environment: NodeJS.ProcessEnv) {
    const text = (value: string) => "<string>" + escape(value) + "</string>";
    // launchd offers only the system programs. Without the user's PATH no installed CLI would be found.
    // Nothing else is copied, because the environment may hold keys.
    const kept = Object.entries({PATH:environment.PATH,LANG:environment.LANG}).filter((e): e is [string,string] => !!e[1]);
    return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key>${text(label)}
<key>ProgramArguments</key><array>${[nodeProgram(environment.PATH),lessMemory,serverProcess(entry),"serve"].map(text).join("")}</array>
<key>EnvironmentVariables</key><dict>${kept.map(([key,value]) => "<key>" + key + "</key>" + text(value)).join("")}</dict>
<key>WorkingDirectory</key>${text(homedir())}
<key>RunAtLoad</key><true/>
<key>StandardErrorPath</key>${text(join(featureDirectory("system"),"login.log"))}
</dict></plist>
`;
}

/** macOS starts every file of ~/Library/LaunchAgents at the next login. Nothing is loaded now:
 *  the running server continues, and turning this off never ends it. */
export function launchdLogin(entry: string, options: {launchctl?: string; environment?: NodeJS.ProcessEnv} = {}): LoginItem {
    const {launchctl = "/bin/launchctl",environment = process.env} = options;
    const folder = () => join(homedir(),"Library","LaunchAgents"), file = () => join(folder(),label + ".plist");
    const domain = "gui/" + process.getuid?.();
    const run = (...args: string[]) => new Promise<string>((done,fail) => {
        execFile(launchctl,args,{timeout:5000},(error,stdout) => error ? fail(error) : done(stdout));
    });
    function saved() {
        try { return lstatSync(file()).isFile() ? readFileSync(file(),"utf8") : undefined; }
        catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined; throw error; }
    }
    return {
        async state() {
            const content = saved();
            if (content === undefined) return "off";
            if (!content.includes("<string>" + escape(serverProcess(entry)) + "</string>")) return "other";
            // A failure rejects: whether the user turned it off is not known then.
            const line = (await run("print-disabled",domain)).split("\n").find(l => l.includes('"' + label + '"')) ?? "";
            if (/=> (disabled|true)\s*$/.test(line)) return "blocked";
            // Version managers remove the folder of an earlier Node.js.
            const node = program.exec(content)?.[1];
            return node && !existsSync(unescape(node)) ? "stale" : "on";
        },
        async set(on) {
            if (!on) return rmSync(file(),{force:true});
            const next = file() + "." + process.pid;
            mkdirSync(folder(),{recursive:true,mode:0o700});
            writeFileSync(next,launchAgent(entry,environment),{mode:0o600,flush:true});
            renameSync(next,file());
            // Undoes an earlier `launchctl disable`. If that fails, state() still reports it.
            await run("enable",domain + "/" + label).catch(() => undefined);
        },
    };
}

/** Undefined where CCC cannot do this yet. Windows needs a logon task and Linux a systemd user unit. */
export const loginItem = (entry: string): LoginItem | undefined => process.platform === "darwin" ? launchdLogin(entry) : undefined;
