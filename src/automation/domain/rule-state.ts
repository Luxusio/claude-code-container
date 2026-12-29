import { AutomationError, canonical, type Json } from "./json.js";
import { activeVersion, type Definition, type Rule } from "./rule.js";

type Agent = NonNullable<Rule["by"]>;
/** Everything that can happen to a rule after it was made. */
export type RuleEvent =
    /** The user saved it. Nothing of it runs before it is applied. */
    | {type: "saved"; name: string; project?: string; draft: Definition}
    /** The user has read these. */
    | {type: "reviewed"; hashes: string[]}
    /** Its content is what runs from now on. Without `on` the switch stays as it is. */
    | {type: "applied"; definition: Definition; on?: boolean}
    | {type: "switched"; on: boolean}
    /** CCC itself turns it off. */
    | {type: "stopped"; why: string}
    /** Its project was archived or is back. That is no change of the rule itself. */
    | {type: "rested"; on: boolean}
    /** The clock is behind the time at which it began to count, or no longer. */
    | {type: "clock"; behind?: Rule["behind"]}
    /** An agent begins to change it for these words. What it does follows as `applied` or `switched`. `made`: it made the rule just now. */
    | {type: "agent"; session: string; words: string; name?: string; draft?: Definition; made?: boolean}
    /** Back to what it was before the agent. */
    | {type: "undone"}
    | {type: "removed"};

/** The draft was written by an agent, so an agent may replace it. */
export const draftOfAgent = (rule: Rule) => !!rule.draft && !!rule.by && (!rule.by.before || !!rule.by.wrote);
/** An agent made the rule, so taking that back removes it. */
export const madeByAgent = (rule: Rule) => !!rule.by && !rule.by.before;
const start = (d: Definition | undefined) => canonical((d?.trigger ?? null) as unknown as Json);
const same = (a: Definition | undefined, b: Definition) => !!a && canonical(a as unknown as Json) === canonical(b as unknown as Json);

/** On since now. What came before does not count, and why CCC had turned it off is over. */
function turned(rule: Rule, on: boolean, at: number) {
    if (on && !activeVersion(rule)) throw new AutomationError("invalid","먼저 내용을 적용하세요.");
    if (rule.enabled !== on) Object.assign(rule,{enabled:on,since:at,on:at});
    if (on) delete rule.stopped;
}
/** For a rule of an earlier CCC that says it was on before it had a version, which no rule is. */
export function notBeforeFirst(rule: Rule): Rule {
    const first = rule.versions?.[0]?.at;
    return rule.enabled && rule.on !== undefined && first !== undefined && rule.on < first ? {...rule,since:Math.max(rule.since,first),on:first} : rule;
}
/** The only place that changes the state of a rule. Whether an event is allowed is asked before. Leaves `before` as it is. */
export function nextRule(before: Rule, event: RuleEvent, at: number): Rule {
    const rule = structuredClone(before);
    switch (event.type) {
        case "reviewed": rule.reviewed = [...new Set([...rule.reviewed,...event.hashes])].slice(-200); return rule;
        case "rested":
            if (event.on) return {...rule,resting:true};
            delete rule.resting;
            return rule.enabled ? {...rule,since:at,on:at} : rule;
        // Its own times stay: the clock may be right again in a moment, and what was before them is not new then.
        case "clock":
            if (event.behind) return {...rule,behind:event.behind};
            delete rule.behind;
            return rule;
        case "saved":
            // A version runs in the project it was activated for.
            if (rule.project !== event.project) turned(rule,false,at);
            Object.assign(rule,{name:event.name,project:event.project,draft:event.draft});
            // The user has taken it over.
            delete rule.by;
            break;
        case "applied": {
            const current = activeVersion(rule), {definition} = event;
            // The draft of the user makes it theirs. That of the agent can still be taken back.
            if (rule.draft && !draftOfAgent(rule)) delete rule.by;
            if (!same(current?.definition,definition)) {
                const version = (rule.versions.at(-1)?.version ?? 0) + 1;
                rule.versions.push({version,at,definition});
                rule.active = version;
            }
            delete rule.draft;
            turned(rule,event.on ?? rule.enabled,at);
            // A new start condition begins to count now. So does a rule that the user turns on, although it is on.
            if (rule.enabled && start(current?.definition) !== start(definition)) rule.since = rule.on = at;
            if (event.on) rule.since = at;
            break;
        }
        case "switched":
            if (rule.enabled === event.on && !(event.on && rule.stopped)) return rule;
            turned(rule,event.on,at);
            break;
        case "stopped": turned(rule,false,at); Object.assign(rule,{since:at,stopped:event.why}); break;
        case "agent": {
            const {session,words,name,draft,made} = event, {by} = rule;
            const was: Agent["before"] = {...(rule.active === undefined ? {} : {active:rule.active}),enabled:rule.enabled,name:rule.name,...(rule.draft ? {draft:rule.draft} : {})};
            // Several changes of one session go back together.
            const first = made ? undefined : by?.session === session ? by.before : was;
            const wrote = !!draft || by?.session === session && !!by.wrote || draftOfAgent(rule);
            rule.by = {session,words:words.slice(0,1000),at,...(first ? {before:first,...(wrote ? {wrote:true as const} : {})} : {})};
            if (name !== undefined) rule.name = name;
            if (draft) rule.draft = draft;
            break;
        }
        case "undone": {
            const first = rule.by?.before;
            if (!first) throw new AutomationError("changed","되돌릴 변경이 없습니다.");
            Object.assign(rule,{name:first.name,active:first.active,draft:first.draft});
            turned(rule,first.enabled,at);
            rule.since = rule.on = at;
            delete rule.by;
            break;
        }
        // Its ID is enough to recognise a repeated request. Its runs carry their own definition.
        case "removed": return {id:rule.id,name:rule.name,enabled:false,revision:rule.revision + 1,versions:[],reviewed:[],since:at,deleted:true};
    }
    rule.revision++;
    return rule;
}
