import { screensOf, type LiveItem, type LiveScreen, type NoScreens } from "../domain/live.js";
import type { LiveLink, LivePorts } from "../ports/live.js";

/** A page that asks for nothing during this time is gone. Then its screen is let go, with every key and button that it held. */
const patience = 15_000;
const startTime = 30_000;
/** A screen waits until its pictures are shown. More than this lies there only when what sends it does not wait. What it says counts too. */
const most = {items:1000,letters:128 * 1024 * 1024};
type Loose = {event: {type: string} & Record<string,unknown>} | {picture: Record<string,unknown> & {data: string}; frame: number};
interface View { name: string; link: LiveLink; items: (Loose & {number: number; letters: number})[]; last: number; /** Of all that waits. */ letters: number; ended: boolean; wake: Set<() => void>; rest?: () => void }

/** The screens that people look at now. They live in this server only: a page that lost one opens it again. */
export function createLiveViews<Place extends object>(ports: LivePorts<Place>) {
    const views = new Map<string,View>();

    function add(view: View, item: Loose) {
        if (view.ended) return;
        if ("event" in item && item.event.type === "ended") view.ended = true;
        const letters = "picture" in item ? item.picture.data.length : JSON.stringify(item.event).length;
        view.items.push({...item,letters,number:++view.last});
        view.letters += letters;
        for (const wake of [...view.wake]) wake();
        if (!view.ended && (view.items.length > most.items || view.letters > most.letters)) close(view,"lost");
    }
    function close(view: View, reason: string) {
        add(view,{event:{type:"ended",reason}});
        view.link.close();
    }
    function expect(id: string, view: View) {
        view.rest?.();
        view.rest = ports.later(patience,() => { close(view,"left"); views.delete(id); });
    }
    /** Until something is there, the time is over or the page left. */
    const news = (view: View, milliseconds: number) => new Promise<void>(done => {
        const finish = () => { stop(); view.wake.delete(finish); done(); }, stop = ports.later(milliseconds,finish);
        view.wake.add(finish);
    });
    function find(id: string) {
        const view = views.get(id);
        if (!view) throw ports.refuse("ended","This screen is no longer shown. Open it again.");
        return view;
    }
    return {
        async list(project: string, session: string) {
            const place = await ports.place(project,session), found: LiveScreen[] | NoScreens = typeof place === "string" ? place : await ports.list(place);
            return typeof found === "string" ? {screens:[],reason:found} : {screens:screensOf(found,session)};
        },
        /** Resolves when the first event is there. Whoever looked at the same screen before is told that it was taken over. */
        async open(project: string, session: string, screen: string) {
            const place = await ports.place(project,session), listed = typeof place === "string" ? place : await ports.list(place);
            if (typeof place === "string" || typeof listed === "string" || !screensOf(listed,session).some(s => s.id === screen)) throw ports.refuse("not-found","This screen does not exist any more.");
            const name = ports.name(place,screen), id = ports.id();
            for (const other of views.values()) if (other.name === name && !other.ended) close(other,"taken");
            const view: View = {name,link:{send() {},close() {}},items:[],last:0,letters:0,ended:false,wake:new Set()};
            view.link = ports.connect(place,screen,{
                event:event => add(view,{event}),
                picture:(frame,picture,data) => add(view,{picture:{...picture,data:data.toString("base64")},frame}),
                closed:() => add(view,{event:{type:"ended",reason:"lost"}}),
            });
            views.set(id,view);
            await news(view,startTime);
            if (!view.items.length) { close(view,"silent"); views.delete(id); throw ports.refuse("timeout","The screen did not answer."); }
            expect(id,view);
            return {view:id};
        },
        /** `after`: the last item that the page has drawn. Only then the screen sends more pictures. */
        async read(id: string, after: number, wait: number): Promise<{items: LiveItem[]}> {
            const view = find(id);
            while (view.items.length && view.items[0].number <= after) {
                const item = view.items.shift()!;
                view.letters -= item.letters;
                if ("frame" in item) view.link.send({type:"shown",frame:item.frame});
            }
            if (!view.items.length && !view.ended) {
                view.rest?.();
                await news(view,wait);
            }
            // Another page may have asked meanwhile, or the server ends.
            if (views.has(id)) expect(id,view);
            return {items:view.items.map(item => "event" in item ? {number:item.number,event:item.event} : {number:item.number,picture:item.picture})};
        },
        input(id: string, requests: object[]) {
            const view = find(id);
            if (view.ended) throw ports.refuse("ended","This screen is no longer shown. Open it again.");
            for (const request of requests) view.link.send(request);
        },
        close(id: string) {
            const view = views.get(id);
            views.delete(id);
            view?.rest?.();
            if (view) close(view,"left");
        },
        end() {
            for (const view of views.values()) { view.rest?.(); close(view,"left"); }
            views.clear();
        },
    };
}
