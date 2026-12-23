import { expect, it } from "vitest";
import type { RuleSummary } from "../../web/automation/model.js";
import { activeRules, startable, startText } from "../../web/home/plan.js";
import { openTasks } from "../../web/home/tasks.js";
import { arrangementOf, movedTo, ordered } from "../../web/home/order.js";
import { shownSessions, type RunningSession } from "../../web/home/work.js";

const session = (id: string, more: Partial<RunningSession> = {}): RunningSession =>
    ({id,project:"p",source:"ccc",title:id,state:"running",refs:{runtime:"claude"},createdAt:1,...more});

it("shows the sessions of the user, and only counts what agents started below them", () => {
    const found = shownSessions([session("old"),session("new",{createdAt:3}),session("asks",{activity:{state:"waiting",since:1}}),
        session("child",{parent:"old",origin:"agent"}),session("grandchild",{parent:"child",origin:"agent"}),
        session("fork",{parent:undefined,forkOf:"old",origin:"user",createdAt:2})]);
    expect(found.map(f => [f.session.id,f.below.running])).toEqual([["asks",0],["new",0],["fork",0],["old",2]]);
});

it("leaves out what ended, what the user closed or archived, and an extra shell of a session", () => {
    expect(shownSessions([session("main"),session("closed",{closed:5}),session("done",{completed:true}),session("ended",{state:"exited"}),
        session("shell",{parent:"main",origin:"user",refs:{runtime:"shell"}}),session("unsure",{state:"unknown"})]).map(f => f.session.id)).toEqual(["main","unsure"]);
});

it("leads to work that goes on below a session that has ended, and names first whose work waits for the user", () => {
    expect(shownSessions([session("newer",{createdAt:9}),session("gone",{state:"exited"}),
        session("work",{parent:"gone",origin:"agent",activity:{state:"waiting",since:1}}),
        session("quiet",{state:"exited"})]).map(f => [f.session.id,f.below.running])).toEqual([["gone",1],["newer",0]]);
    // The one that started it is gone from the list.
    expect(shownSessions([session("work",{parent:"removed",origin:"agent"})]).map(f => f.session.id)).toEqual(["work"]);
});

it("lists every rule that is on, the next one first, and offers a start only where no event is needed", () => {
    const rule = (id: string, enabled: boolean, trigger: string, next?: number): RuleSummary =>
        ({id,name:id,enabled,trigger,changed:false,open:0,failed:0,...(next === undefined ? {} : {next})});
    const rules = activeRules([rule("webhook",true,"webhook"),rule("late",true,"schedule",20),rule("off",false,"manual"),rule("hand",true,"manual"),rule("soon",true,"schedule",10)]);
    expect(rules.map(r => [r.id,startable(r)])).toEqual([["soon",true],["late",true],["hand",true],["webhook",false]]);
    expect(rules.slice(2).map(startText)).toEqual(["직접 시작","이벤트로 시작"]);
});

it("lists the tasks that are not done, what needs the user first", () => {
    const task = (id: string, state: string, changed: number) => ({id,changed,shown:{state}}) as unknown as Parameters<typeof openTasks>[0][number];
    expect(openTasks([task("later","todo",9),task("done","done",8),task("old","doing",1),task("new","doing",2),task("asks","attention",0)]).map(t => t.id)).toEqual(["asks","new","old","later"]);
});

it("keeps the parts of the page in the order of the user, and shows one that is new", () => {
    const wanted = arrangementOf({home:{order:["plan","gone","work","plan",3],hidden:["notices"]}} as never);
    expect(wanted).toEqual({order:["plan","gone","work","plan"],hidden:["notices"]});
    expect(ordered(["work","notices","plan","new"],wanted)).toEqual(["plan","work","notices","new"]);
    expect(arrangementOf(undefined)).toEqual({order:[],hidden:[]});
    expect([movedTo(["a","b","c"],"a",1),movedTo(["a","b","c"],"c",-4),movedTo(["a","b","c"],"a",9)]).toEqual([["b","a","c"],["c","a","b"],["b","c","a"]]);
});
