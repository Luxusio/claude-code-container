import { expect, it } from "vitest";
import type { RuleDetail } from "../../web/automation/model.js";
import { answered, begin, blank, content, edited, giveUp, leftBehind, unreadIn } from "../../web/automation/work.js";

const rule = (more: Partial<RuleDetail> = {}) => ({id:"r",name:"규칙",enabled:false,revision:1,versions:[],reviewed:[],since:0,problems:[],unread:[],
    definition:blank(),...more}) as unknown as RuleDetail;
const code = () => ({...blank(),steps:[{id:"code",type:"code",input:{}}]});

it("an answer of the server moves the base on and never the draft", () => {
    const w = begin({rule:rule(),name:"규칙",draft:blank()}), {draft} = w;
    expect(edited(w)).toBe(false);
    draft.limit = 5;
    const sent = content(w);
    // Typing goes on while the save is under way.
    draft.limit = 7;
    w.name = "새 이름";
    answered(w,rule({revision:2}),sent);
    expect(w).toMatchObject({name:"새 이름",rule:{revision:2}});
    expect([w.draft === draft,draft.limit,edited(w)]).toEqual([true,7,true]);
    draft.limit = 5;
    w.name = "규칙";
    expect(edited(w)).toBe(false);
});

it("asks before typed text gets lost between the form and the whole document, and only then", () => {
    const w = begin({rule:rule(),name:"규칙",draft:code()});
    for (const view of ["edit","code","preview","runs"] as const) expect(leftBehind(w,view)).toBeUndefined();
    w.formats.set(w.draft.steps[0],'{"type":');
    expect([edited(w),unreadIn(w)]).toEqual([true,expect.stringContaining("단계 code의 출력 형식")]);
    expect(["edit","preview","runs"].map(view => leftBehind(w,view as "edit"))).toEqual([undefined,undefined,undefined]);
    expect(leftBehind(w,"code")).toContain("단계 code의 출력 형식");
    giveUp(w);
    expect([edited(w),leftBehind(w,"code")]).toEqual([false,undefined]);
    w.unread = "{";
    expect(["edit","code","preview","runs"].map(view => !!leftBehind(w,view as "edit"))).toEqual([true,false,true,false]);
});

it("a new rule is unsaved until the server has it", () => {
    const w = begin({name:"새 자동화",draft:blank()});
    expect(edited(w),"nothing of the user is in it").toBe(false);
    w.draft.steps.push({id:"one",type:"delay",input:{}});
    expect(edited(w)).toBe(true);
    expect(edited(begin({name:"가져온 규칙",draft:{...blank(),steps:w.draft.steps}})),"an imported one").toBe(true);
    answered(w,rule(),content(w));
    expect(edited(w)).toBe(false);
});

it("names every output format that gets lost, in the order of the steps", () => {
    const steps = ["one","two","three"].map(id => ({id,type:"code",input:{}}));
    const w = begin({rule:rule(),name:"규칙",draft:{...blank(),steps}});
    w.formats.set(w.draft.steps[2],"{");
    w.formats.set(w.draft.steps[0],"{");
    expect(leftBehind(w,"code")).toContain("단계 one, three의 출력 형식");
    expect(unreadIn(w)).toContain("단계 one, three의 출력 형식");
});

it("hands the example, the project and the secret on to the same rule, and to no other one", () => {
    const w = {...begin({rule:rule(),name:"규칙",draft:blank()}),sample:"1",startIn:"p",secret:{text:"s",shown:true}};
    expect(begin({rule:rule(),name:"규칙",draft:blank()},w)).toMatchObject({sample:"1",startIn:"p",secret:{text:"s"}});
    expect(begin({name:"새 자동화",draft:blank()}).secret).toBeUndefined();
});
