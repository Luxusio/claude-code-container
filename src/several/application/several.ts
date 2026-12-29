import { CccError } from "../../failure/domain/index.js";
import { mergedIn, mergeTask, soFar, unnamed } from "../domain/merge.js";
import { isReady, limits, roundOf, stateOf, titleOf, type Asked, type Comparison, type Failure, type Merging, type Part, type Place, type Question, type Round, type State } from "../domain/index.js";

export class SeveralError extends CccError {
    constructor(code: "not-found" | "busy" | "invalid", message: string) { super(code,message); this.name = "SeveralError"; }
}
/** `undefined`: it still runs. */
export type Outcome = ({answer: string} | {failure: Failure}) & {/** The conversation that it told of. */ talk?: string} | undefined;
interface Ports {
    store(project: string): {read(): State; update<R>(change: (state: State) => R): R};
    /** Starts one run, or finds the one of the same request. `talk`: goes on in this conversation. */
    run(project: string, request: {tool: Asked; place: Place; text: string; title: string; request: string; talk?: string}): Promise<string>;
    /** The task of the comparison, with what is too long for a command line in a file. */
    pack(project: string, place: Place, task: {rule: string; question: string; answers: string}): Promise<string>;
    /** What an AI wrote as its comparison. Undefined: it is not what was asked for. */
    comparison(answer: string): Comparison | undefined;
    /** The words of the user for one of the AIs: with what CCC adds, and with their files where the AI can read them. */
    hand(project: string, place: Place, text: string): Promise<string>;
    outcome(project: string, session: string): Promise<Outcome>;
    end(project: string, session: string): Promise<unknown>;
    /** Which one compares, if it has answered. The first counts. */
    prefers(): readonly Asked[];
    changed(project: string): void;
    now(): number;
    id(): string;
    report(error: unknown): void;
}
const failureOf = (error: unknown): Failure => ({code:error instanceof CccError ? error.code : "internal",text:error instanceof Error ? error.message.slice(0,1000) : ""});

