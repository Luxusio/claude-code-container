import { h } from "../element";
import "./meter.css";

/** How much of something there is. `low`: little is left. The number stands beside it, because nobody reads one from a bar. */
export function meter(value: number, {max = 100,label,low = false}: {max?: number; label: string; low?: boolean}) {
    const safeMax = Number.isFinite(max) ? Math.max(0,max) : 0;
    const safeValue = Number.isNaN(value) ? 0 : Math.max(0,Math.min(safeMax,value));
    const fill = h("i"), part = safeMax > 0 ? safeValue / safeMax : 0;
    fill.style.width = part * 100 + "%";
    return h("div",{class:"ui-meter" + (low ? " low" : ""),attrs:{role:"meter","aria-label":label,"aria-valuemin":"0","aria-valuemax":String(safeMax),"aria-valuenow":String(safeValue)}},fill);
}
