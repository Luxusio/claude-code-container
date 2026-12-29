import { randomUUID } from "node:crypto";
import { z } from "zod";
import { ServerError } from "../../server/adapters/errors.js";
import { action, reading, typed, type FeatureFactory } from "../../server/presentation/feature.js";
import { chrome, type Chrome } from "../adapters/chrome.js";
import { android, type Android } from "../adapters/android/index.js";
import { windows, type Windows } from "../adapters/windows/sandbox.js";
import { phones as cable, type Phones } from "../adapters/android/usb.js";
import { browserStore, noteStore, phoneStore } from "../adapters/store.js";
import { createClean } from "../application/clean.js";
import { browserKind, phoneKind } from "../application/kinds.js";
import { createLoans } from "../application/loans.js";
import { complete, drop, nameFor, siteOf, type Browser, type Note, type Phone } from "../domain/index.js";
import { Unfit, type CleanPorts, type Holder, type LoanPorts } from "../ports/index.js";
import { withCopy } from "../adapters/files.js";
import { registerBorrowTools } from "./tools.js";

/** The user reads a card in this time if they are there. The shortest limit of a CLI for one tool is a minute. */
const patienceMs = 40_000;
const address = typed(z.string().trim().min(1).max(4000).transform(complete).refine(a => siteOf(a) !== undefined),"웹사이트 주소를 쓰세요. 예: example.com");
const browser = z.uuid();
/** One yes that counts for good. */
const kept = {project:z.uuid(),address:z.string().max(4000)};
const forgetting = ({project,address}: Browser["agreed"][number]) => (own: Pick<Browser,"agreed">) => { own.agreed = own.agreed.filter(a => a.project !== project || a.address !== address); };

/** An Android that nobody touched for so long is thrown away. */
const restMs = 30 * 60_000;
/** What the agent tells the user, who has to do it on the computer. */
const helps: Record<string,string> = {
    "android-missing":"Tell the user: install Android Studio from https://developer.android.com/studio and open it once, so that it loads the emulator. CCC finds it by itself then.",
    "android-image-missing":"Tell the user: open Android Studio, choose Virtual Device Manager under More Actions, and create any device once. That loads an Android. CCC finds it by itself then.",
    "windows-missing":process.platform === "win32" ? "Tell the user: turn on \"Windows Sandbox\" (Windows 샌드박스) under \"Turn Windows features on or off\", restart the computer, and open Windows Sandbox once. It needs Windows 11 24H2 or newer, and not the Home edition." : "Test without it, or tell the user that this needs CCC on a computer with Windows 11.",
    "android-acceleration":process.platform === "win32" ? "Tell the user: turn on \"Windows Hypervisor Platform\" (Windows 하이퍼바이저 플랫폼) under \"Turn Windows features on or off\", and restart the computer."
        : "Tell the user: virtualization is off on this computer. It is turned on in its firmware settings, on Linux the user also needs access to /dev/kvm.",
};

