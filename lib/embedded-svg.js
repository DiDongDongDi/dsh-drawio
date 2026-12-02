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
export { diagramXmlForBoard, mxfileFromEmbeddedSvg, svgTextFromExport };
