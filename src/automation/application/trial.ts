import type { Json } from "../domain/json.js";
import { allSteps, type Definition } from "../domain/rule.js";
import { subject, type RunEvent } from "../domain/run.js";
import { preview, type PreviewPorts, type PreviewStep } from "./preview.js";

/** Events for which a rule would do the same. `starts`: false if its first condition keeps it from running. */
export interface Outcome { count: number; starts: boolean; examples: string[]; steps: {step: string; title: string; state: PreviewStep["state"]; text?: string}[] }
const shown = 3;
/** What the event was about, in words that somebody recognises. */
function nameOf(event: RunEvent) {
    const about = subject(event);
    if (about) return [about.key,about.title].filter(Boolean).join(" ");
    const text = (event.data as {text?: Json} | null)?.text;
    return typeof text === "string" && text.trim() ? text.trim().replace(/\s+/g," ").slice(0,120) : event.type;
}
/** Shows what a rule would have done for these events, the most frequent outcome first. Nothing is started, written or stored. */
export async function trial(d: Definition, events: (RunEvent & {project?: string})[], ports: PreviewPorts): Promise<Outcome[]> {
    const outcomes = new Map<string,Outcome>(), titles = new Map(allSteps(d).map(s => [s.id,s.title ?? ports.operation(s.type)?.title ?? s.type]));
    for (const {project,...event} of events) {
        const {matches,steps} = await preview(d,event,project,ports);
        const key = JSON.stringify([matches,steps.map(s => [s.step,s.state,s.state === "invalid" && s.text])]);
        const known = outcomes.get(key) ?? {count:0,starts:matches,examples:[],
            steps:steps.map(({step,state,text}) => ({step,title:titles.get(step) ?? step,state,...(text ? {text} : {})}))};
        known.count++;
        if (known.examples.length < shown) known.examples.push(nameOf(event));
        outcomes.set(key,known);
    }
    return [...outcomes.values()].sort((a,b) => b.count - a.count);
}
