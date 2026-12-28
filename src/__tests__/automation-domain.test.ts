import { expect, it } from "vitest";
import { invalid, stableUuid, zoned } from "../automation/adapters/platform.js";
import { controls } from "../automation/domain/control.js";
import { check, scope, type Catalog, type Definition, type OperationInfo } from "../automation/domain/rule.js";
import { subject } from "../automation/domain/run.js";
import { dueNow, nextDue, schedule } from "../automation/domain/schedule.js";
import { mismatches } from "../automation/domain/schema.js";
import { holds, resolve } from "../automation/domain/template.js";
import { z } from "zod";

const at = (text: string) => Date.parse(text);
const lookup = scope({id:"e1",type:"issue.assigned",at:1,data:{issue:{key:"ABC-1",title:"첫 {{issue.key}} 줄\n둘째",count:3,tags:["a"]}}},"p",() => ({head:"abc"}),{});

it("inserts event values as one argument or as plain text, once", () => {
    expect(resolve("/talos:develop {{issue.key}}",lookup)).toBe("/talos:develop ABC-1");
    expect(resolve({a:"{{issue}}",b:["{{ issue.count }}"],c:"{{steps.git.head}}"},lookup)).toMatchObject({a:{key:"ABC-1"},b:[3],c:"abc"});
    // Text of an event is not read as a template again.
    expect(resolve("제목: {{issue.title}}",lookup)).toBe("제목: 첫 {{issue.key}} 줄\n둘째");
    const evil = (key: string) => scope({id:"e",type:"t",at:1,data:{key}},undefined,() => undefined,{});
    for (const key of ["A-1 --force","A\n/clear","-rf","$(id)","`id`",""]) expect(() => resolve("/develop {{key}}",evil(key)),key).toThrow(/명령/);
    expect(() => resolve("본문 {{key}}",evil("a\u001b[2Jb"))).toThrow(/제어/);
    for (const path of ["constructor","issue.__proto__.x","issue.toString","nothing"]) expect(() => resolve("{{" + path + "}}",lookup),path).toThrow(/값이 없습니다/);
    expect(() => resolve("본문 {{issue}}",lookup)).toThrow(/글자나 숫자/);
});

it("compares conditions without guessing missing values", () => {
    expect(holds([{value:"{{issue.key}}",is:"contains",to:"ABC"},{value:"{{issue.count}}",is:"equals",to:"3"},{value:"{{issue.tags}}",is:"contains",to:"a"},{value:"{{issue.key}}",is:"one-of",to:"X-1, ABC-1"}],lookup)).toBe(true);
    expect(holds([{value:"{{nothing}}",is:"not-equals",to:"x"}],lookup)).toBe(false);
    expect(holds([{value:"{{nothing}}",is:"missing"}],lookup)).toBe(true);
    // Missing on the other side, or inside of a text, is missing as well.
    for (const is of ["equals","not-equals","contains","one-of","above","below"] as const) {
        expect(holds([{value:"{{issue.key}}",is,to:"{{nothing}}"}],lookup),is).toBe(false);
        expect(holds([{value:"a {{nothing}}",is,to:"x"}],lookup),is).toBe(false);
    }
    // Only numbers have an order.
    for (const value of ["","  ",null,true,[],["5"],"many"]) expect([holds([{value,is:"above",to:-1}],lookup),holds([{value,is:"below",to:1}],lookup)],String(value)).toEqual([false,false]);
    expect(holds([{value:"{{issue.count}}",is:"above",to:"2.5"}],lookup)).toBe(true);
    expect(holds([{value:"{{issue.count}}",is:"above",to:3}],lookup)).toBe(false);
});

it("computes due times across clock changes and long sleep", () => {
    const daily = (zone: string, time: string, missed = "once") => schedule({zone,time,days:[0,1,2,3,4,5,6],missed});
    const iso = (n: number) => new Date(n).toISOString();
    // New York: 02:30 does not exist on 2026-03-08, and 01:30 exists twice on 2026-11-01.
    expect(iso(nextDue(daily("America/New_York","02:30"),at("2026-03-08T05:00:00Z"),zoned))).toBe("2026-03-08T07:30:00.000Z");
    expect(iso(nextDue(daily("America/New_York","02:30"),at("2026-03-08T07:30:00Z"),zoned))).toBe("2026-03-09T06:30:00.000Z");
    expect(iso(nextDue(daily("America/New_York","01:30"),at("2026-11-01T04:00:00Z"),zoned))).toBe("2026-11-01T05:30:00.000Z");
    expect(iso(nextDue(daily("America/New_York","01:30"),at("2026-11-01T05:30:00Z"),zoned))).toBe("2026-11-02T06:30:00.000Z");
    expect(iso(nextDue(schedule({zone:"Asia/Seoul",time:"09:00",days:[1]}),at("2026-12-21T00:00:00Z"),zoned))).toBe("2026-12-28T00:00:00.000Z");
    // A week of sleep is one late run, or none.
    const now = at("2026-12-21T03:00:00Z"), before = at("2026-12-14T03:00:00Z");
    expect(dueNow(daily("Asia/Seoul","09:00"),before,now,zoned)).toEqual({due:at("2026-12-21T00:00:00Z"),late:true});
    expect(dueNow(daily("Asia/Seoul","09:00","skip"),before,now,zoned)).toBeUndefined();
    expect(dueNow(daily("Asia/Seoul","09:00","skip"),before,at("2026-12-21T00:00:30Z"),zoned)).toMatchObject({late:false});
    expect(dueNow(schedule({zone:"UTC",every:15}),before,now + 1000,zoned)).toEqual({due:now,late:false});
    expect(() => schedule({zone:"UTC",time:"9:00",days:[1]})).toThrow();
});

