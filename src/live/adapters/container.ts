import { z } from "zod";
import { readLiveMessages } from "@ccc/device-lab/providers/contracts/live-wire.mjs";
import { bindNativeRuntimeInvocation } from "../../container-runtime.js";
import type { PreparedDocker } from "../../execution/adapters/docker.js";
import { IMAGE_NAME } from "../../utils.js";
import { noted } from "../../failure/adapters/incidents.js";
import { LIVE_WEB_VARIABLE } from "../../mcp/domain/live-web.js";
import type { LiveScreen, NoScreens } from "../domain/live.js";
import type { LiveLink, LiveSignals } from "../ports/live.js";

const missing = 44, shared = 45, listTime = 30_000, listBytes = 1024 * 1024;
/** What runs in the container writes this, so nothing about it is certain. */
const screens = z.array(z.object({id:z.string().min(1).max(200),kind:z.string(),title:z.string(),address:z.string(),session:z.string()}));
/** The same Node as the other tools of CCC there, and none of the settings of the project. */
const program = `entry=/opt/ccc/dist/packages/device-lab/providers/live-entry.mjs
[ -f "$entry" ] || exit ${missing}
[ "$1" = list ] || exec mise --no-config exec node@24 -- node "$entry" "$1"
mise --no-config exec node@24 -- node "$entry" list || exit
tr '\\0' '\\n' < /proc/1/environ | grep -qx '${LIVE_WEB_VARIABLE}=1' || exit ${shared}`;
const news = z.looseObject({type:z.string()});
const start = ({invocation,containerId}: PreparedDocker, argument: string) => bindNativeRuntimeInvocation(invocation)
    .spawn(["exec","-i","-w","/",containerId,"/bin/sh","-c",program,"ccc-live",argument],{stdio:["pipe","pipe","pipe"]});

/** Whether the container was made from the image that a new one would get today. False if the engine does not say. */
async function newest({invocation,containerId}: PreparedDocker): Promise<boolean> {
    const ask = (...args: string[]) => new Promise<string>(said => {
        const child = bindNativeRuntimeInvocation(invocation).spawn(args,{stdio:["ignore","pipe","ignore"],timeout:listTime,killSignal:"SIGKILL"}), text: Buffer[] = [];
        child.stdout!.on("data",(chunk: Buffer) => { text.push(chunk); });
        child.on("error",() => { said(""); });
        child.on("close",() => { said(Buffer.concat(text).toString("utf8").trim()); });
    });
    const [base,today] = await Promise.all([ask("container","inspect","--format",'{{index .Config.Labels "ccc.identity.base"}}',containerId),
        ask("image","inspect","--format","{{.Id}}",IMAGE_NAME)]);
    return base !== "" && base === today;
}
export function listScreens(container: PreparedDocker): Promise<LiveScreen[] | NoScreens> {
    return new Promise((done,failed) => {
        const child = start(container,"list"), text: Buffer[] = [];
        let size = 0, problem = "";
        /** Nobody waits for the end of a program that does not do its part. */
        function stop(why: string) {
            clearTimeout(timer);
            child.stdout!.destroy();
            child.stderr!.destroy();
            child.kill("SIGKILL");
            failed(new Error("The screens of a container could not be listed: " + why));
        }
        const timer = setTimeout(() => stop("no answer"),listTime);
        child.stdin!.on("error",() => { /* the exit says it */ });
        child.stdin!.end();
        child.stdout!.on("data",(chunk: Buffer) => {
            size += chunk.length;
            if (size > listBytes) stop("the answer is too long"); else text.push(chunk);
        });
        child.stderr!.on("data",(chunk: Buffer) => { problem = (problem + chunk.toString("utf8")).slice(-500); });
        child.on("error",error => { clearTimeout(timer); failed(error); });
        child.on("close",code => {
            clearTimeout(timer);
            if (code === missing) return void newest(container).then(yes => { done(yes ? "older-image" : "older"); });
            if (code !== 0 && code !== shared) return failed(new Error("The screens of a container could not be listed (" + code + "): " + problem));
            try {
                const found = screens.parse(JSON.parse(Buffer.concat(text).toString("utf8")));
                done(code === shared && !found.length ? "shared" : found);
            } catch (error) { failed(error as Error); }
        });
    });
}
export function connectScreen(container: PreparedDocker, screen: string, signals: LiveSignals): LiveLink {
    const child = start(container,screen);
    let problem = "";
    const read = readLiveMessages(({event,frame}) => {
        if (event) return signals.event(news.parse(event));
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
