// Mixer: one strip per return track, found from the Live Set. Its mute button mutes the return,
// its fader is that return's volume, and PLAY/STOP act on the audio tracks with the same name,
// so return "A - KICK" pairs with track "KICK". Shown in the lower half of the main window, plus
// a MIDI-mappable mute button per return in the device view. Separate from song_jam_router.js,
// from which it receives only the current scene number. ES5 only.

autowatch = 0;
inlets = 1;
outlets = 1;

var MAX_STRIPS = 12;
// Strip area in design coordinates, matching big_view() in tools/build_device.py. Strips share
// the area's width, up to MAX_STRIP_W each, and are centred in it.
var AREA_X = 32, AREA_W = 936, STRIP_GAP = 8, MAX_STRIP_W = 150;
var FADER_W = 26, FADER_GAP = 4;
var ROWS = { name_: [498, 30], play_: [532, 56], stop_: [594, 56], mute_: [656, 56], vol_: [532, 180] };
var placedCount = -1;
var ICON_PLAYING = [0.36, 0.82, 0.62, 1]; // Live's transport play green
var COLOR_PLAY = [0.14, 0.3, 0.24, 1]; // dim green behind that icon while the strip is playing
var COLOR_ACTIVE = [1.0, 0.85, 0.0, 1]; // yellow = playing (unmuted), like Live's track activator
var COLOR_OFF = [0.17, 0.17, 0.17, 1];
var TEXT_ON = [0, 0, 0, 1];
var TEXT_OFF = [0.6, 0.6, 0.6, 1];

var api = null;
var tracksWatcher = null;
var returnsWatcher = null;
var strips = []; // one per return: { name, kids, muted, playing, volume, watcher, volWatcher }
var curScene = 0;
var ready = false;
var dirty = false;
var trackIds = "";
var pollIndex = 0;

function first(v) { return (v && v.length !== undefined && typeof v !== "string") ? v[0] : v; }
function clean(x) { return String(x).replace(/^[\s"]+|[\s"]+$/g, ""); }
function at(path) { api.goto(path); return api; }
function trackPath(t) { return "live_set tracks " + t; }
function returnPath(r) { return "live_set return_tracks " + r; }
function volPath(r) { return returnPath(r) + " mixer_device volume"; }
function box(name) { return this.patcher.getnamed(name); }
// The device view's mute buttons live in the parent patcher, because Live can only MIDI-map
// parameters shown in the device.
function deviceButton(i) {
	var parent = this.patcher.parentpatcher;
	return parent ? parent.getnamed("dmute_" + i) : null;
}

function setStatus(text) { box("status").message("set", text); }

function paint(o, color, text) {
	if (!o) return;
	o.message("activebgcolor", color[0], color[1], color[2], color[3]);
	o.message("activetextcolor", text[0], text[1], text[2], text[3]);
}
function paintPlay(i) {
	paint(box("play_" + i), strips[i].playing ? COLOR_PLAY : COLOR_OFF, strips[i].playing ? ICON_PLAYING : TEXT_OFF);
}
function paintMute(i) {
	var muted = strips[i].muted;
	paint(box("mute_" + i), muted ? COLOR_OFF : COLOR_ACTIVE, muted ? TEXT_OFF : TEXT_ON);
	// The device button is an on/off switch whose value is "return active". "set" changes it
	// without output, so mirroring Live's state can't send a command back.
	var dev = deviceButton(i);
	if (dev) dev.message("set", muted ? 0 : 1);
}

function unwatch() {
	for (var i = 0; i < strips.length; i++) {
		if (strips[i].watcher) strips[i].watcher.property = "";
		if (strips[i].volWatcher) strips[i].volWatcher.property = "";
	}
	strips = [];
}