it("checks typed connections before anything runs", () => {
    const start: OperationInfo = {id:"x/start",title:"",effect:"write",output:{type:"object",properties:{session:{type:"string"},count:{type:"integer"}}},
        input:{type:"object",additionalProperties:false,required:["runtime"],properties:{runtime:{type:"string",enum:["shell","claude"]},size:{type:"number"},prompt:{type:"string","x-ccc-fixed-start":true}}}};
    const catalog: Catalog = {operation:id => id === "x/start" ? start : controls.find(c => c.id === id),trigger:type => type === "event" ? {id:type,title:"",output:{type:"object",properties:{key:{type:"string"}}}} : undefined};
    const rule = (steps: Definition["steps"]): Definition => ({trigger:{type:"event",settings:{event:"x"}},limit:3,steps});
    const problems = (...steps: Definition["steps"]) => check(rule(steps),catalog,source => source.includes("bad") ? "나쁜 코드" : undefined).map(p => p.step + " " + p.text);
    expect(problems({id:"a",type:"x/start",input:{runtime:"shell"}},{id:"b",type:"x/start",input:{runtime:"claude",size:"{{steps.a.count}}",prompt:"/go {{key}}"}})).toEqual([]);
    expect(problems({id:"a",type:"x/start",input:{runtime:"shell",size:"{{key}}"}})[0]).toContain("size: 필요한 형식은 숫자, 지금 값은 글");
    expect(problems({id:"a",type:"x/start",input:{runtime:"zsh"}})[0]).toContain("선택할 수 없는");
    expect(problems({id:"a",type:"x/start",input:{}})[0]).toContain("runtime: 값이 필요");
    // The form shows titles, so a problem does too.
    expect(mismatches({rows:[{}]},{type:"object",properties:{rows:{type:"array",title:"저장소",items:{type:"object",required:["mode"],
        properties:{mode:{type:"string",title:"방식"}}}}}},() => undefined)).toEqual(["저장소 1 > 방식: 값이 필요합니다."]);
    expect(problems({id:"a",type:"x/start",input:{runtime:"shell",cwd:"/"}})[0]).toContain("받지 않는 값");
    expect(problems({id:"a",type:"x/start",input:{runtime:"claude",prompt:"{{key}}"}})[0]).toContain("고정된 문구");
    expect(problems({id:"a",type:"transform",input:{v:"{{steps.b.session}}"}},{id:"b",type:"x/start",input:{runtime:"shell"}})[0]).toContain("앞 단계");
    expect(problems({id:"a",type:"transform",input:{v:1}},{id:"b",type:"x/start",input:{runtime:"{{steps.a.v}}"}})[0]).toContain("runtime: 필요한 형식은 글, 지금 값은 정수");
    expect(problems({id:"a",type:"code",input:{},code:"bad",grants:["y/z"]})).toEqual(["a 나쁜 코드","a 허용한 작업을 찾을 수 없습니다: y/z"]);
    expect(problems({id:"a",type:"gone/step",input:{}})[0]).toContain("플러그인");
});

it("gives stable IDs and validates with the full schema of a step", () => {
    expect(stableUuid("a")).toBe(stableUuid("a"));
    expect(z.uuid().safeParse(stableUuid("a")).success).toBe(true);
    expect(invalid({type:"object",properties:{a:{type:"string","x-ccc-fixed-start":true}},required:["a"],additionalProperties:false},{a:"x"})).toBeUndefined();
    expect(invalid({type:"object",properties:{a:{type:"string"}},required:["a"]},{a:1})).toMatch(/^a: /);
});
it("tells which issue an event is about", () => {
    const of = (data: unknown) => subject({data:data as never});
    expect(of({issue:{key:"AB-1",title:"제목"}})).toEqual({key:"AB-1",title:"제목"});
    expect(of({issue:{key:"AB-9"}})).toEqual({key:"AB-9"});
    for (const other of [null,1,[],{},{issue:null},{issue:"AB-1"},{issue:{key:5}},{issue:{key:" "}}]) expect(of(other)).toBeUndefined();
});
