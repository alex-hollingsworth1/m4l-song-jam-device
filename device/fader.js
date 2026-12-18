// Window fader. Drag sets the value. Double-click bangs the right outlet, and mixer.js
// restores the return's default volume. A plain slider cannot see a double-click, and
// live.slider does not follow the mouse in this window. ES5 only. No Live API.

autowatch = 0;
inlets = 1;
outlets = 2;

// Without init(), jsui keeps its default white sketch and paint() never shows.
mgraphics.init();
mgraphics.relative_coords = 0;
mgraphics.autofill = 0;

var vmin = 0, vmax = 1, value = 0;
var ignoreDrag = false;
var FILL = [0.45, 0.62, 0.78, 1]; // steel blue
var TRACK = [0.2, 0.2, 0.2, 1];

function clamp(v) {
	if (v < vmin) return vmin;
	if (v > vmax) return vmax;
	return v;
}
function fraction() {
	if (vmax === vmin) return 0;
	return (value - vmin) / (vmax - vmin);
}
function paint() {
	var g = mgraphics;
	var s = g.size;
	var w = s[0], h = s[1];
	if (!(w > 0 && h > 0)) return;
	g.set_source_rgba(TRACK[0], TRACK[1], TRACK[2], TRACK[3]);
	g.rectangle(0, 0, w, h);
	g.fill();
	var fh = Math.max(0, Math.min(1, fraction())) * h;
	g.set_source_rgba(FILL[0], FILL[1], FILL[2], FILL[3]);
	g.rectangle(0, h - fh, w, fh);
	g.fill();
}
function yToVal(y) {
	var h = mgraphics.size[1];
	var t = h > 0 ? 1 - y / h : 0;
	if (t < 0) t = 0;
	if (t > 1) t = 1;
	return vmin + t * (vmax - vmin);
}
function send(v) {
	value = v;
	mgraphics.redraw();
	outlet(0, v);
}
function onclick(x, y) {
	ignoreDrag = false;
	send(yToVal(y));
}
// button is 0 on mouse-up. A release or a nudge after a double-click must not
// write a new value over the reset.
function ondrag(x, y, button) {
	if (!button || ignoreDrag) {
		if (!button) ignoreDrag = false;
		return;
	}
	send(yToVal(y));
}
function ondblclick() {
	ignoreDrag = true;
	outlet(1, "bang");
}
// From mixer.js, so an echo or a reset moves the fill without sending it back.
function set(v) {
	value = clamp(+v);
	mgraphics.redraw();
}
function setminmax(a, b) {
	vmin = +a;
	vmax = +b;
	if (vmax === vmin) vmax = vmin + 1;
	value = clamp(value);
	mgraphics.redraw();
}
