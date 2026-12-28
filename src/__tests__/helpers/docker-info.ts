/** What `docker info --format {{json .}}` prints. */
export const dockerInfoAnswer = (system: string, { security = [] as string[], version = undefined as string | undefined } = {}): string => `${JSON.stringify({
    ID: "fixture-engine", ServerVersion: "27.1.1", OperatingSystem: system, SecurityOptions: security, ...(version ? { ClientInfo: { Version: version } } : {}),
})}\n`;
