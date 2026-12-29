import { spawn, type ChildProcess } from "node:child_process";
import { bindNativeRuntimeInvocation } from "../../container-runtime.js";
import type { PreparedDocker } from "../../execution/adapters/docker.js";
import { terminalEnvironment } from "../../terminal/adapters/shell.js";
import { ServerError } from "./errors.js";
import { startOf } from "../../tool/adapters/local.js";
import { isTool, type Program } from "../../tool/domain/index.js";

/** The commands with which these CLIs archive a conversation themselves. Nobody else changes their files. */
const commands: Record<string,(id: string, archived: boolean) => string[]> = {
    codex:(id,archived) => ["codex",archived ? "archive" : "unarchive",id],
    // It has no command of its own for this, but one that asks its server.
    opencode:(id,archived) => ["opencode","api","PATCH","/api/session/" + encodeURIComponent(id),"-d",JSON.stringify({archived})],
};
/** The server of OpenCode or that of Codex may have to start first. */
const patience = 60000;

function finished(child: ChildProcess) {
    return new Promise<void>((done,failed) => {
        const timer = setTimeout(() => child.kill(),patience);
        child.on("error",error => {
            clearTimeout(timer);
            failed(error);
        });
        // What it prints can hold names of the user and stays unread.
        child.on("close",code => {
            clearTimeout(timer);
            if (code === 0) done();
            else failed(new Error("The command ended with " + (code ?? "a signal") + "."));
        });
    });
}
export interface ToolArchive {
    runtime: string;
    id: string;
    archived: boolean;
    /** In this container. Without one: on this computer. */
    container?: PreparedDocker;
    cwd: string;
    /** Where its CLI has to look, if it could look elsewhere by itself. */
    env?: Record<string,string>;
}
/** False: that CLI cannot be asked, because it has no such command or is not installed here. Throws if it refused. */
export async function archiveInTool({runtime,id,archived,container,cwd,env:more}: ToolArchive): Promise<boolean> {
    if (!Object.hasOwn(commands,runtime) || !isTool(runtime)) return false;
    const [name,...args] = commands[runtime](id,archived);
    if (container) {
        await finished(bindNativeRuntimeInvocation(container.invocation).spawn(["exec","-w",container.cwd,container.containerId,name,...args],{stdio:"ignore"}));
        return true;
    }
    const env = {...terminalEnvironment(cwd),...more};
    let found: Program;
    try { found = await startOf(runtime,cwd); }
    catch (error) {
        if (error instanceof ServerError && error.code === "runtime-missing") return false;
        throw error;
    }
    await finished(spawn(found.file,[...found.args,...args],{cwd,env,stdio:"ignore",windowsHide:true}));
    return true;
}