function makeMuteCallback(i) {
	return function (args) {
		// A UI update only: Live forbids changing the set from a notification.
		if (args && args[0] === "mute" && strips[i]) {
			strips[i].muted = !!args[1];
			paintMute(i);
		}
	};
}
function makeVolCallback(i) {
	return function (args) {
		if (args && args[0] === "value" && strips[i]) {
			strips[i].volume = +args[1];
			var o = box("vol_" + i);
			if (o) o.message("set", strips[i].volume);
			// Live moved the volume. Compare the next drag with this, so a return to the
			// level sent before this change is still written.
			strips[i].sent = strips[i].volume;
		}
	};
}
// Reads the return's volume parameter and shows it without sending the value back.
function showVolume(i) {
	var p = at(volPath(i));
	var min = +first(p.get("min"));
	var max = +first(p.get("max"));
	strips[i].volume = +first(at(volPath(i)).get("value"));
	strips[i].sent = strips[i].volume;
	var o = box("vol_" + i);
	if (!o) return;
	o.message("_parameter_range", min, max);
	o.message("set", strips[i].volume);
}

// A return's name without its send letter, so "A - KICK" shows as "KICK". Only this return's
// own letter is removed, so a name like "X-Ray" on return A is left alone.
function returnName(r) {
	var name = clean(at(returnPath(r)).getstring("name"));
	var letter = new RegExp("^" + String.fromCharCode(65 + r) + "\\s*-\\s*", "i");
	var short = name.replace(letter, "");
	return short || name;
}
// Button width for the strips currently shown. Same figures as place().
function buttonWidth(n) {
	n = Math.max(n, 1);
	var w = Math.min(MAX_STRIP_W, (AREA_W - (n - 1) * STRIP_GAP) / n);
	return Math.round(w) - FADER_W - FADER_GAP;
}
// Approximate advance, in px, of one code point at 12pt. The name box does not clip, so a
// narrow guess lets a wide letter or a full-width character draw into the next strip.
function glyphWidth(cp) {
	if (cp === 0x20) return 4;
	if (cp === 0x4D || cp === 0x57 || cp === 0x6D || cp === 0x77) return 11;
	if (cp >= 0x1100 && (cp <= 0x115F || (cp >= 0x2E80 && cp <= 0xA4CF) || (cp >= 0xAC00 && cp <= 0xD7A3) ||
		(cp >= 0xF900 && cp <= 0xFAFF) || (cp >= 0xFE10 && cp <= 0xFE19) || (cp >= 0xFE30 && cp <= 0xFE6F) ||
		(cp >= 0xFF00 && cp <= 0xFF60) || (cp >= 0xFFE0 && cp <= 0xFFE6) || cp >= 0x10000)) return 12;
	if (cp < 0x80) return 8;
	return 10;
}
function nextChar(name, i) {
	var hi = name.charCodeAt(i);
	if (hi >= 0xD800 && hi <= 0xDBFF && i + 1 < name.length) {
		var lo = name.charCodeAt(i + 1);
		if (lo >= 0xDC00 && lo <= 0xDFFF) return { cp: (hi - 0xD800) * 0x400 + (lo - 0xDC00) + 0x10000, n: 2 };
	}
	return { cp: hi, n: 1 };
}
function textWidth(name) {
	var w = 0;
	for (var i = 0; i < name.length; ) {
		var ch = nextChar(name, i);
		w += glyphWidth(ch.cp);
		i += ch.n;
	}
	return w;
}
// Keeps the label inside the name box. Cuts on a whole character, and leaves room for the ellipsis.
function fitName(name, width) {
	if (textWidth(name) <= width) return name;
	var budget = width - 10, out = "", used = 0;
	for (var i = 0; i < name.length; ) {
		var ch = nextChar(name, i);
		var w = glyphWidth(ch.cp);
		if (used + w > budget) break;
		out += name.substring(i, i + ch.n);
		used += w;
		i += ch.n;
	}
	return out + "\u2026";
}

// The set's track and return lists, compared to see whether a rebuild is needed.
function setIds() {
	return String(at("live_set").get("tracks")) + "|" + String(at("live_set").get("return_tracks"));
}

