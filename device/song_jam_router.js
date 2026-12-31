// Song/Jam Router - Max for Live [js] logic. ES5 only (Max's classic js engine).
//
// Timing model: Live, not this script, performs the launch. The script calls
// Scene.fire inside the last bar of a section, with Global Quantization at 1 Bar,
// and Live launches on the next bar line. Scene.is_triggered then reports the
// launch, which starts the next section's bar count.
//
// All writes to the Live Set happen from tick() (metro -> deferlow) and init().
// Notification callbacks only record state, because Live forbids changes from
// notifications.

autowatch = 0;
inlets = 1;
outlets = 8; // 0 section, 1 mode, 2 pending, 3 bars, 4 status, 5 lamp colours, 6 song title, 7 current scene
setoutletassist(0, "section text");
setoutletassist(1, "mode text");
setoutletassist(2, "pending text");
setoutletassist(3, "bars text");
setoutletassist(4, "status text");
setoutletassist(5, "lamp colours");
setoutletassist(6, "song title text");
setoutletassist(7, "current scene number, for the mixer");

// ---------------------------- CONFIGURATION ----------------------------------
// Sections are found from scene names at load and on RESCAN, so no per-project setup is needed.
// Names are compared ignoring case and punctuation: "INTRO (BUILD)", "INTRO-BUILD" and
// "intro_build" are the same name.
//   <NAME>              a SONG scene, e.g. "VERSE 1". Any name works; song order is scene order.
//   <NAME> JAM          its default JAM, e.g. "VERSE-1-JAM". A section doesn't need a JAM.
//   <NAME> JAM <extra>  an alternative JAM, e.g. "CHORUS-3-JAM-DRUM-AND-BASS". Launch it by hand
//                       and the router follows it. With no plain <NAME> JAM, the topmost is default.
//   _<anything>         ignored, e.g. "_VOX SAMPLES". Use it for scenes that aren't sections.
// Blank names, dividers with no letters or digits ("*", "---") and the title scene are ignored too.
// Names may repeat: every SONG scene is its own section in scene order, and each JAM belongs to
// the nearest SONG scene with its name (the one below on a tie). A JAM with no SONG scene of
// that name disarms the router.
// A trailing [N] sets a scene's length in bars, e.g. "OUTRO 2 [8]"; without it the scene uses
// its longest clip.
var JAM_WORD = "JAM";
var IGNORE_PREFIX = "_";
var SECTIONS = []; // built by scan(): { name, song, jam, jamAlts: [], songBars, jamBars: {} }
// A scene named with this tag sets the displayed song title: "SONG: SUPERFLY" shows SUPERFLY.
// It is display only, so the router never launches that scene. A set can hold several songs:
// each section shows the title of the nearest tagged scene above it.
var TITLE_TAG = "SONG:";
var LEAD_SECONDS = 0.5;    // fire at least this long before the boundary (and >= 1 beat)
var MARGIN_SECONDS = 0.15; // a request closer to the boundary than this waits a cycle
var QUANT_1_BAR = 4;       // Song.clip_trigger_quantization value for 1 Bar
var DEBOUNCE_MS = 80;
// Lamp colours. Default "" = the most common scene colour across the song / JAM scenes.
// To override, use a hex string such as "FF39D4".
var SONG_COLOR = "";
var JAM_COLOR = "";
var FALLBACK_COLORS = { song: 0x3DC300, jam: 0xFF39D4 }; // used if no scene colour can be read
var BLINK_MS = 250;
// Ticks to wait after a committed scene stops blinking before treating it as cancelled.
// Live can clear is_triggered / fired_slot_index a moment before playing_slot_index updates.
var COMMIT_GRACE_TICKS = 4;
// ------------------------------------------------------------------------------

var api = null;     // re-pointed with goto; never touched from a notification
var songApi = null; // fixed on live_set
var scenesWatcher = null;
var nameWatchers = [];
var observers = [];
var MAP = {}; // scene number -> { sec, kind: "song"|"jam", beats }
var S = {};
var lastOut = [];
var lastLamp = {};
var lastScene = -1;
var tally = { song: {}, jam: {} }; // clip colour counts from the scan
var palette = { song: FALLBACK_COLORS.song, jam: FALLBACK_COLORS.jam };

function freshState() {
	return {
		ready: false, armed: false, enabled: true, wasPlaying: false,
		cur: 0, sec: -1, mode: "", start: 0, len: 0, bar: 4,
		flip: false,         // performer wants the other mode at the next boundary
		commit: null,        // { scene, target }: fired, Live has not launched it yet
		commitFlip: false,   // a press during commit applies to the incoming section
		commitGrace: 0,      // ticks with blink cleared and scene still not playing
		dueB: null,          // boundary we already intend to act on
		titles: [], titleSec: -1, names: "", namesDirty: false, renamed: false,
		nextReq: false, restart: false, lastRestartPress: 0, scenesDirty: false, probeAt: 0, lastTime: null,
		lastPress: 0, scanOk: false, ids: "", warnings: 0, status: "", sceneCount: 0
	};
}

