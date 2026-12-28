import { spawn } from "node:child_process";
import { homedir, userInfo } from "node:os";
import { delimiter, join } from "node:path";

export type Environment = Record<string,string>;
/** What belongs to this app or to the shell that was asked, and not to the user's terminals. Electron and Chromium set only these.
 *  Others with such a name are the user's, for example CHROME_EXECUTABLE for Flutter and ELECTRON_MIRROR. */
const foreign = /^(_|PWD|OLDPWD|SHLVL|__CFBundleIdentifier|XPC_\w+|ELECTRON_RUN_AS_NODE|ELECTRON_NO_ATTACH_CONSOLE|CHROME_DESKTOP|CHROME_CRASHPAD_PIPE_NAME|CHROME_RESTART)$/;
const kept = (source: NodeJS.ProcessEnv) => Object.fromEntries(Object.entries(source)
    .filter((entry): entry is [string,string] => entry[1] !== undefined && !foreign.test(entry[0])));

/** Finder and the Dock start programs with the few folders of the system in PATH. claude, codex, docker and git are
 *  usually elsewhere, and only the user's shell files say where. So this shell is asked, like a new terminal window.
 *  `failed` is the reason why the answer is only the environment of this app with the usual folders. */
export async function userEnvironment(node: string, limit = 15000): Promise<{env: Environment; failed?: string}> {
    const own = kept(process.env);
    // Windows gives every program the PATH that the user has set.
    if (process.platform === "win32") return {env:own};
    const shell = userInfo().shell || own.SHELL || "/bin/sh";
    try { return {env:{...own,...kept(await ask(shell,node,own,limit))}}; }
    catch (error) {
        const usual = [join(homedir(),".local/bin"),"/opt/homebrew/bin","/usr/local/bin"];
        const folders = [...(own.PATH ?? "/usr/bin:/bin:/usr/sbin:/sbin").split(delimiter),...usual];
        return {env:{...own,PATH:[...new Set(folders)].join(delimiter)},failed:shell + ": " + (error as Error).message};
    }
}

function ask(shell: string, node: string, env: Environment, limit: number) {
    // Shell files may print something as well.
    const mark = "ccc-environment-" + process.pid + "-";
    const quoted = (text: string) => "'" + text.replaceAll("'","'\\''") + "'";
    const command = quoted(node) + " -p " + quoted(JSON.stringify(mark) + " + JSON.stringify(process.env) + " + JSON.stringify(mark));
    return new Promise<Environment>((done,fail) => {
        // Its own group, so that a program that a shell file started does not outlive the limit.
        const child = spawn(shell,["-i","-l","-c",command],{cwd:homedir(),env,detached:true,stdio:["ignore","pipe","ignore"]});
        let out = "";
        const finish = (error?: Error) => {
            clearTimeout(timer);
            child.stdout.destroy();
            const text = out.split(mark)[1];
            if (!error && text) try { return done(JSON.parse(text) as Environment); } catch { /* cut off */ }
            fail(error ?? new Error("no answer"));
        };
        const timer = setTimeout(() => {
            try { process.kill(-child.pid!,"SIGKILL"); } catch { /* already gone */ }
            finish(new Error("no answer within " + limit / 1000 + " s"));
        },limit);
        child.stdout.setEncoding("utf8").on("data",text => {
            out += text;
            // A program that a shell file left in the background may keep the output open.
            if (out.split(mark).length > 2) finish();
        });
        child.once("error",finish);
        child.once("close",() => finish());
    });
}
