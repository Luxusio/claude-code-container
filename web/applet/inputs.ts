import { wrongValue } from "../../src/applet/domain/index.js";
import { h, input, select, textarea, type Select } from "../ui";
import type { AppletInput } from "./model";

/** The fields of one app. The same ones stand in the widget and in the picture of an app that is being made. */
export function inputsOf(inputs: AppletInput[], first: Record<string,string> = {}, typed?: (values: Record<string,string>) => void) {
    const values: Record<string,string> = {}, controls = new Map<string,{control: HTMLInputElement | HTMLTextAreaElement | Select; fallback: string}>();
    const problem = h("small",{class:"ui-problem",attrs:{role:"status"}});
    const fields = inputs.map(({name,kind,choices = [],hint,optional}) => {
        const value = first[name] ?? "", set = (next: string) => { values[name] = next; problem.textContent = ""; typed?.({...values}); };
        const common = {value,label:name,placeholder:hint || (inputs.length > 1 ? "" : name),oninput:set};
        const made = kind === "choice" ? select([...(optional ? [{value:"",label:name + " 고르지 않음"}] : []),...choices.map(c => ({value:c,label:c}))],{value,label:name,onchange:set})
            : kind === "long" ? textarea({...common,rows:2}) : input(common);
        made.dataset.key = "input:" + name;
        values[name] = made.value;
        controls.set(name,{control:made,fallback:kind === "choice" && !optional ? choices[0] ?? "" : ""});
        // A field says by its words what it is for. With several of them, or with an example in it, or for a select, the name stands above.
        return h("label",{class:"applet-field",data:{kind}},(inputs.length > 1 || hint || kind === "choice") && h("span",{},name),made);
    });
    return {root:h("div",{class:"applet-inputs"},...fields),problem,values,
        /** What is missing is said once, and the cursor goes there. */
        ready() {
            const wrong = wrongValue({inputs},values);
            problem.textContent = wrong ? wrong.name + ": " + wrong.text : "";
            if (wrong) controls.get(wrong.name)?.control.focus();
            return !wrong;
        },
        set(next: Record<string,string>) {
            for (const [name,{control,fallback}] of controls) {
                control.value = next[name] ?? "";
                if (!control.value && fallback) control.value = fallback;
                values[name] = control.value;
            }
        }};
}