// ---- helpers ----
function first(v) { return (v && v.length !== undefined && typeof v !== "string") ? v[0] : v; }
function at(path) { api.goto(path); return api; }
function prop(path, name) { return first(at(path).get(name)); }
function nextSong(sec) { return sec + 1 < SECTIONS.length ? SECTIONS[sec + 1].song : 0; }
// Whether a scene of this kind in this section has somewhere to switch to.
function canSwitch(kind, sec) { return kind === "jam" ? !!nextSong(sec) : !!SECTIONS[sec].jam; }
function switchRefused(kind) { setStatus(kind === "jam" ? "END: no next song scene" : "No JAM for this section"); }
function sceneLabel(n) {
	var m = MAP[n];
	if (!m) return "scene " + n;
	return SECTIONS[m.sec].name + (m.kind === "jam" ? " JAM" : "");
}
function barBeats() {
	var s = songApi;
	return first(s.get("signature_numerator")) * 4 / first(s.get("signature_denominator"));
}
function warn(msg) { S.warnings++; post("ROUTER WARN: " + msg + "\n"); }
function setStatus(t) { S.status = t; }
function okStatus() {
	return S.warnings ? (S.warnings + " warning(s), see Max Console") : "OK";
}

// ---- pending destination ----
function destination() {
	if (!S.cur) return 0;
	if (S.restart) return S.cur; // RESTART: play this section again at its end
	if (S.mode === "song") return S.flip ? SECTIONS[S.sec].jam : nextSong(S.sec);
	return S.flip ? nextSong(S.sec) : 0;
}
function nextBoundary(now) {
	if (S.len <= 0) return null;
	var k = Math.floor((now - S.start) / S.len + 1e-9) + 1;
	return S.start + Math.max(k, 1) * S.len;
}
function resetToWaiting(status) {
	S.cur = 0; S.sec = -1; S.mode = ""; S.len = 0;
	S.flip = false; S.commit = null; S.commitFlip = false; S.commitGrace = 0; S.dueB = null; S.nextReq = false; S.restart = false;
	S.probeAt = 0; // do not let a stale start-up probe overwrite this status
	setStatus(status);
}

// ---- Live Set scan (run at load and on RESCAN) ----
function sceneIds() { return String(songApi.get("scenes")); }

function scanScene(n, trackCount, kind, name, explicitBars, bar) {
	var path = "live_set scenes " + (n - 1);
	if (first(at(path).get("time_signature_numerator")) !== -1) {
		warn(name + ": scene " + n + " has its own time signature; the router assumes one meter");
	}
	var sceneColor = first(at(path).get("color"));
	if (sceneColor > 0) tally[kind][sceneColor] = (tally[kind][sceneColor] || 0) + 1;
	var longest = 0, clips = 0, looped = 0;
	for (var t = 0; t < trackCount; t++) {
		var slot = "live_set tracks " + t + " clip_slots " + (n - 1);
		if (!prop(slot, "has_clip")) continue;
		var c = at(slot + " clip");
		var clipName = name + " track " + (t + 1);
		clips++;
		if (first(c.get("launch_quantization")) !== 0) warn(clipName + ": clip launch quantization is not Global");
		if (first(c.get("launch_mode")) !== 0) warn(clipName + ": clip launch mode is not Trigger");
		if (first(c.get("legato"))) warn(clipName + ": clip has Legato on");
		if (first(c.get("looping"))) looped++;
		if (first(c.get("is_audio_clip")) && !first(c.get("warping"))) {
			warn(clipName + ": unwarped audio, length ignored");
			continue;
		}
		longest = Math.max(longest, first(c.get("length")));
	}
	if (!clips) warn(name + ": scene " + n + " has no clips");
	if (kind === "jam" && clips && looped < clips) warn(name + ": " + (clips - looped) + " JAM clip(s) in scene " + n + " are not looped");

	var beats = explicitBars > 0 ? explicitBars * bar : longest;
	if (explicitBars > 0 && longest > 0 && Math.abs(longest - beats) > 0.01) {
		post("ROUTER note: " + name + " scene " + n + " set to " + explicitBars + " bars, longest clip is " + (longest / bar) + " bars\n");
	}
	if (beats <= 0) warn(name + ": scene " + n + " has no usable length, it will not advance");
	else if (Math.abs(beats / bar - Math.round(beats / bar)) > 0.001) warn(name + ": scene " + n + " length is " + (beats / bar) + " bars, not a whole number");
	post("ROUTER " + kind + " " + name + " | scene " + n + " '" + at(path).getstring("name") + "' | " + (beats / bar) + " bars" + (explicitBars > 0 ? " (set)" : " (auto)") + " | " + clips + " clips\n");
	return beats;
}

