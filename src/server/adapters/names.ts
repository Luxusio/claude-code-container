import { z } from "zod";
import type { Naming } from "../../agent/adapters/server.js";
import { cleanName, firstLine, nameFrom } from "../../agent/domain/name.js";
import { origins } from "../../terminal/domain/index.js";
import { knownFolder } from "../../terminal/adapters/protocol.js";
import type { LaterReferences } from "../../terminal/domain/session.js";
import { jsonStore } from "./json-store.js";

const entry = z.object({project:z.uuid(),at:z.number(),
    /** The next prompt that can give a name gives it. */
    wanted:z.literal(true).optional(),
    auto:z.string().optional(),
    /** The user's own name, which always wins. */
    own:z.string().optional(),
    /** An agent started it, and the user wants it in the list all the same. */
    pinned:z.literal(true).optional(),
    /** How it came about, if a terminal owner of an earlier version could not keep that. */
    origin:z.enum(origins).optional(),
    forkOf:z.uuid().optional(),
    startFolder:knownFolder.optional(),
    otherFolders:z.array(knownFolder).optional()});
const content = z.record(z.uuid(),entry);
type Names = z.infer<typeof content>;
/** A session that just started may be missing in a list that was read before. */
const settled = 60000;

/** Names of sessions, which ones the user pinned, and what an earlier terminal owner could not keep, by session.
 *  The owner itself keeps only the name that a session was started with. */
export function sessionNames(options: {enabled(): boolean; report(error: unknown): void; now?(): number}) {
    const {report,now = Date.now} = options;
    const store = jsonStore<Names>({file:"sessions/names.json",version:1,schema:content,initial:() => ({})});
    /** A session works without its name as well. */
    const safely = <T>(run: () => T, otherwise: T): T => { try { return run(); } catch (error) { report(error); return otherwise; } };
    const enabled = () => safely(options.enabled,false);
    function expect(project: string, session: string, earlier?: string, titled = false) {
        safely(() => store.update(names => {
            const {auto,own,wanted} = (earlier && names[earlier]) || {};
            const known = (auto !== undefined && !wanted) || own !== undefined;
            if (titled && !known) return;
            names[session] = {
                project,at:now(),
                ...(auto !== undefined ? {auto} : {}),
                ...(own !== undefined ? {own} : {}),
                ...(known ? {} : {wanted:true as const}),
            };
        }),undefined);
    }
    /** Whether the session has a new name now. */
    function offer(session: string, line: string) {
        const name = nameFrom(line);
        if (!name) return false;
        let named = false;
        safely(() => store.update(names => {
            const known = names[session];
            if (!known?.wanted) return;
            delete known.wanted;
            known.auto = name;
            named = true;
        }),undefined);
        return named;
    }
    return {
        /** `changed` hears that a list shows another name now. */
        of: (project: string, changed: (session: string) => void): Naming => ({
            expect:session => { if (enabled()) expect(project,session); },
            wanted:session => enabled() && safely(() => store.look()[session]?.wanted === true,false),
            offer(session,line) { if (enabled() && offer(session,line)) changed(session); },
        }),
        /** `earlier`: the session whose conversation this one continues. It hands on its name.
         *  `titled`: its title says already what it is about, so no prompt names it. */
        expect(project: string, session: string, earlier?: string, titled?: boolean) { if (enabled() || earlier) expect(project,session,earlier,titled); },
        /** The first prompt is known already, because CCC gives it. */
        given(project: string, session: string, prompt: string) {
            if (!enabled()) return;
            expect(project,session);
            offer(session,firstLine(prompt));
        },
        /** Records an automatic title without clobbering a manual user rename. Respects `sessions.nameFromPrompt`:
         *  `promptTitle` is only stored when enabled; otherwise `fallback` is stored with `wanted: true` so a real prompt can replace it later. */
        auto(project: string, session: string, promptTitle: string | undefined, fallback: string): {changed: boolean; title?: string} {
            const prompt = enabled() ? cleanName(promptTitle ?? "") : "";
            const label = cleanName(fallback);
            let result: {changed: boolean; title?: string} = {changed:false};
            safely(() => store.update(names => {
                const known = names[session];
                if (known?.own) { result = {changed:false,title:known.own}; return; }
                if (prompt) {
                    if (known?.auto && !known.wanted) { result = {changed:false,title:known.auto}; return; }
                    const next = {...known,project,at:now(),auto:prompt};
                    delete next.wanted;
                    names[session] = next;
                    result = {changed:true,title:prompt};
                    return;
                }
                if (known?.auto) { result = {changed:false,title:known.auto}; return; }
                if (!label) return;
                names[session] = {...known,project,at:now(),auto:label,wanted:true};
                result = {changed:true,title:label};
            }),undefined);
            return result;
        },
        /** Whether the user manually renamed this session (including to "메인 대화"). */
        hasOwn:(session: string) => safely(() => store.look()[session]?.own !== undefined,false),
        /** Whether this session has an automatic name in `names.json` (superseding its raw terminal-owner title). */
        hasAuto:(session: string) => safely(() => store.look()[session]?.auto !== undefined,false),
        /** Whether this session holds a fallback label awaiting a prompt-derived title while `sessions.nameFromPrompt` is on. */
        wantsAuto:(session: string) => enabled() && safely(() => {
            const known = store.look()[session];
            return known?.wanted === true && known.auto !== undefined && known.own === undefined;
        },false),
        /** Whether prompt-derived session naming is currently enabled. */
        usesPrompt:() => enabled(),
        /** An empty title returns to the automatic name. */
        rename(project: string, session: string, title: string) {
            const own = cleanName(title);
            store.update(names => {
                const known = names[session] ??= {project,at:now()};
                if (own) known.own = own;
                else delete known.own;
            });
        },
        pin(project: string, session: string, pinned: boolean) {
            store.update(names => {
                const known = names[session] ??= {project,at:now()};
                if (pinned) known.pinned = true;
                else delete known.pinned;
            });
        },
        began(project: string, session: string, {origin,forkOf,startFolder,otherFolders}: LaterReferences) {
            safely(() => store.update(names => {
                Object.assign(names[session] ??= {project,at:now()},{origin,forkOf,startFolder,otherFolders});
            }),undefined);
        },
        beginnings: (project: string) => new Map<string,LaterReferences>(safely(() => Object.entries(store.look()),[]).flatMap(([id,n]) => {
            const {origin,forkOf,startFolder,otherFolders} = n;
            return n.project === project && (origin || forkOf || startFolder || otherFolders) ? [[id,{origin,forkOf,startFolder,otherFolders}] as const] : [];
        })),
        pinned: (project: string) => new Set(safely(() => Object.entries(store.look()),[]).flatMap(([id,n]) => n.project === project && n.pinned ? [id] : [])),
        /** `listed`: every session of the project, if that is known for certain. The names of others are removed. */
        read(project: string, listed?: Set<string>): Map<string,string> {
            return safely(() => {
                let names = store.look();
                const gone = ([id,n]: [string,Names[string]]) => n.project === project && !listed!.has(id) && now() - n.at > settled;
                if (listed && Object.entries(names).some(gone)) names = store.update(current => {
                    for (const item of Object.entries(current)) if (gone(item)) delete current[item[0]];
                    return current;
                });
                return new Map(Object.entries(names).flatMap(([id,n]) => {
                    const name = n.project === project ? n.own ?? n.auto : undefined;
                    return name ? [[id,name] as const] : [];
                }));
            },new Map());
        },
    };
}
export type SessionNames = ReturnType<typeof sessionNames>;
