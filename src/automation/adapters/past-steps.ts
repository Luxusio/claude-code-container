import { ServerError } from "../../server/adapters/errors.js";
import type { Operation, StepCall } from "../ports/engine.js";
import { had, pastEvents, type PastEvent } from "./past-events.js";
import { knownZone, zoned } from "./platform.js";

type OwnStep = Pick<Operation,"id" | "title" | "effect" | "input" | "output" | "execute" | "preview">;
interface Like { field?: string; value?: string | number | boolean }
const minute = 60000, letters = ["일","월","화","수","목","금","토"];
const like = {field:{type:"string",title:"같아야 할 값",description:"비워 두면 이 자동화가 받은 이벤트를 모두 셉니다.",maxLength:200},value:{type:["string","number","boolean"],title:"그 값의 내용"}};

/** Events before this one that reached the same rule, the newest first. */
function* earlier({automation,event}: StepCall, {field,value}: Like, from = -Infinity): Generator<PastEvent> {
    if ((field === undefined) !== (value === undefined)) throw new ServerError("invalid","비교할 값과 그 내용을 함께 정하세요.");
    if (automation === undefined) return;
    for (const e of [...pastEvents.read(automation)].reverse()) {
        if (e.id === event.id || e.at > event.at || e.at <= from) continue;
        const alike = field === undefined || value === undefined || had(e,field,value);
        // A wrong count would let the rule do something twice, or not at all.
        if (alike === undefined) throw new ServerError("invalid","앞서 온 이벤트가 너무 커서 이 값을 남기지 못했습니다. 비교할 값을 다른 것으로 바꾸세요: " + field);
        if (alike) yield e;
    }
}
/** It only reads what is stored, so a preview is the same as a run. */
const reading = (step: Omit<OwnStep,"effect" | "execute" | "preview">, read: (input: unknown, context: StepCall) => unknown): OwnStep => ({...step,effect:"read",
    preview:async (input,context) => read(input,context),execute:async (input,context) => ({output:read(input,context)})});

/** Counted from the event and not from now, so a run that waited or was tried again gets the same answer. */
export const pastSteps: OwnStep[] = [
    reading({id:"events.count",title:"최근에 몇 번 왔는지 세기",
        input:{type:"object",additionalProperties:false,required:["minutes"],properties:{minutes:{type:"integer",title:"지난 시간(분)",minimum:1,maximum:43200},...like}},
        output:{type:"object",properties:{count:{type:"integer",title:"횟수 (이번 것 포함)"}}}},(input,context) => {
        const {minutes,...rest} = input as Like & {minutes: number};
        return {count:[...earlier(context,rest,context.event.at - minutes * minute)].length + 1};
    }),
    reading({id:"events.since",title:"지난번부터 얼마나 지났는지 보기",
        input:{type:"object",additionalProperties:false,properties:like},
        output:{type:"object",properties:{found:{type:"boolean",title:"전에 온 적이 있음"},minutes:{type:"integer",title:"지난번부터 지난 시간(분)"}}}},(input,context) => {
        const [last] = earlier(context,input as Like);
        return last ? {found:true,minutes:Math.floor((context.event.at - last.at) / minute)} : {found:false};
    }),
    reading({id:"time.check",title:"요일과 시각 확인",
        input:{type:"object",additionalProperties:false,required:["zone"],properties:{zone:{type:"string",title:"시간대",maxLength:100},
            days:{type:"array",title:"요일",description:"0은 일요일입니다. 비워 두면 매일입니다.",maxItems:7,items:{type:"integer",minimum:0,maximum:6}},
            from:{type:"string",title:"시작 시각",pattern:"^([01]\\d|2[0-3]):[0-5]\\d$"},to:{type:"string",title:"끝 시각",description:"시작보다 이르면 다음 날까지입니다.",pattern:"^([01]\\d|2[0-3]):[0-5]\\d$"}}},
        output:{type:"object",properties:{within:{type:"boolean",title:"그 시간 안임"},weekday:{type:"string",title:"요일"},time:{type:"string",title:"시각"}}}},(input,context) => {
        const {zone,days = [],from = "00:00",to = "24:00"} = input as {zone: string; days?: number[]; from?: string; to?: string};
        if (!knownZone(zone)) throw new ServerError("invalid","시간대를 찾을 수 없습니다: " + zone.slice(0,100));
        const {year,month,day,hour,minute:min} = zoned(context.event.at,zone), today = new Date(Date.UTC(year,month - 1,day)).getUTCDay();
        const time = [hour,min].map(n => String(n).padStart(2,"0")).join(":"), overnight = to < from;
        // The hours after midnight belong to the day on which the period began.
        const morning = overnight && time < to, started = morning ? (today + 6) % 7 : today;
        // The same time twice means just that minute.
        const within = (from === to ? time === from : overnight ? time >= from || morning : time >= from && time < to) && (!days.length || days.includes(started));
        return {within,weekday:letters[today],time};
    }),
];
