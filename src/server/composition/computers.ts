import { randomInt, randomUUID } from "node:crypto";
import { lookup } from "node:dns/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { createAwake } from "../../computer/adapters/awake.js";
import { newIdentity, type Identity } from "../../computer/adapters/certificate.js";
import { createDoor, type Door, type Seen } from "../../computer/adapters/door.js";
import { connectHost, leaveHost, type Host } from "../../computer/adapters/host.js";
import { beFound, lookAround, ownAddress } from "../../computer/adapters/nearby.js";
import { isProof, proofOf, slowKey } from "../../computer/adapters/proof.js";
import { ask, NotReached, ProvenAgent, reach } from "../../computer/adapters/reach.js";
import { openPort, type OpenPort } from "../../computer/adapters/ports.js";
import { machineName, usualName, type SavedHost } from "../../computer/adapters/records.js";
import { openTunnel, type Tunnel } from "../../computer/adapters/tunnel.js";
import { createLink, createPairing, type Link } from "../../computer/application/index.js";
import { localPage, nameOfPage, nameOfPrograms, readAddress, readCode, showAddress, shownCode, type Address, type Overview } from "../../computer/domain/index.js";
import { ServerError } from "../adapters/errors.js";
import { action, here, reading, typed, type FeatureFactory } from "../presentation/feature.js";
import { computerOverview } from "./computer-overview.js";
import { computerKeys, computerStore, type ComputerStore, type Keys } from "./computer-store.js";

type Through = (req: IncomingMessage, res: ServerResponse, seen: Seen) => void;
/** What the door leads to. `nearby`: the UDP port of the question who is there, only for tests. */
export interface ComputerOptions { page: {path: string; address: {ports: number[]; views?: number}; through: Through; views: {through: Through}}; look?: typeof lookAround; nearby?: number | false; awake?: Pick<ReturnType<typeof createAwake>,"set">; kept?: {store: ComputerStore; keys: Keys} }

const away = () => new ServerError("computer-away","The other computer does not answer.");
const wrongCode = () => new ServerError("pair-code","The code is wrong or no longer valid.",{field:"code"});
const unknown = () => new ServerError("not-found","연결된 컴퓨터가 아닙니다. 목록을 새로고침하세요.");
/** Browsers know what a name below `localhost` means. Only Safari asks the system, and an earlier macOS does not know it. */
const unknownName = async (name: string) => process.platform === "darwin" && !await lookup(name).then(() => true,() => false) ? {unknown:true} : {};
/** How many ports are tried if another program has the one that was used last. */
const portTries = 10;
/** So long a computer that is away is asked to forget this one. */
const leavingMs = 30 * 86_400_000;
const unread = () => new ServerError("invalid","이 이름이나 주소로는 찾지 못했습니다. 그 컴퓨터에 보이는 주소를 그대로 입력하세요. 예: 10.20.3.15",{field:"address"});
const sameName = (a: string, b: string) => a.trim().normalize().toLowerCase() === b.trim().normalize().toLowerCase();
const id = z.string().regex(/^[a-f0-9]{64}$/);
const name = typed(z.string().trim().min(1).max(100),"이름은 1자부터 100자까지 쓸 수 있습니다.");
const addressText = typed(z.string().trim().min(1).max(300),"컴퓨터의 이름이나 주소를 입력하세요.");

/** Other computers of the user: the door to this one, and those that this one shows. It is made here, because it needs the page and the sessions,
 *  and nothing needs it. */
