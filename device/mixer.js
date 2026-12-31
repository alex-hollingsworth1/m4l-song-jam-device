// Mixer: one strip per return track, found from the Live Set. The window shows the return's
// name, an M mute, and a fader for that return's volume. Four buttons in the title row mute
// a named group of those returns together. Return "A - KICK" still pairs with track "KICK":
// play() and stop() remain for when those buttons come back, and nothing in the window calls
// them. A MIDI-mappable mute per return, and the same four group mutes, sit in the device
// view. Separate from song_jam_router.js, from which it receives only the current scene
// number. ES5 only.

autowatch = 0;
inlets = 1;
outlets = 1;

var MAX_STRIPS = 12;
// Strip area in design coordinates, matching big_view() in tools/build_device.py. Strips share
// the area's width, up to MAX_STRIP_W each, and are centred in it.
var AREA_X = 32, AREA_W = 936, STRIP_GAP = 8, MAX_STRIP_W = 150;
var FADER_W = 25, FADER_GAP = 4;
var ROWS = { name_: [498, 30], mute_: [532, 56], vol_: [532, 180] };
var placedCount = -1;
var COLOR_ACTIVE = [1.0, 0.85, 0.0, 1]; // yellow = playing (unmuted), like Live's track activator
var COLOR_OFF = [0.17, 0.17, 0.17, 1];
var TEXT_ON = [0, 0, 0, 1];
var TEXT_OFF = [0.6, 0.6, 0.6, 1];
// Group mutes match the return's displayed name, ignoring case. "STRINGS + BRASS" is one name.
// VOX matches LV, BV and BVS_AD-LIBS exactly (after stripping the send letter). BV and
// BVS_AD-LIBS are both kept so sets named either way work; nothing else (e.g. "BV LEAD")
// is included. Underscore and hyphen in BVS_AD-LIBS are left intact by returnName().
var GROUPS = [
	{ id: "drums", label: "DRUMS", names: ["KICK", "SNARE", "PERC", "CYMBALS"] },
	{ id: "bass", label: "BASS", names: ["BASS"] },
	{ id: "mus", label: "MUS", names: ["KEYS", "SYNTHS", "GTR", "STRINGS + BRASS", "FX"] },
	{ id: "vox", label: "VOX", names: ["LV", "BV", "BVS_AD-LIBS"] }
];
// clip_trigger_quantization: bar values are in bars (scaled by the current meter);
// note values are in quarter-note beats, which is also Live's current_song_time unit.
// 0 = None (immediate). Same enum PLAY's clip launches follow via Global Quantization.
var QUANT_BARS = [0, 8, 4, 2, 1]; // None, 8/4/2/1 Bar
var QUANT_NOTES = [
	0, 0, 0, 0, 0,
	2, 4 / 3,           // 1/2, 1/2T
	1, 2 / 3,           // 1/4, 1/4T
	0.5, 1 / 3,         // 1/8, 1/8T
	0.25, 1 / 6,        // 1/16, 1/16T
	0.125               // 1/32
];
var BLINK_MS = 250;
var JUMP_SLACK = 0.25; // beats: a song-time step larger than expected playback is a jump
// UNMUTE ALL has no Live-side quantization, so the mixer writes mute itself. A tick that only
// fires after current_song_time has passed the boundary lands late (clipped drop). Fire this
// many ms early instead, and use a short metro only while queued. Raise UNMUTE_LEAD_MS if the
// drop still feels late in Live; lower it if unmuted bleed before the hit is too obvious.
var UNMUTE_LEAD_MS = 20;
var UNMUTE_TICK_MS = 10; // metro interval while a quantised unmute is armed
var unmuteTarget = null; // song time at which a queued UNMUTE ALL should fire; null = none
var unmuteQuant = null;  // clip_trigger_quantization captured when queued
var unmuteServed = null; // boundary already unmuted early; ignore presses until it has passed
var lastSongTime = null; // previous song time while queued, to detect jumps and loop wraps
var lastTickMs = null;
var unmuteIdle = { win: null, dev: null }; // colours captured before the first queued blink

