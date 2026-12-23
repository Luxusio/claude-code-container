import type { Json, JsonObject } from "./model";

/** What one sentence of the user says. Only words that name a time or an event are read; whoever starts the rule still confirms every part.
 *  Nothing is sent anywhere for this. */
export interface Wish {
    /** Missing if the sentence does not say it. */
    trigger?: {type: string; settings: JsonObject};
    /** The sentence without the words about the start. This is what the agent gets. */
    task: string;
    name: string;
    tool?: "claude" | "codex";
    project?: string;
}
const everyDay = [0,1,2,3,4,5,6], letters = "일월화수목금토";
const weekday = /(?:[일월화수목금토]요일(?:\s*(?:,|·|과|와|하고|이랑)\s*|\s+(?=[일월화수목금토]요일))?)+/;
const moments: Record<string,string> = {아침:"09:00",점심:"12:00",정오:"12:00",저녁:"18:00",밤:"21:00",자정:"00:00"};
const clockWords = /(?:(오전|오후|새벽|아침|낮|저녁|밤)\s*)?(\d{1,2})(?::(\d{2})|\s*시(?!간)(?:\s*(\d{1,2})\s*분|\s*(반))?)(?:에는|에|마다)?/;
const momentWords = /(?:^|\s)(아침|점심|정오|저녁|밤|자정)(?:에는|에|마다)?(?=[\s,]|$)/;

type Found = {cut: string; time: string};
function clock(text: string): Found | undefined {
    const told = clockWords.exec(text);
    if (told) {
        const [cut,half,hour,colon,minutes,half30] = told, minute = Number(colon ?? minutes ?? (half30 ? 30 : 0));
        let at = Number(hour);
        if (at === 12 && /오전|새벽|밤/.test(half ?? "")) at = 0;
        else if (at < 12 && (/오후|저녁|밤/.test(half ?? "") || half === "낮" && at < 6)) at += 12;
        if (at > 23 || minute > 59) return undefined;
        return {cut,time:String(at).padStart(2,"0") + ":" + String(minute).padStart(2,"0")};
    }
    const word = momentWords.exec(text);
    return word ? {cut:word[0],time:moments[word[1]]} : undefined;
}
function days(text: string): {cut: string; days: number[]} | undefined {
    const named = weekday.exec(text), week = /매주(?:\s*에)?/.exec(text);
    if (named) {
        const cut = (week ? /매주\s*/.exec(text)![0] : ""), at = text.indexOf(named[0]);
        const own = [...named[0].matchAll(/([일월화수목금토])요일/g)].map(m => letters.indexOf(m[1])), after = /^(?:마다|에는|에)/.exec(text.slice(at + named[0].length))?.[0] ?? "";
        // Without `매주` or `마다` it is one day, and no rule starts only once.
        return week || after === "마다" ? {cut:cut && text.includes(cut + named[0]) ? cut + named[0] + after : named[0] + after,days:[...new Set(own)].sort()} : undefined;
    }
    for (const [words,found] of [[/매일(?:마다)?|날마다/,everyDay],[/평일(?:마다|에는|에)?|주중(?:에는|에)?/,[1,2,3,4,5]],[/주말(?:마다|에는|에)?/,[0,6]],
        [/매주(?:마다)?/,[1]]] as [RegExp,number[]][]) {
        const cut = words.exec(text)?.[0];
        if (cut) return {cut,days:found};
    }
    // `아침마다` names the days as well.
    return /(?:아침|점심|저녁|밤)마다/.test(text) ? {cut:"",days:everyDay} : undefined;
}
function interval(text: string) {
    const told = /(?:(\d+)|한|매)\s*(분|시간)\s*(?:마다|간격으로|에 한 번)|매\s*시간/.exec(text);
    if (!told) return undefined;
    const every = Number(told[1] ?? 1) * (told[2] === "분" ? 1 : 60);
    return every >= 1 && every <= 1440 ? {cut:told[0],every} : undefined;
}
/** `내 Jira 이슈가 새로 생기면`: the clause has to name an issue and that it is new. */
const issueClause = /^.*?(?:jira|지라|이슈|issue).*?(?:생기|생길|배정|할당|들어오|들어올|올라오|올라올|등록|추가)\S*?(?:면|\s*때마다|\s*때)(?=[\s,]|$)[\s,]*/i;

