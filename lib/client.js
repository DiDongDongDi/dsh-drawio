window.__ModuleLoader__.load({
	id: "@imrocchan/dsh-drawio",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		let react = require("react");
		let react_jsx_runtime = require("react/jsx-runtime");
		//#region src/client/events.ts
		/** Open the EventSource; returns a disposer. */
		function subscribeDrawioEvents(onActivity) {
			const source = new EventSource("/dsh-drawio/events");
			const pageLoadAt = Date.now();
			let openCount = 0;
			source.onopen = () => {
				openCount += 1;
			};
			source.onmessage = (event) => {
				try {
					const parsed = JSON.parse(event.data);
					const stale = typeof parsed.time === "number" && parsed.time < pageLoadAt;
					if (openCount > 1 && stale) return;
					onActivity({
						activity: parsed,
						replay: stale
					});
				} catch {}
			};
			return () => {
				source.close();
			};
		}
		//#endregion
		//#region src/client/open-queue.ts
		const queue = [];
		const listeners$1 = /* @__PURE__ */ new Set();
		/**
		* Remember (and notify) a file to open.
		* @param edit - also open the official editor (markdown image preview).
		* @param sessionId - owning session id, when known.
		*/
		function queueOpenPath(path, root, edit = false, sessionId) {
			const target = { path };
			if (typeof root === "string" && root !== "") target.root = root;
			if (typeof sessionId === "string" && sessionId !== "") target.sessionId = sessionId;
			if (edit) target.edit = true;
			queue.push(target);
			if (queue.length > 20) queue.shift();
			for (const listener of listeners$1) try {
				listener(target);
			} catch {}
		}
		/**
		* Take queued targets (oldest first). When a predicate is provided, only
		* matching targets are removed and returned so other sessions keep theirs.
		*/
		function drainOpenPaths(predicate) {
			if (predicate === void 0) return queue.splice(0);
			const matched = [];
			for (let i = 0; i < queue.length;) {
				const entry = queue[i];
				if (predicate(entry)) {
					matched.push(entry);
					queue.splice(i, 1);
				} else i += 1;
			}
			return matched;
		}
		/** React to live open-path events (returns the disposer). */
		function subscribeOpenPath(listener) {
			listeners$1.add(listener);
			return () => {
				listeners$1.delete(listener);
			};
		}
		//#endregion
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
		/**
		* Whether an activity event belongs to the target session (or one of its
		* subagent descendants).
		*
		* Activities without a `sessionId` (for example, filesystem polling from
		* `DiagramWatchService`) cannot be attributed to a specific conversation and
		* therefore never match — preventing unrelated sessions from popping open.
		*/
		function isActivityForSession(activitySessionId, targetSessionId, sessionsById) {
			if (typeof activitySessionId !== "string" || activitySessionId === "") return false;
			if (typeof targetSessionId !== "string" || targetSessionId === "") return false;
			if (activitySessionId === targetSessionId) return true;
			if (sessionsById === void 0) return false;
			const seen = /* @__PURE__ */ new Set([activitySessionId]);
			let cursor = activitySessionId;
			while (cursor !== void 0) {
				const entry = sessionsById[cursor];
				if (entry === void 0 || entry.origin !== "subagent") return false;
				const parentId = entry.parentId;
				if (typeof parentId !== "string" || parentId === "" || seen.has(parentId)) return false;
				if (parentId === targetSessionId) return true;
				seen.add(parentId);
				cursor = parentId;
			}
			return false;
		}
		/**
		* Decide whether one activity event may reveal the board.
		* @param input - whether the reveal is enabled, whether the event is replay,
		*   the current viewport width, and whether the activity belongs to the
		*   currently mounted session.
		* @returns true when the board may open itself.
		*/
		function shouldAutoOpen(input) {
			if (!input.enabled) return false;
			if (input.replay) return false;
			if (input.sessionMatches === false) return false;
			return input.viewportWidth > 767;
		}
		//#endregion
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
		//#region src/client/locales.ts
		/**
		* dsh-drawio surface copy (zh/en).
		*
		* @module dsh-drawio/client/locales
		*/
		const ZH = {
			"entry.label": "Drawio 画板",
			"tab.title": "Drawio 画板",
			"tab.guideTitle": "Drawio 画板",
			"tab.guideDesc": "在右侧栏查看、编辑与实时渲染工作区的 drawio 图表；AI 改图时自动跟随。",
			"header.open": "打开画板",
			"header.collapse": "收起右侧栏",
			"header.aria": "在右侧栏打开 Drawio 画板",
			"close.label": "关闭画板",
			"close.tip": "关闭画板标签页，回到对话",
			"panel.title": "Drawio 画板",
			"panel.subtitle": "工作区图表 · 实时渲染",
			"panel.noRoot": "未打开项目工作区，请先打开一个会话项目。",
			"files.empty": "未找到 .drawio / .xml 图表文件",
			"files.loading": "加载中…",
			"files.refresh": "刷新列表",
			"files.toggle": "文件",
			"files.tip": "显示/隐藏工作区文件列表",
			"editor.placeholder": "在此粘贴或编辑 drawio XML（mxfile / mxGraphModel）…",
			"editor.newFile": "新建空白图",
			"action.render": "渲染",
			"action.save": "保存到项目",
			"action.saveAs": "另存为…",
			"action.delete": "删除",
			"delete.tip": "删除当前图表文件",
			"delete.fileTip": "删除 {path}",
			"delete.confirmTitle": "确认删除文件",
			"delete.confirmBody": "确定要永久删除「{path}」吗？此操作无法撤销。",
			"delete.confirmOk": "确认删除",
			"delete.confirmCancel": "取消",
			"delete.busy": "删除中…",
			"delete.ok": "已删除 {path}",
			"delete.err": "删除失败",
			"action.exportPng": "导出 PNG",
			"action.copySvg": "复制 SVG",
			"action.quotePath": "引用到对话",
			"action.copyPath": "复制路径",
			"path.quoteTip": "将当前文件绝对路径作为引用添加到会话输入框",
			"path.copyTip": "复制当前文件的绝对路径",
			"path.copied": "路径已复制",
			"path.quoted": "已添加到会话输入框",
			"path.quoteErr": "无法添加到会话输入框",
			"action.copyWiki": "复制 ![[]]",
			"wiki.tip": "保存为 .drawio.svg 并复制 Obsidian 嵌入，粘贴到 Markdown 光标处",
			"wiki.copied": "已复制 ![[{name}]]",
			"wiki.err": "无法写入图片目录",
			"wiki.empty": "当前没有可保存的图",
			"action.editor": "在编辑器中打开",
			"action.source": "源码",
			"source.tip": "显示/隐藏 XML 源码",
			"action.editorClose": "关闭编辑器",
			"action.reload": "重新加载",
			"editor.externalReload": "检测到外部修改，已刷新编辑器",
			"follow.on": "自动跟随:开",
			"follow.off": "自动跟随:关",
			"follow.tip": "AI 改动文件时自动刷新预览/编辑器",
			"follow.synced": "已同步 AI 改动",
			"autosave.on": "自动保存:开",
			"autosave.off": "自动保存:关",
			"autosave.tip": "每 5 秒自动保存画板改动到项目",
			"autosave.ok": "已自动保存",
			"reveal.on": "自动弹出:开",
			"reveal.off": "自动弹出:关",
			"reveal.tip": "AI 改图时是否自动打开右侧栏的画板（仅本浏览器记住）",
			"save.nameHint": "文件名（.drawio.svg）",
			"save.placeholder": "diagram.drawio.svg",
			"save.busy": "保存中…",
			"save.ok": "已保存",
			"save.err": "保存失败",
			"save.svgExportFailed": "无法把图写回 SVG，原文件未改动",
			"render.err": "渲染失败",
			"parse.err": "XML 解析错误",
			"preview.stats": "节点 {vertices} · 连线 {edges}",
			"preview.empty": "点「新建空白图」直接画，或从左侧选择一个文件。",
			"editor.draftHint": "可直接拖拽图形，画完点「保存到项目」",
			"preview.pending": "渲染中…",
			"export.done": "PNG 已导出",
			"export.err": "导出失败",
			"copied": "SVG 已复制",
			"zoom.in": "放大",
			"zoom.out": "缩小",
			"zoom.fit": "适应",
			"zoom.tip": "Ctrl/⌘ + 滚轮可在光标处缩放",
			"popout.open": "独立页面",
			"popout.tip": "在新标签页打开全屏 drawio 编辑器",
			"popback.done": "已弹回画板"
		};
		const EN = {
			"entry.label": "Drawio Board",
			"tab.title": "Drawio Board",
			"tab.guideTitle": "Drawio Board",
			"tab.guideDesc": "View, edit and live-render the workspace drawio diagrams in the right Sidebar; follows the agent as it draws.",
			"header.open": "Open the board",
			"header.collapse": "Collapse the Sidebar",
			"header.aria": "Open the Drawio board in the right Sidebar",
			"close.label": "Close board",
			"close.tip": "Close the board tab and go back to the conversation",
			"panel.title": "Drawio Board",
			"panel.subtitle": "Workspace diagrams · live render",
			"panel.noRoot": "No project workspace open — open a session project first.",
			"files.empty": "No .drawio / .xml diagram files found",
			"files.loading": "Loading…",
			"files.refresh": "Refresh",
			"files.toggle": "Files",
			"files.tip": "Toggle workspace file list",
			"editor.placeholder": "Paste or edit drawio XML (mxfile / mxGraphModel) here…",
			"editor.newFile": "New blank diagram",
			"action.render": "Render",
			"action.save": "Save to project",
			"action.saveAs": "Save as…",
			"action.delete": "Delete",
			"delete.tip": "Delete current diagram file",
			"delete.fileTip": "Delete {path}",
			"delete.confirmTitle": "Confirm file deletion",
			"delete.confirmBody": "Permanently delete \"{path}\"? This cannot be undone.",
			"delete.confirmOk": "Delete",
			"delete.confirmCancel": "Cancel",
			"delete.busy": "Deleting…",
			"delete.ok": "Deleted {path}",
			"delete.err": "Delete failed",
			"action.exportPng": "Export PNG",
			"action.copySvg": "Copy SVG",
			"action.quotePath": "Cite in chat",
			"action.copyPath": "Copy path",
			"path.quoteTip": "Add current file absolute path to chat input",
			"path.copyTip": "Copy current file absolute path",
			"path.copied": "Path copied",
			"path.quoted": "Added to chat input",
			"path.quoteErr": "Could not add to chat input",
			"action.copyWiki": "Copy ![[]]",
			"wiki.tip": "Save a .drawio.svg and copy an Obsidian embed to paste into Markdown",
			"wiki.copied": "Copied ![[{name}]]",
			"wiki.err": "Could not write the image directory",
			"wiki.empty": "There is no diagram to save",
			"action.editor": "Open in editor",
			"action.source": "Source",
			"source.tip": "Toggle XML source",
			"action.editorClose": "Close editor",
			"action.reload": "Reload",
			"editor.externalReload": "External change detected, editor reloaded",
			"follow.on": "Follow:ON",
			"follow.off": "Follow:OFF",
			"follow.tip": "Auto-refresh preview/editor when the agent changes files",
			"follow.synced": "Synced agent changes",
			"autosave.on": "AutoSave:ON",
			"autosave.off": "AutoSave:OFF",
			"autosave.tip": "Auto-save diagram changes every 5s",
			"autosave.ok": "Auto-saved",
			"reveal.on": "Popup:ON",
			"reveal.off": "Popup:OFF",
			"reveal.tip": "Open the board in the right Sidebar automatically when the agent draws (remembered in this browser only)",
			"save.nameHint": "File name (.drawio.svg)",
			"save.placeholder": "diagram.drawio.svg",
			"save.busy": "Saving…",
			"save.ok": "Saved",
			"save.err": "Save failed",
			"save.svgExportFailed": "Could not write the diagram back into the SVG, so the file was left unchanged",
			"render.err": "Render failed",
			"parse.err": "XML parse error",
			"preview.stats": "{vertices} vertices · {edges} edges",
			"preview.empty": "Click New blank diagram to start drawing, or pick a file from the list.",
			"editor.draftHint": "Drag shapes onto the canvas, then Save to project",
			"preview.pending": "Rendering…",
			"export.done": "PNG exported",
			"export.err": "Export failed",
			"copied": "SVG copied",
			"zoom.in": "Zoom in",
			"zoom.out": "Zoom out",
			"zoom.fit": "Fit",
			"zoom.tip": "Ctrl/⌘ + wheel zooms at the cursor",
			"popout.open": "Standalone",
			"popout.tip": "Open the full-screen drawio editor in its own tab",
			"popback.done": "Popped back to the board"
		};
		//#endregion
		//#region src/client/i18n.ts
		/**
		* 画板 surface copy lookup (mirrors the toolbox i18n helper).
		*
		* @module dsh-drawio/client/i18n
		*/
		const DICTS = {
			zh: ZH,
			en: EN
		};
		/** The current UI language (document lang or zh fallback). */
		function currentLang() {
			return typeof document !== "undefined" && document.documentElement.lang === "en" ? "en" : "zh";
		}
		/** Look up one copy string, substituting {placeholders}. */
		function lookup(lang, key, params = {}) {
			let text = DICTS[lang][key] ?? DICTS.zh[key] ?? key;
			for (const [name, value] of Object.entries(params)) text = text.replaceAll(`{${name}}`, String(value));
			return text;
		}
		/** Look up in the current UI language. */
		function t(key, params = {}) {
			return lookup(currentLang(), key, params);
		}
		//#endregion
		//#region src/translate.ts
		const ENTITIES = {
			amp: "&",
			lt: "<",
			gt: ">",
			quot: "\"",
			apos: "'",
			nbsp: "\xA0"
		};
		/** Decode one XML text/attribute value (named + numeric entities). */
		function decodeXmlEntities(value) {
			if (value.indexOf("&") === -1) return value;
			return value.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]*);/g, (match, body) => {
				if (body.startsWith("#x") || body.startsWith("#X")) {
					const code = Number.parseInt(body.slice(2), 16);
					return Number.isFinite(code) ? String.fromCodePoint(code) : match;
				}
				if (body.startsWith("#")) {
					const code = Number.parseInt(body.slice(1), 10);
					return Number.isFinite(code) ? String.fromCodePoint(code) : match;
				}
				return ENTITIES[body] ?? match;
			});
		}
		/** A small recursive-descent XML parser: elements, attributes, CDATA, comments, prolog. */
		function parseXml(input) {
			const src = input.replace(/^\uFEFF/, "");
			let pos = 0;
			const error = (message) => {
				const line = src.slice(0, pos).split("\n").length;
				throw new Error(`XML parse error at line ${line}: ${message}`);
			};
			const skipMisc = () => {
				for (;;) {
					while (pos < src.length && /\s/.test(src[pos] ?? "")) pos += 1;
					if (src.startsWith("<?", pos)) {
						const end = src.indexOf("?>", pos + 2);
						if (end === -1) error("unterminated processing instruction");
						pos = end + 2;
						continue;
					}
					if (src.startsWith("<!--", pos)) {
						const end = src.indexOf("-->", pos + 4);
						if (end === -1) error("unterminated comment");
						pos = end + 3;
						continue;
					}
					if (src.startsWith("<!DOCTYPE", pos) || src.startsWith("<!doctype", pos)) {
						let depth = 0;
						for (;;) {
							const ch = src[pos];
							if (ch === void 0) error("unterminated doctype");
							if (ch === "<") depth += 1;
							if (ch === ">" && depth === 1) {
								pos += 1;
								break;
							}
							if (ch === ">") depth -= 1;
							pos += 1;
						}
						continue;
					}
					break;
				}
			};
			const readName = () => {
				const start = pos;
				while (pos < src.length && /[A-Za-z0-9_:.-]/.test(src[pos] ?? "")) pos += 1;
				if (pos === start) error("expected a name");
				return src.slice(start, pos);
			};
			const skipSpace = () => {
				while (pos < src.length && /\s/.test(src[pos] ?? "")) pos += 1;
			};
			const readAttrs = () => {
				const attrs = {};
				for (;;) {
					skipSpace();
					const ch = src[pos];
					if (ch === void 0 || ch === ">" || ch === "/") return attrs;
					const name = readName();
					skipSpace();
					if (src[pos] !== "=") error(`attribute ${name} missing '='`);
					pos += 1;
					skipSpace();
					const quote = src[pos];
					if (quote !== "\"" && quote !== "'") error(`attribute ${name} missing quote`);
					pos += 1;
					const start = pos;
					while (pos < src.length && src[pos] !== quote) pos += 1;
					if (src[pos] !== quote) error(`unterminated attribute ${name}`);
					attrs[name] = decodeXmlEntities(src.slice(start, pos));
					pos += 1;
				}
			};
			const parseElement = () => {
				if (src[pos] !== "<") error("expected element");
				pos += 1;
				if (src.startsWith("![CDATA[", pos)) {
					const end = src.indexOf("]]>", pos + 9);
					if (end === -1) error("unterminated CDATA");
					const text = src.slice(pos + 9, end);
					pos = end + 3;
					return {
						name: "#cdata",
						attrs: {},
						children: [],
						text
					};
				}
				const name = readName();
				const attrs = readAttrs();
				if (src.startsWith("/>", pos)) {
					pos += 2;
					return {
						name,
						attrs,
						children: [],
						text: ""
					};
				}
				if (src[pos] !== ">") error(`malformed open tag <${name}>`);
				pos += 1;
				const children = [];
				let text = "";
				for (;;) {
					if (pos >= src.length) error(`unclosed element <${name}>`);
					if (src.startsWith("</", pos)) {
						pos += 2;
						const closeName = readName();
						skipSpace();
						if (src[pos] !== ">") error("malformed close tag");
						pos += 1;
						if (closeName !== name) error(`mismatched close tag </${closeName}> for <${name}>`);
						return {
							name,
							attrs,
							children,
							text
						};
					}
					if (src.startsWith("<![CDATA[", pos)) {
						const node = parseElement();
						children.push(node);
						text += node.text;
						continue;
					}
					if (src.startsWith("<!--", pos)) {
						const end = src.indexOf("-->", pos + 4);
						if (end === -1) error("unterminated comment");
						pos = end + 3;
						continue;
					}
					if (src[pos] === "<") {
						children.push(parseElement());
						continue;
					}
					const start = pos;
					while (pos < src.length && src[pos] !== "<") pos += 1;
					text += decodeXmlEntities(src.slice(start, pos));
				}
			};
			skipMisc();
			const root = parseElement();
			skipMisc();
			return root;
		}
		/** Split a drawio style string into key/value pairs. */
		function parseStyle(raw) {
			const out = {};
			if (raw === "") return out;
			for (const part of raw.split(";")) {
				if (part === "") continue;
				const eq = part.indexOf("=");
				if (eq === -1) out[part] = "1";
				else out[part.slice(0, eq)] = part.slice(eq + 1);
			}
			return out;
		}
		const toNumber = (value, fallback) => {
			if (value === void 0 || value === "") return fallback;
			const n = Number(value);
			return Number.isFinite(n) ? n : fallback;
		};
		/** Index every cell into a flat map; return the renderable cells (all except layer markers). */
		function indexDiagram(root, notes) {
			const byId = /* @__PURE__ */ new Map();
			const visit = (node, parentId) => {
				if (node.name !== "mxCell") {
					for (const child of node.children) visit(child, parentId);
					return null;
				}
				const attrs = node.attrs;
				const cell = {
					id: attrs.id ?? "",
					parentId: attrs.parent ?? parentId,
					vertex: attrs.vertex === "1",
					edge: attrs.edge === "1",
					value: attrs.value === void 0 ? "" : decodeXmlEntities(attrs.value),
					style: parseStyle(attrs.style ?? ""),
					geometry: null,
					sourceId: attrs.source ?? null,
					targetId: attrs.target ?? null,
					collapsed: attrs.collapsed === "1",
					children: []
				};
				for (const child of node.children) if (child.name === "mxGeometry") {
					const geometry = {
						x: toNumber(child.attrs.x, 0),
						y: toNumber(child.attrs.y, 0),
						width: toNumber(child.attrs.width, 0),
						height: toNumber(child.attrs.height, 0),
						relative: child.attrs.relative === "1"
					};
					for (const gp of child.children) {
						if (gp.name !== "mxPoint") continue;
						const as = gp.attrs.as;
						const point = {
							x: toNumber(gp.attrs.x, 0),
							y: toNumber(gp.attrs.y, 0)
						};
						if (as === "offset") geometry.offset = point;
						else if (as === "sourcePoint") geometry.sourcePoint = point;
						else if (as === "targetPoint") geometry.targetPoint = point;
						else (geometry.points ??= []).push(point);
					}
					cell.geometry = geometry;
				} else if (child.name === "mxCell") {
					const sub = visit(child, cell.id);
					if (sub !== null) cell.children.push(sub);
				}
				if (cell.id === "") {
					notes.push("found a cell without id; skipped");
					return null;
				}
				byId.set(cell.id, cell);
				return cell;
			};
			for (const child of root.children) visit(child, null);
			const isLayer = (cell) => cell.parentId === null || cell.parentId === "0" || cell.id === "0";
			return {
				cells: [...byId.values()].filter((cell) => !isLayer(cell)),
				byId
			};
		}
		/**
		* Parse a drawio XML document (a full `<mxfile>` document, or a bare
		* `<mxGraphModel>`) into diagrams.
		*
		* @param xml - the file content.
		* @param inflate - optional inflater for compressed mxfiles
		*   (`compressed="true"`, base64 → deflate → utf8). The host passes a
		*   zlib-based inflater; the browser half inflates before calling. Without an
		*   inflater, compressed files produce a descriptive error.
		* @returns the parsed diagrams.
		*/
		function parseDiagrams(xml, inflate) {
			const root = parseXml(xml);
			const notes = [];
			if (root.name === "mxGraphModel") return [buildDiagram(root, "diagram", "", notes)];
			if (root.name !== "mxfile") throw new Error(`not a drawio file: expected <mxfile> or <mxGraphModel>, found <${root.name}>`);
			const diagrams = [];
			for (const node of root.children) {
				if (node.name !== "diagram") continue;
				let modelRoot = null;
				if (root.attrs.compressed === "true" || root.attrs.compressed === "1") {
					const raw = (node.text + node.children.map((c) => c.text).join("")).trim();
					if (raw === "") {
						notes.push("compressed diagram with empty payload; skipped");
						continue;
					}
					if (inflate === void 0) throw new Error("compressed drawio file: an inflater is required");
					modelRoot = parseXml(inflate(raw));
				} else {
					modelRoot = findModel(node);
					if (modelRoot === null) {
						notes.push(`diagram "${node.attrs.name ?? ""}" contains no mxGraphModel; skipped`);
						continue;
					}
				}
				diagrams.push(buildDiagram(modelRoot, node.attrs.name ?? "diagram", node.attrs.id ?? "", notes));
			}
			if (diagrams.length === 0) throw new Error("no parseable diagram found in the mxfile");
			return diagrams;
		}
		function findModel(node) {
			if (node.name === "mxGraphModel") return node;
			for (const child of node.children) {
				const found = findModel(child);
				if (found !== null) return found;
			}
			return null;
		}
		function buildDiagram(modelRoot, name, id, notes) {
			const { cells, byId } = indexDiagram(modelRoot, notes);
			const dx = toNumber(modelRoot.attrs.dx, 0);
			const dy = toNumber(modelRoot.attrs.dy, 0);
			return {
				name,
				id,
				background: modelRoot.attrs.background ?? null,
				dx,
				dy,
				cells,
				byId,
				notes
			};
		}
		/** Resolve the absolute rect of a vertex cell, walking parent offsets. */
		function absoluteRect(cell, diagram) {
			if (!cell.vertex || cell.geometry === null) return null;
			let x = cell.geometry.x;
			let y = cell.geometry.y;
			const w = cell.geometry.width;
			const h = cell.geometry.height;
			let cursor = cell;
			let guard = 0;
			while (cursor.parentId !== null && cursor.parentId !== void 0 && guard < 64) {
				const parent = diagram.byId.get(cursor.parentId);
				if (parent === void 0) break;
				if (parent.edge) break;
				if (parent.vertex && parent.geometry !== null && !parent.collapsed) {
					x += parent.geometry.x;
					y += parent.geometry.y;
				}
				cursor = parent;
				guard += 1;
			}
			return {
				x,
				y,
				width: w,
				height: h
			};
		}
		const stNum = (style, key, fallback) => {
			const raw = style[key];
			if (raw === void 0 || raw === "") return fallback;
			const n = Number(raw);
			return Number.isFinite(n) ? n : fallback;
		};
		const stStr = (style, key, fallback) => {
			const raw = style[key];
			return raw === void 0 || raw === "" ? fallback : raw;
		};
		/** Basic font face from a style map. */
		function fontFromStyle(style, family) {
			const flags = stNum(style, "fontStyle", 0);
			return {
				bold: (flags & 1) !== 0,
				italic: (flags & 2) !== 0,
				underline: (flags & 4) !== 0,
				color: stStr(style, "fontColor", "#000000"),
				size: stNum(style, "fontSize", 12),
				family: stStr(style, "fontFamily", family)
			};
		}
		/**
		* Parse a drawio HTML label (the restricted HTML subset drawio stores:
		* b / i / u / font / br / span style / h1..h6 / p / a) into styled runs,
		* splitting on line breaks.
		*/
		function parseHtmlLabel(value, base) {
			const lines = [[]];
			const stack = [];
			let current = { ...base };
			const pushText = (text) => {
				if (text === "") return;
				const run = {
					text,
					bold: current.bold,
					italic: current.italic,
					underline: current.underline,
					color: current.color,
					size: current.size
				};
				const line = lines[lines.length - 1];
				const prev = line[line.length - 1];
				if (prev !== void 0 && prev.bold === run.bold && prev.italic === run.italic && prev.underline === run.underline && prev.color === run.color && prev.size === run.size) prev.text += text;
				else line.push(run);
			};
			const newline = () => {
				if (lines[lines.length - 1].length === 0) lines[lines.length - 1].push({
					...current,
					text: " "
				});
				lines.push([]);
			};
			/** Push a style frame; returns the frame to pop on the closing tag. */
			const open = (frame) => {
				stack.push(frame);
				if (frame.bold === true) current = {
					...current,
					bold: true
				};
				if (frame.italic === true) current = {
					...current,
					italic: true
				};
				if (frame.underline === true) current = {
					...current,
					underline: true
				};
				if (frame.color !== void 0) current = {
					...current,
					color: frame.color
				};
				if (frame.size !== void 0) current = {
					...current,
					size: frame.size
				};
			};
			const close = () => {
				const frame = stack.pop();
				if (frame === void 0) return;
				if (frame.bold === true) current = {
					...current,
					bold: false
				};
				if (frame.italic === true) current = {
					...current,
					italic: false
				};
				if (frame.underline === true) current = {
					...current,
					underline: false
				};
				if (frame.color !== void 0) current = {
					...current,
					color: base.color
				};
				if (frame.size !== void 0) current = {
					...current,
					size: base.size
				};
			};
			let i = 0;
			const src = value;
			while (i < src.length) {
				const ch = src[i];
				if (ch === "<") {
					const closeIdx = src.indexOf(">", i);
					if (closeIdx === -1) {
						pushText(src.slice(i));
						break;
					}
					const tag = src.slice(i + 1, closeIdx);
					const lower = tag.toLowerCase();
					if (lower === "br" || lower === "/p" || lower === "/div" || lower === "/h1" || lower === "/h2" || lower === "/h3" || lower === "/h4" || lower === "/li" || lower === "/tr") newline();
					else if (lower === "b" || lower === "strong") open({ bold: true });
					else if (lower === "i" || lower === "em") open({ italic: true });
					else if (lower === "u") open({ underline: true });
					else if (lower.startsWith("font")) {
						const frame = {};
						const color = /color\s*=\s*["']?([^"'\s>]+)/i.exec(tag);
						if (color !== null) frame.color = color[1];
						const size = /size\s*=\s*["']?([0-9]+)/i.exec(tag);
						if (size !== null) {
							const n = Number(size[1]);
							if (Number.isFinite(n)) frame.size = n;
						}
						open(frame);
					} else if (lower.startsWith("span")) {
						const frame = {};
						const styleMatch = /style\s*=\s*["']([^"']+)["']/i.exec(tag);
						if (styleMatch !== null) {
							const css = styleMatch[1];
							if (/font-weight\s*:\s*(bold|[6-9]00)/i.test(css)) frame.bold = true;
							if (/font-style\s*:\s*italic/i.test(css)) frame.italic = true;
							if (/text-decoration\s*:\s*underline/i.test(css)) frame.underline = true;
							const color = /color\s*:\s*(#[0-9a-fA-F]{3,8}|[a-zA-Z]+)/i.exec(css);
							if (color !== null) frame.color = color[1];
							const fontSize = /font-size\s*:\s*([0-9.]+)px/i.exec(css);
							if (fontSize !== null) {
								const n = Number(fontSize[1]);
								if (Number.isFinite(n)) frame.size = n;
							}
						}
						open(frame);
					} else if (lower.startsWith("a ")) open({});
					else if (/^h[1-6]$/.test(lower)) {
						const level = Number(lower[1]);
						open({
							size: Math.max(10, Math.round(base.size * (level <= 2 ? 1.4 : level === 3 ? 1.2 : 1.05))),
							bold: true
						});
					} else if (lower.startsWith("/b") || lower.startsWith("/strong") || lower.startsWith("/i") || lower.startsWith("/em") || lower.startsWith("/u") || lower.startsWith("/font") || lower.startsWith("/span") || lower.startsWith("/a") || /^\/h[1-6]$/.test(lower)) close();
					i = closeIdx + 1;
					continue;
				}
				if (ch === "&") {
					const semi = src.indexOf(";", i);
					if (semi !== -1 && semi - i < 12) {
						pushText(decodeXmlEntities(src.slice(i, semi + 1)));
						i = semi + 1;
						continue;
					}
				}
				pushText(ch ?? "");
				i += 1;
			}
			return lines;
		}
		/** Rough advance width of one character in em units (CJK ≈ 1.0, ASCII ≈ 0.55). */
		function charAdvance(ch) {
			const code = ch.codePointAt(0) ?? 0;
			if (code >= 32 && code <= 126) return .55;
			if (code >= 11904 && code <= 40959 || code >= 63744 && code <= 64255 || code >= 65280 && code <= 65519) return 1;
			if (code >= 8192 && code <= 8303) return .55;
			return .8;
		}
		/** Wrap one styled line into sub-lines fitting `maxWidth` (px). */
		function wrapRuns(line, maxWidth, fontSize) {
			if (maxWidth <= 0 || !Number.isFinite(maxWidth)) return [line];
			const out = [];
			let currentRow = [];
			let rowWidth = 0;
			const flush = () => {
				if (currentRow.length > 0) {
					out.push(currentRow);
					currentRow = [];
					rowWidth = 0;
				}
			};
			for (const run of line) {
				const size = run.size > 0 ? run.size : fontSize;
				let seg = "";
				let segWidth = 0;
				const flushSeg = () => {
					if (seg === "") return;
					if (rowWidth + segWidth > maxWidth && rowWidth > 0) flush();
					currentRow.push({
						...run,
						text: seg
					});
					rowWidth += segWidth;
					seg = "";
					segWidth = 0;
				};
				for (const ch of Array.from(run.text)) {
					const w = charAdvance(ch) * size;
					if (ch === " " && rowWidth + segWidth + w > maxWidth && rowWidth > 0) {
						flushSeg();
						flush();
						continue;
					}
					if (rowWidth + segWidth + w > maxWidth && rowWidth + segWidth > 0) {
						flushSeg();
						flush();
					}
					seg += ch;
					segWidth += w;
				}
				flushSeg();
			}
			flush();
			return out.length > 0 ? out : [line];
		}
		/** Total advance width of a run list (px). */
		function runWidth(runs, baseSize = 12) {
			let width = 0;
			for (const run of runs) {
				const size = run.size > 0 ? run.size : baseSize;
				for (const ch of Array.from(run.text)) width += charAdvance(ch) * size;
			}
			return width;
		}
		/** Total line height for a set of wrapped lines (px). */
		function linesHeight(lines, fontSize) {
			if (lines.length === 0) return fontSize * 1.2;
			let height = 0;
			for (const line of lines) {
				let size = fontSize;
				for (const run of line) if (run.size > 0) size = Math.max(size, run.size);
				height += size * 1.2;
			}
			return height;
		}
		/** Escape text for XML attribute/text content. */
		function xmlEscape(value) {
			return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll("\"", "&quot;");
		}
		const svg = (parts, ...values) => parts.map((part, index) => part + (values[index] ?? "")).join("");
		/**
		* Render one diagram to an SVG document string.
		*
		* @param diagram - parsed diagram.
		* @param options - rendering options.
		* @returns the SVG markup (standalone document with a viewBox).
		*/
		function diagramToSvg(diagram, options = {}) {
			const family = options.fontFamily ?? "Helvetica, Arial, 'PingFang SC', 'Microsoft YaHei', sans-serif";
			const padding = options.padding ?? 24;
			const dx = diagram.dx;
			const dy = diagram.dy;
			const vertices = [];
			const edges = [];
			for (const cell of diagram.cells) {
				if (cell.edge) {
					const geom = cell.geometry;
					if (geom === null) continue;
					let labelOffset = geom.offset ?? {
						x: 0,
						y: 0
					};
					for (const child of cell.children) if (child.vertex && child.geometry !== null) labelOffset = child.geometry.offset ?? {
						x: child.geometry.x,
						y: child.geometry.y
					};
					edges.push({
						cell,
						points: geom.points ?? [],
						labelOffset,
						sourceRect: cell.sourceId === null ? null : absoluteRectOf(diagram.byId.get(cell.sourceId), diagram),
						targetRect: cell.targetId === null ? null : absoluteRectOf(diagram.byId.get(cell.targetId), diagram)
					});
					continue;
				}
				if (!cell.vertex || cell.collapsed) continue;
				if (cell.parentId !== null && diagram.byId.get(cell.parentId)?.edge === true) continue;
				const abs = absoluteRect(cell, diagram);
				if (abs !== null) vertices.push({
					cell,
					abs
				});
			}
			let minX = Infinity;
			let minY = Infinity;
			let maxX = -Infinity;
			let maxY = -Infinity;
			const extend = (x, y) => {
				if (x < minX) minX = x;
				if (y < minY) minY = y;
				if (x > maxX) maxX = x;
				if (y > maxY) maxY = y;
			};
			for (const { abs } of vertices) {
				extend(abs.x + dx, abs.y + dy);
				extend(abs.x + abs.width + dx, abs.y + abs.height + dy);
			}
			for (const edge of edges) {
				for (const p of edge.points) extend(p.x + dx, p.y + dy);
				const geom = edge.cell.geometry;
				if (geom !== null) {
					if (geom.sourcePoint !== void 0) extend(geom.sourcePoint.x + dx, geom.sourcePoint.y + dy);
					if (geom.targetPoint !== void 0) extend(geom.targetPoint.x + dx, geom.targetPoint.y + dy);
				}
			}
			if (!Number.isFinite(minX)) {
				minX = 0;
				minY = 0;
				maxX = 100;
				maxY = 100;
			}
			const viewX = minX - padding;
			const viewY = minY - padding;
			const viewW = maxX - minX + padding * 2;
			const viewH = maxY - minY + padding * 2;
			const parts = [];
			parts.push(svg`<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewX} ${viewY} ${viewW} ${viewH}" font-family="${xmlEscape(family)}">`);
			if (options.background !== false && diagram.background !== null && diagram.background !== "none" && diagram.background !== "") {
				const bg = diagram.background;
				if (/^(#[0-9a-fA-F]{3,8}|rgb\(|rgba\(|hsl\(|hsla\(|[a-zA-Z]+)$/.test(bg)) parts.push(svg`<rect x="${viewX}" y="${viewY}" width="${viewW}" height="${viewH}" fill="${xmlEscape(bg)}"/>`);
			}
			for (const edge of edges) renderEdge(edge, parts, dx, dy, family);
			for (const { cell, abs } of vertices) renderVertex(cell, abs, parts, dx, dy, family);
			parts.push("</svg>");
			return parts.join("");
		}
		function absoluteRectOf(cell, diagram) {
			if (cell === void 0 || !cell.vertex) return null;
			return absoluteRect(cell, diagram);
		}
		/** Resolve the drawio shape: explicit `shape=` wins; bare style flags follow. */
		function resolveShape(style) {
			if (style.shape !== void 0 && style.shape !== "") return style.shape;
			for (const bare of [
				"rounded",
				"ellipse",
				"rhombus",
				"hexagon",
				"triangle",
				"cylinder",
				"cylinder3",
				"swimlane",
				"text",
				"image",
				"actor",
				"process",
				"parallelogram",
				"cloud"
			]) if (style[bare] === "1") return bare;
			return "rectangle";
		}
		function renderVertex(cell, abs, parts, dx, dy, family) {
			const style = cell.style;
			const shape = resolveShape(style);
			const x = abs.x + dx;
			const y = abs.y + dy;
			const w = abs.width;
			const h = abs.height;
			const fill = stStr(style, "fillColor", shape === "swimlane" ? "#dae8fc" : "#ffffff");
			const stroke = stStr(style, "strokeColor", "#000000");
			const strokeWidth = stNum(style, "strokeWidth", 1);
			const opacity = stNum(style, "opacity", 100);
			const dashed = style.dashed === "1";
			const font = fontFromStyle(style, family);
			const group = [];
			const opacityAttr = opacity < 100 ? ` opacity="${opacity / 100}"` : "";
			const dashAttr = dashed ? ` stroke-dasharray="${Math.max(3, strokeWidth * 2)} ${Math.max(3, strokeWidth * 2)}"` : "";
			const common = (d) => {
				group.push(svg`<path d="${d}" fill="${fill}" stroke="${stroke}" stroke-width="${strokeWidth}"${opacityAttr}${dashAttr}/>`);
			};
			switch (shape) {
				case "rounded":
					common(roundedRectPath(x, y, w, h, stNum(style, "arcSize", 10) / 100 * Math.min(w, h) / 2));
					break;
				case "ellipse":
					common(svg`M ${x + w / 2} ${y} A ${w / 2} ${h / 2} 0 1 1 ${x + w / 2} ${y + h} A ${w / 2} ${h / 2} 0 1 1 ${x + w / 2} ${y} Z`);
					break;
				case "rhombus":
					common(svg`M ${x + w / 2} ${y} L ${x + w} ${y + h / 2} L ${x + w / 2} ${y + h} L ${x} ${y + h / 2} Z`);
					break;
				case "hexagon":
					common(svg`M ${x + w / 2} ${y} L ${x + w} ${y + h * .25} L ${x + w} ${y + h * .75} L ${x + w / 2} ${y + h} L ${x} ${y + h * .75} L ${x} ${y + h * .25} Z`);
					break;
				case "triangle":
					common(svg`M ${x + w / 2} ${y} L ${x + w} ${y + h} L ${x} ${y + h} Z`);
					break;
				case "cylinder":
				case "cylinder3": {
					const rx = Math.min(w / 2, h * .18);
					group.push(svg`<path d="M ${x} ${y + rx} L ${x} ${y + h - rx} A ${w / 2} ${rx} 0 0 0 ${x + w} ${y + h - rx} L ${x + w} ${y + rx} A ${w / 2} ${rx} 0 0 1 ${x} ${y + rx} Z" fill="${fill}" stroke="${stroke}" stroke-width="${strokeWidth}"${opacityAttr}${dashAttr}/>`);
					group.push(svg`<ellipse cx="${x + w / 2}" cy="${y + rx}" rx="${w / 2}" ry="${rx}" fill="${fill}" stroke="${stroke}" stroke-width="${strokeWidth}"${opacityAttr}/>`);
					break;
				}
				case "process":
					common(svg`M ${x} ${y} L ${x + w} ${y} L ${x + w} ${y + h} L ${x} ${y + h} Z`);
					break;
				case "swimlane": {
					const headerH = Math.min(Math.max(stNum(style, "fontSize", 12) * 2.2, 24), h * .55);
					const bodyFill = stStr(style, "swimlaneFillColor", "#ffffff");
					group.push(svg`<path d="${roundedRectPath(x, y, w, headerH, Math.min(8, w / 2, headerH / 2), false)}" fill="${fill}" stroke="${stroke}" stroke-width="${strokeWidth}"/>`);
					group.push(svg`<path d="M ${x} ${y + headerH} L ${x + w} ${y + headerH} L ${x + w} ${y + h} L ${x} ${y + h} Z" fill="${bodyFill}" stroke="${stroke}" stroke-width="${strokeWidth}"/>`);
					if (cell.value !== "") {
						const headerFont = {
							...font,
							bold: true
						};
						group.push(renderLabelText(cell.value, {
							x: x + w / 2,
							y: y + headerH / 2
						}, headerFont, "center", "middle", w - 8, 0, false));
					}
					break;
				}
				case "text":
					if (cell.value !== "") {
						const align = stStr(style, "align", "center");
						group.push(renderLabelText(cell.value, {
							x,
							y: y + stNum(style, "fontSize", 12) * .8
						}, font, align, "top", w, 0, false));
					}
					break;
				case "image":
					group.push(svg`<path d="${roundedRectPath(x, y, w, h, 4)}" fill="${fill}" stroke="${stroke}" stroke-width="${strokeWidth}" stroke-dasharray="4 3"/>`);
					if (cell.value !== "") {
						const align = stStr(style, "align", "center");
						group.push(renderLabelText(cell.value, {
							x: x + w / 2,
							y: y + h + 12
						}, font, align, "top", Math.max(120, w), 0, false));
					}
					break;
				default: common(svg`M ${x} ${y} L ${x + w} ${y} L ${x + w} ${y + h} L ${x} ${y + h} Z`);
			}
			if (shape !== "swimlane" && shape !== "text" && shape !== "image" && cell.value !== "") {
				const align = stStr(style, "align", "center");
				const valign = stStr(style, "verticalAlign", "middle");
				const wrap = style.whiteSpace === "wrap";
				const spacing = stNum(style, "spacing", 0);
				const labelPad = Math.max(4, spacing);
				const contentW = Math.max(0, w - labelPad * 2);
				const contentH = Math.max(0, h - labelPad * 2);
				const anchorX = align === "left" ? x + labelPad : align === "right" ? x + w - labelPad : x + w / 2;
				const anchorY = valign === "top" ? y + labelPad : valign === "bottom" ? y + h - labelPad : y + h / 2;
				group.push(renderLabelText(cell.value, {
					x: anchorX,
					y: anchorY
				}, font, align, valign, contentW, contentH, wrap));
			}
			if (group.length > 0) parts.push(svg`<g>${group.join("")}</g>`);
		}
		/** Rounded-rect path (drawio arcSize semantics). */
		function roundedRectPath(x, y, w, h, rx, bottom = true) {
			const r = Math.max(0, Math.min(rx, w / 2, h / 2));
			if (r === 0) return `M ${x} ${y} L ${x + w} ${y} L ${x + w} ${y + h} L ${x} ${y + h} Z`;
			if (bottom) return `M ${x + r} ${y} L ${x + w - r} ${y} A ${r} ${r} 0 0 1 ${x + w} ${y + r} L ${x + w} ${y + h - r} A ${r} ${r} 0 0 1 ${x + w - r} ${y + h} L ${x + r} ${y + h} A ${r} ${r} 0 0 1 ${x} ${y + h - r} L ${x} ${y + r} A ${r} ${r} 0 0 1 ${x + r} ${y} Z`;
			return `M ${x + r} ${y} L ${x + w - r} ${y} A ${r} ${r} 0 0 1 ${x + w} ${y + r} L ${x + w} ${y + h} L ${x} ${y + h} L ${x} ${y + r} A ${r} ${r} 0 0 1 ${x + r} ${y} Z`;
		}
		/** Render a label (plain or HTML) as one <text> per line, tspans per run. */
		function renderLabelText(value, anchor, font, align, valign, maxWidth, maxHeight, wrap) {
			const rawLines = parseHtmlLabel(value, font);
			const fontSize = font.size;
			const textAnchor = align === "left" ? "start" : align === "right" ? "end" : "middle";
			const wrapped = wrap ? rawLines.flatMap((line) => wrapRuns(line, maxWidth, fontSize)) : rawLines;
			const height = linesHeight(wrapped, fontSize);
			let baseY;
			if (valign === "top") baseY = anchor.y + fontSize * .8;
			else if (valign === "bottom") baseY = anchor.y - (height - fontSize * .8);
			else baseY = anchor.y - height / 2 + fontSize * .8;
			const lines = [];
			let lineY = baseY;
			for (const line of wrapped) {
				const width = runWidth(line, fontSize);
				const anchorX = align === "left" ? anchor.x : align === "right" ? anchor.x - width : anchor.x - width / 2;
				const runs = [];
				let cursor = 0;
				let size = fontSize;
				for (const run of line) {
					size = run.size > 0 ? run.size : fontSize;
					const runStyle = `${run.bold ? " font-weight=\"600\"" : ""}${run.italic ? " font-style=\"italic\"" : ""}${run.underline ? " text-decoration=\"underline\"" : ""}`;
					const fill = run.color !== font.color ? ` fill="${xmlEscape(run.color)}"` : "";
					runs.push(svg`<tspan x="${anchorX + cursor}" y="${lineY}" font-size="${run.size > 0 ? run.size : fontSize}"${runStyle}${fill}>${xmlEscape(run.text)}</tspan>`);
					cursor += runWidth([run], fontSize);
				}
				const body = runs.length > 0 ? runs.join("") : svg`<tspan x="${anchorX}" y="${lineY}" font-size="${fontSize}"> </tspan>`;
				lines.push(svg`<text text-anchor="${textAnchor}" font-size="${size}" font-family="${xmlEscape(font.family)}">${body}</text>`);
				lineY += size * 1.2;
			}
			return lines.join("");
		}
		/** Clamp a 0..1 fraction into a rect border point. */
		function borderPoint(rect, fx, fy) {
			const px = rect.x + fx * rect.width;
			const py = rect.y + fy * rect.height;
			const cx = rect.x + rect.width / 2;
			const cy = rect.y + rect.height / 2;
			const vx = px - cx;
			const vy = py - cy;
			if (vx === 0 && vy === 0) return {
				x: px,
				y: py
			};
			const hScale = Math.abs(vx) > 0 ? rect.width / 2 / Math.abs(vx) : Infinity;
			const vScale = Math.abs(vy) > 0 ? rect.height / 2 / Math.abs(vy) : Infinity;
			const scale = Math.min(hScale, vScale);
			return {
				x: cx + vx * scale,
				y: cy + vy * scale
			};
		}
		/** The side of a rect a border point lies on (for orthogonal routing). */
		function pointSide(rect, p) {
			const dl = p.x - rect.x;
			const dr = rect.x + rect.width - p.x;
			const dt = p.y - rect.y;
			const db = rect.y + rect.height - p.y;
			const min = Math.min(dl, dr, dt, db);
			if (min === dl) return "left";
			if (min === dr) return "right";
			if (min === dt) return "top";
			return "bottom";
		}
		function renderEdge(edge, parts, dx, dy, family) {
			const cell = edge.cell;
			const style = cell.style;
			const geom = cell.geometry;
			if (geom === null) return;
			const stroke = stStr(style, "strokeColor", "#000000");
			const strokeWidth = stNum(style, "strokeWidth", 1);
			const dashed = style.dashed === "1";
			const curved = style.curved === "1";
			const fontSize = stNum(style, "fontSize", 12);
			const font = fontFromStyle(style, family);
			const exitX = stNum(style, "exitX", -1);
			const exitY = stNum(style, "exitY", -1);
			const entryX = stNum(style, "entryX", -1);
			const entryY = stNum(style, "entryY", -1);
			const exitDx = stNum(style, "exitDx", 0);
			const exitDy = stNum(style, "exitDy", 0);
			const entryDx = stNum(style, "entryDx", 0);
			const entryDy = stNum(style, "entryDy", 0);
			const computeAnchor = (rect, otherRect, fx, fy, ddx, ddy, explicit) => {
				if (explicit !== void 0) return explicit;
				if (rect === null) return null;
				if (fx >= 0 && fx <= 1 && fy >= 0 && fy <= 1) {
					const px = rect.x + fx * rect.width + ddx;
					const py = rect.y + fy * rect.height + ddy;
					if (!(px >= rect.x && px <= rect.x + rect.width && py >= rect.y && py <= rect.y + rect.height)) return {
						x: px,
						y: py
					};
					return borderPoint(rect, (px - rect.x) / rect.width, (py - rect.y) / rect.height);
				}
				if (otherRect !== null) {
					const cx = otherRect.x + otherRect.width / 2;
					const cy = otherRect.y + otherRect.height / 2;
					return borderPoint(rect, (cx - rect.x) / rect.width, (cy - rect.y) / rect.height);
				}
				return null;
			};
			const sourceAnchor = computeAnchor(edge.sourceRect, edge.targetRect, exitX, exitY, exitDx, exitDy, geom.sourcePoint);
			const targetAnchor = computeAnchor(edge.targetRect, edge.sourceRect, entryX, entryY, entryDx, entryDy, geom.targetPoint);
			if (sourceAnchor === null || targetAnchor === null) return;
			const shift = (p) => ({
				x: p.x + dx,
				y: p.y + dy
			});
			let rawPoints;
			const isOrthogonal = style.edgeStyle === "orthogonalEdgeStyle" || style.edgeStyle === "elbowEdgeStyle";
			if (edge.points.length > 0) rawPoints = [
				sourceAnchor,
				...edge.points,
				targetAnchor
			];
			else if (isOrthogonal) {
				const exitSide = pointSide(edge.sourceRect ?? {
					x: sourceAnchor.x,
					y: sourceAnchor.y,
					width: .01,
					height: .01
				}, sourceAnchor);
				pointSide(edge.targetRect ?? {
					x: targetAnchor.x,
					y: targetAnchor.y,
					width: .01,
					height: .01
				}, targetAnchor);
				const midX = (sourceAnchor.x + targetAnchor.x) / 2;
				const midY = (sourceAnchor.y + targetAnchor.y) / 2;
				if (exitSide === "left" || exitSide === "right") rawPoints = [
					sourceAnchor,
					{
						x: midX,
						y: sourceAnchor.y
					},
					{
						x: midX,
						y: targetAnchor.y
					},
					targetAnchor
				];
				else rawPoints = [
					sourceAnchor,
					{
						x: sourceAnchor.x,
						y: midY
					},
					{
						x: targetAnchor.x,
						y: midY
					},
					targetAnchor
				];
			} else rawPoints = [sourceAnchor, targetAnchor];
			const points = rawPoints.map(shift);
			const d = curved ? smoothPath(points) : `M ${points.map((p) => `${p.x} ${p.y}`).join(" L ")}`;
			parts.push(svg`<path d="${d}" fill="none" stroke="${stroke}" stroke-width="${strokeWidth}"${dashed ? ` stroke-dasharray="${Math.max(3, strokeWidth * 2)} ${Math.max(3, strokeWidth * 2)}"` : ""}/>`);
			const endArrow = stStr(style, "endArrow", "classic");
			const startArrow = stStr(style, "startArrow", "none");
			const endSize = Math.max(6, stNum(style, "endSize", 10));
			const startSize = Math.max(6, stNum(style, "startSize", 10));
			if (endArrow !== "none" && endArrow !== "") {
				const marker = markerPath(points, true, endArrow, endSize, stroke, strokeWidth, stStr(style, "endFill", "1") === "1");
				if (marker !== "") parts.push(marker);
			}
			if (startArrow !== "none" && startArrow !== "") {
				const marker = markerPath(points, false, startArrow, startSize, stroke, strokeWidth, stStr(style, "startFill", "1") === "1");
				if (marker !== "") parts.push(marker);
			}
			if (cell.value !== "") {
				const midIndex = Math.floor((points.length - 1) / 2);
				const a = points[midIndex] ?? points[0];
				const b = points[Math.min(midIndex + 1, points.length - 1)] ?? a;
				const mid = {
					x: (a.x + b.x) / 2,
					y: (a.y + b.y) / 2
				};
				const labelX = mid.x + edge.labelOffset.x;
				const labelY = mid.y + edge.labelOffset.y;
				const bg = stStr(style, "labelBackgroundColor", "");
				const align = stStr(style, "align", "center");
				const width = runWidth(parseHtmlLabel(cell.value, font).flat(), fontSize);
				if (bg !== "") parts.push(svg`<rect x="${labelX - width / 2 - 3}" y="${labelY - fontSize * .6}" width="${width + 6}" height="${fontSize * 1.4}" fill="${xmlEscape(bg)}" stroke="none"/>`);
				parts.push(renderLabelText(cell.value, {
					x: labelX,
					y: labelY
				}, font, align, "middle", 2e3, 0, false));
			}
		}
		/** Smooth quadratic path through all points (drawio `curved=1` look). */
		function smoothPath(points) {
			if (points.length === 0) return "";
			if (points.length === 1) return `M ${points[0].x} ${points[0].y}`;
			if (points.length === 2) return `M ${points[0].x} ${points[0].y} L ${points[1].x} ${points[1].y}`;
			let d = `M ${points[0].x} ${points[0].y} Q ${points[1].x} ${points[1].y} ${points[2].x} ${points[2].y}`;
			for (let i = 3; i < points.length; i += 1) {
				const p = points[i];
				d += ` T ${p.x} ${p.y}`;
			}
			return d;
		}
		/** One arrowhead at the start or end of a polyline. */
		function markerPath(points, atEnd, kind, size, stroke, strokeWidth, filled) {
			if (points.length < 2) return "";
			const tip = atEnd ? points[points.length - 1] : points[0];
			const prev = atEnd ? points[points.length - 2] : points[1];
			const dx = tip.x - prev.x;
			const dy = tip.y - prev.y;
			const len = Math.hypot(dx, dy);
			if (len === 0) return "";
			const ux = dx / len;
			const uy = dy / len;
			const nx = atEnd ? -ux : ux;
			const ny = atEnd ? -uy : uy;
			const px = -ny;
			const py = nx;
			const L = size;
			const backX = tip.x + nx * L;
			const backY = tip.y + ny * L;
			switch (kind) {
				case "classic": {
					const half = L * .45;
					const base = L * .55;
					const p1 = {
						x: backX + px * half,
						y: backY + py * half
					};
					const p2 = {
						x: backX - px * half,
						y: backY - py * half
					};
					const crossX = tip.x + nx * (base * .45);
					const crossY = tip.y + ny * (base * .45);
					const fillAttr = filled ? ` fill="${stroke}"` : " fill=\"none\"";
					return `<g>${svg`<path d="M ${p1.x} ${p1.y} L ${tip.x} ${tip.y} L ${p2.x} ${p2.y}"${fillAttr} stroke="${stroke}" stroke-width="${strokeWidth}"/>`}${svg`<path d="M ${crossX + px * half * .7} ${crossY + py * half * .7} L ${crossX - px * half * .7} ${crossY - py * half * .7}" stroke="${stroke}" stroke-width="${strokeWidth}"/>`}</g>`;
				}
				case "block": {
					const half = L * .4;
					const fillAttr = filled ? ` fill="${stroke}"` : " fill=\"none\"";
					return svg`<path d="M ${tip.x} ${tip.y} L ${backX + px * half} ${backY + py * half} L ${backX - px * half} ${backY - py * half} Z"${fillAttr} stroke="${stroke}" stroke-width="${strokeWidth}"/>`;
				}
				case "open": {
					const half = L * .45;
					const base = L * .6;
					const bx = tip.x + nx * base;
					const by = tip.y + ny * base;
					return svg`<path d="M ${bx + px * half} ${by + py * half} L ${tip.x} ${tip.y} L ${bx - px * half} ${by - py * half}" fill="none" stroke="${stroke}" stroke-width="${strokeWidth}"/>`;
				}
				case "oval": {
					const r = L * .5;
					return svg`<circle cx="${tip.x}" cy="${tip.y}" r="${r}" fill="${filled ? stroke : "none"}" stroke="${stroke}" stroke-width="${strokeWidth}"/>`;
				}
				case "diamond": {
					const half = L * .45;
					const base = L * .55;
					const sideX = tip.x + nx * (base / 2);
					const sideY = tip.y + ny * (base / 2);
					return svg`<path d="M ${tip.x} ${tip.y} L ${sideX + px * half} ${sideY + py * half} L ${backX} ${backY} L ${sideX - px * half} ${sideY - py * half} Z" fill="${filled ? stroke : "none"}" stroke="${stroke}" stroke-width="${strokeWidth}"/>`;
				}
				default: return "";
			}
		}
		//#endregion
		//#region src/config.ts
		/** Default folder for Obsidian image embeds, relative to the project root. */
		const DEFAULT_IMAGE_DIR = "images";
		/**
		* A project-relative image directory. Absolute paths, URLs, and `..` segments
		* fall back to {@link DEFAULT_IMAGE_DIR} so a config value cannot write
		* outside the workspace.
		*/
		function parseImageDir(value) {
			if (typeof value !== "string") return DEFAULT_IMAGE_DIR;
			const raw = value.trim();
			if (raw.startsWith("/") || raw.startsWith("\\")) return DEFAULT_IMAGE_DIR;
			const trimmed = raw.replace(/\\/g, "/").replace(/\/+$/g, "");
			if (trimmed === "" || trimmed.includes("\0") || /[\r\n]/.test(trimmed)) return DEFAULT_IMAGE_DIR;
			if (/^[A-Za-z]:/.test(trimmed) || /^[a-z][a-z0-9+.-]*:/i.test(trimmed)) return DEFAULT_IMAGE_DIR;
			if (trimmed.split("/").some((segment) => segment === "" || segment === "." || segment === "..")) return DEFAULT_IMAGE_DIR;
			return trimmed;
		}
		//#endregion
		//#region src/client/blank-diagram.ts
		/**
		* A new diagram the board can hand to the official editor before any file
		* exists. Embed mode stays disabled until it receives this XML; once loaded,
		* the shape panel is usable and nothing has to be pasted first.
		*
		* @module dsh-drawio/client/blank-diagram
		*/
		/** Empty mxfile: one page, no vertices. The editor treats it as a blank canvas. */
		const BLANK_DIAGRAM_XML = `<?xml version="1.0" encoding="UTF-8"?>
<mxfile host="dsh-drawio" version="0.1.0">
  <diagram id="blank" name="Page-1">
    <mxGraphModel dx="1200" dy="800" grid="1" gridSize="10" guides="1" tooltips="1" connect="1" arrows="1" fold="1" page="1" pageScale="1" pageWidth="1169" pageHeight="827" math="0" shadow="0">
      <root>
        <mxCell id="0"/>
        <mxCell id="1" parent="0"/>
      </root>
    </mxGraphModel>
  </diagram>
</mxfile>`;
		/**
		* Official editor URL. A saved file is loaded via `url=`; a draft omits it
		* and is filled by a `load` message so embed mode does not try to fetch a
		* path that is not on disk yet.
		*
		* An empty `libs` param is enough to open the shape panel inside a narrow
		* sidebar (the minimal theme otherwise waits for a 1000px-wide iframe) and
		* does not replace the default libraries.
		*/
		function drawioEditorUrl(options) {
			const params = new URLSearchParams({
				embed: "1",
				spin: "1",
				proto: "json",
				ui: "min",
				mod: "0",
				v: "0.2.24"
			});
			if (options.path === null) {
				params.set("libs", "");
				return `/drawio/index.html?${params.toString()}`;
			}
			const raw = `/dsh-drawio/raw?root=${encodeURIComponent(options.root)}&path=${encodeURIComponent(options.path)}`;
			return `/drawio/index.html?${params.toString()}&url=${encodeURIComponent(raw)}`;
		}
		/** Workspace-relative path for 「保存到项目」. */
		function diagramSavePath(draftName, selected, defaultDir) {
			const name = draftName.trim() === "" ? "diagram.drawio.svg" : draftName.trim();
			const target = name.endsWith(".drawio") || name.endsWith(".xml") || name.endsWith(".svg") ? name : `${name}.drawio.svg`;
			if (selected !== null) {
				const dir = !selected.includes("/") ? "" : selected.split("/").slice(0, -1).join("/");
				return dir === "" ? target : `${dir}/${target}`;
			}
			const normalized = target.replace(/\\/g, "/").replace(/^\/+/, "");
			if (normalized.includes("/")) return normalized;
			return `${parseImageDir(defaultDir)}/${normalized}`;
		}
		/**
		* Embed mode hides `.geDiagramContainer` until the host's `load` message
		* lands, then shows it. Post while it is hidden (the canvas is not editable
		* yet, so a repeat cannot wipe shapes). Stop once it is visible — another
		* `load` would replace whatever the user has dragged on.
		*
		* A visible container *before* the first post is the pre-embed frame, not a
		* loaded diagram, so that still waits.
		*/
		function draftLoadStep(input) {
			if (input.loaded) return "stop";
			const hidden = input.diagramVisibility === "hidden";
			const shown = input.diagramVisibility !== null && !hidden;
			if (!input.posted) {
				if (hidden || input.booted) return "post";
				return "wait";
			}
			if (shown) return "stop";
			return "post";
		}
		//#endregion
		//#region src/client/autosave-guard.ts
		/**
		* Pure guards for periodic auto-save in the drawio board.
		*
		* The board hosts an async iframe editor and an async file switcher. Without an
		* immutable target snapshot tied to a monotonic document-session id, an
		* in-flight auto-save can read XML from the previous file and write it onto the
		* newly selected file, or overwrite an existing file while the new iframe is
		* still booting.
		*
		* @module dsh-drawio/client/autosave-guard
		*/
		function hasPath(existing, path) {
			if (existing === void 0) return false;
			return Array.isArray(existing) ? existing.includes(path) : existing.has(path);
		}
		/**
		* Decide which file (if any) a periodic auto-save tick may write to.
		*
		* - Existing files (`selected !== null`) ALWAYS lock to `selected` itself, never
		*   to `draftName`, so typing a new name or switching files cannot redirect an
		*   auto-save onto another file.
		* - Existing files in editor mode require `editorReady === true`, so an iframe
		*   that is still navigating or loading cannot overwrite a normal file with
		*   blank or stale canvas XML.
		* - Unsaved drafts (`selected === null`) refuse to auto-save onto a path that
		*   already exists in the workspace; overwriting requires an explicit manual Save.
		*/
		function resolveAutoSaveTarget(input) {
			if (input.root === "") return null;
			if (input.mode === "editor") {
				if (!input.editorOpen) return null;
				if (input.selected === null && !input.drafting) return null;
				if (input.drafting && !input.draftLoaded) return null;
				if (!input.editorReady) return null;
				if (input.selected !== null) return {
					path: input.selected,
					wasNew: false
				};
				const path = diagramSavePath(input.draftName, null, input.imageDir);
				if (hasPath(input.existingPaths, path)) return null;
				return {
					path,
					wasNew: true
				};
			}
			if (input.editorOpen || !input.showSource || input.selected === null) return null;
			return {
				path: input.selected,
				wasNew: false
			};
		}
		/**
		* Verify before writing to disk that the board is still on the exact same
		* document session, workspace root, iframe instance, and selected file as when
		* the auto-save tick began.
		*/
		function isAutoSaveSnapshotValid(snapshot, current) {
			if (snapshot.sessionId !== current.sessionId) return false;
			if (snapshot.root !== current.root) return false;
			if (snapshot.mode === "editor") {
				if (!current.editorOpen || snapshot.editorNonce !== current.editorNonce) return false;
			} else if (current.editorOpen || !current.showSource) return false;
			if (snapshot.wasNew) return current.selected === null;
			return current.selected === snapshot.path;
		}
		/**
		* Decide whether an exported XML string represents a real unsaved edit that
		* should be written by auto-save.
		*/
		function shouldAutoSaveXml(input) {
			if (input.xml === null || input.xml.trim() === "") return false;
			if (input.xml === input.lastSavedXml) return false;
			if (input.baselineXml !== null && input.xml === input.baselineXml) return false;
			if (input.wasNew && input.xml === input.blankXml) return false;
			return true;
		}
		/**
		* Decide whether a polled file mtime warrants reading the file to check for an
		* external edit. Any local save in flight or completed since the poll began
		* invalidates the sample so our own writes can never trigger an external reload.
		*/
		function shouldInspectExternalChange(input) {
			if (input.localSaveInFlight) return false;
			if (input.pollSaveGen !== input.currentSaveGen) return false;
			if (input.mtime === null || input.lastKnownMtime === null) return false;
			return input.mtime > input.lastKnownMtime;
		}
		/**
		* Confirm that disk XML genuinely differs from what this board last saved or
		* loaded, so mtime-only touches or our own writes never reload the editor.
		*/
		function isExternalXmlDifferent(input) {
			const disk = input.diskXml.trim();
			if (disk === "") return false;
			if (disk === input.lastSavedXml.trim()) return false;
			if (input.baselineXml !== null && disk === input.baselineXml.trim()) return false;
			return true;
		}
		//#endregion
		//#region src/client/embedded-svg.ts
		/**
		* diagrams.net stores the editable mxfile in an SVG `content` attribute
		* (HTML-escaped, or base64). Markdown shows that file as an image. The board
		* has to recover the mxfile to render it, and a save has to write an SVG
		* back so the image still embeds the diagram.
		*
		* @module dsh-drawio/client/embedded-svg
		*/
		/** The mxfile/mxGraphModel stored in a diagrams.net SVG, or null. */
		function mxfileFromEmbeddedSvg(svg) {
			const raw = contentAttribute(svg);
			if (raw === null) return null;
			const decoded = decodeDiagramPayload(decodeXmlAttr(raw));
			if (decoded === null) return null;
			const trimmed = decoded.trim();
			if (trimmed.startsWith("<mxfile") || trimmed.startsWith("<mxGraphModel")) return trimmed;
			return null;
		}
		/**
		* XML the board and the official editor can render. An embedded SVG becomes
		* its mxfile; anything else (including a normal `.drawio`) is unchanged.
		*/
		function diagramXmlForBoard(content) {
			if (!/<svg\b/i.test(content)) return content;
			return mxfileFromEmbeddedSvg(content) ?? content;
		}
		/** The SVG markup from an embed `export` reply (`asText`, or a data URI). */
		function svgTextFromExport(data) {
			let text = data;
			if (data.startsWith("data:")) {
				const comma = data.indexOf(",");
				if (comma < 0) return null;
				const meta = data.slice(0, comma);
				const body = data.slice(comma + 1);
				try {
					text = meta.includes(";base64") ? decodeBase64Utf8(body) : decodeURIComponent(body);
				} catch {
					return null;
				}
			}
			return text.includes("<svg") ? text : null;
		}
		/** The `content` attribute on the opening `<svg>` tag. */
		function contentAttribute(svg) {
			const start = svg.search(/<svg\b/i);
			if (start < 0) return null;
			const key = svg.indexOf("content=", start);
			if (key < 0) return null;
			let cursor = key + 8;
			while (svg[cursor] === " ") cursor += 1;
			const quote = svg[cursor];
			if (quote !== "\"" && quote !== "'") return null;
			const from = cursor + 1;
			const end = svg.indexOf(quote, from);
			if (end < 0) return null;
			return svg.slice(from, end);
		}
		/**
		* One pass, the way an XML parser decodes an attribute.
		*
		* `&amp;lt;br&amp;gt;` is a label that should stay `&lt;br&gt;` inside the
		* mxfile. Decoding `&amp;` and then `&lt;` on the result turns that into a
		* raw `<br>`, which is not legal inside an attribute — the editor then
		* reports "Not a diagram file ('<' is not allowed in attributes)".
		*/
		function decodeXmlAttr(value) {
			return value.replace(/&(?:#x([0-9a-fA-F]+)|#(\d+)|amp|lt|gt|quot|apos);/g, (entity, hex, dec) => {
				if (hex !== void 0) return codePoint(Number.parseInt(hex, 16));
				if (dec !== void 0) return codePoint(Number(dec));
				switch (entity) {
					case "&amp;": return "&";
					case "&lt;": return "<";
					case "&gt;": return ">";
					case "&quot;": return "\"";
					case "&apos;": return "'";
					default: return entity;
				}
			});
		}
		function codePoint(code) {
			if (!Number.isInteger(code) || code < 0 || code > 1114111) return "";
			return String.fromCodePoint(code);
		}
		/** diagrams.net: raw XML, a `%`-encoded string, or base64 of either. */
		function decodeDiagramPayload(value) {
			const trimmed = value.trim();
			if (trimmed.startsWith("<")) return trimmed;
			if (trimmed.startsWith("%")) try {
				return decodeURIComponent(trimmed);
			} catch {
				return null;
			}
			try {
				const binary = atob(trimmed);
				if (binary.startsWith("%")) return decodeURIComponent(binary);
				return decodeBase64Utf8(trimmed);
			} catch {
				return null;
			}
		}
		function decodeBase64Utf8(body) {
			const binary = atob(body);
			const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
			return new TextDecoder().decode(bytes);
		}
		//#endregion
		//#region src/client/quote-path.ts
		/**
		* Join a workspace root and a relative (or already-absolute) file path into
		* a normalized absolute path.
		*/
		function resolveAbsolutePath(root, filePath) {
			const trimmed = filePath.trim();
			if (trimmed === "") return "";
			if (trimmed.startsWith("/") || trimmed.startsWith("\\\\") || /^[A-Za-z]:[\\/]/.test(trimmed)) return trimmed;
			const cleanRoot = root.replace(/[\\/]+$/, "");
			const cleanRel = trimmed.replace(/^[\\/]+/, "");
			if (cleanRoot === "") return cleanRel;
			return `${cleanRoot}/${cleanRel}`;
		}
		/**
		* Format an absolute path as a DSH `@` file mention.
		* Paths containing whitespace are wrapped in quotes: `@"/path/with space.drawio"`.
		*/
		function formatPathMention(absolutePath) {
			if (/\s/.test(absolutePath)) return `@"${absolutePath.replace(/"/g, "\\\"")}"`;
			return `@${absolutePath}`;
		}
		function readCurrentSessionId() {
			try {
				if (typeof localStorage === "undefined") return null;
				const raw = localStorage.getItem(SESSION_SELECTION_KEY);
				if (raw === null) return null;
				const trimmed = raw.trim();
				if (trimmed === "") return null;
				if (trimmed.startsWith("\"") && trimmed.endsWith("\"")) {
					const parsed = JSON.parse(trimmed);
					return typeof parsed === "string" && parsed !== "" ? parsed : null;
				}
				return trimmed;
			} catch {
				return null;
			}
		}
		function leadFor(draft) {
			if (draft === "" || /\s$/.test(draft)) return "";
			return " ";
		}
		function appendText(draft, text) {
			return `${draft}${leadFor(draft)}${text} `;
		}
		/**
		* Append a path reference to the current session's composer draft.
		* Preserves existing reference/command chips when present by using
		* `slash/input-insert-text`.
		*/
		function insertPathToComposer(ctx, absolutePath) {
			const sessionId = readCurrentSessionId();
			if (sessionId === null) return false;
			try {
				const actx = ctx.sessions?.scope?.(sessionId);
				if (actx === void 0) return false;
				const conversation = ctx.get("conversation");
				if (conversation?.input === void 0 || typeof conversation.input.for !== "function") return false;
				const input = conversation.input.for(actx);
				const snapshot = input.state.getSnapshot();
				if (snapshot.phase === "submitting" || snapshot.phase === "sending" || snapshot.phase === "frozen") return false;
				const draft = snapshot.draft ?? "";
				const mention = formatPathMention(absolutePath);
				if ((snapshot.occurrences ?? []).length > 0 || snapshot.phase === "claimed") {
					if (snapshot.draftRev === void 0) return false;
					const at = draft.length;
					const actxEmit = actx;
					if (typeof actxEmit.emit !== "function") return false;
					actxEmit.emit("slash/input-insert-text", {
						text: `${leadFor(draft)}${mention} `,
						span: {
							draftRev: snapshot.draftRev,
							start: at,
							end: at
						}
					});
					return input.state.getSnapshot().draftRev !== snapshot.draftRev;
				}
				input.setDraft(appendText(draft, mention));
				return true;
			} catch (error) {
				console.warn("[dsh-drawio] insertPathToComposer failed:", error);
				return false;
			}
		}
		//#endregion
		//#region src/client/wiki-embed.ts
		/**
		* Obsidian wiki embeds for the board's 「复制 ![[]]」 action.
		*
		* The sidebar preview rewrites `![[name.drawio.svg]]` into an image whose
		* file lives in one project-relative directory (default `images`). This module
		* names that file, builds the embed, and stores the mxfile on the SVG so the
		* board can open the picture again.
		*
		* @module dsh-drawio/client/wiki-embed
		*/
		const listeners = /* @__PURE__ */ new Set();
		let hostImageDir = DEFAULT_IMAGE_DIR;
		/** Record the directory from `/dsh-drawio/config`. */
		function setHostImageDir(value) {
			const next = parseImageDir(value);
			if (next === hostImageDir) return;
			hostImageDir = next;
			for (const listener of listeners) listener();
		}
		/** The configured image directory (`images` until config arrives). */
		function getHostImageDir() {
			return hostImageDir;
		}
		/** Subscribe to {@link setHostImageDir}. */
		function subscribeHostImageDir(listener) {
			listeners.add(listener);
			return () => {
				listeners.delete(listener);
			};
		}
		/**
		* `flow.drawio.svg` for a workspace path or a draft name.
		* Extensions `.drawio.svg`, `.drawio.xml`, `.drawio`, `.svg`, and `.xml` are
		* stripped once. Characters that would break `![[...]]` are dropped.
		*/
		function wikiSvgFileName(selected, draftName) {
			let stem = (selected ?? draftName).trim().split(/[/\\]/).pop() ?? "";
			const lower = stem.toLowerCase();
			if (lower.endsWith(".drawio.svg")) stem = stem.slice(0, -11);
			else if (lower.endsWith(".drawio.xml")) stem = stem.slice(0, -11);
			else if (lower.endsWith(".drawio")) stem = stem.slice(0, -7);
			else if (lower.endsWith(".svg")) stem = stem.slice(0, -4);
			else if (lower.endsWith(".xml")) stem = stem.slice(0, -4);
			stem = stem.replace(/[[\]|#\r\n]/g, "").trim();
			if (stem === "" || stem === "." || stem === "..") stem = "diagram";
			return `${stem}.drawio.svg`;
		}
		/** Workspace-relative path of the wiki image. */
		function wikiRelativePath(imageDir, fileName) {
			return `${parseImageDir(imageDir)}/${fileName}`;
		}
		/** The clipboard text: `![[flow.drawio.svg]]`. */
		function wikiEmbed(fileName) {
			return `![[${fileName}]]`;
		}
		function escapeAttr(value) {
			return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
		}
		/**
		* Put `mxfile` on the SVG `content` attribute. An existing attribute is
		* replaced; a picture without one gains it on the opening tag.
		*/
		function embedMxfileInSvg(svg, mxfile) {
			const attr = `content="${escapeAttr(mxfile)}"`;
			const start = svg.search(/<svg\b/i);
			if (start < 0) return svg;
			const end = svg.indexOf(">", start);
			if (end < 0) return svg;
			const open = svg.slice(start, end);
			if (/\bcontent\s*=/.test(open)) {
				const replaced = open.replace(/\scontent\s*=\s*(["'])[\s\S]*?\1/i, ` ${attr}`);
				return svg.slice(0, start) + replaced + svg.slice(end);
			}
			return svg.slice(0, start) + `<svg ${attr}` + svg.slice(start + 4);
		}
		//#endregion
		//#region \0dsh-css:/Users/kodyqywang/dsh-plugins-dev/dsh-drawio/src/client/board.module.css.mjs
		const css = ".vwl-ba_board{background:var(--dsh-color-bg,#fff);height:100%;min-height:0;color:var(--dsh-color-text,#1d2129);flex-direction:column;font-size:13px;display:flex;position:relative}.vwl-ba_empty{height:100%;color:var(--dsh-color-text-2,#86909c);text-align:center;justify-content:center;align-items:center;padding:24px;display:flex}.vwl-ba_toolbar{border-bottom:1px solid var(--dsh-color-border,#e5e6eb);flex-wrap:wrap;align-items:center;gap:6px;padding:6px 8px;display:flex}.vwl-ba_title{white-space:nowrap;font-size:14px;font-weight:600}.vwl-ba_root{color:var(--dsh-color-text-2,#86909c);text-overflow:ellipsis;white-space:nowrap;max-width:120px;font-size:11px;overflow:hidden}.vwl-ba_spacer{flex:1}.vwl-ba_btn{border:1px solid var(--dsh-color-border,#e5e6eb);background:var(--dsh-color-fill,#f7f8fa);color:inherit;cursor:pointer;white-space:nowrap;border-radius:4px;padding:3px 10px;font-size:12px}.vwl-ba_btn:hover:not(:disabled){border-color:var(--dsh-color-primary,#4080ff);color:var(--dsh-color-primary,#4080ff)}.vwl-ba_btn:disabled{opacity:.45;cursor:default}.vwl-ba_btnPrimary{border:1px solid var(--dsh-color-primary,#4080ff);background:var(--dsh-color-primary,#4080ff);color:#fff;cursor:pointer;white-space:nowrap;border-radius:4px;padding:3px 12px;font-size:12px}.vwl-ba_btnPrimary:disabled{opacity:.6;cursor:default}.vwl-ba_btnDanger{color:#fff;cursor:pointer;white-space:nowrap;background:#d4380d;border:1px solid #d4380d;border-radius:4px;padding:3px 12px;font-size:12px}.vwl-ba_btnDanger:hover:not(:disabled){background:#cf1322;border-color:#cf1322}.vwl-ba_btnDanger:disabled{opacity:.6;cursor:default}.vwl-ba_btnDangerGhost{border:1px solid var(--dsh-color-border,#e5e6eb);background:var(--dsh-color-fill,#f7f8fa);color:#d4380d;cursor:pointer;white-space:nowrap;border-radius:4px;padding:3px 10px;font-size:12px}.vwl-ba_btnDangerGhost:hover:not(:disabled){background:#d4380d1a;border-color:#d4380d}.vwl-ba_btnDangerGhost:disabled{opacity:.45;cursor:default}.vwl-ba_nameInput{border:1px solid var(--dsh-color-border,#e5e6eb);color:inherit;background:0 0;border-radius:4px;outline:none;width:170px;padding:3px 8px;font-size:12px}.vwl-ba_nameInput:focus{border-color:var(--dsh-color-primary,#4080ff)}.vwl-ba_main{flex:1;min-height:0;display:flex}.vwl-ba_filePane{border-right:1px solid var(--dsh-color-border,#e5e6eb);flex-direction:column;width:150px;min-width:120px;min-height:0;display:flex}.vwl-ba_fileHeader{color:var(--dsh-color-text-2,#86909c);border-bottom:1px solid var(--dsh-color-border,#e5e6eb);padding:6px 12px;font-size:12px}.vwl-ba_fileList{flex:1;min-height:0;padding:4px;overflow:auto}.vwl-ba_file{text-align:left;width:100%;color:inherit;cursor:pointer;background:0 0;border:none;border-radius:4px;align-items:center;gap:6px;padding:5px 8px;font-size:12px;display:flex}.vwl-ba_file:hover{background:var(--dsh-color-fill,#f7f8fa)}.vwl-ba_fileActive{background:color-mix(in srgb, var(--dsh-color-primary,#4080ff) 14%, transparent)}.vwl-ba_fileIcon{color:var(--dsh-color-primary,#4080ff);flex:none;display:inline-flex}.vwl-ba_fileName{text-overflow:ellipsis;white-space:nowrap;overflow:hidden}.vwl-ba_editPane{flex-direction:column;flex:1;min-width:0;min-height:0;display:flex}.vwl-ba_editorHeader,.vwl-ba_previewHeader{color:var(--dsh-color-text-2,#86909c);border-bottom:1px solid var(--dsh-color-border,#e5e6eb);background:var(--dsh-color-fill,#f7f8fa);flex:none;align-items:center;gap:10px;padding:5px 12px;font-size:12px;display:flex}.vwl-ba_editor{resize:none;min-height:80px;color:inherit;box-sizing:border-box;background:0 0;border:none;outline:none;flex:0 0 160px;width:100%;padding:10px 12px;font-family:SFMono-Regular,Consolas,Liberation Mono,Menlo,monospace;font-size:12px;line-height:1.5}.vwl-ba_preview{background:var(--dsh-color-bg,#fff);flex:1;min-height:0;position:relative}.vwl-ba_previewScroll{background:#fff;display:flex;position:absolute;inset:0;overflow:auto}.vwl-ba_previewSvg{flex:none;margin:auto}.vwl-ba_previewSvg svg{width:100%;height:100%;display:block}.vwl-ba_zoomLabel{color:var(--dsh-color-text-2,#86909c);text-align:center;white-space:nowrap;font-variant-numeric:tabular-nums;min-width:42px;font-size:12px}.vwl-ba_hint{color:var(--dsh-color-text-3,#c9cdd4);text-align:center;padding:24px;font-size:12px}.vwl-ba_error{color:#d4380d;white-space:pre-wrap;word-break:break-all;padding:10px 12px;font-family:SFMono-Regular,Consolas,monospace;font-size:12px}.vwl-ba_errorInline{color:#d4380d}.vwl-ba_errorBar{color:#d4380d;background:#d4380d0f;border-top:1px solid #d4380d4d;padding:4px 12px;font-size:12px}.vwl-ba_okBar{color:#389e0d;background:#389e0d0f;border-top:1px solid #389e0d4d;padding:4px 12px;font-size:12px}.vwl-ba_stats{margin-left:auto}.vwl-ba_editorFrame{background:#fff;border:none;flex:1;width:100%;min-height:0;display:block}.vwl-ba_btnActive{border:1px solid var(--dsh-color-primary,#4080ff);background:color-mix(in srgb, var(--dsh-color-primary,#4080ff) 14%, transparent);color:var(--dsh-color-primary,#4080ff);cursor:pointer;white-space:nowrap;border-radius:4px;padding:3px 10px;font-size:12px}.vwl-ba_btnDisabled{border:1px solid var(--dsh-color-border,#e5e6eb);background:var(--dsh-color-fill,#f7f8fa);color:var(--dsh-color-text-3,#c9cdd4);white-space:nowrap;border-radius:4px;padding:3px 10px;font-size:12px}.vwl-ba_okInline{color:#389e0d;text-overflow:ellipsis;white-space:nowrap;margin-left:auto;font-size:12px;overflow:hidden}.vwl-ba_headerEntry{width:28px;height:28px;color:var(--dsw-alias-label-secondary,currentColor);cursor:pointer;background:0 0;border:none;border-radius:999px;flex:none;justify-content:center;align-items:center;padding:0;display:inline-flex}.vwl-ba_headerEntry:hover{background:var(--dsw-alias-interactive-bg-hover,#0000000d)}@media (width<=767px){.vwl-ba_headerEntry{display:none}}.vwl-ba_entry{width:100%;color:inherit;cursor:pointer;text-align:left;background:0 0;border:none;border-radius:4px;align-items:center;gap:8px;padding:7px 12px;font-size:13px;display:none}.vwl-ba_entryIcon{color:var(--dsh-color-primary,#4080ff);display:inline-flex}@media (width<=767px){.vwl-ba_entry{display:flex}}";
		const tagId = "@imrocchan/dsh-drawio/board.module.css";
		if (typeof document !== "undefined") {
			let tag = document.querySelector("style[data-plugin-css=" + JSON.stringify(tagId) + "]");
			if (tag === null) {
				tag = document.createElement("style");
				tag.dataset.plugin = "@imrocchan/dsh-drawio";
				tag.dataset.pluginCss = tagId;
				document.head.appendChild(tag);
			}
			tag.textContent = css;
		}
		var board_module_css_default = {
			"board": "vwl-ba_board",
			"toolbar": "vwl-ba_toolbar",
			"btnPrimary": "vwl-ba_btnPrimary",
			"editorHeader": "vwl-ba_editorHeader",
			"editor": "vwl-ba_editor",
			"btnActive": "vwl-ba_btnActive",
			"previewSvg": "vwl-ba_previewSvg",
			"errorInline": "vwl-ba_errorInline",
			"btnDisabled": "vwl-ba_btnDisabled",
			"headerEntry": "vwl-ba_headerEntry",
			"zoomLabel": "vwl-ba_zoomLabel",
			"entryIcon": "vwl-ba_entryIcon",
			"btn": "vwl-ba_btn",
			"fileName": "vwl-ba_fileName",
			"errorBar": "vwl-ba_errorBar",
			"root": "vwl-ba_root",
			"spacer": "vwl-ba_spacer",
			"entry": "vwl-ba_entry",
			"fileActive": "vwl-ba_fileActive",
			"nameInput": "vwl-ba_nameInput",
			"fileList": "vwl-ba_fileList",
			"fileHeader": "vwl-ba_fileHeader",
			"file": "vwl-ba_file",
			"previewScroll": "vwl-ba_previewScroll",
			"okBar": "vwl-ba_okBar",
			"stats": "vwl-ba_stats",
			"main": "vwl-ba_main",
			"error": "vwl-ba_error",
			"editPane": "vwl-ba_editPane",
			"editorFrame": "vwl-ba_editorFrame",
			"title": "vwl-ba_title",
			"fileIcon": "vwl-ba_fileIcon",
			"okInline": "vwl-ba_okInline",
			"empty": "vwl-ba_empty",
			"filePane": "vwl-ba_filePane",
			"previewHeader": "vwl-ba_previewHeader",
			"btnDanger": "vwl-ba_btnDanger",
			"hint": "vwl-ba_hint",
			"btnDangerGhost": "vwl-ba_btnDangerGhost",
			"preview": "vwl-ba_preview"
		};
		//#endregion
		//#region src/client/board.tsx
		/**
		* The 画板 view: workspace diagram file list + XML editor + live SVG preview
		* (the shared zero-dependency translator runs right in the browser), with
		* save-to-workspace, PNG export and SVG copy.
		*
		* @module dsh-drawio/client/board
		*/
		const ICON_SVG = `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 4h16v13H4z"/><path d="M4 9h16"/><circle cx="7.5" cy="12.5" r="1.2" fill="currentColor" stroke="none"/><circle cx="12" cy="12.5" r="1.2" fill="currentColor" stroke="none"/><path d="M9 17l3-3 2 2 2-3"/></svg>`;
		const WARN_ICON_SVG = `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 8v5"/><circle cx="12" cy="16.2" r="0.8" fill="currentColor" stroke="none"/></svg>`;
		/**
		* A path the board can hand to `/dsh-drawio/read`: relative to `root`.
		* An address may carry either spelling.
		*/
		function workspaceRelative(root, path) {
			const normalize = (value) => value.replace(/\\/g, "/").replace(/\/+$/, "");
			const base = normalize(root);
			const target = normalize(path);
			if (base !== "" && (target === base || target.startsWith(`${base}/`))) return target === base ? "" : target.slice(base.length + 1);
			return path.replace(/\\/g, "/").replace(/^\/+/, "");
		}
		function BoardView({ makeApi, sessions, fontFamily, sessionId, onClose, narrowClose = false, openRequest = null, onQuotePath }) {
			const rootStore = (0, react.useMemo)(() => new WorkspaceRootStore({
				sessions,
				...sessionId !== void 0 && sessionId !== "" ? { readSelection: () => JSON.stringify({ sessionId }) } : {}
			}), [sessions, sessionId]);
			(0, react.useEffect)(() => {
				rootStore.start();
				return () => {
					rootStore.dispose();
				};
			}, [rootStore]);
			const root = (0, react.useSyncExternalStore)((0, react.useCallback)((listener) => rootStore.subscribe(listener), [rootStore]), (0, react.useCallback)(() => rootStore.getSnapshot(), [rootStore]), (0, react.useCallback)(() => rootStore.getSnapshot(), [rootStore]));
			const api = (0, react.useMemo)(() => root === "" ? null : makeApi(root), [root, makeApi]);
			const imageDir = (0, react.useSyncExternalStore)(subscribeHostImageDir, getHostImageDir, getHostImageDir);
			const [entries, setEntries] = (0, react.useState)(null);
			const [listError, setListError] = (0, react.useState)(null);
			const [selected, setSelected] = (0, react.useState)(null);
			/** Unsaved canvas: the official editor, loaded by a `load` message, no file yet. */
			const [drafting, setDrafting] = (0, react.useState)(false);
			const [editorOpen, setEditorOpen] = (0, react.useState)(false);
			const [editorNonce, setEditorNonce] = (0, react.useState)(0);
			const [editorSrc, setEditorSrc] = (0, react.useState)("");
			const rootRef = (0, react.useRef)(root);
			rootRef.current = root;
			const selectedRef = (0, react.useRef)(selected);
			selectedRef.current = selected;
			const entriesRef = (0, react.useRef)(entries);
			entriesRef.current = entries;
			const [xml, setXml] = (0, react.useState)("");
			const [draftName, setDraftName] = (0, react.useState)("");
			const draftNameRef = (0, react.useRef)(draftName);
			draftNameRef.current = draftName;
			const [saveState, setSaveState] = (0, react.useState)({ kind: "idle" });
			const [confirmDeletePath, setConfirmDeletePath] = (0, react.useState)(null);
			const [deleting, setDeleting] = (0, react.useState)(false);
			const [autoSaveEnabled, setAutoSaveEnabled] = (0, react.useState)(true);
			const lastSavedXmlRef = (0, react.useRef)("");
			const autoSavingRef = (0, react.useRef)(false);
			/** Monotonic document-session token; bumped on every file switch / reset. */
			const docSessionRef = (0, react.useRef)(0);
			/** Current iframe mount generation; matched against snapshots before writing. */
			const editorNonceRef = (0, react.useRef)(0);
			/** True only after the active iframe has finished loading the active document. */
			const editorReadyRef = (0, react.useRef)(false);
			/** First XML exported by the active iframe right after load (baseline for diffing). */
			const editorBaselineXmlRef = (0, react.useRef)(null);
			/** Nonce currently sampling the post-load baseline so we do not sample twice. */
			const editorBaselineSamplingNonceRef = (0, react.useRef)(-1);
			const [renderResult, setRenderResult] = (0, react.useState)(null);
			const [renderError, setRenderError] = (0, react.useState)(null);
			const editorRef = (0, react.useRef)(null);
			/** XML the draft iframe should load. Updated when the editor exports or saves. */
			const draftXmlRef = (0, react.useRef)(BLANK_DIAGRAM_XML);
			/** True once this draft canvas has accepted `load` — further loads would wipe shapes. */
			const draftLoadedRef = (0, react.useRef)(false);
			const draftingRef = (0, react.useRef)(false);
			const editorOpenRef = (0, react.useRef)(false);
			draftingRef.current = drafting;
			editorOpenRef.current = editorOpen;
			/** Scope key (`sessionId\0root`) for which initial last-file restoration has run. */
			const restoredKeyRef = (0, react.useRef)(null);
			/** Resolves the in-flight editor export, if a save is waiting on one. */
			const exportWaitRef = (0, react.useRef)(null);
			const cancelPendingExport = (0, react.useCallback)(() => {
				const pending = exportWaitRef.current;
				if (pending !== null) {
					exportWaitRef.current = null;
					window.clearTimeout(pending.timer);
					pending.resolve(null);
				}
			}, []);
			/**
			* Invalidate any in-flight export or auto-save bound to the previous document.
			* Called at the very start of every file switch, draft reset, workspace root
			* change, editor reload, or delete of the active file.
			*/
			const bumpDocSession = (0, react.useCallback)(() => {
				cancelPendingExport();
				const next = docSessionRef.current + 1;
				docSessionRef.current = next;
				editorReadyRef.current = false;
				editorBaselineXmlRef.current = null;
				editorBaselineSamplingNonceRef.current = -1;
				return next;
			}, [cancelPendingExport]);
			/** Mount a fresh drawio iframe locked to `targetPath` (or a blank draft when null). */
			const launchEditor = (0, react.useCallback)((targetRoot, targetPath) => {
				const nextNonce = editorNonceRef.current + 1;
				editorNonceRef.current = nextNonce;
				editorReadyRef.current = false;
				editorBaselineXmlRef.current = null;
				editorBaselineSamplingNonceRef.current = -1;
				setEditorSrc(drawioEditorUrl({
					root: targetRoot,
					path: targetPath
				}));
				setEditorNonce(nextNonce);
				setEditorOpen(true);
				return nextNonce;
			}, []);
			const [showFiles, setShowFiles] = (0, react.useState)(false);
			const [followEnabled, setFollowEnabled] = (0, react.useState)(true);
			const followRef = (0, react.useRef)(true);
			followRef.current = followEnabled;
			const [autoOpen, setAutoOpen] = (0, react.useState)(() => autoOpenEnabled());
			const toggleAutoOpen = () => {
				const next = !autoOpen;
				setAutoOpen(next);
				storeAutoOpen(next);
			};
			const refresh = (0, react.useCallback)(async () => {
				if (root === "" || api === null) {
					setEntries(null);
					return;
				}
				setListError(null);
				setEntries(null);
				try {
					const result = await api.list({ root });
					setEntries(result.entries);
				} catch (error) {
					setListError(error instanceof Error ? error.message : String(error));
					setEntries([]);
				}
			}, [root, api]);
			(0, react.useEffect)(() => {
				if (showFiles) refresh();
			}, [refresh, showFiles]);
			const lastKnownMtimeRef = (0, react.useRef)(null);
			/** Number of local disk saves currently in flight; pauses external-change polling. */
			const localSaveInFlightRef = (0, react.useRef)(0);
			/** Monotonic counter bumped on every local save start/finish to invalidate in-flight polls. */
			const localSaveGenRef = (0, react.useRef)(0);
			const recordKnownMtime = (0, react.useCallback)((mtime) => {
				lastKnownMtimeRef.current = mtime;
			}, []);
			const openFile = (0, react.useCallback)(async (path, quiet = false) => {
				if (root === "" || api === null) return false;
				const session = bumpDocSession();
				try {
					const result = await api.read({
						root,
						path
					});
					if (docSessionRef.current !== session) return false;
					setDrafting(false);
					setSelected(path);
					setDraftName(path.split("/").pop() ?? path);
					storeLastOpenedFile({
						sessionId,
						root,
						path
					});
					const loadedXml = diagramXmlForBoard(result.content);
					lastSavedXmlRef.current = loadedXml;
					draftXmlRef.current = loadedXml;
					setXml(loadedXml);
					recordKnownMtime(result.mtime);
					setSaveState({ kind: "idle" });
					launchEditor(root, path);
					return true;
				} catch (error) {
					if (docSessionRef.current !== session) return false;
					if (quiet) {
						if (error instanceof Error && (error.message.startsWith("not-found:") || error.message.startsWith("invalid:"))) clearLastOpenedFile({
							sessionId,
							root,
							path
						});
						setDrafting(false);
						setEditorOpen(false);
						setSelected(null);
						setDraftName("");
						lastSavedXmlRef.current = "";
						draftXmlRef.current = BLANK_DIAGRAM_XML;
						setXml("");
						setRenderResult(null);
						setRenderError(null);
						return false;
					}
					setRenderError(error instanceof Error ? error.message : String(error));
					return false;
				}
			}, [
				root,
				api,
				sessionId,
				bumpDocSession,
				launchEditor
			]);
			const previousRoot = (0, react.useRef)(root);
			(0, react.useEffect)(() => {
				const from = previousRoot.current;
				previousRoot.current = root;
				if (from === root) return;
				bumpDocSession();
				if (selected === null || root === "") {
					setDrafting(false);
					setEditorOpen(false);
					setSelected(null);
					lastSavedXmlRef.current = "";
					draftXmlRef.current = BLANK_DIAGRAM_XML;
					setXml("");
					setRenderResult(null);
					setRenderError(null);
					setDraftName("");
					return;
				}
				openFile(selected, true);
			}, [
				root,
				selected,
				openFile,
				bumpDocSession
			]);
			(0, react.useEffect)(() => {
				if (xml.trim() === "") {
					setRenderResult(null);
					setRenderError(null);
					return;
				}
				const timer = setTimeout(() => {
					try {
						const diagram = parseDiagrams(xml)[0];
						let vertices = 0;
						let edges = 0;
						const walk = (cells) => {
							for (const cell of cells) {
								if (cell.edge) edges += 1;
								else if (cell.vertex) vertices += 1;
								walk(cell.children);
							}
						};
						walk(diagram.cells);
						const svg = diagramToSvg(diagram, { fontFamily });
						setRenderResult({
							svg,
							vertices,
							edges
						});
						setRenderError(null);
					} catch (error) {
						setRenderResult(null);
						setRenderError(error instanceof Error ? error.message : String(error));
					}
				}, 350);
				return () => {
					clearTimeout(timer);
				};
			}, [xml, fontFamily]);
			const requestEmbeddedSvg = (0, react.useCallback)(() => {
				const iframe = editorRef.current;
				const frame = iframe?.contentWindow;
				if (iframe == null || frame == null) return Promise.resolve(null);
				try {
					if (!(iframe.contentDocument !== null && iframe.contentDocument.querySelectorAll(".geDiagramContainer svg path, .geDiagramContainer svg rect, .geDiagramContainer foreignObject").length > 0)) return Promise.resolve(null);
				} catch {
					return Promise.resolve(null);
				}
				const pending = exportWaitRef.current;
				if (pending !== null) {
					window.clearTimeout(pending.timer);
					pending.resolve(null);
				}
				return new Promise((resolve) => {
					const timer = window.setTimeout(() => {
						if (exportWaitRef.current?.resolve === resolve) exportWaitRef.current = null;
						resolve(null);
					}, 2e4);
					exportWaitRef.current = {
						kind: "svg",
						resolve,
						timer
					};
					frame.postMessage(JSON.stringify({
						action: "export",
						format: "xmlsvg",
						asText: true
					}), window.location.origin);
				});
			}, []);
			/** Current mxfile from the open editor. Null when the iframe is not answering. */
			const requestEditorXml = (0, react.useCallback)(() => {
				const frame = editorRef.current?.contentWindow;
				if (frame == null) return Promise.resolve(null);
				const pending = exportWaitRef.current;
				if (pending !== null) {
					window.clearTimeout(pending.timer);
					pending.resolve(null);
				}
				return new Promise((resolve) => {
					const timer = window.setTimeout(() => {
						if (exportWaitRef.current?.resolve === resolve) exportWaitRef.current = null;
						resolve(null);
					}, 8e3);
					exportWaitRef.current = {
						kind: "xml",
						resolve,
						timer
					};
					frame.postMessage(JSON.stringify({
						action: "export",
						format: "xml"
					}), window.location.origin);
				});
			}, []);
			/** Bytes to write. `.svg` must stay an embedded SVG; other paths keep the mxfile. */
			const contentForDisk = (0, react.useCallback)(async (path, mxfile) => {
				if (!path.toLowerCase().endsWith(".svg")) return mxfile;
				return requestEmbeddedSvg();
			}, [requestEmbeddedSvg]);
			const saveFile = (0, react.useCallback)(async () => {
				if (root === "" || api === null) return;
				const session = docSessionRef.current;
				const targetRoot = root;
				const targetPath = diagramSavePath(draftName, selected, imageDir);
				setSaveState({ kind: "busy" });
				let contentXml = xml;
				if (editorOpenRef.current && editorRef.current?.contentWindow != null && (!draftingRef.current || draftLoadedRef.current)) {
					const exported = await requestEditorXml();
					if (docSessionRef.current !== session) return;
					if (exported !== null && exported.trim() !== "") {
						contentXml = exported;
						draftXmlRef.current = exported;
						setXml(exported);
					}
				}
				if (contentXml.trim() === "") {
					setSaveState({ kind: "idle" });
					return;
				}
				try {
					const content = await contentForDisk(targetPath, contentXml);
					if (docSessionRef.current !== session) return;
					if (content === null) {
						setSaveState({
							kind: "err",
							message: t("save.svgExportFailed")
						});
						return;
					}
					localSaveInFlightRef.current += 1;
					localSaveGenRef.current += 1;
					try {
						const result = await api.save({
							root: targetRoot,
							path: targetPath,
							content
						});
						if (docSessionRef.current !== session) return;
						lastSavedXmlRef.current = contentXml;
						editorBaselineXmlRef.current = contentXml;
						editorReadyRef.current = editorOpenRef.current;
						setDrafting(false);
						setSelected(result.path);
						storeLastOpenedFile({
							sessionId,
							root: targetRoot,
							path: result.path
						});
						recordKnownMtime(result.mtime);
						localSaveGenRef.current += 1;
						setSaveState({
							kind: "ok",
							message: `${t("save.ok")}: ${result.path}`
						});
						refresh();
					} finally {
						localSaveInFlightRef.current = Math.max(0, localSaveInFlightRef.current - 1);
					}
				} catch (error) {
					if (docSessionRef.current !== session) return;
					setSaveState({
						kind: "err",
						message: error instanceof Error ? error.message : String(error)
					});
				}
			}, [
				root,
				api,
				sessionId,
				xml,
				draftName,
				selected,
				imageDir,
				refresh,
				contentForDisk,
				requestEditorXml
			]);
			const exportPng = (0, react.useCallback)(async () => {
				if (renderResult === null) return;
				try {
					const blob = new Blob([renderResult.svg], { type: "image/svg+xml;charset=utf-8" });
					const url = URL.createObjectURL(blob);
					const image = new Image();
					await new Promise((resolveImage, reject) => {
						image.onload = () => resolveImage();
						image.onerror = () => reject(/* @__PURE__ */ new Error("SVG decode failed"));
						image.src = url;
					});
					const canvas = document.createElement("canvas");
					const scale = 2;
					canvas.width = image.naturalWidth * scale;
					canvas.height = image.naturalHeight * scale;
					const ctx2d = canvas.getContext("2d");
					if (ctx2d === null) throw new Error("canvas unavailable");
					ctx2d.fillStyle = "#ffffff";
					ctx2d.fillRect(0, 0, canvas.width, canvas.height);
					ctx2d.drawImage(image, 0, 0, canvas.width, canvas.height);
					URL.revokeObjectURL(url);
					const pngUrl = canvas.toDataURL("image/png");
					const anchor = document.createElement("a");
					anchor.href = pngUrl;
					anchor.download = `${(draftName || "diagram").replace(/\.(drawio|xml|svg)$/i, "")}.png`;
					anchor.click();
					setSaveState({
						kind: "ok",
						message: t("export.done")
					});
				} catch (error) {
					setSaveState({
						kind: "err",
						message: `${t("export.err")}: ${error instanceof Error ? error.message : String(error)}`
					});
				}
			}, [renderResult, draftName]);
			const copySvg = (0, react.useCallback)(async () => {
				if (renderResult === null) return;
				try {
					await navigator.clipboard.writeText(renderResult.svg);
					setSaveState({
						kind: "ok",
						message: t("copied")
					});
				} catch (error) {
					setSaveState({
						kind: "err",
						message: error instanceof Error ? error.message : String(error)
					});
				}
			}, [renderResult]);
			const currentAbsolutePath = (0, react.useMemo)(() => {
				const rel = selected ?? (draftName.trim() !== "" ? draftName.trim() : "");
				return rel === "" ? "" : resolveAbsolutePath(root, rel);
			}, [
				root,
				selected,
				draftName
			]);
			const copyPath = (0, react.useCallback)(async () => {
				if (currentAbsolutePath === "") return;
				try {
					await navigator.clipboard.writeText(currentAbsolutePath);
					setSaveState({
						kind: "ok",
						message: t("path.copied")
					});
				} catch (error) {
					setSaveState({
						kind: "err",
						message: error instanceof Error ? error.message : String(error)
					});
				}
			}, [currentAbsolutePath]);
			const quotePath = (0, react.useCallback)(() => {
				if (currentAbsolutePath === "" || onQuotePath === void 0) return;
				const ok = onQuotePath(currentAbsolutePath);
				setSaveState(ok ? {
					kind: "ok",
					message: t("path.quoted")
				} : {
					kind: "err",
					message: t("path.quoteErr")
				});
			}, [currentAbsolutePath, onQuotePath]);
			const copyWiki = (0, react.useCallback)(async () => {
				if (root === "" || api === null) return;
				setSaveState({ kind: "busy" });
				try {
					let svg = null;
					const editorReady = editorOpenRef.current && editorRef.current?.contentWindow != null;
					if (editorReady) svg = await requestEmbeddedSvg();
					if (svg === null) {
						let mxfile = xml;
						if (editorReady) {
							const exported = await requestEditorXml();
							if (exported !== null && exported.trim() !== "") mxfile = exported;
						}
						if (mxfile.trim() === "" || renderResult === null) {
							setSaveState({
								kind: "err",
								message: t("wiki.empty")
							});
							return;
						}
						svg = embedMxfileInSvg(renderResult.svg, mxfile);
					}
					const fileName = wikiSvgFileName(selected, draftName);
					const rel = wikiRelativePath(imageDir, fileName);
					localSaveInFlightRef.current += 1;
					localSaveGenRef.current += 1;
					try {
						const saved = await api.save({
							root,
							path: rel,
							content: svg
						});
						if (selectedRef.current === saved.path) recordKnownMtime(saved.mtime);
						localSaveGenRef.current += 1;
					} finally {
						localSaveInFlightRef.current = Math.max(0, localSaveInFlightRef.current - 1);
					}
					await navigator.clipboard.writeText(wikiEmbed(fileName));
					setSaveState({
						kind: "ok",
						message: t("wiki.copied", { name: fileName })
					});
				} catch (error) {
					setSaveState({
						kind: "err",
						message: `${t("wiki.err")}: ${error instanceof Error ? error.message : String(error)}`
					});
				}
			}, [
				root,
				api,
				xml,
				renderResult,
				selected,
				draftName,
				imageDir,
				requestEmbeddedSvg,
				requestEditorXml
			]);
			const popoutRef = (0, react.useRef)(null);
			const requestKey = openRequest?.key ?? "";
			const requestPath = openRequest?.path ?? "";
			(0, react.useEffect)(() => {
				if (requestKey === "" || requestPath === "" || root === "" || api === null) return;
				const rel = workspaceRelative(root, requestPath);
				if (rel === "") return;
				let cancelled = false;
				const session = bumpDocSession();
				(async () => {
					try {
						const result = await api.read({
							root,
							path: rel
						});
						if (cancelled || docSessionRef.current !== session) return;
						const loadedXml = diagramXmlForBoard(result.content);
						setDrafting(false);
						setSelected(rel);
						setDraftName(rel.split("/").pop() ?? rel);
						storeLastOpenedFile({
							sessionId,
							root,
							path: rel
						});
						lastSavedXmlRef.current = loadedXml;
						draftXmlRef.current = loadedXml;
						setXml(loadedXml);
						recordKnownMtime(result.mtime);
						setSaveState({ kind: "idle" });
						launchEditor(root, rel);
					} catch (error) {
						if (cancelled || docSessionRef.current !== session) return;
						setRenderError(error instanceof Error ? error.message : String(error));
					}
				})();
				return () => {
					cancelled = true;
				};
			}, [
				requestKey,
				requestPath,
				root,
				api,
				sessionId,
				bumpDocSession,
				launchEditor
			]);
			const persistFromEditor = (0, react.useCallback)(async (xml) => {
				if (root === "" || api === null) return;
				const session = docSessionRef.current;
				const targetRoot = root;
				const path = selected ?? diagramSavePath(draftName, null, imageDir);
				setSaveState({ kind: "busy" });
				try {
					const content = await contentForDisk(path, xml);
					if (docSessionRef.current !== session) return;
					if (content === null) {
						setSaveState({
							kind: "err",
							message: t("save.svgExportFailed")
						});
						return;
					}
					localSaveInFlightRef.current += 1;
					localSaveGenRef.current += 1;
					try {
						const result = await api.save({
							root: targetRoot,
							path,
							content
						});
						if (docSessionRef.current !== session) return;
						lastSavedXmlRef.current = xml;
						editorBaselineXmlRef.current = xml;
						setDrafting(false);
						setSelected(result.path);
						storeLastOpenedFile({
							sessionId,
							root: targetRoot,
							path: result.path
						});
						recordKnownMtime(result.mtime);
						localSaveGenRef.current += 1;
						draftXmlRef.current = xml;
						setXml(xml);
						setSaveState({
							kind: "ok",
							message: `${t("save.ok")}: ${result.path}`
						});
						refresh();
					} finally {
						localSaveInFlightRef.current = Math.max(0, localSaveInFlightRef.current - 1);
					}
				} catch (error) {
					if (docSessionRef.current !== session) return;
					setSaveState({
						kind: "err",
						message: error instanceof Error ? error.message : String(error)
					});
				}
			}, [
				root,
				api,
				sessionId,
				selected,
				draftName,
				imageDir,
				refresh,
				contentForDisk
			]);
			/**
			* Mark the current iframe ready for periodic auto-save, after capturing its
			* post-load XML as a baseline so drawio's own serialization differences never
			* trigger a spurious write on a freshly opened file.
			*/
			const markEditorReady = (0, react.useCallback)((session, nonce) => {
				if (docSessionRef.current !== session || editorNonceRef.current !== nonce) return;
				if (editorReadyRef.current) return;
				if (draftingRef.current) {
					draftLoadedRef.current = true;
					editorBaselineXmlRef.current = BLANK_DIAGRAM_XML;
					editorReadyRef.current = true;
					return;
				}
				if (editorBaselineSamplingNonceRef.current === nonce) return;
				editorBaselineSamplingNonceRef.current = nonce;
				(async () => {
					try {
						const exported = await requestEditorXml();
						if (docSessionRef.current !== session || editorNonceRef.current !== nonce) return;
						if (exported !== null && exported.trim() !== "") {
							editorBaselineXmlRef.current = exported;
							editorReadyRef.current = true;
						}
					} finally {
						if (editorBaselineSamplingNonceRef.current === nonce) editorBaselineSamplingNonceRef.current = -1;
					}
				})();
			}, [requestEditorXml]);
			const injectEditorXml = (0, react.useCallback)(async () => {
				if (root === "" || api === null || selected === null || !editorOpen || draftingRef.current) return;
				const session = docSessionRef.current;
				const nonce = editorNonceRef.current;
				const targetPath = selected;
				for (let attempt = 0; attempt < 14; attempt += 1) {
					if (!editorOpenRef.current || draftingRef.current) return;
					if (docSessionRef.current !== session || editorNonceRef.current !== nonce) return;
					if (editorReadyRef.current) return;
					const iframe = editorRef.current;
					if (iframe === void 0 || iframe === null) {
						await new Promise((resolve) => window.setTimeout(resolve, 1500));
						continue;
					}
					try {
						const doc = iframe.contentDocument;
						if (doc !== null && doc.querySelectorAll(".geDiagramContainer svg path, .geDiagramContainer svg rect, .geDiagramContainer foreignObject").length > 0) {
							markEditorReady(session, nonce);
							return;
						}
					} catch {}
					try {
						const info = await api.read({
							root,
							path: targetPath
						});
						if (draftingRef.current || !editorOpenRef.current) return;
						if (docSessionRef.current !== session || editorNonceRef.current !== nonce) return;
						if (editorReadyRef.current) return;
						const xml = diagramXmlForBoard(info.content);
						const target = iframe.contentWindow;
						if (target !== null) {
							target.postMessage({
								event: "load",
								data: { xml }
							}, window.location.origin);
							target.postMessage(JSON.stringify({
								action: "load",
								xml
							}), window.location.origin);
						}
					} catch {}
					await new Promise((resolve) => window.setTimeout(resolve, 2e3));
				}
			}, [
				editorOpen,
				root,
				api,
				selected,
				markEditorReady
			]);
			(0, react.useEffect)(() => {
				if (!editorOpen) return;
				const session = docSessionRef.current;
				const nonce = editorNonceRef.current;
				injectEditorXml();
				const onMessage = (event) => {
					const frame = editorRef.current?.contentWindow;
					if (frame === void 0 || event.source !== frame) return;
					let data = event.data;
					if (typeof data === "string") try {
						data = JSON.parse(data);
					} catch {
						return;
					}
					if (typeof data !== "object" || data === null) return;
					const message = data;
					if (message.event === "export") {
						const pending = exportWaitRef.current;
						if (pending === null) return;
						if (pending.kind === "xml" && typeof message.xml === "string" && message.xml.trim() !== "") {
							exportWaitRef.current = null;
							window.clearTimeout(pending.timer);
							pending.resolve(message.xml);
							return;
						}
						if (pending.kind === "svg" && typeof message.data === "string") {
							exportWaitRef.current = null;
							window.clearTimeout(pending.timer);
							pending.resolve(svgTextFromExport(message.data));
						}
						return;
					}
					if (message.event === "init") {
						if (!draftingRef.current) injectEditorXml();
						return;
					}
					if (message.event === "load") {
						markEditorReady(session, nonce);
						return;
					}
					if (message.event === "save" && typeof message.xml === "string") persistFromEditor(message.xml);
				};
				window.addEventListener("message", onMessage);
				return () => window.removeEventListener("message", onMessage);
			}, [
				editorOpen,
				editorNonce,
				root,
				api,
				selected,
				persistFromEditor,
				injectEditorXml,
				markEditorReady
			]);
			(0, react.useEffect)(() => {
				if (!editorOpen || !drafting) return;
				const session = docSessionRef.current;
				const nonce = editorNonceRef.current;
				draftLoadedRef.current = false;
				let posted = false;
				let booted = false;
				let attempts = 0;
				let timer = 0;
				const post = () => {
					const target = editorRef.current?.contentWindow;
					if (target === null || target === void 0 || draftLoadedRef.current) return;
					target.postMessage(JSON.stringify({
						action: "load",
						xml: draftXmlRef.current
					}), window.location.origin);
					posted = true;
				};
				const tick = () => {
					attempts += 1;
					if (draftLoadedRef.current || attempts > 40) {
						draftLoadedRef.current = true;
						markEditorReady(session, nonce);
						window.clearInterval(timer);
						return;
					}
					let visibility = null;
					try {
						const diagram = editorRef.current?.contentDocument?.querySelector(".geDiagramContainer");
						visibility = diagram instanceof HTMLElement ? diagram.style.visibility : null;
					} catch {
						visibility = null;
					}
					const step = draftLoadStep({
						loaded: draftLoadedRef.current,
						posted,
						diagramVisibility: visibility,
						booted
					});
					if (step === "stop") {
						draftLoadedRef.current = true;
						markEditorReady(session, nonce);
						window.clearInterval(timer);
						return;
					}
					if (step === "post") post();
				};
				const onMessage = (event) => {
					const frame = editorRef.current?.contentWindow;
					if (frame === void 0 || event.source !== frame) return;
					let data = event.data;
					if (typeof data === "string") try {
						data = JSON.parse(data);
					} catch {
						return;
					}
					if (typeof data !== "object" || data === null) return;
					const eventName = data.event;
					if (eventName === "init") {
						booted = true;
						post();
					} else if (eventName === "load") {
						draftLoadedRef.current = true;
						markEditorReady(session, nonce);
					}
				};
				timer = window.setInterval(tick, 400);
				window.addEventListener("message", onMessage);
				return () => {
					window.clearInterval(timer);
					window.removeEventListener("message", onMessage);
				};
			}, [
				editorOpen,
				drafting,
				editorNonce,
				markEditorReady
			]);
			const syncSavedFromPopout = (0, react.useCallback)((saved, popback) => {
				if (saved.root === root && saved.path === selected && root !== "" && selected !== null) {
					if (typeof saved.mtime === "number") {
						recordKnownMtime(saved.mtime);
						localSaveGenRef.current += 1;
					}
					bumpDocSession();
					launchEditor(root, selected);
					setSaveState({
						kind: "ok",
						message: popback ? t("popback.done") : `${t("save.ok")}: ${selected}`
					});
				} else if (popback) setSaveState({
					kind: "ok",
					message: t("popback.done")
				});
				refresh();
				if (popback) {
					window.dispatchEvent(new CustomEvent("dsh-drawio:open-col"));
					try {
						popoutRef.current?.postMessage({ event: "dsh-popback-done" }, window.location.origin);
					} catch {}
				}
			}, [
				root,
				selected,
				bumpDocSession,
				launchEditor,
				refresh,
				recordKnownMtime
			]);
			const openPopout = (0, react.useCallback)(() => {
				if (root === "" || selected === null) return;
				const url = `/drawio/popout.html?v=4&root=${encodeURIComponent(root)}&path=${encodeURIComponent(selected)}&autosave=${autoSaveEnabled ? "1" : "0"}`;
				const win = window.open(url, "_blank");
				if (win !== null) popoutRef.current = win;
			}, [
				root,
				selected,
				autoSaveEnabled
			]);
			(0, react.useEffect)(() => {
				const onMessage = (event) => {
					const popout = popoutRef.current;
					if (popout === null || event.source !== popout) return;
					let data = event.data;
					if (typeof data === "string") try {
						data = JSON.parse(data);
					} catch {
						return;
					}
					if (typeof data !== "object" || data === null) return;
					const message = data;
					if (message.event === "dsh-popout-saved") {
						syncSavedFromPopout(message, false);
						return;
					}
					if (message.event === "dsh-popback-saved") syncSavedFromPopout(message, true);
				};
				window.addEventListener("message", onMessage);
				return () => window.removeEventListener("message", onMessage);
			}, [syncSavedFromPopout]);
			(0, react.useEffect)(() => {
				if (!editorOpen || root === "" || api === null || selected === null || drafting) return;
				let cancelled = false;
				let polling = false;
				const timer = window.setInterval(() => {
					if (cancelled || polling || !followRef.current) return;
					if (localSaveInFlightRef.current > 0 || autoSavingRef.current) return;
					polling = true;
					const pollSaveGen = localSaveGenRef.current;
					const pollSession = docSessionRef.current;
					(async () => {
						try {
							const mtime = await fileMtimeOf(api, root, selected);
							if (cancelled || docSessionRef.current !== pollSession) return;
							if (selectedRef.current !== selected || rootRef.current !== root) return;
							if (lastKnownMtimeRef.current === null && mtime !== null) {
								recordKnownMtime(mtime);
								return;
							}
							if (!shouldInspectExternalChange({
								mtime,
								lastKnownMtime: lastKnownMtimeRef.current,
								localSaveInFlight: localSaveInFlightRef.current > 0 || autoSavingRef.current,
								pollSaveGen,
								currentSaveGen: localSaveGenRef.current
							})) return;
							const readResult = await api.read({
								root,
								path: selected
							});
							if (cancelled || docSessionRef.current !== pollSession) return;
							if (selectedRef.current !== selected || rootRef.current !== root) return;
							if (localSaveInFlightRef.current > 0 || autoSavingRef.current || localSaveGenRef.current !== pollSaveGen) return;
							recordKnownMtime(readResult.mtime);
							const diskXml = diagramXmlForBoard(readResult.content);
							if (!isExternalXmlDifferent({
								diskXml,
								lastSavedXml: lastSavedXmlRef.current,
								baselineXml: editorBaselineXmlRef.current
							})) return;
							lastSavedXmlRef.current = diskXml;
							draftXmlRef.current = diskXml;
							setXml(diskXml);
							const frame = editorRef.current?.contentWindow;
							if (editorReadyRef.current && frame != null) {
								const currentNonce = editorNonceRef.current;
								editorReadyRef.current = false;
								editorBaselineXmlRef.current = null;
								editorBaselineSamplingNonceRef.current = -1;
								frame.postMessage(JSON.stringify({
									action: "load",
									xml: diskXml
								}), window.location.origin);
								window.setTimeout(() => {
									if (!cancelled && docSessionRef.current === pollSession && editorNonceRef.current === currentNonce && !editorReadyRef.current) markEditorReady(pollSession, currentNonce);
								}, 1500);
							} else {
								bumpDocSession();
								launchEditor(root, selected);
							}
							setSaveState({
								kind: "ok",
								message: t("editor.externalReload")
							});
						} catch {} finally {
							polling = false;
						}
					})();
				}, 2500);
				return () => {
					cancelled = true;
					window.clearInterval(timer);
				};
			}, [
				editorOpen,
				root,
				api,
				selected,
				drafting,
				bumpDocSession,
				launchEditor,
				markEditorReady,
				recordKnownMtime
			]);
			(0, react.useEffect)(() => {
				if (root === "" || api === null) {
					restoredKeyRef.current = null;
					return;
				}
				const targetBelongsToBoard = (target) => {
					if (target.root !== void 0 && target.root !== root) return false;
					if (sessionId !== void 0) {
						if (target.sessionId !== void 0) {
							let byId;
							try {
								byId = sessions.getSnapshot()?.byId;
							} catch {
								byId = void 0;
							}
							return isActivityForSession(target.sessionId, sessionId, byId);
						}
						return selectedRef.current === target.path;
					}
					return true;
				};
				const openIfNew = (target) => {
					if (!targetBelongsToBoard(target)) return;
					(async () => {
						if (selectedRef.current !== target.path) {
							await openFile(target.path, true);
							return;
						}
						if (!editorOpenRef.current) {
							bumpDocSession();
							launchEditor(root, target.path);
						}
					})();
				};
				let cancelled = false;
				let retryTimer;
				const RETRY_DELAYS_MS = [
					500,
					1500,
					3e3
				];
				const restoreSaved = (attempt = 0) => {
					if (cancelled) return;
					if (requestPath !== "" || selectedRef.current !== null || draftingRef.current) {
						restoredKeyRef.current = restoreKey;
						return;
					}
					const savedPath = readLastOpenedFile({
						sessionId,
						root
					});
					if (savedPath === null) {
						restoredKeyRef.current = restoreKey;
						return;
					}
					openFile(savedPath, true).then((ok) => {
						if (cancelled) return;
						if (ok) {
							restoredKeyRef.current = restoreKey;
							return;
						}
						if (selectedRef.current !== null || draftingRef.current || readLastOpenedFile({
							sessionId,
							root
						}) === null) {
							restoredKeyRef.current = restoreKey;
							return;
						}
						const delay = RETRY_DELAYS_MS[attempt];
						if (delay !== void 0) retryTimer = window.setTimeout(() => {
							restoreSaved(attempt + 1);
						}, delay);
					});
				};
				const unsubscribe = subscribeOpenPath(openIfNew);
				const restoreKey = `${sessionId ?? ""}\0${root}`;
				const queued = drainOpenPaths(targetBelongsToBoard);
				if (queued.length > 0) {
					const latest = queued[queued.length - 1];
					openFile(latest.path, true).then((ok) => {
						if (cancelled) return;
						if (ok) restoredKeyRef.current = restoreKey;
						else if (restoredKeyRef.current !== restoreKey) restoreSaved(0);
					});
				} else if (restoredKeyRef.current !== restoreKey) restoreSaved(0);
				return () => {
					cancelled = true;
					if (retryTimer !== void 0) window.clearTimeout(retryTimer);
					unsubscribe();
				};
			}, [
				root,
				api,
				sessionId,
				sessions,
				requestPath,
				openFile,
				bumpDocSession,
				launchEditor
			]);
			(0, react.useEffect)(() => {
				if (root === "" || api === null) return;
				if (!showFiles) return;
				refresh();
				const timer = window.setInterval(() => {
					if (!followRef.current) return;
					api.list({ root }).then((result) => {
						setEntries((prev) => {
							if (prev === null) return prev;
							const key = (list) => list.map((e) => `${e.path}:${e.mtime}`).join("|");
							return key(result.entries) === key(prev) ? prev : result.entries;
						});
					}).catch(() => {});
				}, 5e3);
				return () => window.clearInterval(timer);
			}, [
				root,
				api,
				showFiles,
				refresh
			]);
			const newFile = () => {
				bumpDocSession();
				const name = `diagram-${Date.now().toString(36)}.drawio.svg`;
				draftXmlRef.current = BLANK_DIAGRAM_XML;
				lastSavedXmlRef.current = BLANK_DIAGRAM_XML;
				draftLoadedRef.current = false;
				setDrafting(true);
				setSelected(null);
				setDraftName(name);
				setXml(BLANK_DIAGRAM_XML);
				setRenderResult(null);
				setRenderError(null);
				setSaveState({ kind: "idle" });
				launchEditor(root, null);
			};
			const confirmDelete = (0, react.useCallback)(async () => {
				if (confirmDeletePath === null || root === "" || api === null || deleting) return;
				const targetPath = confirmDeletePath;
				setDeleting(true);
				try {
					await api.delete({
						root,
						path: targetPath
					});
					setEntries((prev) => prev === null ? prev : prev.filter((item) => item.path !== targetPath));
					if (selectedRef.current === targetPath) {
						bumpDocSession();
						clearLastOpenedFile({
							sessionId,
							root,
							path: targetPath
						});
						setSelected(null);
						setDrafting(false);
						setEditorOpen(false);
						setDraftName("");
						lastSavedXmlRef.current = "";
						draftXmlRef.current = BLANK_DIAGRAM_XML;
						setXml("");
						setRenderResult(null);
						setRenderError(null);
						recordKnownMtime(null);
					}
					setSaveState({
						kind: "ok",
						message: t("delete.ok", { path: targetPath })
					});
					setConfirmDeletePath(null);
				} catch (error) {
					setSaveState({
						kind: "err",
						message: `${t("delete.err")}: ${error instanceof Error ? error.message : String(error)}`
					});
					setConfirmDeletePath(null);
				} finally {
					setDeleting(false);
				}
			}, [
				confirmDeletePath,
				root,
				api,
				sessionId,
				deleting,
				bumpDocSession
			]);
			(0, react.useEffect)(() => {
				if (confirmDeletePath === null) return;
				const onKeyDown = (event) => {
					if (event.key === "Escape" && !deleting) setConfirmDeletePath(null);
				};
				window.addEventListener("keydown", onKeyDown);
				return () => window.removeEventListener("keydown", onKeyDown);
			}, [confirmDeletePath, deleting]);
			(0, react.useEffect)(() => {
				if (!autoSaveEnabled || root === "" || api === null) return;
				const liveState = () => ({
					sessionId: docSessionRef.current,
					editorNonce: editorNonceRef.current,
					root: rootRef.current,
					selected: selectedRef.current,
					editorOpen: editorOpenRef.current,
					showSource: false
				});
				const timer = window.setInterval(() => {
					if (autoSavingRef.current || deleting || confirmDeletePath !== null) return;
					(async () => {
						const target = resolveAutoSaveTarget({
							mode: "editor",
							root: rootRef.current,
							selected: selectedRef.current,
							drafting: draftingRef.current,
							draftName: draftNameRef.current,
							imageDir,
							editorOpen: editorOpenRef.current,
							editorReady: editorReadyRef.current,
							draftLoaded: draftLoadedRef.current,
							showSource: false,
							existingPaths: entriesRef.current?.map((item) => item.path)
						});
						if (target === null) return;
						const snapshot = {
							sessionId: docSessionRef.current,
							editorNonce: editorNonceRef.current,
							mode: "editor",
							root: rootRef.current,
							path: target.path,
							wasNew: target.wasNew
						};
						autoSavingRef.current = true;
						try {
							const exported = await requestEditorXml();
							if (!isAutoSaveSnapshotValid(snapshot, liveState())) return;
							if (!shouldAutoSaveXml({
								xml: exported,
								lastSavedXml: lastSavedXmlRef.current,
								baselineXml: editorBaselineXmlRef.current,
								wasNew: snapshot.wasNew,
								blankXml: BLANK_DIAGRAM_XML
							})) return;
							const content = await contentForDisk(snapshot.path, exported);
							if (content === null || !isAutoSaveSnapshotValid(snapshot, liveState())) return;
							localSaveInFlightRef.current += 1;
							localSaveGenRef.current += 1;
							try {
								const result = await api.save({
									root: snapshot.root,
									path: snapshot.path,
									content
								});
								if (docSessionRef.current !== snapshot.sessionId) return;
								lastSavedXmlRef.current = exported;
								editorBaselineXmlRef.current = exported;
								draftXmlRef.current = exported;
								setXml(exported);
								setDrafting(false);
								setSelected(result.path);
								storeLastOpenedFile({
									sessionId,
									root: snapshot.root,
									path: result.path
								});
								recordKnownMtime(result.mtime);
								localSaveGenRef.current += 1;
								setSaveState({
									kind: "ok",
									message: `${t("autosave.ok")}: ${result.path}`
								});
								if (snapshot.wasNew) refresh();
							} finally {
								localSaveInFlightRef.current = Math.max(0, localSaveInFlightRef.current - 1);
							}
						} catch {} finally {
							autoSavingRef.current = false;
						}
					})();
				}, 5e3);
				return () => window.clearInterval(timer);
			}, [
				autoSaveEnabled,
				root,
				api,
				sessionId,
				deleting,
				confirmDeletePath,
				imageDir,
				requestEditorXml,
				contentForDisk,
				refresh
			]);
			if (root === "") return /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
				className: board_module_css_default.board,
				children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
					className: board_module_css_default.empty,
					children: t("panel.noRoot")
				})
			});
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
				className: board_module_css_default.board,
				"data-dsh-drawio-board": true,
				children: [
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: board_module_css_default.toolbar,
						children: [
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
								className: board_module_css_default.title,
								children: t("panel.title")
							}),
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
								className: board_module_css_default.root,
								title: root,
								children: root
							}),
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
								type: "button",
								className: board_module_css_default.btn,
								onClick: () => void refresh(),
								children: t("files.refresh")
							}),
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
								type: "button",
								className: board_module_css_default.btn,
								onClick: newFile,
								children: t("editor.newFile")
							}),
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
								type: "button",
								className: showFiles ? board_module_css_default.btnActive : board_module_css_default.btn,
								title: t("files.tip"),
								onClick: () => setShowFiles((v) => !v),
								children: t("files.toggle")
							}),
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", { className: board_module_css_default.spacer }),
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
								className: board_module_css_default.nameInput,
								value: draftName,
								placeholder: t("save.placeholder"),
								spellCheck: false,
								onChange: (event) => setDraftName(event.target.value)
							}),
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
								type: "button",
								className: board_module_css_default.btnPrimary,
								disabled: saveState.kind === "busy",
								onClick: () => void saveFile(),
								children: saveState.kind === "busy" ? t("save.busy") : t("action.save")
							}),
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
								type: "button",
								className: board_module_css_default.btnDangerGhost,
								disabled: selected === null || deleting,
								title: selected !== null ? t("delete.fileTip", { path: selected }) : t("delete.tip"),
								onClick: () => {
									if (selected !== null) setConfirmDeletePath(selected);
								},
								children: t("action.delete")
							}),
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
								type: "button",
								className: board_module_css_default.btn,
								disabled: renderResult === null,
								onClick: () => void exportPng(),
								children: t("action.exportPng")
							}),
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
								type: "button",
								className: board_module_css_default.btn,
								disabled: renderResult === null,
								onClick: () => void copySvg(),
								children: t("action.copySvg")
							}),
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
								type: "button",
								className: board_module_css_default.btn,
								disabled: saveState.kind === "busy" || xml.trim() === "" && renderResult === null,
								title: `${t("wiki.tip")}\n${wikiRelativePath(imageDir, wikiSvgFileName(selected, draftName))}`,
								onClick: () => void copyWiki(),
								children: t("action.copyWiki")
							}),
							onQuotePath !== void 0 && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
								type: "button",
								className: board_module_css_default.btn,
								disabled: currentAbsolutePath === "",
								title: currentAbsolutePath !== "" ? `${t("path.quoteTip")}\n${currentAbsolutePath}` : t("path.quoteTip"),
								onClick: quotePath,
								children: t("action.quotePath")
							}),
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
								type: "button",
								className: board_module_css_default.btn,
								disabled: currentAbsolutePath === "",
								title: currentAbsolutePath !== "" ? `${t("path.copyTip")}\n${currentAbsolutePath}` : t("path.copyTip"),
								onClick: () => void copyPath(),
								children: t("action.copyPath")
							}),
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
								type: "button",
								className: followEnabled ? board_module_css_default.btnActive : board_module_css_default.btn,
								title: t("follow.tip"),
								onClick: () => setFollowEnabled((v) => !v),
								children: followEnabled ? t("follow.on") : t("follow.off")
							}),
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
								type: "button",
								className: autoSaveEnabled ? board_module_css_default.btnActive : board_module_css_default.btn,
								title: t("autosave.tip"),
								onClick: () => setAutoSaveEnabled((v) => !v),
								children: autoSaveEnabled ? t("autosave.on") : t("autosave.off")
							}),
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
								type: "button",
								className: autoOpen ? board_module_css_default.btnActive : board_module_css_default.btn,
								title: t("reveal.tip"),
								onClick: toggleAutoOpen,
								children: autoOpen ? t("reveal.on") : t("reveal.off")
							}),
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
								type: "button",
								className: selected === null || root === "" ? board_module_css_default.btnDisabled : board_module_css_default.btn,
								disabled: selected === null || root === "",
								title: t("popout.tip"),
								onClick: openPopout,
								children: t("popout.open")
							}),
							onClose !== void 0 && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
								type: "button",
								className: narrowClose ? `${board_module_css_default.btn} ${board_module_css_default.closeNarrowOnly}` : board_module_css_default.btn,
								"data-dsh-drawio-close": "",
								title: t("close.tip"),
								onClick: onClose,
								children: t("close.label")
							})
						]
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: board_module_css_default.main,
						children: [showFiles && /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							className: board_module_css_default.filePane,
							children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
								className: board_module_css_default.fileHeader,
								children: entries === null ? t("files.loading") : `${entries.length} files`
							}), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
								className: board_module_css_default.fileList,
								children: [
									listError !== null && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
										className: board_module_css_default.error,
										children: listError
									}),
									entries === null && listError === null && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
										className: board_module_css_default.hint,
										children: t("files.loading")
									}),
									entries !== null && entries.length === 0 && listError === null && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
										className: board_module_css_default.hint,
										children: t("files.empty")
									}),
									entries?.map((entry) => /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("button", {
										type: "button",
										className: selected === entry.path ? `${board_module_css_default.file} ${board_module_css_default.fileActive}` : board_module_css_default.file,
										title: `${entry.path} · ${entry.size} B`,
										onClick: () => void openFile(entry.path),
										children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
											className: board_module_css_default.fileIcon,
											dangerouslySetInnerHTML: { __html: ICON_SVG }
										}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
											className: board_module_css_default.fileName,
											children: entry.path
										})]
									}, entry.path))
								]
							})]
						}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
							className: board_module_css_default.editPane,
							children: editorOpen && (selected !== null || drafting) ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)(react_jsx_runtime.Fragment, { children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
								className: board_module_css_default.editorHeader,
								children: [
									/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", { children: [
										(drafting ? diagramSavePath(draftName, null, imageDir) : selected) ?? t("editor.newFile"),
										" · ",
										t("action.editor")
									] }),
									drafting && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", { children: t("editor.draftHint") }),
									/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
										type: "button",
										className: board_module_css_default.btn,
										onClick: () => {
											const session = docSessionRef.current;
											const wasDraft = drafting;
											const reloadPath = selected;
											(async () => {
												if (wasDraft) {
													const exported = await requestEditorXml();
													if (docSessionRef.current !== session) return;
													if (exported !== null && exported.trim() !== "") {
														draftXmlRef.current = exported;
														setXml(exported);
													}
												}
												if (docSessionRef.current !== session) return;
												bumpDocSession();
												draftLoadedRef.current = false;
												launchEditor(root, wasDraft ? null : reloadPath);
											})();
										},
										children: t("action.reload")
									}),
									saveState.kind === "ok" && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
										className: board_module_css_default.okInline,
										children: saveState.message
									}),
									saveState.kind === "err" && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
										className: board_module_css_default.errorInline,
										children: saveState.message
									})
								]
							}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("iframe", {
								ref: editorRef,
								className: board_module_css_default.editorFrame,
								src: editorSrc,
								title: "drawio editor"
							}, editorNonce)] }) : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
								className: board_module_css_default.preview,
								children: renderError !== null ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
									className: board_module_css_default.error,
									children: renderError
								}) : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
									className: board_module_css_default.hint,
									children: t("preview.empty")
								})
							})
						})]
					}),
					confirmDeletePath !== null && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
						role: "dialog",
						"aria-modal": "true",
						"aria-labelledby": "dsh-drawio-confirm-title",
						style: {
							position: "fixed",
							inset: 0,
							zIndex: 9999,
							background: "rgba(15, 23, 42, 0.45)",
							backdropFilter: "blur(2px)",
							display: "flex",
							alignItems: "center",
							justifyContent: "center",
							padding: "16px"
						},
						onClick: () => {
							if (!deleting) setConfirmDeletePath(null);
						},
						children: /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							style: {
								width: "min(400px, 100%)",
								background: "var(--dsh-color-bg, #ffffff)",
								color: "var(--dsh-color-text, #1d2129)",
								border: "1px solid var(--dsh-color-border, #e5e6eb)",
								borderRadius: "12px",
								padding: "20px 22px",
								boxShadow: "0 16px 40px rgba(0, 0, 0, 0.22)",
								display: "flex",
								flexDirection: "column",
								gap: "14px"
							},
							onClick: (event) => event.stopPropagation(),
							children: [
								/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
									style: {
										display: "flex",
										alignItems: "center",
										gap: "10px"
									},
									children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
										style: {
											display: "inline-flex",
											alignItems: "center",
											justifyContent: "center",
											width: "32px",
											height: "32px",
											borderRadius: "8px",
											background: "rgba(212, 56, 13, 0.1)",
											color: "#d4380d",
											flex: "none"
										},
										dangerouslySetInnerHTML: { __html: WARN_ICON_SVG }
									}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
										id: "dsh-drawio-confirm-title",
										style: {
											fontSize: "15px",
											fontWeight: 600,
											lineHeight: 1.4
										},
										children: t("delete.confirmTitle")
									})]
								}),
								/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
									style: {
										fontSize: "13px",
										lineHeight: 1.6,
										color: "var(--dsh-color-text-2, #4e5969)"
									},
									children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", { children: t("delete.confirmBody", { path: confirmDeletePath }) }), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
										style: {
											marginTop: "10px",
											padding: "8px 10px",
											borderRadius: "6px",
											background: "var(--dsh-color-fill, #f7f8fa)",
											border: "1px solid var(--dsh-color-border, #e5e6eb)",
											fontFamily: "'SFMono-Regular', Consolas, 'Liberation Mono', Menlo, monospace",
											fontSize: "12px",
											color: "var(--dsh-color-text, #1d2129)",
											wordBreak: "break-all"
										},
										children: confirmDeletePath
									})]
								}),
								/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
									style: {
										display: "flex",
										justifyContent: "flex-end",
										gap: "10px",
										marginTop: "4px"
									},
									children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
										type: "button",
										disabled: deleting,
										style: {
											border: "1px solid var(--dsh-color-border, #d9d9d9)",
											background: "var(--dsh-color-fill, #f7f8fa)",
											color: "var(--dsh-color-text, #1d2129)",
											borderRadius: "6px",
											padding: "6px 14px",
											fontSize: "13px",
											fontWeight: 500,
											cursor: deleting ? "default" : "pointer",
											opacity: deleting ? .5 : 1
										},
										onClick: () => setConfirmDeletePath(null),
										children: t("delete.confirmCancel")
									}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
										type: "button",
										disabled: deleting,
										style: {
											border: "1px solid #d4380d",
											background: "#d4380d",
											color: "#ffffff",
											borderRadius: "6px",
											padding: "6px 16px",
											fontSize: "13px",
											fontWeight: 500,
											cursor: deleting ? "default" : "pointer",
											opacity: deleting ? .65 : 1
										},
										onClick: () => void confirmDelete(),
										children: deleting ? t("delete.busy") : t("delete.confirmOk")
									})]
								})
							]
						})
					})
				]
			});
		}
		/**
		* Current mtime of one diagram file — the cheap poll primitive. Prefers the
		* light /stat route; falls back to a full read on hosts without it (the
		* client stays compatible across host versions). Returns null when the file
		* is unreadable.
		*/
		async function fileMtimeOf(api, root, path) {
			try {
				return (await api.stat({
					root,
					path
				})).mtime;
			} catch {
				try {
					return (await api.read({
						root,
						path
					})).mtime;
				} catch {
					return null;
				}
			}
		}
		//#endregion
		//#region src/client/header-entry.ts
		/** The conversation header's corner box (shell-owned, stable stamp). */
		const CORNER_SELECTOR = "[data-conversation-header-corner]";
		/** The Sidebar's own corner occupant, when it is on screen. */
		const SIDEBAR_EXPAND_SELECTOR = "[data-sidebar-right-expand]";
		/**
		* Where the shell's header utilities live, as the fallback anchor when the
		* corner box is absent (a shell built without the corner seat).
		*/
		const UTILITIES_SELECTOR = "[class*=\"headerUtilities\"]";
		/** Build the header button (detached; inserted once the header is up). */
		function createEntry$1(controller) {
			const entry = document.createElement("button");
			entry.type = "button";
			entry.dataset.dshDrawioHeader = "";
			entry.className = board_module_css_default.headerEntry ?? "";
			entry.setAttribute("aria-label", t("header.aria"));
			entry.title = t("header.open");
			entry.innerHTML = ICON_SVG;
			const glyph = entry.firstElementChild;
			if (glyph instanceof SVGElement) {
				glyph.setAttribute("width", "16");
				glyph.setAttribute("height", "16");
			}
			entry.addEventListener("click", () => {
				controller.reveal();
			});
			return entry;
		}
		/** Resolve the box the button belongs in, or undefined while the header is not up. */
		function findCorner() {
			const corner = document.querySelector(CORNER_SELECTOR);
			if (corner !== null) return corner;
			return document.querySelector(UTILITIES_SELECTOR);
		}
		/**
		* Mount the header entry, waiting for the conversation header to render and
		* self-healing on later React re-renders.
		*
		* @param controller - the controller the button reveals the board through.
		* @returns disposer removing the button and its observers.
		*/
		function mountHeaderEntry(controller) {
			const entry = createEntry$1(controller);
			let corner;
			let cornerObserver;
			const place = (target) => {
				const expand = target.querySelector(SIDEBAR_EXPAND_SELECTOR);
				const anchor = expand !== null && expand.parentElement === target ? expand.nextElementSibling : null;
				target.insertBefore(entry, anchor);
			};
			const tryPlace = () => {
				if (corner !== void 0 && !corner.isConnected) {
					cornerObserver?.disconnect();
					corner = void 0;
				}
				if (corner !== void 0) {
					if (entry.parentElement === corner) return;
					place(corner);
					return;
				}
				const target = findCorner();
				if (target === null) return;
				corner = target;
				place(target);
				cornerObserver = new MutationObserver(() => {
					if (corner === void 0 || !corner.isConnected) {
						tryPlace();
						return;
					}
					if (entry.parentElement !== corner) place(corner);
				});
				cornerObserver.observe(corner, { childList: true });
			};
			const waitObserver = new MutationObserver(() => {
				tryPlace();
			});
			waitObserver.observe(document.body, {
				childList: true,
				subtree: true
			});
			tryPlace();
			return () => {
				waitObserver.disconnect();
				cornerObserver?.disconnect();
				entry.remove();
			};
		}
		/**
		* Opens and closes this plugin's tab in the right Sidebar.
		*
		* Every method is defensive: the Sidebar is another plugin's fiber, a session
		* with no mounted seat has no tab to open, and a tab strip the user already
		* closed must not reappear on its own. The plugin's failure policy applies —
		* a panel problem is logged, never thrown at the shell.
		*/
		var DrawioSidebarController = class {
			getFace;
			getLayout;
			kind;
			pending = false;
			retryQueued = false;
			warned = false;
			unsubscribes = [];
			/**
			* @param getFace - reads the Sidebar service inside the injected scope; it
			*   may only be touched there (see sidebar-tab.ts).
			* @param getLayout - reads the frame's panel-action face (`ctx.layout`),
			*   which is how a panel is revealed from outside the seat.
			* @param kind - the tab kind to open.
			*/
			constructor(getFace, getLayout, kind) {
				this.getFace = getFace;
				this.getLayout = getLayout;
				this.kind = kind;
			}
			/** Whether the official right Sidebar is reachable at all. */
			get available() {
				return this.getFace() !== void 0;
			}
			/** Whether the Sidebar is currently showing its panel (false while on its rail). */
			isExpanded() {
				try {
					return this.getFace()?.isExpanded?.() === true;
				} catch {
					return false;
				}
			}
			/**
			* Show the 画板: focus the open tab, or open one when there is none.
			*
			* Two paths, because a narrow viewport needs one extra step:
			*
			* - **Width where the Sidebar is a column** (`>= 768px`): `openTab` both
			*   opens and expands — the frame gives the panel a real track, done.
			* - **Narrower than that**: the Sidebar draws itself as a *full-screen*
			*   panel (`RightbarSeat.autoFullscreen`) and takes no column track at all,
			*   so the frame's panel width solves to 0. The frame only renders that
			*   panel while it believes the column is shown, and it re-renders when its
			*   own panel state changes — `openTab` does that, but a reveal that arrives
			*   while the seat is not yet mounted has nothing to write into. So the
			*   narrow path nudges the frame directly through `ctx.layout.openRightbar`
			*   (the same call the seat makes) and retries once on the next frame.
			*/
			reveal() {
				const face = this.getFace();
				if (face === void 0) {
					this.warnUnavailable();
					return;
				}
				try {
					face.openTab?.(this.kind);
					this.pending = false;
				} catch (error) {
					this.pending = true;
					this.queueRetry();
				}
				this.nudgeNarrowFrame();
			}
			/**
			* Tell the frame to show the right panel, for viewports where the Sidebar
			* itself draws full-screen and therefore owns no grid track.
			*
			* Guarded by {@link SIDEBAR_FULLSCREEN_PX} rather than called unconditionally:
			* on a wide viewport the seat's own effect already reports the presentation,
			* and nudging it there would expand a panel nobody asked to show.
			*
			* Retried once on the next frame — a reveal that fires before the seat's first
			* commit leaves nothing behind for the seat to read.
			*/
			nudgeNarrowFrame() {
				const layout = this.getLayout();
				if (layout?.openRightbar === void 0) return;
				if ((typeof window === "undefined" ? Number.POSITIVE_INFINITY : window.innerWidth) >= 768) return;
				const open = () => {
					try {
						layout.openRightbar?.(false, true);
					} catch (error) {}
				};
				open();
				try {
					requestAnimationFrame(() => {
						open();
					});
				} catch {}
			}
			/** Toggle the 画板: collapse the Sidebar when it is showing, reveal it otherwise. */
			toggle() {
				if (this.isExpanded()) try {
					const face = this.getFace();
					if (face?.toggleExpanded !== void 0) {
						face.toggleExpanded();
						return;
					}
				} catch (error) {}
				this.reveal();
			}
			/** Close the 画板 tab when it is the active one (the board's own close control). */
			close() {
				try {
					const face = this.getFace();
					const active = face?.active?.();
					if (active === void 0 || active.kind !== this.kind) return;
					face?.close?.(active.id);
				} catch (error) {
					console.warn("[dsh-drawio] closing the board failed:", error);
				}
			}
			/** Release subscriptions (plugin fiber disposal). */
			dispose() {
				for (const unsubscribe of this.unsubscribes.splice(0)) try {
					unsubscribe();
				} catch {}
			}
			/**
			* Retry a reveal that arrived before the seat bound. The mounted session is
			* the only signal that a session's surface exists, so this subscribes until
			* the intent is spent — then releases itself.
			*/
			queueRetry() {
				if (this.retryQueued) return;
				const mounted = this.getFace()?.mounted;
				if (mounted === void 0) return;
				this.retryQueued = true;
				const unsubscribe = mounted.subscribe(() => {
					if (!this.pending) {
						unsubscribe();
						return;
					}
					if (mounted.getSnapshot() === void 0) return;
					this.pending = false;
					unsubscribe();
					this.reveal();
				});
				this.unsubscribes.push(unsubscribe);
			}
			/** Report a missing right Sidebar once, then stay quiet. */
			warnUnavailable() {
				if (this.warned) return;
				this.warned = true;
				console.warn("[dsh-drawio] the right Sidebar is not loaded: the 画板 tab is unavailable");
			}
		};
		//#endregion
		//#region src/client/narrow.ts
		/**
		* The narrow-viewport flag, shared by the surfaces that behave differently
		* below the Sidebar's full-screen breakpoint.
		*
		* This is a presentation *decision*, not a measurement, so it cannot be left
		* to CSS alone: the board's toolbar has to render a close control on a phone
		* and omit it on a desktop (its host, the tab strip, owns a close button
		* there), and the header control has to behave differently. A CSS class could
		* hide one of two always-rendered controls, but the two presentations are not
		* the same control — and the decision is needed in JS before render.
		*
		* `matchMedia` is the source of truth: the browser watches the query and
		* notifies on every crossing, so there is no resize listener of our own to
		* leak and no polling. `SIDEBAR_FULLSCREEN_PX` mirrors the Sidebar's own
		* breakpoint rather than inventing one.
		*
		* @module dsh-drawio/client/narrow
		*/
		/** The media query the Sidebar itself switches presentation on. */
		const NARROW_QUERY = `(max-width: 767px)`;
		/** Whether the viewport is currently narrower than the Sidebar's full-screen breakpoint. */
		function isNarrowViewport() {
			if (typeof window === "undefined") return false;
			try {
				return window.matchMedia(NARROW_QUERY).matches;
			} catch {
				return window.innerWidth < 768;
			}
		}
		/**
		* Track the narrow-viewport flag across resizes and emulation changes.
		*
		* A test host without `matchMedia` falls back to a single measurement: the
		* flag then simply does not follow later resizes, which beats failing.
		*
		* @returns whether the viewport is narrow, re-read on every crossing.
		*/
		function useIsNarrow() {
			const [narrow, setNarrow] = (0, react.useState)(isNarrowViewport);
			(0, react.useEffect)(() => {
				if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
				let query;
				try {
					query = window.matchMedia(NARROW_QUERY);
				} catch {
					return;
				}
				const sync = () => {
					setNarrow(query.matches);
				};
				sync();
				if (typeof query.addEventListener === "function") {
					query.addEventListener("change", sync);
					return () => {
						query.removeEventListener("change", sync);
					};
				}
				query.addListener(sync);
				return () => {
					query.removeListener(sync);
				};
			}, []);
			return narrow;
		}
		//#endregion
		//#region src/client/sidebar-tab.tsx
		/** Tab-type identity: what `openTab` names, and the key both seats register under. */
		const TAB_ID = "dsh-drawio/board";
		/** The tab kind. Stable: a session's tab layout persists it across reloads. */
		const TAB_KIND = "drawio-board";
		/**
		* File addresses this tab claims.
		*
		* The pattern is the whole `dsh-resource://file/…` address, not `*.drawio`:
		* better-sidebar's editor also claims `dsh-resource://file/**` at the same
		* priority, and the host ranks a longer matching pattern first. A short
		* `*.drawio` glob would lose, and a click would still open the XML as text.
		*/
		const DIAGRAM_PATTERNS = [
			"dsh-resource://file/**/*.drawio",
			"dsh-resource://file/**/*.drawio.xml",
			"dsh-resource://file/**/*.drawio.svg"
		];
		const FILE_ADDRESS_PREFIX = "dsh-resource://file/";
		/** Whether a workspace path is a diagram this plugin should open. */
		function isDiagramFile(path) {
			const name = path.slice(Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1).toLowerCase();
			return name.endsWith(".drawio") || name.endsWith(".drawio.xml") || name.endsWith(".drawio.svg");
		}
		/**
		* The workspace path inside a file address, when it names a diagram.
		* @param address - a sidebar resource address.
		* @returns the decoded path, or undefined for any other address.
		*/
		function diagramPathFromAddress(address) {
			try {
				if (!address.startsWith(FILE_ADDRESS_PREFIX)) return void 0;
				const end = address.search(/[?#]/);
				const [scope, ...rest] = address.slice(20, end === -1 ? void 0 : end).split("/");
				let path;
				if (scope === "session") {
					const segments = rest.slice(1);
					if (segments.length === 0) return void 0;
					path = segments.map((segment) => decodeURIComponent(segment)).join("/");
				} else if (scope === "absolute") {
					const unc = rest[0] === "" && rest.length > 1;
					const segments = (unc ? rest.slice(1) : rest).map((segment) => decodeURIComponent(segment));
					if (segments.length === 0 || segments[0] === "") return void 0;
					path = unc ? `//${segments.join("/")}` : /^[A-Za-z]:$/.test(segments[0] ?? "") ? segments.join("/") : `/${segments.join("/")}`;
				}
				if (path === void 0 || !isDiagramFile(path)) return void 0;
				return path;
			} catch {
				return;
			}
		}
		/** The file a tab navigation is asking the board to open. */
		function openRequestOf(info) {
			const address = info?.tab?.navigation?.address;
			if (typeof address !== "string" || address === "") return null;
			const path = diagramPathFromAddress(address);
			if (path === void 0) return null;
			const revision = info?.tab?.navigation?.revision ?? 0;
			return {
				key: `${String(revision)}:${address}`,
				path
			};
		}
		/**
		* The tab body: the board itself, sized to the Sidebar's pane (or the whole
		* viewport, on a phone — the Sidebar's own full-screen presentation).
		*
		* The board stays mounted for as long as the tab exists (`keepMounted`), so
		* switching to another Sidebar tab and back keeps the selected file, the
		* unsaved draft and the zoom — a tab that lost its state on every switch would
		* be worse than the old column.
		*
		* The close control follows the same split as the layout: on a wide viewport
		* the tab strip already carries one, so the board omits its own; below the
		* breakpoint the panel is the whole screen and the toolbar control is the
		* exit the user is looking at.
		*
		* @param props - the seat's props.
		* @returns the board.
		*/
		function TabBody(props) {
			const narrow = useIsNarrow();
			const info = props.useTabInfo?.();
			return /* @__PURE__ */ (0, react_jsx_runtime.jsx)(BoardView, {
				makeApi: props.makeApi,
				sessions: props.sessions,
				fontFamily: props.fontFamily,
				sessionId: props.sessionId ?? info?.tab?.sessionId,
				onClose: narrow ? () => {
					props.controller.close();
				} : void 0,
				narrowClose: narrow,
				openRequest: openRequestOf(info),
				onQuotePath: props.onQuotePath
			});
		}
		/** The board's glyph, shared by the tab chip and the guide entry. */
		function DrawioGlyph() {
			return /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
				"aria-hidden": "true",
				style: {
					display: "inline-flex",
					flex: "none"
				},
				dangerouslySetInnerHTML: { __html: ICON_SVG }
			});
		}
		/**
		* The tab chip: the board's icon and its name.
		*
		* The Sidebar falls back to the registry's `title(address)` text when a type
		* registers no live title, so this exists for the glyph, not for the word.
		*
		* @returns the chip content.
		*/
		function TabTitle(props) {
			const info = props.useTabInfo?.();
			const path = typeof info?.tab?.navigation?.address === "string" ? diagramPathFromAddress(info.tab.navigation.address) : void 0;
			const label = path === void 0 ? t("tab.title") : path.slice(Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1);
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
				style: {
					display: "inline-flex",
					alignItems: "center",
					gap: "6px",
					minWidth: 0
				},
				children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)(DrawioGlyph, {}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
					style: {
						overflow: "hidden",
						textOverflow: "ellipsis",
						whiteSpace: "nowrap"
					},
					children: label
				})]
			});
		}
		/**
		* Register the 画板 tab type and its two seats.
		*
		* Registration is deliberately separate from opening: declaring the type brings
		* no tab on screen. Nothing appears until the user opens it (from the header
		* control, or from the Sidebar's own new-tab list) or an agent activity
		* reveals it — the same "declare, never impose" rule the embedded browser
		* follows.
		*
		* Every registration is best-effort. An external plugin must never take the
		* web GUI down, and the Sidebar may legitimately be absent (a build without
		* it): then this contributes nothing and the plugin's tools keep working.
		*
		* @param ctx - the client context.
		* @param deps - the board's data sources and the controller.
		* @returns disposer releasing every registration.
		*/
		function mountDrawioSidebarTab(ctx, deps) {
			const disposers = [];
			const track = (dispose) => {
				if (typeof dispose === "function") disposers.push(dispose);
			};
			ctx.inject(["sidebarRightTabs"], (injected) => {
				const tabs = injected.sidebarRightTabs;
				if (tabs === void 0) return;
				try {
					track(ctx.effect(() => tabs.register({
						id: TAB_ID,
						kind: TAB_KIND,
						multiple: false,
						keepMounted: true,
						patterns: DIAGRAM_PATTERNS,
						canOpen: (address) => diagramPathFromAddress(address) !== void 0,
						title: (address) => {
							const path = diagramPathFromAddress(address);
							if (path === void 0) return t("tab.title");
							return path.slice(Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1);
						},
						guide: [{
							id: TAB_ID,
							order: 40,
							title: () => t("tab.guideTitle"),
							description: () => t("tab.guideDesc"),
							icon: DrawioGlyph
						}]
					}), "dsh-drawio: tab type"));
				} catch (error) {
					console.warn("[dsh-drawio] registering the tab type failed:", error);
				}
			});
			const body = (props) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)(TabBody, {
				...props,
				...deps
			});
			try {
				track(ctx.slots.inject("sidebar.right.pane.tab", () => ctx.slots.register({
					name: "sidebar.right.pane.tab",
					key: TAB_ID
				}, body)));
				track(ctx.slots.inject("sidebar.right.pane.tab.title", () => ctx.slots.register({
					name: "sidebar.right.pane.tab.title",
					key: TAB_ID
				}, TabTitle)));
			} catch (error) {
				console.warn("[dsh-drawio] registering the board seats failed:", error);
			}
			return () => {
				for (const dispose of disposers.splice(0)) try {
					dispose();
				} catch (error) {
					console.warn("[dsh-drawio] releasing the board tab failed:", error);
				}
			};
		}
		//#endregion
		//#region src/client/narrow-styles.ts
		/**
		* One narrow-screen fix-up, and why this plugin has to carry it.
		*
		* Below its own 768px breakpoint the Sidebar draws itself as a **full-screen**
		* panel (`RightbarSeat.autoFullscreen`), and in that presentation the frame
		* deliberately solves the panel column to width 0 — the panel owns the
		* viewport instead of a track. The panel is `position: absolute` with
		* `top: 0; bottom: 0`, so its height comes entirely from its containing block.
		*
		* On a phone the shell (`@wenbin_wb/dsh-bridge`) turns the frame into a flex
		* column, and the panel column — no flex sizing, and only absolutely
		* positioned content — collapses to zero height. The panel then lays itself
		* out below the viewport: measured at 420x844 with the board open, the column
		* resolved to height 0 and the panel landed at y = 896, off an 844px screen.
		*
		* The fix is **one** declaration, stated through the stable data attribute the
		* Sidebar stamps on the panel (`data-sidebar-right-panel`) rather than its
		* hashed CSS-module class name — the same technique the shell's own mobile
		* stylesheet uses, and the reason a plugin can do this at all: pin the
		* full-screen panel to the viewport instead of to a containing block that
		* another plugin's layout can collapse.
		*
		* **Do not add sizing to the panel's column.** An earlier version of this file
		* also set `flex: none; height: 100%` on `[data-rightbar-col]` to give the
		* panel a containing block. Under the shell's flex frame that steals the
		* frame's free space from the *conversation* column: at 390x844 the centre
		* column resolved to height 0 and the session rendered blank (its composer sat
		* at y = -34). Pinning the panel needs nothing from the column, so the column
		* is left exactly as the product laid it out.
		*
		* Everything lives inside `@media (max-width: 767px)`: the desktop layout is
		* untouched, and the top offset uses the shell's own `--dsh-mobile-header-h`
		* so its fixed top bar never covers the board.
		*
		* @module dsh-drawio/client/narrow-styles
		*/
		/** Marks the injected stylesheet (idempotent injection). */
		const NARROW_STYLE_ID = "dsh-drawio-narrow-styles";
		/** The stylesheet text, exported so a test can assert what is applied. */
		const NARROW_CSS = [
			`@media (max-width: 767px) {`,
			"  [data-sidebar-right-panel=\"fullscreen\"] {",
			"    position: fixed;",
			"    top: var(--dsh-mobile-header-h, 52px);",
			"    height: auto;",
			"    max-height: none;",
			"  }",
			"}"
		].join("\n");
		/**
		* Inject the narrow-screen fix-up once per plugin activation.
		*
		* @returns disposer removing the stylesheet.
		*/
		function installNarrowStyles() {
			if (typeof document === "undefined") return () => void 0;
			if (document.getElementById("dsh-drawio-narrow-styles") === null) {
				const style = document.createElement("style");
				style.id = NARROW_STYLE_ID;
				style.dataset.plugin = "dsh-drawio";
				style.textContent = NARROW_CSS;
				document.head.appendChild(style);
			}
			return () => {
				document.getElementById(NARROW_STYLE_ID)?.remove();
			};
		}
		//#endregion
		//#region src/client/narrow-entry.ts
		/** Family rows injected by sibling plugins (kept in stable relative order). */
		const FAMILY_SELECTOR = "[data-dsh-taskboard-entry], [data-dsh-ssh-entry], [data-dsh-devtoolbox-entry]";
		/** The navigation Sidebar's root element, or undefined while it is not mounted. */
		function sidebarRoot() {
			const column = document.querySelector("[data-pane=\"sidebar\"], [class*=\"sidebarCol\"]");
			if (column === null) return void 0;
			return column.querySelector("[class*=\"logoRow\"]")?.parentElement ?? column.firstElementChild;
		}
		/** The New Session button: nested in the logo row on current shells. */
		function newSessionButton(root) {
			const nested = root.querySelector("button[class*=\"newSession\"]");
			if (nested !== null) return nested;
			for (const child of Array.from(root.children)) if (child.tagName === "BUTTON") return child;
		}
		/**
		* Dismiss the mobile drawer after the tap.
		*
		* Best-effort by design: a shell that does not use the `dsh-drawer-open` body
		* class simply leaves the drawer as it was, and the row still works.
		*/
		function dismissMobileDrawer() {
			try {
				if (window.innerWidth > 767) return;
				if (!document.body.classList.contains("dsh-drawer-open")) return;
				document.body.classList.remove("dsh-drawer-open");
			} catch {}
		}
		/** Build the entry row (detached; inserted once the Sidebar is up). */
		function createEntry(controller) {
			const label = t("entry.label");
			const entry = document.createElement("button");
			entry.type = "button";
			entry.dataset.dshDrawioEntry = "";
			entry.className = board_module_css_default.entry ?? "";
			entry.setAttribute("aria-label", label);
			entry.innerHTML = `<span class="${board_module_css_default.entryIcon ?? ""}">${ICON_SVG}</span><span>${label}</span>`;
			entry.addEventListener("click", () => {
				controller.reveal();
				dismissMobileDrawer();
			});
			return entry;
		}
		/** Re-insert the row after the New Session row / sibling family block. */
		function placeEntry(root, entry) {
			const button = newSessionButton(root);
			if (button === void 0) return false;
			if (entry.parentElement === root) return true;
			const row = button.closest("[class*=\"logoRow\"]");
			const base = row !== null && row.parentElement === root ? row : button;
			const family = Array.from(root.children).filter((el) => el instanceof HTMLElement && el.matches(FAMILY_SELECTOR));
			const anchor = family.length > 0 ? family[family.length - 1].nextElementSibling : base.nextElementSibling;
			root.insertBefore(entry, anchor);
			return true;
		}
		/**
		* Mount the navigation entry, waiting for the Sidebar to render and
		* self-healing on later React re-renders.
		*
		* @param controller - the controller the row reveals the board through.
		* @returns disposer removing the row and its observers.
		*/
		function mountNarrowEntry(controller) {
			const entry = createEntry(controller);
			let root;
			let placed = false;
			let rootObserver;
			const tryPlace = () => {
				if (root !== void 0 && !root.isConnected) {
					rootObserver?.disconnect();
					root = void 0;
					placed = false;
				}
				if (placed) {
					if (document.body.contains(entry)) return;
					rootObserver?.disconnect();
					root = void 0;
					placed = false;
				}
				root ??= sidebarRoot();
				if (root === void 0) return;
				placed = placeEntry(root, entry);
				if (placed) {
					rootObserver ??= new MutationObserver(() => {
						if (root === void 0 || !root.isConnected) {
							placed = false;
							tryPlace();
							return;
						}
						if (!root.contains(entry)) placeEntry(root, entry);
					});
					rootObserver.observe(root, {
						childList: true,
						subtree: true
					});
				}
			};
			const waitObserver = new MutationObserver(() => {
				tryPlace();
			});
			waitObserver.observe(document.body, {
				childList: true,
				subtree: true
			});
			tryPlace();
			return () => {
				waitObserver.disconnect();
				rootObserver?.disconnect();
				entry.remove();
			};
		}
		//#endregion
		//#region src/client/api.ts
		/** Error carrying the route's JSON error message. */
		var DrawioApiError = class extends Error {
			constructor(message) {
				super(message);
				this.name = "DrawioApiError";
			}
		};
		/** Parse a JSON envelope response or throw a DrawioApiError. */
		async function post(path, body) {
			let response;
			try {
				response = await fetch(path, {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify(body)
				});
			} catch (error) {
				throw new DrawioApiError(`network error: ${error instanceof Error ? error.message : String(error)}`);
			}
			let envelope;
			try {
				envelope = await response.json();
			} catch {
				throw new DrawioApiError(`HTTP ${response.status}: invalid JSON response`);
			}
			if (!envelope.ok) throw new DrawioApiError(`${envelope.error.code}: ${envelope.error.message}`);
			return envelope.value;
		}
		/** Fetch-based implementation of {@link DrawioRemote}. */
		var DrawioApi = class {
			root;
			/** @param root - the workspace root (session cwd) every call is bound to. */
			constructor(root) {
				this.root = root;
			}
			list(request) {
				return post("/dsh-drawio/list", {
					root: this.root,
					dir: request.dir
				});
			}
			read(request) {
				return post("/dsh-drawio/read", {
					root: this.root,
					path: request.path
				});
			}
			stat(request) {
				return post("/dsh-drawio/stat", {
					root: this.root,
					path: request.path
				});
			}
			save(request) {
				return post("/dsh-drawio/save", {
					root: this.root,
					path: request.path,
					content: request.content
				});
			}
			delete(request) {
				return post("/dsh-drawio/delete", {
					root: this.root,
					path: request.path
				});
			}
		};
		//#endregion
		//#region src/client/index.ts
		/** Dictionary namespace owned by this plugin. */
		const NS = "drawio";
		/** Plugin name: matches the package name, the graph row id, and the bundle id. */
		const name = "@imrocchan/dsh-drawio";
		/** Services the surfaces read. */
		const inject = [
			"slots",
			"locale",
			"sessions"
		];
		/** Bind one workspace root to a fresh API client (rebuilt on session switch). */
		function makeApi(root) {
			return new DrawioApi(root);
		}
		/**
		* Current viewport width, read at decision time (not cached): the shells can
		* be resized or emulated after load, and the narrow-screen rule has to see
		* the width the user is actually on.
		*/
		function viewportWidth() {
			if (typeof window === "undefined") return Number.POSITIVE_INFINITY;
			return window.innerWidth;
		}
		/** The host's label font family, when it publishes one. */
		function readFontFamily() {
			const fallback = "Helvetica, Arial, 'PingFang SC', 'Microsoft YaHei', sans-serif";
			try {
				if (typeof document === "undefined") return fallback;
				const value = getComputedStyle(document.documentElement).getPropertyValue("--dsh-drawio-font").trim();
				return value !== "" ? value : fallback;
			} catch {
				return fallback;
			}
		}
		/**
		* Learn the host's reveal policy once, over the plugin's own route.
		*
		* Client plugin entries are created with a name and nothing else (see
		* `dsh-client-modules`), so the browser half cannot read the loader config the
		* host applied. `/dsh-drawio/config` is that bridge. It settles asynchronously
		* and a failure is silent: the prefs default (off) stands, which is the
		* non-intrusive direction.
		*/
		async function loadHostAutoOpen() {
			try {
				const envelope = await (await fetch("/dsh-drawio/config", { headers: { accept: "application/json" } })).json();
				if (envelope.ok === true && typeof envelope.value?.boardAutoOpen === "boolean") setHostAutoOpen(envelope.value.boardAutoOpen);
				if (envelope.ok === true) setHostImageDir(envelope.value?.imageDir);
			} catch {}
		}
		/**
		* Browser plugin body: dictionaries, the 画板 tab type and its seats, the
		* header entry that opens it, and the activity subscription that reveals it
		* while the agent draws.
		*
		* @param ctx - client root context.
		*/
		async function apply(ctx) {
			ctx.effect(() => ctx.locale.register(NS, {
				zh: ZH,
				en: EN
			}), "dsh-drawio: dictionaries");
			let face;
			let layout;
			const controller = new DrawioSidebarController(() => face, () => layout, TAB_KIND);
			const disposers = [];
			ctx.inject(["sidebarRight"], (sidebarCtx) => {
				const service = sidebarCtx.sidebarRight;
				if (service === void 0) {
					console.warn("[dsh-drawio] the right Sidebar is not loaded: the 画板 has no surface");
					return;
				}
				face = service;
				ctx.effect(() => () => {
					face = void 0;
				}, "dsh-drawio: sidebar face");
			});
			ctx.inject(["layout"], (layoutCtx) => {
				const service = layoutCtx.layout;
				if (service === void 0) return;
				layout = service;
				ctx.effect(() => () => {
					layout = void 0;
				}, "dsh-drawio: frame layout face");
			});
			try {
				disposers.push(mountDrawioSidebarTab(ctx, {
					makeApi,
					sessions: ctx.sessions.list,
					fontFamily: readFontFamily(),
					controller,
					onQuotePath: (absolutePath) => insertPathToComposer(ctx, absolutePath)
				}));
			} catch (error) {
				console.error("[dsh-drawio] mounting the board tab failed:", error);
			}
			try {
				disposers.push(mountHeaderEntry(controller));
			} catch (error) {
				console.error("[dsh-drawio] mounting the header entry failed:", error);
			}
			try {
				disposers.push(mountNarrowEntry(controller));
			} catch (error) {
				console.error("[dsh-drawio] mounting the navigation entry failed:", error);
			}
			disposers.push(installNarrowStyles());
			const readMountedSessionId = () => {
				try {
					const value = face?.mounted?.getSnapshot();
					return typeof value === "string" && value !== "" ? value : void 0;
				} catch {
					return;
				}
			};
			const readSessionsById = () => {
				try {
					return ctx.sessions.list.getSnapshot()?.byId;
				} catch {
					return;
				}
			};
			disposers.push(subscribeDrawioEvents(({ activity, replay }) => {
				const mountedSessionId = readMountedSessionId();
				const sessionMatches = isActivityForSession(activity.sessionId, mountedSessionId, readSessionsById());
				if (sessionMatches) noteActivityRoot(activity.root);
				if (typeof activity.path === "string" && activity.path !== "") queueOpenPath(activity.path, activity.root, false, activity.sessionId);
				if (shouldAutoOpen({
					enabled: autoOpenEnabled(),
					replay,
					viewportWidth: viewportWidth(),
					sessionMatches
				})) controller.reveal();
			}));
			const onOpenFile = (event) => {
				const detail = event.detail;
				if (typeof detail !== "object" || detail === null) return;
				const record = detail;
				if (typeof record.path !== "string" || record.path === "") return;
				const root = typeof record.root === "string" && record.root !== "" ? record.root : void 0;
				if (root !== void 0) noteActivityRoot(root);
				queueOpenPath(record.path, root, record.edit === true, readMountedSessionId());
				controller.reveal();
			};
			window.addEventListener("dsh-drawio:open-file", onOpenFile);
			disposers.push(() => window.removeEventListener("dsh-drawio:open-file", onOpenFile));
			loadHostAutoOpen();
			ctx.effect(() => () => {
				for (const dispose of disposers.splice(0)) try {
					dispose();
				} catch (error) {
					console.warn("[dsh-drawio] releasing a surface failed:", error);
				}
				controller.dispose();
			}, "dsh-drawio: surfaces");
		}
		//#endregion
		exports.NS = NS;
		exports.apply = apply;
		exports.inject = inject;
		exports.name = name;
		return module.exports;
	}
});

//# sourceMappingURL=client.js.map