var api = null;
var tracksWatcher = null;
var returnsWatcher = null;
var strips = []; // one per return: { name, kids, muted, volume, sent, dragUntil, watcher, volWatcher }
var curScene = 0;
var ready = false;
var dirty = false;
var trackIds = "";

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
// MIDI-mappable group switches also live in the parent patcher (device view).
function deviceGroup(id) {
	var parent = this.patcher.parentpatcher;
	return parent ? parent.getnamed("dgroup_" + id) : null;
}

// The status comment does not clip. Glyph widths are for 12pt. The window later scales the
// box with the width and the font with the tighter axis, and the font stops at 8pt.
// UNMUTE ALL sits with the group buttons, so the mixer status can use the full strip width.
var STATUS_W = 936;
var statusText = "";
var statusShown = null;
function statusFitWidth() {
	var w = STATUS_W, f = 12, o = box("status");
	if (o && o.getboxattr && o.getattr) {
		var r = o.getboxattr("presentation_rect");
		var font = o.getattr("fontsize");
		if (font instanceof Array) font = font[0];
		if (r && r.length >= 3 && r[2] > 0) w = r[2];
		if (typeof font === "number" && font > 0) f = font;
	}
	return w * 12 / f;
}
function showStatus() {
	var o = box("status");
	if (!o) return;
	var fitted = fitName(statusText, statusFitWidth());
	if (fitted === statusShown) return;
	statusShown = fitted;
	o.message("set", fitted);
}
function setStatus(text) {
	statusText = String(text);
	showStatus();
}

function paint(o, color, text) {
	if (!o) return;
	o.message("activebgcolor", color[0], color[1], color[2], color[3]);
	o.message("activetextcolor", text[0], text[1], text[2], text[3]);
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
			paintGroups();
		}
	};
}
function makeVolCallback(i) {
	return function (args) {
		if (!(args && args[0] === "value" && strips[i])) return;
		var v = +args[1];
		strips[i].volume = v;
		var sent = strips[i].sent;
		var drag = strips[i].dragUntil && Date.now() < strips[i].dragUntil;
		// Only a drag suppresses Live's echo. Setting the slider then would take it off
		// the mouse. Any other change, including a slow ramp, moves the thumb.
		if (drag && sent !== null && Math.abs(v - sent) < 1e-3) {
			strips[i].sent = v;
			strips[i].dragUntil = 0;
			return;
		}
		if (drag) return;
		var o = box("vol_" + i);
		if (o) o.message("set", v);
		strips[i].sent = v;
	};
}
// Reads the return's volume parameter and shows it without sending the value back.
function showVolume(i) {
	var p = at(volPath(i));
	var min = +first(p.get("min"));
	var max = +first(p.get("max"));
	strips[i].volume = +first(at(volPath(i)).get("value"));
	strips[i].sent = strips[i].volume;
	strips[i].dragUntil = 0;
	strips[i].unity = 0.85; // Live's 0 dB, if the parameter has no default
	try {
		var raw = first(at(volPath(i)).get("default_value"));
		if (raw !== undefined && raw !== null && !isNaN(+raw)) strips[i].unity = +raw;
	} catch (e) {}
	var o = box("vol_" + i);
	if (!o) return;
	o.message("setminmax", min, max);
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
// Strip and mute widths for the strips currently shown. Same figures as place().
function stripWidth(n) {
	n = Math.max(n, 1);
	var w = Math.min(MAX_STRIP_W, (AREA_W - (n - 1) * STRIP_GAP) / n);
	return Math.round(w);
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

// One strip per return. play() and stop() use every non-group track whose name matches the
// return's, ignoring case.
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
			volume: null, sent: null, dragUntil: 0, watcher: null, volWatcher: null });
	}
	trackIds = setIds();
	var nameWidth = stripWidth(strips.length);
	var unmatched = [];
	for (var s = 0; s < MAX_STRIPS; s++) {
		var used = s < strips.length;
		var parts = ["name_", "mute_", "vol_"];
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
		paintMute(s);
	}
	paintGroups();
	if (!strips.length) setStatus("No return tracks found");
	else {
		var notes = [];
		if (unmatched.length) notes.push("No audio track named " + unmatched.join(", "));
		var missing = missingGroupNames();
		if (missing.length) notes.push("No return named " + missing.join(", "));
		setStatus(notes.join(". "));
	}
	place();
}

