/** Parent lineage is not a subagent discriminator: ordinary forks may have it. */
export function isMainMemorySession(session) {
  return Boolean(session && typeof session.id === 'string' && session.id &&
    session.header && typeof session.header === 'object' &&
    session.header.origin === undefined)
}

/** Enforce ownership at execution, including nested PTC dispatches. */
export function assertMainMemoryWriter(exec) {
  const session = exec?.agent?.session
  if (isMainMemorySession(session)) return
  const child = session?.header?.origin === 'subagent'
  const error = new Error(child
    ? 'MEMORY_SUBAGENT_DENIED: only the main session may write long-term memory; return candidate findings to the parent instead.'
    : 'MEMORY_SESSION_REQUIRED: a verified main-session execution context is required; no memory files were changed.')
  error.code = child ? 'MEMORY_SUBAGENT_DENIED' : 'MEMORY_SESSION_REQUIRED'
  throw error
}
