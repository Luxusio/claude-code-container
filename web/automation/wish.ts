import { clipText } from "../app/text";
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
    /** Named as a project. */
    project?: string;
    /** The name of this project stands in the sentence, but it may as well be an ordinary word there. */
    mentions?: string;
    /** The sentence names more times than the start has. */
    partly?: true;
}
const everyDay = [0,1,2,3,4,5,6], letters = "일월화수목금토";
const weekday = /(?:[일월화수목금토]요일(?:\s*(?:,|·|과|와|하고|이랑)\s*|\s+(?=[일월화수목금토]요일))?)+/;
const day = `[${letters}]`, ends = "(?:마다|에는|에)?(?=[\\s,\\d]|$)";
/** `월,수,금`, `월수금`, `월·수요일` and `월~금`. Only next to `매주` or `마다`, because single letters are words too. */
const shortDays = new RegExp(`(?:^|\\s)(매주\\s*)?((?:${day}\\s*[,·/]\\s*)+${day}|${day}{2,}|(${day})(?:요일)?\\s*(?:~|-|부터)\\s*(${day}))(?:요일)?(?:까지)?${ends}`);
/** What may stand behind `시` and `반` of a time. `3 시나리오` and `9시 반복 테스트` are other words. */
const timeEnds = "(?![가-힣])|(?=에(?!게)|엔|부터|까지|마다|와|하고|이랑|랑|로|쯤|즈음|경|께|정각|정도|이후|이전|전|후|이?면|(?:가|만|를)(?![가-힣]))", noon = "[ap]\\.?m\\b\\.?";
/** Behind a time. With other particles it is a person: `9시 PM에게 보고해 줘`. */
const noonBehind = `${noon}(?![가-힣]|\\s*님)|${noon}(?=에(?!게)|엔|부터|까지|마다|쯤|즈음|경|정도|이후|이전|전|후|이?면)`;
/** Taken out together with the time. */
const timeTail = "(?:(?:가|만)?\\s*되면|이?면|를\\s*기준으로|(?:쯤|즈음|경|께|정각|정도)?(?:에는|에만|엔|에|마다|만)?)";
/** Times that are still there after the start was taken out. A word like `저녁` is one only with a particle: `저녁 메뉴` is a thing. */
const moreTimes = new RegExp([
    "\\d시(?!간)",`\\d\\s+시(?:${timeEnds})`,"\\d:\\d\\d","\\d\\s*" + noon,`${day}요일`,"격주|격월|매[달월주년]","\\d\\s*[주달]\\s*(?:마다|간격|에\\s*한)","(?:째|마지막)\\s*주(?=[\\s,]|$)",
    "(?:한|두|세|네|다섯|여섯|일곱|여덟|아홉|열|열한|열두)\\s*시(?:에|부터|까지|마다|와|\\s*반|(?=[\\s,]|$))",
    "(?:^|[\\s,])(?:오전|오후|새벽|아침|점심|정오|낮|저녁|밤|자정)(?:과|와|하고|이랑|에|에는|에도|마다|부터|까지|으로)(?=[\\s,]|$)",
    "(?:주말|평일|주중|공휴일|휴일)(?:은|에는|을|를)?\\s*(?:빼|제외|말고)"].join("|"),"i");
/** Days beside a time that repeats all day long, which has none. */
const moreDays = /(?:^|\s)(?:평일|주중|주말)(?:마다|에만|에는|에|만)?(?=[\s,]|$)/;
const moments: Record<string,string> = {아침:"09:00",점심:"12:00",정오:"12:00",저녁:"18:00",밤:"21:00",자정:"00:00"};
/** Parts of a day that say no time. Beside a time they belong to the task: `9시에 오후 회의를 준비해 줘`. */
const vagueTimes = /(?:^|[\s,])(?:오전|오후|새벽|낮)(?=[\s,]|$)/;
/** No start: the end of a time (`10시까지`, `10시 전에`), and the last one of several (`10~12시`). */
const noStart = `(?<!\\d|\\d\\s*[~,·-]\\s*)(?!\\d{1,2}(?::\\d{2}|\\s*시(?:\\s*\\d{1,2}\\s*분|\\s*반)?)?(?:\\s*${noon})?\\s*(?:까지|전까지|전에|이전))`;
const clockWords = new RegExp(`(?:(오전|오후|새벽|아침|점심|정오|낮|저녁|밤|자정|(?<![a-z])${noon})\\s*)?${noStart}(\\d{1,2})`
    + `(?:(?::(\\d{2})|\\s*시(?:(?=반(?:${timeEnds}))|${timeEnds})(?:\\s*(\\d{1,2})\\s*분(?!\\s*(?:간|동안))|\\s*(반)(?:${timeEnds}))?)(?:\\s*(${noonBehind}))?|\\s*(${noonBehind}))${timeTail}`,"i");
const momentWords = /(?:^|\s)(아침|점심|정오|저녁|밤|자정)(?:에는|에|마다)?(?=[\s,]|$)/;

