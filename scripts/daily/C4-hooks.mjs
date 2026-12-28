// C4: a repository whose commits are checked by hooks (the real Husky, and the real pre-commit if it is installed) and signed.
import { strict as assert } from "node:assert";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gitPanel } from "./git-panel.mjs";
import { task, until } from "./kit.mjs";

// Takes spaces at the end of lines away and refuses an unfinished text, like lint-staged with a linter.
const check = `import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
const git = (...args) => execFileSync("git",args,{encoding:"utf8"});
for (const name of git("-c","core.quotePath=false","diff","--cached","--name-only","--diff-filter=ACM","-z").split("\\0").filter(n => n.endsWith(".md"))) {
    const text = readFileSync(name,"utf8"), tidy = text.replace(/[ \\t]+$/gm,"");
    if (tidy.includes("미정")) { console.error("글 검사: " + name + "에 '미정'이 남아 있습니다."); process.exit(1); }
    if (tidy !== text) { writeFileSync(name,tidy); git("add","--",name); }
}
`;
await task("C4","훅과 서명이 있는 저장소",async t => {
    const project = t.folder("가게 shop",{files:{"안내.md":"# 안내\n","검사.mjs":check,".gitignore":"node_modules\n","package.json":'{"name":"shop","private":true,"scripts":{"prepare":"husky"}}\n'}});
    const put = (name, text) => writeFileSync(join(project,name),text), git = (...args) => t.git(project,...args);
    await t.step("Husky is set up as its guide says",() => {
        git("init","-q","-b","main");
        cpSync(join(process.env.DAILY_TOOLS,"node_modules/husky"),join(project,"node_modules/husky"),{recursive:true});
        execFileSync(process.execPath,["node_modules/husky/bin.js"],{cwd:project,env:t.env});
        put(".husky/pre-commit","node 검사.mjs\n");
        put(".husky/commit-msg",'if [ "$(head -c 3 "$1")" = "wip" ]; then echo "제목을 적으세요." >&2; exit 1; fi\n');
        git("add","-A"); git("commit","-qm","처음");
        assert.equal(git("config","core.hooksPath"),".husky/_");
    });
    await t.step("commits are signed with an SSH key",() => {
        const key = join(t.home,"key");
        execFileSync("ssh-keygen",["-q","-t","ed25519","-N","","-f",key],{env:t.env});
        for (const [name,value] of [["gpg.format","ssh"],["user.signingKey",key.replaceAll("\\","/")],["commit.gpgSign","true"]]) git("config","--global",name,value);
    });
    const server = await t.serve(project), {open} = await t.browser(), page = await open(server.url);
    put("안내.md","# 안내   \n\n이틀 안에 도착합니다.  \n");
    const git_ = await t.step("the panel opens",() => gitPanel(t,page,"가게 shop")), {panel,button,says,write,allow,work} = git_;
    await t.step("the hooks are asked about before anything runs",async () => {
        await says("확인 필요");
        await t.picture(page,"question");
        const text = await allow("content");
        assert.match(text,/node 검사\.mjs/);
    });
    const save = async message => { await work(); await write(message); await button("변경 저장").click(); };
    await t.step("a hook tidies the file, and the commit has it so, signed",async () => {
        await save("배송 안내");
        await says("변경을 이 컴퓨터에 저장했습니다.");
        await t.picture(page,"saved");
        assert.equal(git("show","HEAD:안내.md"),"# 안내\n\n이틀 안에 도착합니다.");
        assert.equal(readFileSync(join(project,"안내.md"),"utf8"),"# 안내\n\n이틀 안에 도착합니다.\n");
        await says("고친 파일이 있으니 내용을 확인하세요: 안내.md");
        assert.equal(git("status","--porcelain"),"");
        assert.match(git("cat-file","commit","HEAD"),/^gpgsig /m);
    });
    await t.step("a hook refuses, and its reason is in sight",async () => {
        const head = git("rev-parse","HEAD");
        put("안내.md","# 안내\n\n가격은 미정\n");
        await panel.locator(".git-work .git-row,.git-graph .changes").first().waitFor();
        await save("가격");
        await says("'미정'이 남아 있습니다.");
        await t.picture(page,"refused");
        assert.equal(git("rev-parse","HEAD"),head);
        assert.equal(await panel.locator(".git-commit textarea").inputValue(),"가격");
        assert.equal(readFileSync(join(project,"안내.md"),"utf8"),"# 안내\n\n가격은 미정\n");
    });
    await t.step("mended and saved again without a question",async () => {
        put("안내.md","# 안내\n\n가격은 9000원\n");
        await button("변경 저장").click();
        await until(() => git("log","-1","--format=%s") === "가격","the commit");
        assert.equal(await panel.getByText("확인 필요").isVisible(),false);
    });
    await t.step("a changed hook is asked about once more, and runs after the yes",async () => {
        put(".husky/pre-commit","node 검사.mjs\necho 새검사 >> .git/새검사\n");
        await says("확인 필요");
        assert.match(await allow(),/새검사/);
        await save("훅 고치기");
        await until(() => git("log","-1","--format=%s") === "훅 고치기","the commit");
        assert.equal(readFileSync(join(project,".git/새검사"),"utf8"),"새검사\n");
    });
    await t.step("the commit looks the same in the terminal",() => {
        put("안내.md","# 안내\n\n가격은 9500원  \n"); git("commit","-qam","가격 고침");
        assert.equal(git("show","HEAD:안내.md"),"# 안내\n\n가격은 9500원");
    });

    const tool = process.env.DAILY_PRE_COMMIT;
    if (!tool) t.skip("pre-commit","it is not installed here (DAILY_PRE_COMMIT)");
    else {
        const other = t.folder("글 모음",{git:true,files:{"글.md":"하나\n",".pre-commit-config.yaml":"repos:\n- repo: local\n  hooks:\n  - id: words\n    name: words\n    language: pygrep\n    entry: 미정\n    files: \\.md$\n"}});
        await t.step("pre-commit is set up as its guide says",() => {
            const r = spawnSync(tool,["install"],{cwd:other,env:t.env,encoding:"utf8"});
            assert.equal(r.status,0,r.stdout + r.stderr);
        });
        // How a project is added is a task of its own.
        const page2 = await open(server.url);
        await page2.evaluate(path => fetch(location.pathname.replace(/\/$/,"") + "/api",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action:"projectOpen",path})}),other);
        const second = await t.step("the panel of another project opens",() => gitPanel(t,page2,"글 모음"));
        await t.step("pre-commit refuses, and its words are in sight",async () => {
            await second.says("확인 필요"); await second.allow();
            writeFileSync(join(other,"글.md"),"미정\n");
            await second.work(); await second.write("둘"); await second.button("변경 저장").click();
            await second.says("words");
            await t.picture(page2,"pre-commit");
            assert.equal(t.git(other,"log","-1","--format=%s"),"처음");
        });
        await t.step("and lets a good text pass",async () => {
            writeFileSync(join(other,"글.md"),"둘\n");
            await second.button("변경 저장").click();
            await until(() => t.git(other,"log","-1","--format=%s") === "둘","the commit");
        });
    }
    await t.step("the server ends with Ctrl+C",() => server.stop());
});