/** Devices for agents: browsers in which the user has signed in, and new Androids. See doc/borrow. */
export const borrowFeature = (device: Chrome = chrome, patience = patienceMs, phones: Android = android, held: Phones = cable, sandbox: Windows = windows): FeatureFactory => ({projects,sessions,services,events,report}) => {
    const store = browserStore(), handy = phoneStore(), notes = noteStore();
    const changed = (project?: string) => { events.publish({type:"borrow.changed",...(project === undefined ? {} : {project})}); };
    const find = (id: string) => {
        const found = store.read().find(b => b.id === id);
        if (!found) throw new ServerError("not-found","This browser is not in the list any more.");
        return found;
    };
    const findPhone = (id: string) => {
        const found = handy.read().find(p => p.id === id);
        if (!found) throw new ServerError("not-found","This phone is not in the list any more.");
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
    const changePhone = (id: string, edit: (phone: Phone) => void) => { handy.update(all => { const own = all.find(p => p.id === id); if (own) edit(own); }); changed(); };
    const agreeing = (project: string, address: string) => ({agreed}: Pick<Browser,"agreed">) => { if (!agreed.some(a => a.project === project && a.address === address)) agreed.push({project,address}); };
    const common: Omit<LoanPorts,"browsers" | "agree" | "inUse" | "start"> = {
        ask({project,session},id,tool,about,decided) {
            const open = asks(project);
            open?.ask(session,{id,tool,about},({allow,answers}) => { const keep = answers?.keep; decided(allow,keep === "project" || keep === "site" ? keep : undefined); });
            return open !== undefined;
        },
        withdraw:({project,session},id) => { asks(project)?.withdraw(session,id); },
        tell({project,session},text,id) { services.delegation?.registry(project)?.tell(session,text,id); },
        note:remember,forget,
        changed,id:randomUUID,report,
        patience:wait,
    };
    const loans = createLoans({...common,browsers:() => store.read(),agree:(id,project,address) => { change(id,agreeing(project,address)); },
        inUse:id => device.inUse(id),start:(id,may,gone) => device.start(id,may,gone)},browserKind);
    const phoneLoans = createLoans({...common,browsers:() => handy.read().map(({id,name,agreed}) => ({id,name,agreed})),agree:(id,project,address) => { changePhone(id,agreeing(project,address)); },
        inUse:() => Promise.resolve(false),
        start(id,may,gone) {
            const {serial} = findPhone(id);
            return held.start(serial,may,{all:() => findPhone(id).own,add(own) { changePhone(id,p => { p.own = [...p.own.filter(o => o.app !== own.app),own]; }); }},gone);
        }},phoneKind);
    const cleanPorts: Omit<CleanPorts,"start"> = {
        explain(error) {
            if (!(error instanceof ServerError || error instanceof Unfit)) report(error);
            return {why:error instanceof Error ? error.message : String(error),...(error instanceof ServerError && Object.hasOwn(helps,error.code) ? {next:helps[error.code]} : {})};
        },
        tell({project,session},text) { services.delegation?.registry(project)?.tell(session,text,randomUUID()); },
        note:remember,forget,changed,patience:wait,report,
        rest(over) { const timer = setTimeout(over,restMs); timer.unref(); return () => { clearTimeout(timer); }; },
    };
    const clean = createClean({...cleanPorts,start:(gone,left) => phones.start(gone,left)}), cleanWindows = createClean({...cleanPorts,start:(gone,left) => sandbox.start(gone,left)},"Windows");
    services.borrow = {tools(server,project,session) {
        const own = async () => (await sessions.list(project)).sessions.find(s => s.id === session);
        registerBorrowTools(server,{loans,phones:phoneLoans,clean,windows:cleanWindows,async holder(): Promise<Holder | undefined> {
            const found = await own();
            return found?.source === "ccc" ? {project,session,local:found.refs.environment !== "docker"} : undefined;
        },async file(path,use) {
            const found = await own();
            if (found?.source !== "ccc") return {state:"refused",why:"CCC does not know this session."};
            return withCopy(projects.resolve(project,found.refs.cwdRef).checkout.path,found.refs.folder ?? "",path,use);
        }},session);
    }};
    const signIn = async ({id,address}: Browser) => {
        if (loans.holder(id)) throw new ServerError("in-use","A session has this browser. Take it back first.");
        await device.signIn(id,address,() => { changed(); });
        changed();
    };
    const leave = events.subscribe(({type,session}) => { if (type === "session.ended" && session) { void loans.sessionEnded(session).catch(report); void phoneLoans.sessionEnded(session).catch(report); void clean.giveBack(session).catch(report); void cleanWindows.giveBack(session).catch(report); } });
    return {
        actions:{
            borrowList:reading(z.strictObject({}),async () => ({browsers:await Promise.all(store.read().map(async b => {
                const holder = loans.holder(b.id);
                return {...b,...(holder ? {holder} : await device.inUse(b.id) ? {signingIn:true as const} : {})};
            })),phones:handy.read().map(({serial:_serial,...p}) => { const holder = phoneLoans.holder(p.id); return {...p,...(holder ? {holder} : {})}; }),android:{...phones.state(),running:clean.list()},...(sandbox.canBe ? {windows:{...sandbox.state(),running:cleanWindows.list()}} : {})})),
            /** Opens a window at once. What stays without a sign-in does no harm. */
            borrowAdd:action(z.strictObject({address}),async ({address}) => {
                const made = store.update(all => { const made: Browser = {id:randomUUID(),name:nameFor(new URL(address).host,all.map(b => b.name)),address,at:Date.now(),agreed:[]}; all.push(made); return made; });
                try { await signIn(made); }
                catch (error) { store.update(all => { drop(all,made.id); }); throw error; }
                return {id:made.id};
            }),
            borrowRename:action(z.strictObject({browser,name:typed(z.string().trim().min(1).max(60),"이름을 쓰세요. 60자까지 됩니다.")}),({browser,name}) => {
                find(browser);
                store.update(all => { if (all.some(b => b.id !== browser && b.name === name)) throw new ServerError("browser-name-taken","Another browser has this name."); const own = all.find(b => b.id === browser); if (own) own.name = name; });
                changed();
                return {};
            }),
            borrowSignIn:action(z.strictObject({browser}),async ({browser}) => { await signIn(find(browser)); return {}; }),
            borrowFinish:action(z.strictObject({browser}),async ({browser}) => { await device.finish(find(browser).id); changed(); return {}; }),
            borrowTakeBack:action(z.strictObject({browser}),async ({browser}) => { await loans.takeBack(browser); changed(); return {}; }),
            /** Takes the phone that is connected and not in the list yet. It asks its user first. */
            borrowAddPhone:action(z.strictObject({}),async () => {
                const known = new Set(handy.read().map(p => p.serial)), there = await held.serials(), serial = there.find(s => !known.has(s));
                if (!serial) throw new ServerError(there.length ? "phone-known" : "phone-missing","No new phone is connected.");
                const {name} = await held.meet(serial);
                const made = handy.update(all => { const made: Phone = {id:randomUUID(),name:nameFor(name,all.map(p => p.name)),serial,at:Date.now(),agreed:[],own:[]}; all.push(made); return made; });
                changed();
                return {id:made.id};
            }),
            borrowTakeBackPhone:action(z.strictObject({phone:z.uuid()}),async ({phone}) => { await phoneLoans.takeBack(phone); changed(); return {}; }),
            borrowForgetPhone:action(z.strictObject({phone:z.uuid(),...kept}),async ({phone,...one}) => { changePhone(phone,forgetting(one)); if (phoneLoans.holder(phone)?.project === one.project) await phoneLoans.takeBack(phone); return {}; }),
            borrowRemovePhone:action(z.strictObject({phone:z.uuid()}),async ({phone}) => {
                const {id} = findPhone(phone);
                await phoneLoans.takeBack(id);
                handy.update(all => { drop(all,id); });
                changed();
                return {};
            }),
            borrowTurnOff:action(z.strictObject({session:z.uuid()}),async ({session}) => { await Promise.all([clean.takeBack(session),cleanWindows.takeBack(session)]); return {}; }),
            /** The next time this address is asked about again in this project. What was lent there with it ends now. */
            borrowForget:action(z.strictObject({browser,...kept}),async ({browser,...one}) => { change(browser,forgetting(one)); if (loans.holder(browser)?.project === one.project) await loans.takeBack(browser); return {}; }),
            borrowRemove:action(z.strictObject({browser}),async ({browser}) => {
                const {id} = find(browser);
                await loans.takeBack(id);
                await device.finish(id);
                device.remove(id);
                store.update(all => { drop(all,id); });
                changed();
                return {};
            }),
            /** What a card shows. Gone with the card. */
            borrowPicture:reading(z.strictObject({session:z.uuid(),card:z.uuid(),index:z.int().min(0).max(50)}),({session,card,index}) => {
                const picture = loans.picture(session,card,index) ?? phoneLoans.picture(session,card,index);
                return picture ? {data:picture.toString("base64")} : {};
            }),
        },
        /** After a sudden end nobody has a browser any more. Whoever had one or waited for it hears that. */
        async start() {
            phones.sweep().catch(report);
            sandbox.sweep().catch(report);
            const before = notes.read();
            if (!before.length) return;
            notes.update(all => { all.splice(0); });
            for (const {project,session,browser} of before) try {
                const own = (await sessions.list(project)).sessions.find(s => s.id === session);
                if (own?.source === "ccc" && own.state === "running") services.delegation?.registry(project)?.tell(session,browser === "android" || browser === "windows" ? "CCC was restarted, so your " + (browser === "android" ? "Android" : "Windows") + " is gone. Start a new one with device_borrow if you still need it." : "CCC was restarted, so you do not have the user's device any more. Ask for it again if you still need it.",randomUUID());
            } catch (error) { report(error); }
        },
        async stop() { leave(); sandbox.stop(); await Promise.all([loans.stop(),phoneLoans.stop(),clean.stop(),cleanWindows.stop(),phones.stop()]); },
    };
};
export const createBorrowFeature: FeatureFactory = borrowFeature();
