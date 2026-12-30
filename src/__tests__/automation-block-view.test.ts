import { describe, expect, it } from "vitest";
import { readyMade } from "../automation/domain/ready.js";
import { holds, type Test } from "../automation/domain/template.js";
import * as blocks from "../../web/automation/blocks.js";
import { titleOf, type Catalog, type Definition, type StepDefinition } from "../../web/automation/model.js";

const text = {type:"string"};
const catalog: Catalog = {codeError:null,events:[],triggers:[{id:"slack/message",title:"새 글",output:{type:"object",properties:{channel:{...text,title:"채널 ID"},ts:{...text,title:"스레드"},text:{...text,title:"글"}}}},
    {id:"issue.assigned",title:"이슈",output:{type:"object",properties:{issue:{type:"object",title:"이슈",properties:{key:{...text,title:"이슈 키"},title:{...text,title:"제목"},url:{...text,title:"주소"}}}}}}],operations:[
    {id:"session.delegate",title:"에이전트에게 작업 맡기기",effect:"write",input:{type:"object",required:["prompt"],properties:{prompt:text}},
        output:{type:"object",properties:{answer:{...text,title:"답변 (확인되지 않음)"},checkout:{...text,title:"작업 폴더"},fields:{type:"object",title:"받은 값"}}}},
    {id:"slack/reply",title:"Slack 스레드에 답글",effect:"write",input:{type:"object",required:["channel","thread","text"],properties:{channel:text,thread:{...text,"x-ccc-from":["ts"]},text,once:{type:"boolean"}}},output:{}},
    {id:"approve",title:"승인 받기",effect:"read",input:{type:"object",properties:{question:text},required:["question"]},output:{}}]};
const job = (id: string, prompt = id): StepDefinition => ({id,type:"session.delegate",input:{runtime:"claude",environment:"local",prompt}});
const yes = (id: string): Test[] => [{value:`{{steps.${id}.fields.check1}}`,is:"equals",to:true}];
const rule = (...steps: StepDefinition[]): Definition => ({trigger:{type:"slack/message",settings:{}},steps,limit:1});
const inGroup = (s: StepDefinition, id = "g", when = yes("a")): StepDefinition => ({...s,when,group:{id,title:"고칠 수 있으면"}});
/** `a [b c] d`: what is together stands in brackets. */
const shape = (steps: StepDefinition[]) => blocks.rowsOf(steps).map(r => r.group ? "[" + r.group.steps.map(s => s.id).join(" ") + "]" : r.step.id).join(" ");

