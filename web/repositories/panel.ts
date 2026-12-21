import type { PanelModule } from "../app/contract";

export const mount: PanelModule["mount"] = root => {
    root.textContent = "준비 중입니다.";
    return {setVisible() {},dispose() { root.replaceChildren(); }};
};
