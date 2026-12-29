/** Another computer shows this page in a frame of its own CCC. That one has the side bar, and both tell each other a few things. A page and the CCC
 *  around it can have different versions: nothing here may change its meaning, and what one side does not know it ignores. */
export type FromInside = {ccc: "ready"} | /** What the user looks at, as the address of the page has it. */ {ccc: "shown"; at: string} | /** They want to open a page that only the computer of this page reaches. */ {ccc: "open"; url: string} | /** They want the side bar: over the page in a narrow window, or folded away. */ {ccc: "sidebar"; over: boolean};
export type FromAround = {ccc: "show"; at: string} | {ccc: "new-project"} | {ccc: "theme"; choice: string} | /** How the user calls the computer of this page. */ {ccc: "name"; name: string} | /** The CCC around it says itself that the connection is lost. */ {ccc: "lost"; lost: boolean};

const facts = () => typeof document === "undefined" ? undefined : document.documentElement?.dataset;
export const isWithin = () => facts()?.within !== undefined;
/** The address of a view of a plugin, as it is reached from where the page is shown. */
export function placeOfView(address: string) {
    const views = facts()?.views, own = new URL(address);
    return views ? views + own.pathname + own.search : address;
}
const isLocal = (address: string) => URL.canParse(address) && /^(localhost|.*\.localhost|127\.[\d.]+|\[::1\]|0\.0\.0\.0)$/.test(new URL(address).hostname);
let tell: ((message: FromInside) => void) | undefined, name = "";
/** The computer where the work of this page is done. */
export const workComputer = () => name || "이 컴퓨터";
/** Empty outside of a frame. */
export const nameWithin = () => name;
/** A page outside of CCC. What only the other computer reaches is opened by the CCC around this page. */
export function openPage(address: string) {
    if (tell && isLocal(address)) tell({ccc:"open",url:address}); else window.open(address,"_blank","noopener,noreferrer");
}
/** The side of the page. `heard` gets what the CCC around it says. */
export function joinAround(heard: (message: FromAround) => void) {
    const around = facts()?.within?.split(" ") ?? [];
    let origin: string | undefined;
    window.addEventListener("message",({source,origin:from,data}: MessageEvent<FromAround | null>) => {
        if (source !== window.parent || !around.includes(from) || !data?.ccc) return;
        origin = from;
        if (data.ccc === "name") name = data.name;
        heard(data);
    });
    for (const press of ["click","auxclick"] as const) document.addEventListener(press,event => {
        const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>('a[target="_blank"]') : null;
        if (!link || event.defaultPrevented || event.button > 1 || !isLocal(link.href)) return;
        event.preventDefault();
        openPage(link.href);
    });
    return tell = (message: FromInside) => { for (const to of origin ? [origin] : around) window.parent.postMessage(message,to); };
}
