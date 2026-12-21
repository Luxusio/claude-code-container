import { button, field, h, input, select } from "./dom";
import { kindNames, type Connection, type Kind, type State } from "./model";
import type { Host, View } from "./panel";

type Draft = Omit<Connection,"id" | "token"> & {id?: string; secret: string};
const examples: Record<Kind,string> = {"jira-cloud":"https://회사.atlassian.net","jira-server":"https://jira.example.com",github:"https://github.com",gitlab:"https://gitlab.example.com"};
const tokens: Record<Kind,string> = {"jira-cloud":"Atlassian 계정의 API 토큰","jira-server":"개인용 액세스 토큰","github":"이슈·저장소를 읽고 PR을 만들 수 있는 토큰","gitlab":"api 권한이 있는 액세스 토큰"};

export function connectionsView(host: Host): View {
    const list = h("div"), form = h("div");
    let draft: Draft | undefined, touched = false;
    function edit(next: Draft | undefined) { draft = next; touched = false; drawForm(); }
    function drawForm() {
        if (!draft) return form.replaceChildren(button("연결 추가",() => edit({kind:"jira-cloud",name:"Jira",baseUrl:"",email:"",secret:""}),"main"));
        const d = draft, set = (key: "name" | "baseUrl" | "email" | "secret") => (value: string) => { d[key] = value; touched = true; };
        const save = button("저장",() => void host.act(async () => {
            const {secret,email,...rest} = d;
            const saved = await host.request<Connection>("integrationConnectionSave",{...rest,...(d.kind === "jira-cloud" ? {email} : {})});
            d.id = saved.id;
            if (secret) await host.request("integrationTokenSet",{id:saved.id,token:secret,baseUrl:saved.baseUrl});
            edit(undefined);
            await host.reload();
            host.say("연결을 저장했습니다.");
        },save),"main");
        form.replaceChildren(h("div",{className:"card"},h("div",{className:"grid"},
            field("서비스",select<Kind>(d.kind,Object.entries(kindNames) as [Kind,string][],value => {
                if (Object.values(kindNames).includes(d.name) || d.name === "Jira") d.name = value.startsWith("jira") ? "Jira" : kindNames[value as Kind];
                d.kind = value as Kind; touched = true; drawForm();
            })),
            field("이름",input(d.name,set("name"))),
            field("주소",input(d.baseUrl,set("baseUrl"),{placeholder:examples[d.kind],inputMode:"url"}),"https 주소만 사용합니다. 같은 서비스의 주소가 바뀐 때만 고치세요. 토큰은 다시 입력해야 합니다."),
            d.kind === "jira-cloud" && field("계정 이메일",input(d.email ?? "",set("email"),{inputMode:"email"})),
            field("토큰",input(d.secret,set("secret"),{type:"password",autocomplete:"off",placeholder:d.id ? "바꿀 때만 입력" : ""}),tokens[d.kind] + ". 이 컴퓨터에만 저장합니다."),
        ),h("div",{className:"row"},save,button("취소",() => edit(undefined)))));
    }
    drawForm();
    return {
        element:h("section",{},h("p",{},"이슈 서비스와 원격 저장소는 선택 사항입니다. 연결하지 않아도 프로젝트와 세션을 그대로 쓸 수 있습니다."),list,form),
        dirty:() => touched,
        update({connections}: State) {
            list.replaceChildren(...connections.map(c => {
                const test = button("연결 확인",() => void host.act(async () => host.say(c.name + ": " + (await host.request<{account: string}>("integrationConnectionTest",{id:c.id})).account + " 계정으로 연결했습니다."),test));
                test.disabled = !c.token;
                return h("div",{className:"item"},h("div",{className:"title"},h("b",{},c.name),h("small",{},kindNames[c.kind] + " · " + c.baseUrl),
                    h("small",{className:c.token ? "good" : "wait"},c.token ? "토큰 저장됨" : "토큰 필요")),
                h("div",{className:"actions"},test,button("수정",() => edit({id:c.id,kind:c.kind,name:c.name,baseUrl:c.baseUrl,email:c.email ?? "",secret:""})),
                    c.token && button("토큰 삭제",() => void host.act(async () => { await host.request("integrationTokenSet",{id:c.id}); await host.reload(); })),
                    button("연결 삭제",() => void host.act(async () => {
                        if (!await host.confirm({title:"연결 삭제",text:c.name + "의 토큰, 조건, 대기 중인 이슈를 지웁니다. 실행 중인 세션은 유지합니다.",action:"삭제",danger:true})) return;
                        await host.request("integrationConnectionRemove",{id:c.id});
                        if (draft?.id === c.id) edit(undefined);
                        await host.reload();
                    }),"quiet")));
            }));
        },
    };
}