function cleanName(x) {
	return String(x).replace(/^[\s"]+|[\s"]+$/g, "");
}
// Upper case, with every run of spaces and punctuation folded into one space, and a space
// between letters and digits, so "TRANSITION1" and "TRANSITION-1" are the same name.
function normName(x) {
	return cleanName(x).toUpperCase().replace(/[^A-Z0-9]+/g, " ")
		.replace(/([A-Z])(?=[0-9])|([0-9])(?=[A-Z])/g, "$1$2 ").replace(/^ | $/g, "");
}
// The title from a scene name, or null if the name doesn't carry the tag.
function titleFrom(name) {
	var c = cleanName(name);
	if (c.substring(0, TITLE_TAG.length).toUpperCase() !== TITLE_TAG.toUpperCase()) return null;
	return cleanName(c.substring(TITLE_TAG.length));
}
// The title is a comment, so it does not clip. 936px at 40pt is the title box, the full
// card width above SONG and LOOP. Widths are the 12pt guesses from mixer.js, scaled up.
var TITLE_W = 936, TITLE_PT = 40;
function titleGlyph(cp) {
	var w = 10;
	if (cp === 0x20) w = 4;
	else if (cp === 0x4D || cp === 0x57 || cp === 0x6D || cp === 0x77) w = 11;
	else if (cp >= 0x1100 && (cp <= 0x115F || (cp >= 0x2E80 && cp <= 0xA4CF) || (cp >= 0xAC00 && cp <= 0xD7A3) ||
		(cp >= 0xF900 && cp <= 0xFAFF) || (cp >= 0xFE10 && cp <= 0xFE19) || (cp >= 0xFE30 && cp <= 0xFE6F) ||
		(cp >= 0xFF00 && cp <= 0xFF60) || (cp >= 0xFFE0 && cp <= 0xFFE6) || cp >= 0x10000)) w = 12;
	else if (cp < 0x80) w = 8;
	return w * TITLE_PT / 12;
}
function titleWidth(text) {
	var w = 0;
	for (var i = 0; i < text.length; ) {
		var hi = text.charCodeAt(i), n = 1, cp = hi;
		if (hi >= 0xD800 && hi <= 0xDBFF && i + 1 < text.length) {
			var lo = text.charCodeAt(i + 1);
			if (lo >= 0xDC00 && lo <= 0xDFFF) { cp = (hi - 0xD800) * 0x400 + (lo - 0xDC00) + 0x10000; n = 2; }
		}
		w += titleGlyph(cp);
		i += n;
	}
	return w;
}
function fitTitle(text) {
	if (titleWidth(text) <= TITLE_W) return text;
	var budget = TITLE_W - titleGlyph(0x2026), out = "", used = 0;
	for (var i = 0; i < text.length; ) {
		var hi = text.charCodeAt(i), n = 1, cp = hi;
		if (hi >= 0xD800 && hi <= 0xDBFF && i + 1 < text.length) {
			var lo = text.charCodeAt(i + 1);
			if (lo >= 0xDC00 && lo <= 0xDFFF) { cp = (hi - 0xD800) * 0x400 + (lo - 0xDC00) + 0x10000; n = 2; }
		}
		var w = titleGlyph(cp);
		if (used + w > budget) break;
		out += text.substring(i, i + n);
		used += w;
		i += n;
	}
	return out + "\u2026";
}
// Splits a scene name into { key, bars, label }: a trailing [N] gives explicit bars.
function parseSceneName(raw) {
	var c = cleanName(raw), bars = 0;
	var m = /\[\s*(\d+(?:\.\d+)?)\s*\]\s*$/.exec(c);
	if (m) { bars = parseFloat(m[1]); c = cleanName(c.substring(0, m.index)); }
	return { key: normName(c), bars: bars, label: c.toUpperCase() };
}
// "VERSE 1 JAM 2" -> { base: "VERSE 1", plain: false }; null for a non-JAM name.
function jamParts(key) {
	var words = key.split(" ");
	for (var i = 1; i < words.length; i++) {
		if (words[i] === JAM_WORD) return { base: words.slice(0, i).join(" "), plain: i === words.length - 1 };
	}
	return null;
}
// Reads every scene name once and groups them into sections.
function buildSections() {
	var songs = [], byKey = {}, jams = [], all = [];
	var index = { titles: [], problem: "", names: "" };
	for (var i = 0; i < S.sceneCount; i++) {
		var raw = at("live_set scenes " + i).getstring("name");
		all.push(raw);
		var t = titleFrom(raw);
		if (t !== null) { index.titles.push({ scene: i + 1, title: t }); continue; }
		if (cleanName(raw).substring(0, IGNORE_PREFIX.length) === IGNORE_PREFIX) continue;
		var p = parseSceneName(raw);
		if (!p.key) continue; // blank or a divider such as "*" or "---"
		var n = i + 1;
		var j = jamParts(p.key);
		if (j) {
			jams.push({ n: n, base: j.base, plain: j.plain, bars: p.bars, raw: cleanName(raw) });
		} else {
			var s = {
				name: p.label, key: p.key, song: n, songBars: p.bars, jam: 0, jamAlts: [], jamBars: {}, jamList: [],
				title: index.titles.length - 1
			};
			(byKey[p.key] = byKey[p.key] || []).push(s);
			songs.push(s);
		}
	}
	index.names = all.join("\n");
	for (var k = 0; k < jams.length; k++) {
		var jm = jams[k], cands = byKey[jm.base], sec = null;
		if (!cands) {
			var known = [];
			for (var kk in byKey) known.push(kk);
			warn("JAM scene " + jm.n + " '" + jm.raw + "' needs a SONG scene named '" + jm.base +
				"'. SONG names found: " + (known.length ? known.join(", ") : "none"));
			index.problem = index.problem || ("SCENE NOT FOUND: " + jm.base);
			continue;
		}
		for (var c = 0; c < cands.length; c++) {
			var d = Math.abs(cands[c].song - jm.n);
			var best = sec ? Math.abs(sec.song - jm.n) : Infinity;
			if (d < best || (d === best && cands[c].song > jm.n)) sec = cands[c];
		}
		sec.jamList.push(jm);
	}
	for (var q = 0; q < songs.length; q++) {
		var list = songs[q].jamList;
		if (!list.length) continue;
		var def = list[0];
		for (var e = 0; e < list.length; e++) if (list[e].plain) { def = list[e]; break; }
		songs[q].jam = def.n;
		for (var f = 0; f < list.length; f++) {
			songs[q].jamBars[list[f].n] = list[f].bars;
			if (list[f] !== def) songs[q].jamAlts.push(list[f].n);
		}
	}
	SECTIONS = songs;
	if (!SECTIONS.length) index.problem = index.problem || "NO SECTIONS FOUND";
	return index;
}
// All scene names, joined, to tell a real rename from an observer's first report.
function sceneNames() {
	var all = [], count = songApi.getcount("scenes");
	for (var i = 0; i < count; i++) all.push(at("live_set scenes " + i).getstring("name"));
	return all.join("\n");
}

