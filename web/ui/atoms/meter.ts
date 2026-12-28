import { h } from "../element";
import "./meter.css";

/** How much of something there is. `low`: little is left. The number stands beside it, because nobody reads one from a bar. */
export function meter(value: number, {max = 100,label,low = false}: {max?: number; label: string; low?: boolean}) {
    const fill = h("i"), part = max > 0 ? Math.max(0,Math.min(1,value / max)) : 0;
    fill.style.width = part * 100 + "%";
    return h("div",{class:"ui-meter" + (low ? " low" : ""),attrs:{role:"meter","aria-label":label,"aria-valuemin":"0","aria-valuemax":String(max),"aria-valuenow":String(value)}},fill);
}
