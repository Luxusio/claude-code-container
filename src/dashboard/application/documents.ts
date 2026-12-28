import { checkDashboard, checkLayout, defaultDashboard, defaultLayout, difference, maximumDocuments, maximumText, sameDocument, tolerate,
    type Change, type Kind, type Known, type Problem } from "../domain/index.js";

export interface Saved { id: string; revision: number; at: number; doc: unknown }
export interface Collection {
    /** Never reused, so an editor of a removed document cannot overwrite its successor. */
    next: number;
    dashboard: Saved[];
    layout: Saved[];
    selected: {dashboard?: string; layout?: string};
}
export const emptyCollection = (): Collection => ({next:1,dashboard:[],layout:[],selected:{}});
export interface Item extends Saved { builtin: boolean }
export interface DocumentPorts {
    store: {read(): Collection; update<T>(change: (content: Collection) => T): T};
    now(): number;
    known(): Known;
    changed(kind: Kind, id: string, revision: number): void;
    refuse(code: string, message: string, details?: unknown): Error;
}
/** `used`: the one that was in use where the file comes from. */
export interface Entry { kind: Kind; doc: unknown; used?: boolean }
export interface Review extends Entry { id: string; exists: boolean; revision: number; changes: Change[]; problems: Problem[] }
const builtins = {dashboard:defaultDashboard,layout:defaultLayout};
const idOf = (doc: unknown) => { const id = (doc as {id?: unknown} | null)?.id; return typeof id === "string" ? id : ""; };

