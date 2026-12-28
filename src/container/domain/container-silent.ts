/** The container exists, but no program can be started in it now. The message tells the person why and what to do. */
export class ContainerSilentError extends Error {
    override name = "ContainerSilentError";
}
