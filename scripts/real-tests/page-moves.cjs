// How the checks of the page get to a session. The list on the left holds the projects only: the sessions stand on the page of theirs.

/** Every session that the server lists, oldest first, with its project. */
const sessions = page => page.evaluate(async () => {
    const ask = async (action, more = {}) => (await fetch(location.pathname.replace(/\/$/,"") + "/api",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action,...more})})).json();
    const {projects} = await ask("projectList",{archived:true});
    return (await Promise.all(projects.map(async p => ((await ask("sessionList",{project:p.id})).sessions ?? []).map(s => ({...s,project:p.id}))))).flat();
});

/** Shows a session: with its line if a search has brought that up, which also puts the focus into it, and by its address otherwise. */
async function show(page, id) {
    const found = (await sessions(page)).find(s => s.id === id);
    if (!found) throw new Error("No such session: " + id);
    const row = page.locator(`.tree [data-key="s:${id}"]:visible`);
    if (await row.count()) await row.click();
    else await page.evaluate(hash => { location.hash = hash; },"#p/" + found.project + "/" + id);
    await page.waitForFunction(keys => { const current = document.querySelector(".tree [aria-current]"); return location.hash.endsWith(keys[1].slice(2)) && (!current || keys.includes(current.dataset.key)); },["p:" + found.project,"s:" + id]);
}

/** Asks for a new session of a project in the menu of its line, which leaves on screen what is there. */
async function newSession(page, name) {
    await page.locator(".tree .project").filter({hasText:name}).first().click({button:"right"});
    await page.locator("[data-action=new]:visible").click();
}

/** Searches in the list on the left. With the name of a project all of its sessions come up below it, as one line each.
 *  In a narrow window the list is closed, and is searched all the same. */
const search = (page, text) => page.locator(".filter input").evaluate((e, now) => { e.value = now; e.dispatchEvent(new Event("input")); },text);

module.exports = {sessions,show,newSession,search};
