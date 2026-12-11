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
	Graph.prototype.zoomFactor = 1.06;
}
