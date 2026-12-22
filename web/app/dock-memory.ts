interface Measured { get(element: Element): unknown; set(element: Element, value: unknown): unknown }
interface Inside { component?: {overlayRenderContainer?: {positionCache?: {cache?: Measured}}} }

/** Dockview 4.13 notes the position of every group it ever measured, for one frame, and never drops the note. Each group that
 *  was closed then stays in memory with all its elements. A weak map lets them go. */
export function releaseMeasured(dock: object) {
    const notes = (dock as Inside).component?.overlayRenderContainer?.positionCache;
    if (notes?.cache instanceof Map) notes.cache = new WeakMap();
}
