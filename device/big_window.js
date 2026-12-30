// Scales the main window's contents (router and mixer) to fit the window.
// Arguments: design width, design height, then the varnames of the objects to scale.
// No Live API access and no shared state with song_jam_router.js, so a layout problem here
// cannot affect scene launching.
// Inlet 0: poll / place (resize metro and mixer strip moves).
// Inlet 1: same Section text the router sends to val_0 (usually "set …").
// Inlet 2: same Next text the router sends to val_2.
// Called about 7 times a second once the window has been opened. Rects update only when the
// size changes; Section/Next fonts also refit from the mirrored label text. ES5 only.

autowatch = 0;
inlets = 3;
outlets = 1;

var DESIGN_W = jsarguments[1], DESIGN_H = jsarguments[2]; // must match the patcher's "rect"
var MIN_FONT = 8;
var NAMES = [];
for (var a = 3; a < jsarguments.length; a++) NAMES.push(jsarguments[a]);
// Section and Next sit in the 570px column beside the groups. Long labels shrink their font
// (title still truncates with an ellipsis; these keep the full string).
var FIT_NAMES = ["val_0", "val_2"];
var labels = { val_0: "--", val_2: "--" }; // mirrored from the router; never read back from comments

var base = null; // varname -> { obj, rect, font }, read once from the patch
var placed = {}; // varname -> design rect set by mixer.js, overriding the patch
var lastW = 0, lastH = 0;
var failed = false;

function capture(patcher) {
	var result = {};
	for (var i = 0; i < NAMES.length; i++) {
		var o = patcher.getnamed(NAMES[i]);
		if (!o) throw new Error("no object named " + NAMES[i]);
		var r = o.getboxattr("presentation_rect");
		// Panels and sliders have no text to scale. getattr on a slider can throw and disable
		// resizing for the whole window.
		// Faders are a jsui with no text. getattr on one can throw and disable resizing.
		var f = (o.maxclass === "panel" || o.maxclass === "slider" || o.maxclass === "live.slider" || o.maxclass === "jsui") ? null : o.getattr("fontsize");
		var rect = placed[NAMES[i]] || [r[0], r[1], r[2], r[3]];
		result[NAMES[i]] = { obj: o, rect: rect, font: f instanceof Array ? f[0] : f };
	}
	return result;
}

// Same 12pt advances as the title/mixer glyph tables, scaled to the point size.
function glyphAt(cp, pt) {
	var w = 10;
	if (cp === 0x20) w = 4;
	else if (cp === 0x4D || cp === 0x57 || cp === 0x6D || cp === 0x77) w = 11;
	else if (cp >= 0x1100 && (cp <= 0x115F || (cp >= 0x2E80 && cp <= 0xA4CF) || (cp >= 0xAC00 && cp <= 0xD7A3) ||
		(cp >= 0xF900 && cp <= 0xFAFF) || (cp >= 0xFE10 && cp <= 0xFE19) || (cp >= 0xFE30 && cp <= 0xFE6F) ||
		(cp >= 0xFF00 && cp <= 0xFF60) || (cp >= 0xFFE0 && cp <= 0xFFE6) || cp >= 0x10000)) w = 12;
	else if (cp < 0x80) w = 8;
	return w * pt / 12;
}
function textWidthAt(text, pt) {
	var w = 0;
	text = String(text == null ? "" : text);
	for (var i = 0; i < text.length; ) {
		var hi = text.charCodeAt(i), n = 1, cp = hi;
		if (hi >= 0xD800 && hi <= 0xDBFF && i + 1 < text.length) {
			var lo = text.charCodeAt(i + 1);
			if (lo >= 0xDC00 && lo <= 0xDFFF) { cp = (hi - 0xD800) * 0x400 + (lo - 0xDC00) + 0x10000; n = 2; }
		}
		w += glyphAt(cp, pt);
		i += n;
	}
	return w;
}

