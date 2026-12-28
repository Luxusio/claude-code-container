import { AutomationError, type Json, type JsonObject } from "./json.js";
import type { OperationInfo } from "./rule.js";
import type { Schema } from "./schema.js";
import type { Answer, Wait } from "./run.js";

export type Result = {output: Json; stop?: string} | {wait: Omit<Wait,"id">};
const text: Schema = {type:"string",minLength:1,maxLength:4000};
const choice: Schema = {type:"object",properties:{id:{type:"string",title:"구분값",minLength:1,maxLength:60},label:{type:"string",title:"표시할 글",minLength:1,maxLength:200}},required:["id","label"],additionalProperties:false};

/** Steps of the engine itself. They touch nothing outside the run. */
export const controls: OperationInfo[] = [
    {id:"condition",title:"조건 확인",effect:"read",input:{type:"object",properties:{},additionalProperties:false},output:{type:"object",properties:{passed:{type:"boolean"}}}},
    {id:"transform",title:"값 정리",effect:"read",input:{type:"object"},output:{type:"object"}},
    {id:"delay",title:"기다리기",effect:"read",input:{type:"object",properties:{minutes:{type:"number",title:"분",minimum:0,maximum:525600}},required:["minutes"],additionalProperties:false},
        output:{type:"object",properties:{until:{type:"integer"}}}},
    {id:"ask",title:"사용자에게 질문",effect:"read",input:{type:"object",properties:{question:{...text,title:"질문"},choices:{type:"array",title:"선택지",items:choice,maxItems:10}},required:["question"],additionalProperties:false},
        output:{type:"object",properties:{choice:{type:"string"},text:{type:"string"}}}},
    {id:"approve",title:"승인 받기",effect:"read",input:{type:"object",properties:{question:{...text,title:"승인할 내용"}},required:["question"],additionalProperties:false},
        output:{type:"object",properties:{approved:{type:"boolean"}}}},
];
export const isControl = (id: string) => controls.some(c => c.id === id);
/** What an approval offers if its step names no choices. The Inbox shows the same. */
export const approval = [{id:"approve",label:"승인"},{id:"reject",label:"거절"}];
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
        case "ask": return answer ? {output:{...answer}} : {wait:{reason:"answer",key:"ask",question:String(input.question),
            ...(Array.isArray(input.choices) && input.choices.length ? {choices:input.choices as unknown as Wait["choices"]} : {})}};
        case "approve":
            if (!answer) return {wait:{reason:"approval",key:"approve",question:String(input.question),choices:approval}};
            return answer.choice === "approve" ? {output:{approved:true}} : {output:{approved:false},stop:"승인이 거절되어 끝냈습니다."};
    }
    throw new AutomationError("step-missing","단계를 찾을 수 없습니다: " + id);
}
