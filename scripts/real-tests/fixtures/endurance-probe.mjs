// Loaded into the server and the terminal owner by endurance.mjs. On SIGUSR2 it writes numbers about its own process, after
// a garbage collection. It writes no names, arguments or environment.
import { renameSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import v8 from "node:v8";
import vm from "node:vm";
import { isMainThread } from "node:worker_threads";

const program = basename(process.argv[1] ?? "");
const role = program === "owner-process.js" && process.argv[2] !== "check" ? "owner" : program === "index.js" && process.argv[3] === "serve" ? "server" : undefined;
if (role && isMainThread) {
    v8.setFlagsFromString("--expose-gc");
    const collect = vm.runInNewContext("gc"), file = join(process.env.HOME,"probe-" + role + ".json");
    const count = type => v8.queryObjects(type,{format:"count"});
    let asked = 0;
    process.on("SIGUSR2",() => {
        for (let n = 0; n < 3; n++) collect();
        const handles = process.getActiveResourcesInfo(), {heapUsed,external} = process.memoryUsage();
        const listeners = process.eventNames().reduce((sum,name) => sum + process.listenerCount(name),0);
        writeFileSync(file + ".new",JSON.stringify({asked:++asked,heap:heapUsed,external,timers:handles.filter(name => /Timeout|Immediate/.test(name)).length,
            handles:handles.filter(name => !/Timeout|Immediate/.test(name)).length,listeners,functions:count(Function),promises:count(Promise),
            kinds:handles.reduce((all,name) => ({...all,[name]:(all[name] ?? 0) + 1}),{})}));
        renameSync(file + ".new",file);
    });
    writeFileSync(join(process.env.HOME,"probe-" + role + ".pid"),String(process.pid));
}