const tidy = (text: string) => text.replace(/\s+/g," ").replace(/^[\s,]+|[\s,]+$/g,"");
/** Short enough for a list, and without the polite end of a request. */
export function nameOf(task: string) {
    const [line] = task.split("\n"), short = tidy(line.replace(/\s*(?:해|하여)?\s*(?:줘|줘요|주세요|줄래요?)?[.!?~\s]*$/,"").replace(/[을를](?=\s)/g,""));
    return (short.length > 40 ? short.slice(0,39).trimEnd() + "…" : short) || "새 자동화";
}
export function readWish(said: string, projects: {id: string; name: string}[], zone: string): Wish {
    const text = said.trim();
    let rest = text, trigger: Wish["trigger"];
    const timed = (settings: Record<string,Json>) => { trigger = {type:"schedule",settings:{zone,...settings,missed:"once"}}; };
    const cut = (piece: string) => { rest = rest.replace(piece," "); };
    const issue = issueClause.exec(text), often = interval(text), on = days(text);
    if (issue) {
        trigger = {type:"issue.assigned",settings:{}};
        cut(issue[0]);
    } else if (often) {
        timed({every:often.every});
        cut(often.cut);
    } else if (on) {
        cut(on.cut);
        const at = clock(rest);
        if (at) cut(at.cut);
        timed({time:at?.time ?? "09:00",days:on.days});
    }
    const agent = /(?:^|\s)(codex|코덱스|claude|클로드)(?:로|에게|한테|보고)?(?=\s)/i.exec(rest);
    if (agent) cut(agent[0]);
    const task = tidy(rest.replace(/[ \t]+/g," ")) || text, lower = text.toLowerCase();
    // The longest name wins, because `shop` is also in `shop-api`.
    const [named] = projects.filter(p => p.name.length > 1 && lower.includes(p.name.toLowerCase())).sort((a,b) => b.name.length - a.name.length);
    const tool = /codex|코덱스/i.test(text) ? "codex" : /claude|클로드/i.test(text) ? "claude" : undefined;
    return {task,name:(issue ? "새 이슈 " : "") + nameOf(task),...(trigger ? {trigger} : {}),...(tool ? {tool} : {}),...(named ? {project:named.id} : {})};
}

/** `wish`: complete as it is. `said`: a sentence that the user may change before an agent works it out. */
export type Example = {title: string; needs?: "issues" | "slack"} & ({wish: Omit<Wish,"tool" | "project">; said?: undefined} | {said: string; wish?: undefined});
export const examples = (zone: string): Example[] => [
    {title:"새 Jira 이슈가 배정되면 개발 시작",needs:"issues",wish:{name:"새 이슈 개발 시작",trigger:{type:"issue.assigned",settings:{}},
        task:"이슈 내용을 읽고 개발을 시작해 줘. 테스트까지 돌리고 결과를 요약해 줘."}},
    {title:"팀에 새 이슈가 등록되면 개발해서 병합 요청까지",needs:"issues",said:"우리 팀 프로젝트에 새 이슈가 등록되면 진행 중으로 바꾸고 담당자로 정한 뒤 개발하고 테스트해서 병합 요청을 올려 줘. "
        + "되돌리기 어려운 설계 결정만 나에게 물어보고, 리뷰를 기다리는 병합 요청이 3개면 멈춰 줘."},
    {title:"Slack에 장애 알림이 오면 원인 찾기",needs:"slack",said:"Slack 알림 채널에 장애 알림이 올라오면 원인을 찾아서 그 스레드에 답글로 달아 줘. 코드로 고칠 수 있으면 고쳐서 병합 요청까지 올려 줘."},
    {title:"매일 아침 저장소 변경 요약",wish:{name:"저장소 변경 요약",trigger:{type:"schedule",settings:{zone,time:"09:00",days:everyDay,missed:"once"}},
        task:"지난 하루 동안 이 저장소에 생긴 커밋과 아직 커밋하지 않은 변경을 짧게 요약해 줘. 파일은 고치지 마."}},
    {title:"매주 의존성 점검",wish:{name:"의존성 점검",trigger:{type:"schedule",settings:{zone,time:"09:00",days:[1],missed:"once"}},
        task:"이 저장소의 의존성 가운데 오래됐거나 보안 문제가 알려진 것을 확인하고, 올려야 할 것을 이유와 함께 정리해 줘. 파일은 고치지 마."}},
];
