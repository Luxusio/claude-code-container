import { expect, it } from "vitest";
import { sources, type Catalog, type RuleDetail } from "../../web/automation/model.js";
import { connectionOf } from "../../web/boards/source.js";
import { answered, begin, blank, content, edited, found, giveUp, leftBehind, unreadIn } from "../../web/automation/work.js";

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

it("tells what a rule that was read again means for the one that is open", () => {
    const open = () => begin({rule:rule(),name:"규칙",draft:blank()}), other = rule({revision:2,name:"다른 이름"});
    expect(found(open(),rule())).toBe("same");
    const moved = open();
    expect([found(moved,rule({revision:2,enabled:true})),moved.rule!.enabled,edited(moved)]).toEqual(["moved",true,false]);
    expect(found(open(),other)).toBe("newer");
    const mine = open();
    mine.name = "내 이름";
    expect([found(mine,other),mine.theirs,mine.name,mine.rule!.revision]).toEqual(["both",other,"내 이름",1]);
    const lost = open();
    lost.name = "내 이름";
    lost.sent = content(lost);
    expect([found(lost,rule({revision:2,name:"내 이름"})),edited(lost),lost.rule!.revision],"its own change, without the answer").toEqual(["moved",false,2]);
    // Untrimmed name sent before lost response matches the server's trimmed name without triggering false conflict.
    const untrimmed = open();
    untrimmed.name = "  내 이름  ";
    untrimmed.sent = content(untrimmed);
    expect([found(untrimmed,rule({revision:2,name:"내 이름"})),edited(untrimmed),untrimmed.rule!.revision]).toEqual(["moved",false,2]);
    const conflict = open();
    conflict.name = "  내 이름  ";
    conflict.sent = content(conflict);
    expect(found(conflict,rule({revision:2,name:"다른 이름"}))).toBe("both");
});

it("offers the settings of an automation wherever a value is chosen", () => {
    const definition = {...blank(),settings:[{name:"limit",title:"한도",value:3},{name:"team",title:"팀",value:"가게"}]} as ReturnType<typeof blank>;
    expect(sources(definition,0,{operations:[],triggers:[],events:[],codeError:null} as Catalog).filter(s => s.path.startsWith("settings.")))
        .toEqual([{path:"settings.limit",label:"설정값 › 한도",schema:{type:"integer"}},{path:"settings.team",label:"설정값 › 팀",schema:{type:"string"}}]);
});

it("finds the connection of an issue list after it was renamed, and on another computer by its name", () => {
    const here = [{id:"1",name:"새 이름"},{id:"2",name:"회사"}];
    expect(connectionOf(here,{connection:"1",connectionName:"회사"})?.id).toBe("1");
    expect(connectionOf(here,{connection:"elsewhere",connectionName:"회사"})?.id).toBe("2");
    expect(connectionOf(here,{connection:"회사"})?.id,"as it was saved before").toBe("2");
    expect(connectionOf(here,{connection:"elsewhere"})).toBeUndefined();
});
