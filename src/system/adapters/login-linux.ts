import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { LoginItem } from "../ports/system.js";
import { keptPlaces } from "./login-places.js";
import { lastingPath, lessMemory, nodeProgram, serverProcess } from "./installation.js";

const unit = "ccc-server.service";
/** systemd reads backslashes, quotes and `%` everywhere, and `$` in commands. */
const quoted = (text: string) => '"' + text.replace(/[\\"]/g,"\\$&").replace(/%/g,"%%").replace(/\n/g,"\\n") + '"';
const word = (text: string) => quoted(text).replace(/\$/g,"$$$$");
/** systemd takes the first word of a command as it stands, so a path with `$` or a quote could not be the first one. The shell only becomes the
 *  program: `env` would take a path with `=` for a variable. */
const start = "/bin/sh -c " + word('exec "$0" "$@"');
const program = /^ExecStart=\/bin\/sh -c "(?:[^"\\]|\\.)*" "((?:[^"\\]|\\.)*)"/m;
const plain = (text: string) => text.replace(/\$\$/g,"$").replace(/%%/g,"%").replace(/\\(.)/g,"$1");

const lines = (environment: NodeJS.ProcessEnv) => keptPlaces(environment).map(([name,value]) => "Environment=" + quoted(name + "=" + value));
function service(entry: string, environment: NodeJS.ProcessEnv) {
    const variables = [["PATH",environment.PATH && lastingPath(environment.PATH)],["LANG",environment.LANG]].flatMap(([name,value]) => value ? ["Environment=" + quoted(name + "=" + value)] : []);
    // The terminals and the next server after an update are its children, and they go on when this process ends.
    return `[Unit]
Description=CCC server

[Service]
ExecStart=${start} ${[nodeProgram(environment.PATH),lessMemory,serverProcess(entry),"serve"].map(word).join(" ")}
WorkingDirectory=~
KillMode=process
${[...variables,...lines(environment)].join("\n")}

[Install]
WantedBy=default.target
`;
}

/** A unit of the user's own systemd, which starts it at the first login, also one over SSH. Nothing starts or ends now. */
export function systemdLogin(entry: string, {systemctl = "/usr/bin/systemctl",environment = process.env}: {systemctl?: string; environment?: NodeJS.ProcessEnv} = {}): LoginItem {
    const folder = () => join(homedir(),".config","systemd","user"), file = () => join(folder(),unit);
    const run = (...args: string[]) => new Promise<string>((done,fail) => {
        execFile(systemctl,["--user",...args],{timeout:10000},(error,stdout) => error ? fail(Object.assign(error,{stdout})) : done(stdout));
    });
    return {
        async state() {
            if (!existsSync(file())) return "off";
            const content = readFileSync(file(),"utf8");
            if (!content.includes(word(serverProcess(entry)))) return "other";
            // For everything but "enabled" it also ends with a failure. Without any word nobody knows.
            const said = (await run("is-enabled",unit).catch((error: {stdout?: string}) => { if (error.stdout?.trim()) return error.stdout; throw error; })).trim();
            if (said !== "enabled") return "blocked";
            const node = program.exec(content)?.[1];
            if (node && !existsSync(plain(node))) return "stale";
            return lines(environment).every(one => content.includes(one)) ? "on" : "outdated";
        },
        async set(on) {
            if (!on) {
                if (!existsSync(file())) return;
                // Without a running systemd of the user, as after `su`, only the files can be taken away. They are all that it is.
                await run("disable",unit).catch(() => { rmSync(join(folder(),"default.target.wants",unit),{force:true}); });
                rmSync(file(),{force:true});
                return void await run("daemon-reload").catch(() => undefined);
            }
            const next = file() + "." + process.pid, before = existsSync(file()) ? readFileSync(file()) : undefined;
            mkdirSync(folder(),{recursive:true,mode:0o700});
            writeFileSync(next,service(entry,environment),{mode:0o600,flush:true});
            renameSync(next,file());
            try {
                await run("daemon-reload");
                await run("enable",unit);
            } catch (error) {
                // Nothing would start it, so nothing may look as if it did.
                if (before) writeFileSync(file(),before,{mode:0o600}); else rmSync(file(),{force:true});
                throw error;
            }
        },
    };
}
/** Not in most containers, and not in a WSL without it. */
export const hasSystemd = () => existsSync("/run/systemd/system") && existsSync("/usr/bin/systemctl");
