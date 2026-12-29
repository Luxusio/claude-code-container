/** Another computer shows this page in a frame of its own CCC. That one has the side bar, and both tell each other a few things. A page and the CCC
 *  around it can have different versions: nothing here may change its meaning, and what one side does not know it ignores. */
export type FromInside = {ccc: "ready"} | /** What the user looks at, as the address of the page has it. */ {ccc: "shown"; at: string} | /** They want the side bar: over the page in a narrow window, or folded away. */ {ccc: "sidebar"; over: boolean};
export type FromAround = {ccc: "show"; at: string} | {ccc: "new-project"} | {ccc: "theme"; choice: string};

const facts = () => typeof document === "undefined" ? undefined : document.documentElement?.dataset;
export const isWithin = () => facts()?.within !== undefined;
/** The address of a view of a plugin, as it is reached from where the page is shown. */
export function placeOfView(address: string) {
    const views = facts()?.views, own = new URL(address);
    return views ? views + own.pathname + own.search : address;
}
/** The side of the page. `heard` gets what the CCC around it says. */
export function joinAround(heard: (message: FromAround) => void) {
    const around = facts()?.within?.split(" ") ?? [];
    let origin: string | undefined;
    window.addEventListener("message",({source,origin:from,data}: MessageEvent<FromAround | null>) => {
        if (source !== window.parent || !around.includes(from) || !data?.ccc) return;
        origin = from;
        heard(data);
    });
    return (message: FromInside) => { for (const to of origin ? [origin] : around) window.parent.postMessage(message,to); };
}
