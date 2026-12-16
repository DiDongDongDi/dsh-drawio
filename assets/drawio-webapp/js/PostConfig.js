/**
 * Copyright (c) 2006-2024, JGraph Holdings Ltd
 * Copyright (c) 2006-2024, draw.io AG
 */
// null'ing of global vars need to be after init.js
window.ICONSEARCH_PATH = null;
window.ICON_SERVICE_PATH = null;

// Use Cmd (Meta) + mouse wheel to zoom instead of Ctrl/Alt, with a finer step.
if (typeof Graph !== 'undefined' && Graph.prototype) {
	Graph.prototype.isZoomWheelEvent = function(evt) {
		return (Graph.zoomWheel && !mxEvent.isShiftDown(evt) && !mxEvent.isMetaDown(evt) && !mxEvent.isAltDown(evt) && !mxEvent.isControlDown(evt))
			|| (!Graph.zoomWheel && mxEvent.isMetaDown(evt));
	};
	Graph.prototype.zoomFactor = 1.02;
	Graph.prototype.getZoomSteps = function() {
		if (this.zoomSteps == null || this.zoomStepsFactor != this.zoomFactor) {
			var steps = [1];
			for (var i = 100; i > 5;) {
				i = Math.max(Math.min(Math.round(i / this.zoomFactor), i - 1), 5);
				steps.splice(0, 0, i / 100);
			}
			for (var i = 100; i < 16000;) {
				i = Math.min(Math.max(Math.round(i * this.zoomFactor), i + 1), 16000);
				steps.push(i / 100);
			}
			this.zoomSteps = steps;
			this.zoomStepsFactor = this.zoomFactor;
		}
		return this.zoomSteps;
	};
}
