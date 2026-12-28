import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { hasShares, isElsewhere } from "../../real-path.js";

/**
 * What in the Git files around `cwd` names a place on another computer than the folder itself. Git opens every place that they name, so this has to be
 * asked before each start of it. `env` is what that Git gets. Undefined: nothing.
 */
export function leadsAway(cwd: string, env: NodeJS.ProcessEnv): string | undefined {
    if (!hasShares) return undefined;
    const tree = resolve(cwd);
    let away: string | undefined;
    // A drive can stand for a network folder, and Git may write down that one.
    const isAway = (name: string) => { try { return isElsewhere(name,tree) && isElsewhere(name,realpathSync.native(tree)); } catch { return true; } };
    const follow = (file: string, start = "") => {
        let content;
        try {
            // Nothing that Git wrote there is that large.
            if (statSync(file).size > 65536) { away ??= file; return undefined; }
            content = readFileSync(file,"utf8").trimEnd();
        } catch { return undefined; }
        const name = content.startsWith(start) ? content.slice(start.length) : undefined;
        if (name === undefined || !isAway(name)) return name;
        away ??= file + " → " + name;
        return undefined;
    };
    const look = (directory: string) => {
        const common = env.GIT_COMMON_DIR ? resolve(tree,env.GIT_COMMON_DIR) : resolve(directory,follow(join(directory,"commondir")) ?? ""), copies = join(common,"worktrees");
        let names: string[] = [];
        try { names = readdirSync(copies); } catch { /* it has no other working copies */ }
        for (const name of names) follow(join(copies,name,"gitdir"));
    };
    if (env.GIT_DIR) look(resolve(tree,env.GIT_DIR));
    // Git goes on further up if it does not like what it finds.
    else for (let at = tree; ; at = dirname(at)) {
        const marker = join(at,".git");
        let stat;
        try { stat = statSync(marker); } catch { /* nothing that Git could use */ }
        const directory = stat?.isDirectory() ? marker : stat?.isFile() ? follow(marker,"gitdir: ") : undefined;
        if (directory !== undefined) look(resolve(at,directory));
        if (existsSync(join(at,"HEAD"))) look(at);
        if (away || at === dirname(at) || dirname(at) === env.GIT_CEILING_DIRECTORIES) break;
    }
    return away;
}