describe("rows",() => {
    it("puts neighbours with one condition together, also those that a person wrote without a group",() => {
        const when: Test[] = [{value:"{{text}}",is:"contains",to:"x"}];
        expect(shape([job("a"),inGroup(job("b")),inGroup(job("c")),job("d"),{...job("e"),when},{...job("f"),when},inGroup(job("g"))])).toBe("a [b c] d [e f] [g]");
        expect(shape([{id:"stop",type:"condition",input:{},when},{...job("e"),when}])).toBe("stop [e]");
    });
    it("moves a block by one place, into a group and out of it",() => {
        const d = rule(job("a"),inGroup(job("b")),inGroup(job("c")),job("d")), seen: string[] = [];
        while (blocks.step(d,"d",-1)) seen.push(shape(d.steps));
        expect(seen).toEqual(["a [b c d]","a [b d c]","a [d b c]","a d [b c]","d a [b c]"]);
        expect(d.steps[0]).toEqual(job("d"));
        expect(blocks.step(d,"d",1) && blocks.step(d,"d",1)).toBe(true);
        expect(d.steps.find(s => s.id === "d")).toMatchObject({when:yes("a"),group:{id:"g"}});
    });
    it("takes the group along with its only block, and never leaves an empty condition behind",() => {
        const d = rule(job("a"),inGroup(job("b")),job("c"));
        expect([blocks.step(d,"b",1),shape(d.steps),blocks.step(d,"b",1)]).toEqual([true,"a c [b]",false]);
    });
    it("gives neighbours without a group a name as soon as another block joins them",() => {
        const when: Test[] = [{value:"{{text}}",is:"exists"}], d = rule(job("a"),{...job("b"),when},job("c"));
        blocks.step(d,"c",-1);
        expect([shape(d.steps),d.steps.map(s => s.group?.id)]).toEqual(["a [b c]",[undefined,"group-1","group-1"]]);
    });
    it("a block that can end the run passes a group, because it cannot be in one",() => {
        const d = rule(job("a"),inGroup(job("b")),inGroup(job("c")),{id:"stop",type:"condition",input:{},when:yes("a")});
        blocks.step(d,"stop",-1);
        expect(shape(d.steps)).toBe("a stop [b c]");
        expect(blocks.put(d,"stop","c",true)).toBe(false);
    });
    it("a dropped block belongs where its new neighbour belongs",() => {
        const d = rule(job("a"),inGroup(job("b")),inGroup(job("c")),job("d"));
        expect([blocks.put(d,"d","b",true),shape(d.steps)]).toEqual([true,"a [b d c]"]);
        expect([blocks.put(d,"b","a",true),shape(d.steps),d.steps[1].when]).toEqual([true,"a b [d c]",undefined]);
        d.failed = [job("f")];
        expect(blocks.put(d,"a","f",false),"not between what is done and what follows a failure").toBe(false);
    });
    it("never lets a block run before the one whose result it uses",() => {
        const d = rule(job("a"),inGroup(job("b")),job("c","{{steps.a.answer}}"));
        expect([blocks.tried(d,x => blocks.put(x,"c","a",false)),blocks.tried(d,x => blocks.stepGroup(x,"b",-1)),shape(d.steps)]).toEqual([false,false,"a [b] c"]);
        expect([blocks.tried(d,x => blocks.stepGroup(x,"b",1)),shape(d.steps)]).toEqual([true,"a c [b]"]);
        expect(blocks.usersOf(d,[d.steps[0]]).map(s => s.id)).toEqual(["c","b"]);
    });
    it("keeps the blocks when only the condition goes, and drops an empty list of what follows a failure",() => {
        const d = rule(job("a"),inGroup(job("b")),inGroup(job("c")));
        d.failed = [job("f")];
        blocks.ungroup(blocks.rowsOf(d.steps)[1].group!);
        blocks.remove(d,[d.failed[0]]);
        expect(d).toEqual(rule(job("a"),job("b"),job("c")));
    });
    it("reorders failed steps flatly without stripping when conditions or touching main steps (Pass 7 automation #3)",() => {
        const when: Test[] = [{value:"{{text}}",is:"contains",to:"err"}];
        const f1: StepDefinition = {...job("f1"),when};
        const f2: StepDefinition = job("f2");
        const f3: StepDefinition = {...job("f3"),when:[{value:"{{text}}",is:"exists"}]};
        const d = {...rule(job("a"),inGroup(job("b"))),failed:[f1,f2,f3]};
        const mainBefore = structuredClone(d.steps);

        // Moving f1 down by 1 swaps [f1, f2] and keeps f1.when intact (no ungrouping / no-op step!)
        expect(blocks.step(d,"f1",1)).toBe(true);
        expect(d.failed?.map(s => s.id)).toEqual(["f2","f1","f3"]);
        expect(d.failed?.[1].when).toEqual(when);
        expect(d.failed?.[1].group).toBeUndefined();
        expect(d.steps).toEqual(mainBefore);

        // Moving f3 up past f1 swaps [f1, f3] without joining f1's condition/group
        expect(blocks.step(d,"f3",-1)).toBe(true);
        expect(d.failed?.map(s => s.id)).toEqual(["f2","f3","f1"]);
        expect(d.failed?.[1].when).toEqual([{value:"{{text}}",is:"exists"}]);
        expect(d.failed?.[2].when).toEqual(when);
        expect(d.failed?.every(s => s.group === undefined)).toBe(true);

        // Drag-dropping f1 above f2 reorders flatly and keeps every failed step's when untouched
        expect(blocks.put(d,"f1","f2",false)).toBe(true);
        expect(d.failed?.map(s => s.id)).toEqual(["f1","f2","f3"]);
        expect(d.failed?.[0].when).toEqual(when);
        expect(d.failed?.[1].when).toBeUndefined();
        expect(d.failed?.[2].when).toEqual([{value:"{{text}}",is:"exists"}]);
        expect(d.steps).toEqual(mainBefore);
    });
});

