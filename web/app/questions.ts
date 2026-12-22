import { input } from "../ui/atoms/input";
import { form } from "../ui/molecules/dialog";
import { field } from "../ui/molecules/field";
import type { App } from "./contract";
import { failure } from "./failure";

/** Part of the page itself, so that a click opens its question at once and also while the server is away. */
export { confirm } from "../ui/molecules/dialog";

/** Asks for the name of something that has one already. `hint` says what an empty name means. Without it there has to be one. */
export function rename(app: App, {title,name,hint,back,submit}: {title: string; name: string; hint?: string; back: Element | null;
    submit(name: string): Promise<void>}) {
    const control = input({value:name,max:200});
    control.required = hint === undefined;
    return form({title,action:"저장",back,body:[field("이름",control,{hint}).root],submit:() => submit(control.value),failed:error => failure(app,error)});
}
