import { AutomationError, type Json, type JsonObject } from "./json.js";
import type { OperationInfo } from "./rule.js";
import type { Schema } from "./schema.js";
import type { Answer, Wait } from "./run.js";

export type Result = {output: Json; stop?: string} | {wait: Omit<Wait,"id">};
/** It may carry the answer of an agent, so a long one is shortened when it is asked. */
const text: Schema = {type:"string",minLength:1}, longestQuestion = 4000;
const choice: Schema = {type:"object",properties:{id:{type:"string",title:"구분값",minLength:1,maxLength:60},label:{type:"string",title:"표시할 글",minLength:1,maxLength:200}},required:["id","label"],additionalProperties:false};

/** The text as it is, or its beginning and its end with a note between them. `where`: a sentence about where all of it is. */
export function fitted(text: string, most: number, where = "") {
    if (text.length <= most) return text;
    const note = "\n\n… (너무 길어 가운데를 줄였습니다." + where + ") …\n\n", half = Math.floor((most - note.length) / 2);
    return text.slice(0,half).replace(/[\ud800-\udbff]$/,"") + note + text.slice(-half).replace(/^[\udc00-\udfff]/,"");
}
const asked = (question: unknown) => fitted(String(question),longestQuestion," 전체 글은 이 실행의 기록에 있습니다.");

/** Steps of the engine itself. They touch nothing outside the run. */
export const controls: OperationInfo[] = [
    {id:"condition",title:"조건 확인",effect:"read",input:{type:"object",properties:{},additionalProperties:false},output:{type:"object",properties:{passed:{type:"boolean",title:"조건에 맞음"}}}},
    {id:"transform",title:"값 정리",effect:"read",input:{type:"object"},output:{type:"object"}},
    {id:"delay",title:"기다리기",effect:"read",input:{type:"object",properties:{minutes:{type:"number",title:"분",minimum:0,maximum:525600}},required:["minutes"],additionalProperties:false},
        output:{type:"object",properties:{until:{type:"integer",title:"기다린 시각"}}}},
    {id:"ask",title:"사용자에게 질문",effect:"read",input:{type:"object",properties:{question:{...text,title:"질문"},choices:{type:"array",title:"선택지",items:choice,maxItems:10}},required:["question"],additionalProperties:false},
        output:{type:"object",properties:{choice:{type:"string",title:"고른 선택지의 구분값"},text:{type:"string",title:"적은 답"}}}},
    {id:"approve",title:"승인 받기",effect:"read",input:{type:"object",properties:{question:{...text,title:"승인할 내용"}},required:["question"],additionalProperties:false},
        output:{type:"object",properties:{approved:{type:"boolean",title:"승인"}}}},
];
export const isControl = (id: string) => controls.some(c => c.id === id);
/** What an approval offers if its step names no choices. */
export const approval: Wait["choices"] = [{id:"approve",label:"승인"},{id:"reject",label:"거절"}];
/** A code step has its own conditions and values. It may only wait. */
export const callable = (id: string) => id !== "condition" && id !== "transform" && id !== "code";

export function control(id: string, input: JsonObject, context: {startedAt: number; now: number; answer?: Answer; passed: boolean}): Result {
    const {startedAt,now,answer} = context;
    switch (id) {
        case "transform": return {output:input};
        case "condition": return context.passed ? {output:{passed:true}} : {output:{passed:false},stop:"조건에 맞지 않아 끝냈습니다."};
        case "delay": {
            // Counted from the first attempt, so a restart does not start the delay again.
            const until = startedAt + Math.round(Number(input.minutes) * 60000);
            return now >= until ? {output:{until}} : {wait:{reason:"time",key:"delay",until}};
        }
        case "ask": return answer ? {output:{...answer}} : {wait:{reason:"answer",key:"ask",question:asked(input.question),
            ...(Array.isArray(input.choices) && input.choices.length ? {choices:input.choices as unknown as Wait["choices"]} : {})}};
        case "approve":
            if (!answer) return {wait:{reason:"approval",key:"approve",question:asked(input.question),choices:approval}};
            return answer.choice === "approve" ? {output:{approved:true}} : {output:{approved:false},stop:"승인이 거절되어 끝냈습니다."};
    }
    throw new AutomationError("step-missing","단계를 찾을 수 없습니다: " + id);
}
