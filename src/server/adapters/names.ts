import { z } from "zod";
import type { Naming } from "../../agent/adapters/server.js";
import { cleanName, firstLine, nameFrom } from "../../agent/domain/name.js";
import { jsonStore } from "./json-store.js";

const entry = z.object({project:z.uuid(),at:z.number(),
    /** The next prompt that can give a name gives it. */
    wanted:z.literal(true).optional(),
    auto:z.string().optional(),
    /** The user's own name, which always wins. */
    own:z.string().optional()});
const content = z.record(z.uuid(),entry);
type Names = z.infer<typeof content>;
/** A session that just started may be missing in a list that was read before. */
const settled = 60000;

/** Names of sessions, by session. The terminal owner keeps only the name that a session was started with. */
export function sessionNames(options: {enabled(): boolean; report(error: unknown): void; now?(): number}) {
    const {report,now = Date.now} = options;
    const store = jsonStore<Names>({file:"sessions/names.json",version:1,schema:content,initial:() => ({})});
    /** A session works without its name as well. */
    const safely = <T>(run: () => T, otherwise: T): T => { try { return run(); } catch (error) { report(error); return otherwise; } };
    const enabled = () => safely(options.enabled,false);
    function expect(project: string, session: string, earlier?: string, titled = false) {
        safely(() => store.update(names => {
            const {auto,own} = (earlier && names[earlier]) || {};
            const known = auto !== undefined || own !== undefined;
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
            wanted:session => enabled() && safely(() => store.read()[session]?.wanted === true,false),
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
        /** An empty title returns to the automatic name. */
        rename(project: string, session: string, title: string) {
            const own = cleanName(title);
            store.update(names => {
                const known = names[session] ??= {project,at:now()};
                if (own) known.own = own;
                else delete known.own;
            });
        },
        /** `listed`: every session of the project, if that is known for certain. The names of others are removed. */
        read(project: string, listed?: Set<string>): Map<string,string> {
            return safely(() => {
                let names = store.read();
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
