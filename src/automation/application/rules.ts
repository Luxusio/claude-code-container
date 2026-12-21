import { AutomationError, canonical, type Json, type JsonObject } from "../domain/json.js";
import { activeVersion, check, codeSteps, reviewText, scope, type Catalog, type Definition, type Rule } from "../domain/rule.js";
import type { Run } from "../domain/run.js";
import { holds } from "../domain/template.js";

export interface RulePorts {
    store: {read(): Rule[]; update<T>(change: (rules: Rule[]) => T): T};
    catalog: Catalog;
    codeError(source: string): string | undefined;
    hash(text: string): string;
    uuid(text: string): string;
    now(): number;
}
export interface Incoming { id: string; type: string; project?: string; data: Json }
const maxQueued = 100, maxChain = 5;

export function createRules(ports: RulePorts) {
    const {store,hash,now} = ports;
    const known = (rules: Rule[], id: string) => {
        const rule = rules.find(r => r.id === id && !r.deleted);
        if (!rule) throw new AutomationError("not-found","자동화를 찾을 수 없습니다.");
        return rule;
    };
    const same = (rule: Rule, revision: number) => {
        if (rule.revision !== revision) throw new AutomationError("changed","다른 곳에서 바뀌었습니다. 최신 내용을 확인한 뒤 다시 저장하세요.",{revision:rule.revision});
    };
    const list = () => store.read().filter(r => !r.deleted);
    const unread = (rule: Rule, d: Definition) => codeSteps(d).filter(s => !rule.reviewed.includes(hash(reviewText(s)))).map(s => ({step:s.id,hash:hash(reviewText(s))}));
    return {
        list,
        read: (id: string) => known(store.read(),id),
        unread,
        check: (d: Definition) => check(d,ports.catalog,ports.codeError),
        /** Repeating a request creates one rule. */
        create(requestId: string, value: {name: string; project?: string; draft: Definition}) {
            const id = ports.uuid("rule|" + requestId);
            return store.update(rules => {
                const earlier = rules.find(r => r.id === id);
                if (earlier) return earlier;
                if (rules.length >= 500) throw new AutomationError("limit","자동화가 너무 많습니다.");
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
                rule.revision++;
                return rule;
            });
        },
        /** The user has read exactly this code with exactly these permissions. */
        review(id: string, hashes: string[]) {
            return store.update(rules => {
                const rule = known(rules,id), shown = rule.draft ? unread(rule,rule.draft).map(u => u.hash) : [];
                if (hashes.some(h => !shown.includes(h) && !rule.reviewed.includes(h))) throw new AutomationError("changed","검토하는 동안 코드가 바뀌었습니다. 다시 확인하세요.");
                rule.reviewed = [...new Set([...rule.reviewed,...hashes])].slice(-200);
                return rule;
            });
        },
        activate(id: string, revision: number) {
            return store.update(rules => {
                const rule = known(rules,id);
                same(rule,revision);
                const d = rule.draft ?? activeVersion(rule)?.definition;
                if (!d) throw new AutomationError("invalid","저장한 내용이 없습니다.");
                const problems = check(d,ports.catalog,ports.codeError);
                if (problems.length) throw new AutomationError("invalid","먼저 표시된 문제를 고치세요.",{problems});
                const open = unread(rule,d);
                if (open.length) throw new AutomationError("review-needed","코드와 허용한 작업을 검토해야 켤 수 있습니다.",{steps:open});
                const current = activeVersion(rule);
                if (!current || canonical(current.definition as unknown as Json) !== canonical(d as unknown as Json)) {
                    const version = (rule.versions.at(-1)?.version ?? 0) + 1;
                    rule.versions.push({version,at:now(),definition:d});
                    rule.active = version;
                }
                rule.draft = undefined;
                rule.enabled = true;
                rule.since = now();
                rule.revision++;
                return rule;
            });
        },
        /** Open runs keep going. Only new events are affected. */
        enable(id: string, enabled: boolean) {
            return store.update(rules => {
                const rule = known(rules,id);
                if (enabled && !activeVersion(rule)) throw new AutomationError("invalid","먼저 내용을 적용하세요.");
                if (rule.enabled !== enabled) { rule.enabled = enabled; rule.since = now(); rule.revision++; }
                return rule;
            });
        },
        remove(id: string) {
            store.update(rules => { const rule = known(rules,id); rule.deleted = true; rule.enabled = false; rule.revision++; });
        },
        /** Rules an event starts, and the run each one gets. The run ID follows from rule and event, so it exists once. */
        matches(event: Incoming, chain: string[], runs: () => Run[], only?: string) {
            const matched: {rule: Rule; run: string; version: number; definition: Definition; project?: string}[] = [];
            for (const rule of list()) {
                const active = activeVersion(rule);
                if (!rule.enabled || !active || only !== undefined && rule.id !== only) continue;
                const {trigger,when} = active.definition;
                const wanted = only !== undefined || trigger.type === "event" && trigger.settings.event === event.type;
                if (!wanted || rule.project && event.project && rule.project !== event.project) continue;
                if (chain.includes(rule.id) || chain.length >= maxChain) continue;
                const project = event.project ?? rule.project;
                try { if (!holds(when ?? [],scope({...event,at:now()},project,() => undefined))) continue; }
                catch (error) { if (error instanceof AutomationError) continue; throw error; }
                matched.push({rule,run:ports.uuid("run|" + rule.id + "|" + event.id),version:active.version,definition:active.definition,project});
            }
            if (matched.length) {
                const all = runs();
                for (const m of matched) if (!all.some(r => r.id === m.run) && all.filter(r => r.rule === m.rule.id && !r.ended && !r.admitted).length >= maxQueued)
                    throw new AutomationError("busy","기다리는 실행이 너무 많습니다: " + m.rule.name);
            }
            return matched;
        },
        definitionOf: (rule: Rule) => rule.draft ?? activeVersion(rule)?.definition,
    };
}
export type Rules = ReturnType<typeof createRules>;
export type { JsonObject };