/** Asks several AIs the same, and lets one of them compare what they said. Everything is in the store before it happens, so another server goes on with it. */
export function createSeveral(ports: Ports) {
    const {store,now,id,report} = ports, looks = new Map<string,Promise<void>>();
    const find = (all: Question[], question: string) => {
        const found = all.find(q => q.id === question);
        if (!found) throw new SeveralError("not-found","There is no such question any more.");
        return found;
    };
    /** Changes the part that a run belongs to, unless the user has removed the question or begun something else there meanwhile. False: nobody waits for that run any more. */
    function note(project: string, question: string, request: string, change: (part: Part, q: Question) => void) {
        return store(project).update(({questions}) => {
            const q = questions.find(q => q.id === question), part = q && roundOf(q).parts.find(p => p.request === request);
            if (!q || !part || part.left) return false;
            change(part,q);
            return true;
        });
    }
    /** This server ends. The next one asks for the same start again, and finds the run if there is one. */
    const isClosing = (error: unknown) => error instanceof CccError && error.code === "closing";
    async function start(project: string, q: Question, {tool,request}: Part): Promise<unknown> {
        const {place,title} = q, talk = q.talks[tool];
        const run = async (said: string, more = {}) => {
            return ports.run(project,{tool,place,title,request,text:await ports.hand(project,place,said),...more});
        };
        try {
            // Where an earlier conversation is not known, a new one hears what was said.
            const {text} = roundOf(q), session = talk === undefined ? await run(q.rounds.length > 1 ? soFar(q,tool) : text) : await run(text,{talk}).catch((error: unknown) => {
                if (!(error instanceof CccError) || error.code !== "conversation-gone") throw error;
                // Its CLI has cleared it away, so a new one hears what was said.
                return run(soFar(q,tool));
            });
            // The user went on without it while it started.
            if (!note(project,q.id,request,p => { p.session = session; })) await ports.end(project,session).catch(report);
            return undefined;
        } catch (error) {
            if (isClosing(error)) return undefined;
            if (!(error instanceof CccError)) report(error);
            note(project,q.id,request,p => { p.failure = failureOf(error); });
            return error;
        }
    }
    async function startAll(project: string, q: Question) {
        const errors = await Promise.all(roundOf(q).parts.map(p => start(project,q,p)));
        ports.changed(project);
        return errors;
    }
    async function merge(project: string, q: Question, round: Round, tries: number) {
        const answers = unnamed(round,String(round.at)), tool = ports.prefers().find(t => answers.some(a => a.tool === t)) ?? answers[0].tool, request = id();
        const isOurs = store(project).update(({questions}) => {
            const own = questions.find(o => o.id === q.id), last = own && roundOf(own);
            if (!last || last.at !== round.at) return false;
            last.merging = {tool,request,tries};
            return true;
        });
        if (isOurs) await startMerge(project,q.id);
    }
    async function startMerge(project: string, question: string) {
        const q = find(store(project).read().questions,question), round = roundOf(q), {merging} = round;
        if (!merging) return;
        const {tool,request} = merging;
        const mark = (change: (m: Merging) => void) => store(project).update(({questions}) => { const m = questions.find(o => o.id === question)?.rounds.at(-1)?.merging; if (m?.request !== request) return false; change(m); return true; });
        try {
            const text = await ports.pack(project,q.place,mergeTask(q.rounds,unnamed(round,String(round.at))));
            const session = await ports.run(project,{tool,place:q.place,title:q.title,request,text});
            if (!mark(m => { m.session = session; })) await ports.end(project,session).catch(report);
        } catch (error) {
            if (isClosing(error)) return;
            if (!(error instanceof CccError)) report(error);
            mark(m => { m.failed = true; });
        }
        ports.changed(project);
    }
    const latest = (project: string, question: string) => { const q = store(project).read().questions.find(q => q.id === question); return q && roundOf(q); };
    async function lookOnce(project: string) {
        for (const q of store(project).read().questions) {
            const round = roundOf(q);
            for (const part of round.parts) {
                if (stateOf(part) !== "working") continue;
                // The server ended before it was started, or before that was noted.
                if (part.session === undefined) {
                    await start(project,q,part);
                    ports.changed(project);
                    // It may have ended before anybody listened, so nothing would tell of its end.
                }
                const session = part.session ?? latest(project,q.id)?.parts.find(p => p.request === part.request && stateOf(p) === "working")?.session;
                if (session === undefined) continue;
                const outcome = await ports.outcome(project,session);
                if (!outcome) continue;
                const {talk,...said} = outcome;
                // One that broke off may not be there to go on with. It is asked again in a new one.
                note(project,q.id,part.request,(p,own) => { Object.assign(p,said); if (talk !== undefined && "answer" in said) own.talks[p.tool] = talk; });
                ports.changed(project);
            }
            const {merging,merged} = round;
            if (merging && !merged && !merging.failed) {
                if (merging.session === undefined) await startMerge(project,q.id);
                const now = latest(project,q.id)?.merging, session = merging.session ?? (now?.request === merging.request ? now.session : undefined);
                if (session === undefined) continue;
                const outcome = await ports.outcome(project,session);
                if (!outcome) continue;
                const said = "answer" in outcome ? ports.comparison(outcome.answer) : undefined, found = said && mergedIn(said,unnamed(round,String(round.at)),merging.tool);
                if (!found && "answer" in outcome && merging.tries < limits.tries) { await merge(project,q,round,merging.tries + 1); continue; }
                store(project).update(({questions}) => {
                    const own = questions.find(o => o.id === q.id)?.rounds.at(-1);
                    if (own?.merging?.request !== merging.request) return;
                    if (found) own.merged = found; else own.merging.failed = true;
                });
                ports.changed(project);
            }
        }
        for (const q of store(project).read().questions) if (isReady(roundOf(q))) await merge(project,q,roundOf(q),1);
    }
    /** One after the other for each project, so that no run is started twice. */
    function inTurn<T>(project: string, run: () => Promise<T>): Promise<T> {
        const own = (looks.get(project) ?? Promise.resolve()).then(run);
        const settled = own.then(() => undefined,() => undefined);
        looks.set(project,settled);
        void settled.then(() => { if (looks.get(project) === settled) looks.delete(project); });
        return own;
    }
    const look = (project: string) => inTurn(project,() => lookOnce(project));
    const partsFor = (tools: readonly Asked[]): Part[] => tools.map(tool => ({tool,request:id()}));
    const isBusy = ({parts,merging,merged}: Round) => parts.some(p => stateOf(p) === "working") || !!merging && !merged && !merging.failed;
    const own = (project: string, question: string) => find(store(project).read().questions,question);
    return {
        read:(project: string) => store(project).read().questions,
        /** Conversations that the user goes on with alone. They stay when their question is gone. */
        opened:(project: string) => store(project).read().opened,
        look,
        /** `question`: its ID, chosen by whoever asks, so that a repeated request asks nobody twice. */
        ask:(project: string, {question,text,tools,place}: {question: string; text: string; tools: readonly Asked[]; place: Place}) => inTurn(project,async () => {
            if (store(project).read().questions.some(q => q.id === question)) return;
            const made: Question = {id:question,title:titleOf(text),place,rounds:[{text,at:now(),parts:partsFor([...new Set(tools)])}],talks:{}};
            store(project).update(state => {
                state.questions.push(made);
                state.questions.splice(0,Math.max(0,state.questions.length - limits.questions));
            });
            const errors = await startAll(project,made), codes = new Set(errors.map(e => e instanceof CccError ? e.code : undefined));
            // What keeps all of them from starting is a matter of their place, for example of its container. Nothing was asked then.
            if (codes.size > 1 || codes.has(undefined)) return;
            store(project).update(state => { state.questions = state.questions.filter(q => q.id !== question); });
            ports.changed(project);
            throw errors[0];
        }),
        /** The next words to all of them, each in its own conversation. */
        more:(project: string, question: string, text: string, tools?: readonly Asked[]) => inTurn(project,async () => {
            const q = own(project,question), last = roundOf(q);
            // Its answer was lost, and it is sent again.
            if (last.text === text && isBusy(last)) return;
            if (isBusy(last)) throw new SeveralError("busy","They still work on the last question.");
            const next = tools ?? last.parts.filter(p => stateOf(p) === "answered").map(p => p.tool);
            const updated = store(project).update(({questions}) => { const found = find(questions,question); found.rounds.push({text,at:now(),parts:partsFor(next)}); return structuredClone(found); });
            await startAll(project,updated);
        }),
        /** Asks one of them again after it gave no answer. */
        again:(project: string, question: string, tool: Asked) => inTurn(project,async () => {
            const updated = store(project).update(({questions}) => {
                const q = find(questions,question), round = roundOf(q), part = round.parts.find(p => p.tool === tool);
                if (!part || stateOf(part) !== "failed") return undefined;
                delete part.failure; delete part.session;
                part.request = id();
                return structuredClone(q);
            });
            if (updated) await start(project,updated,roundOf(updated).parts.find(p => p.tool === tool)!);
            ports.changed(project);
        }),
        /** The user goes on without one of them. */
        async leave(project: string, question: string, tool: Asked) {
            const part = roundOf(own(project,question)).parts.find(p => p.tool === tool);
            if (!part || stateOf(part) === "left" || stateOf(part) === "answered") return;
            if (stateOf(part) === "working" && part.session !== undefined) await ports.end(project,part.session);
            note(project,question,part.request,p => { p.left = true; });
            ports.changed(project);
            void look(project).catch(report);
        },
        compareAgain:(project: string, question: string) => inTurn(project,async () => {
            const q = own(project,question), round = roundOf(q);
            if (round.merging?.failed) await merge(project,q,round,1);
        }),
        /** Makes the conversation with one of them a thread. Answers with its ID. */
        open(project: string, question: string, tool: Asked) {
            const talk = store(project).update(({questions,opened}) => {
                const q = find(questions,question), id = q.talks[tool];
                if (id !== undefined && !opened.some(o => o.id === id)) opened.push({id,tool,title:q.title,at:roundOf(q).at,place:q.place});
                return id;
            });
            if (talk === undefined) throw new SeveralError("not-found","The conversation of this AI is not known.");
            return talk;
        },
        async remove(project: string, question: string) {
            const {parts,merging,merged} = roundOf(own(project,question));
            for (const {session,...p} of parts) if (session !== undefined && stateOf(p) === "working") await ports.end(project,session);
            if (merging?.session !== undefined && !merged && !merging.failed) await ports.end(project,merging.session);
            store(project).update(state => { state.questions = state.questions.filter(q => q.id !== question); });
            ports.changed(project);
        },
    };
}
export type Several = ReturnType<typeof createSeveral>;