describe("conditions",() => {
    it("asks the agent before it whether a sentence is true, once for the same sentence",() => {
        const d = rule(job("a","원인을 찾아 줘")), when = blocks.judged(d.steps[0],"고칠 수 있으면");
        expect(blocks.judged(d.steps[0],"고칠 수 있으면")).toEqual(when);
        expect(d.steps[0].input.fields).toEqual([{name:"check1",title:"‘고칠 수 있으면’에 맞는지",type:"boolean"}]);
        blocks.newGroup(d,job("b"),"고칠 수 있으면",when);
        const from = blocks.known(d,d.steps[1],"steps",catalog), words = blocks.wording(from,d,catalog);
        expect([blocks.sentence(when,from,words),blocks.judgement(d,when)]).toEqual(["고칠 수 있으면",{step:d.steps[0],phrase:"고칠 수 있으면"}]);
        expect([true,false].map(check1 => holds(when,path => path.join(".") === "steps.a.fields.check1" ? check1 : undefined))).toEqual([true,false]);
        blocks.forget(d);
        expect(d.steps[0].input.fields).toHaveLength(1);
        blocks.remove(d,[d.steps[1]]);
        blocks.forget(d);
        expect(d.steps[0].input).not.toHaveProperty("fields");
    });
    it("only an agent that can answer is asked, the nearest first",() => {
        expect(blocks.judges([job("a"),{...job("b"),input:{runtime:"antigravity"}},job("c"),{id:"d",type:"approve",input:{}}]).map(s => s.id)).toEqual(["c","a"]);
    });
    it("says every comparison as a sentence",() => {
        const d = rule(job("a","원인 찾기")), from = blocks.known(d,undefined,"steps",catalog), words = blocks.wording(from,d,catalog);
        const say = (...tests: Test[]) => blocks.sentence(tests,from,words), t = (is: string, to?: unknown) => ({value:"{{text}}",is,...(to === undefined ? {} : {to})}) as Test;
        expect([say(t("contains","장애")),say(t("equals","a"),t("exists")),say({any:[t("missing"),t("not-equals","완료")]}),say({not:[t("above",3)]}),say({value:"{{steps.a.answer}}",is:"one-of",to:["x","y"]})]).toEqual([
            "글에 ‘장애’가 있으면","글이 ‘a’이면, 그리고 글이 있으면","글이 없으면, 또는 글이 ‘완료’가 아니면","‘글이 3보다 크면’에 맞지 않으면","원인 찾기의 답변이 ‘x’, ‘y’ 가운데 하나면"]);
    });
});

