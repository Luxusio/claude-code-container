# Windows broker status readiness

Host broker reuse and automatic launch now allow slower native Windows status
observation while preserving owner, protocol, listener and process-generation
verification. The quick health probe keeps its existing default; status and
owner resolution share a longer allowance clamped to the remaining readiness
window. Status timeouts are reported as probe failures instead of unknown
protocol incompatibility. Deterministic tests reproduce a 750ms status reply
and enforce explicit short timeouts. Known ceiling: these fixtures do not
establish acceptance on the user's actual Windows installation.
