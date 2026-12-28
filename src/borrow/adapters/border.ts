import type { ConsoleMessage, Frame, Locator, Page, Request } from "playwright-core";
import { bare, siteOf } from "../domain/index.js";
import { Elsewhere, Unfit, type May } from "../ports/index.js";

/** What a frame without an address of its own shows was written by the page around it. */
export function placeOf(frame: Frame): string | undefined {
    const address = frame.url(), parent = frame.parentFrame();
    return parent && (!address || /^(about|data):/.test(address)) ? placeOf(parent) : siteOf(address.replace(/^blob:/,""));
}
/** As the text of a page writes the value of a field: alone at the end of a line. */
const written = (value: string) => [value,"\"" + value.replace(/[\\"]/g,"\\$&") + "\""];
/** Shorter ones would also hide words that are none. */
const surelyNoWord = 4;

/** Whatever of a page leaves for an agent goes through here, so that it only gets what the user agreed to. */
export function createBorder(may: May) {
    /** Frames that the look under way leaves out. Another one that goes to a further site spoils that look. */
    let hidden = new Set<Frame>(), strays = 0;
    const isOpen = (frame: Frame) => { const place = placeOf(frame); return place !== undefined && may(place); };
    /** Throws unless the page is one of the agreed sites. */
    function check(page: Page) {
        const place = placeOf(page.mainFrame());
        if (place === undefined) throw new Unfit("The page is empty, or the browser shows an error of its own. Open an address with device_borrow.");
        if (!may(place)) throw new Elsewhere(place);
    }
    /** Runs `look` until no further site came into the page meanwhile. */
    async function looking<T>(page: Page, look: (closed: Set<Frame>) => Promise<T>): Promise<T> {
        for (let i = 0; i < 4; i++) {
            check(page);
            const before = strays;
            hidden = new Set(page.frames().filter(f => f !== page.mainFrame() && !isOpen(f)));
            const seen = await look(hidden);
            check(page);
            if (strays === before) return seen;
        }
        throw new Unfit("The page keeps loading. Look again in a moment.");
    }
    async function passwords(page: Page, closed: Set<Frame>) {
        const all = await Promise.all(page.frames().filter(f => !closed.has(f)).map(f => f.locator("input[type=password]").evaluateAll(fields => fields.map(e => (e as HTMLInputElement).value)).catch(() => [])));
        return all.flat().map(v => v.replace(/[\u200b\u00ad]/g,"").replace(/\s+/g," ").trim()).filter(Boolean);
    }
    /** Without other sites in it, values of passwords, and what addresses carry. */
    async function text(page: Page, closed: Set<Frame>, timeout: number) {
        const before = await passwords(page,closed), raw = await page.ariaSnapshot({mode:"ai",timeout}), secrets = [...new Set([...before,...await passwords(page,closed)])];
        const ends = secrets.flatMap(written).map(v => ": " + v), long = secrets.filter(v => v.length >= surelyNoWord).flatMap(v => [v,written(v)[1].slice(1,-1)]);
        const lines: string[] = [];
        let left: number | undefined;
        for (const line of raw.split("\n")) {
            const depth = line.search(/\S/);
            if (left !== undefined && depth > left) continue;
            left = undefined;
            if (/^\s*- '?iframe\b/.test(line)) {
                const ref = /.*\[ref=(\w+)\]/.exec(line)?.[1], inner = ref && await page.locator("aria-ref=" + ref).elementHandle({timeout:1000}).then(e => e?.contentFrame()).catch(() => undefined);
                if (!inner || closed.has(inner) || !isOpen(inner)) {
                    left = depth;
                    const site = inner ? placeOf(inner) : undefined;
                    lines.push(line.slice(0,depth) + "- iframe: " + (site ? "(a part of " + site + ", which the user has not agreed to. device_borrow with this address asks them.)" : "(not shown)"));
                    continue;
                }
            }
            const secret = ends.find(e => line.endsWith(e)), link = /^(\s*- \/(?:url|baseURI): )(.*)$/.exec(line);
            let own = secret ? line.slice(0,-secret.length) + ": (hidden)" : link ? link[1] + bare(link[2]) : line;
            for (const value of long) own = own.replaceAll(value,"(hidden)");
            lines.push(own);
        }
        return lines.join("\n");
    }
    /** The places of other sites in the picture. */
    async function covers(page: Page, closed: Set<Frame>) {
        const found = await Promise.all(page.frames().filter(f => !closed.has(f)).map(async (frame): Promise<Locator[]> => {
            const parts = frame.locator("iframe,frame"), inner = await Promise.all((await parts.elementHandles()).map(e => e.contentFrame()));
            return inner.flatMap((f,i) => !f || closed.has(f) ? [parts.nth(i)] : []);
        }));
        return found.flat();
    }
    /** Lines of the log, each with the site it is from. */
    const lines: {site?: string; line: string}[] = [], longestLog = 200;
    const note = (site: string | undefined, line: string) => { lines.push({site,line:line.replace(/\bhttps?:\/\/[^\s"'<>]+/g,bare).slice(0,1000)}); if (lines.length > longestLog) lines.shift(); };
    return {
        check,looking,text,covers,isOpen,note,
        /** Lines of a part of another site are that site's. */
        console(page: Page, message: ConsoleMessage) {
            const from = siteOf(message.location().url), own = placeOf(page.mainFrame());
            note(from !== undefined && !may(from) && page.frames().some(f => placeOf(f) === from) ? from : own,message.type() + ": " + message.text());
        },
        request(page: Page, request: Request, line: string) {
            let site: string | undefined;
            try { site = request.isNavigationRequest() ? siteOf(request.url()) : placeOf(request.frame()); } catch { site = placeOf(page.mainFrame()); }
            note(site,line);
        },
        log:() => lines.flatMap(({site,line}) => site !== undefined && may(site) ? [line] : []),
        watch(page: Page) { page.on("framenavigated",frame => { if (!hidden.has(frame) && !isOpen(frame)) strays++; }); },
        /** For the list of tabs. */
        address(page: Page) { const site = placeOf(page.mainFrame()); return site === undefined ? "(empty)" : may(site) ? bare(page.url()) : site; },
    };
}