type Found = {cut: string; time: string; /** The word goes on with something that was not read. */ rest?: true};
function clock(text: string): Found | undefined {
    const told = clockWords.exec(text);
    if (told) {
        const [cut,before,hour,colon,minutes,half30,behind,only] = told, half = before ?? behind ?? only ?? "", minute = Number(colon ?? minutes ?? (half30 ? 30 : 0));
        let at = Number(hour);
        if (at === 12 && /오전|새벽|밤|자정|^a/i.test(half)) at = 0;
        else if (at < 12 && (/오후|저녁|^p/i.test(half) || half === "밤" && at > 5 || /낮|점심/.test(half) && at < 6)) at += 12;
        if (at > 23 || minute > 59) return undefined;
        return {cut,time:String(at).padStart(2,"0") + ":" + String(minute).padStart(2,"0"),...(/^[가-힣]/.test(text.slice(told.index + cut.length)) ? {rest:true} : {})};
    }
    const word = momentWords.exec(text);
    return word ? {cut:word[0],time:moments[word[1]]} : undefined;
}
function days(text: string): {cut: string; days: number[]} | undefined {
    const short = shortDays.exec(text);
    if (short && (short[1] || /마다$/.test(short[0]))) {
        const [cut,,list,first,last] = short, from = letters.indexOf(first), count = (letters.indexOf(last) - from + 7) % 7;
        return {cut,days:(first ? everyDay.slice(0,count + 1).map(n => (from + n) % 7) : [...new Set([...list].map(l => letters.indexOf(l)).filter(n => n >= 0))]).sort()};
    }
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
    const told = /(?:(?<![\d.])(?:(\d+)|한|매)\s*시간(?:\s*(\d+)\s*분|\s*(반))?|(?<![\d.])(?:(\d+)|매)\s*분)\s*(?:마다|간격으로|에 한 번)|매\s*시간/.exec(text);
    if (!told) return undefined;
    const [,hours,more,half,minutes] = told, every = minutes ? Number(minutes) : /매\s*분/.test(told[0]) ? 1 : Number(hours ?? 1) * 60 + Number(more ?? (half ? 30 : 0));
    return every >= 1 && every <= 1440 ? {cut:told[0],every} : undefined;
}
/** The project whose name stands there as a word of its own, also with a particle behind it. The longest name wins, because `shop` is also in `shop-api`. */
function projectIn(text: string, projects: {id: string; name: string}[]): Pick<Wish,"project" | "mentions"> {
    const before = "(?<![\\p{L}\\p{N}_./-])", after = "(?:의|에서|에|을|를|은|는|이|가|도|만|와|과|으로|로|이랑|랑|까지|부터)?(?![\\p{L}\\p{N}_/-]|\\.[\\p{L}\\p{N}])";
    for (const {id,name} of [...projects].filter(p => p.name.length > 1).sort((a,b) => b.name.length - a.name.length)) {
        const own = name.replace(/[.*+?^${}()|[\]\\]/g,"\\$&"), called = "(?:프로젝트|저장소|project|repository|repo)";
        if (new RegExp(`${before}(?:${own}['"’”]?\\s*${called}|${called}\\s*['"‘“]?${own}${after})`,"iu").test(text)) return {project:id};
        if (new RegExp(before + own + after,"iu").test(text)) return {mentions:id};
    }
    return {};
}
/** `내 Jira 이슈가 새로 생기면`: the clause has to name an issue and that it is new. */
const issueClause = /^.*?(?:jira|지라|이슈|issue).*?(?:생기|생길|배정|할당|들어오|들어올|올라오|올라올|등록|추가)\S*?(?:면|\s*때마다|\s*때)(?=[\s,]|$)[\s,]*/i;

const tidy = (text: string) => text.replace(/\s+/g," ").replace(/^[\s,]+|[\s,]+$/g,"");
/** Short enough for a list, and without the polite end of a request. */
export function nameOf(task: string) {
    const [line] = task.split("\n"), short = tidy(line.replace(/\s*(?:해|하여)?\s*(?:줘|줘요|주세요|줄래요?)?[.!?~\s]*$/,"").replace(/[을를](?=\s)/g,""));
    return (short.length > 40 ? clipText(short,39).trimEnd() + "…" : short) || "새 자동화";
}
export function readWish(said: string, projects: {id: string; name: string}[], zone: string): Wish {
    const text = said.trim();
    let rest = text, timeRead = false, unread = false, trigger: Wish["trigger"];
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
        timeRead = !!at && !at.rest;
        unread = !!at?.rest;
        timed({time:at?.time ?? "09:00",days:on.days});
    }
    const agent = /(?:^|\s)(codex|코덱스|claude|클로드)(?:으로|로|에게|한테|보고)(?=[\s,]|$)/i.exec(rest);
    if (agent) cut(agent[0]);
    const task = tidy(rest.replace(/[ \t]+/g," ")) || text;
    const tool = agent ? /codex|코덱스/i.test(agent[1]) ? "codex" : "claude" : undefined;
    const partly = trigger?.type === "schedule" && (unread || moreTimes.test(rest) || !timeRead && vagueTimes.test(rest) || !!often && moreDays.test(rest) || /매주\s+[일월화수목금토](?=[\s,]*\d)/.test(text));
    return {task,name:(issue ? "새 이슈 " : "") + nameOf(task),...(trigger ? {trigger} : {}),...(tool ? {tool} : {}),...projectIn(text,projects),...(partly ? {partly} : {})};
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
