import { expect, it } from "vitest";
import type { Definition } from "../../web/automation/model.js";
import { follow, isSimple, setTask, taskOf, whenText } from "../../web/automation/simple.js";
import { blank } from "../../web/automation/work.js";
import { examples, readWish } from "../../web/automation/wish.js";

const zone = "Asia/Seoul", projects = [{id:"1",name:"shop"},{id:"2",name:"shop-api"}];
const read = (text: string) => readWish(text,projects,zone);
const timed = (settings: object) => ({type:"schedule",settings:{zone,...settings,missed:"once"}});
const all = [0,1,2,3,4,5,6];

it.each([
    ["내 Jira 이슈가 새로 생기면 개발을 시작해 줘",{type:"issue.assigned",settings:{}},"개발을 시작해 줘"],
    ["이슈가 나한테 배정될 때마다 요약해 줘",{type:"issue.assigned",settings:{}},"요약해 줘"],
    ["매일 아침 저장소 변경을 요약해 줘",timed({time:"09:00",days:all}),"저장소 변경을 요약해 줘"],
    ["매일 오후 6시 30분에 테스트를 돌려 줘",timed({time:"18:30",days:all}),"테스트를 돌려 줘"],
    ["평일 9시 반에 할 일을 정리해 줘",timed({time:"09:30",days:[1,2,3,4,5]}),"할 일을 정리해 줘"],
    ["매주 월요일과 목요일 14:05에 의존성을 점검해 줘",timed({time:"14:05",days:[1,4]}),"의존성을 점검해 줘"],
    ["금요일마다 주간 보고를 써 줘",timed({time:"09:00",days:[5]}),"주간 보고를 써 줘"],
    ["매주 의존성을 점검해 줘",timed({time:"09:00",days:[1]}),"의존성을 점검해 줘"],
    ["주말 밤 12시에 백업을 확인해 줘",timed({time:"00:00",days:[0,6]}),"백업을 확인해 줘"],
    ["30분마다 서버 상태를 봐 줘",timed({every:30}),"서버 상태를 봐 줘"],
    ["2시간마다 로그를 봐 줘",timed({every:120}),"로그를 봐 줘"],
    ["아침마다 메일을 정리해 줘",timed({time:"09:00",days:all}),"메일을 정리해 줘"],
])("reads when it starts: %s",(text,trigger,task) => {
    expect(read(text)).toMatchObject({trigger,task});
});
it.each(["매달 1일 아침에 정산해 줘","내일 9시에 테스트를 돌려 줘","월요일에 회의록을 정리해 줘","이슈를 정리해 줘","코드를 정리해 줘"])("does not make up a start: %s",text => {
    expect(read(text)).toMatchObject({task:text});
    expect(read(text).trigger).toBeUndefined();
});
it("an issue inside of the task is no start",() => {
    expect(read("매일 아침 내 Jira 이슈를 정리해 줘")).toMatchObject({trigger:{type:"schedule"},task:"내 Jira 이슈를 정리해 줘"});
});
it("takes the project and the tool that the sentence names, and a short name for the list",() => {
    expect(read("매일 shop-api 변경을 Codex로 요약해 줘")).toMatchObject({project:"2",tool:"codex",task:"shop-api 변경을 요약해 줘",name:"shop-api 변경 요약"});
    expect(read("새 이슈가 생기면 개발을 시작해 줘").name).toBe("새 이슈 개발 시작");
    expect(read("코드를 정리해 줘")).not.toHaveProperty("project");
    expect(read("가".repeat(90)).name).toHaveLength(40);
});

const made = (trigger: Definition["trigger"], mapped = false): Definition => {
    const d = {...blank(),trigger};
    setTask(d,{tool:"claude",text:"할 일",mapped,environment:"local"});
    return d;
};
const issues = () => ({type:"issue.assigned",settings:{connection:"Jira"}});
it("every example is a rule with one job, or a sentence for an agent",() => {
    expect(examples(zone).filter(e => e.said)).toHaveLength(2);
    for (const {wish} of examples(zone)) {
        if (!wish) continue;
        const d = {...blank(),trigger:wish.trigger!};
        setTask(d,{tool:"codex",text:wish.task,environment:"docker"});
        expect(isSimple(d)).toBe(true);
        expect(taskOf(d,"1")).toEqual({tool:"codex",text:wish.task,project:"1",environment:"docker",mapped:false});
    }
});
it("hands the issue on without showing how, and only as long as an issue starts it",() => {
    const d = made(issues());
    expect(d.steps[0].input.prompt).toBe("할 일\n\n이슈 {{issue.key}}: {{issue.title}}\n{{issue.url}}");
    expect(taskOf(d,"1").text).toBe("할 일");
    d.trigger = {type:"manual",settings:{}};
    follow(d,"1");
    expect(d.steps[0].input).toEqual({runtime:"claude",environment:"local",prompt:"할 일"});
});
it("leaves the choice to the settings of the integrations only for an issue",() => {
    const d = made(issues(),true);
    expect(d.steps).toEqual([{id:"issue-start",type:"issue.start",input:{issue:"{{issue.key}}",connection:"Jira"}}]);
    expect([isSimple(d),taskOf(d,undefined).mapped]).toEqual([true,true]);
    d.trigger = {type:"manual",settings:{}};
    follow(d,undefined);
    expect(d.steps[0]).toMatchObject({type:"session.delegate",input:{runtime:"claude",environment:"local"}});
});
it("keeps what the three lines do not show, and leaves everything else to the steps",() => {
    const d = made({type:"manual",settings:{}});
    Object.assign(d.steps[0],{id:"mine",input:{...d.steps[0].input,minutes:5,profile:"work"}});
    setTask(d,{...taskOf(d,"1"),tool:"codex"});
    expect(d.steps).toEqual([{id:"mine",type:"session.delegate",input:{runtime:"codex",environment:"local",prompt:"할 일",minutes:5,profile:"work"}}]);
    const test = [{value:"{{issue.key}}",is:"exists" as const}];
    expect([blank(),{...d,when:test},{...d,steps:[{...d.steps[0],when:test}]},{...d,steps:[...d.steps,{id:"b",type:"transform",input:{}}]},
        {...d,steps:[{id:"a",type:"session.start",input:{}}]}].map(isSimple)).toEqual([false,false,false,false,false]);
});
it("says the start in words",() => {
    const say = (type: string, settings = {}) => whenText({...blank(),trigger:{type,settings}},id => "제목 " + id)[0];
    expect([say("schedule",{time:"09:00",days:all}),say("schedule",{time:"09:00",days:[4,1]}),say("schedule",{every:90}),say("schedule",{every:120}),
        say("issue.assigned"),say("manual"),say("event",{event:"session.ended"})])
        .toEqual(["매일 09:00","매주 월·목요일 09:00","90분마다","2시간마다","내게 새 이슈가 배정되면","직접 시작할 때","제목 session.ended"]);
    expect(whenText({...blank(),trigger:issues()},String)[1]).toBe("5분마다 확인");
});
