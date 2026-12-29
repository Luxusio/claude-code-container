import { problems, whyFailed } from "../../web/environments/words.js";
// One function gives a session its words. Every combination of facts is listed here, and no other file may write such words.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { activityStates } from "../agent/domain/activity.js";
import { helpersText, helperWords, sessionWords, type SessionFacts } from "../agent/domain/index.js";

const states = ["running","exited","lost","unknown"] as const;
const phases = [undefined,"open","running","cancelling","completed","failed","cancelled","unknown"] as const;
const none = "종료됨 · 결과 미확인", reading = "종료됨 · 결과 확인 중";
/** One label per phase, in the order above. */
const table: Record<typeof states[number],{terminal: string[]; job: string[]}> = {
    running:{
        terminal:["실행 중","실행 중","실행 중","취소하는 중","실행 중","실행 중","실행 중","실행 중"],
        // Its process still runs, whatever the agent has reported already.
        job:["실행 중","실행 중","작업 중","취소하는 중","실행 중","실행 중","실행 중","실행 중"],
    },
    exited:{
        // A terminal has no result, so its phase says nothing.
        terminal:Array<string>(8).fill("종료됨"),
        // The result is read after the end of the process. Only "unknown" says that nobody knows it.
        job:["종료됨",reading,reading,reading,"완료","실패","취소됨",none],
    },
    lost:{
        terminal:Array<string>(8).fill("연결 유실"),
        job:["연결 유실","연결 유실","연결 유실","연결 유실","완료","실패","취소됨","연결 유실"],
    },
    unknown:{terminal:Array<string>(8).fill("상태 미확인"),job:Array<string>(8).fill("상태 미확인")},
};
const everything = function* (): Generator<SessionFacts> {
    for (const state of states) for (const phase of phases) for (const job of [false,true])
        for (const exitCode of [undefined,0,1,130,137,143]) for (const runtime of ["shell","codex"]) for (const completed of [false,true])
            for (const activity of [undefined,...activityStates]) for (const outside of [false,true])
                yield {state,phase,job,exitCode,runtime,completed,activity,outside};
};

describe("the words for a session",() => {
    it.each(states.flatMap(state => (["terminal","job"] as const).map(kind => [state,kind] as const)))("%s, %s: one label for every phase",(state,kind) => {
        expect(phases.map(phase => sessionWords({state,phase,job:kind === "job"}).label)).toEqual(table[state][kind]);
    });

    it.each([
        ["codex",0,"종료됨","off"],["codex",1,"오류로 종료됨 (코드 1)","bad"],["codex",130,"종료됨 (코드 130)","off"],
        ["codex",137,"강제로 종료됨","bad"],["codex",143,"외부에서 종료됨","bad"],
        // The result of its last command.
        ["shell",0,"종료됨","off"],["shell",1,"종료됨 (코드 1)","off"],["shell",130,"종료됨 (코드 130)","off"],["shell",137,"종료됨 (코드 137)","off"],
    ] as const)("%s that ended with %i",(runtime,exitCode,label,tone) => {
        expect(sessionWords({state:"exited",runtime,exitCode})).toMatchObject({label,tone,life:"ended"});
        // The user has seen it and put it away.
        expect(sessionWords({state:"exited",runtime,exitCode,completed:true})).toMatchObject({label:"완료로 표시함",tone:"off"});
        // The result of a task counts more than how its program ended.
        expect(sessionWords({state:"exited",runtime,exitCode,job:true,phase:"completed",completed:true}).label).toBe("완료");
    });

    it.each([["working","작업 중","good"],["waiting","답변 필요","wait"],["ready","확인하세요","new"],["idle","대기","off"]] as const)("%s counts only while the program runs",(activity,label,tone) => {
        for (const facts of everything()) {
            if (facts.activity !== activity) continue;
            const words = sessionWords(facts);
            if (facts.state === "running" && facts.phase !== "cancelling") expect(words).toMatchObject({label,tone,mark:activity});
            else expect(words).toEqual(sessionWords({...facts,activity:undefined}));
        }
        // A newer version may report more.
        expect(sessionWords({state:"exited",job:true,phase:"dreaming"}).label).toBe("종료됨");
        expect(sessionWords({state:"running",activity:"dreaming" as never}).label).toBe("실행 중");
    });

    it("never contradicts the terminal owner, in label, tone and sentence",() => {
        const lives = {running:"running",exited:"ended",lost:"ended",unknown:"unknown"};
        let count = 0;
        for (const facts of everything()) {
            const {life:found,label,tone,text} = sessionWords(facts), about = JSON.stringify(facts);
            count++;
            expect(found,about).toBe(lives[facts.state]);
            expect(text,about).toMatch(/\.$/);
            if (facts.state !== "unknown") expect(label + text,about).not.toMatch(/상태 미확인|끝났는지 모릅니다|실행 중일 수/);
            if (facts.state === "exited" || facts.state === "lost") expect(tone,about).toMatch(/^(off|bad)$/);
            if (label.includes("결과")) expect(facts,about).toMatchObject({job:true,state:"exited"});
            expect(sessionWords({...facts,outside:!facts.outside}).label,about).toBe(label);
        }
        expect(count).toBe(4 * 8 * 2 * 6 * 2 * 2 * 5 * 2);
    });

    it("says of a session without a terminal here where its screen is, or that its output is gone",() => {
        const text = (facts: SessionFacts) => sessionWords({...facts,outside:true}).text;
        expect(text({state:"running",phase:"open"})).toContain("사용자의 터미널에서 직접 연 세션입니다.");
        expect(text({state:"running",phase:"running",job:true})).toBe("에이전트가 작업하고 있습니다.");
        expect(text({state:"unknown",phase:"unknown"})).toContain("끝났는지 모릅니다.");
        expect(text({state:"exited",phase:"failed",job:true})).toBe("작업이 실패했습니다. 출력은 더 이상 보관하지 않습니다.");
    });

    it("uses the same words for the helpers inside a program",() => {
        const helpers = (["running","ended"] as const).map(state => ({state}));
        expect(helpers.map(helper => helperWords(helper).label)).toEqual(["실행 중","종료됨"]);
        expect([[],helpers,helpers.slice(1)].map(helpersText)).toEqual(["","보조 1개 실행 중","보조 1개 종료됨"]);
    });
});