function scan() {
	S.warnings = 0;
	MAP = {};
	tally = { song: {}, jam: {} };
	var song = songApi;
	S.sceneCount = song.getcount("scenes");
	var trackCount = song.getcount("tracks");
	var bar = barBeats();
	S.bar = bar;
	if (bar !== 4) post("ROUTER note: meter is " + bar + " quarter notes per bar\n");
	var names = buildSections();
	S.titles = names.titles;
	S.names = names.names;
	for (var i = 0; i < SECTIONS.length; i++) {
		var s = SECTIONS[i];
		var entries = [[s.song, "song", s.songBars], [s.jam, "jam", s.jamBars[s.jam]]];
		for (var a = 0; a < s.jamAlts.length; a++) entries.push([s.jamAlts[a], "jam", s.jamBars[s.jamAlts[a]]]);
		for (var e = 0; e < entries.length; e++) {
			var n = entries[e][0];
			if (n) MAP[n] = { sec: i, kind: entries[e][1], beats: scanScene(n, trackCount, entries[e][1], s.name, entries[e][2], bar) };
		}
	}
	var ok = !names.problem;
	applyPalette();
	S.ids = sceneIds();
	S.armed = ok;
	S.scanOk = ok;
	setStatus(ok ? okStatus() : names.problem);
	post("ROUTER scan done: " + SECTIONS.length + " section(s), " + S.warnings + " warning(s), armed=" + ok + "\n");
}

// ---- observers (record only, never change the Live Set) ----
function makeSceneCallback(n) {
	return function (args) {
		if (args && args[0] === "is_triggered") onTriggered(n, args[1]);
	};
}
function bindObservers() {
	unbindObservers();
	for (var key in MAP) {
		var n = parseInt(key, 10);
		var a = new LiveAPI(makeSceneCallback(n), "live_set scenes " + (n - 1));
		a.property = "is_triggered";
		observers.push(a);
	}
	for (var i = 0; i < S.sceneCount; i++) {
		var w = new LiveAPI(function () { S.namesDirty = true; }, "live_set scenes " + i);
		w.property = "name";
		nameWatchers.push(w);
	}
	scenesWatcher = new LiveAPI(function () { S.scenesDirty = true; }, "live_set");
	scenesWatcher.property = "scenes";
}
function unbindObservers() {
	for (var i = 0; i < observers.length; i++) observers[i].property = "";
	observers = [];
	for (var w = 0; w < nameWatchers.length; w++) nameWatchers[w].property = "";
	nameWatchers = [];
	if (scenesWatcher) scenesWatcher.property = "";
	scenesWatcher = null;
}
function onTriggered(n, val) {
	if (!S.ready || !S.armed) return;
	var now = first(songApi.get("current_song_time"));
	if (val) {
		// A mapped scene we did not fire: follow the performer. The latest launch wins.
		if (!S.commit || S.commit.scene !== n) {
			S.commit = { scene: n, target: ceilBar(now) };
			S.commitFlip = false;
			S.commitGrace = 0;
			S.dueB = null;
		}
	} else if (S.commit && S.commit.scene === n) {
		// Blink ending is not enough on its own: Live may clear is_triggered before
		// playing_slot_index updates. Adopt only when a track is playing it; otherwise
		// leave the commit for tick() to re-check over COMMIT_GRACE_TICKS.
		if (sceneIsPlaying(n)) {
			adopt(n, Math.round(now / S.bar) * S.bar, S.commitFlip);
			setStatus(okStatus());
		} else {
			S.commitGrace = 0;
		}
	}
}
function ceilBar(t) { return Math.ceil(t / S.bar - 1e-6) * S.bar; }

