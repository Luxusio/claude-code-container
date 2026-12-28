import { complete, isLooking, siteOf, wrongIn, type Step } from "../domain/index.js";
import { Unfit, type Holder, type LoanPorts, type Running, type View } from "../ports/index.js";

/** What the tool answers. `picture` goes beside the text. */
export interface Answer { state: string; [more: string]: unknown; picture?: Buffer }
interface Loan extends Holder { browser: string; name: string; sites: Set<string>; running?: Running; /** The card that the user has not answered. */ card?: string; pictures: Buffer[]; over?: true; /** One thing after the other: a page has one state. */ turn: Promise<unknown> }

const refused = (why: string): Answer => ({state:"refused",why});
const nothing = refused("You have no browser. Get one with device_borrow.");
const asked: Answer = {state:"asked",next:"The user decides on a card in CCC. Go on with something else, or end your turn. CCC tells you the decision. Do not ask again."};
const shown = ({picture,...view}: View, state: string, more: object = {}): Answer => ({state,...more,...view,...(picture ? {picture} : {})});
const words = (error: unknown) => error instanceof Error ? error.message.split("\n")[0] : String(error);

/** Signed-in browsers that agents have now. This lives as long as the server: when it ends, the browsers end too and nobody has one. */
export function createLoans(ports: LoanPorts) {
    /** By browser. */
    const loans = new Map<string,Loan>();
    const of = (session: string) => [...loans.values()].find(l => l.session === session);

    async function end(loan: Loan, said?: string) {
        if (loan.over) return;
        loan.over = true;
        if (loan.card) ports.withdraw(loan,loan.card);
        // The folder is free only once the browser is gone.
        try { await loan.running?.close(); } catch (error) { ports.report(error); }
        if (loans.get(loan.browser) === loan) loans.delete(loan.browser);
        ports.forget(loan.session);
        if (said) ports.tell(loan,said,ports.id());
        ports.changed(loan.project);
    }
    /** Shows a card, and carries out `yes` once the user agrees. The answer comes at once if they are quick, else later as a message. */
    async function ask(loan: Loan, tool: string, about: Record<string,string>, yes: (keep: boolean) => Promise<Answer>, no: () => Answer, signal: AbortSignal): Promise<Answer> {
        const id = ports.id(), left = new AbortController();
        let give: ((answer: Answer) => void) | undefined;
        const quick = new Promise<Answer>(done => { give = done; });
        const deliver = (answer: Answer) => {
            left.abort();
            if (give) return give(answer);
            // What a page says goes only into the answer of a tool, never into a message of CCC.
            const {state,why,done} = answer;
            ports.tell(loan,(state === "done" || state === "open" ? "The user agreed, and it is done. Look at the page with borrowed_see." : "Not done: " + String(why ?? state) + (done ? " Steps that were carried out: " + String(done) + "." : "")),id);
        };
        loan.card = id;
        const canAsk = ports.ask(loan,id,tool,{browser:loan.name,...about,...(loan.local ? {local:"yes"} : {})},(allow,keep) => {
            loan.card = undefined;
            loan.pictures = [];
            void (async () => allow ? yes(keep) : no())().catch((error: unknown) => refused(words(error))).then(deliver).catch(ports.report);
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
    /** Opens the page in the browser, which starts now if it does not run. */
    const enter = (loan: Loan, address: string) => inTurn(loan,async () => {
        if (loan.over) return refused("The browser was given back.");
        if (!loan.running) {
            try {
                const running = await ports.start(loan.browser,() => { void end(loan,"The browser that you had was closed, so you have it no more. Ask for it again if you need it."); });
                if (loan.over as unknown) { await running.close(); return refused("The browser was given back."); }
                loan.running = running;
            } catch (error) {
                await end(loan);
                return refused("The browser did not start: " + words(error));
            }
            ports.changed(loan.project);
        }
        try { await loan.running.open(address); }
        catch (error) { return refused("The page did not open: " + words(error)); }
        return shown(await loan.running.see(),"open",{browser:loan.name});
    });

    async function borrow(holder: Holder, {browser,address,reason}: {browser?: string; address: string; reason: string}, signal: AbortSignal): Promise<Answer> {
        const full = complete(address), site = siteOf(full), all = ports.browsers();
        if (!site) return refused("Only addresses of web pages, with http or https and without a user name.");
        if (!all.length) return {...refused("The user has set up no browser."),next:"Tell the user: in the settings of CCC, under 빌려줄 브라우저, they add one and sign in once."};
        const own = of(holder.session), named = browser === undefined ? undefined : all.find(b => b.name === browser);
        if (browser !== undefined && !named) return {...refused("There is no browser of this name."),browsers:all.map(b => b.name)};
        if (own && named && named.id !== own.browser) return refused("You have " + own.name + ". Give it back first with borrowed_return.");
        if (!own && !named && all.length > 1) return {state:"choose",why:"Say which browser.",browsers:all.map(({name,address}) => ({name,address}))};
        if (own?.card) return asked;
        const chosen = all.find(b => b.id === (own?.browser ?? named?.id ?? all[0].id))!;
        if (!own && loans.has(chosen.id)) return {state:"in use",why:"Another session has it. Try again when it is done, or ask the user."};
        // Taken before anything is waited for, so that no second one gets it meanwhile.
        const loan: Loan = own ?? {...holder,browser:chosen.id,name:chosen.name,sites:new Set(),pictures:[],turn:Promise.resolve()};
        if (!own) {
            loans.set(chosen.id,loan);
            if (await ports.inUse(chosen.id).catch(() => false)) {
                loans.delete(chosen.id);
                return {state:"in use",why:"The user has its sign-in window open. Ask them to close it."};
            }
            ports.note({session:holder.session,project:holder.project,browser:chosen.id});
            ports.changed(holder.project);
        }
        if (loan.sites.has(site) || chosen.agreed.some(a => a.project === holder.project && a.site === site)) { loan.sites.add(site); return enter(loan,full); }
        const answer = await ask(loan,"device_borrow",{address:full,site,reason,...(own ? {more:"yes"} : {})},async keep => {
            loan.sites.add(site);
            if (keep) ports.agree(loan.browser,holder.project,site);
            return enter(loan,full);
        },() => {
            if (!loan.running) void end(loan);
            return refused("The user said no. Do not ask for it again. Go on without it, or say what you cannot do.");
        },signal);
        if (answer.state === "refused" && !loan.running) await end(loan);
        return answer;
    }
    async function see(session: string, tab?: number): Promise<Answer> {
        const loan = of(session);
        if (!loan) return nothing;
        if (!loan.running) return asked;
        // Another tab would leave the place that the user looks at on the card.
        if (loan.card && tab !== undefined) return asked;
        const {running} = loan;
        return inTurn(loan,async () => shown(await running.see(tab),"open")).catch((error: unknown) => refused(words(error)));
    }
    async function act(session: string, steps: Step[], reason: string, signal: AbortSignal): Promise<Answer> {
        const loan = of(session), wrong = wrongIn(steps);
        if (!loan) return nothing;
        if (wrong) return refused(wrong);
        if (!loan.running || loan.card) return asked;
        const {running} = loan;
        /** What the page shows afterwards. The steps are done, also if nobody can look. */
        const carry = (plan: Awaited<ReturnType<Running["plan"]>>) => inTurn(loan,async () => {
            const {done,stopped} = await plan.run(), {picture:_picture,...view} = shown(await running.see().catch(() => ({address:"",title:"",text:"The page cannot be read now. Use borrowed_see."})),stopped ? "stopped" : "done",{done,...(stopped ? {why:stopped} : {})});
            return view as Answer;
        });
        try {
            const plan = await inTurn(loan,() => running.plan(steps));
            if (isLooking(steps)) return await carry(plan);
            if (loan.card || loan.over) return asked;
            loan.pictures = plan.pictures;
            return await ask(loan,"borrowed_act",{address:plan.address,reason,steps:JSON.stringify(plan.steps),pictures:String(plan.pictures.length),size:plan.size.width + "/" + plan.size.height},() => carry(plan),
                () => refused("The user said no to this. Do not ask for the same again. Go on without it, or ask the user what they want."),signal);
        } catch (error) {
            if (!(error instanceof Unfit) && !loan.over) ports.report(error);
            return refused(words(error));
        }
    }
    return {
        borrow,see,act,
        log(session: string): Answer { const loan = of(session); return loan ? {state:"open",log:loan.running?.log() ?? []} : nothing; },
        async giveBack(session: string): Promise<Answer> {
            const loan = of(session);
            if (!loan) return nothing;
            await end(loan);
            return {state:"returned"};
        },
        /** The user wants it back. */
        async takeBack(browser: string) { const loan = loans.get(browser); if (loan) await end(loan,"The user took the browser back. Do not ask for it again unless they want it."); },
        async sessionEnded(session: string) { const loan = of(session); if (loan) await end(loan); },
        /** Who has it. `waits`: the user has not agreed yet. */
        holder(browser: string) { const loan = loans.get(browser); return loan && {project:loan.project,session:loan.session,...(loan.running ? {} : {waits:true as const})}; },
        /** What a card shows. */
        picture(session: string, card: string, index: number) { const loan = of(session); return loan?.card === card ? loan.pictures.at(index) : undefined; },
        async stop() { await Promise.all([...loans.values()].map(async l => { l.over = true; await l.running?.close().catch(ports.report); })); loans.clear(); },
    };
}
