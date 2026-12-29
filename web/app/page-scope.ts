import type { Scope } from "./contract";
import { keepScope, normalizeScope, sameScope, scopeKept, stateWithScope } from "./last";
import type { Store } from "./store";

/** Coordinates page-level history scopes (`history.state`) and one-shot open orders (`create`, `list`)
 *  so browser Back restores the user's chosen place without replaying one-shot commands. */
export function createPageScope(store: Pick<Store,"view" | "isFresh" | "show">, isSetting: (id: string) => boolean) {
    let forceScope = false;
    let pending: {page: string; scope: Scope} | undefined;
    return {
        onPopState() {
            forceScope = true;
            pending = undefined;
        },
        open(panel: string, scope?: Scope, replace = false) {
            const stored = normalizeScope(scope);
            const current = store.view();
            const samePage = "page" in current && current.page === panel;
            if (scope !== undefined) {
                forceScope = true;
                pending = {page:isSetting(panel) ? "settings" : panel,scope};
            }
            if (replace) return store.show({page:panel},true,stateWithScope(stored));
            if (samePage && !store.isFresh()) {
                if (scope !== undefined && !sameScope(scopeKept(),stored)) keepScope(stored,true);
                return store.show({page:panel});
            }
            return store.show({page:panel},false,stored !== undefined ? stateWithScope(stored) : null);
        },
        take(shownPage: string | undefined): {scope: Scope; ask: boolean} {
            const ask = forceScope;
            forceScope = false;
            const explicit = pending && pending.page === shownPage ? pending.scope : undefined;
            if (shownPage !== undefined) pending = undefined;
            const kept = "page" in store.view() ? scopeKept() ?? {} : {};
            return {scope:explicit ?? kept,ask};
        },
        needsPopDraw(): boolean {
            if (forceScope && "page" in store.view()) return true;
            forceScope = false;
            return false;
        },
    };
}
