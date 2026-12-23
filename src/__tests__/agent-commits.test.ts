// What agents hear about saving their work. The real hook of the CLIs against a real coordinator. No CLI and no model runs.
import { once } from "node:events";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { afterEach, beforeEach, expect, it } from "vitest";
import { nativeArguments } from "../agent/adapters/native.js";
import { coordinator } from "../agent/adapters/server.js";
import { operator } from "../agent/domain/message.js";

const first = "019a0b6e-3c1f-7d20-9a55-0242ac120002", second = "019a0b6e-3c1f-7d20-9a55-0242ac120003";
let host: ReturnType<typeof coordinator>, url: string, on: boolean;
beforeEach(async () => {
    on = true;
    host = coordinator(() => () => {},20000,undefined,{commits:() => on});
    host.server.listen(0,"127.0.0.1");
    await once(host.server,"listening");
    url = "http://127.0.0.1:" + (host.server.address() as {port: number}).port;
});
afterEach(() => host.shutdown());
/** What the model of a CLI gets with a prompt. */
async function prompt(key: string) {
    const args = nativeArguments("claude",url), command = JSON.parse(args[args.indexOf("--settings") + 1]).hooks.UserPromptSubmit[0].hooks[0].command;
    const {stdout} = await promisify(execFile)("/bin/sh",["-c",command],{env:{PATH:process.env.PATH,CCC_AGENT_URL:url,CCC_AGENT_KEY:key}});
    return stdout ? JSON.parse(stdout).hookSpecificOutput.additionalContext as string : "";
}
const shows = (key: string, id: string) => fetch(url + "/conversation",{method:"POST",headers:{Authorization:"Bearer " + key},body:JSON.stringify({id})});

it("tells the whole rule with the first prompt of every conversation, then one line", async () => {
    const agent = host.open("claude"), other = host.open("codex");
    const rule = await prompt(agent.key);
    for (const part of ["Commit only what you changed","belong to the user or to another session","Never push","follow them"]) expect(rule).toContain(part);
    await shows(agent.key,first);
    const later = await prompt(agent.key);
    expect(later).toContain("never push");
    expect(later.length).toBeLessThan(200);
    expect(await prompt(other.key)).toBe(rule);
    await shows(agent.key,first);
    expect(await prompt(agent.key)).toBe(later);
    await shows(agent.key,second);
    expect(await prompt(agent.key)).toBe(rule);
});

it("says once that the user turned it off, and then nothing", async () => {
    const agent = host.open("claude"), late = host.open("claude");
    await prompt(agent.key);
    on = false;
    expect(await prompt(agent.key)).toContain("commit only when the user asks");
    expect(await prompt(agent.key)).toBe("");
    expect(await prompt(late.key)).toBe("");
    on = true;
    expect(await prompt(agent.key)).toContain("Commit only what you changed");
});

it("leaves room for it beside long messages, and never loses one", async () => {
    const agent = host.open("codex"), texts = [1,2,3].map(n => String(n).repeat(4000));
    for (const text of texts) host.registry.send(undefined,agent.id,text);
    let heard = "";
    for (let i = 0; i < 3; i++) {
        const context = await prompt(agent.key);
        expect(Buffer.byteLength(context)).toBeLessThanOrEqual(9800);
        heard += context;
    }
    for (const text of texts) expect(heard.split(text)).toHaveLength(2);
    expect(heard).toContain(operator);
});
