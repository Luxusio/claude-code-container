import { button, check, field, h, input, select } from "./dom";
import { isAdded, kindName, kindNames, type AddedKind, type BuiltinKind, type Connection, type Kind, type State } from "./model";
import type { Host, View } from "./panel";

type Values = Record<string,string | number | boolean>;
interface Draft { id?: string; kind: Kind; name: string; baseUrl: string; email: string; settings: Values; saved: string[]; secret: string; secrets: Record<string,string> }
const examples: Record<BuiltinKind,string> = {"jira-cloud":"https://회사.atlassian.net","jira-server":"https://jira.example.com",github:"https://github.com",gitlab:"https://gitlab.example.com"};
const tokens: Record<BuiltinKind,string> = {"jira-cloud":"Atlassian 계정의 API 토큰","jira-server":"개인용 액세스 토큰","github":"이슈·저장소를 읽고 PR을 만들 수 있는 토큰","gitlab":"api 권한이 있는 액세스 토큰"};
const fresh = (): Draft => ({kind:"jira-cloud",name:"Jira",baseUrl:"",email:"",settings:{},saved:[],secret:"",secrets:{}});

export function connectionsView(host: Host): View {
    const list = h("div"), form = h("div");
    let draft: Draft | undefined, touched = false, kinds: AddedKind[] = [];
    const suggested = (kind: Kind) => kind.startsWith("jira-") ? "Jira" : kindName(kind,kinds);
    function edit(next: Draft | undefined) { draft = next; touched = false; drawForm(); }
    /** What the extension asks for. An empty field means its default. */
    function asked({settings,secrets,saved}: Draft, kind: AddedKind) {
        const put = (key: string, value: string | number | boolean | undefined) => { if (value === undefined || value === "") delete settings[key]; else settings[key] = value; touched = true; };
        return kind.settings.map(({key,title,type,choices = [],default:initial,description}) => {
            const value = settings[key], hint = initial === undefined ? "" : "기본값: " + initial;
            if (type === "boolean") return h("div",{className:"ig-field"},check(title,(value ?? initial) === true,v => put(key,v)),description ? h("small",{},description) : undefined);
            if (type === "choice") return field(title,select(String(value ?? ""),[["",hint || "선택"],...choices.map((c): [string,string] => [c,c])],v => put(key,v)),description);
            if (type === "secret") return field(title,input(secrets[key] ?? "",v => { if (v) secrets[key] = v; else delete secrets[key]; touched = true; },{type:"password",autocomplete:"off",placeholder:saved.includes(key) ? "바꿀 때만 입력" : ""}),
                [description,"이 컴퓨터에만 저장합니다. 비워 두면 Extension 설정에 저장한 값을 씁니다."].filter(Boolean).join(" "));
            return field(title,input(String(value ?? ""),v => put(key,type === "number" ? v.trim() ? Number(v) : undefined : v),{placeholder:hint,...(type === "number" ? {type:"number",step:"any"} : {})}),description);
        });
    }
    function drawForm() {
        if (!draft) return form.replaceChildren(button("연결 추가",() => edit(fresh()),"ig-main"));
        const d = draft, set = (key: "name" | "baseUrl" | "email" | "secret") => (value: string) => { d[key] = value; touched = true; };
        const added = kinds.find(k => k.kind === d.kind), builtin = isAdded(d.kind) ? undefined : d.kind;
        const save = button("저장",() => void host.act(async () => {
            const {kind,name} = d;
            const saved = await host.request<Connection>("integrationConnectionSave",{...(d.id ? {id:d.id} : {}),kind,name,...(builtin ? {baseUrl:d.baseUrl,...(kind === "jira-cloud" ? {email:d.email} : {})} : {settings:d.settings})});
            d.id = saved.id;
            const entered = builtin ? {token:d.secret} : {secrets:d.secrets};
            if (builtin ? d.secret : Object.keys(d.secrets).length)
                await host.request("integrationTokenSet",{id:saved.id,baseUrl:saved.baseUrl,place:saved.place,...entered});
            edit(undefined);
            await host.reload();
            host.say("연결을 저장했습니다.");
        },save),"ig-main");
        save.disabled = !builtin && !added;
        form.replaceChildren(h("div",{className:"ig-card"},h("div",{className:"ig-grid"},
            field("서비스",select<Kind>(d.kind,[...Object.entries(kindNames) as [Kind,string][],...kinds.map((k): [Kind,string] => [k.kind,k.title + " (Extension)"])],value => {
                if (!d.name || d.name === suggested(d.kind)) d.name = suggested(value as Kind);
                d.kind = value as Kind; d.settings = {}; d.secrets = {}; touched = true; drawForm();
            })),
            field("이름",input(d.name,set("name"))),
            ...(builtin ? [
                field("주소",input(d.baseUrl,set("baseUrl"),{placeholder:examples[builtin],inputMode:"url"}),"https 주소만 사용합니다. 같은 서비스의 주소가 바뀐 때만 고치세요. 토큰은 다시 입력해야 합니다."),
                builtin === "jira-cloud" ? field("계정 이메일",input(d.email,set("email"),{inputMode:"email"})) : undefined,
                field("토큰",input(d.secret,set("secret"),{type:"password",autocomplete:"off",placeholder:d.id ? "바꿀 때만 입력" : ""}),tokens[builtin] + ". 이 컴퓨터에만 저장합니다."),
            ] : added ? asked(d,added) : []),
        ),!builtin && h("p",{},added ? "이 연결은 Extension이 처리합니다. 주소를 바꾸면 비밀값을 다시 입력해야 합니다." : "이 연결의 Extension이 꺼져 있습니다. 설정의 Extension에서 켜세요."),
        h("div",{className:"ig-row"},save,button("취소",() => edit(undefined)))));
    }
    drawForm();
    function status(c: Connection): [string,string] {
        if (!isAdded(c.kind)) return c.token ? ["ig-good","토큰 저장됨"] : ["ig-wait","토큰 필요"];
        if (!c.token) return ["ig-bad","Extension 꺼짐"];
        const missing = kinds.find(k => k.kind === c.kind)!.settings.filter(s => s.type === "secret" && !c.saved!.includes(s.key));
        return missing.length ? ["ig-wait",missing.map(s => s.title).join(", ") + " 없음"] : ["ig-good","준비됨"];
    }
    return {
        element:h("section",{},h("p",{},"이슈 서비스와 원격 저장소는 선택 사항입니다. 연결하지 않아도 프로젝트와 세션을 그대로 쓸 수 있습니다."),list,form),
        dirty:() => touched,
        update({connections,kinds:next}: State) {
            const changed = JSON.stringify(next) !== JSON.stringify(kinds);
            kinds = next;
            // What the user typed is in the draft and stays.
            if (changed && draft && !form.contains(document.activeElement)) drawForm();
            list.replaceChildren(...connections.map(c => {
                const test = button("연결 확인",() => void host.act(async () => {
                    const {account} = await host.request<{account?: string}>("integrationConnectionTest",{id:c.id});
                    host.say(c.name + ": " + (account ? account + " 계정으로 연결했습니다." : "연결했습니다."));
                },test));
                test.disabled = !c.token;
                const [tone,text] = status(c), stored = isAdded(c.kind) ? c.saved!.length > 0 : c.token;
                return h("div",{className:"ig-item"},h("div",{className:"ig-title"},h("b",{},c.name),h("small",{},[kindName(c.kind,kinds),c.baseUrl].filter(Boolean).join(" · ")),h("small",{className:tone},text)),
                h("div",{className:"ig-actions"},test,button("수정",() => edit({...fresh(),id:c.id,kind:c.kind,name:c.name,baseUrl:c.baseUrl,email:c.email ?? "",settings:{...c.settings},saved:c.saved ?? []})),
                    stored && button(isAdded(c.kind) ? "비밀값 삭제" : "토큰 삭제",() => void host.act(async () => { await host.request("integrationTokenSet",{id:c.id}); await host.reload(); })),
                    button("연결 삭제",() => void host.act(async () => {
                        if (!await host.confirm({title:"연결 삭제",text:c.name + "의 토큰, 조건, 대기 중인 이슈를 지웁니다. 실행 중인 세션은 유지합니다.",action:"삭제",danger:true})) return;
                        await host.request("integrationConnectionRemove",{id:c.id});
                        if (draft?.id === c.id) edit(undefined);
                        await host.reload();
                    }),"ig-quiet")));
            }));
        },
    };
}