function adopt(n, start, flip) {
	var m = MAP[n];
	S.cur = n; S.sec = m.sec; S.mode = m.kind;
	S.bar = barBeats();
	S.start = start; S.len = m.beats;
	S.flip = flip && canSwitch(m.kind, m.sec);
	S.commit = null; S.commitFlip = false; S.commitGrace = 0; S.dueB = null;
	S.restart = false; // a restart request is used up by the launch
}
// Remember the playing scene without clearing a pending launch (used after reload).
function softAdopt(n, start) {
	var m = MAP[n];
	S.cur = n; S.sec = m.sec; S.mode = m.kind;
	S.bar = barBeats();
	S.start = start; S.len = m.beats;
	S.flip = false;
	S.restart = false;
}
// Drop a pending launch that did not start. Keep the current section if clips are still
// playing it; otherwise return to waiting.
function abandonCommit(status) {
	S.commit = null;
	S.commitFlip = false;
	S.commitGrace = 0;
	S.dueB = null;
	if (!S.cur || !anyClipPlaying()) resetToWaiting(status);
	else setStatus(status);
}

// ---- firing ----
function slotVotes() {
	var votes = {};
	var count = songApi.getcount("tracks");
	for (var t = 0; t < count; t++) {
		var idx = prop("live_set tracks " + t, "playing_slot_index");
		if (idx >= 0) votes[idx + 1] = (votes[idx + 1] || 0) + 1;
	}
	return votes;
}
function firedVotes() {
	var votes = {};
	var count = songApi.getcount("tracks");
	for (var t = 0; t < count; t++) {
		var idx = prop("live_set tracks " + t, "fired_slot_index");
		if (idx >= 0) votes[idx + 1] = (votes[idx + 1] || 0) + 1;
	}
	return votes;
}
function anyClipPlaying() {
	var v = slotVotes();
	for (var k in v) return true;
	return false;
}
function sceneIsPlaying(n) {
	var count = songApi.getcount("tracks");
	for (var t = 0; t < count; t++) {
		if (prop("live_set tracks " + t, "playing_slot_index") === n - 1) return true;
	}
	return false;
}
// True while Live still shows the scene as triggered: Scene.is_triggered, or any track's
// fired_slot_index pointing at it. Silence alone must not clear a commit (launch from a
// stopped Session, arrangement with no Session clips, etc.).
function sceneIsFired(n) {
	if (first(at("live_set scenes " + (n - 1)).get("is_triggered"))) return true;
	var count = songApi.getcount("tracks");
	for (var t = 0; t < count; t++) {
		if (prop("live_set tracks " + t, "fired_slot_index") === n - 1) return true;
	}
	return false;
}
// Keep waiting while the committed scene is still blinking (including a mid-bar relaunch of
// the scene already playing). Only after the blink clears, adopt if it is playing, or allow
// a few ticks for playing_slot_index to catch up, then cancel.
function confirmOrAbandonCommit(now) {
	if (!S.commit) return;
	var n = S.commit.scene;
	if (sceneIsFired(n)) {
		S.commitGrace = 0;
		return;
	}
	if (sceneIsPlaying(n)) {
		adopt(n, Math.round(now / S.bar) * S.bar, S.commitFlip);
		setStatus(okStatus());
		return;
	}
	S.commitGrace++;
	if (S.commitGrace >= COMMIT_GRACE_TICKS) {
		post("ROUTER: launch of scene " + n + " cleared without playing\n");
		abandonCommit("Launch cancelled");
	}
}
function bestMapped(votes) {
	var best = 0, bestCount = 0;
	for (var k in votes) {
		var n = parseInt(k, 10);
		if (MAP[n] && votes[k] > bestCount) { best = n; bestCount = votes[k]; }
	}
	return best;
}
// A mapped scene still blinking after reload: Scene.is_triggered, or else the majority
// Track.fired_slot_index. Ambiguous multi-scene blinks are ignored.
function findPendingScene() {
	var pending = 0, count = 0, key;
	for (key in MAP) {
		var n = parseInt(key, 10);
		if (first(at("live_set scenes " + (n - 1)).get("is_triggered"))) {
			pending = n;
			count++;
		}
	}
	if (count === 1) return pending;
	if (count > 1) return 0;
	return bestMapped(firedVotes());
}
function ensureQuantization() {
	var song = songApi;
	if (first(song.get("clip_trigger_quantization")) !== QUANT_1_BAR) {
		song.set("clip_trigger_quantization", QUANT_1_BAR);
		post("ROUTER: Global Quantization was changed, reset to 1 Bar\n");
	}
}
function fire(n, now) {
	ensureQuantization();
	S.commit = { scene: n, target: ceilBar(now) };
	S.commitFlip = false;
	S.commitGrace = 0;
	S.dueB = null;
	at("live_set scenes " + (n - 1)).call("fire");
}

