import type { App } from "../app/contract";
import { explain } from "../app/errors";
import { button, dialog, h, input, loading, notice, row, type Option } from "../ui";
import type { JsonObject } from "./model";

/** A list of a plugin that knows the names behind values, such as the channels of a chat. */
export const isPluginList = (from: string | undefined): from is `${string}/${string}` => !!from?.includes("/");
export interface Names {
    /** What the user knows a value by. While the list is read, and if it cannot be, it says so and keeps the value in view. */
    of(from: string, given: JsonObject, value: string): string;
    /** `most`: how old the answer may be, in milliseconds. */
    read(from: string, given: JsonObject, most?: number): Promise<Option[]>;
    /** Returns previously fetched options without starting a new request. */
    cached?(from: string, given: JsonObject): Option[] | undefined;
    /** Returns the sibling field names that `from` declared it depends on, once known. */
    uses?(from: string): readonly string[] | undefined;
}
const kept = 5 * 60000, retried = 60000, maxLists = 200;

/** Rules keep only the values. Their names are asked for again now and then, because somebody may change them. `changed`: names came that are missing on the page. */
export function namesFrom(app: Pick<App,"request">, changed: () => void, now: () => number = Date.now): Names {
    type CacheEntry = {at: number; failedAt?: number; seq?: number; readingSeq?: number; options?: Option[]; reading?: Promise<Option[]>};
    const lists = new Map<string,CacheEntry>();
    let seq = 0;
    /** Which fields of the form a list depends on. The first answer tells. Until then it is one list for every form. */
    const uses = new Map<string,string[]>();
    const unknownFailed = new Map<string,number>();
    const prune = (keepKey?: string) => {
        if (lists.size <= maxLists) return;
        for (const [k,v] of lists) {
            if (lists.size <= maxLists) break;
            if (k !== keepKey && !v.reading) lists.delete(k);
        }
    };
    const touch = (key: string, entry: CacheEntry) => {
        lists.delete(key);
        lists.set(key,entry);
        prune(key);
    };
    const keyOf = (from: string, given: JsonObject) => {
        const known = uses.get(from);
        if (known) return JSON.stringify([from,...known.map(name => given[name] ?? null)]);
        return JSON.stringify([from,...Object.entries(given).filter(([,v]) => v !== undefined).sort(([a],[b]) => a < b ? -1 : 1)]);
    };
    function read(from: string, given: JsonObject, most = kept): Promise<Option[]> {
        const key = keyOf(from,given), known = lists.get(key) ?? {at:0};
        touch(key,known);
        if (known.reading) return known.reading;
        if (known.options && known.failedAt === undefined && now() - known.at < most) return Promise.resolve(known.options);
        const asked = {...given}, mine = ++seq;
        known.readingSeq = mine;
        return known.reading = app.request<{choices: Option[]; uses: string[]}>("pluginChoices",{from,given:asked}).then(answer => {
            if (known.readingSeq === mine) known.reading = undefined;
            uses.set(from,answer.uses);
            unknownFailed.delete(from);
            const nextKey = keyOf(from,asked);
            if (nextKey !== key) lists.delete(key);
            const existing = lists.get(nextKey);
            if (!existing || existing === known) {
                touch(nextKey,{at:now(),seq:mine,options:answer.choices});
            } else if (mine > (existing.seq ?? 0)) {
                existing.at = now();
                existing.seq = mine;
                existing.options = answer.choices;
                delete existing.failedAt;
                touch(nextKey,existing);
            } else {
                prune(nextKey);
            }
            return existing && mine < (existing.seq ?? 0) && existing.options ? existing.options : answer.choices;
        },error => {
            if (known.readingSeq === mine) known.reading = undefined;
            if (!uses.has(from)) unknownFailed.set(from,now());
            const failKey = keyOf(from,asked);
            if (failKey !== key) {
                lists.delete(key);
                const existing = lists.get(failKey);
                if (existing && (existing.options || existing.reading || mine < (existing.seq ?? 0))) {
                    prune(failKey);
                    throw error;
                }
                touch(failKey,known);
            }
            if (mine >= (known.seq ?? 0)) {
                known.failedAt = now();
                touch(failKey,known);
            } else {
                prune(failKey);
            }
            throw error;
        });
    }
    return {read,cached:(from,given) => lists.get(keyOf(from,given))?.options,uses:from => uses.get(from),of(from,given,value) {
        const key = keyOf(from,given), known = lists.get(key);
        const unlearnedFailAt = !uses.has(from) ? unknownFailed.get(from) : undefined;
        const failAt = known?.failedAt ?? unlearnedFailAt;
        const due = failAt !== undefined ? now() - failAt > retried : !known?.options || now() - known.at > kept;
        if (!known?.reading && due) void read(from,given).then(changed,changed);
        const failed = known?.failedAt !== undefined || unlearnedFailAt !== undefined;
        const name = (one: string) => known?.options?.find(o => o.value === one)?.label;
        const all = value.split(",").map(v => v.trim()).filter(Boolean).map(v => name(v) ?? (known?.options || failed ? v + " (이름을 찾지 못함)" : "확인하는 중…"));
        return all.join(", ");
    }};
}

/** Chooses one of many by its name. */
export function pick(title: string, from: string, given: JsonObject, names: Names, signal?: AbortSignal): Promise<string | undefined> {
    return dialog<string>(title + " 고르기",close => {
        const list = h("div",{class:"auto-skills"}), most = 50;
        let options: Option[] = [], busy = false, loaded = false, failedNotice: HTMLElement | undefined;
        const search = input({type:"search",label:title + " 찾기",placeholder:"이름으로 찾기",oninput:show});
        search.classList.add("auto-find");
        const again = button("새로고침",() => load(0),{kind:"quiet"});
        function show() {
            if (busy) return;
            if (!loaded && !options.length) {
                list.replaceChildren(...(failedNotice ? [failedNotice] : []));
                return;
            }
            const wanted = search.value.trim().toLowerCase(), found = options.filter(o => o.label.toLowerCase().includes(wanted));
            list.replaceChildren(...(failedNotice ? [failedNotice] : []),
                ...found.slice(0,most).map(o => row({title:o.label,open:() => close(o.value)})),
                ...(found.length > most ? [h("p",{class:"ui-quiet"},`${found.length - most}개가 더 있습니다. 이름을 적어 좁히세요.`)] : []),
                ...(found.length ? [] : [h("p",{class:"ui-quiet"},options.length ? "맞는 이름이 없습니다." : "고를 것이 없습니다.")]));
        }
        let turn = 0;
        async function load(most: number) {
            const mine = ++turn;
            busy = true;
            failedNotice = undefined;
            list.replaceChildren(loading());
            try {
                const next = await names.read(from,given,most);
                if (mine !== turn || !list.isConnected) return;
                busy = false;
                loaded = true;
                options = next;
                show();
            } catch (error) {
                if (mine !== turn || !list.isConnected) return;
                busy = false;
                loaded = false;
                const said = explain(error);
                failedNotice = said ? notice(said) : undefined;
                // What was read before is better than nothing, for example while the service refuses more questions.
                options = names.cached?.(from,given) ?? [];
                show();
            }
        }
        // The user may just have added the bot to a channel.
        void load(10000);
        return [search,list,h("div",{class:"ui-actions end"},again,button("취소",() => close()))];
    },{wide:true,signal});
}
