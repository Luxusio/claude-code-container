import { spawn } from "node:child_process";
import { isAbsolute } from "node:path";
import type { Environment, Request, Execution, Output } from "@ccc/plugin-sdk";
import type { ChildProcess } from "node:child_process";

export function observe(id: string, child: ChildProcess, output: Output, stop: () => void): Execution {
    let stopped = false, closed = false, failed = false;
    const completed: Execution["completed"] = new Promise(resolve => {
        child.once("error", () => { failed = true; });
        child.stdout?.setEncoding("utf8").on("data", text => output("stdout",text));
        child.stderr?.setEncoding("utf8").on("data", text => output("stderr",text));
        child.once("close", code => {
            closed = true;
            const state = failed ? "failed" : stopped ? (code === null || code === 143 ? "cancelled" : "unknown")
                : code === 0 ? "finished" : "failed";
            resolve({state,code});
        });
    });
    return {id, completed, cancel() {
        if (closed || stopped) return;
        stopped = true;
        stop();
    }};
}

export function local(resolve: (request: Request) => string): Environment {
    return {
        id:"local", version:"1.0.0", sdk:1,
        execute(request, output) {
            const cwd = resolve(request);
            if (!isAbsolute(cwd)) throw new Error("Select a local project folder.");
            const [command,...args] = request.argv;
            const group = process.platform !== "win32";
            const child = spawn(command,args,{cwd, shell:false, windowsHide:true, detached:group, stdio:["ignore","pipe","pipe"]});
            return observe(request.requestId,child,output,()=>{
                if (!group) { child.kill(); return; }
                if (!child.pid) return;
                try { process.kill(-child.pid,"SIGTERM"); }
                catch (error) { if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error; }
            });
        }
    };
}
