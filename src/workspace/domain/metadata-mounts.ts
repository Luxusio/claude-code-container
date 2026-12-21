/** Only the primary path needs an index and writable per-checkout state.
 * Aliases (including a containing repository exposing a submodule) must
 * never expose the host registration as a writable file. */
export interface LinkedCheckout {
    gitFile: string;
    checkoutLink: string;
    registrations: string;
    management: string;
    activeRegistration: string;
    compatibility: string;
    commonPointer: string;
    registrationAliases: readonly string[];
}

export function metadataMounts(checkout: LinkedCheckout) {
    const protect = (hostPath: string, containerPath: string) => ({ hostPath, containerPath, readonly: true });
    const active = checkout.activeRegistration;
    return [
        protect(checkout.gitFile, checkout.checkoutLink),
        ...checkout.registrationAliases.map(path => protect(checkout.registrations, path)),
        { hostPath: checkout.management, containerPath: active, readonly: false },
        protect(checkout.compatibility, active + "/gitdir"),
        protect(checkout.compatibility, active + "/.ccc-container-gitdir"),
        protect(checkout.commonPointer, active + "/commondir"),
    ];
}
