import type { Scope } from "./contract";
import type { Project, Session } from "./store";
import { folderName } from "./dom";
import { placeOfCheckout } from "./family";

/** Where a session works, beside its name. This computer is the usual place and is not named: the dialog of a new session says
 *  what that allows. */
export function placeOf(s: Session, p: Project) {
    const checkout = p.checkouts.find(c => c.id === s.refs.cwdRef), {environment = "local",profile} = s.refs, own = s.source === "ccc";
    const others = p.checkouts.filter(c => c !== checkout && s.refs.checkouts?.includes(c.id));
    const place = placeOfCheckout(p,checkout?.id), folder = checkout && (place?.text ?? folderName(checkout.path)), named = !p.loose && folder && (folder !== p.name || others.length);
    return {
        text:[!p.loose && p.name,own && (environment === "docker" ? "Docker" : environment !== "local" && environment),
            own && profile !== "default" && profile,named && folder + (others.length ? " 외 " + others.length + "개 폴더" : ""),
            place?.branch !== place?.text && place?.branch,
            // It is not in the list on the left, so nothing else tells.
            s.completed && "보관됨"].filter(Boolean).join(" · "),
        title:checkout ? [checkout,...others].map(c => c.path).join("\n") : "",
    };
}
/** The folder and the container of a session, for the panels that can do something about them. */
export const scopeOf = ({project,refs:{cwdRef,environment,profile}}: Session): Scope =>
    ({project,checkout:cwdRef,...(environment === "docker" && profile ? {profile} : {})});
