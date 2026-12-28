import { expect, it } from "vitest";
import type { Definition } from "../../web/automation/model.js";
import { setTask, whenText } from "../../web/automation/simple.js";
import { blank } from "../../web/automation/work.js";
import { basis, basisOf } from "../../web/automation/values.js";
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
    ["1시간 30분마다 로그를 봐 줘",timed({every:90}),"로그를 봐 줘"],
    ["한 시간 반마다 로그를 봐 줘",timed({every:90}),"로그를 봐 줘"],
    ["매주 월,수,금 9시에 점검해 줘",timed({time:"09:00",days:[1,3,5]}),"점검해 줘"],
    ["매주 월수금 9시에 점검해 줘",timed({time:"09:00",days:[1,3,5]}),"점검해 줘"],
    ["월·수요일마다 점검해 줘",timed({time:"09:00",days:[1,3]}),"점검해 줘"],
    ["매주 금~일 9시에 점검해 줘",timed({time:"09:00",days:[0,5,6]}),"점검해 줘"],
    ["매주 월요일부터 금요일까지 9시에 점검해 줘",timed({time:"09:00",days:[1,2,3,4,5]}),"점검해 줘"],
    ["매일 밤 1시에 점검해 줘",timed({time:"01:00",days:all}),"점검해 줘"],
    ["매일 밤 11시에 점검해 줘",timed({time:"23:00",days:all}),"점검해 줘"],
    ["매일 9시에 지난 24시간 로그를 요약해 줘",timed({time:"09:00",days:all}),"지난 24시간 로그를 요약해 줘"],
    ["매일 PM 3시에 점검해 줘",timed({time:"15:00",days:all}),"점검해 줘"],
    ["매일 3:30 pm에 점검해 줘",timed({time:"15:30",days:all}),"점검해 줘"],
    ["매일 12am에 점검해 줘",timed({time:"00:00",days:all}),"점검해 줘"],
    ["매일 점심 1시에 점검해 줘",timed({time:"13:00",days:all}),"점검해 줘"],
    ["매일 자정 12시에 점검해 줘",timed({time:"00:00",days:all}),"점검해 줘"],
    ["매일 오후 9시반에 점검해 줘",timed({time:"21:30",days:all}),"점검해 줘"],
    ["매일 3 시나리오를 돌려 줘",timed({time:"09:00",days:all}),"3 시나리오를 돌려 줘"],
    ["매일 8시 반복 테스트를 돌려 줘",timed({time:"08:00",days:all}),"반복 테스트를 돌려 줘"],
    ["매일 8시 10분간 로그를 봐 줘",timed({time:"08:00",days:all}),"10분간 로그를 봐 줘"],
    ["매일 9시에 오후 회의를 준비해 줘",timed({time:"09:00",days:all}),"오후 회의를 준비해 줘"],
    ["매일 9시에 PM 3명에게 보고해 줘",timed({time:"09:00",days:all}),"PM 3명에게 보고해 줘"],
    ["매일 9시 PM에게 보고해 줘",timed({time:"09:00",days:all}),"PM에게 보고해 줘"],
    ["매일 9시 PM님께 보고해 줘",timed({time:"09:00",days:all}),"PM님께 보고해 줘"],
    ["매일 9시 PM에 점검해 줘",timed({time:"21:00",days:all}),"점검해 줘"],
    ["매일 18시엔 점검해 줘",timed({time:"18:00",days:all}),"점검해 줘"],
    ["매일 18시가 되면 점검해 줘",timed({time:"18:00",days:all}),"점검해 줘"],
    ["매일 18시만 되면 점검해 줘",timed({time:"18:00",days:all}),"점검해 줘"],
    ["매일 18시 반이면 점검해 줘",timed({time:"18:30",days:all}),"점검해 줘"],
    ["매일 18시께 점검해 줘",timed({time:"18:00",days:all}),"점검해 줘"],
    ["매일 18시를 기준으로 점검해 줘",timed({time:"18:00",days:all}),"점검해 줘"],
    ["매일 3 시가총액을 봐 줘",timed({time:"09:00",days:all}),"3 시가총액을 봐 줘"],
    ["아침마다 메일을 정리해 줘",timed({time:"09:00",days:all}),"메일을 정리해 줘"],
])("reads when it starts: %s",(text,trigger,task) => {
    expect(read(text)).toMatchObject({trigger,task});
    expect(read(text)).not.toHaveProperty("partly");
});
it.each(["매달 1일 아침에 정산해 줘","내일 9시에 테스트를 돌려 줘","월요일에 회의록을 정리해 줘","이슈를 정리해 줘","코드를 정리해 줘"])("does not make up a start: %s",text => {
    expect(read(text)).toMatchObject({task:text});
    expect(read(text).trigger).toBeUndefined();
});
it("an issue inside of the task is no start",() => {
    expect(read("매일 아침 내 Jira 이슈를 정리해 줘")).toMatchObject({trigger:{type:"schedule"},task:"내 Jira 이슈를 정리해 줘"});
});
it.each(["매일 9시와 18시에 점검해 줘","격주로 월요일마다 점검해 줘","매주 월 9시에 점검해 줘","9시부터 18시까지 30분마다 점검해 줘",
    "매일 아침과 저녁에 점검해 줘","매일 아침, 저녁에 점검해 줘","매일 저녁 일곱 시에 점검해 줘","평일에 30분마다 점검해 줘","매일 9시에 주말 빼고 점검해 줘","첫째 주 월요일마다 점검해 줘","2주마다 금요일마다 점검해 줘"])("says that it has not read every time: %s",text => {
    expect(read(text)).toMatchObject({trigger:{type:"schedule"},partly:true});
});
it.each(["매일 오후에 점검해 줘","매일 오후 점검해 줘","매일 새벽 백업을 확인해 줘","매일 오후에 3시에 점검해 줘","오후에 30분마다 점검해 줘","매일 3시도 점검해 줘","매일 9시가 넘으면 점검해 줘",
    "매일 10시까지 보고서를 써 줘","매일 오후 10시 30분까지 보고서를 써 줘","매일 3pm까지 보고서를 써 줘","매일 10시 전에 보고서를 써 줘","매일 10~12시에 점검해 줘","매일 7, 18시에 점검해 줘"])("takes no end and no part of a day for the time: %s",text => {
    const {trigger,partly} = read(text);
    expect(partly).toBe(true);
    if (!/30분마다|에 3시/.test(text)) expect(trigger!.settings.time).toBe("09:00");
});
it.each(["매일 9시에 저녁 메뉴를 추천해 줘","평일 9시에 주말 계획을 세워 줘","30분마다 로그를 한 시스템에 모아 줘","매주 월요일 9시에 지난 2주 변경을 요약해 줘"])("has read all of it: %s",text => {
    expect(read(text)).toMatchObject({trigger:{type:"schedule"}});
    expect(read(text)).not.toHaveProperty("partly");
});
it("takes an ordinary word for no project and no tool",() => {
    const of = (text: string) => readWish(text,[{id:"a",name:"api"},{id:"t",name:"테스트"}],zone);
    expect(of("rapid 배포와 src/api를 확인해 줘")).not.toHaveProperty("mentions");
    expect(of("매일 9시에 테스트까지 돌려 줘")).toMatchObject({mentions:"t"});
    expect(of("매일 9시에 테스트까지 돌려 줘")).not.toHaveProperty("project");
    const wish = of("매일 codex 업데이트와 CLAUDE.md를 확인해 줘");
    expect(wish.task).toBe("codex 업데이트와 CLAUDE.md를 확인해 줘");
    expect(wish).not.toHaveProperty("tool");
});
it("takes the project and the tool that the sentence names, and a short name for the list",() => {
    expect(read("매일 shop-api 변경을 Codex로 요약해 줘")).toMatchObject({mentions:"2",tool:"codex",task:"shop-api 변경을 요약해 줘",name:"shop-api 변경 요약"});
    expect(read("매일 shop 프로젝트를 점검해 줘")).toMatchObject({project:"1"});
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
        expect(d.steps).toEqual([{id:"session-delegate",type:"session.delegate",input:{runtime:"codex",environment:"docker",prompt:expect.stringMatching(new RegExp("^" + wish.task.slice(0,8)))}}]);
    }
});
it("hands the issue on, or leaves everything to the settings of the integrations",() => {
    expect(made(issues()).steps[0].input.prompt).toBe("할 일\n\n이슈 {{issue.key}}: {{issue.title}}\n{{issue.url}}");
    expect(made(issues(),true).steps).toEqual([{id:"issue-start",type:"issue.start",input:{issue:"{{issue.key}}",connection:"Jira"}}]);
});
it("says the start in words",() => {
    const say = (type: string, settings = {}) => whenText({...blank(),trigger:{type,settings}},id => "제목 " + id)[0];
    expect([say("schedule",{time:"09:00",days:all}),say("schedule",{time:"09:00",days:[4,1]}),say("schedule",{every:90}),say("schedule",{every:120}),
        say("issue.assigned"),say("manual"),say("event",{event:"session.ended"})])
        .toEqual(["매일 09:00","매주 월·목요일 09:00","90분마다","2시간마다","내게 새 이슈가 배정되면","직접 시작할 때","제목 session.ended"]);
    expect(whenText({...blank(),trigger:issues()},String)[1]).toBe("5분마다 확인");
});
it("names the time zone of a schedule that is not that of the user",() => {
    const here = Intl.DateTimeFormat().resolvedOptions().timeZone, say = (zone: string) => whenText({...blank(),trigger:{type:"schedule",settings:{zone,time:"09:00",days:all}}},String)[0];
    expect([say(here),say(here === "Asia/Seoul" ? "Europe/Paris" : "Asia/Seoul")]).toEqual(["매일 09:00",expect.stringMatching(/^매일 09:00 \((Europe\/Paris|Asia\/Seoul) 시간\)$/)]);
});
it("shows how the start of a plugin is set",() => {
    const triggers = [{id:"slack/message",title:"Slack 채널에 새 글이 올라오면",output:{},settings:[{key:"channel",title:"채널 ID",type:"text"},{key:"without",title:"있으면 시작하지 않을 말",type:"text"}]}];
    expect(whenText({...blank(),trigger:{type:"slack/message",settings:{channel:"C0123456"}}},id => triggers.find(t => t.id === id)!.title,{triggers})).toEqual(["Slack 채널에 새 글이 올라오면","채널 ID: C0123456"]);
});
it("a list to compare with is written with commas, and stays a list",() => {
    expect(basis(["bug","feature"])).toBe("bug, feature");
    expect(basisOf("one-of","bug, feature, ")).toEqual(["bug","feature"]);
    expect(basisOf("equals","bug, feature")).toBe("bug, feature");
    expect(basisOf("one-of","{{a}}, b")).toBe("{{a}}, b");
    const odd = ["a,b","c"];
    expect(basisOf("one-of",basis(odd))).toEqual(odd);
});
