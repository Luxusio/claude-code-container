import { folderMark, isMark, isMarked } from "./container/adapters/folder-mark.js";
import { readCccConfig, updateCccConfig } from "./home-layout.js";
import { getProjectId } from "./utils.js";

/** Folders whose containers get the host's Docker socket, by the ID that also names their container. Earlier versions kept only the path. */
const setting = "dockerAccess";
const chosen = () => {
    const folders = readCccConfig()[setting];
    return folders && typeof folders === "object" && !Array.isArray(folders) ? folders as Record<string,unknown> : {};
};

/** For every folder, whatever is chosen for it. */
export const hostSocketAlways = () => process.env.CCC_DOCKER_SOCKET === "1";
/** Containers get the host's Docker socket only if the user asks for it. It gives full control over the host.
 *  Without this setting no new work starts in a container that has it. Only files of the host say it, never one of the project. */
export function hostSocketAllowed(folder: string) {
    if (hostSocketAlways()) return true;
    const all = chosen(), id = getProjectId(folder);
    if (!Object.hasOwn(all,id)) return false;
    const choice = all[id];
    if (isMark(choice)) return isMarked(folder,choice);
    // The choice of an earlier version holds for the folder that is there now, and from now on only for that one.
    allowHostSocket(folder,true);
    return true;
}
/** Whether any container may have it. */
export const hostSocketUsed = () => hostSocketAlways() || Object.keys(chosen()).length > 0;

/** A container that is there already keeps what it has until it is replaced. */
export function allowHostSocket(folder: string, allowed: boolean) {
    updateCccConfig(config => {
        const {[getProjectId(folder)]:_before,...others} = chosen();
        const folders = allowed ? {...others,[getProjectId(folder)]:{path:folder,...folderMark(folder)}} : others;
        if (Object.keys(folders).length) config[setting] = folders;
        else delete config[setting];
    });
}

/** Stands before the real `docker` in a container and says why it cannot work, for the user and for an agent. */
export const dockerNote = `#!/bin/sh
# ccc-docker-note
if [ -S /var/run/docker.sock ] || [ -n "$DOCKER_HOST$DOCKER_CONTEXT" ]; then exec /usr/bin/docker "$@"; fi
/usr/bin/docker "$@"
code=$?
if [ "$code" -ne 0 ]; then cat >&2 <<'NOTE'

[ccc] Docker is turned off in this container. With it, everything in here could reach all files of the computer.
Only the user can turn it on, outside of this container, for projects they trust:
  - in CCC: 계정 및 설정 > 고급 > 실행 환경 > 컨테이너에서 Docker 사용
  - or in a terminal of the computer, in the folder of the project: ccc docker-access on
The container has to be replaced after that. Files outside of the project are lost with it.
NOTE
fi
exit "$code"
`;
/** Leaves a \`docker\` alone that somebody else put there. */
export const dockerNoteInstall = 'f=/usr/local/bin/docker; [ -x /usr/bin/docker ] || exit 0; '
    + 'if [ -e "$f" ] || [ -L "$f" ]; then grep -q "^# ccc-docker-note$" "$f" || exit 0; fi; '
    + 'printf %s "$1" > "$f.ccc-new" && chmod 755 "$f.ccc-new" && mv -f "$f.ccc-new" "$f"';
