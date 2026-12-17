/**
 * Copyright (c) 2006-2024, JGraph Holdings Ltd
 * Copyright (c) 2006-2024, draw.io AG
 */
// null'ing of global vars need to be after init.js
window.ICONSEARCH_PATH = null;
window.ICON_SERVICE_PATH = null;

// Unify Cmd++/Cmd+- keyboard zoom with Cmd+wheel smooth fast-zoom:
// - Cmd+wheel keeps fine 1.02 steps for smooth continuous scrolling.
// - Cmd++/Cmd+- (with or without Shift, and numpad +/-) is intercepted in
//   capture phase so macOS Cmd+Shift+= never leaks to browser page zoom, and
//   dispatches a synthetic WheelEvent on .geDiagramContainer so it shares the
//   exact same cursor-anchored CSS transform preview + delayed crisp repaint
//   pipeline as Cmd+wheel, using 1.1x steps on draw.io's 5% grid so single
//   presses are never rounded away by lazyZoom's mult = 20 quantization.
if (typeof Graph !== 'undefined' && Graph.prototype) {
	var WHEEL_ZOOM_FACTOR = 1.02;
	var KEY_ZOOM_FACTOR = 1.1;
	var wheelZoomSteps = null;
	var keyZoomSteps = null;

	var getWheelZoomSteps = function() {
		if (wheelZoomSteps == null) {
			var steps = [1];
			for (var i = 100; i > 5;) {
				i = Math.max(Math.min(Math.round(i / WHEEL_ZOOM_FACTOR), i - 1), 5);
				steps.splice(0, 0, i / 100);
			}
			for (var i = 100; i < 16000;) {
				i = Math.min(Math.max(Math.round(i * WHEEL_ZOOM_FACTOR), i + 1), 16000);
				steps.push(i / 100);
			}
			wheelZoomSteps = steps;
		}
		return wheelZoomSteps;
	};

	var getKeyZoomSteps = function() {
		if (keyZoomSteps == null) {
			var steps = [1];
			for (var t = 20; t > 1;) {
				t = Math.max(Math.min(Math.round(t / KEY_ZOOM_FACTOR), t - 1), 1);
				steps.splice(0, 0, t / 20);
			}
			for (var t = 20; t < 3200;) {
				t = Math.min(Math.max(Math.round(t * KEY_ZOOM_FACTOR), t + 1), 3200);
				steps.push(t / 20);
			}
			keyZoomSteps = steps;
		}
		return keyZoomSteps;
	};

	var origGetZoomSteps = Graph.prototype.getZoomSteps;
	Graph.prototype.getZoomSteps = function() {
		if (this._dshZoomMode === 'wheel') {
			return getWheelZoomSteps();
		}
		if (this._dshZoomMode === 'key') {
			return getKeyZoomSteps();
		}
		return origGetZoomSteps.apply(this, arguments);
	};

	Graph.prototype.isZoomWheelEvent = function(evt) {
		var isKeySynthetic = !!(evt && evt._dshKeyZoom);
		var isZoom = isKeySynthetic
			|| (Graph.zoomWheel && !mxEvent.isShiftDown(evt) && !mxEvent.isMetaDown(evt) && !mxEvent.isAltDown(evt) && !mxEvent.isControlDown(evt))
			|| (!Graph.zoomWheel && mxEvent.isMetaDown(evt));
		if (isZoom) {
			var self = this;
			self._dshZoomMode = isKeySynthetic ? 'key' : 'wheel';
			Promise.resolve().then(function() {
				self._dshZoomMode = null;
			});
		}
		return isZoom;
	};
}

if (typeof EditorUi !== 'undefined' && EditorUi.prototype) {
	EditorUi.prototype.buttonZoomDelay = 300;

	var hideInitialWindows = function(ui) {
		if (ui.sidebarWindow != null && ui.sidebarWindow.window != null) {
			ui.sidebarWindow.window.setVisible(false);
		}
		if (ui.formatWindow != null && ui.formatWindow.window != null) {
			ui.formatWindow.window.setVisible(false);
		}
	};

	var origEditorUiInit = EditorUi.prototype.init;
	EditorUi.prototype.init = function() {
		origEditorUiInit.apply(this, arguments);
		hideInitialWindows(this);
	};

	var origCreateUi = EditorUi.prototype.createUi;
	if (typeof origCreateUi === 'function') {
		EditorUi.prototype.createUi = function() {
			origCreateUi.apply(this, arguments);
			hideInitialWindows(this);
		};
	}
}

if (typeof document !== 'undefined') {
	var closeFloatingWindow = function(w) {
		if (!w || w.style.display === 'none') return;
		w.style.display = 'none';
	};

	var stopAutoClose = null;
	var initObserver = null;
	var userInteracted = false;

	stopAutoClose = function() {
		userInteracted = true;
		if (initObserver != null) {
			initObserver.disconnect();
			initObserver = null;
		}
		document.removeEventListener('pointerdown', stopAutoClose, true);
	};

	document.addEventListener('pointerdown', stopAutoClose, true);

	var closeAllVisible = function() {
		if (userInteracted) return;
		var wins = document.querySelectorAll('.mxWindow');
		for (var i = 0; i < wins.length; i++) {
			closeFloatingWindow(wins[i]);
		}
	};

	closeAllVisible();

	if (typeof MutationObserver !== 'undefined' && document.body) {
		initObserver = new MutationObserver(function() {
			closeAllVisible();
		});
		initObserver.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['style'] });
	}
}

if (typeof window !== 'undefined' && typeof document !== 'undefined' && !window.__dshDrawioKeyZoomInstalled) {
	window.__dshDrawioKeyZoomInstalled = true;
	var lastPointerX = null;
	var lastPointerY = null;

	document.addEventListener('pointermove', function(evt) {
		lastPointerX = evt.clientX;
		lastPointerY = evt.clientY;
	}, { passive: true, capture: true });

	window.addEventListener('keydown', function(evt) {
		if (!(evt.metaKey || evt.ctrlKey) || evt.altKey) return;
		var isZoomIn = evt.key === '+' || evt.key === '=' || evt.code === 'Equal' || evt.code === 'NumpadAdd'
			|| evt.keyCode === 187 || evt.keyCode === 107 || evt.keyCode === 61;
		var isZoomOut = evt.key === '-' || evt.key === '_' || evt.code === 'Minus' || evt.code === 'NumpadSubtract'
			|| evt.keyCode === 189 || evt.keyCode === 109 || evt.keyCode === 173;
		if (!isZoomIn && !isZoomOut) return;

		var container = document.querySelector('.geDiagramContainer');
		if (!container) return;

		evt.preventDefault();
		evt.stopPropagation();

		var rect = container.getBoundingClientRect();
		var inBounds = lastPointerX != null && lastPointerY != null
			&& lastPointerX >= rect.left && lastPointerX <= rect.right
			&& lastPointerY >= rect.top && lastPointerY <= rect.bottom;
		var clientX = inBounds ? lastPointerX : rect.left + rect.width / 2;
		var clientY = inBounds ? lastPointerY : rect.top + rect.height / 2;

		var wheelEvt = new WheelEvent('wheel', {
			deltaY: isZoomIn ? -120 : 120,
			metaKey: true,
			clientX: clientX,
			clientY: clientY,
			bubbles: true,
			cancelable: true,
		});
		wheelEvt._dshKeyZoom = true;
		container.dispatchEvent(wheelEvt);
	}, { capture: true });
}
