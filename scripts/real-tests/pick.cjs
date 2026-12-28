// Chooses in a `select` of web/ui the way a user does it: opens its list and presses an entry.
/** `wanted`: the value, or `{label}` or `{index}` like in Playwright. */
exports.pickFrom = async (select, wanted) => {
    const page = select.page(), list = page.locator('.ui-menu[role="listbox"]:popover-open');
    await select.click();
    await list.waitFor();
    const {label,index} = typeof wanted === "string" ? {} : wanted, entries = list.getByRole("option");
    const entry = index !== undefined ? entries.nth(index) : label !== undefined ? entries.filter({has:page.getByText(label,{exact:true})}) : list.locator("[data-value=" + JSON.stringify(wanted) + "]");
    // The present choice is no change, and the list closes all the same.
    await entry.first().click();
    await list.waitFor({state:"hidden"});
};
/** What is chosen, as a value. */
exports.valueOf = select => select.evaluate(e => e.value);
/** Everything it offers: `{value, label, blocked}`, with the reason behind a blocked name as the closed list shows it. */
exports.offeredBy = select => select.evaluate(e => e.offered.map(o => o.label + (o.blocked ? " (" + o.blocked + ")" : "")));
