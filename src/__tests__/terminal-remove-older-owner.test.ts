import { expect, it, vi } from "vitest";
import { fenceInput, removeSession } from "../terminal/adapters/owner-client.js";
import { TerminalError } from "../terminal/domain/session.js";

/** An owner of an earlier version, which outlives an update. It forgets only what it cannot confirm, and removes an ended session when it is stopped. */
function earlier(state: string) {
    const calls: string[] = [];
    const owner = {leftovers:() => [],call:vi.fn(async (method: string) => {
        calls.push(method);
        if (method === "forget") throw new TerminalError("invalid","End this session first.");
        return method === "list" ? {sessions:[{id:"s",state}]} : {};
    })};
    return {calls,owner:owner as unknown as Parameters<typeof removeSession>[0]};
}
it("removes an ended session that an earlier owner still holds, and never ends a running one", async () => {
    const ended = earlier("exited");
    await removeSession(ended.owner,{project:"p",id:"s"});
    expect(ended.calls.slice(-2)).toEqual(["claim","stop"]);
    const running = earlier("running");
    await expect(removeSession(running.owner,{project:"p",id:"s"})).rejects.toMatchObject({code:"invalid"});
    expect(running.calls).not.toContain("stop");
});

it("does not guess what became of an input that an earlier owner cannot tell", async () => {
    const about = {project:"p",id:"s",client:"c",lease:1,sequence:1};
    const refusing = (code: "bad-request" | "owner-absent") => ({call:async () => { throw new TerminalError(code,""); }}) as unknown as Parameters<typeof fenceInput>[0];
    expect(await fenceInput(refusing("bad-request"),about)).toEqual({});
    await expect(fenceInput(refusing("owner-absent"),about)).rejects.toMatchObject({code:"owner-absent"});
});