function findStrips(name) {
	var key = String(name).toLowerCase();
	var found = [];
	for (var i = 0; i < strips.length; i++) {
		if (strips[i].name.toLowerCase() === key) found.push(i);
	}
	return found;
}
function groupById(id) {
	for (var i = 0; i < GROUPS.length; i++) if (GROUPS[i].id === id) return GROUPS[i];
	return null;
}
function groupMembers(g) {
	var found = [], missing = [], hit = {};
	for (var n = 0; n < g.names.length; n++) {
		var name = g.names[n];
		var hits = findStrips(name);
		if (!hits.length) missing.push(name);
		else {
			hit[name.toLowerCase()] = true;
			for (var h = 0; h < hits.length; h++) found.push(hits[h]);
		}
	}
	// BV and BVS_AD-LIBS name the same backing-vox return in different sets. Finding either
	// means the other is not "missing"; when neither exists, report both looked-for names.
	if (g.id === "vox" && (hit.bv || hit["bvs_ad-libs"])) {
		var kept = [];
		for (var i = 0; i < missing.length; i++) {
			var key = missing[i].toLowerCase();
			if (key !== "bv" && key !== "bvs_ad-libs") kept.push(missing[i]);
		}
		missing = kept;
	}
	return { found: found, missing: missing };
}
function missingGroupNames() {
	var missing = [];
	for (var g = 0; g < GROUPS.length; g++) {
		var mem = groupMembers(GROUPS[g]);
		for (var n = 0; n < mem.missing.length; n++) missing.push(mem.missing[n]);
	}
	return missing;
}
// Yellow while any matched return is open, grey when every one is muted or none exist.
// Device switches use "set" so mirroring Live cannot send a command back.
function paintGroups() {
	for (var g = 0; g < GROUPS.length; g++) {
		var mem = groupMembers(GROUPS[g]);
		var open = false;
		for (var i = 0; i < mem.found.length; i++) if (!strips[mem.found[i]].muted) open = true;
		var on = mem.found.length && open;
		paint(box("g_" + GROUPS[g].id), on ? COLOR_ACTIVE : COLOR_OFF, on ? TEXT_ON : TEXT_OFF);
		var dev = deviceGroup(GROUPS[g].id);
		if (dev) dev.message("set", on ? 1 : 0);
	}
}

// Spreads the strips in use across the mixer area, centred, through big_window.js. Runs only
// when the number of strips changes. The window's size is never changed.
function place() {
	if (strips.length === placedCount) return;
	placedCount = strips.length;
	var n = Math.max(strips.length, 1);
	var w = Math.min(MAX_STRIP_W, (AREA_W - (n - 1) * STRIP_GAP) / n);
	var sw = stripWidth(strips.length);
	var bw = sw - FADER_W - FADER_GAP;
	var x0 = AREA_X + (AREA_W - (n * w + (n - 1) * STRIP_GAP)) / 2;
	for (var s = 0; s < strips.length; s++) {
		var x = Math.round(x0 + s * (w + STRIP_GAP));
		outlet(0, "place", "name_" + s, x, ROWS.name_[0], sw, ROWS.name_[1]);
		outlet(0, "place", "mute_" + s, x, ROWS.mute_[0], bw, ROWS.mute_[1]);
		outlet(0, "place", "vol_" + s, x + bw + FADER_GAP, ROWS.vol_[0], FADER_W, ROWS.vol_[1]);
	}
}

function scene(n) { curScene = n; }

