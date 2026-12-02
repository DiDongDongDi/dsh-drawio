//#region src/client/workspace-root.ts
/** ui-workspace's persisted "which Session is on screen" record. */
const SESSION_SELECTION_KEY = "dsh.sessions.current";
/** Host route listing the registered workspace roots. */
const WORKSPACE_ROOTS_URL = "/dsh-drawio/roots";
/**
* How often to re-read the selection. Poking a snapshot store from another
* package is what broke here, so this does not subscribe to ui-workspace's
* private store: it re-reads the persisted record, which is a localStorage
* getItem plus an object lookup. Session switches are user-paced, so a second
* of latency is invisible.
*/
const POLL_MS = 1e3;
/** Backoff after a failed roots fetch (the host may still be starting). */
const HOST_RETRY_MS = 3e4;
/**
* The workspace the most recent agent activity was attributed to. The SSE
* subscription (client/index.ts) writes it; every store reads it as fallback
* 2. Module scope because the subscription and the board are mounted by
* different halves of the plugin.
*/
let attributedRoot = "";
/** Record the workspace an agent drawio activity event came from. */
function noteActivityRoot(root) {
	if (typeof root !== "string" || root === "") return;
	attributedRoot = root;
}
/** Reset the attributed workspace (tests). */
function resetActivityRoot() {
	attributedRoot = "";
}
/** Resolve, and stay resolved, the workspace root the board browses. */
var WorkspaceRootStore = class {
	deps;
	root = "";
	source = "none";
	listeners = /* @__PURE__ */ new Set();
	timer;
	unsubscribe;
	hostRoot = null;
	hostFetch = null;
	hostNextTry = 0;
	constructor(deps) {
		this.deps = deps;
		this.root = this.resolve();
	}
	/** The workspace root the board should browse ('' when none is known). */
	getSnapshot() {
		return this.root;
	}
	/** Why the current root was chosen. */
	get rootSource() {
		return this.source;
	}
	/** Watch for changes: the Session selection (poll) and the list (cwd arrival). */
	start() {
		if (this.timer !== void 0) return;
		this.timer = setInterval(() => {
			this.refresh();
		}, POLL_MS);
		try {
			this.unsubscribe = this.deps.sessions.subscribe(() => {
				this.refresh();
			});
		} catch {}
	}
	/** Stop watching. */
	dispose() {
		if (this.timer !== void 0) {
			clearInterval(this.timer);
			this.timer = void 0;
		}
		this.unsubscribe?.();
		this.unsubscribe = void 0;
		this.listeners.clear();
	}
	/** Subscribe to root changes (a `useSyncExternalStore` source). */
	subscribe(listener) {
		this.listeners.add(listener);
		return () => {
			this.listeners.delete(listener);
		};
	}
	/** Record the attributed workspace and re-resolve. */
	attributeTo(root) {
		const before = this.activityRoot();
		noteActivityRoot(root);
		if (this.activityRoot() !== before) this.refresh();
	}
	activityRoot() {
		return this.deps.activityRoot?.() ?? attributedRoot;
	}
	/** Recompute; notify only when the resolved root actually moved. */
	refresh() {
		if (this.timer !== void 0 && this.deps.isVisible?.() === false) return;
		const next = this.resolve();
		if (next === this.root) return;
		this.root = next;
		for (const listener of [...this.listeners]) try {
			listener();
		} catch {}
	}
	resolve() {
		const session = this.sessionRoot();
		if (session !== "") {
			this.source = "session";
			return session;
		}
		if (this.activityRoot() !== "") {
			this.source = "activity";
			return this.activityRoot();
		}
		if (this.hostRoot !== null) {
			this.source = this.hostRoot === "" ? "none" : "host";
			return this.hostRoot;
		}
		this.fetchHostRoot();
		this.source = "none";
		return "";
	}
	/** `cwd` of the Session the user has on screen, per the persisted record. */
	sessionRoot() {
		let id;
		try {
			const raw = this.readSelection();
			if (raw !== null && raw !== "") {
				const parsed = JSON.parse(raw);
				if (typeof parsed.sessionId === "string" && parsed.sessionId !== "") id = parsed.sessionId;
			}
		} catch {}
		if (id === void 0) return "";
		try {
			const cwd = this.deps.sessions.getSnapshot().byId[id]?.cwd;
			return typeof cwd === "string" ? cwd : "";
		} catch {
			return "";
		}
	}
	readSelection() {
		if (this.deps.readSelection !== void 0) return this.deps.readSelection();
		if (typeof localStorage === "undefined") return null;
		return localStorage.getItem(SESSION_SELECTION_KEY);
	}
	/** Ask the host for its registered roots: one shot, retried on a backoff. */
	fetchHostRoot() {
		if (this.hostFetch !== null) return;
		const now = this.deps.now?.() ?? Date.now();
		if (now < this.hostNextTry) return;
		this.hostNextTry = now + HOST_RETRY_MS;
		this.hostFetch = (async () => {
			try {
				const roots = await this.fetchRoots();
				this.hostRoot = roots.length === 1 ? roots[0] : "";
			} catch {
				this.hostRoot = null;
			}
			this.hostFetch = null;
			this.refresh();
		})();
	}
	async fetchRoots() {
		if (this.deps.fetchRoots !== void 0) return this.deps.fetchRoots();
		const response = await fetch(WORKSPACE_ROOTS_URL, { headers: { accept: "application/json" } });
		if (!response.ok) throw new Error(`roots ${response.status}`);
		const roots = (await response.json()).value?.roots;
		return Array.isArray(roots) ? roots.filter((r) => typeof r === "string" && r !== "") : [];
	}
};
//#endregion
export { SESSION_SELECTION_KEY, WORKSPACE_ROOTS_URL, WorkspaceRootStore, noteActivityRoot, resetActivityRoot };
