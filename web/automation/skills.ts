import { button, dialog, field, h, input, loading, notice, row } from "../ui";

/** A skill as the plugins of the project offer it. */
export interface Skill { plugin: string; skill: string; command: string; description: string; hint?: string; callable: boolean }
export interface ChosenSkill { plugin?: string; skill: string }
export const skillName = ({plugin,skill}: ChosenSkill, known: Skill[] = []) =>
    "/" + (plugin ? plugin + ":" + (known.find(s => s.plugin === plugin && s.skill === skill)?.command ?? skill) : skill);

/** Chooses the skill that a block calls. One of the user's own agent has no plugin, so its name is written. */
export function askSkill(skills: () => Promise<Skill[]>, ports: {plugins(): void; failed(error: unknown): void; signal?: AbortSignal}): Promise<ChosenSkill | undefined> {
    return dialog<ChosenSkill>("어떤 스킬을 실행할까요?",close => {
        const list = h("div",{class:"auto-skills"},loading()), name = input({code:true,max:65,placeholder:"예: code-review"});
        const own = field("목록에 없는 내 스킬",name,{hint:"이 컴퓨터의 AI에 직접 넣어 둔 스킬의 이름입니다. / 없이 적으세요."});
        void skills().then(found => {
            if (!list.isConnected) return;
            const usable = found.filter(s => s.callable);
            list.replaceChildren(...(usable.length ? usable.map(s => row({title:skillName(s,found),detail:s.description,stacked:true,open:() => close({plugin:s.plugin,skill:s.skill})}))
                : [h("p",{class:"ui-quiet"},"켜져 있는 플러그인에 직접 부를 수 있는 스킬이 없습니다."),button("플러그인 보기",() => { close(); ports.plugins(); })]));
        },error => { if (!list.isConnected) return; list.replaceChildren(notice({kind:"state",text:"스킬 목록을 읽지 못했습니다."})); ports.failed(error); });
        return [list,h("form",{method:"dialog",onsubmit(event: SubmitEvent) {
            event.preventDefault();
            const skill = name.value.trim().replace(/^\//,"");
            if (!/^[^\s/:$"'`<>-][^\s/:$"'`<>]{0,63}$/.test(skill)) return own.error("스킬의 이름만 적으세요. 띄어쓰기와 / : $ 같은 기호는 쓸 수 없습니다.");
            close({skill});
        }},own.root,h("div",{class:"ui-actions end"},button("취소",() => close()),button("이 이름으로 추가",undefined,{submit:true})))];
    },{wide:true,signal:ports.signal});
}
