import { randomUUID } from "node:crypto";
import { z } from "zod";
import { ServerError } from "../../server/adapters/errors.js";
import { action, reading, typed, type FeatureFactory } from "../../server/presentation/feature.js";
import { chrome, type Chrome } from "../adapters/chrome.js";
import { android, type Android } from "../adapters/android/index.js";
import { browserStore, noteStore } from "../adapters/store.js";
import { createClean } from "../application/clean.js";
import { browserKind } from "../application/kinds.js";
import { createLoans } from "../application/loans.js";
import { complete, nameFor, siteOf, type Browser, type Note } from "../domain/index.js";
import { Unfit, type Holder } from "../ports/index.js";
import { withCopy } from "../adapters/files.js";
import { registerBorrowTools } from "./tools.js";

/** The user reads a card in this time if they are there. The shortest limit of a CLI for one tool is a minute. */
const patienceMs = 40_000;
const address = typed(z.string().trim().min(1).max(4000).transform(complete).refine(a => siteOf(a) !== undefined),"웹사이트 주소를 쓰세요. 예: example.com");
const browser = z.uuid();

/** An Android that nobody touched for so long is thrown away. */
const restMs = 30 * 60_000;
/** What the agent tells the user, who has to do it on the computer. */
const helps: Record<string,string> = {
    "android-missing":"Tell the user: install Android Studio from https://developer.android.com/studio and open it once, so that it loads the emulator. CCC finds it by itself then.",
    "android-image-missing":"Tell the user: open Android Studio, choose Virtual Device Manager under More Actions, and create any device once. That loads an Android. CCC finds it by itself then.",
    "android-acceleration":process.platform === "win32" ? "Tell the user: turn on \"Windows Hypervisor Platform\" (Windows 하이퍼바이저 플랫폼) under \"Turn Windows features on or off\", and restart the computer."
        : "Tell the user: virtualization is off on this computer. It is turned on in its firmware settings, on Linux the user also needs access to /dev/kvm.",
};

