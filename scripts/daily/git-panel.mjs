// What the Git tasks share: the panel of a project, used with the mouse.
import { until } from "./kit.mjs";

/** Opens the panel of this project beside a shell. `full`: all of Git instead of the list of changes. */
export async function gitPanel(t, page, project, {full = false} = {}) {
    await t.session(page,project,"shell");
    const panel = page.locator('[data-panel="git"]'), tool = page.locator('[data-tool="git"]');
    if (!await panel.isVisible()) await tool.click();
    const button = name => panel.getByRole("button",{name,exact:true});
    await button("Push").or(button("Git 전체 보기")).first().waitFor();
    if (await button("Push").isVisible() !== full) await button(full ? "Git 전체 보기" : "간단히").click();
    const own = {
        panel, button, page,
        /** The line that tells how the last action went. */
        says: (text, timeout) => until(async () => (await panel.innerText()).includes(text),"the panel says " + text,timeout),
        /** To the changes, which are the first line of the history. */
        work: () => panel.locator(".git-graph .changes").click(),
        /** The message and the button below the changes. */
        async write(message) { await panel.locator(".git-commit textarea").fill(message); },
        /** Reads what a repository wants to run on this computer, and says yes. Gives the text. */
        async allow(picture) {
            await button("내용 보기…").click();
            const dialog = page.locator("dialog[open]");
            await dialog.waitFor();
            if (picture) await t.picture(page,picture);
            const text = await dialog.innerText();
            await dialog.getByRole("button",{name:"허용",exact:true}).click();
            await dialog.waitFor({state:"detached"});
            await panel.getByText("확인 필요").waitFor({state:"hidden"});
            return text;
        },
        dialog: page.locator("dialog[open]"),
    };
    return own;
}
