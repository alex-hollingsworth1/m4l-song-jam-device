// Runs song_jam_router.js against a simulated Live: bar-quantised launches, is_triggered
// notifications, transport. This tests the router's logic only, not Ableton's behaviour.
const fs = require('fs'), vm = require('vm'), path = require('path'), assert = require('assert');
const SRC = fs.readFileSync(path.join(__dirname, '../device/song_jam_router.js'), 'utf8');
const NAMES = { 3:'INTRO-JAM-1',5:'INTRO-JAM',6:'INTRO',8:'VERSE-1-JAM',10:'VERSE 1',12:'CHORUS-1-JAM',14:'CHORUS 1',16:'VERSE-INTERLUDE-JAM',17:'VERSE INTERLUDE',19:'VERSE-2-JAM',20:'VERSE 2',22:'CHORUS-2-JAM',23:'CHORUS 2',25:'BREAKDOWN-JAM',26:'BREAKDOWN',28:'CHORUS-3-JAM',29:'CHORUS-3-JAM-DRUM-AND-BASS',30:'CHORUS 3',32:'OUTRO-1-JAM',33:'OUTRO 1',35:'OUTRO-2-JAM',36:'OUTRO 2',7:'_VERSE-1-VOX-SAMPLES' };
const MAPPED = [3,5,6,8,10,12,14,16,17,19,20,22,23,25,26,28,29,30,32,33,35,36];

function makeLive(opts = {}) {
  const L = { time: 0, playing: 0, tempo: 120, quant: 4, num: 4, den: 4, ms: 1000, nTracks: 3,
    log: [], slots: {}, trig: {}, pend: null, obs: [], order: [], fires: 0, warnings: [], out: [] };
  const lens = opts.lens || {};
  for (let i = 0; i < 40; i++) { L.order.push(1000 + i); }
  if (opts.removeFirst) L.order.splice(0, opts.removeFirst);
  L.names = Object.assign({}, NAMES, opts.names || {});
  const clipAt = s => (MAPPED.includes(s) || s === 7) ? { length: lens[s] || 32, looping: 1, lq: (opts.badQuant === s) ? 1 : 0 } : null;
  // playing_slot_index / fired_slot_index mirror Live: first clip is 0, -1 = none, -2 = stop.
  L.playingSlot = [-1, -1, -1];
  L.firedSlot = [-1, -1, -1];
  L.sceneColor = n => ([3,5,8,12,16,19,22,25,28,29,32,35].includes(n) ? 0xE040C0 : 0x12AB34);
  L.lamp = { song: {}, jam: {} };
  const sceneNumAt = i => L.order[i] - 999;
  const clearTrig = n => { if (L.trig[n]) { L.trig[n] = 0; notify(n, 0); } };
  const armFired = n => { L.firedSlot = L.firedSlot.map(() => n - 1); };
  const clearFired = () => { L.firedSlot = L.firedSlot.map(() => -1); };
  const launch = n => {
    L.log.push([n, L.time]); L.playingSlot = L.playingSlot.map(() => n - 1);
    clearFired();
    if (L.trig[n]) { L.trig[n] = 0; notify(n, 0); }
    L.pend = null;
  };
  const notify = (n, v) => L.obs.filter(o => o.scene === n && o.property === 'is_triggered').forEach(o => o.cb(['is_triggered', v]));
  L.fireScene = (n, byUser) => {
    L.fires++;
    if (!byUser) L.routerFires = (L.routerFires || 0) + 1;
    if (L.pend && L.pend !== n && L.trig[L.pend]) { clearTrig(L.pend); clearFired(); }
    if (!L.playing) { L.playing = 1; L.time = 0; if (!opts.noTrigWhenStopped) { L.trig[n] = 1; notify(n, 1); armFired(n); } launch(n); return; }
    if (L.quant === 0) { L.log.push([n, L.time, 'IMMEDIATE']); L.playingSlot = L.playingSlot.map(() => n - 1); clearFired(); return; }
    // Quantised fire, including relaunch of the scene already playing: clips keep playing
    // and the scene/slots stay triggered until the next bar line.
    L.pend = n; L.pendAt = Math.ceil(L.time / 4 - 1e-9) * 4; L.trig[n] = 1; notify(n, 1); armFired(n);
  };
  // Cancel a blinking launch without starting it (Live dropped the fire; nothing is playing it).
  L.cancelPend = () => {
    if (!L.pend) return;
    const n = L.pend;
    L.pend = null;
    clearFired();
    clearTrig(n);
  };
  // Clear the blink / fired slots without updating playing_slot_index (Live ordering race).
  L.clearBlink = (n) => {
    if (L.pend === n) L.pend = null;
    clearFired();
    clearTrig(n);
  };
  L.settleCancel = () => {
    // COMMIT_GRACE_TICKS is 4 in song_jam_router.js
    for (let i = 0; i < 4; i++) ctx.tick();
  };
  L.adv = (beats, tick) => {
    const end = L.time + beats, step = L.tempo / 60 * 0.05;
    while (L.time < end - 1e-9) {
      L.ms += 50;
      if (L.playing) { L.time = Math.min(end, L.time + step);
        if (L.pend && L.time >= L.pendAt - 1e-9) { const n = L.pend, t = L.pendAt, keep = L.time; L.time = t + 0.001; launch(n); L.time = keep; L.log[L.log.length - 1][1] = t; } }
      if (tick !== false) ctx.tick();
    }
  };
  // Stop All Clips: clears playing and triggered slots (Live's Track.stop_all_clips).
  L.stopAll = () => {
    L.playingSlot = [-1, -1, -1];
    clearFired();
    if (L.pend) { const n = L.pend; L.pend = null; clearTrig(n); }
  };
  L.stop = () => {
    L.playing = 0; L.pend = null; L.playingSlot = [-1, -1, -1]; clearFired();
    Object.keys(L.trig).forEach(k => { if (L.trig[k]) clearTrig(+k); });
    ctx.tick();
  };
  L.insertScene = () => { L.order.splice(2, 0, 9999); L.obs.filter(o => o.property === 'scenes').forEach(o => o.cb(['scenes'])); };

  class LiveAPI {
    constructor(cb, p) { this.cb = cb; this.goto(p); this._prop = ''; }
    goto(p) { this.path = p; const m = /^live_set scenes (\d+)/.exec(p); this.scene = m ? +m[1] + 1 : 0; }
    set property(v) {
      this._prop = v; this.propertyName = v;
      if (v) {
        L.obs.push(this);
        // LiveAPI reports the current value when a property is first observed.
        if (v === 'is_triggered' && this.scene) this.cb(['is_triggered', L.trig[this.scene] || 0]);
      } else { L.obs = L.obs.filter(o => o !== this); }
    }
    get property() { return this._prop; }
    getcount(c) { return c === 'scenes' ? L.order.length : L.nTracks; }
    get(n) {
      const p = this.path;
      if (p === 'live_set') return [{ is_playing: L.playing, current_song_time: L.time, tempo: L.tempo, signature_numerator: L.num,
        signature_denominator: L.den, clip_trigger_quantization: L.quant }[n] ?? (n === 'scenes' ? L.order.flatMap(i => ['id', i]) : 0)].flat();
      let m;
      if ((m = /^live_set scenes (\d+)$/.exec(p))) {
        if (n === 'is_triggered') return [L.trig[+m[1] + 1] || 0];
        if (n === 'color') return [L.sceneColor(sceneNumAt(+m[1]))];
        return [-1];
      }
      if ((m = /^live_set tracks (\d+)$/.exec(p))) {
        if (n === 'fired_slot_index') return [L.firedSlot[+m[1]]];
        if (n === 'playing_slot_index') return [L.playingSlot[+m[1]]];
        throw new Error('get ' + p + ' ' + n);
      }
      if ((m = /^live_set tracks \d+ clip_slots (\d+)$/.exec(p))) return [clipAt(sceneNumAt(+m[1])) ? 1 : 0];
      if ((m = /^live_set tracks \d+ clip_slots (\d+) clip$/.exec(p))) { const c = clipAt(sceneNumAt(+m[1]));
        return [{ color: 0xFF8000, length: c.length, looping: c.looping, launch_quantization: c.lq, launch_mode: 0, legato: 0, is_audio_clip: 0, warping: 1 }[n]]; }
      throw new Error('get ' + p + ' ' + n);
    }
    getstring() { const m = /^live_set scenes (\d+)$/.exec(this.path); const nm = L.names[sceneNumAt(+m[1])] || ''; return nm.includes(' ') ? '"' + nm + '"' : nm; }
    set(n, v) { if (n === 'clip_trigger_quantization') L.quant = v; }
    call(f) { if (f === 'fire') L.fireScene(this.scene); }
  }
  const ctx = vm.createContext({ LiveAPI, Math, String, parseInt, setoutletassist() {},
    post: s => { if (s.includes('WARN')) L.warnings.push(s); },
    outlet: (i, a, b, ...rest) => { if (i === 5) L.lamp[a][b] = rest.map(v => Math.round(v * 255)).join(','); else L.out[i] = b; },
    Date: { now: () => L.ms } });
  vm.runInContext(SRC, ctx);
  ctx.init();
  L.ctx = ctx;
  return L;
}
const seq = L => L.log.map(e => e[0]);
const test = (name, fn) => { try { fn(); console.log('ok   ' + name); } catch (e) { console.log('FAIL ' + name + '\n     ' + e.message); process.exitCode = 1; } };
const start = (L, n) => { L.fireScene(n, true); L.ctx.tick(); };