// ---- transport / set safety, then the scheduler; runs every 50 ms ----
function tick() {
	if (!S.ready) return;
	var song = songApi;
	var playing = first(song.get("is_playing"));
	var now = first(song.get("current_song_time"));
	var tempo = first(song.get("tempo"));

	if (S.scenesDirty) {
		S.scenesDirty = false;
		var same = sceneIds() === S.ids;
		if (!same && S.armed) {
			S.armed = false;
			resetToWaiting("SCENES CHANGED: stop, check, RESCAN");
		} else if (same && !S.armed && S.scanOk) {
			S.armed = true;
			resetToWaiting("Scenes restored: launch a scene");
		}
	}

	// A renamed scene: rescan now if stopped, otherwise keep the current sections until Stop.
	// Scene numbers don't change on a rename, so the running sections stay valid meanwhile.
	if (S.namesDirty) {
		S.namesDirty = false;
		refreshTitles();
		if (S.ids === sceneIds() && sceneNames() !== S.names) {
			S.renamed = true;
			if (playing && S.armed) setStatus("Scene renamed: updates at Stop");
		}
	}
	if (S.renamed && !playing) { rescan(); render(now); return; }

	if (!playing) {
		if (S.wasPlaying) resetToWaiting(S.armed ? "Stopped: launch a scene" : S.status);
		S.wasPlaying = false;
		S.lastTime = null;
		render(now);
		return;
	}
	if (!S.wasPlaying) {
		S.wasPlaying = true;
		S.probeAt = Date.now() + 300;
	}

	// Transport jump (arrangement loop, click in the timeline): keep bars remaining.
	if (S.lastTime !== null && S.cur) {
		var delta = now - S.lastTime;
		if (delta < -0.25 || delta > 4 * S.bar) {
			var shift = Math.round(delta / S.bar) * S.bar;
			S.start += shift;
			if (S.commit) S.commit.target += shift;
			if (S.dueB !== null) S.dueB += shift;
			setStatus("Transport jumped: check timing");
		}
	}
	S.lastTime = now;

	if (!S.armed) { render(now); return; }

	// Started by Play, or by a scene launch that gave no is_triggered notification.
	if (!S.cur && !S.commit && S.probeAt && Date.now() >= S.probeAt) {
		S.probeAt = 0;
		probePlayingScene(now);
	}

	// Commit that has not been confirmed by a notification.
	if (S.commit && now > S.commit.target + 0.5) {
		if (sceneIsFired(S.commit.scene)) {
			S.commit.target += S.bar; // Live launches at a later bar line
			S.commitGrace = 0;
		} else if (sceneIsPlaying(S.commit.scene)) {
			post("ROUTER: launch of scene " + S.commit.scene + " had no notification, assuming it launched\n");
			adopt(S.commit.scene, S.commit.target, S.commitFlip);
			setStatus("Launch unconfirmed: check section");
		}
		// else: blink already cleared and not playing — confirmOrAbandonCommit handles grace
	}
	// Drop a queued launch only once it has stopped blinking and still is not playing
	// (Stop All Clips clears triggered slots; launching from silence must keep the commit).
	if (S.commit) confirmOrAbandonCommit(now);

	if (S.nextReq) {
		S.nextReq = false;
		if (S.cur && !S.commit) {
			var nx = nextSong(S.sec);
			if (nx) {
				if (S.enabled) fire(nx, now);
			} else {
				setStatus("END: no next song scene");
			}
		}
	}

	if (!S.enabled) S.dueB = null;
	else if (S.cur && !S.commit) schedule(now, tempo);
	render(now);
}

function schedule(now, tempo) {
	var dest = destination();
	var B = nextBoundary(now);
	if (!dest || B === null) { S.dueB = null; return; }

	var perSec = tempo / 60;
	var lead = Math.min(Math.max(1, LEAD_SECONDS * perSec), Math.max(S.bar - 0.5, 0.5));
	var margin = MARGIN_SECONDS * perSec;
	var remaining = B - now;

	var missed = S.dueB !== null && now >= S.dueB; // main thread stalled past the boundary
	var due = false;
	if (missed) {
		due = true;
		setStatus("LATE: launching at next bar");
	} else if (remaining <= lead) {
		// A press inside the margin is too close to be safe, so it waits a cycle.
		// A request made earlier is still fired; if it misses, Live launches a bar late.
		due = remaining >= margin || S.dueB === B;
	} else {
		S.dueB = B;
	}
	if (!due) return;

	if (!anyClipPlaying()) { // Stop All Clips or similar: do not bring the band back
		resetToWaiting("Clips stopped: launch a scene");
		return;
	}
	fire(dest, now);
}

