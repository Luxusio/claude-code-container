/** The command that gives a cloned machine the size asked for.
 * @param {string} instance @param {{memoryMb?:number,cpus?:number}} size */
export function macosTartSizeArguments(instance, { memoryMb, cpus }) {
    return ["set", instance,
        ...(cpus === undefined ? [] : ["--cpu", String(cpus)]),
        ...(memoryMb === undefined ? [] : ["--memory", String(memoryMb)])];
}
