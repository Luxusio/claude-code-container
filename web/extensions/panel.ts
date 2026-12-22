import type { App, Panel, PanelModule } from "../app/contract";
import { style } from "./style";

interface Version { revision: string; version: string; at: number; approved: boolean; ran: boolean; permissions: string[]; added: string[]; capabilities: string[]; commit?: string }
/** `doubtful`: the name may stand for a secret value. */
interface FileChange { path: string; change: "added" | "changed" | "removed"; doubtful: boolean }
/** `from` is the version that the files are compared with. Without `files` nothing could be compared. */
interface Waiting extends Version { from?: string; files?: FileChange[] }
interface Package { revision: string; version: string; files: {path: string; size: number; doubtful: boolean}[]; omitted: string[] }
interface Setting { key: string; title: string; type: "text" | "number" | "boolean" | "choice" | "secret"; choices?: string[]; description?: string; value?: string | number | boolean; saved?: boolean }
interface Contribution { kind: string; id: string; title: string }
interface Extension {
    id: string; name: string; description: string; follow: boolean; active?: string; state: "running" | "disabled" | "review" | "failed";
    source: {type: "folder"; path: string} | {type: "git"; url: string; ref?: string; commit: string} | {type: "file"; name: string};
    waiting?: Waiting; versions: Version[]; problem?: {code: string; message: string; at: number; revision?: string; output?: string};
    settings: Setting[]; contributions: Contribution[]; output: string; inUse: number;
    /** Private files of the source that are not in the copy. */
    omitted: string[];
    /** Files in the copy whose names may stand for secret values. */
    doubtful: string[];
}
interface List { kit?: string; builtin: {id: string; version: string; contributions: Contribution[]; settings: Setting[]}[]; extensions: Extension[] }

const permissionText: Record<string,string> = {
    "project.read":"프로젝트 이름과 연결된 폴더 목록 보기", "session.read":"세션 목록과 상태 보기", "session.events":"세션 시작과 종료 알림 받기",
    "session.start":"세션을 시작하고 첫 지시문 보내기", "session.provide":"새 세션에서 실행할 명령 정하기", "git.read":"브랜치와 변경 여부 보기",
    "notice.write":"Inbox에 알림 남기기", "automation.start":"자동화 실행하기",
};
const kindText: Record<string,string> = {
    settings:"설정", widgets:"대시보드 위젯", panels:"화면", steps:"자동화 단계", triggers:"자동화 시작 조건", issueTrackers:"이슈 연동", repositoryProviders:"원격 저장소 연동",
    sessionListeners:"세션 이벤트", queries:"조회", gitActions:"Git 작업", runtimes:"세션 도구", environments:"실행 환경",
};
const stateText = {running:"사용 중",disabled:"꺼짐",review:"확인 필요",failed:"실행 안 됨"};
const changeText = {added:"추가",changed:"변경",removed:"삭제"};
type Child = Node | string | undefined | false;
function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: object = {}, ...children: Child[]) {
    const element = Object.assign(document.createElement(tag),props);
    element.append(...children.filter((c): c is Node | string => !!c));
    return element;
}
const time = (at: number) => new Date(at).toLocaleString("ko-KR",{dateStyle:"short",timeStyle:"short"});
const sourceText = ({source}: Extension) => source.type === "folder" ? source.path : source.type === "git" ? source.url + (source.ref ? " · " + source.ref : "") + " · " + source.commit.slice(0,8) : source.name;

