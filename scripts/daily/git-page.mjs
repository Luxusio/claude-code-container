// What the tasks with the Git panel share.

/** Opens a project and all of Git with the mouse. */
export async function gitOf(page, name) {
    const panel = page.locator('[data-panel="git"]'), sheet = page.locator(".git-sheet");
    const git = {
        panel, sheet,
        /** A line of the list on the left. A dot stands before the one in use. */
        row: text => panel.locator(".git-refs [role=option]").filter({has:page.locator(".name").filter({hasText:new RegExp("^(● *)?" + text + "$")})}).last(),
        async menu(text, item) {
            await git.row(text).click({button:"right"});
            await page.getByRole("menuitem",{name:item,exact:true}).click();
        },
        file: text => panel.getByText(text,{exact:true}).first(),
        press: label => sheet.getByRole("button",{name:label,exact:true}),
        /** Double click on a branch. With changes that are not committed the page asks first. */
        async goTo(branch, dirty) {
            await git.done();
            // While another change runs, the page asks to wait.
            await git.rest();
            // The list may still show it as the one in use, and then a double click does nothing.
            await git.row(branch).filter({hasNotText:"●"}).dblclick();
            if (dirty) await git.press("전환").click();
        },
        /** The files that are not committed, beside the history. */
        async changes() { await panel.getByText(/^작업 중인 변경/).first().click(); },
        /** Nothing is being changed any more: the button for a new branch is not grey. */
        async rest() { await panel.locator("button:not([aria-disabled=true]):not([disabled])").filter({hasText:/^브랜치$/}).first().waitFor(); },
        async done() { await sheet.waitFor({state:"detached"}); },
        async commit(message, files) {
            await panel.getByPlaceholder("커밋 메시지").fill(message);
            await panel.getByRole("button",{name:`파일 ${files}개 커밋`}).click();
            await panel.getByRole("button",{name:"스테이징한 변경이 없습니다."}).waitFor();
        },
    };
    await page.locator(".tree .project").filter({hasText:name}).first().click();
    await page.locator('[data-tool="git"]').filter({visible:true}).click();
    // The page remembers which of the two views the user wanted last.
    const whole = panel.getByRole("button",{name:"Git 전체 보기"}), simple = panel.getByRole("button",{name:"간단히",exact:true});
    await whole.or(simple).first().waitFor();
    if (await whole.isVisible()) { await whole.click(); await panel.locator(".git-refs [role=option]").first().waitFor(); }
    return git;
}