describe("values",() => {
    it("shows values by their names and stores them as they were",() => {
        const d = rule(job("a","원인 찾기"),job("b","원인 찾기")), words = blocks.wording(blocks.known(d,undefined,"steps",catalog),d,catalog);
        const stored = "글: {{text}} {{steps.a.answer}} {{ steps.b.answer }} {{steps.gone.answer}} 〔모르는 것〕";
        const shown = words.shown(stored);
        expect(shown).toBe("글: 〔글〕 〔원인 찾기의 답변〕 〔원인 찾기의 답변 2〕 {{steps.gone.answer}} 〔모르는 것〕");
        expect(words.stored(shown)).toBe(stored.replace("{{ steps.b.answer }}","{{steps.b.answer}}"));
    });
    it("fills a new block from the event and the block before it, and leaves empty what nothing fits",() => {
        const d = rule(job("a")), reply = catalog.operations[1].input;
        expect(blocks.filled(reply,blocks.known(d,undefined,"steps",catalog))).toEqual({channel:"{{channel}}",thread:"{{ts}}",text:"{{steps.a.answer}}"});
        expect(blocks.filled(reply,blocks.known({...d,trigger:{type:"manual",settings:{}},steps:[]},undefined,"steps",catalog))).toEqual({});
    });
    it("gives a new job what it is about, and exchanges that with the start",() => {
        const d = rule(), about = (x: Definition) => blocks.material(x,[],blocks.known(x,undefined,"steps",catalog)), slack = about(d);
        expect(slack).toContain("{{text}}");
        d.steps = [job("a","원인을 찾아 줘" + slack)];
        expect(blocks.material(d,d.steps,[])).toContain("{{steps.a.answer}}");
        d.trigger = {type:"issue.assigned",settings:{}};
        const issue = about(d), crew = {runtime:"codex",environment:"docker"};
        blocks.followStart(d,slack,issue,crew);
        expect(d.steps[0].input.prompt).toBe("원인을 찾아 줘\n\n이슈 {{issue.key}}: {{issue.title}}\n{{issue.url}}");
        d.steps.push({id:"start",type:"issue.start",input:{issue:"{{issue.key}}"}});
        blocks.followStart(d,issue,"",crew);
        expect(d.steps.map(s => [s.type,s.input])).toEqual([["session.delegate",{runtime:"claude",environment:"local",prompt:"원인을 찾아 줘"}],["session.delegate",crew]]);
    });
    it("names a job by the first line of its task, not by the material below it",() => {
        expect([job("a","원인 찾기\n자세히"),job("a","\n\n받은 글:\n{{text}}"),{...job("a"),title:"내 이름"},{...job("a"),input:{skill:{plugin:"kit",skill:"review"},prompt:"받은 글"}},{id:"x",type:"approve",input:{}}].map(s => titleOf(catalog,s))).toEqual(["원인 찾기","AI에게 맡기기","내 이름","/kit:review","나에게 물어보기"]);
    });
    it("one agent and place for all jobs",() => {
        const d = {...rule(job("a"),job("b")),failed:[job("c")]};
        blocks.setCrew(d,{runtime:"codex"});
        expect([blocks.crew(d),d.failed[0].input.runtime]).toEqual([{runtime:"codex",environment:"local"},"codex"]);
    });
    it("leaves no account or profile behind that the next agent or place cannot use",() => {
        const d = rule(job("a")), at = (more: object) => { d.steps[0].input = {...d.steps[0].input,runtime:"claude",environment:"docker",profile:"work",account:"a1",...more}; return d.steps[0].input; };
        at({}); blocks.setCrew(d,{runtime:"claude"});
        expect(d.steps[0].input).toMatchObject({profile:"work",account:"a1"});
        blocks.setCrew(d,{runtime:"codex"});
        expect(d.steps[0].input).toMatchObject({profile:"work"});
        expect(d.steps[0].input).not.toHaveProperty("account");
        at({}); blocks.setCrew(d,{environment:"local"});
        expect(Object.keys(d.steps[0].input).filter(k => ["profile","account"].includes(k))).toEqual([]);
    });
    it("shows the ready automations that an agent fills in like those built on the screen",() => {
        const alert = structuredClone(readyMade.find(r => r.id === "alert-cause")!.definition);
        expect(shape(alert.steps)).toBe("cause reply [prepare fix push merge tell]");
        expect(blocks.judgement(alert,alert.steps[2].when!)).toMatchObject({step:{id:"cause"},phrase:"이 프로젝트의 코드를 고치면 해결됨"});
        const before = structuredClone(alert);
        blocks.forget(alert);
        expect(alert).toEqual(before);
    });
});
