import { expect, it } from "vitest";
import { groups, lineOf, wordOf, type ShownThread } from "../../web/threads/model.js";
import { senderOf } from "../../web/talk/wrapped.js";

const thread = (more: Partial<ShownThread>): ShownThread => ({id:"t",title:"x",tool:"claude",at:1,state:"resting",runs:false,...more});
it("says the same about a thread that is open elsewhere in its head and in the list", () => {
    const there = thread({open:true,words:{answer:"끝"}}), here = thread({id:"h",open:true,runs:true}), free = thread({id:"f"});
    expect([there,here,free].map(wordOf)).toEqual(["다른 곳에서 열림","이어갈 수 있음","이어갈 수 있음"]);
    expect(groups([there,here,free]).map(g => [g.state,g.threads.map(t => t.id)])).toEqual([["resting",["h","f"]],["elsewhere",["t"]]]);
    expect(lineOf(there)).toBe("마지막 답: 끝");
});
it("says only what the wrapper of a message proves", () => {
    expect(senderOf({who:"coordinator"},true)).toBe("총괄 대화의 메시지");
    expect(senderOf({who:"coordinator",quoted:true},true)).toBe("총괄 대화의 앞선 메시지");
    expect(senderOf({who:"검색"},false)).toBe("‘검색’의 메시지 · 확인 안 됨");
    expect(senderOf({who:"uds:\\\\.\\pipe\\x"},true)).toBe("다른 대화의 메시지");
    expect(senderOf({who:"a1",agent:true},true)).toBe("하위 에이전트 ‘a1’의 보고");
});
