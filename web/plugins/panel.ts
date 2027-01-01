import "./panel.css";
import { RequestError, type App, type Panel, type PanelModule } from "../app/contract";
import { createDrafts } from "../app/drafts";
import { explain, ownText, saysWay, textOf } from "../app/errors";
import { hasAutomation } from "../app/offered";
import {
    badge, button, checkbox, details, empty, field, form, h, input, loading, notice, restFocus, row, select, setButton, timeText, type Child, type Tone,
} from "../ui";
import { newId } from "../ui/element";
import { pressing } from "../ui/organisms/late";
import { addPlugin } from "./add";
import { isPerProject, type List, type PackageContent, type Plugin, type Projects, type Setting, type Version } from "./model";
import { doubtful, gainsText, paths, projectChoice, review } from "./review";

const states: Record<Plugin["state"],[string,Tone]> = {running:["사용 중","good"],disabled:["꺼짐","off"],review:["확인 필요","wait"],failed:["실행 안 됨","bad"]};
const builtinNames: Record<string,string> = {automation:"자동화",integrations:"연동",git:"Git"};
function sourceText({source}: Plugin) {
    if (source.type === "folder") return "폴더 " + source.path;
    if (source.type === "file") return "파일 " + source.name;
    return ["Git " + source.url,source.ref,source.commit.slice(0,8)].filter(Boolean).join(" · ");
}
/** Where a plugin comes from. What was typed for one place is not kept for another. */
const originOf = ({source}: Plugin) => source.type + (source.type === "folder" ? source.path : source.type === "git" ? source.url : "");
/** It waits to be turned on for the first time, so its projects are chosen with it. */
const isNew = ({waiting}: Plugin) => !!waiting && waiting.from === undefined && !waiting.approved;