test('SONG auto-advances through green scenes on boundaries, skipping pink and yellow', () => {
  const L = makeLive({ lens: { 6: 16, 10: 32 } }); start(L, 6);
  L.adv(16 + 32 + 32 * 8 + 10);
  assert.deepStrictEqual(seq(L), [6,10,14,17,20,23,26,30,33,36]);
  assert.deepStrictEqual(L.log.slice(0, 3).map(e => e[1]), [0, 16, 48]);
  assert.strictEqual(L.routerFires, 9);
});
test('Outro 2 holds at END with no further launches', () => {
  const L = makeLive(); start(L, 36); L.adv(200);
  assert.deepStrictEqual(seq(L), [36]); assert.strictEqual(L.out[2], 'END: holds');
});
test('CHORUS 1 > JAM > VERSE INTERLUDE, with different green and pink lengths', () => {
  const L = makeLive({ lens: { 14: 32, 12: 16 } }); start(L, 14);
  L.adv(10); L.ctx.toggle(); L.adv(22 + 16 * 3 + 5);
  assert.deepStrictEqual(seq(L), [14, 12]);
  assert.strictEqual(L.log[1][1], 32);
  assert.strictEqual(L.routerFires, 1, 'JAM must loop without re-firing');
  L.ctx.toggle(); L.adv(16);
  assert.deepStrictEqual(seq(L), [14, 12, 17]);
  assert.strictEqual(L.log[2][1], 32 + 16 * 4);
  L.adv(40); assert.deepStrictEqual(seq(L), [14, 12, 17, 20]);
});
test('Request halfway through waits for the full section, not the next bar', () => {
  const L = makeLive({ lens: { 14: 32 } }); start(L, 14); L.adv(16); L.ctx.toggle(); L.adv(8);
  assert.deepStrictEqual(seq(L), [14]); assert.strictEqual(L.out[3], '2');
});
test('Second press and CANCEL both remove the request', () => {
  let L = makeLive({ lens: { 14: 32 } }); start(L, 14); L.adv(4); L.ctx.toggle(); L.adv(1); L.ctx.toggle(); L.adv(28);
  assert.deepStrictEqual(seq(L), [14, 17]);
  L = makeLive({ lens: { 14: 32 } }); start(L, 14); L.adv(4); L.ctx.toggle(); L.adv(1); L.ctx.cancel(); L.adv(28);
  assert.deepStrictEqual(seq(L), [14, 17]);
});
test('Double message within debounce counts as one press', () => {
  const L = makeLive({ lens: { 14: 32 } }); start(L, 14); L.adv(1); L.ctx.toggle(); L.ctx.toggle(); L.adv(32);
  assert.deepStrictEqual(seq(L), [14, 12]);
});
test('Press after commit applies to the incoming section, without a second launch', () => {
  const L = makeLive({ lens: { 14: 32, 17: 32 } }); start(L, 14); L.adv(31.5);
  assert.strictEqual(L.routerFires, 1); L.ctx.toggle(); L.adv(1);
  assert.deepStrictEqual(seq(L), [14, 17]); assert.strictEqual(L.routerFires, 1);
  L.adv(32); assert.deepStrictEqual(seq(L), [14, 17, 16]);
});
test('Press inside the safety margin of a JAM boundary waits one more cycle', () => {
  const L = makeLive({ lens: { 12: 16 } }); start(L, 12); L.adv(15.9, true); L.ctx.toggle(); L.adv(1);
  assert.deepStrictEqual(seq(L), [12]); L.adv(15.5);
  assert.deepStrictEqual(seq(L), [12, 17]); assert.strictEqual(L.log[1][1], 32);
});
test('Press in the lead window but outside margin still catches the JAM boundary', () => {
  const L = makeLive({ lens: { 12: 16 } }); start(L, 12); L.adv(15.5); L.ctx.toggle(); L.adv(1);
  assert.deepStrictEqual(seq(L), [12, 17]); assert.strictEqual(L.log[1][1], 16);
});
test('Stalled main thread: launches one bar late, once, and counts from the real launch', () => {
  const L = makeLive({ lens: { 14: 32, 17: 32 } }); start(L, 14); L.adv(30.5);
  L.adv(2, false); L.adv(4);
  assert.deepStrictEqual(seq(L), [14, 17]); assert.strictEqual(L.log[1][1], 36); assert.strictEqual(L.routerFires, 1);
  L.adv(32); assert.strictEqual(L.log[2][1], 68);
});
test('Manual launch of a mapped scene is followed; mode and counting update', () => {
  const L = makeLive({ lens: { 6: 32, 23: 16 } }); start(L, 6); L.adv(5); L.fireScene(23, true); L.adv(4);
  assert.deepStrictEqual(seq(L), [6, 23]); assert.strictEqual(L.out[0], 'CHORUS 2');
  L.adv(16); assert.deepStrictEqual(seq(L), [6, 23, 26]); assert.strictEqual(L.log[2][1], 24);
});
test('Manual launch replaces a committed router launch', () => {
  const L = makeLive({ lens: { 14: 32 } }); start(L, 14); L.adv(31.5); L.fireScene(5, true); L.adv(1);
  assert.deepStrictEqual(seq(L), [14, 5]); assert.strictEqual(L.out[0], 'INTRO'); assert.strictEqual(L.out[1], 'LOOP');
});
test('Yellow scene launch is ignored and the song clock continues', () => {
  const L = makeLive({ lens: { 6: 32 } }); start(L, 6); L.adv(4); L.fireScene(7, true); L.adv(5);
  assert.strictEqual(L.out[0], 'INTRO'); L.adv(25); assert.deepStrictEqual(seq(L), [6, 7, 10]); assert.strictEqual(L.log[2][1], 32);
});
test('Stop clears everything and nothing fires until a new launch', () => {
  const L = makeLive({ lens: { 14: 32 } }); start(L, 14); L.adv(4); L.ctx.toggle(); L.stop();
  assert.strictEqual(L.out[0], '--'); L.playing = 1; L.adv(100);
  assert.deepStrictEqual(seq(L), [14]); assert.strictEqual(L.routerFires, undefined);
});
test('Scene launched from stopped transport without a notification is found by the probe', () => {
  const L = makeLive({ lens: { 6: 16 }, noTrigWhenStopped: true }); L.fireScene(6, true); L.adv(2);
  assert.strictEqual(L.out[0], 'INTRO'); L.adv(15); assert.deepStrictEqual(seq(L), [6, 10]); assert.strictEqual(L.log[1][1], 16);
});
test('Stop All Clips does not bring the band back at the boundary', () => {
  const L = makeLive({ lens: { 14: 32 } }); start(L, 14); L.adv(4); L.stopAll(); L.adv(40);
  assert.deepStrictEqual(seq(L), [14]); assert.strictEqual(L.out[0], '--');
});
test('Inserting a scene disarms the router', () => {
  const L = makeLive({ lens: { 14: 32 } }); start(L, 14); L.adv(4); L.insertScene(); L.adv(40);
  assert.deepStrictEqual(seq(L), [14]); assert.ok(L.out[4].startsWith('SCENES CHANGED'));
});
test('NEXT launches at the next bar, once; repeated presses do not double-advance', () => {
  const L = makeLive({ lens: { 6: 32 } }); start(L, 6); L.adv(5.2); L.ctx.next(); L.adv(0.2); L.ctx.next(); L.adv(3);
  assert.deepStrictEqual(seq(L), [6, 10]); assert.strictEqual(L.log[1][1], 8);
});
test('Global Quantization None is reset before firing, never launching immediately', () => {
  const L = makeLive({ lens: { 6: 16 } }); start(L, 6); L.quant = 0; L.adv(16);
  assert.strictEqual(L.quant, 4); assert.deepStrictEqual(seq(L), [6, 10]); assert.strictEqual(L.log[1][1], 16);
});
test('Arrangement loop jump keeps bars remaining', () => {
  const L = makeLive({ lens: { 14: 32 } }); start(L, 14); L.adv(16); L.time -= 8; L.adv(16);
  assert.deepStrictEqual(seq(L), [14, 17]); assert.strictEqual(L.log[1][1], 24);
});
test('JAM 35 refuses SONG because the table says END', () => {
  const L = makeLive(); start(L, 35); L.adv(1); L.ctx.toggle(); L.adv(100);
  assert.deepStrictEqual(seq(L), [35]); assert.ok(L.out[4].includes('END'));
});
test('Device off: no launches; requests held for when it returns', () => {
  const L = makeLive({ lens: { 6: 8 } }); start(L, 6); L.ctx.enabled(0); L.adv(20);
  assert.deepStrictEqual(seq(L), [6]); L.ctx.enabled(1); L.adv(8); assert.deepStrictEqual(seq(L), [6, 10]); assert.strictEqual(L.log[1][1], 24);
});
test('Scan warns about a clip whose launch quantization is not Global', () => {
  const L = makeLive({ badQuant: 14 });
  assert.ok(L.warnings.some(w => w.includes('launch quantization')));
});
test('Re-init after a device save does not fire anything', () => {
  const L = makeLive({ lens: { 14: 32 } }); start(L, 14); L.adv(4); L.ctx.init(); L.adv(2);
  assert.deepStrictEqual(seq(L), [14]);
});
test('Reload after a queued launch restores the pending scene and does not relaunch the playing one', () => {
  const L = makeLive({ lens: { 14: 32, 17: 32 } }); start(L, 14); L.adv(31.5);
  assert.strictEqual(L.routerFires, 1);
  assert.strictEqual(L.pend, 17);
  assert.strictEqual(L.trig[17], 1);
  assert.ok(L.ctx.S.commit && L.ctx.S.commit.scene === 17);
  const firesBefore = L.routerFires;
  L.ctx.init();
  assert.ok(L.ctx.S.commit && L.ctx.S.commit.scene === 17, 'pending launch restored after reload');
  assert.strictEqual(L.ctx.S.cur, 14, 'still remembers the playing scene');
  assert.strictEqual(L.routerFires, firesBefore, 'must not fire the playing scene again');
  L.adv(1);
  assert.deepStrictEqual(seq(L), [14, 17]);
  assert.strictEqual(L.routerFires, firesBefore, 'Live finishes the original fire; router does not re-fire');
  assert.strictEqual(L.out[0], 'VERSE INTERLUDE');
});
test('A blinking scene that stops blinking with nothing playing is not adopted', () => {
  // Mid-section manual queue: cancel must not adopt. Avoid the lead window so schedule
  // does not immediately fire the same destination again on the next tick.
  const L = makeLive({ lens: { 14: 32, 17: 32 } }); start(L, 14); L.adv(8);
  L.fireScene(17, true);
  assert.ok(L.ctx.S.commit && L.ctx.S.commit.scene === 17);
  assert.strictEqual(L.playingSlot[0], 13, 'still playing CHORUS 1');
  L.cancelPend();
  assert.ok(L.ctx.S.commit, 'commit held briefly while grace ticks run');
  L.settleCancel();
  assert.strictEqual(L.ctx.S.commit, null, 'blink cleared without playing drops the commit after grace');
  assert.strictEqual(L.ctx.S.cur, 14, 'current section kept while its clips still play');
  assert.ok(/cancelled/i.test(L.ctx.S.status));
  assert.deepStrictEqual(seq(L), [14], 'cancelled launch must not appear as a launch');
  assert.strictEqual(L.out[0], 'CHORUS 1');
});
test('Stop All Clips while a launch is queued clears the pending launch', () => {
  const L = makeLive({ lens: { 14: 32, 17: 32 } }); start(L, 14); L.adv(31.5);
  assert.ok(L.ctx.S.commit && L.ctx.S.commit.scene === 17);
  L.stopAll();
  L.settleCancel();
  assert.strictEqual(L.ctx.S.commit, null);
  assert.strictEqual(L.out[0], '--');
  assert.ok(/stopped|cancelled/i.test(L.out[4]));
  L.adv(10);
  assert.deepStrictEqual(seq(L), [14], 'queued scene must not launch after Stop All Clips');
  assert.strictEqual(L.routerFires, 1);
});
test('Launching a mapped scene from silence with the transport running keeps the commit', () => {
  const L = makeLive({ lens: { 14: 32, 17: 32 } });
  L.playing = 1; L.time = 1; L.playingSlot = [-1, -1, -1];
  L.ctx.tick();
  L.fireScene(14, true);
  assert.ok(L.ctx.S.commit && L.ctx.S.commit.scene === 14);
  assert.strictEqual(L.playingSlot[0], -1, 'still silence while queued');
  L.ctx.tick(); L.ctx.tick();
  assert.ok(L.ctx.S.commit && L.ctx.S.commit.scene === 14, 'silence alone must not drop the commit');
  L.adv(4);
  assert.deepStrictEqual(seq(L), [14]);
  assert.strictEqual(L.out[0], 'CHORUS 1');
  assert.strictEqual(L.ctx.S.commit, null);
});
test('Blink clearing before playing_slot_index updates does not cancel the launch', () => {
  const L = makeLive({ lens: { 14: 32, 17: 32 } }); start(L, 14); L.adv(8);
  L.fireScene(17, true);
  assert.ok(L.ctx.S.commit && L.ctx.S.commit.scene === 17);
  // Live sometimes clears the blink a tick before playing_slot_index catches up.
  L.clearBlink(17);
  assert.strictEqual(L.playingSlot[0], 13, 'playing_slot still on the old scene');
  L.ctx.tick(); L.ctx.tick();
  assert.ok(L.ctx.S.commit && L.ctx.S.commit.scene === 17, 'grace keeps the commit');
  L.playingSlot = [16, 16, 16];
  L.ctx.tick();
  assert.strictEqual(L.ctx.S.commit, null);
  assert.strictEqual(L.ctx.S.cur, 17);
  assert.strictEqual(L.out[0], 'VERSE INTERLUDE');
  assert.deepStrictEqual(seq(L), [14], 'no second fire; Live already had the launch');
});
test('Mid-bar manual relaunch of the playing scene adopts at the next bar line', () => {
  const L = makeLive({ lens: { 14: 32, 17: 32 } }); start(L, 14);
  assert.strictEqual(L.ctx.S.start, 0);
  L.adv(5.1);
  L.fireScene(14, true);
  assert.ok(L.ctx.S.commit && L.ctx.S.commit.scene === 14);
  assert.strictEqual(L.trig[14], 1);
  assert.strictEqual(L.firedSlot[0], 13, 'still fired while already playing');
  assert.strictEqual(L.playingSlot[0], 13);
  L.ctx.tick(); L.adv(0.4);
  assert.ok(L.ctx.S.commit, 'must not adopt while the relaunch is still blinking');
  assert.strictEqual(L.ctx.S.start, 0, 'start must not jump to the current bar early');
  L.adv(3);
  assert.deepStrictEqual(seq(L), [14, 14]);
  assert.strictEqual(L.log[1][1], 8, 'Live relaunches on the next bar line');
  assert.strictEqual(L.ctx.S.start, 8, 'section clock restarts at that bar line');
  assert.strictEqual(L.ctx.S.commit, null);
  L.adv(32);
  assert.deepStrictEqual(seq(L), [14, 14, 17]);
  assert.strictEqual(L.log[2][1], 40, 'later auto-launch stays on the corrected grid');
});
test('Device off while a launch is queued shows an honest status', () => {
  const L = makeLive({ lens: { 14: 32, 17: 32 } }); start(L, 14); L.adv(31.5);
  L.ctx.enabled(0); L.ctx.tick();
  assert.strictEqual(L.out[4], 'DEVICE OFF: launch already queued');
  assert.ok(L.ctx.S.commit && L.ctx.S.commit.scene === 17);
});
const GREEN = '18,171,52,255', PINK = '224,64,192,255', DARK = '61,61,61,255', OFF_TEXT = '200,200,200,255';
test('Lamps use the scene colours, not clip colours', () => {
  const L = makeLive({ lens: { 14: 32 } }); start(L, 14); L.adv(1);
  assert.strictEqual(L.lamp.song.activebgcolor, GREEN);
  assert.strictEqual(L.lamp.jam.activebgcolor, DARK);
  assert.strictEqual(L.lamp.jam.activetextcolor, OFF_TEXT);
  assert.strictEqual(L.lamp.jam.activebgoncolor, PINK);
});
test('Clicked JAM blinks while pending, then is solid and SONG goes dark', () => {
  const L = makeLive({ lens: { 14: 32, 12: 16 } }); start(L, 14); L.adv(1); L.ctx.reqjam(); L.ctx.tick();
  assert.strictEqual(L.out[2], 'CHORUS 1 JAM');
  assert.strictEqual(L.out[0], 'CHORUS 1');
  const seen = new Set(); for (let i = 0; i < 20; i++) { L.adv(0.1); seen.add(L.lamp.jam.activebgcolor); assert.strictEqual(L.lamp.song.activebgcolor, GREEN); }
  assert.strictEqual(L.out[2], 'CHORUS 1 JAM');
  assert.deepStrictEqual([...seen].sort(), [DARK, PINK].sort());
  L.adv(32); assert.strictEqual(L.lamp.jam.activebgcolor, PINK); assert.strictEqual(L.lamp.song.activebgcolor, DARK);
  assert.deepStrictEqual(seq(L), [14, 12]);
});
test('SONG / JAM lamps are direct: repeat JAM keeps the request, SONG withdraws it', () => {
  let L = makeLive({ lens: { 14: 32 } }); start(L, 14); L.adv(1); L.ctx.reqjam(); L.adv(1); L.ctx.reqjam(); L.adv(32);
  assert.deepStrictEqual(seq(L), [14, 12]);
  L = makeLive({ lens: { 14: 32 } }); start(L, 14); L.adv(1); L.ctx.reqjam(); L.adv(1); L.ctx.reqsong(); L.adv(32);
  assert.deepStrictEqual(seq(L), [14, 17]);
});
test('Lamp requests after commit apply to the incoming section and refuse END', () => {
  let L = makeLive({ lens: { 14: 32, 17: 32 } }); start(L, 14); L.adv(31.5); L.ctx.reqjam(); L.adv(33);
  assert.deepStrictEqual(seq(L), [14, 17, 16]);
  L = makeLive(); start(L, 35); L.adv(1); L.ctx.reqsong(); L.adv(100);
  assert.deepStrictEqual(seq(L), [35]); assert.ok(L.out[4].includes('END'));
});
test('RESTART waits for the end of the section, then plays it again with its full count', () => {
  const L = makeLive({ lens: { 14: 32 } }); start(L, 14); L.adv(5.2); L.ctx.prev(); L.adv(1);
  assert.deepStrictEqual(seq(L), [14], 'no launch at the next bar'); assert.strictEqual(L.out[2], 'CHORUS 1 (repeat)');
  L.adv(26); assert.deepStrictEqual(seq(L), [14, 14]); assert.strictEqual(L.log[1][1], 32);
  L.adv(30); assert.deepStrictEqual(seq(L), [14, 14], 'used up: no second repeat');
  L.adv(3); assert.deepStrictEqual(seq(L), [14, 14, 17]); assert.strictEqual(L.log[2][1], 64);
});
test('RESTART: a second press cancels it, and a double-sent press counts once', () => {
  let L = makeLive({ lens: { 14: 32 } }); start(L, 14); L.adv(1); L.ctx.prev(); L.adv(1); L.ctx.prev(); L.adv(31);
  assert.deepStrictEqual(seq(L), [14, 17]);
  L = makeLive({ lens: { 14: 32 } }); start(L, 14); L.adv(1); L.ctx.prev(); L.ctx.prev(); L.adv(31);
  assert.deepStrictEqual(seq(L), [14, 14]);
});
test('RESTART and SONG / JAM: the most recent press wins', () => {
  let L = makeLive({ lens: { 14: 32 } }); start(L, 14); L.adv(1); L.ctx.prev(); L.adv(1); L.ctx.reqjam(); L.adv(31);
  assert.deepStrictEqual(seq(L), [14, 12]);
  L = makeLive({ lens: { 14: 32 } }); start(L, 14); L.adv(1); L.ctx.reqjam(); L.adv(1); L.ctx.prev(); L.adv(31);
  assert.deepStrictEqual(seq(L), [14, 14]); assert.strictEqual(L.out[1], 'SONG');
});
test('RESTART in a JAM relaunches it at the loop end, clears a SONG request, then keeps looping', () => {
  const L = makeLive({ lens: { 12: 16 } }); start(L, 12); L.adv(1); L.ctx.reqsong(); L.adv(1); L.ctx.prev(); L.adv(15);
  assert.deepStrictEqual(seq(L), [12, 12]); assert.strictEqual(L.log[1][1], 16); assert.strictEqual(L.out[1], 'LOOP');
  L.adv(40); assert.deepStrictEqual(seq(L), [12, 12]); assert.strictEqual(L.routerFires, 1);
});
test('RESTART works on Intro and Intro JAM', () => {
  for (const scene of [6, 5]) {
    const L = makeLive({ lens: { 6: 16, 5: 16 } }); start(L, scene); L.adv(1); L.ctx.prev(); L.adv(16);
    assert.deepStrictEqual(seq(L), [scene, scene]);
  }
});
test('RESTART does nothing while the device is off', () => {
  const L = makeLive({ lens: { 14: 32 } }); start(L, 14); L.ctx.enabled(0); L.adv(1); L.ctx.prev(); L.adv(40);
  assert.deepStrictEqual(seq(L), [14]);
});
test('CANCEL and Stop both clear a waiting RESTART', () => {
  let L = makeLive({ lens: { 14: 32 } }); start(L, 14); L.adv(1); L.ctx.prev(); L.ctx.cancel(); L.adv(32);
  assert.deepStrictEqual(seq(L), [14, 17]);
  L = makeLive({ lens: { 14: 32 } }); start(L, 14); L.adv(1); L.ctx.prev(); L.stop(); L.playing = 1; L.adv(4);
  assert.deepStrictEqual(seq(L), [14]);
});
test('RESTART after a launch is locked is refused with a message, not silently lost', () => {
  const L = makeLive({ lens: { 14: 32, 17: 32 } }); start(L, 14); L.adv(31.5); L.ctx.prev();
  assert.strictEqual(L.ctx.S.status, 'Too late: launch already locked'); L.adv(33);
  assert.deepStrictEqual(seq(L), [14, 17, 20]); assert.strictEqual(L.routerFires, 2);
});
test('Moved scenes are found by name: your 2-scene shift launches the right scenes', () => {
  const L = makeLive({ lens: { 6: 16, 10: 32, 14: 32, 12: 16 }, removeFirst: 2 }); assert.strictEqual(L.ctx.S.armed, true);
  start(L, 4); L.adv(1); assert.strictEqual(L.out[0], 'INTRO'); L.adv(15);
  assert.deepStrictEqual(seq(L), [4, 8]); L.adv(32);
  assert.deepStrictEqual(seq(L), [4, 8, 12]); L.adv(1); L.ctx.toggle(); L.adv(31);
  assert.deepStrictEqual(seq(L), [4, 8, 12, 10]);
});
test('Scene names match despite case and spaces', () => {
  const L = makeLive({ names: { 14: ' chorus 1 ' } }); assert.strictEqual(L.ctx.S.armed, true); start(L, 14); L.adv(1);
  assert.strictEqual(L.out[0], 'CHORUS 1');
});
test('A number joined to the name matches its JAM: TRANSITION1 with TRANSITION-1-JAM', () => {
  const L = makeLive({ names: { 16: 'TRANSITION-1-JAM', 17: 'TRANSITION1' } }); assert.strictEqual(L.ctx.S.armed, true);
  const sec = L.ctx.SECTIONS.find(s => s.song === 17); assert.strictEqual(sec.jam, 16);
});
test('A missing song scene name disarms and names the scene; nothing launches', () => {
  const L = makeLive({ names: { 14: 'CHORUS ONE' } }); assert.strictEqual(L.ctx.S.armed, false);
  L.ctx.tick(); assert.strictEqual(L.out[4], 'SCENE NOT FOUND: CHORUS 1');
  start(L, 6); L.adv(100); assert.deepStrictEqual(seq(L), [6]);
});
test('A repeated SONG name is its own section, in scene order, with its nearest JAM', () => {
  const L = makeLive({ names: { 16: 'CHORUS 1 JAM', 17: 'CHORUS 1' } }); assert.strictEqual(L.ctx.S.armed, true);
  assert.strictEqual(L.ctx.MAP[12].sec, L.ctx.MAP[14].sec); assert.strictEqual(L.ctx.MAP[16].sec, L.ctx.MAP[17].sec);
  start(L, 14); L.adv(64); assert.deepStrictEqual(seq(L), [14, 17, 20]);
  const M = makeLive({ names: { 16: 'CHORUS 1 JAM', 17: 'CHORUS 1' } }); start(M, 17); M.adv(1); M.ctx.toggle(); M.adv(31);
  assert.deepStrictEqual(seq(M), [17, 16]);
});
test('A JAM exactly between two same-named SONG scenes belongs to the one below', () => {
  const L = makeLive({ names: { 12: 'VERSE-1-JAM', 14: 'VERSE 1' } }); assert.strictEqual(L.ctx.S.armed, true);
  assert.strictEqual(L.ctx.MAP[12].sec, L.ctx.MAP[14].sec); assert.strictEqual(L.ctx.MAP[8].sec, L.ctx.MAP[10].sec);
});
test('A repeated JAM name in one section becomes an alternative JAM; repeated ignored scenes are fine', () => {
  const L = makeLive({ names: { 3: 'INTRO JAM', 1: '_FX', 2: '_FX' } }); assert.strictEqual(L.ctx.S.armed, true);
  assert.strictEqual(L.ctx.MAP[3].sec, L.ctx.MAP[6].sec); assert.strictEqual(L.ctx.MAP[5].sec, L.ctx.MAP[6].sec);
});
test('A JAM with no SONG scene disarms and names it', () => {
  const L = makeLive({ names: { 36: 'OUTRO TWO' } }); assert.strictEqual(L.ctx.S.armed, false);
  L.ctx.tick(); assert.strictEqual(L.out[4], 'SCENE NOT FOUND: OUTRO 2');
});
test('Brackets and other punctuation are ignored when matching a JAM to its section', () => {
  const L = makeLive({ names: { 3: '', 6: 'INTRO(BUILD)', 5: 'INTRO (BUILD) JAM' } }); assert.strictEqual(L.ctx.S.armed, true);
  assert.strictEqual(L.ctx.SECTIONS[0].name, 'INTRO(BUILD)'); assert.strictEqual(L.ctx.SECTIONS[0].jam, 5);
  start(L, 6); L.adv(1); assert.strictEqual(L.out[0], 'INTRO(BUILD)'); L.ctx.toggle(); L.adv(31);
  assert.deepStrictEqual(seq(L), [6, 5]);
});
test('Divider scenes such as * and --- are ignored, even when repeated', () => {
  const L = makeLive({ names: { 1: '*', 2: '*', 4: '---', 9: ' * ' } }); assert.strictEqual(L.ctx.S.armed, true);
  assert.strictEqual(L.ctx.SECTIONS.length, 10);
});
test('A section without a JAM stays in the song order', () => {
  const L = makeLive({ names: { 25: '' } }); start(L, 23); L.adv(70);
  assert.deepStrictEqual(seq(L), [23, 26, 30]);
});
test('JAM is refused in a section without one, and the song still advances', () => {
  const L = makeLive({ names: { 25: '' } }); start(L, 26); L.adv(1); L.ctx.toggle(); L.ctx.tick();
  assert.strictEqual(L.out[4], 'No JAM for this section'); L.ctx.reqjam(); L.adv(31);
  assert.deepStrictEqual(seq(L), [26, 30]);
});
test('A press locked into a section without a JAM is refused', () => {
  const L = makeLive({ names: { 25: '' } }); start(L, 23); L.adv(31.5); L.ctx.toggle(); L.adv(1);
  assert.deepStrictEqual(seq(L), [23, 26]); L.adv(32); assert.deepStrictEqual(seq(L), [23, 26, 30]);
});
test('A named scene without the _ prefix becomes a section', () => {
  const L = makeLive({ names: { 7: 'VERSE-1-VOX-SAMPLES' } }); start(L, 6); L.adv(32 + 32 + 1);
  assert.deepStrictEqual(seq(L), [6, 7, 10]);
});
test('Sections come from scene names in set order; other scenes are ignored', () => {
  const L = makeLive();
  assert.deepStrictEqual(Array.from(L.ctx.SECTIONS, s => s.song), [6,10,14,17,20,23,26,30,33,36]);
  assert.deepStrictEqual(Array.from(L.ctx.SECTIONS[7].jamAlts), [29]); assert.strictEqual(L.ctx.SECTIONS[7].jam, 28);
  assert.ok(!L.ctx.MAP[7]);
});
test('With no plain JAM, the topmost JAM is the default', () => {
  const L = makeLive({ names: { 5: 'INTRO-JAM-2' } });
  assert.strictEqual(L.ctx.SECTIONS[0].jam, 3); assert.deepStrictEqual(Array.from(L.ctx.SECTIONS[0].jamAlts), [5]);
});
test('A [N] tag sets bars and is ignored for matching', () => {
  const L = makeLive({ names: { 14: 'CHORUS 1 [4]' }, lens: { 14: 32 } }); assert.strictEqual(L.ctx.S.armed, true);
  start(L, 14); L.adv(1); assert.strictEqual(L.out[0], 'CHORUS 1'); L.adv(16);
  assert.deepStrictEqual(seq(L), [14, 17]); assert.strictEqual(L.log[1][1], 16);
});
test('A set with no sections disarms', () => {
  const names = {}; for (const k of Object.keys(NAMES)) names[k] = '';
  const L = makeLive({ names }); assert.strictEqual(L.ctx.S.armed, false); L.ctx.tick();
  assert.strictEqual(L.out[4], 'NO SECTIONS FOUND');
});
test('The alternative JAM is followed as JAM of its section', () => {
  const L = makeLive({ lens: { 3: 16 } }); start(L, 3); L.adv(1);
  assert.strictEqual(L.out[0], 'INTRO'); assert.strictEqual(L.out[1], 'LOOP');
});
test('Insert a scene, then RESCAN when stopped: scenes are found at their new numbers', () => {
  const L = makeLive({ lens: { 6: 16 } }); L.names[9999 - 999] = ''; L.insertScene(); L.ctx.tick();
  assert.ok(L.out[4].startsWith('SCENES CHANGED')); L.ctx.rescan(); assert.strictEqual(L.ctx.S.armed, true);
  start(L, 7); L.adv(16); assert.deepStrictEqual(seq(L), [7, 11]);
});

