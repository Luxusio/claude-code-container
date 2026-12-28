import type { Field, Value } from "./setting";
import { chooseTheme, themeChoice, type Choice } from "./theme";

export const themes = [{value:"system",label:"시스템과 같게"},{value:"dark",label:"어둡게"},{value:"light",label:"밝게"}];
/** Shown and taken back like the settings of the server, but kept by this browser: the page needs it before its first paint. */
export const themeField: Field = {label:"화면 테마",get:themeChoice,set:s => s,say:value => themes.find(t => t.value === value)!.label};

/** Applies it and returns what was chosen before. */
export function changeTheme(value: Value): Value {
    const before = themeChoice();
    chooseTheme(value as Choice);
    return before;
}
