import { AutomationError, canonical, type Json, type JsonObject } from "../domain/json.js";
import { activeVersion, check, needsProject, needsTrust, trustText, reviews, scope, type Catalog, type Definition, type Origin, type Rule } from "../domain/rule.js";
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
    /** Asked when the user turns a rule on or starts it. A rule for every project is asked about when it gets to one. */
    function trusted(rule: Rule, d: Definition, project = rule.project) {
        const name = project && needsTrust(d) ? ports.untrusted(project) : undefined;
        if (name !== undefined) throw new AutomationError("trust-needed",trustText(name),{project});
    }
    const list = () => store.read().filter(r => !r.deleted);
    const unread = (rule: Rule, d: Definition) => reviews(d,ports.catalog).map(({of,text}) => ({...of,hash:hash(text)})).filter(r => !rule.reviewed.includes(r.hash));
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
                if (rules.filter(r => !r.deleted).length >= maxRules) throw new AutomationError("limit","자동화가 너무 많습니다.");
                const rule: Rule = {id,...value,enabled:false,revision:1,versions:[],reviewed:[],since:now()};
                rules.push(rule);
                return rule;
            });
        },
        save(id: string, revision: number, value: {name: string; project?: string; draft: Definition}) {
            return store.update(rules => {
                const rule = known(rules,id);
                same(rule,revision);
                rule.name = value.name;
                // A version runs in the project it was activated for.
                if (rule.project !== value.project) { rule.project = value.project; rule.enabled = false; }
                rule.draft = value.draft;
                // The user has taken it over.
                delete rule.by;
                rule.revision++;
                return rule;
            });
        },
        /** The user has read exactly this code with exactly these permissions, and exactly these values. */
        review(id: string, hashes: string[]) {
            return store.update(rules => {
                const rule = known(rules,id), d = rule.draft ?? activeVersion(rule)?.definition;
                const shown = d ? unread(rule,d).map(u => u.hash) : [];
                if (hashes.some(h => !shown.includes(h) && !rule.reviewed.includes(h))) throw new AutomationError("changed","검토하는 동안 내용이 바뀌었습니다. 다시 확인하세요.");
                rule.reviewed = [...new Set([...rule.reviewed,...hashes])].slice(-200);
                return rule;
            });
        },
        /** `on`: false leaves the switch as it is, for a rule that the user only wants to try. */
        activate(id: string, revision: number, on = true) {
            return store.update(rules => {
                const rule = known(rules,id);
                same(rule,revision);
                const d = rule.draft ?? activeVersion(rule)?.definition;
                if (!d) throw new AutomationError("invalid","저장한 내용이 없습니다.");
                const problems = check(d,ports.catalog,ports.codeError,rule.project).filter(p => !p.warning);
                if (problems.length) throw new AutomationError("invalid","먼저 표시된 문제를 고치세요.",{problems});
                if (on) trusted(rule,d);
                const open = unread(rule,d);
                if (open.length) throw new AutomationError("review-needed","코드와 허용한 작업, 비밀 값과 함께 보내는 값을 확인해야 켤 수 있습니다.",{steps:open});
                const current = activeVersion(rule);
                if (!current || canonical(current.definition as unknown as Json) !== canonical(d as unknown as Json)) {
                    const version = (rule.versions.at(-1)?.version ?? 0) + 1;
                    rule.versions.push({version,at:now(),definition:d});
                    rule.active = version;
                }
                rule.draft = undefined;
                if (on) {
                    const start = (of: Definition | undefined) => canonical((of?.trigger ?? null) as unknown as Json);
                    if (!rule.enabled || start(current?.definition) !== start(d)) rule.on = now();
                    rule.enabled = true;
                    delete rule.stopped;
                    rule.since = now();
                }
                rule.revision++;
                return rule;
            });
        },
        /** Notes that an agent set it up like this, right after it did. `before` stays that of the first change for the same session, so that one step takes all of it back. */
        made(id: string, session: string, words: string, before: NonNullable<Rule["by"]>["before"]) {
            return store.update(rules => {
                const rule = known(rules,id);
                rule.by = {session,words:words.slice(0,1000),at:now(),...(before ? {before} : {})};
                return rule;
            });
        },
        /** Takes back what an agent did last. False: there was nothing before, so the rule itself has to go. */
        undo(id: string, revision: number) {
            return store.update(rules => {
                const rule = known(rules,id);
                same(rule,revision);
                if (!rule.by) throw new AutomationError("changed","되돌릴 변경이 없습니다.");
                const {before} = rule.by;
                if (!before) return false;
                Object.assign(rule,{name:before.name,active:before.active,enabled:before.enabled,draft:undefined,since:now(),on:now(),revision:rule.revision + 1});
                delete rule.by;
                return true;
            });
        },
        /** CCC itself turns it off. Whoever turns it on again starts the count anew. */
        stop(id: string, why: string) {
            store.update(rules => { const rule = known(rules,id); Object.assign(rule,{enabled:false,since:now(),stopped:why,revision:rule.revision + 1}); });
        },
        /** Open runs keep going. Only new events are affected. */
        enable(id: string, enabled: boolean) {
            return store.update(rules => {
                const rule = known(rules,id);
                const active = activeVersion(rule);
                if (enabled && !active) throw new AutomationError("invalid","먼저 내용을 적용하세요.");
                // The project may have changed since the version was applied.
                const problems = enabled && !rule.enabled ? check(active!.definition,ports.catalog,ports.codeError,rule.project).filter(p => !p.warning) : [];
                if (problems.length) throw new AutomationError("invalid",problems[0].text,{problems});
                if (enabled && !rule.enabled) trusted(rule,active!.definition);
                if (enabled) delete rule.stopped;
                if (rule.enabled !== enabled) { rule.enabled = enabled; rule.since = rule.on = now(); rule.revision++; }
                return rule;
            });
        },
        remove(id: string) {
            store.update(rules => {
                const rule = known(rules,id);
                // Its ID is enough to recognise a repeated request. Its runs carry their own definition.
                rules[rules.indexOf(rule)] = {id,name:rule.name,enabled:false,revision:rule.revision + 1,versions:[],reviewed:[],since:now(),deleted:true};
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
            let chain: string[] | undefined;
            for (const rule of list()) {
                const active = activeVersion(rule);
                if (!rule.enabled && !off || !active || only !== undefined && rule.id !== only) continue;
                const {trigger,when} = active.definition;
                const wanted = only !== undefined || trigger.type === "event" && trigger.settings.event === event.type;
                if (!wanted || rule.project && event.project && rule.project !== event.project) continue;
                // Looked up only now, because most events concern no rule.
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
