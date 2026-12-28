import { execFile } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, relative } from "node:path";
import { cccHome } from "../../home-layout.js";
import { featureDirectory } from "../../server/adapters/json-store.js";
import type { LoginItem } from "../ports/system.js";
import { lessMemory, nodeProgram, serverProcess } from "./installation.js";

/** Where Docker or Podman is, and which of them the user chose. */
const ofContainers = ["CCC_RUNTIME","CCC_RUNTIME_SOCKET","CCC_DOCKER_SOCKET","DOCKER_CONTEXT","DOCKER_HOST","DOCKER_CONFIG","DOCKER_TLS","DOCKER_TLS_VERIFY","DOCKER_CERT_PATH",
    "DOCKER_API_VERSION","CONTAINER_HOST","CONTAINER_CONNECTION","CONTAINER_SSHKEY"];
/** Where the CLIs keep their conversations and settings. */
const ofTools = ["CLAUDE_CONFIG_DIR","CODEX_HOME","GEMINI_CLI_HOME","OPENCODE_DB","XDG_CONFIG_HOME","XDG_DATA_HOME"];
const places = [...ofContainers,...ofTools];
/** A session of CCC gives its programs the folder of its account. A server that was started in there must not keep that one for ever. */
const isOwn = (path: string) => { const way = relative(cccHome(),path); return way === "" || !way.startsWith("..") && !isAbsolute(way); };
const label = "claude-code-container.server";
const program = /<key>ProgramArguments<\/key>\s*<array>\s*<string>([^<]*)<\/string>/;
const unescape = (text: string) => text.replace(/&lt;/g,"<").replace(/&gt;/g,">").replace(/&amp;/g,"&");
const escape = (text: string) => text.replace(/[&<>]/g,c => ({"&":"&amp;","<":"&lt;",">":"&gt;"})[c]!);

/** launchd adds to it whatever a server says that it started. */
export const loginLog = () => join(featureDirectory("system"),"login.log");

const text = (value: string) => "<string>" + escape(value) + "</string>";
/** Nothing else is copied than what names a place, because the environment may hold keys. */
const kept = (names: string[], environment: NodeJS.ProcessEnv) => names.flatMap(name => {
    const value = environment[name];
    return value && !(ofTools.includes(name) && isOwn(value)) ? ["<key>" + name + "</key>" + text(value)] : [];
});

function launchAgent(entry: string, environment: NodeJS.ProcessEnv) {
    // launchd offers only the system programs. Without the user's PATH no installed CLI would be found.
    return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key>${text(label)}
<key>ProgramArguments</key><array>${[nodeProgram(environment.PATH),lessMemory,serverProcess(entry),"serve"].map(text).join("")}</array>
<key>EnvironmentVariables</key><dict>${kept(["PATH","LANG",...places],environment).join("")}</dict>
<key>WorkingDirectory</key>${text(homedir())}
<key>RunAtLoad</key><true/>
<key>StandardErrorPath</key>${text(loginLog())}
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
            if (!content.includes(text(serverProcess(entry)))) return "other";
            // A failure rejects: whether the user turned it off is not known then.
            const line = (await run("print-disabled",domain)).split("\n").find(l => l.includes('"' + label + '"')) ?? "";
            if (/=> (disabled|true)\s*$/.test(line)) return "blocked";
            // Version managers remove the folder of an earlier Node.js.
            const node = program.exec(content)?.[1];
            if (node && !existsSync(unescape(node))) return "stale";
            // Saved by an earlier version, or before the user moved something. A server that was started at login knows only what is saved.
            return kept(places,environment).every(one => content.includes(one)) ? "on" : "outdated";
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
