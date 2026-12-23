const prefix = '/settings/move-in/dry-run/';
export const dryRunPath = (id: string) => prefix + id;
/** The dry run an address opens, or null on every other page. */
export const openDryRun = (path: string) => path.startsWith(prefix) ? path.slice(prefix.length).replace(/\/$/, '') : null;
