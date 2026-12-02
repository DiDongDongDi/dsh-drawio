//#region src/client/prefs.ts
/**
* Per-browser 画板 preferences.
*
* The only preference so far is whether agent drawing activity may reveal the
* board. It has two layers, and the precedence is the point:
*
* 1. **The user's own toggle** (the board's toolbar button), persisted in
*    `localStorage` — survives reloads, applies instantly, no host restart.
* 2. **The host's `boardAutoOpen` config**, fetched once over
*    `/dsh-drawio/config` — sets the default for a browser that never touched
*    the toggle. Default is off: an unprompted panel that returns every time
*    the agent touches a diagram fights the user who just closed it.
*
* The decision reads the store on every event instead of caching it, so a
* toggle click takes effect for the very next diagram (no subscription
* plumbing between the board's React tree and the SSE consumer).
*
* Pure module: the storage is injectable, so the node test suite exercises the
* precedence without a DOM.
*
* @module dsh-drawio/client/prefs
*/
/** `localStorage` key holding the user's override ('on' / 'off'). */
const AUTO_OPEN_STORAGE_KEY = "dsh-drawio:board-auto-open";
/** The host's configured default, or undefined until `/dsh-drawio/config` answers. */
let hostAutoOpen;
/** Record the host default (called once when the config route answers). */
function setHostAutoOpen(value) {
	hostAutoOpen = value;
}
/** The host default as currently known (undefined before the fetch settles). */
function hostAutoOpenDefault() {
	return hostAutoOpen;
}
/** The page's `localStorage`, or undefined where there is none (SSR, tests). */
function defaultStorage() {
	try {
		return typeof localStorage === "undefined" ? void 0 : localStorage;
	} catch {
		return;
	}
}
/** The user's stored override: true / false / undefined when never set. */
function storedAutoOpen(storage) {
	const store = storage ?? defaultStorage();
	if (store === void 0) return void 0;
	try {
		const raw = store.getItem(AUTO_OPEN_STORAGE_KEY);
		if (raw === "on") return true;
		if (raw === "off") return false;
	} catch {}
}
/**
* Whether the board may reveal itself: the user's override when set, else the
* host default, else off.
*/
function autoOpenEnabled(storage) {
	return storedAutoOpen(storage) ?? hostAutoOpen ?? false;
}
/** Persist the user's override (the toolbar toggle). */
function storeAutoOpen(value, storage) {
	const store = storage ?? defaultStorage();
	if (store === void 0) return;
	try {
		store.setItem(AUTO_OPEN_STORAGE_KEY, value ? "on" : "off");
	} catch {}
}
//#endregion
export { AUTO_OPEN_STORAGE_KEY, autoOpenEnabled, hostAutoOpenDefault, setHostAutoOpen, storeAutoOpen, storedAutoOpen };
