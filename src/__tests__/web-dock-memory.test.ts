import { afterEach, expect, it, vi } from "vitest";
// The class of the installed Dockview itself, so that an update which works differently is noticed here.
import { OverlayRenderContainer } from "../../node_modules/dockview-core/dist/esm/overlay/overlayRenderContainer.js";
import { releaseMeasured } from "../../web/app/dock-memory.js";

interface Notes { cache: object; getPosition(element: object): {width: number} }

afterEach(() => vi.unstubAllGlobals());

it("does not keep the groups that Dockview has measured", () => {
    vi.stubGlobal("requestAnimationFrame",() => 1);
    vi.stubGlobal("window",{scrollX:0,scrollY:0});
    const overlayRenderContainer = new OverlayRenderContainer({} as never,{} as never);
    const notes = (overlayRenderContainer as unknown as {positionCache: Notes}).positionCache;
    expect(notes.cache).toBeInstanceOf(Map);
    releaseMeasured({component:{overlayRenderContainer}});
    expect(notes.cache).toBeInstanceOf(WeakMap);
    const measure = vi.fn(() => ({left:1,top:2,width:3,height:4})), group = {getBoundingClientRect:measure};
    expect(notes.getPosition(group).width).toBe(3);
    expect(notes.getPosition(group).width).toBe(3);
    expect(measure).toHaveBeenCalledTimes(1);
});
