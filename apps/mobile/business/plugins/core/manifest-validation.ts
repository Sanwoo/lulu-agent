/**
 * Shared manifest identifier grammar.
 *
 * The topology validator and the marketplace package loader must accept the
 * same ids; keeping the regexes here prevents the two paths from drifting.
 */
export const PLUGIN_ID_RE = /^[a-z0-9][a-z0-9-]{1,47}$/;
export const SERVICE_ID_RE = /^[a-z0-9][a-z0-9-]*\.[a-z0-9][a-z0-9.-]*$/;