/** Files that say the same of something that is no session. */
const others: Record<string,string> = {
    "web/assistant/model.ts":"work that the main agent handed out",
    "web/automation/list.ts":"runs of an automation",
    "web/automation/parts/run.ts":"runs of an automation",
    "web/automation/runs.ts":"steps of a run",
    "web/environments/parts/container.ts":"containers",
    "web/gallery/gallery.ts":"examples of the shared parts",
    "web/gallery/sheet.ts":"examples of the shared parts",
    "web/git/plugin-actions.ts":"commands of plugins in the Git panel",
    "web/git/words.ts":"changes and commands of Git",
    "web/git/sheet.ts":"commands of Git",
    "web/home/arrange.ts":"the button that ends arranging the tiles",
    "web/home/edit.ts":"the button that ends editing the home page",
    "web/inbox/parts/notice.ts":"kinds of notices, also of automations",
    "web/talk/view.ts":"steps of an agent in a conversation",
    "web/talk/wrapped.ts":"jobs that an agent ran in the background",
    "web/integrations/issues.ts":"issues that wait",
    "web/integrations/mapping.ts":"issues that wait",
    "web/integrations/model.ts":"whether an issue still takes a place",
    "web/tasks/words.ts":"states of tasks",
    "web/boards/words.ts":"states of started work",
    "web/applet/widget.ts":"states of an app that runs",
};
const root = join(import.meta.dirname,"../..");
function files(folder: string): string[] {
    return readdirSync(join(root,folder),{withFileTypes:true}).flatMap(entry => {
        const path = folder + "/" + entry.name;
        if (entry.isDirectory()) return entry.name === "__tests__" || entry.name === "node_modules" ? [] : files(path);
        return entry.name.endsWith(".ts") ? [path] : [];
    });
}
function texts(path: string) {
    const found: string[] = [];
    function visit(node: ts.Node) {
        if (ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddleOrTemplateTail(node)) found.push(node.text);
        ts.forEachChild(node,visit);
    }
    visit(ts.createSourceFile(path,readFileSync(join(root,path),"utf8"),ts.ScriptTarget.Latest));
    return found;
}
it("lets no other file write the words of a session",() => {
    const labels = new Set([...everything()].map(facts => sessionWords(facts).label.replace(/ \(코드 \d+\)$/,"")));
    const words = new Set([...labels].flatMap(label => [label,...label.split(" · ")]));
    // At the beginning of a text or after a number. "실행 중인 세션 3개" speaks about sessions in general.
    const says = new RegExp("^(\\s|개|·)*(" + [...words].join("|") + ")(?![가-힣]| [가-힣])");
    const own = [...files("web"),...files("src")].filter(path => path !== "src/agent/domain/shown.ts" && !Object.hasOwn(others,path));
    const found = own.flatMap(path => texts(path).filter(text => says.test(text)).map(text => path + ": " + text));
    expect(found).toEqual([]);
});

it("tells where a preparation stopped and why, if its code alone does not", () => {
    expect(whyFailed({code:"prepare-failed",phase:"image",message:"no space left on device"})).toBe("멈춘 단계: 이미지 준비 중. 이유: no space left on device");
    // Only the reason tells why a container cannot be used, and what CCC tried.
    for (const code of ["container","replace-needed"]) expect(whyFailed({code,phase:"starting",message:"it may do everything"})).toContain("이유: it may do everything");
    expect(problems["container-restart"]).toMatch(/중지한 뒤 다시 시작하세요.*남습니다/);
    expect(whyFailed({code:"folder-deep",phase:"checking",message:"A container cannot read it."})).toBeUndefined();
    expect(problems["folder-deep"]).toMatch(/더 짧은 경로로 옮기거나.*이 컴퓨터에서 작업/);
});
