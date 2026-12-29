import { expect, it } from "vitest";
import { sessionList } from "../server/composition/session-list.js";

type Ports = Parameters<typeof sessionList>[0];
const terminal = (id: string, createdAt: number, state: string) => ({id,project:"p",title:"Claude · 1",state,mode:"pty",createdAt,refs:{runtime:"claude",cwdRef:"c"}});

it("tells in which later session the conversation of an ended one goes on", async () => {
    const sessions = [terminal("first",1,"exited"),terminal("second",2,"exited"),terminal("third",3,"running"),terminal("other",4,"exited")];
    const talks = new Map([["first","x"],["second","x"],["third","x"],["other","y"]]);
    const {list} = sessionList({projects:{list:() => [{id:"p",checkouts:[]}]},owner:{call:async () => ({sessions})},agentsOf:() => undefined,conversations:{of:() => talks}} as unknown as Ports);
    const next = (await list("p")).sessions.map(s => [s.id,"goesOnIn" in s ? s.goesOnIn : undefined]);
    expect(next).toEqual([["first","third"],["second","third"],["third",undefined],["other",undefined]]);
});