export const mount: PanelModule["mount"] = (root,app: App): Panel => {
    let list: List | undefined, visible = false, disposed = false, stopEvents: (() => void) | undefined, sequence = 0;
    const busy = new Set<string>();
    /** Typed but not saved, by `<extension>/<key>`. Kept while the list is drawn again. */
    const drafts = new Map<string,string | boolean>();
    /** What each draft was typed for. */
    const meant = new Map<string,string>();
    /** Packages whose content is shown before they are saved, by extension. */
    const packages = new Map<string,Package>();
    const cards = h("div"), adding = h("div",{className:"ext-add"}), kit = h("small");

    /** By `<extension>/<key>`: where the extension comes from and the kind of value. A draft for something else is dropped. */
    function meanings({builtin,extensions}: List) {
        const from = ({source}: Extension) => source.type + (source.type === "folder" ? source.path : source.type === "git" ? source.url : "");
        const all = [...builtin.map(b => ({...b,from:""})),...extensions.map(e => ({...e,from:from(e)}))];
        return new Map(all.flatMap(e => e.settings.map(s => [e.id + "/" + s.key,s.type + " " + e.from] as const)));
    }
    function accept(next: List) {
        list = next;
        const known = meanings(next);
        for (const name of drafts.keys()) if (meant.get(name) !== known.get(name)) drafts.delete(name);
        for (const [id,{revision}] of packages) {
            const exists = next.extensions.find(e => e.id === id)?.versions.some(v => v.revision === revision);
            if (!exists) packages.delete(id);
        }
        kit.textContent = next.kit ? "직접 만들려면 이 폴더의 README.md를 보세요. 예제, 타입과 검사 도구가 함께 있습니다: " + next.kit : "";
    }
    root.replaceChildren(h("section",{className:"ext"},h("style",{},style),
        h("p",{className:"ext-note"},"Extension 코드는 별도 프로세스에서 실행됩니다. 오류가 나도 CCC는 계속 동작하지만, 코드는 이 컴퓨터에서 내 계정으로 할 수 있는 일을 모두 할 수 있습니다. 파일 접근은 제한되지 않으니 믿을 수 있는 코드만 연결하세요."),
        adding,cards));

    /** Every write answers with the new list. */
    async function act(key: string, action: string, params: object, done?: string | ((next: List) => string)) {
        if (busy.has(key)) return false;
        busy.add(key);
        draw();
        const mine = ++sequence;
        try {
            const next = await app.request<List>(action,params);
            if (disposed) return true;
            if (mine === sequence) accept(next);
            if (done) app.say(typeof done === "string" ? done : done(next));
            return true;
        } catch (error) {
            // Turning off, returning or removing ends a check for updates. The user did that.
            if (!disposed && (error as {code?: string}).code !== "cancelled") app.say((error as Error).message,"error");
            return false;
        } finally {
            busy.delete(key);
            if (!disposed) { draw(); void refresh(); }
        }
    }
    async function refresh() {
        const mine = ++sequence;
        try {
            const next = await app.request<List>("extensionList");
            if (disposed || mine !== sequence) return;
            accept(next);
            draw();
        } catch (error) { if (!disposed && !list) cards.replaceChildren(h("p",{},(error as Error).message),h("button",{onclick:() => void refresh()},"다시 시도")); }
    }

    function drawAdding() {
        const path = h("input",{placeholder:"/Users/me/my-extension",ariaLabel:"폴더 경로",name:"path",spellcheck:false});
        const url = h("input",{placeholder:"https://git.example.com/team/extension.git",ariaLabel:"저장소 주소",name:"url",spellcheck:false});
        const ref = h("input",{placeholder:"브랜치 또는 태그 (선택)",ariaLabel:"브랜치 또는 태그",name:"ref",spellcheck:false});
        const file = h("input",{type:"file",accept:".cccext",ariaLabel:"패키지 파일",name:"file"});
        const form = (title: string, note: string, submit: (event: SubmitEvent) => Promise<void>, ...fields: Node[]) => {
            const button = h("button",{type:"submit"},"추가");
            return h("form",{onsubmit(event: SubmitEvent) { event.preventDefault(); button.disabled = true; void submit(event).finally(() => { button.disabled = false; }); }},
                h("b",{},title),h("small",{},note),h("div",{className:"ext-row"},...fields,button));
        };
        adding.replaceChildren(h("details",{},h("summary",{},"Extension 추가"),
            form("폴더 연결","개발 중인 폴더를 연결합니다. 파일을 저장하면 새 버전을 불러옵니다.",async () => { if (await act("+folder","extensionConnect",{path:path.value.trim()})) path.value = ""; },path),
            form("Git 저장소","이 컴퓨터의 Git 로그인으로 파일만 내려받습니다. 저장소의 스크립트는 실행하지 않습니다.",async () => {
                if (await act("+git","extensionInstallGit",{url:url.value.trim(),...(ref.value.trim() ? {ref:ref.value.trim()} : {}),requestId:crypto.randomUUID()})) url.value = ref.value = "";
            },url,ref),
            form("패키지 파일","다른 CCC에서 저장한 .cccext 파일을 설치합니다. 해시로 손상을 확인하지만 만든 사람까지 확인하지는 않습니다.",async () => {
                const chosen = file.files?.[0];
                if (!chosen) return app.say("패키지 파일을 선택하세요.","error");
                if (chosen.size > 12 * 1024 * 1024) return app.say("패키지 파일은 12MB까지 설치할 수 있습니다.","error");
                const text = await chosen.text(), upload = crypto.randomUUID();
                try { for (let index = 0; index * 90000 < text.length; index++) await app.request("extensionUpload",{upload,index,data:text.slice(index * 90000,(index + 1) * 90000)}); }
                catch (error) { return app.say((error as Error).message,"error"); }
                if (await act("+file","extensionInstallFile",{upload,name:chosen.name})) file.value = "";
            },file),kit));
    }
    const paths = (files: Child[][]) => h("ul",{className:"ext-files"},...files.map(line => h("li",{},...line)));
    /** First in a long list, so that nobody overlooks them. */
    const doubtfulFirst = <T extends {doubtful: boolean}>(files: readonly T[]) => [...files].sort((a,b) => Number(b.doubtful) - Number(a.doubtful));
    const doubt = (file: {doubtful: boolean}) => file.doubtful && h("em",{}," 비밀 값이 없는지 확인하세요");
    /** Everything the user agrees to. Nothing of this version has run yet. */
    function review({id,active,versions}: Extension, version: Waiting) {
        const running = versions.find(v => v.revision === active)?.version, {files,from} = version;
        const names = files && doubtfulFirst(files).map(f => from === undefined ? [f.path,doubt(f)]
            : [h("em",{},changeText[f.change])," " + f.path,f.change !== "removed" && doubt(f)]);
        const permission = (name: string) => h("li",{},permissionText[name] ?? name,active && version.added.includes(name) && h("em",{}," 새로 추가"));
        return h("div",{className:"ext-review"},
            h("b",{},"버전 " + version.version + "을 실행하기 전에 확인하세요"),
            running !== undefined && h("small",{},"지금은 버전 " + running + "을 실행합니다."),
            version.commit && h("small",{},"커밋 " + version.commit),
            h("small",{},"추가하는 기능: " + (version.capabilities.map(k => kindText[k] ?? k).join(", ") || "없음")),
            version.permissions.length ? h("ul",{},...version.permissions.map(permission)) : h("small",{},"CCC에 요청하는 권한이 없습니다."),
            h("small",{},"식별값 " + version.revision.slice(0,12)),
            names ? h("details",{className:"ext-changes",id:"files-" + version.revision,open:from !== undefined || files!.some(f => f.doubtful)},
                h("summary",{},from === undefined ? "포함된 파일 " + names.length + "개" : "버전 " + from + "에서 바뀐 파일 " + names.length + "개"),paths(names))
                : h("small",{},"저장된 사본이 손상되어 파일을 비교하지 못했습니다."),
            h("div",{className:"ext-row"},
                h("button",{className:"ext-main",disabled:busy.has(id),onclick:() => void act(id,"extensionApprove",{extension:id,revision:version.revision,permissions:version.permissions},"새 버전을 적용했습니다.")},"확인하고 실행"),
                h("button",{disabled:busy.has(id),onclick:() => void act(id,"extensionDecline",{extension:id,revision:version.revision})},"적용하지 않기")));
    }
    function keepDraft(name: string, value: string | boolean) {
        drafts.set(name,value);
        meant.set(name,meanings(list!).get(name)!);
    }
    function settings(id: string, items: Setting[]) {
        const key = (s: Setting) => id + "/" + s.key;
        const changed = items.filter(s => drafts.has(key(s)));
        const field = (s: Setting) => {
            const name = key(s), draft = drafts.get(name), value = draft ?? (s.type === "secret" ? "" : s.value);
            const common = {name,disabled:busy.has(id)};
            const keep = (next: string | boolean, original: unknown) => {
                if (next === original) drafts.delete(name); else keepDraft(name,next);
                save.disabled = !items.some(i => drafts.has(key(i)));
            };
            const input = s.type === "boolean" ? h("input",{...common,type:"checkbox",checked:!!value,onchange(e: Event) { keep((e.target as HTMLInputElement).checked,!!s.value); }})
                : s.type === "choice" ? h("select",{...common,onchange(e: Event) { keep((e.target as HTMLSelectElement).value,s.value ?? ""); }},...((s.choices ?? []).includes(value as string) ? [] : [h("option",{value:""},"선택")]),...(s.choices ?? []).map(c => h("option",{value:c,selected:c === value},c)))
                : h("input",{...common,type:s.type === "secret" ? "password" : s.type === "number" ? "number" : "text",value:String(value ?? ""),autocomplete:s.type === "secret" ? "new-password" : "off",
                    placeholder:s.type === "secret" && s.saved ? "저장됨. 바꾸려면 새 값을 입력하세요" : "",oninput(e: Event) { keep((e.target as HTMLInputElement).value,s.type === "secret" ? "" : String(s.value ?? "")); }});
            if (input instanceof HTMLInputElement && s.type === "number") input.step = "any";
            return h("label",{},h("span",{},s.title),h("span",{className:"ext-row"},input,
                s.type === "secret" && s.saved && h("button",{type:"button",disabled:busy.has(id),onclick:() => { drafts.delete(name); void act(id,"extensionSettings",{extension:id,values:{},secrets:{[s.key]:null}},"지웠습니다."); }},"지우기")),
                s.description && h("small",{},s.description));
        };
        const save = h("button",{type:"submit",disabled:!changed.length || busy.has(id)},"설정 저장");
        return h("form",{className:"ext-settings",onsubmit(event: SubmitEvent) {
            event.preventDefault();
            const values: Record<string,unknown> = {}, secrets: Record<string,string> = {};
            for (const s of items) {
                const draft = drafts.get(key(s));
                if (draft === undefined) continue;
                if (s.type === "secret") secrets[s.key] = draft as string;
                else if (s.type === "number") { if (draft === "") return app.say(s.title + " 값을 입력하세요.","error"); values[s.key] = Number(draft); }
                else values[s.key] = draft;
            }
            void act(id,"extensionSettings",{extension:id,values,secrets},"설정을 저장했습니다.").then(ok => { if (ok) { for (const s of items) drafts.delete(key(s)); if (!disposed) draw(); } });
        }},...items.map(field),save);
    }
    /** A package is made for others, so its files are listed first. */
    async function pack({id}: Extension, {revision,version}: Version) {
        try {
            const content = await app.request<Pick<Package,"files" | "omitted">>("extensionFiles",{extension:id,revision});
            if (disposed) return;
            packages.set(id,{revision,version,...content});
            draw();
        } catch (error) { app.say((error as Error).message,"error"); }
    }
    function packing(id: string, {revision,version,files,omitted}: Package) {
        const close = () => {
            packages.delete(id);
            draw();
        };
        return h("div",{className:"ext-package"},h("b",{},"버전 " + version + " 파일에 들어가는 내용"),
            h("small",{},"받는 사람은 아래 파일의 내용을 모두 볼 수 있습니다. 비밀 값이 없는지 확인하세요. CCC에 저장한 설정은 들어가지 않습니다."),
            paths(doubtfulFirst(files).map(f => [f.path + " · " + f.size.toLocaleString("ko-KR") + "바이트",doubt(f)])),
            omitted.length > 0 && h("small",{},"개인 파일이라 제외: " + omitted.join(", ")),
            h("div",{className:"ext-row"},h("button",{className:"ext-main",onclick:() => {
                close();
                void save(id,revision);
            }},"이 내용으로 저장"),h("button",{onclick:close},"취소")));
    }
    async function save(extension: string, revision: string) {
        try {
            const {name,content} = await app.request<{name: string; content: string}>("extensionExport",{extension,revision});
            const url = URL.createObjectURL(new Blob([content],{type:"application/octet-stream"}));
            h("a",{href:url,download:name}).click();
            setTimeout(() => URL.revokeObjectURL(url),10000);
        } catch (error) { app.say((error as Error).message,"error"); }
    }
    function card(e: Extension) {
        const {id} = e, off = busy.has(id), reload = id + "/reload", reading = busy.has(reload), current = e.versions.find(v => v.revision === e.active), 
            // Without a revision the source itself could not be read. After a return that says nothing about the chosen version.
            refused = e.problem && e.problem.revision !== e.active && (e.follow || e.problem.revision !== undefined);
        const offers = e.contributions.filter(c => !["settings","queries"].includes(c.kind));
        const checked = ({extensions}: List) => extensions.find(x => x.id === id)?.waiting ? "새 버전이 있습니다. 바뀐 내용을 확인한 뒤 실행하세요." : "새 버전이 없습니다.";
        const versions = e.versions.map(v => h("li",{},h("span",{},v.version + " · " + time(v.at) + " · " + v.revision.slice(0,8)),
            v.revision === e.active ? h("em",{},"사용 중") : v.ran && h("button",{disabled:off,onclick:() => void act(id,"extensionRestore",{extension:id,revision:v.revision},"이 버전으로 되돌렸습니다.")},"되돌리기"),
            v.ran && h("button",{disabled:off,onclick:() => void pack(e,v)},"파일로 저장")));
        const remove = async () => {
            const used = e.inUse ? "실행 중인 작업 " + e.inUse + "개가 이 Extension을 사용하고 있습니다. " : "";
            if (await app.confirm({title:e.name + " 제거",text:used + "설정, 저장된 버전과 이 Extension이 CCC 안에 저장한 데이터를 지웁니다. 연결한 폴더의 파일은 그대로 둡니다.",action:"제거",danger:true})) void act(id,"extensionRemove",{extension:id},"제거했습니다.");
        };
        return h("article",{},
            h("header",{},h("b",{},e.name),current && h("span",{},current.version),h("span",{className:"ext-state ext-" + e.state},off ? "처리 중…" : reading ? "확인 중…" : stateText[e.state])),
            e.description && h("p",{},e.description),
            h("small",{title:sourceText(e)},sourceText(e)),
            e.source.type === "folder" && !e.follow && e.state !== "disabled" && h("p",{className:"ext-note"},(refused ? "" : "되돌린 버전을 사용 중입니다. ") + "폴더가 바뀌어도 다시 불러오기를 누를 때까지 그대로 둡니다."),
            e.waiting && review(e,e.waiting),
            e.problem && h("div",{className:"ext-problem",role:"alert"},h("b",{},e.state === "running" ? (refused ? (e.follow ? "새 버전을 불러오지 못해 이전 버전을 계속 사용합니다" : "고른 버전을 불러오지 못해 지금 버전을 계속 사용합니다") : "문제가 있었습니다") : "실행하지 못했습니다"),h("span",{},e.problem.message),h("small",{},time(e.problem.at)),
                e.problem.output && h("details",{className:"ext-failed-output"},h("summary",{},"실패한 버전의 출력"),h("pre",{},e.problem.output))),
            e.omitted.length > 0 && h("small",{},"개인 파일이라 사본에서 제외: " + e.omitted.join(", ") + ". 비밀 값은 비밀 설정으로 저장하세요."),
            !e.waiting && e.doubtful.length > 0 && h("small",{},"사본에 비밀 값이 없는지 확인할 파일: " + e.doubtful.join(", ")),
            offers.length ? h("small",{},"제공 기능: " + offers.map(c => (kindText[c.kind] ?? c.kind) + " " + c.title).join(", ")) : undefined,
            e.settings.length ? settings(id,e.settings) : undefined,
            h("div",{className:"ext-row"},
                e.source.type !== "file" && e.state !== "disabled" && h("button",{disabled:off || reading,onclick:() => void act(reload,"extensionReload",{extension:id},e.source.type === "git" ? checked : undefined)},e.source.type === "git" ? "업데이트 확인" : "다시 불러오기"),
                (e.active || e.state === "disabled" || (e.state === "failed" && e.versions.some(v => v.approved))) && h("button",{disabled:off,onclick:() => void act(id,"extensionEnable",{extension:id,enabled:e.state !== "running"})},e.state === "running" ? "끄기" : "켜기"),
                h("button",{disabled:off,onclick:() => void remove()},"제거")),
            h("details",{className:"ext-history"},h("summary",{},"버전 " + e.versions.length + "개"),h("ul",{className:"ext-versions"},...versions)),
            packages.has(id) && packing(id,packages.get(id)!),
            e.output && h("details",{className:"ext-output"},h("summary",{},"출력"),h("pre",{},e.output)));
    }
    function draw() {
        if (!list || disposed) return;
        const focus = document.activeElement as HTMLInputElement | null, name = focus && cards.contains(focus) ? focus.name : "";
        let place: number | null = null;
        try { place = focus?.selectionStart ?? null; } catch { /* not a text field */ }
        const before = new Map([...cards.querySelectorAll("details")].map(d => [d.dataset.key,d.open]));
        const nodes = [...list.extensions.map(e => ({key:e.id,node:card(e)})),...list.builtin.filter(b => b.settings.length).map(b => ({key:b.id,node:h("article",{},h("header",{},h("b",{},b.id),h("span",{},b.version),h("span",{className:"ext-state"},"기본 기능")),settings(b.id,b.settings))}))];
        for (const {key,node} of nodes) for (const d of node.querySelectorAll("details")) {
            d.dataset.key = key + " " + d.className + d.id;
            d.open = before.get(d.dataset.key) ?? d.open;
        }
        cards.replaceChildren(...(list.extensions.length ? [] : [h("p",{className:"ext-note"},"연결된 Extension이 없습니다.")]),...nodes.map(n => n.node));
        const again = name ? [...cards.querySelectorAll<HTMLInputElement>("input,select")].find(i => i.name === name) : undefined;
        again?.focus();
        if (again && place !== null) try { again.setSelectionRange(place,place); } catch { /* not a text field */ }
    }
    drawAdding();
    return {
        setVisible(next) {
            if (next === visible || disposed) return;
            visible = next;
            stopEvents?.();
            stopEvents = undefined;
            if (!visible) return;
            stopEvents = app.onEvents(["extension.changed"],() => void refresh());
            void refresh();
        },
        dirty:() => drafts.size > 0,
        dispose() { disposed = true; stopEvents?.(); drafts.clear(); root.replaceChildren(); },
    };
};