// Drop a queued UNMUTE ALL without unmuting: used when the device turns off, or when init
// runs again and must not leave a stale queue / blink / metro.
function cancelUnmuteQueue() {
	if (unmuteTarget === null && unmuteServed === null) {
		disarmUnmuteMetro();
		return;
	}
	unmuteTarget = null;
	unmuteQuant = null;
	unmuteServed = null;
	lastSongTime = null;
	lastTickMs = null;
	disarmUnmuteMetro();
	restoreUnmuteIdle();
	setStatus("");
}

function ensureMixerApi() {
	if (!api) api = new LiveAPI(function () {}, "live_set");
	if (!tracksWatcher) {
		tracksWatcher = new LiveAPI(function () { dirty = true; }, "live_set");
		tracksWatcher.property = "tracks";
	}
	if (!returnsWatcher) {
		returnsWatcher = new LiveAPI(function () { dirty = true; }, "live_set");
		returnsWatcher.property = "return_tracks";
	}
}

// Sent once the device has loaded, so the device's mute buttons work without the window.
// A real re-init / reload cancels any queued UNMUTE ALL so blink/status/metro cannot go stale.
function init() {
	cancelUnmuteQueue();
	ensureMixerApi();
	build();
	dirty = false;
	ready = true;
}

// Device on/off from live.thisdevice. Off cancels a queued UNMUTE ALL; Live has no pending
// unmute of its own, so the queue would otherwise fire after the device was turned off.
function enabled(v) {
	if (!v) cancelUnmuteQueue();
}

// Sent each time the window is opened. Refreshes track names/strips without cancelling a
// queued UNMUTE ALL (opening the window is not a device reload).
function opened() {
	if (!ready) {
		init();
		return;
	}
	ensureMixerApi();
	build();
	dirty = false;
	if (unmuteTarget !== null) {
		setStatus("UNMUTE ALL queued");
		paintUnmute();
	}
}

// Rebuilds if tracks or returns were added, removed or moved, so a button never acts on the
// wrong track.
function refresh() {
	if (!dirty) return;
	dirty = false;
	if (setIds() !== trackIds) build();
}

