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
/** `localStorage` key holding the last opened file per session / workspace root. */
const LAST_OPENED_STORAGE_KEY = "dsh-drawio:last-opened";
const MAX_STORED_ENTRIES = 100;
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
function emptyLastOpenedStore() {
	return {
		bySession: {},
		byRoot: {}
	};
}
function parseLastOpenedStore(raw) {
	if (raw === null || raw === "") return emptyLastOpenedStore();
	try {
		const parsed = JSON.parse(raw);
		if (typeof parsed !== "object" || parsed === null) return emptyLastOpenedStore();
		const record = parsed;
		const bySession = {};
		if (typeof record.bySession === "object" && record.bySession !== null) for (const [sid, entry] of Object.entries(record.bySession)) {
			if (sid === "" || typeof entry !== "object" || entry === null) continue;
			const item = entry;
			if (typeof item.root === "string" && item.root !== "" && typeof item.path === "string" && item.path !== "") bySession[sid] = {
				root: item.root,
				path: item.path
			};
		}
		const byRoot = {};
		if (typeof record.byRoot === "object" && record.byRoot !== null) {
			for (const [root, path] of Object.entries(record.byRoot)) if (root !== "" && typeof path === "string" && path !== "") byRoot[root] = path;
		}
		return {
			bySession,
			byRoot
		};
	} catch {
		return emptyLastOpenedStore();
	}
}
function trimMap(map, maxEntries) {
	const keys = Object.keys(map);
	if (keys.length <= maxEntries) return map;
	const trimmed = {};
	for (const key of keys.slice(keys.length - maxEntries)) trimmed[key] = map[key];
	return trimmed;
}
function loadLastOpenedStore(storage) {
	const store = storage === void 0 ? defaultStorage() : storage;
	if (store === null || store === void 0) return emptyLastOpenedStore();
	try {
		return parseLastOpenedStore(store.getItem(LAST_OPENED_STORAGE_KEY));
	} catch {
		return emptyLastOpenedStore();
	}
}
function saveLastOpenedStore(data, storage) {
	const store = storage === void 0 ? defaultStorage() : storage;
	if (store === null || store === void 0) return;
	try {
		store.setItem(LAST_OPENED_STORAGE_KEY, JSON.stringify({
			bySession: trimMap(data.bySession, MAX_STORED_ENTRIES),
			byRoot: trimMap(data.byRoot, MAX_STORED_ENTRIES)
		}));
	} catch {}
}
/**
* Read the last opened diagram path for a board scope.
*
* When `sessionId` is provided, only that session's entry for the same `root`
* is returned so separate sessions in the same workspace do not bleed into
* each other. Without `sessionId`, falls back to the per-root entry.
*/
function readLastOpenedFile(scope, storage) {
	if (scope.root === "") return null;
	const data = loadLastOpenedStore(storage);
	if (typeof scope.sessionId === "string" && scope.sessionId !== "") {
		const entry = data.bySession[scope.sessionId];
		if (entry !== void 0 && entry.root === scope.root) return entry.path;
		return null;
	}
	return data.byRoot[scope.root] ?? null;
}
/** Remember the last opened diagram path for this board scope. */
function storeLastOpenedFile(scope, storage) {
	if (scope.root === "" || scope.path === "") return;
	const data = loadLastOpenedStore(storage);
	if (typeof scope.sessionId === "string" && scope.sessionId !== "") {
		delete data.bySession[scope.sessionId];
		data.bySession[scope.sessionId] = {
			root: scope.root,
			path: scope.path
		};
	}
	delete data.byRoot[scope.root];
	data.byRoot[scope.root] = scope.path;
	saveLastOpenedStore(data, storage);
}
/**
* Clear the remembered file for this board scope (e.g. when the file is
* deleted or confirmed missing on disk). When `path` is supplied, only clears
* entries matching that exact path.
*/
function clearLastOpenedFile(scope, storage) {
	if (scope.root === "") return;
	const data = loadLastOpenedStore(storage);
	let changed = false;
	if (typeof scope.sessionId === "string" && scope.sessionId !== "") {
		const entry = data.bySession[scope.sessionId];
		if (entry !== void 0 && entry.root === scope.root && (scope.path === void 0 || entry.path === scope.path)) {
			delete data.bySession[scope.sessionId];
			changed = true;
		}
	}
	const rootPath = data.byRoot[scope.root];
	if (rootPath !== void 0 && (scope.path === void 0 || rootPath === scope.path)) {
		delete data.byRoot[scope.root];
		changed = true;
	}
	if (changed) saveLastOpenedStore(data, storage);
}
//#endregion
export { AUTO_OPEN_STORAGE_KEY, LAST_OPENED_STORAGE_KEY, autoOpenEnabled, clearLastOpenedFile, hostAutoOpenDefault, readLastOpenedFile, setHostAutoOpen, storeAutoOpen, storeLastOpenedFile, storedAutoOpen };