export const mount: PanelModule["mount"] = (root,app: App, first): Panel => {
    let scope = first, list: List | undefined, visible = false, disposed = false, stopEvents: (() => void) | undefined, sequence = 0, writes = 0, reading: Promise<void> | undefined;
    let composing = false, later: false | "now" | "late" = false, addingOpen = false;
    const laterTargets = new Set<string>();
    const ending = new AbortController();
    const busy = new Set<string>();
    /** Typed but not saved, by `<plugin>/<key>`, with what it was typed for. Kept while the list is drawn again. */
    const drafts = createDrafts<{value: string | boolean; meant: string; error?: string} | undefined>({fresh:() => undefined,written:Boolean,join:a => a});
    /** Chosen for a plugin that is not on yet. */
    const wanted = new Map<string,Projects>();
    const cards = new Map<string,{key: string; element: HTMLElement}>();
    const keptNumbers = new Map<string,{input: HTMLInputElement; meant: string}>();
    const cardList = h("div",{class:"plugin-list"},loading()), unread = h("div",{hidden:true});
    const adding = button("플러그인 추가",openAdding,{icon:"plus"});
    root.replaceChildren(h("div",{class:"plugins"},h("div",{class:"plugin-bar"},
        h("p",{class:"ui-quiet"},"플러그인은 에이전트에게 스킬과 도구를, CCC에 화면과 기능을 더합니다. 만든 사람을 믿을 때만 추가하세요."),
        adding),unread,cardList));
    // A new card would end the syllable that is being composed in the old one, close its open list and take the click of a press.
    const due = () => { if (later) draw(later === "late"); }, pressed = pressing(cardList,due);
    const blocked = () => composing || pressed() || !!cardList.querySelector(".ui-menu:popover-open");
    const cardWorking = (card: HTMLElement, late: boolean) => {
        if (!late) return false;
        const at = document.activeElement;
        return at instanceof HTMLElement && card.contains(at)
            && (at.matches("input:not([type=checkbox],[type=radio],[type=file]),textarea,select") || at.isContentEditable);
    };
    cardList.addEventListener("compositionstart",() => { composing = true; });
    cardList.addEventListener("compositionend",() => {
        composing = false;
        due();
    });
    // The list gives the focus back before the new card looks for it.
    cardList.addEventListener("toggle",() => setTimeout(due),{capture:true});
    cardList.addEventListener("focusout",() => setTimeout(due));

    /** By `<plugin>/<key>`: where the plugin comes from and the kind of value. */
    function meanings({builtin,plugins}: List) {
        const all = [...builtin.map(b => ({...b,from:""})),...plugins.map(e => ({...e,from:originOf(e)}))];
        return new Map(all.flatMap(e => e.settings.map(s => [e.id + "/" + s.key,s.type + " " + e.from] as const)));
    }
    function accept(next: List) {
        list = next;
        const hadUnreadFocus = unread.contains(document.activeElement);
        unread.hidden = true;
        unread.replaceChildren();
        if (hadUnreadFocus) restFocus(cardList);
        // What was chosen for one installation says nothing about another.
        const live = new Set(next.projects.map(p => p.id));
        for (const [id,chosen] of wanted) {
            if (!next.plugins.some(e => e.id === id && isNew(e))) wanted.delete(id);
            else if (chosen !== "all") {
                const kept = chosen.filter(p => live.has(p));
                if (kept.length !== chosen.length) wanted.set(id,kept);
            }
        }
        const known = meanings(next);
        const choicesOf = new Map([...next.builtin,...next.plugins].flatMap(e => e.settings.flatMap(s => s.type === "choice" ? [[e.id + "/" + s.key,s.choices ?? []] as const] : [])));
        drafts.keep((name,draft) => {
            if (!draft || draft.meant !== known.get(name)) return false;
            const offered = choicesOf.get(name);
            return offered === undefined || offered.includes(String(draft.value));
        });
        for (const [name,entry] of keptNumbers) if (entry.meant !== known.get(name)) keptNumbers.delete(name);
    }
    /** Every write answers with the new list. */
    async function change(about: string, action: string, params: object, done: (next: List) => string | undefined) {
        const mine = ++writes, {value:next,told} = await app.change({about,done,run:send => send<List>(action,params)});
        if (!disposed && mine === writes) { sequence++; accept(next); }
        return {next,told};
    }
    async function act(key: string, action: string, params: object, done?: string | ((next: List) => string)) {
        if (busy.has(key)) return false;
        const id = key.split("/")[0], name = list?.plugins.find(e => e.id === id)?.name ?? builtinNames[id] ?? "플러그인";
        busy.add(key);
        draw(false,id);
        try {
            const end = (next: List) => typeof done === "function" ? done(next) : done;
            const {next,told} = await change("플러그인 ‘" + name + "’",action,params,next => end(next) ?? "처리했습니다.");
            const words = end(next);
            if (words && !told) app.say(words);
            return true;
        } catch (error) {
            // Turning off, returning or removing ends a check for updates. The user did that.
            const ended = error instanceof RequestError && error.code === "cancelled";
            const shown = !ended && explain(error);
            // Only settings are entered here. Everything else that is wrong stands in the files of the plugin.
            if (shown && shown.kind === "input" && action !== "pluginSettings" && error instanceof RequestError) {
                const raw = textOf(ownText(error,action),error.code,"outside",error.original,(error.details ?? {}) as Record<string,unknown>);
                const why = saysWay(raw) ? raw : raw + (/[.!?)]$/.test(raw) ? " " : ". ") + "플러그인을 고친 뒤 다시 시도하세요.";
                app.failed(new RequestError(error.code,raw,error.details,{...error,original:raw,kind:"outside"}),{check:() => refresh(),why});
            } else if (shown) app.failed(error,{check:() => refresh()});
            return false;
        } finally {
            busy.delete(key);
            if (!disposed) {
                draw(false,id);
                void refresh(true);
            }
        }
    }
    function refresh(late = false) {
        if (!visible || disposed) return Promise.resolve();
        const mine = ++sequence;
        let run: Promise<void> | undefined;
        run = (async () => {
            try {
                const next = await app.request<List>("pluginList");
                if (disposed || !visible || mine !== sequence) return;
                accept(next);
                draw(late);
            } catch (error) {
                if (disposed || !visible || mine !== sequence) return;
                const shown = explain(error);
                if (!shown) return;
                // It stays in the panel and goes with the next reading that works.
                const place = list ? unread : cardList;
                const active = document.activeElement;
                const inPlace = active instanceof HTMLElement && place.contains(active);
                const focusLabel = inPlace && active.tagName === "BUTTON" ? active.textContent?.trim() : undefined;
                place.replaceChildren(notice(shown,{again:() => refresh(),check:() => refresh()}));
                place.hidden = false;
                if (inPlace) {
                    const buttons = [...place.querySelectorAll<HTMLButtonElement>("button")];
                    const target = (focusLabel ? buttons.find(b => b.textContent?.trim() === focusLabel) : undefined) ?? buttons[0];
                    if (target) target.focus({preventScroll:true});
                    else restFocus(place);
                }
            } finally {
                if (reading === run) reading = undefined;
            }
        })();
        return reading = run;
    }
    async function openAdding() {
        if (addingOpen) return;
        addingOpen = true;
        try {
            if (!list && reading) await reading;
            if (disposed || !visible) return;
            const before = new Set(list?.plugins.map(e => e.id + e.waiting?.revision));
            const added = await addPlugin(app,{kit:list?.kit,shipped:list?.shipped,signal:ending.signal,add:(action,params) => change("플러그인 추가",action,params,() => undefined),check:() => refresh()});
            if (!added || disposed) return;
            draw();
            const fresh = list?.plugins.find(e => !before.has(e.id + e.waiting?.revision));
            if (fresh) cards.get(fresh.id)?.element.scrollIntoView({block:"nearest"});
            void refresh(true);
        } finally { addingOpen = false; }
    }

    function settingControl(id: string, setting: Setting, changed: () => void) {
        const name = id + "/" + setting.key, {type,title,choices = [],saved} = setting, original = type === "secret" ? "" : setting.value;
        const draft = drafts.known(name), value = draft?.value ?? original ?? "";
        const meant = meanings(list!).get(name);
        let isBad = () => false, clearError: () => void = () => undefined;
        const keep = (next: string | boolean) => {
            clearError();
            if (!meant || meanings(list!).get(name) !== meant) {
                drafts.forget(name);
                changed();
                return;
            }
            if (type === "choice") {
                const current = [...list!.builtin,...list!.plugins].find(e => e.id === id)?.settings.find(s => s.key === setting.key);
                if (!current || current.type !== "choice" || !(current.choices ?? []).includes(String(next))) {
                    drafts.forget(name);
                    changed();
                    return;
                }
            }
            if (!isBad() && next === (type === "boolean" ? !!original : String(original ?? ""))) drafts.forget(name);
            else drafts.set(name,{value:next,meant});
            changed();
        };
        if (type === "boolean") {
            const root = checkbox(title,{checked:value === true,onchange:keep});
            const box = root.querySelector("input")!;
            box.name = name;
            const note = setting.description ? h("p",{id:newId(),class:"ui-quiet"},setting.description) : undefined;
            if (note) box.setAttribute("aria-describedby",note.id);
            return {root:h("div",{},root,note),error:() => undefined,bad:isBad};
        }
        const known = choices.includes(String(value));
        const existing = type === "number" ? keptNumbers.get(name) : undefined;
        const reused = meant && existing && existing.meant === meant && existing.input.validity?.badInput ? existing.input : undefined;
        const control = type === "choice"
            ? select([...(known ? [] : [{value:"",label:"선택"}]),...choices.map(c => ({value:c,label:c}))],{value:known ? String(value) : "",onchange:keep})
            : reused ?? input({type:type === "secret" ? "password" : type === "number" ? "number" : "text",value:String(value),oninput:keep,
                placeholder:type === "secret" && saved ? "저장됨. 바꾸려면 새 값을 입력하세요" : ""});
        control.name = name;
        if (control instanceof HTMLInputElement) {
            isBad = () => control.validity.badInput;
            if (reused) control.oninput = () => keep(control.value);
            if (type === "number") { control.step = "any"; if (meant) keptNumbers.set(name,{input:control,meant}); }
            if (type === "secret") control.autocomplete = "new-password";
        }
        const shown = field(title,control,{hint:setting.description});
        if (draft?.error) shown.error(draft.error);
        clearError = () => shown.error();
        return {...shown,bad:isBad};
    }
    function settings(id: string, items: Setting[]) {
        const name = (s: Setting) => id + "/" + s.key;
        const unchanged = () => items.some(s => drafts.known(name(s))) ? "" : "바꾼 설정이 없습니다.";
        const save = button("설정 저장",undefined,{submit:true,blocked:unchanged(),busy:busy.has(id),data:{acts:"save"}});
        const controls = items.map(setting => ({setting,part:settingControl(id,setting,() => setButton(save,{blocked:unchanged()}))}));
        const forget = async (setting: Setting) => {
            const key = name(setting), before = drafts.known(key)?.value;
            const done = await act(id,"pluginSettings",{plugin:id,values:{},secrets:{[setting.key]:null}},"지웠습니다.");
            if (done) settle(id,new Map([[key,before]]));
        };
        async function send() {
            const values: Record<string,unknown> = {}, secrets: Record<string,string> = {}, sent = new Map<string,string | boolean>();
            let wrong = false;
            for (const {setting,part} of controls) {
                const key = name(setting), entry = drafts.known(key), draft = entry?.value;
                part.error();
                if (entry?.error) drafts.set(key,{value:entry.value,meant:entry.meant});
                if (draft === undefined) continue;
                sent.set(key,draft);
                if (setting.type === "secret") secrets[setting.key] = draft as string;
                else if (setting.type !== "number") values[setting.key] = draft;
                else {
                    const text = String(draft).trim(), parsed = text ? Number(text) : NaN;
                    if (!part.bad() && Number.isFinite(parsed)) values[setting.key] = parsed;
                    else {
                        const msg = text || part.bad() ? "입력할 수 있는 숫자를 입력하세요." : "숫자를 입력하세요.";
                        part.error(msg);
                        if (entry) drafts.set(key,{...entry,error:msg});
                        wrong = true;
                    }
                }
            }
            if (!wrong && await act(id,"pluginSettings",{plugin:id,values,secrets},"설정을 저장했습니다.")) settle(id,sent);
        }
        return h("form",{class:"plugin-settings",noValidate:true,onsubmit(event: SubmitEvent) {
            event.preventDefault();
            void send();
        }},...controls.map(({setting,part}) => setting.type === "secret" && setting.saved
            ? h("div",{class:"plugin-secret"},part.root,button("지우기",() => forget(setting),
                {kind:"quiet",busy:busy.has(id),data:{acts:"forget/" + setting.key}})) : part.root),save);
    }
    /** These drafts are stored now. What the user typed meanwhile stays one. */
    function settle(id: string, sent: Map<string,string | boolean | undefined>) {
        for (const [name,value] of sent) if (drafts.known(name)?.value === value) drafts.forget(name);
        cards.delete(id);
        if (!disposed) draw(false,id);
    }

    /** A package is made for others, so its files are listed first. */
    async function pack({id,name}: Plugin, {revision,version}: Version) {
        const key = id + "/pack/" + revision;
        if (busy.has(key)) return;
        busy.add(key);
        draw(false,id);
        try {
            let content: PackageContent;
            try { content = await app.request<PackageContent>("pluginFiles",{plugin:id,revision}); }
            catch (error) { if (!disposed && visible) app.failed(error); return; }
            if (disposed || !visible) return;
            const {files} = content;
            await form({title:"파일로 저장: " + name + (version && " " + version),about:id,action:"이 내용으로 저장",wide:true,signal:ending.signal,body:[
                h("p",{},"받는 사람은 아래 파일의 내용을 모두 볼 수 있습니다. CCC에 저장한 설정은 들어가지 않습니다."),
                doubtful(files.filter(f => f.doubtful).map(f => f.path)),
                paths(files.map(f => f.path + " · " + f.size.toLocaleString("ko-KR") + "바이트")),
            ],submit:() => save(id,revision),failed(error) {
                const shown = explain(error);
                return shown && notice(shown);
            }});
        } finally {
            busy.delete(key);
            if (!disposed) draw(false,id);
        }
    }
    async function save(plugin: string, revision: string) {
        const {name,content} = await app.request<{name: string; content: string}>("pluginExport",{plugin,revision});
        const url = URL.createObjectURL(new Blob([content],{type:"application/octet-stream"}));
        h("a",{href:url,download:name}).click();
        setTimeout(() => URL.revokeObjectURL(url),10000);
    }

    function problem({problem,active,follow,state,versions}: Plugin): Child {
        if (!problem) return undefined;
        // Without a revision the source itself could not be read. After a return that says nothing about the chosen version.
        const refused = problem.revision !== active && (follow || problem.revision !== undefined);
        const kept = follow ? "새 버전을 불러오지 못해 이전 버전을 계속 사용합니다" : "고른 버전을 불러오지 못해 지금 버전을 계속 사용합니다";
        const unread = problem.revision === undefined;
        const title = state !== "running" ? (unread ? "새 버전을 불러오지 못했습니다" : state === "disabled" ? "문제가 있었습니다" : "실행하지 못했습니다") : refused ? kept : unread ? "새 버전을 불러오지 못해 지금 버전을 계속 사용합니다" : "문제가 있었습니다";
        const canRollback = versions.some(v => v.ran && v.revision !== active);
        const guidance = problem.output
            ? (canRollback ? "출력 내용을 확인하고 다시 시도하거나 이전 버전으로 되돌리세요." : "출력 내용을 확인하고 다시 시도하세요.")
            : (canRollback ? "다시 시도하거나 이전 버전으로 되돌리세요." : "문제를 확인하고 다시 시도하세요.");
        const message = !problem.message || saysWay(problem.message) ? problem.message
            : problem.message + (/[.!?]$/.test(problem.message) ? " " : ". ") + guidance;
        return h("div",{class:"plugin-problem"},notice({kind:"outside",title,text:message + "\n" + timeText(problem.at)}),
            problem.output && details("실패한 버전의 출력",[h("pre",{class:"plugin-output",tabIndex:0},problem.output)]));
    }
    function versionList(e: Plugin, off: boolean) {
        return details("버전 " + e.versions.length + "개",e.versions.map(v => {
            const current = v.revision === e.active, note = e.state === "running" ? " (사용 중)" : " (지금 버전)";
            const restore = () => act(e.id,"pluginRestore",{plugin:e.id,revision:v.revision},"이 버전으로 되돌렸습니다.");
            return row({title:(v.version || "번호 없는 버전") + (current ? note : ""),detail:timeText(v.at) + " · 식별값 " + v.revision.slice(0,8),stacked:true,actions:[
                v.ran && !current && button("되돌리기",restore,{busy:off,data:{acts:"restore/" + v.revision}}),
                v.ran && button("파일로 저장",() => pack(e,v),{kind:"quiet",busy:busy.has(e.id + "/pack/" + v.revision),data:{acts:"pack/" + v.revision,key:"plugin/pack/" + e.id + "/" + v.revision}}),
            ]});
        }));
    }
    async function remove({id,name,inUse}: Plugin) {
        const key = id + "/remove";
        if (busy.has(key) || busy.has(id)) return;
        busy.add(key);
        draw(false,id);
        let sure = false;
        try {
            const used = inUse ? "실행 중인 작업 " + inUse + "개가 이 플러그인을 사용하고 있습니다. " : "";
            const text = used + "설정, 저장된 버전과 이 플러그인이 CCC 안에 저장한 모든 데이터를 지웁니다. 연결한 폴더의 파일은 그대로 둡니다.";
            sure = await app.confirm({title:name + " 제거",text,action:"제거",danger:true,signal:ending.signal});
        } finally {
            busy.delete(key);
            if (!sure && !disposed) draw(false,id);
        }
        if (sure && !disposed && !await act(id,"pluginRemove",{plugin:id},"제거했습니다.")) draw(false,id);
    }
    function actions(e: Plugin, off: boolean, reading: boolean) {
        const {id,state,source} = e, git = source.type === "git", running = state === "running";
        const found = ({plugins}: List) => plugins.find(x => x.id === id)?.waiting
            ? "새 버전이 있습니다. 바뀐 내용을 확인한 뒤 적용하세요." : "새 버전이 없습니다.";
        const reload = () => act(id + "/reload","pluginReload",{plugin:id},git ? found : undefined);
        const canStart = !!e.active || state === "disabled" || (state === "failed" && e.versions.some(v => v.approved));
        const removing = button("제거",() => remove(e),{kind:"quiet",busy:off || busy.has(id + "/remove"),data:{acts:"remove",key:"plugin/remove/" + id}});
        removing.classList.add("plugin-away");
        return h("div",{class:"ui-actions"},
            source.type !== "file" && state !== "disabled" && button(git ? "업데이트 확인" : "다시 불러오기",reload,{busy:off || reading,data:{acts:"reload"}}),
            canStart && button(running ? "끄기" : "켜기",() => act(id,"pluginEnable",{plugin:id,enabled:!running}),{busy:off,data:{acts:"switch"}}),
            removing);
    }
    const pluginTitle = (need: string) => list!.plugins.find(p => p.id === need)?.name ?? list!.shipped.find(s => s.id === need)?.title ?? need;
    function card(e: Plugin) {
        const {id,state,waiting} = e, off = busy.has(id), reading = busy.has(id + "/reload");
        const [stateText,tone] = state === "failed" && !e.problem ? ["사용 안 함","off"] as const : states[state];
        const current = e.versions.find(v => v.revision === e.active);
        const offers = current ? gainsText(current) : "", first = isNew(e);
        const live = new Set(list!.projects.map(p => p.id)), picked = wanted.get(id);
        const projects: Projects = first
            ? picked === "all" ? "all" : picked ? picked.filter(p => live.has(p)) : scope.project && live.has(scope.project) ? [scope.project] : []
            : e.projects;
        const choose = (next: Projects) => { wanted.set(id,next); cards.delete(id); draw(false,id); };
        const stays = e.source.type === "folder" && !e.follow && state !== "disabled";
        const returned = !e.problem || e.problem.revision === e.active || e.problem.revision === undefined;
        const exact = waiting && {plugin:id,revision:waiting.revision};
        return h("article",{class:"plugin-card",data:{id}},
            h("header",{class:"plugin-head"},h("h3",{},e.name),current && h("span",{class:"ui-quiet"},current.version),h("span",{class:"plugin-states"},
                reading && badge("확인 중"),waiting && state === "running" && badge("업데이트 있음","wait"),badge(stateText,tone))),
            e.description && h("p",{},e.description),
            h("p",{class:"ui-quiet"},sourceText(e)),
            review(e,off,{
                projects,choice:first ? projectChoice(list!.projects,projects,off,choose) : undefined,
                pluginTitle,
                approve:() => {
                    const liveNow = new Set(list!.projects.map(p => p.id));
                    const chosenNow: Projects = first
                        ? projects === "all" ? "all" : projects.filter(p => liveNow.has(p))
                        : projects;
                    if (first && isPerProject(waiting!) && chosenNow !== "all" && !chosenNow.length) {
                        wanted.set(id,[]);
                        cards.delete(id);
                        draw(false,id);
                        return;
                    }
                    return act(id,"pluginApprove",{...exact,permissions:waiting!.permissions,...(first ? {projects:chosenNow} : {})},
                        waiting!.from === undefined ? "플러그인을 켰습니다." : "업데이트를 적용했습니다.");
                },
                decline:() => act(id,"pluginDecline",exact!),
            }),
            problem(e),
            stays && h("p",{class:"ui-quiet"},(returned ? "되돌린 버전을 사용 중입니다. " : "") + "폴더가 바뀌어도 다시 불러오기를 누를 때까지 그대로 둡니다."),
            e.omitted.length > 0 && h("p",{class:"ui-quiet"},"개인 파일이라 사본에서 제외: " + e.omitted.join(", ") + ". 비밀 값은 비밀 설정으로 저장하세요."),
            !waiting && e.doubtful.length > 0 && h("p",{class:"ui-quiet"},"비밀 값이 없는지 확인할 파일: " + e.doubtful.join(", ")),
            offers && h("p",{class:"ui-quiet"},offers),
            state === "running" && hasAutomation() && !!current?.automations.length && button("준비된 자동화 보기",() => app.open("automation",{create:true}),{kind:"quiet"}),
            current && isPerProject(current) && !first && usedIn(e,off),
            e.settings.length > 0 && settings(id,e.settings),
            actions(e,off,reading),
            versionList(e,off),
            e.output && details("출력",[h("pre",{class:"plugin-output",tabIndex:0},e.output)]));
    }
    function usedIn({id,projects}: Plugin, off: boolean) {
        // One that is archived or gone stands in no list here.
        const shown = projects === "all" ? 0 : list!.projects.filter(p => projects.includes(p.id)).length;
        const text = projects === "all" ? "모든 프로젝트에서 사용" : shown ? "프로젝트 " + shown + "개에서 사용" : "사용하는 프로젝트 없음";
        const save = (next: Projects) => act(id,"pluginProjects",{plugin:id,projects:next});
        const part = details(text,[projectChoice(list!.projects,projects,off,save),h("p",{class:"ui-quiet"},"바꾸면 새로 여는 세션부터 적용됩니다.")]);
        part.dataset.part = "projects";
        return part;
    }
    const builtinCard = ({id,version,settings:items}: List["builtin"][number]) => h("article",{class:"plugin-card",data:{id}},
        h("header",{class:"plugin-head"},h("h3",{},builtinNames[id] ?? id),h("span",{class:"ui-quiet"},version),h("span",{class:"plugin-states"},badge("기본 기능"))),settings(id,items));

    /** A part that opens. Its label can change with what is in it. */
    const partName = (part: HTMLElement) => part.dataset.part ?? (part.parentElement?.className ?? "") + (part.querySelector("summary")?.textContent ?? "").replace(/\d+/g,"");
    /** By its name, or a button by what it acts on. The label only names a button that is the only one of its kind. */
    const focusName = (element: HTMLElement) => (element as HTMLInputElement).name || element.dataset.acts || (element.matches("summary") ? partName(element.parentElement!) : element.textContent);
    /** What the user opened and where they type survives a new card. */
    function takeOver(old: HTMLElement, fresh: HTMLElement, focus?: HTMLElement) {
        const opened = (element: HTMLElement) => [...element.querySelectorAll("details")].map(d => [partName(d),d] as const);
        const before = new Map(opened(old).map(([name,d]) => [name,d.open]));
        for (const [name,d] of opened(fresh)) d.open = before.get(name) ?? d.open;
        // Long lists scroll by themselves, and only once they stand in the page.
        const longKey = (e: HTMLElement) => {
            const part = e.closest("details");
            return e.className + (part ? partName(part) : "");
        };
        const isScrollBox = (e: HTMLElement) => e.classList.contains("plugin-output") || e.classList.contains("plugin-files");
        const long = (element: HTMLElement) => [...element.querySelectorAll<HTMLElement>(".plugin-projects,.plugin-files,.plugin-output")].map(e => [longKey(e),e] as const);
        const places = new Map(long(old).map(([name,e]) => [name,e.scrollTop]));
        const scroll = () => { for (const [name,e] of long(fresh)) e.scrollTop = places.get(name) ?? 0; };
        if (!focus) return scroll;
        let selection: {start: number; end: number; direction: "forward" | "backward" | "none"} | undefined;
        if (focus instanceof HTMLInputElement && ["text","password"].includes(focus.type)) try {
            const {selectionStart: start,selectionEnd: end,selectionDirection: direction} = focus;
            if (typeof start === "number" && typeof end === "number") selection = {start,end,direction:direction ?? "none"};
        } catch { /* non-selectable input type */ }
        const scrollBoxKey = isScrollBox(focus) ? longKey(focus) : undefined;
        const name = scrollBoxKey === undefined ? focusName(focus) : undefined;
        return () => {
            scroll();
            const same = scrollBoxKey !== undefined
                ? long(fresh).filter(([k,e]) => isScrollBox(e) && k === scrollBoxKey).map(([,e]) => e)
                : [...fresh.querySelectorAll<HTMLElement>("input,select,button,summary")].filter(element => focusName(element) === name);
            // Enter on another button with the same label would act on something the user did not choose.
            const again = same.length === 1 ? same[0] : undefined;
            if (again) again.focus({preventScroll:true}); else restFocus(fresh.querySelector("h3")!);
            if (selection && again instanceof HTMLInputElement) try {
                const limit = again.value.length;
                again.setSelectionRange(Math.min(selection.start,limit),Math.min(selection.end,limit),selection.direction);
            } catch { /* non-selectable input type */ }
        };
    }
    /** Unchanged cards stay in place, so focus and an open composition survive an update. */
    function draw(late = false, target?: string) {
        if (!list || disposed) return;
        if (blocked()) {
            if (target !== undefined) { if (later !== "now") laterTargets.add(target); later ||= "late"; }
            else { later = later === "now" || !late ? "now" : "late"; if (later === "now") laterTargets.clear(); }
            return;
        }
        const wasNow = later === "now";
        later = false;
        const targets = new Set(laterTargets);
        laterTargets.clear();
        if (target !== undefined && !wasNow) targets.add(target);
        const {builtin,plugins} = list, nodes: Node[] = [];
        const after: (() => void)[] = [];
        const add = (id: string, state: unknown, make: () => HTMLElement) => {
            const key = JSON.stringify([state,[...busy].filter(k => k === id || k.startsWith(id + "/")).sort()]), old = cards.get(id);
            const shown = old?.element ?? cardList.querySelector<HTMLElement>(`:scope>[data-id="${CSS.escape(id)}"]`);
            if (old?.key !== key) {
                if (shown && !targets.has(id) && cardWorking(shown,!wasNow && (late || targets.size > 0))) {
                    later = later === "now" || (!late && targets.size === 0) ? "now" : "late";
                    nodes.push(shown);
                    return;
                }
                const active = document.activeElement;
                const focused = shown && active instanceof HTMLElement && shown.contains(active) ? active : undefined;
                const element = make();
                if (shown) after.push(takeOver(shown,element,focused));
                cards.set(id,{key,element});
            }
            nodes.push(cards.get(id)!.element);
        };
        for (const e of plugins) add(e.id,[e,list.projects,isNew(e) && !wanted.has(e.id) ? scope.project : undefined,e.waiting?.needs.map(n => pluginTitle(n.plugin))],() => card(e));
        for (const b of builtin) if (b.settings.length) add(b.id,b,() => builtinCard(b));
        const ids = new Set([...plugins,...builtin].map(({id}) => id));
        for (const id of cards.keys()) if (!ids.has(id)) cards.delete(id);
        if (!plugins.length) nodes.unshift(empty((hasAutomation() ? "스킬, 도구, 화면, 자동화 단계를" : "스킬, 도구, 화면을") + " 플러그인으로 더할 수 있습니다.",{title:"추가한 플러그인이 없습니다."}));
        // First out, then in: otherwise a card that stays would be moved, and lose the focus.
        for (const child of [...cardList.childNodes]) if (!nodes.includes(child)) {
            // A new card for the same plugin takes the focus back below.
            if (child.contains(document.activeElement)) restFocus(cardList);
            child.remove();
        }
        for (const [i,element] of nodes.entries()) if (cardList.childNodes[i] !== element) cardList.insertBefore(element,cardList.childNodes[i] ?? null);
        for (const restore of after) restore();
    }
    return {
        setVisible(next) {
            if (next === visible || disposed) return;
            visible = next;
            stopEvents?.();
            stopEvents = undefined;
            if (!visible) return;
            stopEvents = app.onEvents(["plugin.changed"],() => void refresh(true));
            if (list) draw(true);
            void refresh();
        },
        setScope(next) {
            if (next.project === scope.project) { scope = next; return; }
            scope = next;
            if (visible && list && !disposed) draw(true);
        },
        dirty:() => drafts.written(),
        dispose() {
            disposed = true;
            ending.abort();
            stopEvents?.();
            laterTargets.clear();
            keptNumbers.clear();
            drafts.end();
            root.replaceChildren();
        },
    };
};