function probePlayingScene(now) {
	// Do not adopt a playing scene as current while another mapped scene is still blinking:
	// that pending launch is the truth until Live starts it (or cancels it).
	if (findPendingScene()) return;
	var best = bestMapped(slotVotes());
	if (best) {
		S.bar = barBeats();
		adopt(best, Math.floor(now / S.bar + 1e-6) * S.bar, false);
		setStatus(now < 0.5 ? okStatus() : "Synced mid-play: relaunch for exact timing");
	} else {
		setStatus("Waiting: launch a scene");
	}
}
// After init/reload: restore a blinking pending launch, and optionally the playing scene,
// without calling fire() on what is already playing.
function restoreAfterReload(now) {
	var pending = findPendingScene();
	var playing = bestMapped(slotVotes());
	S.bar = barBeats();
	if (pending) {
		if (playing && playing !== pending) softAdopt(playing, Math.floor(now / S.bar + 1e-6) * S.bar);
		S.commit = { scene: pending, target: ceilBar(now) };
		S.commitFlip = false;
		S.commitGrace = 0;
		S.dueB = null;
		setStatus("Launch pending after reload");
		return;
	}
	if (playing) {
		adopt(playing, Math.floor(now / S.bar + 1e-6) * S.bar, false);
		setStatus(now < 0.5 ? okStatus() : "Synced mid-play: relaunch for exact timing");
	}
}

// ---- lamps ----
function hex(c) { return ("00000" + c.toString(16)).slice(-6).toUpperCase(); }
function mostCommon(counts, fallback) {
	var best = fallback, bestCount = 0;
	for (var k in counts) {
		if (counts[k] > bestCount) { best = parseInt(k, 10); bestCount = counts[k]; }
	}
	return best;
}
function rgba(c) { return [((c >> 16) & 255) / 255, ((c >> 8) & 255) / 255, (c & 255) / 255, 1]; }
function textFor(c) { // black on light colours, white on dark ones
	var luma = 0.299 * ((c >> 16) & 255) + 0.587 * ((c >> 8) & 255) + 0.114 * (c & 255);
	return luma > 110 ? 0x000000 : 0xFFFFFF;
}
function sendColor(name, attr, c) {
	var key = name + attr;
	if (lastLamp[key] === c) return;
	lastLamp[key] = c;
	var v = rgba(c);
	outlet(5, name, attr, v[0], v[1], v[2], v[3]);
}
function applyPalette() {
	palette.song = SONG_COLOR ? parseInt(SONG_COLOR, 16) : mostCommon(tally.song, FALLBACK_COLORS.song);
	palette.jam = JAM_COLOR ? parseInt(JAM_COLOR, 16) : mostCommon(tally.jam, FALLBACK_COLORS.jam);
	post("ROUTER lamp colours: SONG #" + hex(palette.song) + ", JAM #" + hex(palette.jam) + "\n");
	var names = ["song", "jam"];
	for (var i = 0; i < 2; i++) { // colours while the button is physically held
		sendColor(names[i], "activebgoncolor", palette[names[i]]);
		sendColor(names[i], "activetextoncolor", textFor(palette[names[i]]));
	}
}
function otherMode(m) { return m === "song" ? "jam" : "song"; }
function requestedMode() {
	var want = "";
	if (S.commit) {
		var k = MAP[S.commit.scene].kind;
		want = S.commitFlip ? otherMode(k) : k;
	} else if (S.cur && S.flip) {
		want = otherMode(S.mode);
	}
	return want === S.mode ? "" : want;
}
// Off fill is about 0.24, and the off word is above #8A8A8A, so an unlit lamp still reads
// on the card. Lit colour and the 250ms blink are unchanged.
var LAMP_OFF = 0x3D3D3D, LAMP_OFF_TEXT = 0xC8C8C8;
function renderLamp(name, want) {
	var blinkOn = Math.floor(Date.now() / BLINK_MS) % 2 === 0;
	var lit = S.mode === name || (want === name && blinkOn);
	var c = palette[name];
	sendColor(name, "activebgcolor", lit ? c : LAMP_OFF);
	sendColor(name, "activetextcolor", lit ? textFor(c) : LAMP_OFF_TEXT);
}

