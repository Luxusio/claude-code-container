import { checkHead, isObject, type Known, type Problem } from "./document.js";

/** The arrangement of the whole screen. It names panels and never holds file contents, input or sessions. */
export type LayoutNode = {split: "row" | "column"; children: LayoutNode[]; sizes?: number[]; [setting: string]: unknown}
    | {tabs: string[]; active?: string; [setting: string]: unknown};
export interface LayoutDocument { schemaVersion: 1; id: string; title?: string; sidebar?: boolean; root: LayoutNode; [setting: string]: unknown }

const maximumPanels = 100;

export function checkLayout(value: unknown, known: Known): Problem[] {
    const problems: Problem[] = [], seen = new Set<string>();
    const add = (path: string, message: string, level: Problem["level"] = "error", missing?: string) => problems.push({level,path,message,...(missing === undefined ? {} : {missing})});
    if (!checkHead(value,problems)) return problems;
    if (value.sidebar !== undefined && typeof value.sidebar !== "boolean") add("sidebar","sidebar는 true 또는 false여야 합니다.");
    let nodes = 0;
    const visit = (node: unknown, path: string, depth: number) => {
        if (++nodes > 100 || depth > 8) { if (nodes <= 101) add(path,"화면을 너무 많이 나누었습니다."); return; }
        if (!isObject(node) || ("tabs" in node) === ("split" in node)) return add(path,"split 또는 tabs 중 하나가 필요합니다.");
        if ("tabs" in node) {
            const {tabs,active} = node;
            if (!Array.isArray(tabs) || !tabs.length || !tabs.every(t => typeof t === "string" && /^[\w.:/-]{1,200}$/.test(t))) return add(path + ".tabs","패널 ID가 하나 이상 필요합니다.");
            if (seen.size + tabs.length > maximumPanels) return add(path + ".tabs","패널은 " + maximumPanels + "개까지 둘 수 있습니다.");
            for (const id of tabs as string[]) {
                if (seen.has(id)) add(path + ".tabs","같은 패널이 두 곳에 있습니다: " + id);
                seen.add(id);
                if (known.panels && !known.panels.includes(id)) add(path + ".tabs","이 컴퓨터에 없는 패널입니다. 자리는 그대로 보관합니다: " + id,"warning",id);
            }
            if (active !== undefined && !(tabs as unknown[]).includes(active)) add(path + ".active","active는 이 묶음의 패널이어야 합니다.");
            return;
        }
        const {split,children,sizes} = node;
        if (split !== "row" && split !== "column") add(path + ".split","split은 row 또는 column이어야 합니다.");
        if (!Array.isArray(children) || !children.length) return add(path + ".children","나눈 화면이 하나 이상 필요합니다.");
        if (sizes !== undefined && (!Array.isArray(sizes) || sizes.length !== children.length || !sizes.every(n => typeof n === "number" && Number.isFinite(n) && n > 0)))
            add(path + ".sizes","sizes는 나눈 화면과 같은 개수의 0보다 큰 수여야 합니다.");
        for (const [index,child] of children.entries()) visit(child,path + ".children[" + index + "]",depth + 1);
    };
    visit(value.root,"root",0);
    return problems;
}
