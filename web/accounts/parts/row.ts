import "./row.css";
import { badge, h, type Child } from "../../ui";
import { remainingUsage, usageProblems, type Remaining } from "./usage";

/** One AI account: which service, whose, and what is left. `status` and `text` are only for something that is wrong. */
export function accountRow({service,name,detail,status,text,usage,warning,actions = []}: {service: string; name?: string; detail?: string;
    status?: string; text?: string; usage?: Remaining; warning?: number; actions?: Child[]}) {
    // The state of the login says it already.
    const known = usage && usage.state !== "login" ? usage : undefined;
    const left = known?.windows.length ? remainingUsage({state:known.state,windows:known.windows},warning)
        : h("span",{class:"ui-quiet"},known && known.state !== "ready" ? usageProblems[known.state][0] : "");
    return h("div",{class:"account-row"},h("div",{class:"account-who"},h("b",{},service),name && h("span",{},name),
        detail && h("span",{class:"ui-quiet"},detail),status && badge(status,"wait")),
        h("div",{class:"account-left"},left),h("div",{class:"account-actions"},...actions),text && h("p",{class:"ui-quiet"},text));
}
