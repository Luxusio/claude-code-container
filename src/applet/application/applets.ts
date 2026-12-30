import { asked, given, problemOf, ruleOf, summary, unfit, wrongValue, type Applet, type AppletDraft } from "../domain/index.js";

interface Store<T> { read(): T; update<R>(change: (value: T) => R): R }
export type AppletStore = Store<Applet[]>;
export interface Proposal { session: string; draft: AppletDraft; at: number }
export type ProposalStore = Store<Proposal[]>;
export interface AppletPorts {
    store: AppletStore;
    proposals: ProposalStore;
    now(): number;
    refuse(code: string, message: string, details?: unknown): Error;
    /** Where new sessions of the project run. */
    place(project: string): {environment: "local" | "docker"; profile: string};
    /** Makes the automation, or gives it this content. Returns its ID. The same request makes one. */
    rule(requestId: string, content: ReturnType<typeof ruleOf>, rule?: string): Promise<string>;
    /** Whether the user still has this automation. */
    hasRule(rule: string): boolean;
    dropRule(rule: string): Promise<void>;
    start(rule: string, requestId: string, input: unknown): Promise<{run: string}>;
}
const maximum = 100, maximumProposals = 20;

export function createApplets({store,proposals,now,refuse,place,rule,hasRule,dropRule,start}: AppletPorts) {
    const busy = new Map<string,Promise<unknown>>();
    async function exclusive<R>(id: string, task: () => Promise<R>): Promise<R> {
        const prev = busy.get(id) ?? Promise.resolve();
        let release!: () => void;
        const next = new Promise<void>(resolve => { release = resolve; });
        const tail = prev.then(() => next);
        busy.set(id,tail);
        await prev;
        try { return await task(); }
        finally {
            release();
            if (busy.get(id) === tail) busy.delete(id);
        }
    }
    function known(id: string, list = store.read()) {
        const found = list.find(a => a.id === id);
        if (!found) throw refuse("not-found","삭제된 앱입니다.");
        return found;
    }
    function checked(draft: AppletDraft) {
        const wrong = problemOf(draft);
        if (wrong) throw refuse("invalid",wrong);
        return draft;
    }
    /** Gives the automation of the app this content. The user may have deleted it by itself. Its name is used up then, so the app gets another one. */
    async function follow(applet: Applet, draft: AppletDraft) {
        const kept = hasRule(applet.rule), id = await rule(kept ? applet.id : applet.id + "|" + applet.rule,ruleOf(draft,place(draft.project)),applet.rule);
        if (id !== applet.rule) store.update(list => { const found = list.find(a => a.id === applet.id); if (found) found.rule = id; });
        return id;
    }
    return {
        list: () => store.read(),
        /** The request is the ID, so repeating it makes one app. */
        create(requestId: string, draft: AppletDraft): Promise<Applet> {
            checked(draft);
            return exclusive(requestId,async () => {
                const earlier = store.read().find(a => a.id === requestId);
                if (earlier) return earlier;
                if (store.read().length >= maximum) throw refuse("limit","앱은 " + maximum + "개까지 만들 수 있습니다.");
                const made: Applet = {...draft,id:requestId,revision:1,at:now(),rule:await rule(requestId,ruleOf(draft,place(draft.project)))};
                return store.update(list => { const same = list.find(a => a.id === requestId); if (!same) list.push(made); return same ?? made; });
            });
        },
        save(id: string, revision: number, draft: AppletDraft): Promise<Applet> {
            checked(draft);
            return exclusive(id,async () => {
                const before = known(id), changed = () => refuse("changed","그 사이에 앱이 바뀌었습니다. 다시 열어 확인하세요.");
                if (before.revision !== revision) throw changed();
                await follow(before,draft);
                return store.update(list => {
                    const found = known(id,list);
                    if (found.revision !== revision) throw changed();
                    // What was given for an input that is gone means nothing any more.
                    const values = Object.fromEntries(Object.entries(found.values ?? {}).filter(([name]) => draft.inputs.some(i => i.name === name)));
                    return list[list.indexOf(found)] = {...draft,id,rule:found.rule,at:found.at,revision:revision + 1,values};
                });
            });
        },
        remove(id: string) {
            return exclusive(id,async () => {
                const {rule} = known(id);
                await dropRule(rule);
                store.update(list => { list.splice(0,list.length,...list.filter(a => a.id !== id)); });
            });
        },
        run(id: string, requestId: string, values: Record<string,string>) {
            return exclusive(id,async () => {
                const applet = known(id), wrong = wrongValue(applet,values);
                if (wrong) throw refuse("invalid",wrong.name + ": " + wrong.text);
                const whole = unfit(applet,values);
                if (whole) throw refuse("invalid",whole);
                // The user may have chosen another environment for the project since the last run.
                const {run} = await start(await follow(applet,applet),requestId,{app:{ask:asked(applet,values),input:given(applet,values),about:summary(applet,values),values}});
                store.update(list => { const found = list.find(a => a.id === id); if (found) found.values = values; });
                return {run};
            });
        },
        propose(session: string, draft: AppletDraft) {
            const proposal = {session,draft:checked(draft),at:now()};
            proposals.update(list => { list.splice(0,list.length,...[...list.filter(p => p.session !== session),proposal].slice(-maximumProposals)); });
        },
        proposal: (session: string) => proposals.read().find(p => p.session === session)?.draft,
    };
}