export const createComputerFeature = ({page,look = lookAround,nearby,awake = createAwake(),kept = {store:computerStore(),keys:computerKeys()}}: ComputerOptions): FeatureFactory => context => {
    const {events,report} = context;
    const {store,keys} = kept;
    let known: Identity | undefined;
    const own = () => known ??= keys.own();
    const selfName = () => store.look().name ?? usualName();
    const changed = () => { events.publish({type:"computer.changed"}); };
    const overview = computerOverview({projects:context.projects,sessions:context.sessions,events,name:selfName});

    // The door
    const pairing = createPairing({now:Date.now,pick:randomInt,async check(code,guest,proof) {
        const ends = {guest,host:own().id}, key = await slowKey(code,ends);
        return isProof(proof,proofOf("guest",key,ends)) ? proofOf("host",key,ends) : undefined;
    }});
    let door: {door: Door; port: number; hide(): void} | undefined, problem: string | undefined;
    function stayAwake() { awake.set(store.look().awake && store.look().guests.some(g => door?.door.isHere(g.id))); }
    const guestOf = (guest: string) => store.look().guests.find(g => g.id === guest);
    function makeDoor() {
        return createDoor({identity:own(),report,allowed:guest => guestOf(guest) !== undefined,
            async enter(guest,guestName,proof,from,gone) {
                const entered = await pairing.enter(guest,proof,from,gone);
                if (entered === "busy" || entered?.answer === undefined) return entered;
                store.update(state => { state.guests = [...state.guests.filter(g => g.id !== guest),{id:guest,name:guestName,since:Date.now(),seen:Date.now()}]; });
                changed();
                return entered;
            },
            self:() => ({name:selfName(),machine:machineName()}),overview,path:() => page.path,own:() => [...(context.origins?.() ?? [context.origin()]).map(o => Number(new URL(o).port)),...page.address.ports,...(page.address.views ? [page.address.views] : [])],page:page.through,view:page.views.through,
            // A code that counts now is meant for another one.
            left:forget,
            changed(guest) {
                store.update(state => { const found = state.guests.find(g => g.id === guest); if (found) found.seen = Date.now(); });
                stayAwake();
                changed();
            }});
    }
    /** One after the other: on and off at once would leave a door that nobody can close. */
    let doing: Promise<void> = Promise.resolve();
    const inTurn = (what: () => Promise<void>) => doing = doing.catch(() => undefined).then(what);
    async function openDoor() {
        if (door) return;
        const wanted = store.look().port;
        for (let port = wanted; ; port++) {
            const made = makeDoor();
            try {
                const at = await made.open(port);
                if (at !== wanted) store.update(state => { state.port = at; });
                door = {door:made,port:at,hide:nearby === false ? () => undefined : beFound(() => ({id:own().id,name:selfName(),port:at}),nearby)};
                problem = undefined;
                return;
            } catch (error) {
                const {code} = error as NodeJS.ErrnoException;
                if (code === "EADDRINUSE" && port < wanted + portTries) continue;
                problem = "다른 컴퓨터를 기다릴 수 없습니다. 껐다가 다시 켜 보세요." + (code ? " (" + code + ")" : "");
                throw error;
            }
        }
    }
    async function closeDoor() {
        const open = door;
        door = undefined;
        pairing.close();
        open?.hide();
        await open?.door.close();
        awake.set(false);
    }
    function dismiss(guest: string) {
        // It may have seen the code that counts now.
        pairing.close();
        forget(guest);
    }
    function forget(guest: string) {
        store.update(state => { state.guests = state.guests.filter(g => g.id !== guest); });
        door?.door.cut(guest);
        stayAwake();
        changed();
    }

    // The computers that this one shows
    /** `number`: another one after each connecting and each start of CCC, so that a page knows when to look for its address again. */
    interface Shown { host: Host; link: Link; number: string; ended: boolean; tunnel?: Promise<Tunnel>; ports: Map<number,Promise<OpenPort>> }
    const shown = new Map<string,Shown>();
    const savedHost = (host: string) => store.look().hosts.find(h => h.id === host);
    const change = (host: string, how: (saved: SavedHost) => void) => { store.update(state => { const saved = state.hosts.find(h => h.id === host); if (saved) how(saved); }); };
    function show(host: string) {
        const key = keys.at(host);
        if (shown.has(host) || !key) return;
        const connected = connectHost({own:key,look,saved:() => savedHost(host),moved:address => change(host,saved => { saved.address = address; })});
        const link: Link = createLink({ask:connected.overview,pause:(ms,signal) => delay(ms,undefined,{signal,ref:false}).catch(() => undefined),changed() {
            const said = link.overview()?.name.slice(0,100), before = savedHost(host);
            if (link.state() !== "connecting" && before) change(host,saved => {
                if (link.state() === "connected") { saved.seen = Date.now(); saved.projects = link.overview()?.projects.slice(0,1000).map(({id,name}) => ({id:String(id),name:String(name)})); }
                if (said) saved.name = said;
            });
            changed();
        }});
        shown.set(host,{host:connected,link,number:randomUUID(),ended:false,ports:new Map()});
    }
    async function hide(host: string) {
        const one = shown.get(host);
        shown.delete(host);
        if (!one) return;
        one.ended = true;
        one.link.end();
        one.host.close();
        for (const port of one.ports.values()) void port.then(p => p.close(),() => undefined);
        await (await one.tunnel?.catch(() => undefined))?.close();
    }
    /** Those that do not know yet that this computer has given them up. Else it would stay in their lists, with a right that nobody uses. */
    const leaving = new Map<string,AbortController>();
    let isOver = false;
    function goOnLeaving() {
        for (const one of isOver ? [] : keys.leaving()) if (!leaving.has(one.key)) {
            const end = new AbortController(), {signal} = end;
            leaving.set(one.key,end);
            void (async () => {
                for (let rest = 1000; !signal.aborted; rest = Math.min(rest * 1.6,60_000)) {
                    const isTold = await leaveHost(one,signal,look).then(() => true,() => false);
                    if (isTold || Date.now() - one.since > leavingMs) return keys.left(one.key);
                    await delay(rest,undefined,{signal,ref:false}).catch(() => undefined);
                }
            })().catch(report).finally(() => leaving.delete(one.key));
        }
    }
    /** From now on this computer has no key for it. */
    function giveUp(host: string, at: Pick<SavedHost,"address" | "machine">) { keys.leave(host,at); goOnLeaving(); }
    const tunnelOf = (host: string, one: Shown) => one.tunnel ??= (async () => {
        if (one.ended) throw unknown();
        const saved = savedHost(host), tunnel = await openTunnel({name:nameOfPage(host),ports:{page:saved?.page,views:saved?.views},around:() => context.origins?.() ?? [context.origin()],send:one.host.send});
        if (tunnel.ports.page !== saved?.page || tunnel.ports.views !== saved?.views) change(host,found => { found.page = tunnel.ports.page; found.views = tunnel.ports.views; });
        return tunnel;
    })().catch((error: unknown) => { one.tunnel = undefined; throw error; });

    async function portOf(host: string, one: Shown, port: number) {
        const through = async () => {
            const socket = await one.host.port(port);
            if (!socket) throw new ServerError("computer-refused","No program answers at this port.",{name:one.link.overview()?.name,port});
            return socket;
        };
        // Asked each time: a page that does not answer would say less than CCC can.
        (await through()).destroy();
        if (one.ended) throw unknown();
        let open = one.ports.get(port);
        if (!open) {
            const made = open = openPort(nameOfPrograms(host),port,through,() => { if (one.ports.get(port) === made) one.ports.delete(port); changed(); });
            one.ports.set(port,made);
            made.then(changed,() => one.ports.delete(port));
        }
        return (await open).port;
    }

    async function connect(text: string, typedCode: string) {
        const typed = readAddress(text), code = readCode(typedCode);
        if (!code) throw new ServerError("invalid","그 컴퓨터에 보이는 연결 코드 8자리를 입력하세요.",{field:"code"});
        const mine = newIdentity(), at = (address: Address) => reach(address,mine).then(found => ({...found,address}),(error: unknown) => { if (error instanceof NotReached) return undefined; throw error; });
        // The name that a computer shows is the one that its user gave it. Its network may not know it.
        const {socket,id:host,address} = typed && await at(typed) || await (async () => {
            const alike = (await look()).filter(n => n.id !== own().id && sameName(n.name,text));
            if (alike.length > 1) throw new ServerError("invalid","이름이 같은 컴퓨터가 여러 대입니다. 연결할 컴퓨터에 보이는 주소를 입력하세요.",{field:"address"});
            if (!alike.length) throw typed ? away() : unread();
            return await at(alike[0]);
        })() || (() => { throw away(); })();
        const agent = new ProvenAgent(async () => socket);
        // It may close it while this side works, and then no request would be told.
        socket.on("error",() => undefined);
        try {
            if (host === own().id) throw new ServerError("computer-itself","This is the address of this computer.",{field:"address"});
            const ends = {guest:mine.id,host}, key = await slowKey(code,ends);
            if (socket.destroyed) throw away();
            const signal = AbortSignal.timeout(20_000), until = Date.now() + 15_000;
            const enter = () => ask<{code?: string; proof?: string; name?: string; machine?: string}>(agent,"/pair",{version:1,name:selfName(),proof:proofOf("guest",key,ends)},{timeout:15_000,signal})
                .catch((error: unknown) => { throw error instanceof SyntaxError ? error : away(); });
            let answer = await enter();
            // Somebody else tries, too. Chance decides who is next.
            while (answer.body.code === "code-busy" && Date.now() < until) { await delay(200 + randomInt(300)); answer = await enter(); }
            const {status,body} = answer;
            if (body.code === "code-busy") throw new ServerError("pair-busy","The other computer still checks another code.",{field:"code"});
            // Whoever does not know the code either is not the computer that shows it.
            if (status !== 200 || !isProof(String(body.proof),proofOf("host",key,ends))) throw wrongCode();
            // There it still stands in the list under its earlier key.
            giveUp(host,savedHost(host) ?? {address});
            keys.keep(host,mine);
            store.update(state => {
                const before = state.hosts.find(h => h.id === host);
                state.hosts = [...state.hosts.filter(h => h.id !== host),{...before,id:host,name:String(body.name || address.host).slice(0,100),...(body.machine ? {machine:String(body.machine).slice(0,253)} : {}),address,since:Date.now()}];
            });
            await hide(host);
        } finally { agent.destroy(); socket.destroy(); }
        show(host);
        changed();
        return {id:host};
    }
    const one = (host: string) => { const found = shown.get(host); if (!found) throw unknown(); return found; };
    const stateOf = (host: string) => shown.get(host)?.link.state() ?? (keys.at(host) ? "connecting" : "removed");

    /** Its programs that this computer reaches now, and at which port of its own. */
    const portsOf = async (host: string) => (await Promise.all([...shown.get(host)?.ports ?? []].map(([there,open]) => open.then(({port}) => ({there,here:port}),() => undefined)))).filter(p => p !== undefined);

    function codeNow() {
        if (!door) throw new ServerError("door-closed","This computer lets no other one in now.");
        const {code,until,number} = pairing.code();
        return {code:shownCode(code),left:until - Date.now(),number};
    }
    async function allow(on: boolean) {
        try { await inTurn(async () => { store.update(state => { state.on = on; }); await (on ? openDoor() : closeDoor()); }); } finally { changed(); }
    }
    async function addressNow() {
        const host = await ownAddress();
        return door && host ? {address:showAddress({host,port:door.port})} : {};
    }

    return {
        /** `ccc agent allow`, for a computer without a screen. */
        commands:{async allow() { await allow(true); return {name:selfName(),...await addressNow(),...codeNow()}; }},
        actions:{
            /** For the settings. */
            computerState:here(reading(z.strictObject({}),async () => {
                const state = store.read();
                const hosts = Promise.all(state.hosts.map(async ({id,name,address,since,seen}) => ({id,name,address:showAddress(address),since,seen,state:stateOf(id),ports:await portsOf(id)})));
                return {name:selfName(),on:state.on,awake:state.awake,codeOver:pairing.over(),...await addressNow(),...(problem && state.on ? {problem} : {}),
                    guests:state.guests.map(({id,name,since,seen}) => ({id,name,since,seen,connected:door?.door.isHere(id) ?? false})),
                    hosts:await hosts};
            })),
            /** For the side bar. */
            computerList:here(reading(z.strictObject({}),() => ({name:selfName(),computers:store.look().hosts.map(({id,name,address,projects:known = []}) => {
                const {projects,recent}: Pick<Overview,"projects" | "recent"> = shown.get(id)?.link.overview() ?? {projects:known,recent:[]};
                return {id,name,address:showAddress(address),state:stateOf(id),number:shown.get(id)?.number,projects,recent};
            })}))),
            computerAllow:here(action(z.strictObject({on:z.boolean()}),({on}) => allow(on))),
            computerAwake:here(action(z.strictObject({on:z.boolean()}),({on}) => { store.update(state => { state.awake = on; }); stayAwake(); changed(); })),
            /** Only this gives a code, so none counts while nobody looks at it. */
            computerCode:here(action(z.strictObject({}),() => codeNow())),
            computerName:here(action(z.strictObject({name}),({name}) => { store.update(state => { state.name = name; }); changed(); })),
            computerSearch:here(reading(z.strictObject({}),async () => ({found:(await look()).filter(n => n.id !== own().id).map(({id,name,...at}) => ({id,name,address:showAddress(at),connected:savedHost(id) !== undefined}))}))),
            computerConnect:here(action(z.strictObject({address:addressText,code:typed(z.string().max(40),"연결 코드 8자리를 입력하세요.")}),({address,code}) => connect(address,code))),
            /** It moved, and CCC does not find it by itself. */
            computerAddress:here(action(z.strictObject({id,address:addressText}),({id,address:text}) => {
                const address = readAddress(text);
                if (!address) throw unread();
                const {link} = one(id);
                change(id,saved => { saved.address = address; });
                link.again();
                changed();
            })),
            computerRemove:here(action(z.strictObject({id}),async ({id}) => {
                const left = savedHost(id);
                store.update(state => { state.hosts = state.hosts.filter(h => h.id !== id); });
                // Before anything is waited for: it may be connected again meanwhile, with a new key.
                try { if (left) giveUp(id,left); } finally { await hide(id); changed(); }
            })),
            computerDismiss:here(action(z.strictObject({id}),({id}) => { dismiss(id); })),
            /** Where its page can be opened now. */
            computerOpen:here(reading(z.strictObject({id}),async ({id}) => {
                const found = one(id), tunnel = await tunnelOf(id,found);
                try { return {origin:tunnel.origin,url:tunnel.origin + await found.host.path(),...await unknownName(nameOfPage(id))}; }
                catch (error) { found.link.again(); if (error instanceof SyntaxError) throw error; throw away(); }
            })),
            /** Where a page can be opened that only that computer reaches. */
            computerPort:here(action(z.strictObject({id,url:z.string().max(4096)}),async ({id,url}) => {
                const found = one(id), local = localPage(url);
                if (!local) throw new ServerError("url-invalid","열 수 없는 주소입니다.");
                const at = nameOfPrograms(id);
                try {
                    const port = await portOf(id,found,local.port);
                    return {url:local.at(at,port),...await unknownName(at)};
                }
                catch (error) { throw error instanceof NotReached ? away() : error; }
            })),
            /** Gives a port back, for example because a program of this computer needs it. */
            computerPortClose:here(action(z.strictObject({id,port:z.int()}),async ({id,port}) => { (await one(id).ports.get(port))?.close(); })),
        },
        async start() {
            const {on,hosts} = store.read();
            for (const {id} of hosts) show(id);
            goOnLeaving();
            if (on) await inTurn(openDoor);
        },
        async stop() { isOver = true; for (const end of leaving.values()) end.abort(); await Promise.all([inTurn(closeDoor),...[...shown.keys()].map(host => hide(host))]); },
    };
};