function joinArgs(args) {
	var parts = [];
	for (var i = 0; i < args.length; i++) {
		if (args[i] == null) continue;
		parts.push(String(args[i]));
	}
	return parts.join(" ");
}
function storeLabel(name, args) {
	labels[name] = joinArgs(args);
}
// Router send() uses outlet(i, "set", text). Max may also deliver the atoms without "set",
// as a list, or as a bare int/float (e.g. a bars count if ever wired here).
function set() {
	if (inlet === 1) storeLabel("val_0", arguments);
	else if (inlet === 2) storeLabel("val_2", arguments);
}
function list() {
	if (inlet === 1) storeLabel("val_0", arguments);
	else if (inlet === 2) storeLabel("val_2", arguments);
}
function msg_int(v) {
	if (inlet === 1) storeLabel("val_0", [v]);
	else if (inlet === 2) storeLabel("val_2", [v]);
}
function msg_float(v) { msg_int(v); }
function anything() {
	if (inlet !== 1 && inlet !== 2) return;
	var name = inlet === 1 ? "val_0" : "val_2";
	var args = [];
	if (messagename !== "set" && messagename !== "list") args.push(messagename);
	for (var i = 0; i < arguments.length; i++) args.push(arguments[i]);
	storeLabel(name, args);
}

function layout(w, h) {
	var sx = w / DESIGN_W, sy = h / DESIGN_H;
	var fontScale = Math.min(sx, sy); // text must fit both ways, so it follows the tighter axis
	for (var i = 0; i < NAMES.length; i++) {
		var b = base[NAMES[i]];
		b.obj.setboxattr("presentation_rect", [
			Math.round(b.rect[0] * sx), Math.round(b.rect[1] * sy),
			Math.round(b.rect[2] * sx), Math.round(b.rect[3] * sy)
		]);
		if (typeof b.font === "number") b.obj.setattr("fontsize", Math.max(MIN_FONT, Math.round(b.font * fontScale)));
	}
}

// Shrink Section/Next to the largest size that fits the scaled box; restore the normal
// scaled size when the text is short again. Uses mirrored router text only.
function fitLabelFonts(w, h) {
	var sx = w / DESIGN_W, sy = h / DESIGN_H;
	var fontScale = Math.min(sx, sy);
	for (var i = 0; i < FIT_NAMES.length; i++) {
		var name = FIT_NAMES[i];
		var b = base[name];
		if (!b || typeof b.font !== "number") continue;
		var boxW = Math.round(b.rect[2] * sx);
		var pt = Math.max(MIN_FONT, Math.round(b.font * fontScale));
		var text = labels[name];
		while (pt > MIN_FONT && textWidthAt(text, pt) > boxW) pt--;
		var cur = b.obj.getattr("fontsize");
		if (cur instanceof Array) cur = cur[0];
		if (cur !== pt) b.obj.setattr("fontsize", pt);
	}
}

// Moves one object within the design layout (mixer strips), and redraws on the next poll.
function place(name, x, y, w, h) {
	placed[name] = [x, y, w, h];
	if (base && base[name]) base[name].rect = placed[name];
	lastW = 0;
}

function poll() {
	if (failed) return;
	try {
		var win = this.patcher.wind;
		if (!win || !win.visible) return;
		var size = win.size;
		if (!base) base = capture(this.patcher);
		if (size[0] !== lastW || size[1] !== lastH) {
			layout(size[0], size[1]);
			lastW = size[0];
			lastH = size[1];
		}
	} catch (e) {
		failed = true; // stop retrying; the window keeps its last layout
		post("ROUTER window resize disabled: " + e.message + "\n");
		return;
	}
	// Font fit must never take down resizing.
	try {
		if (lastW && lastH) fitLabelFonts(lastW, lastH);
	} catch (e) {
		post("ROUTER label font fit skipped: " + e.message + "\n");
	}
}