// One strip per return. PLAY/STOP use every non-group track whose name matches the return's,
// ignoring case.
function build() {
	unwatch();
	var count = at("live_set").getcount("return_tracks");
	if (count > MAX_STRIPS) {
		post("MIXER: " + count + " return tracks, showing the first " + MAX_STRIPS + "\n");
		count = MAX_STRIPS;
	}
	var byName = {}, t, r;
	var tracks = at("live_set").getcount("tracks");
	for (t = 0; t < tracks; t++) {
		var tr = at(trackPath(t));
		if (first(tr.get("is_foldable"))) continue;
		var key = clean(tr.getstring("name")).toLowerCase();
		(byName[key] = byName[key] || []).push(t);
	}
	for (r = 0; r < count; r++) {
		var name = returnName(r);
		strips.push({ name: name, kids: byName[name.toLowerCase()] || [], muted: false,
			playing: false, volume: null, sent: null, watcher: null, volWatcher: null });
	}
	trackIds = setIds();
	var nameWidth = buttonWidth(strips.length);
	var unmatched = [];
	for (var s = 0; s < MAX_STRIPS; s++) {
		var used = s < strips.length;
		var parts = ["name_", "play_", "stop_", "mute_", "vol_"];
		for (var p = 0; p < parts.length; p++) box(parts[p] + s).hidden = used ? 0 : 1;
		var dev = deviceButton(s);
		if (dev) dev.hidden = used ? 0 : 1;
		if (!used) continue;
		box("name_" + s).message("set", fitName(strips[s].name, nameWidth));
		if (dev) {
			dev.message("text", strips[s].name);
			dev.message("texton", strips[s].name);
		}
		if (!strips[s].kids.length) unmatched.push(strips[s].name);
		strips[s].muted = !!first(at(returnPath(s)).get("mute"));
		strips[s].watcher = new LiveAPI(makeMuteCallback(s), returnPath(s));
		strips[s].watcher.property = "mute";
		showVolume(s);
		strips[s].volWatcher = new LiveAPI(makeVolCallback(s), volPath(s));
		strips[s].volWatcher.property = "value";
		paintPlay(s);
		paintMute(s);
	}
	pollIndex = 0;
	if (!strips.length) setStatus("No return tracks found");
	else setStatus(unmatched.length ? "No audio track named " + unmatched.join(", ") : "");
	place();
}

// Spreads the strips in use across the mixer area, centred, through big_window.js. Runs only
// when the number of strips changes. The window's size is never changed.
function place() {
	if (strips.length === placedCount) return;
	placedCount = strips.length;
	var n = Math.max(strips.length, 1);
	var w = Math.min(MAX_STRIP_W, (AREA_W - (n - 1) * STRIP_GAP) / n);
	var bw = buttonWidth(strips.length);
	var x0 = AREA_X + (AREA_W - (n * w + (n - 1) * STRIP_GAP)) / 2;
	var buttons = ["name_", "play_", "stop_", "mute_"];
	for (var s = 0; s < strips.length; s++) {
		var x = Math.round(x0 + s * (w + STRIP_GAP));
		for (var p = 0; p < buttons.length; p++) {
			var part = buttons[p];
			outlet(0, "place", part + s, x, ROWS[part][0], bw, ROWS[part][1]);
		}
		outlet(0, "place", "vol_" + s, x + bw + FADER_GAP, ROWS.vol_[0], FADER_W, ROWS.vol_[1]);
	}
}

function scene(n) { curScene = n; }

// Sent once the device has loaded, so the device's mute buttons work without the window.
function init() {
	if (!api) api = new LiveAPI(function () {}, "live_set");
	if (!tracksWatcher) {
		tracksWatcher = new LiveAPI(function () { dirty = true; }, "live_set");
		tracksWatcher.property = "tracks";
	}
	if (!returnsWatcher) {
		returnsWatcher = new LiveAPI(function () { dirty = true; }, "live_set");
		returnsWatcher.property = "return_tracks";
	}
	build();
	dirty = false;
	ready = true;
}