// Armed unmute tick (metro -> defer): serves a queued UNMUTE ALL even with the window closed.
// Live forbids API writes from the high-priority scheduler, so the write happens here after
// defer. The metro runs only while queued (see armUnmuteMetro).
function tick() {
	if (!ready) return;
	serviceUnmute();
}
// Picks up added or moved tracks, and only while the window is visible.
// Also refits the status line after the window scale changes the box or the font.
function poll() {
	if (!ready) return;
	serviceUnmute();
	var win = this.patcher.wind;
	if (!win || !win.visible) return;
	showStatus();
	refresh();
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
// pass back through the confirmed value before the observer catches up. dragUntil is how long
// the observer leaves the thumb alone. A matching echo clears it; otherwise it expires.
function vol(i, v) {
	if (!ready) return;
	refresh();
	if (!strips[i]) return;
	v = +v;
	var last = strips[i].sent !== null ? strips[i].sent : strips[i].volume;
	if (last !== null && Math.abs(v - last) < 1e-4) return;
	strips[i].dragUntil = Date.now() + 250;
	strips[i].sent = v;
	at(volPath(i)).set("value", v);
}
// Double-click on the window fader. Returns the return to its default, which is 0 dB.
function volreset(i) {
	if (!ready) return;
	refresh();
	if (!strips[i]) return;
	var d = strips[i].unity;
	if (typeof d !== "number" || isNaN(d)) d = 0.85;
	strips[i].dragUntil = Date.now() + 250;
	strips[i].sent = d;
	at(volPath(i)).set("value", d);
	var o = box("vol_" + i);
	if (o) o.message("set", d);
}
function mute(i) {
	if (!ready) return;
	refresh();
	if (!strips[i]) return;
	// The display changes when Live's notification confirms the new state.
	at(returnPath(i)).set("mute", strips[i].muted ? 0 : 1);
}
// One press mutes every open return in the group. The next press, when all are muted,
// opens them again. A name with no return is skipped. The button does nothing only when
// the whole group is missing.
function group(id) {
	if (!ready) return;
	refresh();
	var g = groupById(String(id));
	if (!g) return;
	var mem = groupMembers(g);
	if (!mem.found.length) {
		setStatus(g.label + ": no return named " + mem.missing.join(", "));
		return;
	}
	var mute = 0, i;
	for (i = 0; i < mem.found.length; i++) {
		if (!first(at(returnPath(mem.found[i])).get("mute"))) { mute = 1; break; }
	}
	applyGroupMute(mem.found, mute);
}
// From the device's MIDI-mappable group switches: 1 = group playing (any return open),
// 0 = all muted. Matches the lamp, not "every return unmuted": a stored on=1 recalled
// after ready must not unmute a partly muted group. No-op when Live already matches.
function groupactive(id, on) {
	if (!ready) return;
	refresh();
	var g = groupById(String(id));
	if (!g) return;
	var mem = groupMembers(g);
	if (!mem.found.length) {
		setStatus(g.label + ": no return named " + mem.missing.join(", "));
		var dev = deviceGroup(g.id);
		if (dev) dev.message("set", 0);
		return;
	}
	var open = false, i;
	for (i = 0; i < mem.found.length; i++) {
		if (!first(at(returnPath(mem.found[i])).get("mute"))) { open = true; break; }
	}
	var wantOn = !!on;
	if (wantOn === open) return;
	applyGroupMute(mem.found, wantOn ? 0 : 1);
}
function applyGroupMute(found, mute) {
	for (var i = 0; i < found.length; i++) {
		var cur = first(at(returnPath(found[i])).get("mute")) ? 1 : 0;
		if (cur !== mute) api.set("mute", mute);
	}
}
// Song time / Global Quantization helpers for UNMUTE ALL. Mute has no Live-side
// quantization (unlike clip fire used by PLAY), so the mixer schedules the write itself.
function songPlaying() { return !!first(at("live_set").get("is_playing")); }
function songTime() { return +first(at("live_set").get("current_song_time")); }
function songQuant() { return +first(at("live_set").get("clip_trigger_quantization")); }
function songTempo() {
	var t = +first(at("live_set").get("tempo"));
	return t > 0 ? t : 120;
}
function songLoop() { return !!first(at("live_set").get("loop")); }
function loopStart() { return +first(at("live_set").get("loop_start")); }
function loopLength() { return +first(at("live_set").get("loop_length")); }
function barBeats() {
	var num = +first(at("live_set").get("signature_numerator"));
	var den = +first(at("live_set").get("signature_denominator"));
	if (!(num > 0) || !(den > 0)) return 4;
	return num * 4 / den;
}
function quantPeriodBeats(quant) {
	if (!(quant > 0) || quant > 13) return 0;
	if (quant <= 4) return QUANT_BARS[quant] * barBeats();
	return QUANT_NOTES[quant];
}
function nextQuantBoundary(now, period) {
	if (!(period > 0)) return now;
	return Math.ceil(now / period - 1e-9) * period;
}
function unmuteMetroBox() {
	var parent = this.patcher.parentpatcher;
	return parent ? parent.getnamed("mix_q_metro") : null;
}
// Short metro only while queued: idle adds no tick load. The patch is "metro 10"; a bare
// number on the left inlet only starts (non-zero) or stops (0) it — it does not set the
// interval. message(1) bangs once immediately on start.
function armUnmuteMetro() {
	var m = unmuteMetroBox();
	if (!m) {
		post("MIXER: mix_q_metro missing (needs varname); UNMUTE ALL will not tick with the window closed\n");
		return false;
	}
	m.message(1);
	return true;
}
function disarmUnmuteMetro() {
	var m = unmuteMetroBox();
	if (!m) return;
	m.message(0);
}
function unmuteLeadBeats() {
	return UNMUTE_LEAD_MS / 1000 * songTempo() / 60;
}
// True when song time is at or past the target, or within the early-fire lead so the unmute
// write can land on the boundary instead of one tick after it.
function unmuteDue(now) {
	return now + unmuteLeadBeats() + 1e-9 >= unmuteTarget;
}
// After an early fire, presses that would re-target the same boundary are ignored until that
// boundary has passed. Stop, jump, or loop wrap clear the lock so a later press can queue.
function clearUnmuteServedIfStale(now) {
	if (unmuteServed === null) return;
	if (!songPlaying()) { unmuteServed = null; return; }
	if (now + 1e-9 >= unmuteServed) { unmuteServed = null; return; }
	if (unmuteServed - now > unmuteLeadBeats() + JUMP_SLACK) unmuteServed = null;
}
function finishUnmuteQueue() {
	unmuteTarget = null;
	unmuteQuant = null;
	lastSongTime = null;
	lastTickMs = null;
	disarmUnmuteMetro();
	restoreUnmuteIdle();
	setStatus("");
}
// early: true only when firing before the boundary for timing (unmuteDue lead). Stop or
// quantization None while queued must not set the lock, or a later press can be ignored.
function applyUnmuteAll(early) {
	var changed = [];
	var served = unmuteTarget;
	refresh();
	// Use the observer-cached mute flags: a LiveAPI get per return on the fire path adds
	// latency right when the drop should start. Observers keep strips[].muted current,
	// including returns muted while the queue was waiting.
	for (var i = 0; i < strips.length; i++) {
		if (strips[i].muted) {
			at(returnPath(i)).set("mute", 0);
			changed.push(strips[i].name);
		}
	}
	finishUnmuteQueue();
	if (early && served !== null) unmuteServed = served;
	post("MIXER: UNMUTE ALL unmuted " + (changed.length ? changed.join(", ") : "nothing") + "\n");
	return changed;
}
function readColors(o) {
	if (!o || !o.getattr) return null;
	try {
		return { bg: o.getattr("activebgcolor"), fg: o.getattr("activetextcolor") };
	} catch (e) { return null; }
}
function unmuteButtons() {
	var parent = this.patcher.parentpatcher;
	return {
		win: box("unmute_all"),
		dev: parent ? parent.getnamed("unmute all") : null
	};
}
function captureUnmuteIdle() {
	if (unmuteIdle.win || unmuteIdle.dev) return;
	var b = unmuteButtons();
	unmuteIdle.win = readColors(b.win);
	unmuteIdle.dev = readColors(b.dev);
}
function restoreOne(o, idle) {
	if (!o || !idle || !idle.bg || !idle.fg) return;
	paint(o, idle.bg, idle.fg);
}
function restoreUnmuteIdle() {
	var b = unmuteButtons();
	restoreOne(b.win, unmuteIdle.win);
	restoreOne(b.dev, unmuteIdle.dev);
}
// Yellow blink while a quantised UNMUTE ALL is waiting for the next Global Quantization
// boundary. Idle colours are left alone: they are captured before the first blink and
// restored when the queue ends, so the buttons keep their original live.text look.
function paintUnmute() {
	if (unmuteTarget === null) return;
	var blinkOn = Math.floor(Date.now() / BLINK_MS) % 2 === 0;
	var b = unmuteButtons();
	paint(b.win, blinkOn ? COLOR_ACTIVE : COLOR_OFF, blinkOn ? TEXT_ON : TEXT_OFF);
	if (b.dev) paint(b.dev, blinkOn ? COLOR_ACTIVE : COLOR_OFF, blinkOn ? TEXT_ON : TEXT_OFF);
}
function expectedAdvance(dtMs) {
	if (!(dtMs > 0)) return 0;
	return dtMs / 1000 * songTempo() / 60;
}
function jumped(prev, now, dtMs) {
	if (prev === null) return false;
	var delta = now - prev;
	if (delta < -0.01) return true;
	return delta > expectedAdvance(dtMs) + JUMP_SLACK;
}
function loopWrapped(prev, now) {
	if (!songLoop() || prev === null || !(now < prev - 0.01)) return false;
	var start = loopStart();
	return prev + 1e-9 >= start && now <= start + JUMP_SLACK + 1e-9;
}
function recomputeUnmuteTarget(now) {
	var quant = songQuant();
	var period = quantPeriodBeats(quant);
	unmuteQuant = quant;
	if (!period) {
		applyUnmuteAll();
		return;
	}
	unmuteTarget = nextQuantBoundary(now, period);
}
// Fires a queued UNMUTE ALL at its boundary (or slightly early; see UNMUTE_LEAD_MS), or
// immediately if the transport has stopped. Called from tick() while the armed metro runs,
// and from poll() while the window is open, so it works with the window closed.
function serviceUnmute() {
	if (unmuteTarget === null || !ready) return;
	if (!songPlaying()) {
		applyUnmuteAll();
		return;
	}
	var now = songTime();
	var quant = songQuant();
	var dt = lastTickMs !== null ? (Date.now() - lastTickMs) : 0;
	var prev = lastSongTime;
	lastTickMs = Date.now();
	lastSongTime = now;

	if (quant !== unmuteQuant) {
		recomputeUnmuteTarget(now);
		if (unmuteTarget === null) return;
	}

	if (loopWrapped(prev, now)) {
		var end = loopStart() + loopLength();
		if (unmuteTarget + 1e-9 >= end) {
			applyUnmuteAll();
			return;
		}
		recomputeUnmuteTarget(now);
		if (unmuteTarget === null) return;
		if (unmuteDue(now)) { applyUnmuteAll(now + 1e-9 < unmuteTarget); return; }
		paintUnmute();
		return;
	}

	if (jumped(prev, now, dt)) {
		recomputeUnmuteTarget(now);
		if (unmuteTarget === null) return;
		// Landing exactly on the new grid is on-beat; past it waits for the next boundary.
		// Early lead does not apply to a teleport: only an exact grid landing fires here.
		if (Math.abs(now - unmuteTarget) < 1e-6) { applyUnmuteAll(); return; }
		paintUnmute();
		return;
	}

	if (unmuteDue(now)) {
		applyUnmuteAll(now + 1e-9 < unmuteTarget);
		return;
	}
	paintUnmute();
}
// UNMUTE ALL: unmutes every return in the mixer. Follows Live's Global Quantization, the
// same setting PLAY's clip launches use. Immediate when stopped or when quantization is
// None. A second press while queued is ignored: the queue and its target stay as they are.
// After an early fire, presses stay ignored until that boundary has passed. Individual M
// and group mutes stay instant.
function unmuteall() {
	if (!ready) { post("MIXER: UNMUTE ALL ignored, not ready\n"); return; }
	refresh();
	if (unmuteTarget !== null) {
		post("MIXER: UNMUTE ALL ignored, already queued\n");
		return;
	}
	var playing = songPlaying();
	var quant = songQuant();
	var period = quantPeriodBeats(quant);
	if (!playing || !period) {
		unmuteServed = null;
		applyUnmuteAll();
		return;
	}
	var now = songTime();
	clearUnmuteServedIfStale(now);
	if (unmuteServed !== null) {
		post("MIXER: UNMUTE ALL ignored, already unmuted for this boundary\n");
		return;
	}
	unmuteQuant = quant;
	unmuteTarget = nextQuantBoundary(now, period);
	lastSongTime = now;
	lastTickMs = Date.now();
	// Capture idle colours before arming: message(1) bangs immediately and may paint.
	captureUnmuteIdle();
	armUnmuteMetro();
	// If the immediate bang already fired inside the lead, do not resurrect queued UI.
	if (unmuteTarget === null) return;
	paintUnmute();
	setStatus("UNMUTE ALL queued");
	post("MIXER: UNMUTE ALL queued for " + unmuteTarget + " (quant " + quant + ", lead " + UNMUTE_LEAD_MS + " ms)\n");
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
	cancelUnmuteQueue();
	unwatch();
	if (tracksWatcher) tracksWatcher.property = "";
	if (returnsWatcher) returnsWatcher.property = "";
}
