import type { App } from "../app/contract";
import { explain } from "../app/errors";
import { details, field, form, h, input, notice, tabs, type Child, type Field } from "../ui";

const packageLimit = 12 * 1024 * 1024, part = 90000;
interface Source {
    label: string;
    text: string;
    fields: Field[];
    more?: Child;
    /** What is still missing. */
    blocked(): string;
    submit(): Promise<unknown>;
}

/** Asks for a new extension. `add` sends a request that answers with the new list, and rejects with its failure. */
export function addExtension(app: App, {kit,add,check}: {kit?: string; add(action: string, params: object): Promise<unknown>; check(): unknown}) {
    /** `sent` is the place whose request runs or ran last. The user may look at another one, or close the dialog, before it ends. */
    let selected = "folder", sent = selected, closed = false, main: (state: {blocked?: string}) => void = () => undefined;
    const update = () => main({blocked:sources[selected].blocked()});
    const text = (name: string, placeholder: string) => {
        const control = input({code:true,placeholder,oninput:update});
        control.name = name;
        return control;
    };
    const path = text("path","/Users/me/my-extension"), url = text("url","https://git.example.com/team/extension.git"), ref = text("ref","main");
    const file = h("input",{type:"file",class:"ui-input",accept:".cccext",name:"file",onchange:() => update()});

    async function install(chosen: File) {
        const content = await chosen.text(), upload = crypto.randomUUID();
        await app.change({about:"확장 파일 " + chosen.name,done:() => undefined,async run(send) {
            for (let index = 0; index * part < content.length; index++)
                await send("extensionUpload",{upload,index,data:content.slice(index * part,(index + 1) * part)});
        }});
        return add("extensionInstallFile",{upload,name:chosen.name});
    }
    const sources: Record<string,Source> = {
        folder:{label:"폴더",text:"이 컴퓨터에 있는 확장 폴더를 연결합니다. 그 안의 파일을 저장하면 새 내용을 불러옵니다.",
            fields:[field("폴더의 전체 경로",path)],
            more:kit && details("직접 만들려면",[h("p",{},"아래 폴더의 README.md를 보세요. 예제와 검사 도구가 함께 있습니다."),h("code",{class:"ext-path"},kit)]),
            blocked:() => path.value.trim() ? "" : "폴더 경로를 입력하세요.",
            submit:() => add("extensionConnect",{path:path.value.trim()})},
        git:{label:"Git 저장소",text:"이 컴퓨터의 Git 로그인으로 파일만 내려받습니다. 저장소의 스크립트는 실행하지 않습니다.",
            fields:[field("저장소 주소",url),field("브랜치 또는 태그",ref,{hint:"비워 두면 저장소의 기본 브랜치를 씁니다."})],
            blocked:() => url.value.trim() ? "" : "저장소 주소를 입력하세요.",
            submit() {
                const name = ref.value.trim();
                return add("extensionInstallGit",{url:url.value.trim(),...(name ? {ref:name} : {}),requestId:crypto.randomUUID()});
            }},
        file:{label:"파일",text:"다른 CCC에서 저장한 .cccext 파일을 설치합니다. 파일이 손상됐는지는 확인하지만 누가 만들었는지는 확인하지 못합니다.",
            fields:[field("패키지 파일",file)],
            blocked() {
                const chosen = file.files?.[0];
                if (!chosen) return "패키지 파일을 고르세요.";
                return chosen.size > packageLimit ? "패키지 파일은 12MB까지 설치할 수 있습니다." : "";
            },
            submit:() => install(file.files![0])},
    };
    const body = h("div");
    const show = () => {
        const {text,fields,more} = sources[selected];
        body.replaceChildren(h("p",{class:"ui-quiet"},text),...fields.map(f => f.root),...(more ? [more] : []));
    };
    function open(id: string) {
        selected = id;
        show();
        update();
    }
    const choice = tabs("가져올 곳",Object.entries(sources).map(([id,{label}]) => ({id,label})),{selected,panel:body,onselect:open});
    show();
    const added = form({title:"확장 추가",action:"추가",body:[choice.root,body],opened(change) { main = change; update(); },
        async submit() {
            sent = selected;
            for (const f of sources[sent].fields) f.error();
            await sources[sent].submit();
            if (closed) app.say("취소하기 전에 시작한 추가가 끝났습니다. 확장 목록에서 확인하세요.");
        },
        failed(error) {
            if (closed) {
                app.failed(error,{check});
                return undefined;
            }
            if (selected !== sent) {
                choice.select(sent);
                open(sent);
            }
            const shown = explain(error), {fields} = sources[sent];
            if (shown?.kind !== "input" || fields.length > 1) return shown && notice(shown,{check});
            fields[0].error(shown.text);
            return undefined;
        }});
    void added.then(() => { closed = true; });
    return added;
}