/** Devices for agents: browsers in which the user has signed in, and new Androids. See doc/borrow. */
export const borrowFeature = (device: Chrome = chrome, patience = patienceMs, phones: Android = android): FeatureFactory => ({projects,sessions,services,events,report}) => {
    const store = browserStore(), notes = noteStore();
    const changed = (project?: string) => { events.publish({type:"borrow.changed",...(project === undefined ? {} : {project})}); };
    const find = (id: string) => {
        const found = store.read().find(b => b.id === id);
        if (!found) throw new ServerError("not-found","This browser is not in the list any more.");
        return found;
    };
    const change = (id: string, edit: (browser: Browser) => void) => { store.update(all => { const own = all.find(b => b.id === id); if (own) edit(own); }); changed(); };
    const asks = (project: string) => services.delegation?.asks(project);
    const remember = (note: Note) => { notes.update(all => { all.push(note); }); };
    const forget = (session: string) => { notes.update(all => { const left = all.filter(n => n.session !== session); all.splice(0,all.length,...left); }); };
    const wait = (signal: AbortSignal) => new Promise<void>(done => {
        const timer = setTimeout(done,patience);
        signal.addEventListener("abort",() => { clearTimeout(timer); done(); },{once:true});
    });
    const loans = createLoans({
        browsers:() => store.read(),
        agree:(id,project,address) => { change(id,b => { if (!b.agreed.some(a => a.project === project && a.address === address)) b.agreed.push({project,address}); }); },
        inUse:id => device.inUse(id),start:(id,may,gone) => device.start(id,may,gone),
        ask({project,session},id,tool,about,decided) {
            const open = asks(project);
            open?.ask(session,{id,tool,about},({allow,answers}) => { decided(allow,answers?.keep === "project"); });
            return open !== undefined;
        },
        withdraw:({project,session},id) => { asks(project)?.withdraw(session,id); },
        tell({project,session},text,id) { services.delegation?.registry(project)?.tell(session,text,id); },
        note:remember,forget,
        changed,id:randomUUID,report,
        patience:wait,
    },browserKind);
    const clean = createClean({
        start:gone => phones.start(gone),
        explain(error) {
            if (!(error instanceof ServerError || error instanceof Unfit)) report(error);
            return {why:error instanceof Error ? error.message : String(error),...(error instanceof ServerError && Object.hasOwn(helps,error.code) ? {next:helps[error.code]} : {})};
        },
        tell({project,session},text) { services.delegation?.registry(project)?.tell(session,text,randomUUID()); },
        note:remember,forget,changed,patience:wait,report,
        rest(over) { const timer = setTimeout(over,restMs); timer.unref(); return () => { clearTimeout(timer); }; },
    });
    services.borrow = {tools(server,project,session) {
        const own = async () => (await sessions.list(project)).sessions.find(s => s.id === session);
        registerBorrowTools(server,{loans,clean,async holder(): Promise<Holder | undefined> {
            const found = await own();
            return found?.source === "ccc" ? {project,session,local:found.refs.environment !== "docker"} : undefined;
        },async file(path,use) {
            const found = await own();
            if (found?.source !== "ccc") return {state:"refused",why:"CCC does not know this session."};
            return withCopy(projects.resolve(project,found.refs.cwdRef).checkout.path,path,use);
        }},session);
    }};
    const signIn = async ({id,address}: Browser) => {
        if (loans.holder(id)) throw new ServerError("in-use","A session has this browser. Take it back first.");
        await device.signIn(id,address,() => { changed(); });
        changed();
    };
    const leave = events.subscribe(({type,session}) => { if (type === "session.ended" && session) { void loans.sessionEnded(session).catch(report); void clean.giveBack(session).catch(report); } });
    return {
        actions:{
            borrowList:reading(z.strictObject({}),async () => ({browsers:await Promise.all(store.read().map(async b => {
                const holder = loans.holder(b.id);
                return {...b,...(holder ? {holder} : await device.inUse(b.id) ? {signingIn:true as const} : {})};
            })),android:{...phones.state(),running:clean.list()}})),
            /** Opens a window at once. What stays without a sign-in does no harm. */
            borrowAdd:action(z.strictObject({address}),async ({address}) => {
                const made = store.update(all => { const made: Browser = {id:randomUUID(),name:nameFor(address,all.map(b => b.name)),address,at:Date.now(),agreed:[]}; all.push(made); return made; });
                try { await signIn(made); }
                catch (error) { store.update(all => { all.splice(all.findIndex(b => b.id === made.id),1); }); throw error; }
                return {id:made.id};
            }),
            borrowSignIn:action(z.strictObject({browser}),async ({browser}) => { await signIn(find(browser)); return {}; }),
            borrowFinish:action(z.strictObject({browser}),async ({browser}) => { await device.finish(find(browser).id); changed(); return {}; }),
            borrowTakeBack:action(z.strictObject({browser}),async ({browser}) => { await loans.takeBack(browser); changed(); return {}; }),
            borrowTurnOff:action(z.strictObject({session:z.uuid()}),async ({session}) => { await clean.takeBack(session); return {}; }),
            /** The next time this project is asked about again. */
            borrowForget:action(z.strictObject({browser,project:z.uuid()}),({browser,project}) => { change(browser,b => { b.agreed = b.agreed.filter(a => a.project !== project); }); return {}; }),
            borrowRemove:action(z.strictObject({browser}),async ({browser}) => {
                const {id} = find(browser);
                await loans.takeBack(id);
                await device.finish(id);
                device.remove(id);
                store.update(all => { all.splice(all.findIndex(b => b.id === id),1); });
                changed();
                return {};
            }),
            /** What a card shows. Gone with the card. */
            borrowPicture:reading(z.strictObject({session:z.uuid(),card:z.uuid(),index:z.int().min(0).max(50)}),({session,card,index}) => {
                const picture = loans.picture(session,card,index);
                return picture ? {data:picture.toString("base64")} : {};
            }),
        },
        /** After a sudden end nobody has a browser any more. Whoever had one or waited for it hears that. */
        async start() {
            phones.sweep().catch(report);
            const before = notes.read();
            if (!before.length) return;
            notes.update(all => { all.splice(0); });
            for (const {project,session,browser} of before) try {
                const own = (await sessions.list(project)).sessions.find(s => s.id === session);
                if (own?.source === "ccc" && own.state === "running") services.delegation?.registry(project)?.tell(session,browser === "android" ? "CCC was restarted, so your Android is gone. Start a new one with device_borrow if you still need it." : "CCC was restarted, so you do not have the user's browser any more. Ask for it again if you still need it.",randomUUID());
            } catch (error) { report(error); }
        },
        async stop() { leave(); await Promise.all([loans.stop(),clean.stop()]); },
    };
};
export const createBorrowFeature: FeatureFactory = borrowFeature();
