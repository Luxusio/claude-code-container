// The rules under any order of what the user, two agents and CCC itself do. What a rule promised must hold after each step.
import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { createRules, type Rules } from "../automation/application/rules.js";
import { AutomationError } from "../automation/domain/json.js";
import { activeVersion, type Definition, type Rule } from "../automation/domain/rule.js";
import { planned, walk, type Draw, type Step, type World } from "./helpers/walk.js";

const agents = [randomUUID(),randomUUID()], words = "해 줘", place = randomUUID();
type Way = "plain" | "code" | "trust";
/** The user has to read code, and to trust the project of a session, before either may run. */
const content = (way: Way, n: number): Definition => ({trigger:{type:"manual",settings:{}},limit:n + 1,steps:[
    way === "code" ? {id:"a",type:"code",input:{},code:"export default " + n,grants:[]} : way === "trust" ? {id:"a",type:"session.start",input:{}} : {id:"a",type:"note",input:{}}]});

function world(): World {
    let file: Rule[] = [], clock = 0, trust = false, archived = false, back = 0, rules: Rules;
    const boot = () => { rules = createRules({
        store:{read:() => structuredClone(file),update(change) { const next = structuredClone(file), result = change(next); file = next; return structuredClone(result); }},
        catalog:{operation:id => ({id,title:id,effect:"read",input:{type:"object"},output:{type:"object"}}),trigger:() => ({output:{}}) as never},
        codeError:() => undefined,hash:text => text,uuid:text => text,now:() => ++clock,maxQueued:9,untrusted:() => trust ? undefined : "app",archived:() => new Set(archived ? [place] : [])}); };
    boot();
    const {id} = rules!.create("one",{name:"n0",project:place,draft:content("plain",0)});
    const read = () => rules.read(id);
    /** The draft that only the user wrote and nobody applied. */
    let own: Definition | undefined = read().draft;
    /** How it was before the agent whose change can be taken back. */
    let undo: {session: string; was: Pick<Rule,"name" | "active" | "enabled" | "draft">} | undefined;
    const shown = ({name,active,enabled,draft}: Rule) => structuredClone({name,active,enabled,draft});
    const some = (draw: Draw) => content((["plain","code","trust"] as const)[draw(3)],draw(3));
    return {
        steps:[
            (draw): Step => { const draft = some(draw), name = "u" + draw(3); return ["the user saves " + JSON.stringify(draft.steps),() => { rules.save(id,read().revision,{name,project:place,draft}); own = draft; undo = undefined; }]; },
            (draw): Step => { const name = "r" + draw(3); return ["the user renames it to " + name,() => {
                const before = read();
                // Nothing else changes, and what an agent did can still be taken back, but not the name.
                expect(shown(rules.rename(id,before.revision,name))).toEqual({...shown(before),name});
                if (undo) undo.was.name = name;
            }]; },
            (draw): Step => { const on = !!draw(2); return ["the user applies, on " + on,() => {
                const before = read(), mine = own;
                const after = rules.activate(id,before.revision,on);
                expect([after.enabled,after.draft]).toEqual([on || before.enabled,undefined]);
                if (mine) undo = undefined;
                own = undefined;
            }]; },
            () => ["the user reads the code",() => rules.review(id,rules.unread(read(),rules.definitionOf(read())!).map(u => u.hash))],
            (draw): Step => { const on = !!draw(2); return ["the user switches to " + on,() => { expect(rules.enable(id,on).enabled).toBe(on); }]; },
            (draw): Step => { trust = !!draw(2); return ["trust is " + trust,() => undefined]; },
            (draw): Step => { const next = !!draw(2); return ["archived is " + next,() => {
                const {revision,enabled} = read(), was = archived;
                archived = next;
                rules.rest();
                if (was && !next && enabled) back = clock;
                expect(read().revision).toBe(revision);
            }]; },
            () => ["CCC stops it",() => { rules.stop(id,"too often"); expect(read()).toMatchObject({enabled:false,stopped:"too often"}); }],
            () => ["the server starts again",boot],
            ...agents.map((session,n) => (draw: Draw): Step | undefined => {
                const draft = draw(2) ? some(draw) : undefined, on = [undefined,true,false][draw(3)], name = draw(2) ? "a" + n + draw(3) : undefined;
                // The tool refuses these before it asks the rules.
                if (!draft && on === undefined && name === undefined || draft && own) return undefined;
                return ["agent " + n + " " + JSON.stringify({draft:draft?.steps,on,name}),() => {
                    const before = read(), {rule,open} = rules.byAgent({id,revision:before.revision},{session,words,confined:false},{name,draft,on});
                    if (undo?.session !== session) undo = {session,was:shown(before)};
                    if (on === false) expect(rule.enabled).toBe(false);
                    if (on === undefined || open !== undefined && on) expect(rule.enabled).toBe(before.enabled);
                    if (on && open === undefined) expect(rule.enabled).toBe(true);
                    if (!draft) expect([rule.active,rule.draft]).toEqual([before.active,before.draft]);
                    else expect(open === undefined ? activeVersion(rule)!.definition : rule.draft).toEqual(draft);
                    expect(rule.name).toBe(name ?? before.name);
                }];
            }),
            () => ["the user takes it back",() => {
                const wanted = undo;
                expect(rules.undo(id,read().revision)).toBe(true);
                expect(shown(read())).toEqual(wanted!.was);
                undo = undefined;
            }],
        ],
        check() {
            const rule = read();
            if (rule.enabled) {
                expect(activeVersion(rule)).toBeDefined();
                expect(rule.stopped).toBeUndefined();
            }
            // What the user wrote waits until they apply it.
            if (own) expect(rule.draft).toEqual(own);
            // Code runs only after the user has read it.
            const active = activeVersion(rule);
            // What came while the project was archived does not count, and nothing comes meanwhile.
            if (rule.enabled) expect(rule.since).toBeGreaterThanOrEqual(back);
            expect(rules.matches({id:"e",type:"heard",data:{}},() => [],() => 0,id).matched).toHaveLength(rule.enabled && !archived ? 1 : 0);
            if (active) expect(rules.unread(rule,active.definition)).toEqual([]);
            expect(rule.by?.session).toBe(undo?.session);
        },
        refused:error => error instanceof AutomationError,
    };
}

it("keeps what the user wrote, switched and can take back, in any order", async () => { await walk(world,planned(400)); },60000);