// ---- big_window.js ----
function makeWindow(size, opts = {}) {
  const objs = {};
  const add = (n, rect, font) => { objs[n] = { rect, font, rectCalls: 0, fontCalls: 0,
    getboxattr: () => objs[n].rect,
    getattr() { return objs[n].font; },
    setboxattr(_a, r) { assert.ok(Array.isArray(r) || r.length === 4); objs[n].rect = Array.from(r); objs[n].rectCalls++; },
    setattr(a, f) { if (a === 'fontsize') { objs[n].font = f; objs[n].fontCalls++; } } }; };
  add('song', [20, 20, 335, 110], 44); add('jam', [365, 20, 335, 110], 44);
  for (const [i, n] of ['cancel', 'prev', 'next'].entries()) add(n, [20 + i * 230, 375, 220, 50], 20);
  // val_0 / val_2 match the patch: 570px wide, Section 44pt and Next 26pt.
  for (const n of ['title', 'cap_0', 'cap_2', 'cap_3', 'val_3', 'val_4']) add(n, [130, 145, 570, 60], 46);
  add('val_0', [142, 188, 570, 56], 44);
  add('val_2', [142, 250, 570, 38], 26);
  const names = ['title', 'song', 'jam', 'cancel', 'prev', 'next', 'cap_0', 'val_0', 'cap_2', 'val_2', 'cap_3', 'val_3', 'val_4'];
  if (opts.slider || opts.jsui) {
    names.push('vol_0');
    add('vol_0', [77, 532, 26, 180], 12);
    objs.vol_0.maxclass = opts.jsui ? 'jsui' : 'slider';
    if (opts.jsui) objs.vol_0.getattr = () => { throw new Error('no fontsize'); };
  }
  if (opts.missing) delete objs[opts.missing];
  if (opts.fitThrow) {
    // Throw only when fit shrinks below the design size, not during the normal layout setattr.
    const realSet = objs.val_2.setattr.bind(objs.val_2);
    objs.val_2.setattr = (a, f) => {
      if (a === 'fontsize' && f < 26) throw new Error('fit boom');
      return realSet(a, f);
    };
  }
  const logs = [];
  const wind = { visible: opts.visible !== false, size };
  const ctx = vm.createContext({
    jsarguments: ['big_window.js', 720, 505, ...names], Math, Error, Array: Array, post: s => logs.push(s),
    inlet: 0, messagename: '',
    patcher: { wind, getnamed: n => objs[n] || null },
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../device/big_window.js'), 'utf8'), ctx);
  const sendLabel = (inlet, ...args) => {
    ctx.inlet = inlet;
    ctx.set(...args);
    ctx.inlet = 0;
  };
  return { ctx, objs, wind, logs, sendLabel };
}
test('Window: contents scale with the window, and font follows the tighter axis', () => {
  const W = makeWindow([1440, 1010]); W.ctx.poll();
  assert.deepStrictEqual(W.objs.jam.rect, [730, 40, 670, 220]); assert.strictEqual(W.objs.jam.font, 88);
  W.wind.size = [1440, 505]; W.ctx.poll();
  assert.deepStrictEqual(W.objs.jam.rect, [730, 20, 670, 110]); assert.strictEqual(W.objs.jam.font, 44);
});
test('Window: repeat scaling works from the original layout, without drift', () => {
  const W = makeWindow([333, 211]); W.ctx.poll(); W.wind.size = [720, 505]; W.ctx.poll();
  assert.deepStrictEqual(W.objs.next.rect, [480, 375, 220, 50]); assert.strictEqual(W.objs.next.font, 20);
});
test('Window: text has a minimum size', () => {
  const W = makeWindow([100, 60]); W.ctx.poll(); assert.strictEqual(W.objs.cancel.font, 8);
});
test('Window: no work when the size is unchanged or the window is hidden', () => {
  const W = makeWindow([900, 500]); W.ctx.poll(); W.ctx.poll(); assert.strictEqual(W.objs.song.rectCalls, 1);
  W.wind.visible = false; W.wind.size = [800, 500]; W.ctx.poll(); assert.strictEqual(W.objs.song.rectCalls, 1);
});
test('Window: long Section/Next text shrinks its font to fit, and short text restores it', () => {
  const W = makeWindow([720, 505]);
  W.sendLabel(2, 'LOCKED:', 'VERSE', 'INTERLUDE', 'JAM,', 'then', 'switch');
  W.ctx.poll();
  const shrunk = W.objs.val_2.font;
  assert.ok(shrunk < 26, 'long Next text must shrink below the design 26pt, got ' + shrunk);
  assert.ok(shrunk >= 8);
  assert.ok(W.ctx.textWidthAt(W.ctx.labels.val_2, shrunk) <= 570);
  assert.strictEqual(W.ctx.labels.val_2, 'LOCKED: VERSE INTERLUDE JAM, then switch');
  W.sendLabel(2, 'VERSE', '1');
  W.ctx.poll();
  assert.strictEqual(W.objs.val_2.font, 26, 'short text restores the normal size');
  W.sendLabel(1, 'LOCKED:', 'VERSE', 'INTERLUDE', 'JAM,', 'then', 'switch');
  W.ctx.poll();
  assert.ok(W.objs.val_0.font < 44);
  assert.ok(W.ctx.textWidthAt(W.ctx.labels.val_0, W.objs.val_0.font) <= 570);
});
test('Window: Section/Next font fit follows a resize', () => {
  const W = makeWindow([720, 505]);
  W.sendLabel(2, 'LOCKED:', 'VERSE', 'INTERLUDE', 'JAM,', 'then', 'switch');
  W.ctx.poll();
  const atDesign = W.objs.val_2.font;
  W.wind.size = [1440, 1010]; W.ctx.poll();
  assert.ok(W.objs.val_2.font > atDesign, 'larger window allows a larger fitted font');
  assert.ok(W.ctx.textWidthAt(W.ctx.labels.val_2, W.objs.val_2.font) <= 1140);
  W.sendLabel(2, 'END:', 'holds');
  W.ctx.poll();
  assert.strictEqual(W.objs.val_2.font, 52, 'short text uses the full scaled size');
});
test('Window: label inlet accepts set, bare atoms, list, and numbers', () => {
  const W = makeWindow([720, 505]);
  W.sendLabel(2, 'A', 'B');
  assert.strictEqual(W.ctx.labels.val_2, 'A B');
  W.ctx.inlet = 1; W.ctx.messagename = 'CHORUS'; W.ctx.anything('1', 'JAM'); W.ctx.inlet = 0;
  assert.strictEqual(W.ctx.labels.val_0, 'CHORUS 1 JAM');
  W.ctx.inlet = 2; W.ctx.list(3, 4); W.ctx.inlet = 0;
  assert.strictEqual(W.ctx.labels.val_2, '3 4');
  W.ctx.inlet = 1; W.ctx.msg_int(12); W.ctx.inlet = 0;
  assert.strictEqual(W.ctx.labels.val_0, '12');
  W.ctx.inlet = 2; W.ctx.msg_float(1.5); W.ctx.inlet = 0;
  assert.strictEqual(W.ctx.labels.val_2, '1.5');
});
test('Window: a font-fit failure leaves resizing working', () => {
  const W = makeWindow([720, 505], { fitThrow: true });
  W.sendLabel(2, 'LOCKED:', 'VERSE', 'INTERLUDE', 'JAM,', 'then', 'switch');
  W.ctx.poll();
  assert.ok(W.logs.some(l => l.includes('font fit')));
  assert.strictEqual(W.ctx.failed, false);
  W.wind.size = [1440, 1010]; W.ctx.poll();
  assert.deepStrictEqual(W.objs.jam.rect, [730, 40, 670, 220]);
  assert.strictEqual(W.objs.jam.font, 88);
  assert.ok(!W.logs.some(l => l.includes('resize disabled')));
});
test('Window: a slider scales its rect and is not given a font', () => {
  const W = makeWindow([1440, 1010], { slider: true }); W.ctx.poll();
  assert.deepStrictEqual(W.objs.vol_0.rect, [154, 1064, 52, 360]);
  assert.strictEqual(W.objs.vol_0.font, 12);
  assert.strictEqual(W.logs.length, 0);
});
test('Window: a fader scales and a missing font does not disable resizing', () => {
  const W = makeWindow([1440, 1010], { jsui: true }); W.ctx.poll();
  assert.deepStrictEqual(W.objs.vol_0.rect, [154, 1064, 52, 360]);
  assert.strictEqual(W.objs.vol_0.font, 12);
  assert.strictEqual(W.logs.length, 0);
});
test('Window: a failure disables resizing once, without throwing', () => {
  const W = makeWindow([900, 500], { missing: 'val_4' }); W.ctx.poll(); W.ctx.poll();
  assert.strictEqual(W.logs.length, 1); assert.ok(W.logs[0].includes('val_4'));
});

// ---- song title ----
const TITLED = { names: { 2: 'SONG: SUPERFLY' } };
const rename = (L, n, name) => { L.names[n] = name; L.obs.filter(o => o.scene === n && o.property === 'name').forEach(o => o.cb(['name', name])); L.ctx.tick(); };
test('Title: comes from the tagged scene, without the tag', () => {
  const L = makeLive(TITLED); assert.strictEqual(L.out[6], 'SUPERFLY'); assert.strictEqual(L.ctx.S.armed, true);
  assert.strictEqual(makeLive({ names: { 2: 'song:  Other Song ' } }).out[6], 'Other Song');
});
test('Title: a long title is cut to the title box', () => {
  const L = makeLive({ names: { 2: 'SONG: ' + 'W'.repeat(30) } });
  assert.strictEqual(L.out[6], 'W'.repeat(24) + '\u2026');
});
test('Title: a scene that merely starts with SONG is not a title', () => {
  assert.strictEqual(makeLive({ names: { 2: 'SONGBIRD' } }).out[6], '--');
});
test('Title: no tagged scene shows -- and stays armed, with no warning', () => {
  const L = makeLive(); assert.strictEqual(L.out[6], '--'); assert.strictEqual(L.ctx.S.armed, true);
  assert.ok(!L.warnings.some(w => w.includes('SONG:')));
});
test('Title: renaming updates the display, and removing the tag clears it, without disarming', () => {
  const L = makeLive(TITLED); start(L, 14); L.adv(1); rename(L, 2, 'SONG: NEW NAME');
  assert.strictEqual(L.out[6], 'NEW NAME'); rename(L, 2, 'NOTES'); assert.strictEqual(L.out[6], '--');
  assert.strictEqual(L.ctx.S.armed, true); L.adv(32); assert.deepStrictEqual(seq(L), [14, 17]);
});
test('Title: several songs in one set, each section shows its own song title', () => {
  const L = makeLive({ names: { 1: 'SONG: FIRST', 18: 'SONG:SECOND' }, lens: { 14: 16, 17: 16 } });
  assert.strictEqual(L.out[6], 'FIRST'); assert.ok(!L.warnings.some(w => w.includes('SONG:')));
  start(L, 14); L.ctx.tick(); assert.strictEqual(L.out[6], 'FIRST');
  L.adv(17); assert.deepStrictEqual(seq(L), [14, 17]); assert.strictEqual(L.out[6], 'FIRST');
  L.adv(16); assert.deepStrictEqual(seq(L), [14, 17, 20]); assert.strictEqual(L.out[6], 'SECOND');
  L.stop(); assert.strictEqual(L.out[6], 'SECOND');
  rename(L, 18, 'SONG: SECOND TAKE'); assert.strictEqual(L.out[6], 'SECOND TAKE');
});
test('Title: moved by a scene change, it is found again on RESCAN', () => {
  const L = makeLive({ names: { 4: 'SONG: SUPERFLY' } }); assert.strictEqual(L.ctx.S.titles[0].scene, 4); L.insertScene(); L.ctx.tick(); L.ctx.rescan(); L.ctx.tick();
  assert.strictEqual(L.out[6], 'SUPERFLY'); assert.strictEqual(L.ctx.S.titles[0].scene, 5);
});
test('Title: never part of the song, so RESTART on Intro repeats Intro, not the title scene', () => {
  const L = makeLive({ names: { 2: 'SONG: SUPERFLY' }, lens: { 6: 16 } }); start(L, 6); L.adv(1); L.ctx.prev(); L.adv(16);
  assert.deepStrictEqual(seq(L), [6, 6]);
});

// ---- mixer.js ----
// returns: [{ name, mute }]; tracks: [{ name, group, midi, clips: [slot], playing }]
// opts.song: { playing, time, quant, num, den } for quantised UNMUTE ALL
function makeMixer(returns, tracks, opts = {}) {
  const log = [], objs = {}, posts = [];
  const IDLE_BG = [0.25, 0.25, 0.25, 1], IDLE_FG = [0.9, 0.9, 0.9, 1];
  const mk = () => ({ hidden: 0, msgs: {}, attrs: { activebgcolor: IDLE_BG.slice(), activetextcolor: IDLE_FG.slice() },
    message(m, ...a) { this.msgs[m] = a; if (m === 'activebgcolor' || m === 'activetextcolor') this.attrs[m] = a; },
    getattr(n) { return this.attrs[n]; } });
  const obj = n => objs[n] || (objs[n] = mk());
  const devObjs = {};
  const devObj = n => devObjs[n] || (devObjs[n] = mk());
  const watchers = [];
  const song = Object.assign({ playing: 0, time: 0, quant: 4, num: 4, den: 4, tempo: 120, loop: 0, loop_start: 0, loop_length: 4 }, opts.song || {});
  const tr = /^live_set tracks (\d+)$/, rt = /^live_set return_tracks (\d+)$/, slot = /^live_set tracks (\d+) clip_slots (\d+)$/;
  const vol = /^live_set return_tracks (\d+) mixer_device volume$/;
  const ids = (list, base) => list.flatMap((t, i) => ['id', t.id || base + i]);
  class LiveAPI {
    constructor(cb, p) { this.cb = cb; this.goto(p); }
    goto(p) { this.path = p; }
    set property(v) { this._p = v; if (v) watchers.push(this); else watchers.splice(watchers.indexOf(this), 1); }
    get property() { return this._p; }
    getcount(n) { return n === 'tracks' ? tracks.length : returns.length; }
    getstring() { let m; if ((m = rt.exec(this.path))) return returns[+m[1]].name; return tracks[+tr.exec(this.path)[1]].name; }
    get(n) {
      let m;
      if (this.path === 'live_set') {
        if (n === 'tracks') return ids(tracks, 100);
        if (n === 'return_tracks') return ids(returns, 500);
        return [{ is_playing: song.playing, current_song_time: song.time, clip_trigger_quantization: song.quant,
          signature_numerator: song.num, signature_denominator: song.den, tempo: song.tempo,
          loop: song.loop, loop_start: song.loop_start, loop_length: song.loop_length }[n] ?? 0];
      }
      if ((m = slot.exec(this.path))) return [(tracks[+m[1]].clips || []).includes(+m[2]) ? 1 : 0];
      if ((m = vol.exec(this.path))) {
        const r = returns[+m[1]];
        if (n === 'value') return [r.volume == null ? 0.85 : r.volume];
        if (n === 'min') return [0];
        if (n === 'max') return [1];
        if (n === 'default_value') return [r.def == null ? 0.85 : r.def];
        throw new Error('get ' + n);
      }
      if ((m = rt.exec(this.path))) { if (n === 'mute') return [returns[+m[1]].mute ? 1 : 0]; throw new Error('get ' + n); }
      const t = tracks[+tr.exec(this.path)[1]];
      if (n === 'is_foldable') return [t.group ? 1 : 0];
      if (n === 'playing_slot_index') return [t.playing ? 0 : -1];
      throw new Error('get ' + n);
    }
    set(n, v) {
      let m;
      if ((m = vol.exec(this.path))) {
        returns[+m[1]].volume = v; log.push(['value', +m[1], v]);
        if (!opts.holdVolume) watchers.filter(w => w._p === 'value' && w.path === this.path).forEach(w => w.cb(['value', v]));
        return;
      }
      const i = +rt.exec(this.path)[1]; returns[i].mute = v; log.push(['mute', i, v]);
      watchers.filter(w => w._p === 'mute' && w.path === this.path).forEach(w => w.cb(['mute', v]));
    }
    call(f) { log.push([f, this.path]); }
  }
  const sent = [];
  const clock = { now: 0 };
  // Real Max metro (for this device): patch text sets the interval ("metro 10"). A bare
  // number on the left inlet only starts (non-zero, immediate bang) or stops (0).
  const metro = { running: 0, interval: 10, msgs: [], onStart: null, message(...a) {
    this.msgs.push(a.slice());
    if (a.length === 1 && typeof a[0] === 'number') {
      if (a[0] === 0) { this.running = 0; return; }
      this.running = 1;
      if (this.onStart) this.onStart();
    }
  } };
  const parentGet = n => {
    if (n === 'unmute all') return devObj('b_unmute_all');
    if (n === 'mix_q_metro') return opts.noMetro ? null : metro;
    return devObj(n);
  };
  const ctx = vm.createContext({ LiveAPI, Math, String, RegExp, Date: { now: () => clock.now }, post: s => posts.push(s), outlet: (...a) => sent.push(a), patcher: { getnamed: obj, parentpatcher: { getnamed: parentGet }, wind: { visible: opts.visible !== false, size: [1000, 736] } } });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../device/mixer.js'), 'utf8'), ctx);
  metro.onStart = () => ctx.tick();
  return { ctx, log, obj, devObj, posts, returns, tracks, watchers, sent, clock, song, metro };
}
const RETS = () => [{ name: 'A-KICK' }, { name: 'B - Bass', mute: 1 }, { name: 'C-VOX' }];
const TRKS = () => [{ name: 'DRUMS', group: 1 }, { name: 'kick', clips: [3, 7] }, { name: 'KICK', clips: [7] }, { name: 'KICK SYNTH', midi: 1, clips: [3] },
  { name: 'BASS', clips: [3] }, { name: 'VOX', group: 1 }, { name: 'SONG-JAM', midi: 1 }];
const MIX = (o) => makeMixer(RETS(), TRKS(), o);
const YELLOW = '1,0.85,0,1', OFFC = '0.17,0.17,0.17,1';
test('Mixer: one strip per return, named without its own send letter, spares hidden', () => {
  const M = MIX(); M.ctx.opened();
  assert.deepStrictEqual(['name_0', 'name_1', 'name_2'].map(n => M.obj(n).msgs.set[0]), ['KICK', 'Bass', 'VOX']);
  assert.strictEqual(M.obj('mute_2').hidden, 0); assert.strictEqual(M.obj('mute_3').hidden, 1);
  const X = makeMixer([{ name: 'X-RAY' }], []); X.ctx.opened(); assert.deepStrictEqual(X.obj('name_0').msgs.set, ['X-RAY']);
});
test('Mixer: a 12-strip name is cut to its box, and a wider strip keeps it', () => {
  const dozen = names => makeMixer(Array.from({ length: 12 }, () => ({ name: 'A - ' + names })), []);
  const M = dozen('DRUM AND BASS'); M.ctx.opened();
  assert.strictEqual(M.obj('name_0').msgs.set[0], 'DRUM AN\u2026');
  assert.strictEqual(M.devObj('dmute_0').msgs.text[0], 'DRUM AND BASS');
  const narrow = dozen('IIIII'); narrow.ctx.opened();
  assert.strictEqual(narrow.obj('name_0').msgs.set[0], 'IIIII');
  const wide = dozen('MMMMMMM'); wide.ctx.opened();
  assert.strictEqual(wide.obj('name_0').msgs.set[0], 'MMMMM\u2026');
  const mark = '\uD83C\uDFB5';
  const emoji = dozen('ABC' + mark + 'DEFGHIJ'); emoji.ctx.opened();
  assert.strictEqual(emoji.obj('name_0').msgs.set[0], 'ABC' + mark + 'DEF\u2026');
  const full = dozen('\uFF37\uFF37\uFF37\uFF37\uFF37\uFF37'); full.ctx.opened();
  assert.strictEqual(full.obj('name_0').msgs.set[0], '\uFF37\uFF37\uFF37\uFF37\uFF37\u2026');
  const W = makeMixer([{ name: 'A - DRUM AND BASS' }, { name: 'B - SNARE' }], []); W.ctx.opened();
  assert.strictEqual(W.obj('name_0').msgs.set[0], 'DRUM AND BASS');
});
test('Mixer: says which returns have no audio track of the same name', () => {
  const M = MIX(); M.ctx.opened();
  // Full mixer status width fits the whole missing-names line (UNMUTE ALL no longer shares the row).
  assert.strictEqual(M.obj('status').msgs.set[0],
    'No audio track named VOX. No return named SNARE, PERC, CYMBALS, KEYS, SYNTHS, GTR, STRINGS + BRASS, FX, LV, BV, BVS_AD-LIBS');
});
test('Mixer: a shrunk window refits the status line inside the scaled box', () => {
  const M = MIX();
  const status = M.obj('status');
  // Narrower than the design STATUS_W so the line truncates, then shrink further.
  status.rect = [32, 474, 600, 20];
  status.font = 12;
  status.getboxattr = () => status.rect;
  status.getattr = () => status.font;
  M.ctx.opened();
  const design = status.msgs.set[0];
  assert.ok(design.endsWith('\u2026'));
  // Half-width window: the box is 300px, and the 12pt font floors at 8pt.
  status.rect = [16, 237, 300, 10];
  status.font = 8;
  M.ctx.poll();
  const shrunk = status.msgs.set[0];
  assert.ok(shrunk.length < design.length);
  assert.ok(M.ctx.textWidth(shrunk) * 8 / 12 <= 300);
  status.rect = [32, 474, 600, 20];
  status.font = 12;
  M.ctx.poll();
  assert.strictEqual(status.msgs.set[0], design);
});
test('Mixer: a group mutes its open returns, and a second press opens them', () => {
  const rets = [
    { name: 'A - KICK' }, { name: 'B - SNARE', mute: 1 }, { name: 'C - PERC' },
    { name: 'D - CYMBALS' }, { name: 'E - BASS' }, { name: 'F - LV' }, { name: 'G - STRINGS + BRASS' }
  ];
  const M = makeMixer(rets, []); M.ctx.opened();
  assert.strictEqual(M.obj('g_drums').msgs.activebgcolor.join(), YELLOW);
  assert.strictEqual(M.obj('g_bass').msgs.activebgcolor.join(), YELLOW);
  assert.strictEqual(M.obj('g_vox').msgs.activebgcolor.join(), YELLOW);
  assert.strictEqual(M.obj('g_mus').msgs.activebgcolor.join(), YELLOW);
  M.ctx.group('drums');
  assert.deepStrictEqual(M.log.filter(x => x[0] === 'mute'), [['mute', 0, 1], ['mute', 2, 1], ['mute', 3, 1]]);
  assert.strictEqual(M.obj('g_drums').msgs.activebgcolor.join(), OFFC);
  assert.strictEqual(M.obj('mute_0').msgs.activebgcolor.join(), OFFC);
  M.ctx.group('drums');
  assert.deepStrictEqual(M.log.filter(x => x[0] === 'mute').slice(3), [['mute', 0, 0], ['mute', 1, 0], ['mute', 2, 0], ['mute', 3, 0]]);
  assert.strictEqual(M.obj('g_drums').msgs.activebgcolor.join(), YELLOW);
  M.ctx.group('bass');
  assert.deepStrictEqual(M.log.filter(x => x[0] === 'mute').slice(-1), [['mute', 4, 1]]);
  M.ctx.mute(6);
  assert.strictEqual(M.obj('g_mus').msgs.activebgcolor.join(), OFFC);
});
test('Mixer: a group mute includes every return of that name', () => {
  const M = makeMixer([{ name: 'A - KICK', mute: 1 }, { name: 'B - KICK' }], []); M.ctx.opened();
  assert.strictEqual(M.obj('g_drums').msgs.activebgcolor.join(), YELLOW);
  M.ctx.group('drums');
  assert.deepStrictEqual(M.log.filter(x => x[0] === 'mute'), [['mute', 1, 1]]);
  assert.strictEqual(M.obj('g_drums').msgs.activebgcolor.join(), OFFC);
  M.ctx.group('drums');
  assert.deepStrictEqual(M.log.filter(x => x[0] === 'mute').slice(1), [['mute', 0, 0], ['mute', 1, 0]]);
});
test('Mixer: a group with no matching returns does nothing and says so', () => {
  const M = makeMixer([{ name: 'A - KICK' }], []); M.ctx.opened();
  M.ctx.group('vox');
  assert.deepStrictEqual(M.log, []);
  assert.strictEqual(M.obj('status').msgs.set[0], 'VOX: no return named LV, BV, BVS_AD-LIBS');
  assert.strictEqual(M.obj('g_vox').msgs.activebgcolor.join(), OFFC);
});
test('Mixer: VOX group mutes LV and BVS_AD-LIBS (and still matches BV)', () => {
  const rets = [
    { name: 'A - LV' }, { name: 'B - BVS_AD-LIBS' }, { name: 'C - BV' }, { name: 'D - BV LEAD' }
  ];
  const M = makeMixer(rets, []); M.ctx.opened();
  assert.deepStrictEqual(['name_0', 'name_1', 'name_2'].map(n => M.obj(n).msgs.set[0]),
    ['LV', 'BVS_AD-LIBS', 'BV'], 'underscore and hyphen survive returnName');
  M.ctx.group('vox');
  // Names are applied in GROUPS order: LV, BV, BVS_AD-LIBS.
  assert.deepStrictEqual(M.log.filter(x => x[0] === 'mute'), [['mute', 0, 1], ['mute', 2, 1], ['mute', 1, 1]]);
  assert.strictEqual(rets[3].mute, undefined, 'BV LEAD is not a VOX name');
  assert.strictEqual(M.obj('g_vox').msgs.activebgcolor.join(), OFFC);
  M.ctx.group('vox');
  assert.deepStrictEqual(M.log.filter(x => x[0] === 'mute').slice(3), [['mute', 0, 0], ['mute', 2, 0], ['mute', 1, 0]]);
});
test('Mixer: BVS_AD-LIBS matches with compact or spaced send-letter prefixes', () => {
  const spaced = makeMixer([{ name: 'A - KICK' }, { name: 'B - SNARE' }, { name: 'C - BVS_AD-LIBS' }], []);
  spaced.ctx.opened();
  assert.strictEqual(spaced.obj('name_2').msgs.set[0], 'BVS_AD-LIBS');
  spaced.ctx.group('vox');
  assert.deepStrictEqual(spaced.log.filter(x => x[0] === 'mute'), [['mute', 2, 1]]);
  const compact = makeMixer([{ name: 'A-KICK' }, { name: 'B-SNARE' }, { name: 'C-BVS_AD-LIBS' }], []);
  compact.ctx.opened();
  assert.strictEqual(compact.obj('name_2').msgs.set[0], 'BVS_AD-LIBS');
  compact.ctx.group('vox');
  assert.deepStrictEqual(compact.log.filter(x => x[0] === 'mute'), [['mute', 2, 1]]);
});
test('Mixer: VOX with only BVS_AD-LIBS does not report BV as missing', () => {
  const M = makeMixer([{ name: 'A - LV' }, { name: 'B - BVS_AD-LIBS' }], []); M.ctx.opened();
  const missing = (M.obj('status').msgs.set[0].split('No return named')[1] || '');
  assert.ok(!/\bBV\b/.test(missing), missing);
  assert.ok(!/BVS_AD-LIBS/i.test(missing), missing);
});
test('Mixer: does nothing to Live before the device has loaded', () => {
  const M = MIX(); M.ctx.scene(4); M.ctx.play(0); M.ctx.stop(0); M.ctx.mute(0); M.ctx.vol(0, 0.4); M.ctx.unmuteall(); M.ctx.group('drums'); M.ctx.poll();
  assert.deepStrictEqual(M.log, []); assert.strictEqual(M.watchers.length, 0);
});
test('Mixer: PLAY fires matching audio tracks (any case) in the current scene, skipping empty slots and groups', () => {
  const M = MIX(); M.ctx.opened(); M.ctx.scene(4); M.ctx.play(0);
  assert.deepStrictEqual(M.log, [['fire', 'live_set tracks 1 clip_slots 3']]);
});
test('Mixer: PLAY with no current section launches nothing, and says so', () => {
  const M = MIX(); M.ctx.opened(); M.ctx.scene(0); M.ctx.play(0);
  assert.deepStrictEqual(M.log, []); assert.ok(M.obj('status').msgs.set[0].startsWith('PLAY:'));
});
test('Mixer: STOP stops each matching track and no others', () => {
  const M = MIX(); M.ctx.opened(); M.ctx.stop(0);
  assert.deepStrictEqual(M.log, [['stop_all_clips', 'live_set tracks 1'], ['stop_all_clips', 'live_set tracks 2']]);
});
test('Mixer: M toggles the return, and the lamp follows Live: yellow playing, grey muted', () => {
  const M = MIX(); M.ctx.opened();
  assert.strictEqual(M.obj('mute_1').msgs.activebgcolor.join(), OFFC); assert.strictEqual(M.obj('mute_0').msgs.activebgcolor.join(), YELLOW);
  M.ctx.mute(0); assert.deepStrictEqual(M.log, [['mute', 0, 1]]); assert.strictEqual(M.obj('mute_0').msgs.activebgcolor.join(), OFFC);
  M.ctx.mute(0); assert.strictEqual(M.obj('mute_0').msgs.activebgcolor.join(), YELLOW);
});
test('Mixer: UNMUTE ALL unmutes only muted returns', () => {
  const M = MIX(); M.ctx.opened(); M.ctx.unmuteall(); assert.deepStrictEqual(M.log, [['mute', 1, 0]]);
  assert.strictEqual(M.obj('mute_1').msgs.activebgcolor.join(), YELLOW);
});
test('Mixer: UNMUTE ALL is immediate when stopped or when quantization is None', () => {
  const rets = [{ name: 'A - KICK', mute: 1 }, { name: 'B - BASS', mute: 1 }];
  let M = makeMixer(rets, [], { song: { playing: 0, time: 5, quant: 4 } }); M.ctx.opened();
  M.ctx.unmuteall();
  assert.deepStrictEqual(M.log.filter(x => x[0] === 'mute'), [['mute', 0, 0], ['mute', 1, 0]]);
  assert.strictEqual(M.ctx.unmuteTarget, null);
  const rets2 = [{ name: 'A - KICK', mute: 1 }];
  M = makeMixer(rets2, [], { song: { playing: 1, time: 5.2, quant: 0 } }); M.ctx.opened();
  M.ctx.unmuteall();
  assert.deepStrictEqual(M.log.filter(x => x[0] === 'mute'), [['mute', 0, 0]]);
  assert.strictEqual(M.ctx.unmuteTarget, null);
});
test('Mixer: UNMUTE ALL waits for Global Quantization like PLAY, then unmutes on the boundary', () => {
  const rets = [{ name: 'A - KICK', mute: 1 }, { name: 'B - BASS', mute: 1 }];
  const M = makeMixer(rets, [], { song: { playing: 1, time: 5.2, quant: 4 } }); M.ctx.opened();
  M.ctx.unmuteall();
  assert.deepStrictEqual(M.log.filter(x => x[0] === 'mute'), [], 'not yet');
  assert.strictEqual(M.ctx.unmuteTarget, 8);
  assert.strictEqual(M.obj('status').msgs.set[0], 'UNMUTE ALL queued');
  assert.strictEqual(M.metro.running, 1);
  assert.strictEqual(M.metro.interval, 10, 'patch metro 10; message(1) does not change interval');
  assert.ok(M.metro.msgs.some(m => m.length === 1 && m[0] === 1));
  M.song.time = 7.9; M.ctx.tick();
  assert.deepStrictEqual(M.log.filter(x => x[0] === 'mute'), []);
  M.song.time = 8.0; M.ctx.tick();
  assert.deepStrictEqual(M.log.filter(x => x[0] === 'mute'), [['mute', 0, 0], ['mute', 1, 0]]);
  assert.strictEqual(M.ctx.unmuteTarget, null);
  assert.strictEqual(M.ctx.unmuteServed, null, 'on-boundary fire does not set the early-fire lock');
  assert.strictEqual(M.metro.running, 0, 'metro stops when the queue ends');
  assert.strictEqual(M.obj('mute_0').msgs.activebgcolor.join(), YELLOW);
});
test('Mixer: UNMUTE ALL fires slightly early so the write is not one tick late', () => {
  const rets = [{ name: 'A - KICK', mute: 1 }];
  const M = makeMixer(rets, [], { song: { playing: 1, time: 5.2, quant: 4, tempo: 120 } }); M.ctx.opened();
  M.ctx.unmuteall();
  assert.strictEqual(M.ctx.unmuteTarget, 8);
  // Advance the wall clock with song time so the step is not treated as a jump.
  // 20 ms lead at 120 BPM is 0.04 beats; 7.97 is inside the lead, 7.9 is not.
  M.song.time = 7.9; M.clock.now = 1350; M.ctx.tick();
  assert.deepStrictEqual(M.log.filter(x => x[0] === 'mute'), []);
  M.song.time = 7.97; M.clock.now = 1385; M.ctx.tick();
  assert.deepStrictEqual(M.log.filter(x => x[0] === 'mute'), [['mute', 0, 0]]);
  assert.strictEqual(M.ctx.unmuteTarget, null);
  assert.strictEqual(M.metro.running, 0);
});
test('Mixer: UNMUTE ALL early lead scales with tempo', () => {
  const rets = [{ name: 'A - KICK', mute: 1 }];
  const M = makeMixer(rets, [], { song: { playing: 1, time: 5.2, quant: 4, tempo: 60 } }); M.ctx.opened();
  M.ctx.unmuteall();
  // 20 ms at 60 BPM is 0.02 beats; 7.97 is still outside the lead.
  M.song.time = 7.97; M.clock.now = 2770; M.ctx.tick();
  assert.deepStrictEqual(M.log.filter(x => x[0] === 'mute'), []);
  M.song.time = 7.985; M.clock.now = 2785; M.ctx.tick();
  assert.deepStrictEqual(M.log.filter(x => x[0] === 'mute'), [['mute', 0, 0]]);
});
test('Mixer: a second UNMUTE ALL while queued does not restart the metro', () => {
  const rets = [{ name: 'A - KICK', mute: 1 }];
  const M = makeMixer(rets, [], { song: { playing: 1, time: 5.2, quant: 4 } }); M.ctx.opened();
  M.ctx.unmuteall();
  const armed = M.metro.msgs.length;
  M.ctx.unmuteall();
  assert.strictEqual(M.metro.msgs.length, armed, 'ignored press does not re-arm');
  assert.strictEqual(M.metro.running, 1);
});
test('Mixer: arming the quant metro does not leave a stale queued status after an immediate fire', () => {
  const rets = [{ name: 'A - KICK', mute: 1 }];
  // Already inside the 20 ms lead at 120 BPM (0.04 beats): message(1) bangs tick immediately.
  const M = makeMixer(rets, [], { song: { playing: 1, time: 7.97, quant: 4, tempo: 120 } }); M.ctx.opened();
  M.ctx.unmuteall();
  assert.deepStrictEqual(M.log.filter(x => x[0] === 'mute'), [['mute', 0, 0]]);
  assert.strictEqual(M.ctx.unmuteTarget, null);
  assert.notStrictEqual(M.obj('status').msgs.set[0], 'UNMUTE ALL queued');
  assert.strictEqual(M.metro.running, 0);
});
test('Mixer: stop or quant None while queued does not set the served-boundary lock', () => {
  let M = makeMixer([{ name: 'A - KICK', mute: 1 }], [], { song: { playing: 1, time: 5.2, quant: 4 } });
  M.ctx.opened();
  M.ctx.unmuteall();
  assert.strictEqual(M.ctx.unmuteTarget, 8);
  M.song.playing = 0; M.ctx.tick();
  assert.strictEqual(M.ctx.unmuteServed, null);
  M.returns[0].mute = 1; M.ctx.strips[0].muted = true;
  M.song.playing = 1; M.song.time = 5.5; M.clock.now = 100; M.ctx.unmuteall();
  assert.strictEqual(M.ctx.unmuteTarget, 8, 'press after stop-while-queued is not ignored');

  M = makeMixer([{ name: 'A - KICK', mute: 1 }], [], { song: { playing: 1, time: 5.2, quant: 4 } });
  M.ctx.opened();
  M.ctx.unmuteall();
  M.song.quant = 0; M.ctx.tick();
  assert.strictEqual(M.ctx.unmuteServed, null);
  M.returns[0].mute = 1; M.ctx.strips[0].muted = true;
  M.song.quant = 4; M.song.time = 5.3; M.clock.now = 50; M.ctx.unmuteall();
  assert.strictEqual(M.ctx.unmuteTarget, 8, 'press after quant-None-while-queued is not ignored');
});
test('Mixer: missing mix_q_metro is reported, not silent', () => {
  const rets = [{ name: 'A - KICK', mute: 1 }];
  const M = makeMixer(rets, [], { noMetro: true, song: { playing: 1, time: 5.2, quant: 4 } }); M.ctx.opened();
  M.ctx.unmuteall();
  assert.strictEqual(M.ctx.unmuteTarget, 8, 'still queued for poll while the window is open');
  assert.ok(M.posts.some(p => /mix_q_metro missing/.test(p)));
});
test('Mixer: a press after early fire is ignored until that boundary has passed', () => {
  const rets = [{ name: 'A - KICK', mute: 1 }];
  const M = makeMixer(rets, [], { song: { playing: 1, time: 5.2, quant: 4, tempo: 120 } }); M.ctx.opened();
  M.ctx.unmuteall();
  M.song.time = 7.97; M.clock.now = 1385; M.ctx.tick();
  assert.strictEqual(M.ctx.unmuteServed, 8);
  M.log.length = 0;
  // Remute and press again before the served boundary: must not re-queue the same hit.
  rets[0].mute = 1; M.ctx.strips[0].muted = true;
  M.song.time = 7.98; M.clock.now = 1390; M.ctx.unmuteall();
  assert.strictEqual(M.ctx.unmuteTarget, null);
  assert.deepStrictEqual(M.log.filter(x => x[0] === 'mute'), []);
  assert.ok(M.posts.some(p => /already unmuted for this boundary/.test(p)));
  // After the boundary, a new press may queue the next one.
  M.song.time = 8.01; M.clock.now = 1405; M.ctx.unmuteall();
  assert.strictEqual(M.ctx.unmuteServed, null);
  assert.strictEqual(M.ctx.unmuteTarget, 12);
});
test('Mixer: stop, jump, or loop wrap clears the served-boundary lock', () => {
  const rets = [{ name: 'A - KICK', mute: 1 }];
  let M = makeMixer(rets, [], { song: { playing: 1, time: 5.2, quant: 4, tempo: 120 } }); M.ctx.opened();
  M.ctx.unmuteall();
  M.song.time = 7.97; M.clock.now = 1385; M.ctx.tick();
  assert.strictEqual(M.ctx.unmuteServed, 8);
  rets[0].mute = 1; M.ctx.strips[0].muted = true;
  M.song.playing = 0; M.ctx.unmuteall();
  assert.strictEqual(M.ctx.unmuteServed, null);
  assert.deepStrictEqual(M.log.filter(x => x[0] === 'mute').slice(-1), [['mute', 0, 0]]);

  M = makeMixer([{ name: 'A - KICK', mute: 1 }], [], { song: { playing: 1, time: 5.2, quant: 4, tempo: 120 } }); M.ctx.opened();
  M.ctx.unmuteall();
  M.song.time = 7.97; M.clock.now = 1385; M.ctx.tick();
  M.returns[0].mute = 1; M.ctx.strips[0].muted = true;
  M.song.time = 3; M.clock.now = 2000; M.ctx.unmuteall();
  assert.strictEqual(M.ctx.unmuteServed, null, 'jump away clears the lock');
  assert.strictEqual(M.ctx.unmuteTarget, 4);

  M = makeMixer([{ name: 'A - KICK', mute: 1 }], [], {
    song: { playing: 1, time: 5.2, quant: 4, tempo: 120, loop: 1, loop_start: 0, loop_length: 8 }
  }); M.ctx.opened();
  M.ctx.unmuteall();
  M.song.time = 7.97; M.clock.now = 1385; M.ctx.tick();
  M.returns[0].mute = 1; M.ctx.strips[0].muted = true;
  M.song.time = 0.05; M.clock.now = 1425; M.ctx.unmuteall();
  assert.strictEqual(M.ctx.unmuteServed, null, 'loop wrap clears the lock');
  assert.strictEqual(M.ctx.unmuteTarget, 4);
});
test('Mixer: UNMUTE ALL follows finer Global Quantization (1/4)', () => {
  const rets = [{ name: 'A - KICK', mute: 1 }];
  const M = makeMixer(rets, [], { song: { playing: 1, time: 5.1, quant: 7 } }); M.ctx.opened();
  M.ctx.unmuteall();
  assert.strictEqual(M.ctx.unmuteTarget, 6);
  M.song.time = 6; M.ctx.tick();
  assert.deepStrictEqual(M.log.filter(x => x[0] === 'mute'), [['mute', 0, 0]]);
});
test('Mixer: a second UNMUTE ALL while queued is ignored; stop while queued unmutes now', () => {
  const rets = [{ name: 'A - KICK', mute: 1 }];
  let M = makeMixer(rets, [], { song: { playing: 1, time: 5.2, quant: 4 } }); M.ctx.opened();
  M.ctx.unmuteall(); assert.strictEqual(M.ctx.unmuteTarget, 8);
  M.ctx.unmuteall();
  assert.strictEqual(M.ctx.unmuteTarget, 8, 'queue and target unchanged');
  assert.strictEqual(M.obj('status').msgs.set[0], 'UNMUTE ALL queued');
  assert.deepStrictEqual(M.log.filter(x => x[0] === 'mute'), [], 'still muted');
  assert.strictEqual(rets[0].mute, 1);
  M.song.time = 8; M.ctx.tick();
  assert.deepStrictEqual(M.log.filter(x => x[0] === 'mute'), [['mute', 0, 0]]);
  M = makeMixer([{ name: 'A - KICK', mute: 1 }], [], { song: { playing: 1, time: 5.2, quant: 4 } }); M.ctx.opened();
  M.ctx.unmuteall(); assert.strictEqual(M.ctx.unmuteTarget, 8);
  M.song.playing = 0; M.ctx.tick();
  assert.deepStrictEqual(M.log.filter(x => x[0] === 'mute'), [['mute', 0, 0]]);
  assert.strictEqual(M.ctx.unmuteTarget, null);
});
test('Mixer: individual and group mutes stay instant while UNMUTE ALL is queued', () => {
  const rets = [
    { name: 'A - KICK', mute: 1 }, { name: 'B - SNARE', mute: 1 }, { name: 'C - LV' }
  ];
  const M = makeMixer(rets, [], { song: { playing: 1, time: 5.2, quant: 4 } }); M.ctx.opened();
  M.ctx.unmuteall(); assert.strictEqual(M.ctx.unmuteTarget, 8);
  M.ctx.mute(0);
  assert.deepStrictEqual(M.log.filter(x => x[0] === 'mute'), [['mute', 0, 0]]);
  M.ctx.group('vox');
  assert.deepStrictEqual(M.log.filter(x => x[0] === 'mute').slice(1), [['mute', 2, 1]]);
  assert.strictEqual(M.ctx.unmuteTarget, 8, 'queue still armed');
});
test('Mixer: UNMUTE ALL tick runs with the window closed', () => {
  const rets = [{ name: 'A - KICK', mute: 1 }];
  const M = makeMixer(rets, [], { visible: false, song: { playing: 1, time: 5.2, quant: 4 } }); M.ctx.init();
  M.ctx.unmuteall(); assert.strictEqual(M.ctx.unmuteTarget, 8);
  M.song.time = 8; M.ctx.tick();
  assert.deepStrictEqual(M.log.filter(x => x[0] === 'mute'), [['mute', 0, 0]]);
});
test('Mixer: turning the device off while UNMUTE ALL is queued cancels it', () => {
  const rets = [{ name: 'A - KICK', mute: 1 }];
  const M = makeMixer(rets, [], { song: { playing: 1, time: 5.2, quant: 4 } }); M.ctx.opened();
  M.ctx.unmuteall();
  assert.strictEqual(M.ctx.unmuteTarget, 8);
  assert.strictEqual(M.metro.running, 1);
  M.ctx.enabled(0);
  assert.strictEqual(M.ctx.unmuteTarget, null);
  assert.strictEqual(M.metro.running, 0);
  assert.notStrictEqual(M.obj('status').msgs.set[0], 'UNMUTE ALL queued');
  assert.deepStrictEqual(M.log.filter(x => x[0] === 'mute'), [], 'must not unmute on cancel');
  assert.strictEqual(rets[0].mute, 1);
  M.song.time = 8; M.ctx.tick();
  assert.deepStrictEqual(M.log.filter(x => x[0] === 'mute'), [], 'cancelled queue must not fire later');
});
test('Mixer: re-init while UNMUTE ALL is queued clears the stale queue', () => {
  const rets = [{ name: 'A - KICK', mute: 1 }];
  const M = makeMixer(rets, [], { song: { playing: 1, time: 5.2, quant: 4 } }); M.ctx.opened();
  M.ctx.unmuteall();
  assert.strictEqual(M.ctx.unmuteTarget, 8);
  assert.strictEqual(M.metro.running, 1);
  assert.strictEqual(M.obj('status').msgs.set[0], 'UNMUTE ALL queued');
  M.ctx.init();
  assert.strictEqual(M.ctx.unmuteTarget, null);
  assert.strictEqual(M.metro.running, 0);
  assert.notStrictEqual(M.obj('status').msgs.set[0], 'UNMUTE ALL queued');
  assert.deepStrictEqual(M.log.filter(x => x[0] === 'mute'), []);
  assert.strictEqual(rets[0].mute, 1);
});
test('Mixer: opening the window while UNMUTE ALL is queued keeps it and still unmutes', () => {
  const rets = [{ name: 'A - KICK', mute: 1 }];
  const M = makeMixer(rets, [], { song: { playing: 1, time: 5.2, quant: 4 } }); M.ctx.init();
  M.ctx.unmuteall();
  assert.strictEqual(M.ctx.unmuteTarget, 8);
  assert.strictEqual(M.metro.running, 1);
  M.ctx.opened();
  assert.strictEqual(M.ctx.unmuteTarget, 8, 'opened() must not cancel the queue');
  assert.strictEqual(M.metro.running, 1);
  assert.strictEqual(M.obj('status').msgs.set[0], 'UNMUTE ALL queued');
  M.song.time = 8; M.ctx.tick();
  assert.deepStrictEqual(M.log.filter(x => x[0] === 'mute'), [['mute', 0, 0]]);
  assert.strictEqual(M.ctx.unmuteTarget, null);
});
test('Mixer: queued UNMUTE ALL blinks on the window and device buttons', () => {
  const rets = [{ name: 'A - KICK', mute: 1 }];
  const M = makeMixer(rets, [], { song: { playing: 1, time: 1, quant: 4 } }); M.ctx.opened();
  M.clock.now = 0; M.ctx.unmuteall(); M.ctx.tick();
  assert.strictEqual(M.obj('unmute_all').msgs.activebgcolor.join(), YELLOW);
  assert.strictEqual(M.devObj('b_unmute_all').msgs.activebgcolor.join(), YELLOW);
  M.clock.now = 250;
  M.ctx.tick();
  assert.strictEqual(M.obj('unmute_all').msgs.activebgcolor.join(), OFFC);
});
test('Mixer: UNMUTE ALL idle look is the original live.text colours, not muted-M grey', () => {
  const M = makeMixer([{ name: 'A - KICK', mute: 1 }], [], { song: { playing: 1, time: 1, quant: 4 } });
  M.ctx.opened();
  assert.strictEqual(M.obj('unmute_all').msgs.activebgcolor, undefined);
  M.ctx.unmuteall();
  M.song.time = 4; M.ctx.tick();
  assert.deepStrictEqual(M.obj('unmute_all').msgs.activebgcolor, [0.25, 0.25, 0.25, 1]);
  assert.deepStrictEqual(M.devObj('b_unmute_all').msgs.activebgcolor, [0.25, 0.25, 0.25, 1]);
  assert.strictEqual(M.obj('status').msgs.set[0], '');
});
test('Mixer: UNMUTE ALL note values stay in quarter-note beats outside 4/4', () => {
  const rets = [{ name: 'A - KICK', mute: 1 }];
  let M = makeMixer(rets, [], { song: { playing: 1, time: 5.2, quant: 7, num: 3, den: 4 } }); M.ctx.opened();
  M.ctx.unmuteall();
  assert.strictEqual(M.ctx.unmuteTarget, 6, '3/4: 1/4 is 1 beat, not 0.75');
  M = makeMixer([{ name: 'A - KICK', mute: 1 }], [], { song: { playing: 1, time: 5.2, quant: 7, num: 6, den: 8 } }); M.ctx.opened();
  M.ctx.unmuteall();
  assert.strictEqual(M.ctx.unmuteTarget, 6, '6/8: 1/4 is 1 beat');
  M = makeMixer([{ name: 'A - KICK', mute: 1 }], [], { song: { playing: 1, time: 5.2, quant: 4, num: 3, den: 4 } }); M.ctx.opened();
  M.ctx.unmuteall();
  assert.strictEqual(M.ctx.unmuteTarget, 6, '3/4: 1 Bar is 3 beats');
});
test('Mixer: arrangement loop wrap at the queued target unmutes', () => {
  const rets = [{ name: 'A - KICK', mute: 1 }];
  const M = makeMixer(rets, [], { song: { playing: 1, time: 5.2, quant: 4, loop: 1, loop_start: 0, loop_length: 8 } });
  M.ctx.opened();
  M.ctx.unmuteall(); assert.strictEqual(M.ctx.unmuteTarget, 8);
  M.song.time = 7.95; M.clock.now = 50; M.ctx.tick();
  assert.deepStrictEqual(M.log.filter(x => x[0] === 'mute'), []);
  M.song.time = 0.05; M.clock.now = 100; M.ctx.tick();
  assert.deepStrictEqual(M.log.filter(x => x[0] === 'mute'), [['mute', 0, 0]]);
  assert.strictEqual(M.ctx.unmuteTarget, null);
});
test('Mixer: a playhead jump recomputes the next boundary; crossing on playback still fires', () => {
  const rets = [{ name: 'A - KICK', mute: 1 }];
  let M = makeMixer(rets, [], { song: { playing: 1, time: 5.2, quant: 4 } }); M.ctx.opened();
  M.ctx.unmuteall(); assert.strictEqual(M.ctx.unmuteTarget, 8);
  M.song.time = 10; M.clock.now = 50; M.ctx.tick();
  assert.deepStrictEqual(M.log.filter(x => x[0] === 'mute'), [], 'forward jump past 8 does not fire off-grid');
  assert.strictEqual(M.ctx.unmuteTarget, 12);
  M.song.time = 3; M.clock.now = 100; M.ctx.tick();
  assert.strictEqual(M.ctx.unmuteTarget, 4, 'backward jump recomputes from the new position');
  M = makeMixer([{ name: 'A - KICK', mute: 1 }], [], { song: { playing: 1, time: 5.2, quant: 4 } }); M.ctx.opened();
  M.ctx.unmuteall();
  M.song.time = 7.95; M.clock.now = 1375; M.ctx.tick();
  M.song.time = 8.05; M.clock.now = 1425; M.ctx.tick();
  assert.deepStrictEqual(M.log.filter(x => x[0] === 'mute'), [['mute', 0, 0]]);
});
test('Mixer: quantization change while queued recomputes; None unmutes immediately', () => {
  const rets = [{ name: 'A - KICK', mute: 1 }];
  let M = makeMixer(rets, [], { song: { playing: 1, time: 5.2, quant: 4 } }); M.ctx.opened();
  M.ctx.unmuteall(); assert.strictEqual(M.ctx.unmuteTarget, 8);
  M.song.quant = 7; M.song.time = 5.25; M.clock.now = 50; M.ctx.tick();
  assert.strictEqual(M.ctx.unmuteTarget, 6);
  assert.deepStrictEqual(M.log.filter(x => x[0] === 'mute'), []);
  M = makeMixer([{ name: 'A - KICK', mute: 1 }], [], { song: { playing: 1, time: 5.2, quant: 4 } }); M.ctx.opened();
  M.ctx.unmuteall();
  M.song.quant = 0; M.ctx.tick();
  assert.deepStrictEqual(M.log.filter(x => x[0] === 'mute'), [['mute', 0, 0]]);
  assert.strictEqual(M.ctx.unmuteTarget, null);
});
test('Mixer: a return muted while queued is still unmuted at the boundary', () => {
  const rets = [{ name: 'A - KICK' }, { name: 'B - BASS', mute: 1 }];
  const M = makeMixer(rets, [], { song: { playing: 1, time: 5.2, quant: 4 } }); M.ctx.opened();
  M.ctx.unmuteall();
  M.ctx.mute(0);
  assert.strictEqual(rets[0].mute, 1);
  M.song.time = 8; M.ctx.tick();
  assert.strictEqual(rets[0].mute, 0);
  assert.strictEqual(rets[1].mute, 0);
});
test('Mixer: a hidden window does not rebuild, and a visible one does', () => {
  const rets = RETS();
  const M = makeMixer(rets, TRKS()); M.ctx.opened();
  assert.strictEqual(M.obj('name_0').msgs.set[0], 'KICK');
  M.ctx.patcher.wind.visible = false;
  rets.unshift({ name: 'NEW', id: 999 });
  M.watchers.filter(w => w._p === 'return_tracks').forEach(w => w.cb(['return_tracks']));
  M.ctx.poll();
  assert.strictEqual(M.obj('name_0').msgs.set[0], 'KICK');
  M.ctx.patcher.wind.visible = true;
  M.ctx.poll();
  assert.strictEqual(M.obj('name_0').msgs.set[0], 'NEW');
});
test('Mixer: more than 12 returns shows the first 12 and logs it', () => {
  const M = makeMixer(Array.from({ length: 14 }, (_, i) => ({ name: 'R' + i })), []); M.ctx.opened();
  assert.deepStrictEqual(M.obj('name_11').msgs.set, ['R11']); assert.ok(M.posts[0].includes('14 return tracks'));
});
test('Router: sends the current scene to the mixer, once per change', () => {
  const L = makeLive({ lens: { 14: 32 } }); start(L, 14); L.adv(1); assert.strictEqual(L.out[7], 14);
  L.adv(32); assert.strictEqual(L.out[7], 17); L.stop(); assert.strictEqual(L.out[7], 0);
});

const RN = n => Array.from({ length: n }, (_, i) => ({ name: 'R' + i }));
const placed = (M, part) => M.sent.filter(a => a[1] === 'place' && a[2].startsWith(part)).map(a => a.slice(3));
test('Mixer layout: strips share the card width, centred, and the window is never resized', () => {
  const M = makeMixer(RN(12), []); M.ctx.opened();
  const mutes = placed(M, 'mute_'), vols = placed(M, 'vol_'), names = placed(M, 'name_');
  assert.strictEqual(mutes.length, 12); assert.strictEqual(placed(M, 'play_').length, 0);
  assert.deepStrictEqual(names[0], [32, 498, 71, 30]);
  assert.deepStrictEqual(mutes[0], [32, 532, 42, 56]);
  assert.deepStrictEqual(vols[0], [78, 532, 25, 180]);
  assert.ok(Math.abs(vols[11][0] + vols[11][2] - 968) <= 1);
  assert.deepStrictEqual(Array.from(M.ctx.patcher.wind.size), [1000, 736]);
});
test('Mixer layout: eight returns match the fader column in the mockup', () => {
  const M = makeMixer(RN(8), []); M.ctx.opened();
  assert.deepStrictEqual(placed(M, 'mute_')[0], [32, 532, 81, 56]);
  assert.deepStrictEqual(placed(M, 'name_')[0], [32, 498, 110, 30]);
  assert.deepStrictEqual(placed(M, 'vol_')[0], [117, 532, 25, 180]);
  assert.strictEqual(placed(M, 'vol_')[7][0] + placed(M, 'vol_')[7][2], 968);
});
test('Mixer layout: few returns get capped-width strips in the middle', () => {
  const M = makeMixer(RN(2), []); M.ctx.opened();
  assert.deepStrictEqual(placed(M, 'mute_'), [[346, 532, 121, 56], [504, 532, 121, 56]]);
  assert.deepStrictEqual(placed(M, 'name_'), [[346, 498, 150, 30], [504, 498, 150, 30]]);
  assert.deepStrictEqual(placed(M, 'vol_'), [[471, 532, 25, 180], [629, 532, 25, 180]]);
});
test('Mixer: fader follows the return volume and writes it back once', () => {
  const rets = RETS(); rets[0].volume = 0.85;
  const M = makeMixer(rets, TRKS()); M.ctx.opened();
  assert.deepStrictEqual(M.obj('vol_0').msgs.set, [0.85]);
  assert.deepStrictEqual(M.obj('vol_0').msgs.setminmax, [0, 1]);
  assert.strictEqual(M.obj('vol_3').hidden, 1);
  M.ctx.vol(0, 0.4);
  assert.deepStrictEqual(M.log.filter(x => x[0] === 'value'), [['value', 0, 0.4]]);
  assert.deepStrictEqual(M.obj('vol_0').msgs.set, [0.85], 'the echo of a drag does not move the thumb');
  const n = M.log.length;
  M.ctx.vol(0, 0.4);
  assert.strictEqual(M.log.length, n);
  const w = M.watchers.find(w => w._p === 'value' && w.path.endsWith('return_tracks 0 mixer_device volume'));
  w.cb(['value', 0.2]);
  assert.deepStrictEqual(M.obj('vol_0').msgs.set, [0.2]);
  assert.strictEqual(M.log.length, n);
  M.ctx.vol(0, 0.4);
  assert.deepStrictEqual(M.log.filter(x => x[0] === 'value'), [['value', 0, 0.4], ['value', 0, 0.4]]);
});
test('Mixer: a stale echo during a drag does not pull the fader back', () => {
  const rets = RETS(); rets[0].volume = 0.5;
  const M = makeMixer(rets, TRKS(), { holdVolume: true }); M.ctx.opened();
  M.ctx.vol(0, 0.7);
  M.ctx.vol(0, 0.9);
  const w = M.watchers.find(w => w._p === 'value' && w.path.endsWith('return_tracks 0 mixer_device volume'));
  w.cb(['value', 0.7]);
  assert.deepStrictEqual(M.obj('vol_0').msgs.set, [0.5]);
  w.cb(['value', 0.9]);
  assert.deepStrictEqual(M.obj('vol_0').msgs.set, [0.5]);
  w.cb(['value', 0.2]);
  assert.deepStrictEqual(M.obj('vol_0').msgs.set, [0.2]);
});
test('Mixer: a slow Live ramp moves the fader when it is not being dragged', () => {
  const rets = RETS(); rets[0].volume = 0.5;
  const M = makeMixer(rets, TRKS(), { holdVolume: true }); M.ctx.opened();
  const w = M.watchers.find(w => w._p === 'value' && w.path.endsWith('return_tracks 0 mixer_device volume'));
  w.cb(['value', 0.5005]);
  assert.deepStrictEqual(M.obj('vol_0').msgs.set, [0.5005]);
});
test('Mixer: a drag that never echoes stops blocking Live after a moment', () => {
  const rets = RETS(); rets[0].volume = 0.5;
  const M = makeMixer(rets, TRKS(), { holdVolume: true }); M.ctx.opened();
  M.ctx.vol(0, 0.8);
  const w = M.watchers.find(w => w._p === 'value' && w.path.endsWith('return_tracks 0 mixer_device volume'));
  w.cb(['value', 0.2]);
  assert.deepStrictEqual(M.obj('vol_0').msgs.set, [0.5]);
  M.clock.now += 250;
  w.cb(['value', 0.2]);
  assert.deepStrictEqual(M.obj('vol_0').msgs.set, [0.2]);
});
test('Mixer: a move back to the last confirmed volume is still written', () => {
  const rets = RETS(); rets[0].volume = 0.5;
  const M = makeMixer(rets, TRKS(), { holdVolume: true }); M.ctx.opened();
  M.ctx.vol(0, 0.7);
  M.ctx.vol(0, 0.5);
  assert.deepStrictEqual(M.log.filter(x => x[0] === 'value'), [['value', 0, 0.7], ['value', 0, 0.5]]);
});
test('Mixer: after returns move, the fader writes the return now in that slot', () => {
  const rets = RETS(); rets[0].volume = 0.85;
  const M = makeMixer(rets, TRKS()); M.ctx.opened();
  rets.unshift({ name: 'NEW', id: 999, volume: 0.5 });
  M.watchers.filter(w => w._p === 'return_tracks').forEach(w => w.cb(['return_tracks']));
  M.ctx.vol(0, 0.3);
  assert.strictEqual(rets[0].volume, 0.3);
  assert.deepStrictEqual(M.log.filter(x => x[0] === 'value'), [['value', 0, 0.3]]);
});
test('Mixer: a double-click resets the fader to the return default', () => {
  const rets = RETS(); rets[0].volume = 0.4; rets[0].def = 0.85;
  const M = makeMixer(rets, TRKS()); M.ctx.opened();
  M.ctx.volreset(0);
  assert.strictEqual(rets[0].volume, 0.85);
  assert.deepStrictEqual(M.obj('vol_0').msgs.set, [0.85]);
  const quiet = makeMixer([{ name: 'A-KICK', volume: 0.2, def: 0 }], []); quiet.ctx.opened();
  quiet.ctx.volreset(0);
  assert.strictEqual(quiet.returns[0].volume, 0);
});
test('Mixer layout: only re-placed when the number of returns changes', () => {
  const rets = RN(3); const M = makeMixer(rets, []); M.ctx.opened(); const n = M.sent.length; M.ctx.opened();
  assert.strictEqual(M.sent.length, n); rets.push({ name: 'NEW' }); M.ctx.opened(); assert.ok(M.sent.length > n);
});
test('Window scaling: a placed object scales from its new design rect', () => {
  const W = makeWindow([1440, 1010]); W.ctx.place('jam', 100, 10, 50, 20); W.ctx.poll();
  assert.deepStrictEqual(W.objs.jam.rect, [200, 20, 100, 40]);
  W.ctx.place('next', 0, 0, 10, 10); W.ctx.poll(); assert.deepStrictEqual(W.objs.next.rect, [0, 0, 20, 20]);
});
test('Device switches: named after the returns, spares hidden, and they work without opening the window', () => {
  const M = MIX({ visible: false }); M.ctx.init();
  assert.deepStrictEqual(M.devObj('dmute_0').msgs.text, ['KICK']); assert.strictEqual(M.devObj('dmute_3').hidden, 1);
  assert.deepStrictEqual(M.devObj('dmute_1').msgs.set, [0]); assert.deepStrictEqual(M.devObj('dmute_0').msgs.set, [1]);
  M.ctx.active(0, 0); assert.deepStrictEqual(M.log, [['mute', 0, 1]]);
  assert.deepStrictEqual(M.devObj('dmute_0').msgs.set, [0]); assert.strictEqual(M.obj('mute_0').msgs.activebgcolor.join(), OFFC);
});
test('Device switches: after returns move, a press acts on the right return', () => {
  const rets = RETS(); const M = makeMixer(rets, TRKS(), { visible: false }); M.ctx.init();
  rets.unshift({ name: 'NEW', id: 999 });
  M.watchers.filter(w => w._p === 'return_tracks').forEach(w => w.cb(['return_tracks']));
  M.ctx.active(0, 0); assert.deepStrictEqual(M.log, [['mute', 0, 1]]); assert.strictEqual(rets[0].mute, 1);
});
test('Device switches: after tracks move, PLAY and STOP still find the matching tracks', () => {
  const trks = TRKS(); const M = makeMixer(RETS(), trks, { visible: false }); M.ctx.init();
  trks.unshift({ name: 'NEW', id: 999 }); M.watchers.filter(w => w._p === 'tracks').forEach(w => w.cb(['tracks']));
  M.ctx.stop(0); assert.deepStrictEqual(M.log, [['stop_all_clips', 'live_set tracks 2'], ['stop_all_clips', 'live_set tracks 3']]);
});
test('Device switches: set the state rather than flip it, so repeats are harmless', () => {
  const M = MIX({ visible: false }); M.ctx.init();
  M.ctx.active(0, 1); M.ctx.active(1, 0); assert.deepStrictEqual(M.log, [], 'already in that state');
  M.ctx.active(1, 1); M.ctx.active(1, 1); assert.deepStrictEqual(M.log, [['mute', 1, 0]]);
});
test('Device switches: the window M and the device switch stay in sync both ways', () => {
  const M = MIX(); M.ctx.opened();
  M.ctx.mute(0); assert.deepStrictEqual(M.devObj('dmute_0').msgs.set, [0]);
  M.ctx.active(0, 1); assert.strictEqual(M.obj('mute_0').msgs.activebgcolor.join(), YELLOW);
});
test('Device switches: ignored before the device has loaded, e.g. Live restoring saved values', () => {
  const M = MIX(); M.ctx.active(0, 0); assert.deepStrictEqual(M.log, []);
});
test('Device group switches: mirror Live, work with the window closed, and set state rather than flip', () => {
  const rets = [
    { name: 'A - KICK' }, { name: 'B - SNARE' }, { name: 'C - PERC' }, { name: 'D - CYMBALS' },
    { name: 'E - BASS', mute: 1 }, { name: 'F - LV' }
  ];
  const M = makeMixer(rets, [], { visible: false }); M.ctx.init();
  assert.deepStrictEqual(M.devObj('dgroup_drums').msgs.set, [1]);
  assert.deepStrictEqual(M.devObj('dgroup_bass').msgs.set, [0]);
  assert.deepStrictEqual(M.devObj('dgroup_vox').msgs.set, [1]);
  assert.deepStrictEqual(M.devObj('dgroup_mus').msgs.set, [0]);
  M.ctx.groupactive('drums', 0);
  assert.deepStrictEqual(M.log.filter(x => x[0] === 'mute'),
    [['mute', 0, 1], ['mute', 1, 1], ['mute', 2, 1], ['mute', 3, 1]]);
  assert.deepStrictEqual(M.devObj('dgroup_drums').msgs.set, [0]);
  assert.strictEqual(M.obj('g_drums').msgs.activebgcolor.join(), OFFC);
  M.ctx.groupactive('drums', 0); assert.deepStrictEqual(M.log.filter(x => x[0] === 'mute').slice(4), [], 'already muted');
  M.ctx.groupactive('drums', 1);
  assert.deepStrictEqual(M.log.filter(x => x[0] === 'mute').slice(4),
    [['mute', 0, 0], ['mute', 1, 0], ['mute', 2, 0], ['mute', 3, 0]]);
  assert.deepStrictEqual(M.devObj('dgroup_drums').msgs.set, [1]);
  assert.strictEqual(M.obj('g_drums').msgs.activebgcolor.join(), YELLOW);
});
test('Device group switches: stay in sync with the window group button both ways', () => {
  const rets = [
    { name: 'A - KICK' }, { name: 'B - SNARE' }, { name: 'C - PERC' }, { name: 'D - CYMBALS' }
  ];
  const M = makeMixer(rets, []); M.ctx.opened();
  M.ctx.group('drums');
  assert.deepStrictEqual(M.devObj('dgroup_drums').msgs.set, [0]);
  M.ctx.groupactive('drums', 1);
  assert.strictEqual(M.obj('g_drums').msgs.activebgcolor.join(), YELLOW);
  assert.deepStrictEqual(M.devObj('dgroup_drums').msgs.set, [1]);
});
test('Device group switches: follow UNMUTE ALL and an individual M', () => {
  const rets = [
    { name: 'A - KICK', mute: 1 }, { name: 'B - SNARE', mute: 1 },
    { name: 'C - PERC', mute: 1 }, { name: 'D - CYMBALS', mute: 1 }
  ];
  const M = makeMixer(rets, [], { visible: false }); M.ctx.init();
  assert.deepStrictEqual(M.devObj('dgroup_drums').msgs.set, [0]);
  M.ctx.unmuteall();
  assert.deepStrictEqual(M.devObj('dgroup_drums').msgs.set, [1]);
  M.ctx.mute(0); M.ctx.mute(1); M.ctx.mute(2); M.ctx.mute(3);
  assert.deepStrictEqual(M.devObj('dgroup_drums').msgs.set, [0]);
});
test('Device group switches: ignored before the device has loaded', () => {
  const M = MIX(); M.ctx.groupactive('drums', 0); assert.deepStrictEqual(M.log, []);
});
test('Device group switches: a missing group resets the switch and says so', () => {
  const M = makeMixer([{ name: 'A - KICK' }], [], { visible: false }); M.ctx.init();
  M.ctx.groupactive('vox', 1);
  assert.deepStrictEqual(M.log, []);
  assert.strictEqual(M.obj('status').msgs.set[0], 'VOX: no return named LV, BV, BVS_AD-LIBS');
  assert.deepStrictEqual(M.devObj('dgroup_vox').msgs.set, [0]);
});
test('Device group switches: a stored on after ready does not unmute a partly muted group', () => {
  const rets = [
    { name: 'A - KICK' }, { name: 'B - SNARE', mute: 1 },
    { name: 'C - PERC', mute: 1 }, { name: 'D - CYMBALS' }
  ];
  const M = makeMixer(rets, [], { visible: false }); M.ctx.init();
  assert.deepStrictEqual(M.devObj('dgroup_drums').msgs.set, [1], 'lamp is on while any return is open');
  M.log.length = 0;
  // Live may recall the saved switch value after init has set ready.
  M.ctx.groupactive('drums', 1);
  assert.deepStrictEqual(M.log, [], 'already on: must not unmute the muted returns');
  assert.strictEqual(rets[1].mute, 1);
  assert.strictEqual(rets[2].mute, 1);
  M.ctx.groupactive('drums', 0);
  assert.deepStrictEqual(M.log.filter(x => x[0] === 'mute'), [['mute', 0, 1], ['mute', 3, 1]]);
});
test('A rename while stopped rescans by itself', () => {
  const L = makeLive(); assert.strictEqual(L.ctx.MAP[7], undefined);
  rename(L, 7, 'VERSE 1 JAM VOX'); assert.strictEqual(L.ctx.MAP[7].kind, 'jam');
  assert.strictEqual(L.ctx.MAP[7].sec, L.ctx.MAP[10].sec); assert.strictEqual(L.ctx.S.armed, true);
});
test('A rename while playing keeps the running sections and rescans at Stop', () => {
  const L = makeLive(); start(L, 10); L.adv(1); rename(L, 7, 'VERSE 1 JAM VOX');
  assert.strictEqual(L.ctx.MAP[7], undefined); assert.strictEqual(L.out[4], 'Scene renamed: updates at Stop');
  L.adv(40); assert.deepStrictEqual(seq(L), [10, 14]);
  L.stop(); assert.strictEqual(L.ctx.MAP[7].kind, 'jam');
});
test('A name observer reporting an unchanged name does not rescan', () => {
  const L = makeLive(); const before = L.ctx.MAP; rename(L, 10, 'VERSE 1'); assert.strictEqual(L.ctx.MAP, before);
});
test('Lamp and repeat buttons are labelled LOOP and REPEAT on the window and the device', () => {
  const raw = fs.readFileSync(path.join(__dirname, '../device/SongJamRouter.amxd'));
  const i = raw.indexOf('ptch');
  const len = raw.readUInt32LE(i + 4);
  const patcher = JSON.parse(raw.slice(i + 8, i + 8 + len).toString('utf8').replace(/\0+$/, '')).patcher;
  const boxes = [];
  const walk = p => { for (const b of p.boxes) { boxes.push(b.box); if (b.box.patcher) walk(b.box.patcher); } };
  walk(patcher);
  const byId = id => boxes.find(b => b.id === id);
  for (const id of ['jam', 'b_jam']) {
    assert.strictEqual(byId(id).text, 'LOOP');
    assert.strictEqual(byId(id).texton, 'LOOP');
    assert.ok(!byId(id).usepicture);
  }
  for (const id of ['prev', 'b_prev']) {
    assert.strictEqual(byId(id).text, 'REPEAT');
    assert.strictEqual(byId(id).texton, 'REPEAT');
    assert.ok(!byId(id).usepicture);
  }
  assert.strictEqual(byId('jam').varname, 'jam');
  assert.strictEqual(byId('song').text, 'SONG');
  assert.strictEqual(byId('m_reqjam').text, 'reqjam');
  assert.strictEqual(byId('m_prev').text, 'prev');
});
function makeFader(height = 100) {
  const out = [];
  const g = {
    inited: 0, relative_coords: null, autofill: null, size: [25, height], redraws: 0, ops: [],
    init() { this.inited++; },
    redraw() { this.redraws++; },
    set_source_rgba(...c) { this.ops.push(['color', ...c]); },
    rectangle(...r) { this.ops.push(['rect', ...r]); },
    fill() { this.ops.push(['fill']); },
  };
  const ctx = vm.createContext({ mgraphics: g, Math, outlet: (...a) => out.push(a) });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../device/fader.js'), 'utf8'), ctx);
  return { ctx, g, out };
}
test('Fader: starts drawing, and a drag emits a clamped value', () => {
  const F = makeFader();
  assert.strictEqual(F.g.inited, 1);
  assert.strictEqual(F.g.relative_coords, 0);
  assert.strictEqual(F.g.autofill, 0);
  F.ctx.onclick(0, -20);
  F.ctx.ondrag(0, 25, 1);
  F.ctx.ondrag(0, 400, 1);
  assert.deepStrictEqual(F.out, [[0, 1], [0, 0.75], [0, 0]]);
});
test('Fader: mouse-up and a nudge after double-click do not overwrite the reset', () => {
  const F = makeFader();
  F.ctx.onclick(0, 40);
  F.out.length = 0;
  F.ctx.ondrag(0, 10, 0);
  assert.deepStrictEqual(F.out, []);
  F.ctx.ondblclick();
  assert.deepStrictEqual(F.out, [[1, 'bang']]);
  F.ctx.ondrag(0, 10, 1);
  F.ctx.ondrag(0, 10, 0);
  assert.deepStrictEqual(F.out, [[1, 'bang']]);
  F.ctx.ondrag(0, 50, 1);
  assert.deepStrictEqual(F.out, [[1, 'bang'], [0, 0.5]]);
});
test('Fader: set and setminmax redraw without sending a value', () => {
  const F = makeFader();
  const drawn = F.g.redraws;
  F.ctx.set(0.4);
  F.ctx.setminmax(0, 1);
  F.ctx.set(2);
  assert.ok(F.g.redraws > drawn);
  assert.deepStrictEqual(F.out, []);
  F.g.ops = [];
  F.ctx.paint();
  assert.deepStrictEqual(F.g.ops.filter(o => o[0] === 'color').map(o => o.slice(1)), [[0.2, 0.2, 0.2, 1], [0.45, 0.62, 0.78, 1]]);
  assert.deepStrictEqual(F.g.ops.filter(o => o[0] === 'rect')[1].slice(1), [0, 0, 25, 100]);
});
test('Window faders, title, and lamps match the agreed layout', () => {
  const raw = fs.readFileSync(path.join(__dirname, '../device/SongJamRouter.amxd'));
  const i = raw.indexOf('ptch');
  const len = raw.readUInt32LE(i + 4);
  const patcher = JSON.parse(raw.slice(i + 8, i + 8 + len).toString('utf8').replace(/\0+$/, '')).patcher;
  const boxes = [];
  const walk = p => { for (const b of p.boxes) { boxes.push(b.box); if (b.box.patcher) walk(b.box.patcher); } };
  walk(patcher);
  const byId = id => boxes.find(b => b.id === id);
  const vol = byId('vol_0');
  assert.strictEqual(vol.maxclass, 'jsui');
  assert.strictEqual(vol.filename, 'fader.js');
  assert.strictEqual(vol.border, 0);
  assert.strictEqual(vol.parameter_enable, 0);
  assert.deepStrictEqual(vol.presentation_rect, [78, 532, 25, 180]);
  assert.strictEqual(byId('m_vol_0').text, 'vol 0 $1');
  assert.strictEqual(byId('m_vol_0_reset').text, 'volreset 0');
  assert.strictEqual(byId('vol_11').maxclass, 'jsui');
  assert.strictEqual(byId('play_0'), undefined);
  assert.strictEqual(byId('stop_0'), undefined);
  assert.strictEqual(byId('mute_0').text, 'M');
  assert.deepStrictEqual(byId('mute_0').presentation_rect, [32, 532, 42, 56]);
  assert.deepStrictEqual(byId('name_0').presentation_rect, [32, 498, 71, 30]);
  assert.strictEqual(byId('title').fontsize, 40);
  assert.deepStrictEqual(byId('title').presentation_rect, [32, 18, 936, 50]);
  assert.strictEqual(byId('g_drums').text, 'DRUMS');
  assert.strictEqual(byId('g_drums').fontsize, 16);
  assert.deepStrictEqual(byId('g_drums').presentation_rect, [720, 78, 118, 42]);
  assert.deepStrictEqual(byId('g_bass').presentation_rect, [850, 78, 118, 42]);
  assert.deepStrictEqual(byId('g_mus').presentation_rect, [720, 128, 118, 42]);
  assert.deepStrictEqual(byId('g_vox').presentation_rect, [850, 128, 118, 42]);
  assert.strictEqual(byId('m_g_drums').text, 'group drums');
  assert.strictEqual(byId('m_g_vox').text, 'group vox');
  assert.strictEqual(byId('mix_q_metro').text, 'metro 10');
  assert.strictEqual(byId('mix_q_metro').varname, 'mix_q_metro', 'getnamed needs varname, not only the box id');
  assert.strictEqual(byId('mix_q_defer').text, 'defer');
  assert.strictEqual(byId('m_mix_tick').text, 'tick');
  assert.strictEqual(byId('m_mix_q_on'), undefined, 'metro is armed from mixer.js, not on device load');
  const tickLine = patcher.lines.find(l => l.patchline.source[0] === 'm_mix_tick');
  assert.deepStrictEqual(tickLine.patchline.destination, ['big', 10], 'tick skips the shared command deferlow');
  assert.ok(byId('win_js').text.includes(' g_drums'));
  assert.strictEqual(byId('val_0').fontsize, 44);
  assert.strictEqual(byId('val_2').fontsize, 26);
  assert.strictEqual(byId('val_3').fontsize, 28);
  assert.strictEqual(byId('val_3').presentation_rect[3], 42);
  assert.deepStrictEqual(byId('val_4').textcolor, [1, 0.67, 0.25, 1]);
  assert.deepStrictEqual(byId('cap_0').textcolor, [0.78, 0.78, 0.78, 1]);
  assert.strictEqual(byId('card_router').border, 1);
  assert.deepStrictEqual(byId('card_router').bordercolor, [0.28, 0.28, 0.3, 1]);
  assert.deepStrictEqual(byId('card_router').bgcolor, [0.135, 0.135, 0.145, 1]);
  assert.deepStrictEqual(byId('card_mixer').bgcolor, [0.11, 0.11, 0.12, 1]);
  assert.deepStrictEqual(byId('card_mixer').bgfillcolor_color, [0.11, 0.11, 0.12, 1]);
  assert.strictEqual(byId('prev').text, 'REPEAT');
  assert.deepStrictEqual(byId('song').presentation_rect, [32, 78, 332, 92]);
  assert.strictEqual(byId('song').fontsize, 40);
  assert.deepStrictEqual(byId('jam').presentation_rect, [376, 78, 332, 92]);
  assert.strictEqual(byId('jam').fontsize, 40);
  assert.strictEqual(byId('mix_head'), undefined);
  assert.deepStrictEqual(byId('status').presentation_rect, [32, 474, 936, 20]);
  assert.deepStrictEqual(byId('unmute_all').presentation_rect, [720, 176, 248, 36]);
  assert.strictEqual(byId('unmute_all').fontsize, 14);
  assert.strictEqual(byId('m_unmute_all').text, 'unmuteall');
  assert.ok(byId('win_js').text.includes(' unmute_all'));
  assert.strictEqual(byId('win_js').numinlets, 3, 'poll/place, Section text, Next text');
  assert.deepStrictEqual(byId('val_0').presentation_rect, [142, 188, 570, 56]);
  const bigLines = byId('big').patcher.lines;
  const wired = (src, inlet) => bigLines.some(l =>
    l.patchline.source[0] === src && l.patchline.destination[0] === 'win_js' && l.patchline.destination[1] === inlet);
  assert.ok(wired('m_poll', 0));
  assert.ok(wired('mix_js', 0));
  assert.ok(wired('in_0', 1), 'Section text mirrors into win_js');
  assert.ok(wired('in_2', 2), 'Next text mirrors into win_js');
  const win = byId('win_js').text;
  assert.ok(win.includes(' vol_0 '));
  assert.ok(win.includes(' vol_11'));
  assert.ok(!win.includes('mix_head'));
  assert.deepStrictEqual(byId('b_song').presentation_rect, [6, 6, 47, 30]);
  assert.deepStrictEqual(byId('b_jam').presentation_rect, [56, 6, 46, 30]);
  // Device-view group mutes: compact 2x2 under the two-line status (left of return switches).
  assert.deepStrictEqual(byId('val_status').presentation_rect, [108, 90, 188, 40]);
  assert.strictEqual(byId('val_status').fontsize, 10);
  const groups = [
    ['drums', 'DRUMS', 'DRUMS Group Active', [108, 132, 92, 16]],
    ['bass', 'BASS', 'BASS Group Active', [204, 132, 92, 16]],
    ['mus', 'MUS', 'MUS Group Active', [108, 152, 92, 16]],
    ['vox', 'VOX', 'VOX Group Active', [204, 152, 92, 16]],
  ];
  for (const [id, label, longname, rect] of groups) {
    const b = byId('b_dgroup_' + id);
    assert.strictEqual(b.text, label);
    assert.strictEqual(b.texton, label);
    assert.strictEqual(b.mode, 1, 'live.text mode 1 outputs 0/1; mode 0 would bang');
    assert.strictEqual(b.varname, 'dgroup_' + id, 'getnamed needs varname, not only the box id');
    assert.strictEqual(b.parameter_enable, 1);
    assert.deepStrictEqual(b.presentation_rect, rect);
    const p = b.saved_attribute_attributes.valueof;
    assert.strictEqual(p.parameter_shortname, label);
    assert.strictEqual(p.parameter_longname, longname);
    assert.strictEqual(byId('m_dgroup_' + id).text, 'groupactive ' + id + ' $1');
    const line = patcher.lines.find(l => l.patchline.source[0] === 'm_dgroup_' + id);
    assert.deepStrictEqual(line.patchline.destination, ['mix_cmd_defer', 0]);
  }
  // Existing MIDI parameter names / UNMUTE ALL position must match main.
  assert.strictEqual(byId('b_dmute_0').varname, 'dmute_0');
  assert.strictEqual(byId('b_dmute_0').saved_attribute_attributes.valueof.parameter_shortname, 'Return 1');
  assert.strictEqual(byId('b_unmute_all').saved_attribute_attributes.valueof.parameter_shortname, 'Unmute All');
  assert.deepStrictEqual(byId('b_unmute_all').presentation_rect, [304, 142, 128, 20]);
  assert.strictEqual(patcher.openrect[3], 169);
  assert.strictEqual(patcher.devicewidth, 436);
});
test('Device view: every presentation control fits Live\'s fixed 169 px height', () => {
  const raw = fs.readFileSync(path.join(__dirname, '../device/SongJamRouter.amxd'));
  const i = raw.indexOf('ptch');
  const len = raw.readUInt32LE(i + 4);
  const patcher = JSON.parse(raw.slice(i + 8, i + 8 + len).toString('utf8').replace(/\0+$/, '')).patcher;
  assert.strictEqual(patcher.openrect[3], 169);
  const HEIGHT = 169;
  const presented = patcher.boxes
    .map(b => b.box)
    .filter(b => b.presentation && b.presentation_rect);
  assert.ok(presented.length > 20, 'expected the device-view controls');
  for (const b of presented) {
    const [x, y, w, h] = b.presentation_rect;
    assert.ok(y >= 0, `${b.id} y=${y}`);
    assert.ok(y + h <= HEIGHT, `${b.id} bottom ${y + h} exceeds ${HEIGHT}`);
    assert.ok(x + w <= patcher.devicewidth + 1e-9, `${b.id} right edge past device width`);
  }
  // Group 2x2 sits under status and left of the return column; no overlap with status.
  const status = presented.find(b => b.id === 'val_status');
  const drums = presented.find(b => b.id === 'b_dgroup_drums');
  assert.ok(status.presentation_rect[1] + status.presentation_rect[3] <= drums.presentation_rect[1]);
  assert.ok(drums.presentation_rect[0] + drums.presentation_rect[2] <= 304);
});
test('Device view: long router status messages fit in the two-line status box', () => {
  const raw = fs.readFileSync(path.join(__dirname, '../device/SongJamRouter.amxd'));
  const i = raw.indexOf('ptch');
  const len = raw.readUInt32LE(i + 4);
  const patcher = JSON.parse(raw.slice(i + 8, i + 8 + len).toString('utf8').replace(/\0+$/, '')).patcher;
  const status = patcher.boxes.map(b => b.box).find(b => b.id === 'val_status');
  const [, , boxW, boxH] = status.presentation_rect;
  const font = status.fontsize || 10;
  assert.strictEqual(boxH, 40, 'two-line status height');
  assert.strictEqual(boxW, 188);
  // Ableton Sans at 10pt: ~0.55em average advance; use 6px/char as a conservative overestimate.
  const pxPerChar = (6 * font) / 10;
  const lineH = font + 2; // comment line box with a little leading
  const linesAvail = Math.floor(boxH / lineH);
  assert.ok(linesAvail >= 2, `need two lines, got ${linesAvail}`);
  const msgs = [
    'SCENES CHANGED: stop, check, RESCAN',
    'Synced mid-play: relaunch for exact timing',
    'Scene renamed: updates at Stop',
    'UNMUTE ALL queued',
    'Stopped: launch a scene',
    'DEVICE OFF: launch already queued',
  ];
  for (const msg of msgs) {
    const need = Math.ceil((msg.length * pxPerChar) / boxW);
    assert.ok(need <= linesAvail, `"${msg}" needs ${need} lines in ${boxW}x${boxH}`);
  }
});