export function createDocuments({store,now,known,changed,refuse}: DocumentPorts) {
    const oversized = (doc: unknown) => JSON.stringify(doc ?? null).length > maximumText;
    const check = (kind: Kind, doc: unknown, about = known()): Problem[] => oversized(doc) ? [{level:"error",path:"",message:"설정이 너무 큽니다. 한 화면은 " + maximumText + "자까지 저장할 수 있습니다."}] : kind === "dashboard" ? checkDashboard(doc,about) : checkLayout(doc,about);
    function items(content: Collection, kind: Kind): Item[] {
        const saved = content[kind].map(s => ({...s,builtin:false})), standard = builtins[kind];
        return saved.some(s => s.id === standard.id) ? saved : [{id:standard.id,revision:0,at:0,doc:standard,builtin:true},...saved];
    }
    /** Errors that must stop a save. References that were broken before stay allowed. */
    function verified(kind: Kind, doc: unknown, before: unknown, imported = false) {
        const about = known();
        const problems = tolerate(check(kind,doc,about),imported ? "all" : before === undefined ? [] : check(kind,before,about));
        if (problems.some(p => p.level === "error")) throw refuse("invalid","저장하지 않았습니다. 표시된 문제를 먼저 고치세요.",{problems});
        return problems;
    }
    function write(content: Collection, kind: Kind, doc: unknown) {
        const id = idOf(doc), index = content[kind].findIndex(s => s.id === id);
        if (index < 0 && content[kind].length >= maximumDocuments) throw refuse("limit",maximumDocuments + "개까지 저장할 수 있습니다. 쓰지 않는 것을 먼저 삭제하세요.");
        const saved = {id,revision:content.next++,at:now(),doc};
        if (index < 0) content[kind].push(saved); else content[kind][index] = saved;
        return saved.revision;
    }
    return {
        list(kind: Kind) {
            const content = store.read(), all = items(content,kind), selected = content.selected[kind];
            return {items:all,selected:all.some(i => i.id === selected) ? selected! : builtins[kind].id,standard:builtins[kind] as unknown};
        },
        /** Reads only. `base` is the document the change started from. */
        check(kind: Kind, doc: unknown, imported = false) {
            const saved = items(store.read(),kind).find(i => i.id === idOf(doc));
            const about = known();
            return tolerate(check(kind,doc,about),imported ? "all" : saved ? check(kind,saved.doc,about) : []);
        },
        save(kind: Kind, id: string, base: number, doc: unknown) {
            if (idOf(doc) !== id) throw refuse("invalid","ID를 바꾸려면 복제한 뒤 이름을 정하세요.",{problems:[{level:"error",path:"id",message:"저장된 ID와 다릅니다: " + id}]});
            const before = items(store.read(),kind).find(i => i.id === id);
            const problems = verified(kind,doc,before?.doc);
            const {revision,wrote} = store.update(content => {
                const current = items(content,kind).find(i => i.id === id);
                // Also covers a repeated request whose first answer was lost.
                if (current && !current.builtin && JSON.stringify(current.doc) === JSON.stringify(doc)) return {revision:current.revision,wrote:false};
                if ((current?.revision ?? 0) !== base) throw refuse("changed",current ? "다른 화면에서 먼저 저장했습니다. 차이를 확인하세요." : "다른 화면에서 삭제했습니다. 저장하면 새로 만듭니다.",
                    {revision:current?.revision ?? 0,doc:current?.doc,changes:current ? difference(current.doc,doc) : []});
                return {revision:write(content,kind,doc),wrote:true};
            });
            if (wrote) changed(kind,id,revision);
            return {revision,problems};
        },
        /** Removing the built-in ID brings the version of this CCC back. */
        remove(kind: Kind, id: string, base: number) {
            const removed = store.update(content => {
                const index = content[kind].findIndex(s => s.id === id);
                if (index < 0) return false;
                if (content[kind][index].revision !== base) throw refuse("changed","다른 화면에서 먼저 저장했습니다. 다시 확인하세요.",{revision:content[kind][index].revision,doc:content[kind][index].doc,changes:[]});
                content[kind].splice(index,1);
                if (content.selected[kind] === id) delete content.selected[kind];
                return true;
            });
            if (removed) changed(kind,id,0);
        },
        select(kind: Kind, id: string) {
            const revision = store.update(content => {
                const item = items(content,kind).find(i => i.id === id);
                if (!item) throw refuse("not-found","삭제된 화면입니다. 목록을 새로 고치세요.");
                content.selected[kind] = id;
                return item.revision;
            });
            changed(kind,id,revision);
        },
        /** Only what the user saved. The built-in version belongs to each CCC. */
        saved(): Entry[] {
            const content = store.read();
            return (["dashboard","layout"] as const).flatMap(kind => content[kind].map(({id,doc}) => ({kind,doc,used:id === (content.selected[kind] ?? builtins[kind].id)})));
        },
        /** What an import would change. Nothing is written, started or installed. */
        review(entries: Entry[]): Review[] {
            const content = store.read(), about = known();
            return entries.map(({kind,doc,used = false}) => {
                const id = idOf(doc), current = items(content,kind).find(i => i.id === id);
                return {kind,doc,used,id,exists:Boolean(current),revision:current?.revision ?? 0,changes:current && !oversized(doc) ? difference(current.doc,doc) : [],problems:tolerate(check(kind,doc,about),"all")};
            });
        },
        /** All or nothing. Every entry carries the revision that was reviewed. Where the user had nothing of a kind, the one marked as used is used from now on.
         *  `chosen`: the kinds for which that happened. */
        accept(entries: (Entry & {revision: number})[], also: () => void = () => {}) {
            for (const {kind,doc} of entries) verified(kind,doc,undefined,true);
            const names = entries.map(e => e.kind + "/" + idOf(e.doc));
            if (new Set(names).size !== names.length) throw refuse("invalid","같은 ID가 두 번 들어 있습니다.");
            const {written,chosen} = store.update(content => {
                const fresh = (["dashboard","layout"] as const).filter(kind => !content[kind].length);
                const list = entries.map(entry => ({entry,current:items(content,entry.kind).find(i => i.id === idOf(entry.doc))}));
                if (list.some(({entry,current}) => (current?.revision ?? 0) !== entry.revision)) throw refuse("changed","확인한 뒤에 화면 설정이 바뀌었습니다. 다시 확인하세요.");
                const result = list.filter(({entry,current}) => !current || !sameDocument(current.doc,entry.doc))
                    .map(({entry}) => ({kind:entry.kind,id:idOf(entry.doc),revision:write(content,entry.kind,entry.doc)}));
                const chosen = fresh.filter(kind => {
                    const one = entries.find(e => e.kind === kind && e.used);
                    if (one) content.selected[kind] = idOf(one.doc);
                    return one;
                });
                also(); // a refusal here leaves the documents as they were
                return {written:result,chosen};
            });
            for (const {kind,id,revision} of written) changed(kind,id,revision);
            return {written:written.length,chosen};
        },
    };
}
export type Documents = ReturnType<typeof createDocuments>;
