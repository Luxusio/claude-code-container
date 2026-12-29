import { input } from "../ui/atoms/input";
import { field } from "../ui/molecules/field";
import { form } from "../ui/organisms/form";
import type { App } from "./contract";
import { failure } from "./failure";

/** Asks for the name of something that has one already. `hint` says what an empty name means. Without it there has to be one. */
export function rename(app: App, {title,about,name,hint,back,submit}: {title: string; /** Its ID. */ about: string; name: string; hint?: string; back: Element | null;
    submit(name: string): Promise<void>}) {
    const control = input({value:name,max:200});
    control.required = hint === undefined;
    return form({title,about,action:"저장",back,opened() { queueMicrotask(() => { control.select(); }); },body:[field("이름",control,{hint}).root],submit:() => submit(control.value),failed:error => failure(app,error)});
}
