import { IntegrationError, type Connection } from "./issue.js";

const day = 86400000, names: Record<string,string> = {github:"저장소 이름을 소유자/이름으로",gitlab:"프로젝트 이름을 그룹/이름으로"};
/** The filters that a user writes for GitLab, such as `labels=C++&state=opened`. In a form a plus stands for a space, as in
 *  `labels=help+wanted`. That holds between two words. Any other plus belongs to a name. */
export const filtersOf = (text: string) => new URLSearchParams(text.trim().replace(/^\?/,"").replace(/(?<![\p{L}\p{N}])\+|\+(?![\p{L}\p{N}])/gu,"%2B"));
/** `dateOf`: a moment as ISO 8601.
 *  The question for the new issues of one place, latest first. It reaches back a week, so nothing is lost while this computer was off.
 *  `more`: conditions in the language of the service. */
export function createdQuery({kind}: Pick<Connection,"kind">, place: string, more: string, now: number, dateOf: (at: number) => string) {
    const [where,also] = [place.trim(),more.trim()], since = dateOf(now - 7 * day);
    if (!where) throw new IntegrationError("invalid","어느 곳의 새 이슈인지 정하세요. " + (names[kind] ?? "프로젝트 키를") + " 적으세요.");
    if (kind === "github") return ["repo:" + where,also,"created:>=" + since.slice(0,10),"sort:created-desc"].filter(Boolean).join(" ");
    if (kind === "gitlab") return new URLSearchParams([["scope","all"],["state","opened"],...filtersOf(also),["project",where],["created_after",since],["order_by","created_at"],["sort","desc"]]).toString().replaceAll("+","%20");
    if (kind.startsWith("jira")) return ["project = " + JSON.stringify(where),also && "(" + also + ")","created >= -7d"].filter(Boolean).join(" AND ") + " ORDER BY created DESC";
    throw new IntegrationError("unsupported","플러그인으로 연결한 곳의 새 이슈는 아직 시작 조건으로 쓸 수 없습니다.");
}
