import type { createContainerExistingLifecycle } from "../../container/application/container-existing-lifecycle.js";
import type { ContainerExistingLifecycleRequest, ContainerReplacementRequest } from "../../container/ports/container-existing-lifecycle.js";

export type Asked<T> = Omit<T, "assertReplacementApproved"> & Partial<Pick<ContainerExistingLifecycleRequest, "assertReplacementApproved">>;
/** A lifecycle whose user agrees to every replacement, unless a test says otherwise. It passes the same object on, because some tests change it meanwhile. */
export const agreed = (app: ReturnType<typeof createContainerExistingLifecycle>) => {
    const yes = <T extends Asked<object>>(request: T) => Object.assign(request, { assertReplacementApproved: request.assertReplacementApproved ?? (() => {}) });
    return { run: (request: Asked<ContainerExistingLifecycleRequest>) => app.run(yes(request)), replace: (request: Asked<ContainerReplacementRequest>) => app.replace(yes(request)) };
};