// Sent each time the window is opened, so reopening also picks up renamed tracks.
function opened() {
	init();
}

// Rebuilds if tracks or returns were added, removed or moved, so a button never acts on the
// wrong track.
function refresh() {
	if (!dirty) return;
	dirty = false;
	if (setIds() !== trackIds) build();
}

// Checks one strip per call, and only while the window is visible, to keep the load small.
function poll() {
	if (!ready) return;
	var win = this.patcher.wind;
	if (!win || !win.visible) return;
	refresh();
	if (!strips.length) return;
	pollIndex = (pollIndex + 1) % strips.length;
	var s = strips[pollIndex], playing = false;
	for (var k = 0; k < s.kids.length && !playing; k++) {
		playing = first(at(trackPath(s.kids[k])).get("playing_slot_index")) >= 0;
	}
	if (playing !== s.playing) {
		s.playing = playing;
		paintPlay(pollIndex);
	}
}

// PLAY launches the matching tracks' clips from the current section's scene, through Global
// Quantization. Empty slots are skipped, so it can't trigger a stop button.
function play(i) {
	if (!ready) return;
	refresh();
	if (!strips[i]) return;
	if (!strips[i].kids.length) { setStatus("No audio track named " + strips[i].name); return; }
	if (!curScene) { setStatus("PLAY: no current section. Launch a scene first"); return; }
	var fired = 0;
	for (var k = 0; k < strips[i].kids.length; k++) {
		var slot = trackPath(strips[i].kids[k]) + " clip_slots " + (curScene - 1);
		if (first(at(slot).get("has_clip"))) {
			api.call("fire");
			fired++;
		}
	}
	setStatus(fired ? "" : strips[i].name + " has no clips in this section");
}
function stop(i) {
	if (!ready) return;
	refresh();
	if (!strips[i]) return;
	for (var k = 0; k < strips[i].kids.length; k++) at(trackPath(strips[i].kids[k])).call("stop_all_clips");
}
// The window fader. Skips a repeat of the value just sent, so the observer's echo does not
// write it back. The skip is that sent value, not the last one Live has confirmed: a drag can
// pass back through the confirmed value before the observer catches up.
function vol(i, v) {
	if (!ready) return;
	refresh();
	if (!strips[i]) return;
	v = +v;
	var last = strips[i].sent !== null ? strips[i].sent : strips[i].volume;
	if (last !== null && Math.abs(v - last) < 1e-4) return;
	strips[i].sent = v;
	at(volPath(i)).set("value", v);
}
function mute(i) {
	if (!ready) return;
	refresh();
	if (!strips[i]) return;
	// The display changes when Live's notification confirms the new state.
	at(returnPath(i)).set("mute", strips[i].muted ? 0 : 1);
}
// UNMUTE ALL: unmutes every return in the mixer.
// Reads each return's mute from Live rather than the stored state, so one press always works.
function unmuteall() {
	if (!ready) { post("MIXER: UNMUTE ALL ignored, not ready\n"); return; }
	refresh();
	var changed = [];
	for (var i = 0; i < strips.length; i++) {
		if (first(at(returnPath(i)).get("mute"))) {
			api.set("mute", 0);
			changed.push(strips[i].name);
		}
	}
	post("MIXER: UNMUTE ALL pressed, unmuted " + (changed.length ? changed.join(", ") : "nothing") + "\n");
}
// From the device's MIDI-mappable switches: 1 = return playing, 0 = muted. It sets the state
// rather than flipping it, so a repeated or late message can't invert the mute.
function active(i, on) {
	if (!ready) return;
	refresh();
	if (!strips[i]) return;
	var mute = on ? 0 : 1;
	if (mute === (strips[i].muted ? 1 : 0)) return;
	at(returnPath(i)).set("mute", mute);
}
function notifydeleted() {
	ready = false;
	unwatch();
	if (tracksWatcher) tracksWatcher.property = "";
	if (returnsWatcher) returnsWatcher.property = "";
}
