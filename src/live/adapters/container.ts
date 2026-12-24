import { readLiveMessages } from "@ccc/device-lab/providers/contracts/live-wire.mjs";
import { bindNativeRuntimeInvocation } from "../../container-runtime.js";
import type { PreparedDocker } from "../../execution/adapters/docker.js";
import { noted } from "../../failure/adapters/incidents.js";
import type { LiveScreen } from "../domain/live.js";
import type { LiveLink, LiveSignals } from "../ports/live.js";

const missing = 44, listTime = 30_000;
/** The same Node as the other tools of CCC there, and none of the settings of the project. */
const program = `entry=/opt/ccc/dist/packages/device-lab/providers/live-entry.mjs
[ -f "$entry" ] || exit ${missing}
exec mise --no-config exec node@24 -- node "$entry" "$1"`;
const start = ({invocation,containerId}: PreparedDocker, argument: string) => bindNativeRuntimeInvocation(invocation)
    .spawn(["exec","-i","-w","/",containerId,"/bin/sh","-c",program,"ccc-live",argument],{stdio:["pipe","pipe","pipe"]});

export function listScreens(container: PreparedDocker): Promise<LiveScreen[] | "older"> {
    return new Promise((done,failed) => {
        const child = start(container,"list"), text: Buffer[] = [], problem: Buffer[] = [];
        const timer = setTimeout(() => { child.kill(); },listTime);
        child.stdin!.on("error",() => { /* the exit says it */ });
        child.stdin!.end();
        child.stdout!.on("data",(chunk: Buffer) => text.push(chunk));
        child.stderr!.on("data",(chunk: Buffer) => problem.push(chunk));
        child.on("error",failed);
        child.on("close",code => {
            clearTimeout(timer);
            if (code === missing) return done("older");
            if (code !== 0) return failed(new Error("The screens of a container could not be listed (" + code + "): " + Buffer.concat(problem).toString("utf8").slice(-500)));
            try { done(JSON.parse(Buffer.concat(text).toString("utf8")) as LiveScreen[]); } catch (error) { failed(error as Error); }
        });
    });
}
export function connectScreen(container: PreparedDocker, screen: string, signals: LiveSignals): LiveLink {
    const child = start(container,screen);
    let problem = "";
    const read = readLiveMessages(({event,frame}) => {
        if (event) return signals.event({...event});
        const {frame:number,data,...picture} = frame;
        signals.picture(number,picture,Buffer.from(data));
    });
    child.stdin!.on("error",() => { /* the exit says it */ });
    child.stdout!.on("data",(chunk: Buffer) => {
        try { read(chunk); } catch (error) { noted("A live screen sent something else",error); child.kill(); }
    });
    child.stderr!.on("data",(chunk: Buffer) => { problem = (problem + chunk.toString("utf8")).slice(-500); });
    child.on("error",error => { noted("A live screen did not start",error); signals.closed(); });
    child.on("close",code => {
        if (code) noted("A live screen ended",new Error("Exit " + code + ": " + problem));
        signals.closed();
    });
    // The program in the container lets go of everything and ends when its input does.
    return {send(request) { if (child.stdin!.writable) child.stdin!.write(JSON.stringify(request) + "\n"); },close() { child.stdin!.end(); }};
}
