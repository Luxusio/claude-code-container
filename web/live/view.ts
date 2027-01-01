import type { App } from "../app/contract";
import type { LiveInput } from "./input";

export interface Question { kind: string; message: string; value: string }
export interface Spot { role: string; name: string; address: string }
interface Ready { kind: string; width: number; height: number; resize: boolean; inspect: boolean }
type LiveEvent = {type: "ready"} & Ready | {type: "question"; question: Question | null} | {type: "spot"; id: number; spot: Spot | null} | {type: "refused"; reason: string; request: string; id?: number} | {type: "ended"; reason: string};
interface Picture { x: number; y: number; width: number; height: number; screen: {width: number; height: number}; mime: string; data: string }
interface Answer { items: ({number: number} & ({event: LiveEvent; picture?: undefined} | {picture: Picture; event?: undefined}))[] }
interface Shows {
    ready(screen: Ready): void;
    resized?(): void;
    question(question: Question | null): void;
    ended(reason: string): void;
    failed(error: unknown): void;
}
const bytes = (data: string) => Uint8Array.from(atob(data),c => c.charCodeAt(0));

/** One open screen: draws its pictures on `canvas` and sends what the person does, in order. */
export function openView(app: App, of: {project: string; session: string}, screen: string, canvas: HTMLCanvasElement, shows: Shows) {
    const life = new AbortController(), context = canvas.getContext("2d")!, waiting: LiveInput[] = [], spots = new Map<number,(spot: Spot | null) => void>();
    let id: string | undefined, sending = false, asked = 0;
    const about = "앱 화면", change = <T>(action: string, params: object, quiet: boolean | (() => boolean) = () => life.signal.aborted) => app.change<T>({about,of,quiet,done:() => undefined,run:send => send<T>(action,params)});
    const release = (view: string) => void change("liveClose",{view},true).catch(() => { /* It ends by itself soon. */ });

    function size(width: number, height: number) {
        if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return;
        if (canvas.width === width && canvas.height === height) return;
        canvas.width = width;
        canvas.height = height;
        canvas.style.setProperty("--shape",width + "/" + height);
        shows.resized?.();
    }
    async function draw({x,y,width,height,screen,mime,data}: Picture) {
        const image = await createImageBitmap(new Blob([bytes(data)],{type:mime}));
        if (life.signal.aborted) { image.close(); return; }
        size(screen.width,screen.height);
        context.drawImage(image,x,y,width,height);
        image.close();
    }
    function dropSpots() {
        for (const done of spots.values()) done(null);
        spots.clear();
    }
    function handle(event: LiveEvent) {
        if (event.type === "ready") { size(event.width,event.height); shows.ready(event); }
        else if (event.type === "question") shows.question(event.question);
        else if (event.type === "spot") {
            for (const [k,done] of [...spots]) if (k <= event.id) { spots.delete(k); done(k === event.id ? event.spot : null); }
        }
        else if (event.type === "refused" && event.request === "inspect") {
            const k = event.id ?? spots.keys().next().value;
            if (k !== undefined) { const done = spots.get(k); spots.delete(k); done?.(null); }
        }
        else if (event.type === "ended") { life.abort(); dropSpots(); shows.ended(event.reason); }
    }
    async function watch() {
        try {
            const opened = (await change<{view: string}>("liveOpen",{...of,screen})).value.view;
            if (life.signal.aborted) return release(opened);
            id = opened;
            void flush();
            for (let after = 0; !life.signal.aborted;) {
                const {items} = await app.request<Answer>("liveRead",{view:id,after,wait:10_000},life.signal);
                for (const item of items) {
                    if (life.signal.aborted) break;
                    if (item.picture) await draw(item.picture); else handle(item.event);
                    after = item.number;
                    if (life.signal.aborted) break;
                }
            }
        } catch (error) {
            if (life.signal.aborted) return;
            stop();
            shows.failed(error);
        }
    }
    async function flush() {
        if (sending || !id) return;
        sending = true;
        try {
            while (waiting.length && !life.signal.aborted) await change("liveInput",{view:id,requests:waiting.splice(0,256)});
        } catch (error) {
            if (!life.signal.aborted) { stop(); shows.failed(error); }
        } finally { sending = false; }
    }
    function send(...inputs: LiveInput[]) {
        if (life.signal.aborted) return;
        for (const input of inputs) {
            // Only the newest place of a pointer matters while the earlier ones still wait.
            if (input.type === "move" && waiting.at(-1)?.type === "move") waiting.pop();
            waiting.push(input);
        }
        void flush();
    }
    function stop() {
        if (life.signal.aborted) return;
        life.abort();
        dropSpots();
        if (id) release(id);
    }
    void watch();
    return {send,stop,
        /** What is at this place, or null if nobody knows. */
        inspect: (at: {x: number; y: number}) => life.signal.aborted
            ? Promise.resolve(null)
            : new Promise<Spot | null>(done => { spots.set(++asked,done); send({type:"inspect",id:asked,...at}); }),
    };
}
