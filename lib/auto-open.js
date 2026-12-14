//#region src/client/auto-open.ts
/**
* When an agent activity event may reveal the board on its own.
*
* Three situations must not:
*
* - **The reveal is switched off.** `boardAutoOpen` is off by default, and the
*   board's toolbar carries a per-browser override (`./prefs.ts`). A panel the
*   user just closed has to stay closed: the board keeps following the newest
*   diagram silently, so opening it by hand lands on the right file. This is
*   the only rule the user can change without a reload.
*
* - **Replayed history.** The host replays up to ten minutes of recent
*   activity to every new SSE subscriber, so a page that loads after a
*   drawing still catches up. Revealing the board on replay made every
*   reload within that window re-open a panel the user had just closed —
*   the "I refreshed and it is still there" report. Replay now only updates
*   what the board shows; the user decides when to look.
*
* - **A narrow screen.** Below the mobile breakpoint the board covers the
*   viewport, so an unprompted reveal would interrupt whatever the user is
*   doing (usually typing). The board keeps following the drawing silently
*   and is ready the moment they tap the entry row.
*
* @module dsh-drawio/client/auto-open
*/
/** The mobile breakpoint the shells' narrow layouts use. */
const NARROW_VIEWPORT_PX = 767;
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
export { NARROW_VIEWPORT_PX, isActivityForSession, shouldAutoOpen };
