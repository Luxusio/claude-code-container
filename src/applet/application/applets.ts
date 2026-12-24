import { asked, problemOf, ruleOf, summary, wrongValue, type Applet, type AppletDraft } from "../domain/index.js";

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
    dropRule(rule: string): Promise<void>;
    start(rule: string, requestId: string, input: unknown): Promise<{run: string}>;
}
const maximum = 100, maximumProposals = 20;

export function createApplets({store,proposals,now,refuse,place,rule,dropRule,start}: AppletPorts) {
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
    return {
        list: () => store.read(),
        /** The request is the ID, so repeating it makes one app. */
        async create(requestId: string, draft: AppletDraft): Promise<Applet> {
            checked(draft);
            const earlier = store.read().find(a => a.id === requestId);
            if (earlier) return earlier;
            if (store.read().length >= maximum) throw refuse("limit","앱은 " + maximum + "개까지 만들 수 있습니다.");
            const made: Applet = {...draft,id:requestId,revision:1,at:now(),rule:await rule(requestId,ruleOf(draft,place(draft.project)))};
            return store.update(list => { const same = list.find(a => a.id === requestId); if (!same) list.push(made); return same ?? made; });
        },
        async save(id: string, revision: number, draft: AppletDraft): Promise<Applet> {
            checked(draft);
            const before = known(id), changed = () => refuse("changed","그 사이에 앱이 바뀌었습니다. 다시 열어 확인하세요.");
            if (before.revision !== revision) throw changed();
            await rule(id,ruleOf(draft,place(draft.project)),before.rule);
            return store.update(list => {
                const found = known(id,list);
                if (found.revision !== revision) throw changed();
                // What was given for an input that is gone means nothing any more.
                const values = Object.fromEntries(Object.entries(found.values ?? {}).filter(([name]) => draft.inputs.some(i => i.name === name)));
                return list[list.indexOf(found)] = {...draft,id,rule:found.rule,at:found.at,revision:revision + 1,values};
            });
        },
        async remove(id: string) {
            const {rule} = known(id);
            await dropRule(rule);
            store.update(list => { list.splice(0,list.length,...list.filter(a => a.id !== id)); });
        },
        async run(id: string, requestId: string, values: Record<string,string>) {
            const applet = known(id), wrong = wrongValue(applet,values);
            if (wrong) throw refuse("invalid",wrong.name + ": " + wrong.text);
            // The user may have chosen another environment for the project since the last run.
            await rule(id,ruleOf(applet,place(applet.project)),applet.rule);
            const {run} = await start(applet.rule,requestId,{app:{ask:asked(applet,values),about:summary(applet,values),values}});
            store.update(list => { const found = list.find(a => a.id === id); if (found) found.values = values; });
            return {run};
        },
        propose(session: string, draft: AppletDraft) {
            const proposal = {session,draft:checked(draft),at:now()};
            proposals.update(list => { list.splice(0,list.length,...[...list.filter(p => p.session !== session),proposal].slice(-maximumProposals)); });
        },
        proposal: (session: string) => proposals.read().find(p => p.session === session)?.draft,
    };
}
