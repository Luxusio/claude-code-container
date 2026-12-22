import { select } from "../ui";
import { h } from "./dom";
import { chooseTheme, onTheme, themeChoice, type Choice } from "./theme";

/** Applies at once, unlike the settings of the server. */
export function themeSetting(): {root: HTMLElement; dispose(): void} {
    const choice = select([{value:"system",label:"시스템 설정"},{value:"dark",label:"어둡게"},{value:"light",label:"밝게"}],
        {value:themeChoice(),onchange:value => chooseTheme(value as Choice)});
    choice.name = "theme";
    const root = h("label",{class:"setting"},
        h("span",{},"화면 테마",h("br"),h("small",{},"바로 적용되고 이 브라우저에만 저장됩니다.")),choice);
    return {root,dispose:onTheme(() => { choice.value = themeChoice(); })};
}