// ---- display ----
function send(i, text) {
	if (lastOut[i] !== text) {
		lastOut[i] = text;
		outlet(i, "set", text);
	}
}
// Re-reads the tagged scenes, so a title rename shows straight away. A tag removed shows "--";
// a tag added is picked up by the rescan at Stop.
function refreshTitles() {
	if (S.ids !== sceneIds()) return;
	for (var i = 0; i < S.titles.length; i++) {
		var t = titleFrom(at("live_set scenes " + (S.titles[i].scene - 1)).getstring("name"));
		S.titles[i].title = t === null ? "" : t;
	}
}
// The title of the current section's song; after Stop, of the last section played; before
// anything has played, the first title in the set.
function currentTitle() {
	if (S.cur) S.titleSec = S.sec;
	var k = S.titleSec >= 0 && SECTIONS[S.titleSec] ? SECTIONS[S.titleSec].title : 0;
	return k >= 0 && S.titles[k] ? S.titles[k].title : "";
}
function render(now) {
	send(6, fitTitle(currentTitle() || "--"));
	if (lastScene !== S.cur) { lastScene = S.cur; outlet(7, "scene", S.cur); }
	send(0, S.cur ? SECTIONS[S.sec].name : "--");
	send(1, S.mode === "song" ? "SONG" : (S.mode === "jam" ? "LOOP" : "--"));
	var pending, bars = "--";
	if (S.commit) {
		pending = "LOCKED: " + sceneLabel(S.commit.scene);
		if (S.commitFlip) pending += ", then switch";
		bars = "launching";
	} else if (S.cur) {
		var d = destination();
		if (d) pending = sceneLabel(d) + (S.restart ? " (repeat)" : "");
		else pending = S.mode === "jam" ? "Loop JAM" : "END: holds";
		var B = nextBoundary(now);
		if (B !== null) bars = String(Math.max(1, Math.ceil((B - now) / S.bar - 1e-6)));
	} else {
		pending = "--";
	}
	send(2, pending);
	send(3, bars);
	send(4, statusLine());
	var want = requestedMode();
	renderLamp("song", want);
	renderLamp("jam", want);
}
function statusLine() {
	if (S.enabled) return S.status;
	// Device off stops new fires from schedule(); a launch already handed to Live still runs.
	if (S.commit) return "DEVICE OFF: launch already queued";
	return "DEVICE OFF: not launching";
}

// ---- messages from the patch ----
function init() {
	var enabledWas = S.enabled !== false;
	if (api) unbindObservers();
	S = freshState();
	S.enabled = enabledWas;
	lastOut = [];
	lastLamp = {};
	lastScene = -1;
	api = new LiveAPI(function () { }, "live_set");
	songApi = new LiveAPI(function () { }, "live_set");
	scan();
	if (S.armed) ensureQuantization();
	bindObservers();
	S.ready = true;
	S.scenesDirty = false;
	S.namesDirty = false;
	S.probeAt = 0;
	var now = first(songApi.get("current_song_time"));
	if (first(songApi.get("is_playing"))) {
		S.wasPlaying = true;
		restoreAfterReload(now);
		// Only probe later if restore found neither a pending launch nor a playing scene.
		if (!S.cur && !S.commit) S.probeAt = Date.now() + 300;
	}
	render(now);
}
function toggle() {
	if (!S.ready) return;
	var t = Date.now();
	if (t - S.lastPress < DEBOUNCE_MS) return;
	S.lastPress = t;
	if (S.commit) {
		var m = MAP[S.commit.scene];
		if (!canSwitch(m.kind, m.sec)) { switchRefused(m.kind); return; }
		S.commitFlip = !S.commitFlip;
		return;
	}
	if (!S.cur) { setStatus("Waiting: launch a scene first"); return; }
	if (!canSwitch(S.mode, S.sec)) { switchRefused(S.mode); return; }
	S.restart = false; // the most recent request wins
	S.flip = !S.flip;
}
// Direct mode request from the SONG and JAM lamps. Unlike toggle, repeat presses change nothing.
function request(m) {
	if (!S.ready) return;
	if (S.commit) {
		var k = MAP[S.commit.scene];
		if (m !== k.kind && !canSwitch(k.kind, k.sec)) { switchRefused(k.kind); return; }
		S.commitFlip = m !== k.kind;
		return;
	}
	if (!S.cur) { setStatus("Waiting: launch a scene first"); return; }
	if (m !== S.mode && !canSwitch(S.mode, S.sec)) { switchRefused(S.mode); return; }
	S.restart = false; // the most recent request wins
	S.flip = m !== S.mode;
}
function reqsong() { request("song"); }
function reqjam() { request("jam"); }
function cancel() {
	if (!S.ready) return;
	S.flip = false;
	S.commitFlip = false;
	S.nextReq = false;
	S.restart = false;
	if (S.commit) setStatus("Too late to cancel: already fired");
}
function next() {
	if (S.ready) S.nextReq = true;
}
// RESTART (the message is still "prev"): request this section again at its end, through
// destination() and schedule() like SONG and JAM. A second press cancels it.
function prev() {
	if (!S.ready) return;
	var t = Date.now();
	if (t - S.lastRestartPress < DEBOUNCE_MS) return;
	S.lastRestartPress = t;
	if (S.commit) { setStatus("Too late: launch already locked"); return; }
	if (!S.cur) { setStatus("Waiting: launch a scene first"); return; }
	S.restart = !S.restart;
	if (S.restart) S.flip = false; // the most recent request wins
}
function rescan() {
	if (!S.ready) return;
	if (first(songApi.get("is_playing"))) { setStatus("Stop transport to RESCAN"); return; }
	unbindObservers();
	resetToWaiting("");
	scan();
	if (S.armed) ensureQuantization();
	bindObservers();
	S.scenesDirty = false;
	S.namesDirty = false;
	S.renamed = false;
}
function enabled(v) { S.enabled = !!v; }
function notifydeleted() {
	S.ready = false;
	unbindObservers();
}
S = freshState();
