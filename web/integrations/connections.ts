import { RequestError } from "../app/contract";
import { explain, explainLine } from "../app/errors";
import { badge, button, closeSelect, field, h, input, lateDrawing, restFocus, select, toggle, type Field, type Select, type Tone } from "../ui";
import { isAdded, kindName, kindNames, withValue, type AddedKind, type BuiltinKind, type Connection, type Kind, type Setting, type State } from "./model";
import { controlOf, drawAround, keyed, resting } from "./focus";
import type { Host, View } from "./panel";

type Value = string | number | boolean;
interface Draft {
    id?: string;
    kind: Kind;
    name: string;
    baseUrl: string;
    email: string;
    settings: Record<string,Value>;
    /** Names of the secrets that are stored already. */
    saved: string[];
    /** Whether a built-in token is stored already. */
    hasToken: boolean;
    secret: string;
    secrets: Record<string,string>;
}
const examples: Record<BuiltinKind,string> = {"jira-cloud":"https://회사.atlassian.net",
    "jira-server":"https://jira.example.com",github:"https://github.com",gitlab:"https://gitlab.example.com"};
const tokens: Record<BuiltinKind,string> = {"jira-cloud":"Atlassian 계정의 API 토큰","jira-server":"개인용 액세스 토큰",
    "github":"이슈·저장소를 읽고 PR을 만들 수 있는 토큰","gitlab":"api 권한이 있는 액세스 토큰"};
const turnedOff = "이 연결의 플러그인이 꺼져 있습니다. 설정의 플러그인에서 켜세요.", change = "바꿀 때만 입력";
const fresh = (): Draft => ({kind:"jira-cloud",name:"Jira",baseUrl:"",email:"",settings:{},saved:[],hasToken:false,secret:"",secrets:{}});

