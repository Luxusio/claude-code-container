import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { beforeEach, expect, it, vi } from "vitest";
import { listScreens } from "../live/adapters/container.js";

const child = vi.hoisted(() => ({now:undefined as unknown,base:"",today:""}));
function answer(args: string[]) {
    const one = Object.assign(new EventEmitter(),{stdout:new PassThrough()});
    one.stdout.end(args[0] === "image" ? child.today : child.base);
    one.stdout.once("end",() => one.emit("close",0));
    return one;
}
vi.mock("../container-runtime.js",async original => ({...await original<object>(),bindNativeRuntimeInvocation:() => ({spawn:(args: string[]) => args[0] === "exec" ? child.now : answer(args)})}));

let program: EventEmitter & {stdin: PassThrough; stdout: PassThrough; stderr: PassThrough; kill: ReturnType<typeof vi.fn>};
const running = () => Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough(),kill:vi.fn()});
beforeEach(() => { child.now = program = running(); });
const list = () => listScreens({invocation:{},containerId:"c",cwd:"/"} as never);
async function says(text: string, code = 0) {
    program.stdout.end(text);
    await new Promise(done => program.stdout.once("end",done));
    program.emit("close",code);
}

it("reads the screens of a container, without what does not belong there",async () => {
    const screen = {id:"a",kind:"web",title:"T",address:"http://localhost/",session:""}, found = list();
    await says(JSON.stringify([{...screen,more:1}]));
    expect(await found).toEqual([screen]);
});
it("tells that the browser of the agent is no screen on the network of the host, unless an app has a window",async () => {
    const nothing = list();
    await says("[]",45);
    expect(await nothing).toBe("shared");
    child.now = program = running();
    const app = {id:"x11",kind:"x11",title:"T",address:"",session:""}, found = list();
    await says(JSON.stringify([app]),45);
    expect(await found).toEqual([app]);
});
it("stops a program that writes without an end",async () => {
    const found = list(), refused = expect(found).rejects.toThrow("too long");
    for (let i = 0; i < 40; i++) program.stdout.write(Buffer.alloc(32 * 1024,"x"));
    await refused;
    expect(program.kill).toHaveBeenCalledWith("SIGKILL");
});
it.each(["{}",'[{"id":"a"}]','[{"id":7,"kind":"web","title":"","address":"","session":""}]',"no JSON"])("refuses an answer that is no list of screens: %s",async text => {
    const found = list(), refused = expect(found).rejects.toThrow();
    await says(text);
    await refused;
});
it.each([["sha256:a\n","sha256:a\n","older-image"],["sha256:a\n","sha256:b\n","older"],["","","older"]])("tells a container that is old from an image that is old: %j %j",async (base,today,reason) => {
    Object.assign(child,{base,today});
    const found = list();
    program.emit("close",44);
    expect(await found).toBe(reason);
});
