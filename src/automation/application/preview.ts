import { callable, control, isControl } from "../domain/control.js";
import { AutomationError, isObject, type Json, type JsonObject } from "../domain/json.js";
import { reviewText, scope, withProfile, type Definition, type StepDefinition } from "../domain/rule.js";
import type { RunEvent } from "../domain/run.js";
import { holds, references, resolve } from "../domain/template.js";
import type { CodeRunner, Operation } from "../ports/engine.js";

export interface PreviewStep {
    step: string;
    operation: string;
    effect: "read" | "write";
    /** later: depends on a result that only a real run has. */
    state: "ready" | "skipped" | "stops" | "waits" | "later" | "invalid" | "unavailable";
    input?: Json;
    shows?: Json;
    text?: string;
    /** Requests a code step would make. */
    calls?: {operation: string; effect: "read" | "write"; input: Json; shows?: Json}[];
}
export interface PreviewPorts {
    operation(id: string): Operation | undefined;
    settings(operation: string): Readonly<Record<string,unknown>>;
    invalid(schema: object, value: unknown): string | undefined;
    code: CodeRunner;
    reviewed(text: string): boolean;
    aborter(): AbortController;
    now(): number;
    /** The saved rule, if it is one. */
    rule?: string;
}
class Unknown extends Error {}
class Waits extends Error {}

/** Shows what a run would do. It never calls `execute`, so nothing is started, written or stored. */
export async function preview(d: Definition, event: RunEvent, project: string | undefined, ports: PreviewPorts): Promise<{matches: boolean; steps: PreviewStep[]}> {
    const outputs = new Map<string,Json | undefined>(), steps: PreviewStep[] = [];
    const lookup = (path: string[]): Json | undefined => {
        // Undefined in the map: this step has a result only in a real run.
        if (path[0] === "steps" && outputs.has(path[1]) && outputs.get(path[1]) === undefined) throw new Unknown();
        return scope(event,project,step => outputs.get(step),d)(path);
    };
    const context = (operation: Operation, step: string, signal: AbortSignal) => ({run:"preview",...(ports.rule ? {automation:ports.rule} : {}),event:{id:event.id,at:event.at},step,requestId:"preview",project,settings:ports.settings(operation.id),signal,
        call:() => Promise.reject(new AutomationError("not-allowed","미리보기에서는 실행하지 않습니다."))});
    async function show(operation: Operation, input: Json, step: string): Promise<Json | undefined> {
        if (!operation.preview) return undefined;
        return JSON.parse(JSON.stringify(await operation.preview(input,context(operation,step,ports.aborter().signal)) ?? null)) as Json;
    }
    async function codeStep(step: StepDefinition, input: Json): Promise<PreviewStep> {
        const base = {step:step.id,operation:"code",effect:"read" as const,input};
        if (!ports.reviewed(reviewText(step))) return {...base,state:"unavailable",text:"코드를 검토한 뒤 미리 볼 수 있습니다."};
        const calls: NonNullable<PreviewStep["calls"]> = [];
        let ended: unknown;
        const abort = ports.aborter();
        try {
            const output = await ports.code.run({source:step.code ?? "",input,event:event as unknown as Json,now:ports.now(),signal:abort.signal,async call(id,given) {
                try {
                    if (!callable(id) || !step.grants?.includes(id)) throw new AutomationError("not-allowed","이 코드에 허용하지 않은 작업입니다: " + id.slice(0,100));
                    if (calls.length >= 50) throw new AutomationError("limit","코드가 작업을 너무 많이 요청했습니다.");
                    const operation = ports.operation(id);
                    if (!operation) throw new AutomationError("step-missing","단계를 찾을 수 없습니다: " + id);
                    const problem = ports.invalid(operation.input,given);
                    if (problem) throw new AutomationError("input",problem);
                    if (isControl(id)) { calls.push({operation:id,effect:"read",input:given}); throw new Waits(); }
                    const shows = await show(operation,given,step.id);
                    calls.push({operation:id,effect:operation.effect,input:given,...(shows === undefined ? {} : {shows})});
                    // A real result does not exist yet. What the code would do with it cannot be known.
                    if (operation.effect === "write" || shows === undefined) throw new Unknown();
                    return shows;
                } catch (error) { ended ??= error; abort.abort(); throw error; }
            }});
            outputs.set(step.id,output);
            return {...base,state:"ready",shows:output,...(calls.length ? {calls} : {})};
        } catch (error) {
            outputs.set(step.id,undefined);
            const reason = ended ?? error;
            if (reason instanceof Unknown || reason instanceof Waits) return {...base,state:reason instanceof Waits ? "waits" : "later",calls,text:"여기까지 미리 볼 수 있습니다. 다음 동작은 실제 결과에 따라 달라집니다."};
            return {...base,state:"invalid",calls,text:(reason as Error).message};
        }
    }

    let matches: boolean;
    try { matches = holds(d.when ?? [],lookup); }
    catch { matches = false; }
    if (!matches) return {matches,steps};
    for (const step of d.steps) {
        const operation = isControl(step.type) || step.type === "code" ? undefined : ports.operation(step.type);
        const base = {step:step.id,operation:step.type,effect:operation?.effect ?? "read" as const};
        outputs.set(step.id,undefined);
        let input: JsonObject | undefined;
        try {
            const passed = holds(step.when ?? [],lookup);
            if (step.type !== "condition" && !passed) { outputs.delete(step.id); steps.push({...base,state:"skipped"}); continue; }
            input = resolve(step.input,lookup) as JsonObject;
            if (step.type === "code") { steps.push(await codeStep(step,input)); continue; }
            if (isControl(step.type)) {
                const result = control(step.type,input,{startedAt:ports.now(),now:ports.now(),passed});
                if ("wait" in result) { steps.push({...base,state:"waits",input}); continue; }
                outputs.set(step.id,result.output);
                steps.push({...base,state:result.stop ? "stops" : "ready",input,shows:result.output,...(result.stop ? {text:result.stop} : {})});
                if (result.stop) break;
                continue;
            }
            if (!operation) throw new AutomationError("step-missing","단계를 찾을 수 없습니다: " + step.type);
            input = withProfile(d,input,operation);
            const problem = ports.invalid(operation.input,input);
            if (problem) throw new AutomationError("input",problem);
            const shows = await show(operation,input,step.id);
            if (operation.effect === "read") outputs.set(step.id,shows);
            steps.push({...base,state:shows === undefined ? "unavailable" : "ready",input,...(shows === undefined ? {text:"이 단계는 미리보기를 제공하지 않습니다."} : {shows})});
        } catch (error) {
            if (error instanceof Unknown) steps.push({...base,state:"later",input:partial(step.input,lookup),text:"앞 단계의 실제 결과가 필요합니다."});
            else steps.push({...base,state:"invalid",...(input ? {input} : {}),text:(error as Error).message});
        }
    }
    return {matches,steps};
}
/** Fills in what is known and leaves the other references readable. */
function partial(value: Json, lookup: (path: string[]) => Json | undefined): Json {
    if (Array.isArray(value)) return value.map(v => partial(v,lookup));
    if (isObject(value)) return Object.fromEntries(Object.entries(value).map(([k,v]) => [k,partial(v,lookup)]));
    if (!references(value).length) return value;
    try { return resolve(value,lookup); } catch { return value; }
}
