import type { App } from "../app/contract";
import { explain } from "../app/errors";
import { holds } from "../app/search";
import { button, dialog, h, input, loading, notice, row, type Option } from "../ui";
import type { JsonObject } from "./model";

/** A list of a plugin that knows the names behind values, such as the channels of a chat. */
export const isPluginList = (from: string | undefined): from is `${string}/${string}` => !!from?.includes("/");
export interface Names {
    /** What the user knows a value by. While the list is read, and if it cannot be, it says so and keeps the value in view. */
    of(from: string, given: JsonObject, value: string): string;
    /** `most`: how old the answer may be, in milliseconds. */
    read(from: string, given: JsonObject, most?: number): Promise<Option[]>;
}
const kept = 5 * 60000, retried = 60000;

/** Rules keep only the values. Their names are asked for again now and then, because somebody may change them. `changed`: names came that are missing on the page. */
export function namesFrom(app: Pick<App,"request">, changed: () => void, now: () => number = Date.now): Names {
    const lists = new Map<string,{at: number; options?: Option[]; failed?: true; reading?: Promise<Option[]>}>();
    /** Which fields of the form a list depends on. The first answer tells. Until then it is one list for every form. */
    const uses = new Map<string,string[]>();
    const keyOf = (from: string, given: JsonObject) => JSON.stringify([from,...(uses.get(from) ?? []).map(name => given[name] ?? null)]);
    function read(from: string, given: JsonObject, most = kept): Promise<Option[]> {
        const key = keyOf(from,given), known = lists.get(key) ?? {at:0};
        lists.set(key,known);
        if (known.reading) return known.reading;
        if (known.options && now() - known.at < most) return Promise.resolve(known.options);
        const asked = {...given};
        return known.reading = app.request<{choices: Option[]; uses: string[]}>("pluginChoices",{from,given:asked}).then(answer => {
            uses.set(from,answer.uses);
            lists.delete(key);
            lists.set(keyOf(from,asked),{at:now(),options:answer.choices});
            return answer.choices;
        },error => { Object.assign(known,{at:now(),failed:true,reading:undefined}); throw error; });
    }
    return {read,of(from,given,value) {
        const known = lists.get(keyOf(from,given)), age = now() - (known?.at ?? 0);
        if (!known?.reading && age > (known?.failed ? retried : kept)) void read(from,given).then(changed,changed);
        const name = (one: string) => known?.options?.find(o => o.value === one)?.label;
        const all = value.split(",").map(v => v.trim()).filter(Boolean).map(v => name(v) ?? (known?.options || known?.failed ? v + " (이름을 찾지 못함)" : "확인하는 중…"));
        return all.join(", ");
    }};
}

/** Chooses one of many by its name. */
export function pick(title: string, from: string, given: JsonObject, names: Names): Promise<string | undefined> {
    return dialog<string>(title + " 고르기",close => {
        const list = h("div",{class:"auto-skills"}), most = 50;
        let options: Option[] = [];
        const search = input({type:"search",label:title + " 찾기",placeholder:"이름으로 찾기",oninput:show});
        search.classList.add("auto-find");
        const again = button("새로고침",() => load(0),{kind:"quiet"});
        function show() {
            const wanted = search.value.trim(), found = options.filter(o => holds(o.label,wanted));
            list.replaceChildren(...found.slice(0,most).map(o => row({title:o.label,open:() => close(o.value)})),
                ...(found.length > most ? [h("p",{class:"ui-quiet"},`${found.length - most}개가 더 있습니다. 이름을 적어 좁히세요.`)] : []),
                ...(found.length ? [] : [h("p",{class:"ui-quiet"},options.length ? "맞는 이름이 없습니다." : "고를 것이 없습니다.")]));
        }
        async function load(most: number) {
            list.replaceChildren(loading());
            try { options = await names.read(from,given,most); show(); }
            catch (error) {
                const said = explain(error);
                // What was read before is better than nothing, for example while the service refuses more questions.
                options = await names.read(from,given,Infinity).catch(() => []);
                if (options.length) show(); else list.replaceChildren();
                if (said) list.prepend(notice(said));
            }
        }
        // The user may just have added the bot to a channel.
        void load(10000);
        return [search,list,h("div",{class:"ui-actions end"},again,button("취소",() => close()))];
    },{wide:true});
}