export function connectionsView(host: Host): View {
    const list = resting("list",h("div")), form = resting("form",h("div")), problem = h("div",{class:"ig-problem"});
    const saving = new WeakSet<Draft>();
    let draft: Draft | undefined, touched = false, kinds: AddedKind[] = [], serviceControl: Select | undefined;
    /** By the names that the server uses for what it refuses. */
    const fields = new Map<string,Field>(), fieldErrors = new Map<string,string>(), badNumbers = new Set<string>(), keptNumbers = new Map<string,HTMLInputElement>();
    let keptDraft: Draft | undefined, keptKind: Kind | undefined;
    function setFieldError(name: string, text?: string) {
        if (text) fieldErrors.set(name,text); else fieldErrors.delete(name);
        fields.get(name)?.error(text);
    }
    function known(name: string, made: Field) {
        fields.set(name,made);
        const prev = fieldErrors.get(name);
        if (prev) made.error(prev);
        made.root.addEventListener("input",() => { fieldErrors.delete(name); made.error(); });
        made.root.addEventListener("change",() => { fieldErrors.delete(name); made.error(); });
        return made.root;
    }
    const named = ({name}: {name: string}) => "‘" + name + "’ 연결";
    const suggested = (kind: Kind) => kind.startsWith("jira-") ? "Jira" : kindName(kind,kinds);
    /** Looks whether the service takes what was stored, by connection. */
    const checks = new Map<string,() => unknown>();
    /** Tells the button of one draft from that of the next. */
    let forms = 0;
    /** `to`: the field that the user has to fill in. */
    function edit(next: Draft | undefined, to = "service") {
        const before = draft, isInside = form.contains(document.activeElement);
        forms++;
        draft = next;
        touched = false;
        problem.replaceChildren();
        drawForm();
        if (next) (controlOf(form,to) ?? controlOf(form,"name"))?.focus();
        else if (isInside) restFocus(before?.id && controlOf(list,"connection:" + before.id) || list);
    }
    /** What the plugin asks for. An empty field means its default. */
    function asked({settings,secrets,saved}: Draft, {key,title,type,choices = [],default:initial,description}: Setting, primarySecret = false) {
        const value = settings[key], usual = initial === undefined ? "" : "기본값: " + initial, hint = description;
        function put(entered: Value | undefined) {
            if (entered === undefined || entered === "") delete settings[key]; else settings[key] = entered;
            touched = true;
        }
        if (type === "boolean")
            return h("div",{class:"ui-field"},toggle(title,{checked:(value ?? initial) === true,onchange:put}),hint && h("small",{class:"ui-quiet"},hint));
        if (type === "choice") {
            const options = [{value:"",label:usual || "선택"},...choices.map(c => ({value:c,label:c}))], chosen = String(value ?? "");
            return known("settings." + key,field(title,select(withValue(options,chosen),{value:chosen,onchange:put}),{hint}));
        }
        if (type === "secret") {
            const entry = input({type:"password",value:secrets[key],max:8000,placeholder:saved.includes(key) ? change : "",oninput(entered) {
                if (entered) secrets[key] = entered; else delete secrets[key];
                touched = true;
            }});
            if (primarySecret) keyed("secret",entry);
            return field(title,entry,{hint:[hint,"이 컴퓨터에만 저장합니다. 비워 두면 플러그인 설정에 저장한 값을 씁니다."].filter(Boolean).join(" ")}).root;
        }
        const number = type === "number";
        if (number) {
            const existing = badNumbers.has(key) ? keptNumbers.get(key) : undefined;
            if (existing) return known("settings." + key,field(title,existing,{hint}));
            const entry = input({type:"number",value:String(value ?? ""),max:8000,placeholder:usual,
                oninput(entered) {
                    const trimmed = entered.trim(), parsed = trimmed ? Number(trimmed) : undefined;
                    const bad = Boolean(entry.validity?.badInput) || parsed !== undefined && !Number.isFinite(parsed);
                    if (bad) badNumbers.add(key); else badNumbers.delete(key);
                    put(parsed !== undefined && Number.isFinite(parsed) ? parsed : undefined);
                }});
            entry.step = "any";
            keptNumbers.set(key,entry);
            return known("settings." + key,field(title,entry,{hint}));
        }
        const entry = input({type:"text",value:String(value ?? ""),max:8000,placeholder:usual,oninput:put});
        return known("settings." + key,field(title,entry,{hint}));
    }
    /** Shows a mistake at its field. Anything else is shown below the form. */
    function refused(d: Draft, error: unknown) {
        // The fields are those of another connection by now.
        if (draft !== d) throw error;
        const about = error instanceof RequestError && error.kind === "input" ? (error.details as {field?: string} | undefined)?.field : undefined;
        const wrong = about === undefined ? undefined : fields.get(about);
        if (about === undefined || !wrong) throw error;
        const shown = explain(error);
        setFieldError(about,shown ? explainLine(shown) : undefined);
        wrong.root.querySelector<HTMLElement>("input,.ui-select")?.focus();
    }
    async function save(d: Draft) {
        const builtin = !isAdded(d.kind), {kind,name} = d, added = builtin ? undefined : kinds.find(k => k.kind === kind);
        const place = builtin ? {baseUrl:d.baseUrl,...(kind === "jira-cloud" ? {email:d.email} : {})} : {settings:d.settings};
        fieldErrors.clear();
        for (const f of fields.values()) f.error();
        if (added) for (const s of added.settings) if (s.type === "number") {
            const shown = fields.get("settings." + s.key), entry = shown?.root.querySelector<HTMLInputElement>("input");
            if (entry && (badNumbers.has(s.key) || entry.validity?.badInput || entry.value.trim() && !Number.isFinite(Number(entry.value)))) {
                setFieldError("settings." + s.key,"유효한 숫자를 입력하세요.");
                entry.focus();
                return;
            }
        }
        const entered = builtin ? {token:d.secret} : {secrets:d.secrets}, secret = builtin ? d.secret !== "" : Object.keys(d.secrets).length > 0;
        const written = () => JSON.stringify([{...d,id:undefined,saved:undefined,hasToken:undefined},[...badNumbers].sort()]), sent = written();
        let created = false;
        saving.add(d);
        if (draft === d && serviceControl) { closeSelect(serviceControl); serviceControl.disabled = true; }
        let done: true | void | undefined;
        try {
            done = await host.carryOut(named(d),"연결을 저장했습니다.",async send => {
                const {id,baseUrl,place:lead} = await send<Connection>("integrationConnectionSave",{...(d.id ? {id:d.id} : {}),kind,name,...place});
                // Trying again changes this connection and adds no second one.
                if (!d.id) created = true;
                d.id = id;
                if (draft === d && serviceControl) serviceControl.disabled = true;
                if (secret) await send("integrationTokenSet",{id,baseUrl,place:lead,...entered});
                return true as const;
            }).catch(error => {
                if (created && host.alive()) void host.reload().catch(() => undefined);
                return refused(d,error);
            });
        } finally {
            saving.delete(d);
            if (draft === d && serviceControl) serviceControl.disabled = !!d.id;
        }
        if (!done) return;
        // What was typed meanwhile is not saved yet.
        if (draft === d && written() === sent) edit(undefined);
        await host.reload();
        // Whether the service takes the token is what the user wants to know now, not at the first list that stays empty.
        if (secret && d.id && host.alive()) {
            if (drawnAt === drawn) await checks.get(d.id)?.();
            else pendingCheck = d.id;
        }
    }
    function builtinFields(d: Draft, kind: BuiltinKind) {
        const set = (key: "baseUrl" | "email" | "secret") => (value: string) => { d[key] = value; touched = true; };
        const address = input({type:"url",code:true,value:d.baseUrl,max:500,placeholder:examples[kind],oninput:set("baseUrl")});
        const email = input({value:d.email,max:200,oninput:set("email")});
        email.inputMode = "email";
        return [
            known("baseUrl",field("주소",address,{hint:"https 주소만 사용합니다." + (d.id ? " 같은 서비스의 주소가 바뀐 때만 고치세요. 토큰은 다시 입력해야 합니다." : "")})),
            kind === "jira-cloud" && known("email",field("계정 이메일",email)),
            field("토큰",keyed("secret",input({type:"password",value:d.secret,max:4000,placeholder:d.hasToken ? change : "",oninput:set("secret")})),
                {hint:tokens[kind] + ". 이 컴퓨터에만 저장합니다."}).root,
        ];
    }
    function makeForm() {
        fields.clear();
        if (draft !== keptDraft || draft?.kind !== keptKind) {
            fieldErrors.clear();
            badNumbers.clear();
            keptNumbers.clear();
            keptDraft = draft;
            keptKind = draft?.kind;
        }
        if (!draft) { serviceControl = undefined; return form.replaceChildren(h("div",{class:"ig-row"},button("연결 추가",() => edit(fresh()),{kind:"main",data:{key:"add-connection"}}))); }
        const d = draft, added = kinds.find(k => k.kind === d.kind), builtin = isAdded(d.kind) ? undefined : d.kind;
        const services = [...Object.entries(kindNames).map(([value,label]) => ({value,label})),
            ...kinds.map(k => ({value:k.kind as string,label:k.title + " (플러그인)"}))];
        const service = select(withValue(services,d.kind),{value:d.kind,onchange(value) {
            if (d.id || saving.has(d)) return;
            if (!d.name || d.name === suggested(d.kind)) d.name = suggested(value as Kind);
            Object.assign(d,{kind:value as Kind,settings:{},secrets:{},secret:"",saved:[],hasToken:false});
            touched = true;
            drawForm();
        }});
        serviceControl = service;
        service.disabled = !!d.id || saving.has(d);
        const name = input({value:d.name,max:200,oninput(value) { d.name = value; touched = true; }});
        const secretSettings = added?.settings.filter(s => s.type === "secret") ?? [];
        const focusSecret = (secretSettings.find(s => !d.saved.includes(s.key)) ?? secretSettings[0])?.key;
        form.replaceChildren(h("div",{class:"ig-card"},
            h("div",{class:"ig-grid"},field("서비스",keyed("service",service)).root,known("name",field("이름",keyed("name",name))),
                ...(builtin ? builtinFields(d,builtin) : added?.settings.map(s => asked(d,s,s.key === focusSecret)) ?? [])),
            !builtin && h("p",{class:"ui-quiet"},added ? "이 연결은 플러그인이 처리합니다. 주소를 바꾸면 비밀값을 다시 입력해야 합니다." : turnedOff),
            problem,
            h("div",{class:"ig-row"},button("저장",() => host.act(() => save(d),{place:problem,about:() => draft}),{kind:"main",data:{key:"save-connection:" + forms},blocked:builtin || added ? "" : turnedOff}),
                button("취소",() => edit(undefined),{kind:"quiet"}))));
    }
    const {now:drawForm,late:drawLater} = lateDrawing(form,() => drawAround(form,makeForm));
    drawForm();
    function status(c: Connection): [tone: Tone, text: string] {
        if (!isAdded(c.kind)) return c.token ? ["good","토큰 저장됨"] : ["wait","토큰 필요"];
        const added = kinds.find(k => k.kind === c.kind);
        if (!c.token || !added) return ["wait","플러그인 꺼짐"];
        const saved = c.saved ?? [], secrets = added.settings.filter(s => s.type === "secret" && !saved.includes(s.key));
        const missing = secrets.filter(s => s.required !== false && !c.common?.includes(s.key));
        return missing.length ? ["wait",missing.map(s => s.title).join(", ") + " 없음"] : ["good",secrets.some(s => c.common?.includes(s.key)) ? "플러그인 값 사용" : "준비됨"];
    }
    const stands = (c: Connection) => { const [tone,text] = status(c); return badge(text,tone); };
    /** `mark` says how the connection stands. A stored token that the service refuses is not good. */
    async function test(c: Connection, mark: HTMLElement) {
        mark.replaceChildren(stands(c));
        const {account} = await host.request<{account?: string}>("integrationConnectionTest",{id:c.id}).catch(error => {
            if (error instanceof RequestError && error.code === "login") mark.replaceChildren(badge(isAdded(c.kind) ? "로그인 거부됨" : "토큰 거부됨","bad"));
            throw error;
        });
        host.say(c.name + ": " + (account ? account + " 계정으로 연결했습니다." : "연결했습니다."));
    }
    async function removeToken(c: Connection, what: string) {
        if (!await host.confirm({title:what + " 삭제",text:c.name + "에 저장한 값을 지웁니다. 다시 입력할 때까지 이슈를 확인하지 못합니다.",action:"삭제",danger:true}) || !host.alive()) return;
        await host.carryOut(named(c),what + "을 지웠습니다.",send => send("integrationTokenSet",{id:c.id}));
        if (draft?.id === c.id && (draft.saved.length || draft.hasToken)) { draft.saved = []; draft.hasToken = false; drawLater(); }
        await host.reload();
    }
    async function remove(c: Connection) {
        const text = c.name + "의 토큰, 조건, 대기 중인 이슈를 지웁니다. 실행 중인 세션은 유지합니다.";
        if (!await host.confirm({title:"연결 삭제",text,action:"삭제",danger:true}) || !host.alive()) return;
        await host.carryOut(named(c),"연결을 지웠습니다.",send => send("integrationConnectionRemove",{id:c.id}));
        if (draft?.id === c.id) edit(undefined);
        await host.reload();
    }
    const sure = () => host.confirm({title:"저장하지 않은 변경",text:"쓰던 연결을 저장하지 않았습니다. 버리고 다른 연결을 고칠까요?",action:"버리기",danger:true});
    function item(c: Connection) {
        const place = h("div",{class:"ig-wide ig-problem"}), added = isAdded(c.kind), what = added ? "비밀값" : "토큰";
        const mark = h("span",{},stands(c)), stored = added ? (c.saved?.length ?? 0) > 0 : c.token;
        const check = () => host.act(() => test(c,mark),{place,again:check,login:() => correct("secret"),loginLabel:what + " 다시 입력"});
        const {id,kind,name,baseUrl} = c;
        const correct = async (to = "name") => { if (touched && (!await sure() || !host.alive())) return; place.replaceChildren(); edit({...fresh(),id,kind,name,baseUrl,email:c.email ?? "",settings:{...c.settings},saved:c.saved ?? [],hasToken:!added && c.token},to); };
        checks.set(id,check);
        return resting("connection:" + id,h("div",{class:"ig-item"},
            h("div",{class:"ig-title"},h("b",{},name),h("span",{class:"ui-quiet"},[kindName(kind,kinds),baseUrl].filter(Boolean).join(" · ")),mark),
            h("div",{class:"ui-actions"},button("연결 확인",check,{data:{key:"test:" + c.id},blocked:c.token ? "" : added ? turnedOff : "토큰을 먼저 저장하세요."}),
                button("수정",() => correct(),{data:{key:"edit:" + c.id}}),
                stored && button(what + " 삭제",() => host.act(() => removeToken(c,what),{place}),{kind:"quiet",data:{key:"clear:" + c.id}}),
                button("연결 삭제",() => host.act(() => remove(c),{place}),{kind:"quiet",data:{key:"remove:" + c.id}})),
            place));
    }
    let drawn = "", drawnAt = "", pendingCheck: string | undefined, connected: Connection[] = [];
    const {late:drawList} = lateDrawing(list,() => drawAround(list,() => {
        checks.clear();
        list.replaceChildren(...connected.map(item));
        drawnAt = drawn;
        const checkId = pendingCheck;
        pendingCheck = undefined;
        if (checkId && host.alive()) void checks.get(checkId)?.();
    }));
    return {
        element:h("section",{},h("p",{class:"ui-quiet"},"이슈 서비스와 원격 저장소는 선택 사항입니다. 연결하지 않아도 프로젝트와 세션을 그대로 쓸 수 있습니다."),list,form),
        dirty:() => touched,
        update({connections,kinds:next}: State) {
            let formChanged = JSON.stringify(next) !== JSON.stringify(kinds);
            kinds = next;
            if (draft?.id) {
                const live = connections.find(c => c.id === draft!.id);
                const nextSaved = live?.saved ?? [];
                if (live && JSON.stringify(nextSaved) !== JSON.stringify(draft.saved)) {
                    draft.saved = [...nextSaved];
                    formChanged = true;
                }
                if (live) {
                    const nextToken = !isAdded(live.kind) && live.token;
                    if (nextToken !== draft.hasToken) {
                        draft.hasToken = nextToken;
                        formChanged = true;
                    }
                }
            }
            // What the user typed is in the draft and stays.
            if (formChanged && draft) drawLater();
            const now = JSON.stringify([connections,kinds]);
            // An unchanged list keeps the focus and what it says about a failure.
            if (now === drawn) return;
            drawn = now;
            connected = connections;
            drawList();
        },
    };
}
