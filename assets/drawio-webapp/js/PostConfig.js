/**
 * Copyright (c) 2006-2024, JGraph Holdings Ltd
 * Copyright (c) 2006-2024, draw.io AG
 */
// null'ing of global vars need to be after init.js
window.ICONSEARCH_PATH = null;
window.ICON_SERVICE_PATH = null;

// Use Cmd (Meta) + mouse wheel to zoom with a finer step (1.02) without
// affecting keyboard (Cmd++/Cmd+-), toolbar button, or trackpad pinch zoom.
// draw.io's lazyZoom quantizes fast-zoom previews and final scales to 5%
// (mult = 20), so overriding Graph.prototype.zoomFactor globally to 1.02
// caused single Cmd++/Cmd+- presses (2% step) to be rounded back to the
// current scale and feel stuck/laggy.
if (typeof Graph !== 'undefined' && Graph.prototype) {
	var WHEEL_ZOOM_FACTOR = 1.02;
	var wheelZoomSteps = null;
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

	var origGetZoomSteps = Graph.prototype.getZoomSteps;
	Graph.prototype.getZoomSteps = function() {
		if (this._dshWheelZoom) {
			return getWheelZoomSteps();
		}
		return origGetZoomSteps.apply(this, arguments);
	};

	Graph.prototype.isZoomWheelEvent = function(evt) {
		var isZoom = (Graph.zoomWheel && !mxEvent.isShiftDown(evt) && !mxEvent.isMetaDown(evt) && !mxEvent.isAltDown(evt) && !mxEvent.isControlDown(evt))
			|| (!Graph.zoomWheel && mxEvent.isMetaDown(evt));
		if (isZoom) {
			var self = this;
			self._dshWheelZoom = true;
			Promise.resolve().then(function() {
				self._dshWheelZoom = false;
			});
		}
		return isZoom;
	};
}

if (typeof EditorUi !== 'undefined' && EditorUi.prototype) {
	EditorUi.prototype.buttonZoomDelay = 200;
}
