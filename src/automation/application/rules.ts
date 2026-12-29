import { AutomationError, canonical, type Json, type JsonObject } from "../domain/json.js";
import { activeVersion, check, clockBehind, countsFrom, needsProject, needsTrust, reachesComputer, trustText, reviews, scope, type Catalog, type Definition, type Origin, type Rule } from "../domain/rule.js";
import { madeByAgent, nextRule, type RuleEvent } from "../domain/rule-state.js";
import { holds } from "../domain/template.js";

export interface RulePorts {
    store: {read(): Rule[]; update<T>(change: (rules: Rule[]) => T): T};
    catalog: Catalog;
    codeError(source: string): string | undefined;
    hash(text: string): string;
    uuid(text: string): string;
    now(): number;
    /** Runs of one rule that may wait for a place. More events are refused. */
    maxQueued: number;
    /** Name of the project if the user has not said that automations may work in it. */
    untrusted(project: string): string | undefined;
    /** Archived projects. Undefined: nobody can tell now. */
    archived(): ReadonlySet<string> | undefined;
}
export interface Incoming { id: string; type: string; project?: string; data: Json }
const maxChain = 5, maxRules = 500;

export function createRules(ports: RulePorts) {
    const {store,hash,now,maxQueued} = ports;
    const runOf = (rule: string, event: string) => ports.uuid("run|" + rule + "|" + event);
    const known = (rules: Rule[], id: string) => {
        const rule = rules.find(r => r.id === id && !r.deleted);
        if (!rule) throw new AutomationError("not-found","자동화를 찾을 수 없습니다.");
        return rule;
    };
    const same = (rule: Rule, revision: number) => {
        if (rule.revision !== revision) throw new AutomationError("changed","다른 곳에서 바뀌었습니다. 최신 내용을 확인한 뒤 다시 저장하세요.",{revision:rule.revision});
    };
    /** Decides about the newest state of a rule and stores what follows from it, in one step. */
    const change = (id: string, decide: (rule: Rule) => RuleEvent[]) => store.update(rules => {
        const at = rules.indexOf(known(rules,id));
        for (const event of decide(rules[at])) rules[at] = nextRule(rules[at],event,now());
        return rules[at];
    });
    /** Asked when the user turns a rule on or starts it. A rule for every project is asked about when it gets to one. */
    function trusted(rule: Rule, d: Definition, project = rule.project) {
        const name = project && needsTrust(d) ? ports.untrusted(project) : undefined;
        if (name !== undefined) throw new AutomationError("trust-needed",trustText(name),{project});
    }
    /** Whether its project is archived. While nobody can tell, what was noted last holds. */
    const isResting = (rule: Rule, archived: () => ReadonlySet<string> | undefined) => {
        if (rule.project === undefined) return false;
        const known = archived();
        return known ? known.has(rule.project) : !!rule.resting;
    };
    /** Without this a rule would hear nothing until a clock that was ahead is as late again. */
    const clocked = (rule: Rule, at: number, newest?: number): RuleEvent[] => {
        const behind = rule.enabled ? clockBehind(rule,at,newest) : undefined;
        return canonical((behind ?? null) as Json) === canonical((rule.behind ?? null) as Json) ? [] : [{type:"clock",behind}];
    };
    /** Asks at most once. */
    const once = () => { let asked: {archived: ReadonlySet<string> | undefined} | undefined; return () => (asked ??= {archived:ports.archived()}).archived; };
    const list = () => store.read().filter(r => !r.deleted);
    const unread = (rule: Rule, d: Definition) => reviews(d,ports.catalog).map(({of,text}) => ({...of,hash:hash(text)})).filter(r => !rule.reviewed.includes(r.hash));
    /** Refused unless this content may run. `on`: whether the rule is on afterwards. */
    function admitted(rule: Rule, d: Definition, on: boolean) {
        const problems = check(d,ports.catalog,ports.codeError,rule.project).filter(p => !p.warning);
        if (problems.length) throw new AutomationError("invalid","먼저 표시된 문제를 고치세요.",{problems});
        if (on) trusted(rule,d);
        const open = unread(rule,d);
        if (open.length) throw new AutomationError("review-needed","코드와 허용한 작업, 비밀 값과 함께 보내는 값을 확인해야 켤 수 있습니다.",{steps:open});
    }
    /** Turns the version on or off that was applied last. */
    function switched(rule: Rule, on: boolean): RuleEvent[] {
        const active = activeVersion(rule);
        if (on && !rule.enabled) {
            if (!active) throw new AutomationError("invalid","먼저 내용을 적용하세요.");
            // The project may have changed since the version was applied.
            const problems = check(active.definition,ports.catalog,ports.codeError,rule.project).filter(p => !p.warning);
            if (problems.length) throw new AutomationError("invalid",problems[0].text,{problems});
            trusted(rule,active.definition);
        }
        return [{type:"switched",on}];
    }
    function added(rules: Rule[], id: string, value: {name: string; project?: string; draft: Definition; origin?: Origin}) {
        if (rules.filter(r => !r.deleted).length >= maxRules) throw new AutomationError("limit","자동화가 너무 많습니다.");
        const rule: Rule = {id,...value,enabled:false,revision:1,versions:[],reviewed:[],since:now()};
        rules.push(rule);
        return rule;
    }
    return {
        list,
        read: (id: string) => known(store.read(),id),
        unread,trusted,
        /** Refused with `trust-needed` until the user lets automations work in this project. */
        allowed(project: string) {
            const name = ports.untrusted(project);
            if (name !== undefined) throw new AutomationError("trust-needed",trustText(name),{project});
        },
        check: (d: Definition, project: string | undefined) => check(d,ports.catalog,ports.codeError,project),
        needsProject: (d: Definition) => needsProject(d,ports.catalog).length > 0,
        /** A deleted rule has none. Its open runs keep the limit they were created with. */
        limit: (id: string) => { const rule = list().find(r => r.id === id); return rule && activeVersion(rule)?.definition.limit; },
        /** Repeating a request creates one rule. */
        create(requestId: string, value: {name: string; project?: string; draft: Definition; origin?: Origin}) {
            const id = ports.uuid("rule|" + requestId);
            return store.update(rules => {
                const earlier = rules.find(r => r.id === id);
                if (earlier?.deleted) throw new AutomationError("changed","삭제한 자동화입니다. 새로 만드세요.");
                if (earlier) return earlier;
                return added(rules,id,value);
            });
        },
        save:(id: string, revision: number, value: {name: string; project?: string; draft: Definition}) => change(id,rule => { same(rule,revision); return [{type:"saved",...value}]; }),
        /** The user has read exactly this code with exactly these permissions, and exactly these values. */
        review:(id: string, hashes: string[]) => change(id,rule => {
            const d = rule.draft ?? activeVersion(rule)?.definition, shown = d ? unread(rule,d).map(u => u.hash) : [];
            if (hashes.some(h => !shown.includes(h) && !rule.reviewed.includes(h))) throw new AutomationError("changed","검토하는 동안 내용이 바뀌었습니다. 다시 확인하세요.");
            return [{type:"reviewed",hashes}];
        }),
        /** `on`: false leaves the switch as it is, for a rule that the user only wants to try. */
        activate:(id: string, revision: number, on = true) => change(id,rule => {
            same(rule,revision);
            const definition = rule.draft ?? activeVersion(rule)?.definition;
            if (!definition) throw new AutomationError("invalid","저장한 내용이 없습니다.");
            admitted(rule,definition,on || rule.enabled);
            return [{type:"applied",definition,...(on ? {on} : {})}];
        }),
        /** All that an agent does for one request of the user, stored at once. `on`: false turns it off, and nothing leaves the switch as it is.
         *  `open`: why the new content waits for the user. */
        byAgent(at: {id: string; revision: number} | {requestId: string; project?: string}, {session,words,confined}: {session: string; words: string; /** It works in a container and may not leave it. */ confined: boolean}, {name,draft,on}: {name?: string; draft?: Definition; on?: boolean}): {rule: Rule; open?: string} {
            let open: string | undefined;
            // What a container says about the words of the user proves nothing outside of it.
            const contained = (d: Definition | undefined) => {
                if (confined && d && reachesComputer(d)) throw new AutomationError("review-needed","컨테이너 안의 세션이 만든, 컨테이너 밖에서 일할 수 있는 자동화입니다. 자동화 화면에서 내용을 확인한 뒤 직접 켜세요.");
            };
            const id = "id" in at ? at.id : ports.uuid("rule|" + at.requestId);
            return store.update(rules => {
                if ("id" in at) same(known(rules,id),at.revision);
                else added(rules,id,{name:name!,draft:draft!,...(at.project ? {project:at.project} : {})});
                const n = rules.indexOf(known(rules,id));
                let rule = nextRule(rules[n],{type:"agent",session,words,name,draft,...("id" in at ? {} : {made:true})},now());
                const follow = (events: RuleEvent[]) => { for (const event of events) rule = nextRule(rule,event,now()); };
                if (draft) try {
                    contained(draft);
                    admitted(rule,draft,on ?? rule.enabled);
                    follow([{type:"applied",definition:draft,on}]);
                } catch (error) {
                    // Only the user can allow these. The page asks when they turn it on. What was applied before stays, and turning it off needs nobody.
                    if (!(error instanceof AutomationError) || !["trust-needed","review-needed"].includes(error.code)) throw error;
                    open = error.message;
                    if (on === false) follow(switched(rule,false));
                } else if (on !== undefined) {
                    if (on && !rule.enabled) contained(activeVersion(rule)?.definition);
                    follow(switched(rule,on));
                }
                rules[n] = rule;
                return {rule,...(open === undefined ? {} : {open})};
            });
        },
        /** Takes back what an agent did last. False: there was nothing before, so the rule itself has to go. */
        undo(id: string, revision: number) {
            let kept = true;
            change(id,rule => {
                same(rule,revision);
                if (madeByAgent(rule)) { kept = false; return []; }
                return [{type:"undone"}];
            });
            return kept;
        },
        /** CCC itself turns it off. Whoever turns it on again starts the count anew. */
        stop(id: string, why: string) { change(id,() => [{type:"stopped",why}]); },
        /** Its project is archived now, so only the user starts it. */
        resting: (rule: Rule) => isResting(rule,ports.archived),
        /** Notes which rules have their project archived, and for which of those that are on the clock is behind. True if that changed something for one that is on. */
        rest() {
            const archived = once(), at = now();
            const follow = (r: Rule): RuleEvent[] => r.deleted ? [] : [...(!!r.resting !== isResting(r,archived) ? [{type:"rested" as const,on:!r.resting}] : []),
                ...clocked(r,at)];
            const found = store.read().filter(r => follow(r).length);
            if (found.length) store.update(rules => rules.forEach((r,i) => { rules[i] = follow(r).reduce((rule,event) => nextRule(rule,event,at),r); }));
            return found.some(r => r.enabled);
        },
        /** Whether what a service dates so is from before the user turned the rule on. `newest`: the newest date in the same report. */
        isOld(rule: Rule, dated: number, newest: number) {
            const at = now();
            if (clocked(rule,at,newest).length) rule = change(rule.id,r => clocked(r,at,newest));
            return dated < countsFrom(rule,rule.on ?? rule.since);
        },
        /** Open runs keep going. Only new events are affected. */
        enable:(id: string, enabled: boolean) => change(id,rule => switched(rule,enabled)),
        remove(id: string) {
            store.update(rules => {
                const rule = known(rules,id);
                rules[rules.indexOf(rule)] = nextRule(rule,{type:"removed"},now());
                const gone = rules.filter(r => r.deleted);
                for (const old of gone.sort((a,b) => a.since - b.since).slice(0,-maxRules)) rules.splice(rules.indexOf(old),1);
            });
        },
        /** Rules an event starts, and the run each one gets. The run ID follows from rule and event, so it exists once.
         *  `full`: rules that cannot take it, because too many of their runs wait already. `off`: the user starts a rule that is not turned on. */
        matches(event: Incoming, chainOf: () => string[], waiting: (rule: string, run: string) => number, only?: string, off = false,
            /** Told about each rule that waits for such events, before its conditions are looked at. */
            heard: (rule: string, project: string | undefined) => void = () => undefined) {
            const matched: {rule: Rule; run: string; version: number; definition: Definition; project?: string}[] = [], full: Rule[] = [];
            const archived = once();
            let chain: string[] | undefined;
            for (const rule of list()) {
                const active = activeVersion(rule);
                if (!rule.enabled && !off || !active || only !== undefined && rule.id !== only) continue;
                const {trigger,when} = active.definition;
                const wanted = only !== undefined || trigger.type === "event" && trigger.settings.event === event.type;
                if (!wanted || rule.project && event.project && rule.project !== event.project) continue;
                // Looked up only now, because most events concern no rule.
                if (event.type !== "manual" && isResting(rule,archived)) continue;
                chain ??= chainOf();
                if (chain.includes(rule.id) || chain.length >= maxChain) continue;
                const project = event.project ?? rule.project;
                if (rule.enabled) heard(rule.id,project);
                try { if (!holds(when ?? [],scope({...event,at:now()},project,() => undefined,active.definition))) continue; }
                catch (error) { if (error instanceof AutomationError) continue; throw error; }
                const run = runOf(rule.id,event.id);
                if (waiting(rule.id,run) >= maxQueued) full.push(rule);
                else matched.push({rule,run,version:active.version,definition:active.definition,project});
            }
            return {matched,full,chain:chain ?? []};
        },
        runOf,
        definitionOf: (rule: Rule) => rule.draft ?? activeVersion(rule)?.definition,
    };
}
export type Rules = ReturnType<typeof createRules>;
export type { JsonObject };
