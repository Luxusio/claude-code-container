import { isLooking, wrongIn, type Step } from "../domain/index.js";
import { Elsewhere, Unfit, type Holder, type Kind, type LoanPorts, type Running, type View } from "../ports/index.js";

/** What the tool answers. `picture` goes beside the text. */
export interface Answer { state: string; [more: string]: unknown; picture?: Buffer; /** JPEG if nothing is said. */ pictureType?: string }
interface Loan extends Holder { browser: string; name: string; /** What the user agreed to open. */ opened: Set<string>; running?: Running; /** The card that the user has not answered. */ card?: string; pictures: Buffer[]; over?: true; /** One thing after the other: a page has one state. */ turn: Promise<unknown> }

const refused = (why: string): Answer => ({state:"refused",why});
const asked: Answer = {state:"asked",next:"The user decides on a card in CCC. Go on with something else, or end your turn. CCC tells you the decision. Do not ask again."};
const shown = ({picture,...view}: View, state: string, more: object = {}): Answer => ({state,...more,...view,...(picture ? {picture} : {})});
const words = (error: unknown) => error instanceof Error ? error.message.split("\n")[0] : String(error);

/** Signed-in browsers that agents have now. This lives as long as the server: when it ends, the browsers end too and nobody has one. */
export function createLoans(ports: LoanPorts, kind: Kind) {
    const {placeOf} = kind, nothing = refused("You have no " + kind.name + ". Get one with device_borrow.");
    /** Of a place without an agreement the agent learns only where it is. */
    const elsewhere = ({message,place,tabs}: Elsewhere): Answer => ({state:"elsewhere",place,why:message,next:"To look at it, call device_borrow with \"" + kind.addressOf(place) + "\" and the user decides. It stays as it is meanwhile. To go back, open an earlier one with device_borrow" + (tabs ? " or see another tab" : "") + ".",...(tabs ? {tabs} : {})});
    /** By browser. */
    const loans = new Map<string,Loan>();
    const of = (session: string) => [...loans.values()].find(l => l.session === session);

    /** An agent that has too many messages already gets no further one. What happened has happened all the same. */
    const tell = (loan: Loan, text: string, id: string) => { try { ports.tell(loan,text,id); } catch (error) { ports.report(error); } };
    async function end(loan: Loan, said?: string) {
        if (loan.over) return;
        loan.over = true;
        if (loan.card) ports.withdraw(loan,loan.card);
        // The folder is free only once the browser is gone.
        try { await loan.running?.close(); } catch (error) { ports.report(error); }
        if (loans.get(loan.browser) === loan) loans.delete(loan.browser);
        ports.forget(loan.session);
        ports.changed(loan.project);
        if (said) tell(loan,said,ports.id());
    }
    /** Shows a card, and carries out `yes` once the user agrees. The answer comes at once if they are quick, else later as a message. */
    async function ask(loan: Loan, tool: string, about: Record<string,string>, yes: (keep: boolean) => Promise<Answer>, no: () => Answer, signal: AbortSignal): Promise<Answer> {
        const id = ports.id(), left = new AbortController();
        let give: ((answer: Answer) => void) | undefined;
        const quick = new Promise<Answer>(done => { give = done; });
        const deliver = (answer: Answer, agreed: boolean) => {
            left.abort();
            if (give) return give(answer);
            // A message counts as words of CCC. What a page says is never in it, also not what went wrong there.
            const {state,done} = answer;
            tell(loan,!agreed ? "The user said no. Do not ask for the same again. Go on without it, or say what you cannot do."
                : loan.over ? "The user agreed, but the " + kind.name + " did not start. You can ask for it again later."
                : state === "stopped" ? "The user agreed, but CCC stopped after " + String(done) + " of the steps. Look at the page with borrowed_see."
                : state === "refused" ? "The user agreed, but it did not work. Look at the page with borrowed_see." : "The user agreed, and it is done. Look at the page with borrowed_see.",id);
        };
        loan.card = id;
        const canAsk = ports.ask(loan,id,tool,{device:kind.name,browser:loan.name,...about,...(loan.local ? {local:"yes"} : {})},(allow,keep) => {
            loan.card = undefined;
            loan.pictures = [];
            void (async () => allow ? yes(keep) : no())().catch((error: unknown) => refused(words(error))).then(answer => { deliver(answer,allow); }).catch(ports.report);
        });
        if (!canAsk) { loan.card = undefined; return refused("CCC cannot ask the user now. Try again later."); }
        ports.changed(loan.project);
        const answer = await Promise.race([quick,ports.patience(AbortSignal.any([signal,left.signal])).then(() => undefined)]);
        // The answer may have come in the same moment.
        give = undefined;
        return answer ?? asked;
    }
    const inTurn = <T>(loan: Loan, run: () => Promise<T>): Promise<T> => {
        const next = loan.turn.catch(() => undefined).then(run);
        loan.turn = next;
        return next;
    };
    /** What the user agreed to open: in this loan, or for the project for good. */
    const agreedTo = (loan: Pick<Loan,"browser" | "project" | "opened">) => [...loan.opened,...ports.browsers().find(b => b.id === loan.browser)?.agreed.filter(a => a.project === loan.project).map(a => a.address) ?? []];
    const isAgreed = (loan: Parameters<typeof agreedTo>[0], place: string) => agreedTo(loan).some(a => placeOf(a) === place);
    /** What the browser shows, as far as the user agreed to it. */
    const look = async (loan: Loan, state: string, more: object = {}, tab?: number): Promise<Answer> => {
        try { return shown(await loan.running!.see(tab),state,more); }
        catch (error) { if (error instanceof Elsewhere) return elsewhere(error); throw error; }
    };
    /** Opens the page in the browser, which starts now if it does not run. `stay`: it is there already. */
    const enter = (loan: Loan, address: string, stay = false) => inTurn(loan,async () => {
        if (loan.over) return refused("It was given back.");
        if (!loan.running) {
            try {
                const running = await ports.start(loan.browser,place => isAgreed(loan,place),() => { void end(loan,"The " + kind.name + " that you had was closed, so you have it no more. Ask for it again if you need it."); });
                if (loan.over as unknown) { await running.close(); return refused("It was given back."); }
                loan.running = running;
            } catch (error) {
                await end(loan);
                return refused("The " + kind.name + " did not start: " + words(error));
            }
            ports.changed(loan.project);
        }
        try { if (!stay) await loan.running.open(address); }
        catch (error) { return refused("It did not open: " + words(error)); }
        return look(loan,"open",{browser:loan.name});
    });

    async function borrow(holder: Holder, {browser,address,reason}: {browser?: string; address: string; reason: string}, signal: AbortSignal): Promise<Answer> {
        const place = placeOf(address), all = ports.browsers();
        if (!place) return refused(kind.wrongAddress);
        if (!all.length) return {...refused("There is no " + kind.name + "."),next:kind.missing};
        const own = of(holder.session), named = browser === undefined ? undefined : all.find(b => b.name === browser);
        if (browser !== undefined && !named) return {...refused("There is no " + kind.name + " of this name."),browsers:all.map(b => b.name)};
        if (own && named && named.id !== own.browser) return refused("You have " + own.name + ". Give it back first with borrowed_return.");
        if (!own && !named && all.length > 1) return {state:"choose",why:"Say which " + kind.name + ".",browsers:all.map(({name,address}) => ({name,address}))};
        // Also while the first call still waits, for the user or for the start.
        if (own && (own.card || !own.running)) return asked;
        const chosen = all.find(b => b.id === (own?.browser ?? named?.id ?? all[0].id))!;
        if (!own && loans.has(chosen.id)) return {state:"in use",why:"Another session has it. Try again when it is done, or ask the user."};
        // Taken before anything is waited for, so that no second one gets it meanwhile.
        const loan: Loan = own ?? {...holder,browser:chosen.id,name:chosen.name,opened:new Set(),pictures:[],turn:Promise.resolve()};
        if (!own) {
            loans.set(chosen.id,loan);
            const isInUse = await ports.inUse(chosen.id).catch(() => false);
            if (loan.over as unknown) return refused("It was given back.");
            if (isInUse) {
                loans.delete(chosen.id);
                return {state:"in use",why:kind.inUse};
            }
            ports.note({session:holder.session,project:holder.project,browser:chosen.id});
            ports.changed(holder.project);
        }
        const exact = kind.exact(address), isKnown = isAgreed(loan,place);
        // Also an address can do something, so each one is agreed to and not only its site.
        if (agreedTo(loan).includes(exact)) { loan.opened.add(exact); return enter(loan,exact); }
        const answer = await ask(loan,"device_borrow",{address:exact,place,reason,...(isKnown ? {more:"page"} : own ? {more:"place"} : {})},async keep => {
            // A sign-in leads through other sites, and loading them anew would lose the way.
            const stay = !isKnown && exact === kind.addressOf(place) && !!loan.running?.shows(place);
            loan.opened.add(exact);
            if (keep) ports.agree(loan.browser,holder.project,exact);
            return enter(loan,exact,stay);
        },() => {
            if (!loan.running) void end(loan);
            return refused("The user said no. Do not ask for it again. Go on without it, or say what you cannot do.");
        },signal);
        if (answer.state === "refused" && !loan.running) await end(loan);
        return answer;
    }
    async function install(session: string, path: string): Promise<Answer> {
        const loan = of(session);
        if (!loan) return nothing;
        const {running} = loan;
        if (!running || loan.card) return asked;
        if (!running.install) return refused("Apps can only be installed on Android.");
        try {
            return await inTurn(loan,async () => {
                const {app,started} = await running.install!(path);
                return {...started ? await look(loan,"started") : {state:"installed"},installed:app};
            });
        } catch (error) {
            if (!(error instanceof Unfit) && !loan.over) ports.report(error);
            return refused(words(error));
        }
    }
    async function see(session: string, tab?: number): Promise<Answer> {
        const loan = of(session);
        if (!loan) return nothing;
        if (!loan.running) return asked;
        // Another tab would leave the place that the user looks at on the card.
        if (loan.card && tab !== undefined) return asked;
        return inTurn(loan,() => look(loan,"open",{},tab)).catch((error: unknown) => refused(words(error)));
    }
    async function act(session: string, steps: Step[], reason: string, signal: AbortSignal): Promise<Answer> {
        const loan = of(session), wrong = wrongIn(steps);
        if (!loan) return nothing;
        if (wrong) return refused(wrong);
        if (!loan.running || loan.card) return asked;
        const {running} = loan;
        /** What the page shows afterwards. The steps are done, also if nobody can look. */
        const carry = (plan: Awaited<ReturnType<Running["plan"]>>) => inTurn(loan,async () => {
            const {done,stopped} = await plan.run(), {picture:_picture,...view} = await look(loan,"done").catch((): Answer => ({state:"done",text:"The page cannot be read now. Use borrowed_see."}));
            return {...view,state:stopped ? "stopped" : "done",done,...(stopped ? {why:stopped} : {})};
        });
        try {
            const plan = await inTurn(loan,() => running.plan(steps));
            if (plan.isFree || isLooking(steps)) return await carry(plan);
            if (loan.card || loan.over) return asked;
            loan.pictures = plan.pictures;
            return await ask(loan,"borrowed_act",{address:plan.address,reason,steps:JSON.stringify(plan.steps),pictures:String(plan.pictures.length),size:plan.size.width + "/" + plan.size.height},() => carry(plan),
                () => refused("The user said no to this. Do not ask for the same again. Go on without it, or ask the user what they want."),signal);
        } catch (error) {
            if (error instanceof Elsewhere) return elsewhere(error);
            if (!(error instanceof Unfit) && !loan.over) ports.report(error);
            return refused(words(error));
        }
    }
    return {
        borrow,see,act,install,has:(session: string) => of(session) !== undefined,
        async log(session: string): Promise<Answer> { const loan = of(session); return loan ? {state:"open",log:await loan.running?.log() ?? []} : nothing; },
        async giveBack(session: string): Promise<Answer> {
            const loan = of(session);
            if (!loan) return nothing;
            await end(loan);
            return {state:"returned"};
        },
        /** The user wants it back. */
        async takeBack(browser: string) { const loan = loans.get(browser); if (loan) await end(loan,"The user took the " + kind.name + " back. Do not ask for it again unless they want it."); },
        async sessionEnded(session: string) { const loan = of(session); if (loan) await end(loan); },
        /** Who has it. `waits`: the user has not agreed yet. */
        holder(browser: string) { const loan = loans.get(browser); return loan && {project:loan.project,session:loan.session,...(loan.running ? {} : {waits:true as const})}; },
        /** What a card shows. */
        picture(session: string, card: string, index: number) { const loan = of(session); return loan?.card === card ? loan.pictures.at(index) : undefined; },
        async stop() { await Promise.all([...loans.values()].map(async l => { l.over = true; await l.running?.close().catch(ports.report); })); loans.clear(); },
    };
}
