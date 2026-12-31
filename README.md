# Song/Jam Router (Max for Live)

Quantised SONG/JAM scene router. It works in any set whose scenes follow the naming rules below. **Not performance-ready until the checks below pass in Ableton.** The logic has only been tested against a simulated Live (`node test/simulate.js`). The device has never been loaded in Live.

## Files
- `device/SongJamRouter.amxd`: the device (MIDI effect)
- `device/big_window.js`: scales the main window's contents. It has no Live API access
- `device/mixer.js`: the mixer's logic (lower half of the main window, and the device's return switches)
- `device/song_jam_router.js`: the router's logic. The naming rules are described at the top
- `tools/build_device.py`: regenerates the `.amxd`. Only needed to change the patch layout
- `test/simulate.js`: logic tests against a fake Live

## Scene naming
The router builds its section list from scene names at load and on RESCAN; there is nothing to configure per project. Case and punctuation are ignored: `INTRO (BUILD)`, `INTRO-BUILD` and `intro_build` are the same name.

| Scene name | Role |
|---|---|
| `VERSE 1` | SONG scene. Any name works; song order is the order of SONG scenes in the set |
| `VERSE 1 JAM` / `VERSE-1-JAM` | That section's default JAM. Optional |
| `VERSE-1-JAM-2`, `CHORUS-3-JAM-DRUM-AND-BASS` | Alternative JAMs: followed when launched by hand. With no plain `… JAM`, the topmost JAM is the default |
| `OUTRO 2 [8]` | A trailing `[N]` sets the scene's length in bars. Without it, the longest clip is used |
| `SONG: SUPERFLY` | Sets the displayed song title for the sections below it. Never launched |
| `_VOX SAMPLES` | Ignored: a leading `_` keeps a scene out of the song order |

Every named scene without a leading `_` is a section, so prefix sample, FX and other non-section scenes with `_`. Blank scenes and dividers with no letters or digits (`*`, `---`) are ignored. In a section with no JAM, a LOOP press is refused with `No JAM for this section`. Names may repeat: every SONG scene is its own section, so a copied `CHORUS 1` plays again in its place in scene order. Each JAM belongs to the nearest SONG scene with its name, the one below on a tie, so keep a JAM next to its SONG scene. A JAM with no SONG scene of that name disarms the router and names the problem scene.

## How it works
1. Each section's length is in beats, counted from the bar line where it launched.
2. About 1 beat before the boundary (0.5 s minimum), the script calls `Scene.fire`.
3. Global Quantization is held at 1 Bar, so Live launches on the next bar line. Live does the launching, so the timing comes from Live's audio engine and not from Max's timer.
4. `Scene.is_triggered` going 1 then 0 confirms the launch and restarts the bar count.

Nothing touches the current clips until that fire, so a mode change can't restart anything. Live Set changes are only made from a deferred 50 ms tick, never from a notification, which Live forbids.

### What the docs confirm and what they don't
| Item | Status |
|---|---|
| `Scene.fire`, `Scene.is_triggered`, `Song.clip_trigger_quantization`, `Track.playing_slot_index`, `Track.fired_slot_index` exist | Documented |
| No Live Set changes from notifications; no Live API on the high-priority thread | Documented |
| LiveAPI needs `live.thisdevice` before use | Documented |
| `Scene.fire` obeys Global Quantization | **Not documented**: test 1 |
| `is_triggered` goes 1 then 0 at the launch | **Assumed from "scene is blinking"**: test 2 |
| Launching a scene while stopped starts the transport and gives a usable state | **Assumed**, with a fallback that reads playing slots: test 3 |
| Song time is in quarter notes in non-4/4 meters | **Assumed**; only matters if you aren't in 4/4 |
| After reload, a still-blinking scene (and/or `fired_slot_index`) means the launch is still pending | **Assumed**; confirmed against the simulator, needs a check in Live |
| `is_triggered` dropping without that scene in `playing_slot_index` means the launch was cancelled | **Assumed**; simulator models Stop All Clips / dropped fires this way |

### Assumptions that could cause a wrong transition
- **Section length.** With no lengths supplied, each scene uses its longest clip. A long pad or a clip longer than the section gives the wrong length. Check the console table, and add a `[N]` bars tag to the scene name where it's wrong.
- **Clip launch settings.** A clip with its own launch quantization launches off the boundary. The scan warns about this, and about Gate/Toggle/Repeat modes and Legato. It cannot read Follow Actions, so keep those off.
- **One meter for the whole set.** The bar grid assumes one time signature from bar 1. Scene time signatures trigger a warning.
- **Scene names.** Sections come from the naming rules above. Any change to the scene list disarms the router until you stop and press RESCAN, or undo. A rename rescans by itself when stopped; while playing, the status shows `Scene renamed: updates at Stop` and the rescan happens at Stop. A scene that should be ignored but lacks the `_` becomes a section, so check the console's section list.

## Install
1. Copy `device/SongJamRouter.amxd`, `device/song_jam_router.js`, `device/big_window.js`, `device/mixer.js` and `device/fader.js` into one folder in your User Library.
2. Drag the device onto a MIDI track. It passes MIDI through unchanged, so any spare MIDI track is fine, but don't put it on a track you might delete.
3. Click the device's Edit button, click **Freeze** in the Max toolbar, and save. This embeds the JS files, so the device no longer needs them separately.
4. In the Max editor window, open Window > Max Console and read the scan table: `ROUTER song INTRO | scene 4 'INTRO' | 16 bars (auto) | n clips`. Check that every scene name and bar count is right, and clear every `ROUTER WARN`.
5. To change lengths, add or edit a `[N]` tag in the scene name. It takes effect when the transport is stopped.

The device sets Global Quantization to 1 Bar on load, and again before any launch if it has changed.

## MIDI mapping
1. Press Cmd+M.
2. Click **TOGGLE**, press your controller button, then press Cmd+M again.
3. Do the same for SONG, LOOP, CANCEL, REPEAT and NEXT if you want them. SONG and LOOP select a mode directly, so pressing one twice changes nothing.

TOGGLE is a press-to-trigger button, so the device always holds the true state and a pedal can't drift out of sync with it. Use a **momentary** pedal or a note. A latching pedal only triggers on every second press, because only its "on" value registers.

## Song title
Name any scene `SONG: <title>`, and the device and large window show the title. `SONG: SUPERFLY` shows `SUPERFLY`. It's display only: the router never launches that scene, and a missing title shows `--`. Renaming that scene updates the display straight away. A scene newly given the tag is picked up at the next rescan, which a rename while stopped triggers. A set can hold several songs, each starting with its own `SONG:` scene: the display shows the title of the nearest tagged scene above the current section, keeps it after Stop, and shows the first title before anything has played. To change the tag, edit `TITLE_TAG` in the JS.

## Lamps and window
- The current mode's lamp is lit solid. A requested mode blinks until it launches, then goes solid and the old one goes dark.
- Lamp colours are the most common scene colour across the song and JAM scenes, read at scan and printed to the Max Console as `ROUTER lamp colours`. To set them by hand, use `SONG_COLOR` / `JAM_COLOR` in the JS.
- **OPEN WINDOW** opens one large always-on-top window: the router on top (title, SONG, LOOP, Section, Next, Bars left, CANCEL, REPEAT, NEXT) and the mixer below it. MIDI mapping is done on the device's buttons, and these also drive the window.
- **Resizing:** drag the window's edge and the contents scale to fit, including text size. Live fixes the device strip's height, so only the large window resizes.

## Mixer
The lower half of the main window has one strip per return track, up to 12, named after the return without its send letter ("A - KICK" shows as "KICK"). The name sits above an M button, with a fader beside them. The fader sets that return's volume in Live, in steel blue so it stays distinct from the yellow mute button, and M mutes the return. Volume and mute are separate. The strips come from the running set through the Live API, so there's nothing to configure. `mixer.js` is separate from the router and receives only the current scene number. It reads the tracks once when the device loads, so the mute buttons work without opening the window. The faders are drawn in the window, so they are not MIDI-mappable. A drag follows the mouse, a double-click returns that return to its default volume (0 dB), and moving the fader in Live moves the window one.

| Control | What it does |
|---|---|
| **M** | Mutes the return track. Yellow while playing, grey while muted |
| **Fader** | Sets the return track's volume. 25px wide, steel blue so it stays distinct from the yellow M. Drag follows the mouse. Double-click resets it to the return's default, 0 dB. Follows the fader in Live, including automation |
| **UNMUTE ALL** | Unmutes every return track in the mixer. Follows Live's Global Quantization (the same setting PLAY's clip launches use): press early and it waits for the next boundary so a drop stays on the beat. The wait is intentional; the unmute itself is fired slightly early from a short metro so it is not one tick late. Immediate when the transport is stopped or quantization is None. A second press while queued is ignored. The button blinks yellow while queued, and the status line shows `UNMUTE ALL queued`. Stopping the transport while queued unmutes immediately. In the large window it sits under the four group buttons (not in the mixer card). Also in the device view, under the return switches, where it can be MIDI-mapped |
| **DRUMS, BASS, MUS, VOX** | A 2×2 block to the right of LOOP, level with SONG and LOOP. DRUMS and BASS on top, MUS and VOX below, with UNMUTE ALL under them. Each mutes or unmutes a group of returns by name. Yellow while any return in the group is open, grey when all of them are muted. Also in the device view, as a compact 2×2 under the status text (left of the return switches), where they can be MIDI-mapped |

- **MIDI mapping mutes:** the device view has an on/off switch per return track, named after it, beside the main controls. Map these with Cmd+M, because Live can't map controls in a separate window. Yellow means the return is playing and grey means muted, like Live's track activators. One press of a note or button flips it, and the switches stay in sync with the window's M buttons and work with the window closed. Each mapping follows a position, not a return track, so if you add, remove or reorder returns, check your mappings.
- **Layout:** the strips share the mixer's width, up to a maximum strip width, centred. The name uses the strip's width. M sits under the name, to the left of a 25px fader. The window's size never changes by itself; it scales when you resize it. Reopening it refreshes track names.
- **Group mutes:** DRUMS is KICK, SNARE, PERC and CYMBALS. BASS is BASS. MUS is KEYS, SYNTHS, GTR, STRINGS + BRASS and FX. VOX is LV, BV and BVS_AD-LIBS (exact name match after stripping the send letter; "BV LEAD" is not included). BV and BVS_AD-LIBS both count so sets named either way work; finding either means the other is not reported missing. Names ignore case and the return's send letter, so "A - KICK" is in DRUMS and "C - BVS_AD-LIBS" / "C-BVS_AD-LIBS" both match BVS_AD-LIBS (underscore and hyphen stay). Every return of that name is included. One press mutes every open return in the group. The next press, once they are all muted, opens them again. A missing name is skipped. Individual M and group mutes are instant; only UNMUTE ALL is quantised. The status line names missing returns when the device loads, cut short if the line would run into UNMUTE ALL, including after the window is resized, and again if you press a group that has none of its returns. A long song title is cut to the title line. Long Section and Next labels in the large window shrink their font to fit the box beside the groups, and return to the normal size when the text is short again. In the large window, UNMUTE ALL sits under those four group buttons (not in the mixer card), so the mixer status line can use the full width. The same four group switches sit in the device view as a compact 2×2 under the status text, left of the return switches, inside Live's fixed 169 px height; the device's UNMUTE ALL stays under the return switches. Yellow means any return in the group is playing and grey means all are muted. They match that lamp state rather than flipping every return: a stored on value recalled when a set loads cannot unmute a partly muted group. A controller release cannot double-toggle, and they stay in sync with the window buttons, M, UNMUTE ALL and Live with the window closed. Existing return-switch and UNMUTE ALL parameter names are unchanged.
- **Unmatched returns:** the mixer's status line lists returns with no audio track of the same name.
- **Mutes persist:** they stay on through scene changes and are saved with the set, so a forgotten mute silently kills that return.
- **Stopping every track:** the router sees nothing playing at the next boundary and returns to waiting, so you'd need to launch a scene.

## Behaviour decisions
- **Toggle press:** requests the other mode. A second press before the boundary cancels it, as does CANCEL.
- **Too-late presses:** once the launch has fired (last beat or so), it can't be recalled. A toggle press then applies to the incoming section and shows `LOCKED: X, then switch`. A press within 0.15 s of a JAM boundary waits one more loop rather than risk landing a bar late.
- **NEXT:** launches the next green scene at the next bar line. It's ignored if a launch is already locked.
- **REPEAT** (beside NEXT): plays the current section again when it ends, instead of moving on, with its full count. It shows as `(repeat)` under Next, and a second press cancels it. It's used up by that one repeat. The most recent press wins between REPEAT and SONG or LOOP. In a JAM it relaunches the JAM at the end of its loop, which normally sounds the same as letting it loop. After a launch is locked, a press shows `Too late: launch already locked`.
- **END:** `OUTRO 2` keeps playing and looping; the router doesn't stop anything. The final stop is yours. SONG is refused from `OUTRO-2-JAM` because there's no next section, so it stays in JAM.
- **Stop:** clears everything. Nothing fires until a mapped scene is launched. Pressing Play with clips resuming gives a best-guess sync with a warning.
- **Manual launches:** launching a mapped scene is followed. A `_` scene is ignored and the song clock keeps running. Launching individual clips is not tracked.
- **Stop All Clips:** detected at the boundary; the router returns to waiting rather than bringing the band back in. If a launch is already queued (scene blinking), Stop All Clips clears that pending launch as well.
- **Alternative JAMs:** launch `CHORUS-3-JAM-DRUM-AND-BASS` or `INTRO-JAM-1` by hand and it counts as that section's JAM. To make one the default, rename it to the plain `<NAME> JAM`.

### Device off or reload during a queued launch
Turning the device off, or saving/reloading it, does not cancel a `Scene.fire` that Live has already accepted. Behaviour:

| Action | Router (scene launch) | Mixer (UNMUTE ALL) |
|---|---|---|
| **Device off** while a launch is queued | Live still launches the already-fired scene. The router keeps the pending record and shows `DEVICE OFF: launch already queued`. It will not fire anything new until the device is on again. | The queued unmute is **cancelled**. Mute has no Live-side pending fire, so off must drop the queue, blink, status and metro. |
| **Reload / re-init** (save device, freeze, or `live.thisdevice` bang) while a scene is blinking | The router restores the pending launch from `Scene.is_triggered` (or `Track.fired_slot_index`), remembers the playing scene, and must **not** call `fire` on what is already playing. When the blink clears, it only adopts the scene if a track's `playing_slot_index` matches; a cancelled blink goes back to waiting / the previous section. | A re-init clears any queued unmute so the UI cannot show a stale `UNMUTE ALL queued` with no metro. |

Deleting the device is unchanged: Live still runs any scene fire it already accepted, and there is no device left to follow it or to serve a queued UNMUTE ALL.

Still needs confirming in Live:
- A blinking scene after device save/reload still reports `is_triggered` / `fired_slot_index` the way the simulator assumes.
- Stop All Clips clears both playing and triggered slots before the bar line.
- Whether `is_triggered` / `fired_slot_index` can clear a tick or two before `playing_slot_index` updates on a real launch (the router keeps the commit for a short grace; confirm the launch is still adopted, not marked cancelled).

## Manual test plan
Use a copy of the set, with a click on or audible clips, and the Max Console open. **Tests 1 and 2 decide whether this design holds. Stop if either fails.**

1. **Quantised launch.** Launch `INTRO`. Let it advance to `VERSE 1`. The launch must land exactly on the bar line that ends the section, with no flam or early entry.
2. **Bar count.** After test 1, watch Bars count down and confirm Section/Next change exactly at the launch. If Next stays on `LOCKED`, or the status says `Launch unconfirmed`, `is_triggered` isn't behaving as assumed.
3. **Start from stopped.** Stop. Launch `INTRO` from stopped and confirm the display follows. Repeat with Play.
4. **SONG > LOOP > SONG.** In `CHORUS 1`, press mid-section. It must finish the section, go to `CHORUS-1-JAM`, and loop at least twice with no re-launch. Press again; it must finish the loop and go to `VERSE INTERLUDE`, then auto-advance.
5. **Change of mind.** Press twice, and press then CANCEL. It should carry on as if nothing happened.
6. **Late press.** Press on the last beat of a green section (after `LOCKED`) and confirm the next section follows `then switch`. Press at the very end of a JAM loop.
7. **Manual.** Launch a mapped scene, a `_` scene and `CHORUS-3-JAM-DRUM-AND-BASS` by hand during playback. Press NEXT and REPEAT repeatedly.
8. **Stops.** Stop mid-section, and try Stop All Clips.
9. **Set changes.** Insert a scene (status must show `SCENES CHANGED`), undo, then RESCAN. Also load a different set and reopen this one.
10. **Mapping.** Test your actual pedal: one action per press, including holding it down.
11. **Lamps and window.** Confirm the lamp colours match the clips, that blinking works, and that the window stays on top and clicks work. Resize it small, large, tall and wide, including during playback, and confirm buttons still click and a transition still lands on time. Close and reopen it mid-song and confirm it shows current values and the transition still lands on time.
12. **Mixer.** Open the window and confirm one strip per return, the name above M, and no play or stop buttons. Try 1, 3 and 12 returns: strips stay centred and nothing overlaps the router. Drag a fader and confirm the return's volume in Live follows while you drag, and that moving the Live fader moves the window one. Confirm the two rounded panels sit behind the controls and don't block clicks. During playback, try a return mute, and confirm a transition still lands on time with the window open.
13. **VOX and UNMUTE ALL.** With returns named LV and BVS_AD-LIBS (or BV), press VOX and confirm both mute and unmute together. Mute several returns, start the transport with Global Quantization at 1 Bar, press UNMUTE ALL a beat early: the button should blink and status show `UNMUTE ALL queued`, then every return should unmute on the next bar line without a noticeable lag after the hit. Press again while queued: the queue should stay armed. Stop while queued and confirm it unmutes immediately. With the transport stopped, UNMUTE ALL should unmute at once. M and the group buttons should still mute instantly. With the window closed, map and press the device's DRUMS/BASS/MUS/VOX switches (under the status text) and confirm they match the window buttons, stay yellow/grey with Live, do not unmute a partly muted group when a saved on value is recalled, and do not fire a second toggle on controller release or when reloading the set. In the large window, confirm UNMUTE ALL sits under the four group buttons, not in the mixer card.
14. **Full run.** Play the whole song at gig tempo with your audio interface and any other devices running, using LOOP on at least three sections. Then save the set, reopen it, and run it again.

## Limitations
- `OUTRO 2` and `OUTRO-2-JAM` are 42 beats, or 10.5 bars in 4/4, so the scan warns about them. A switch between them lands on the bar line after the 10.5-bar point.
- The simulator encodes my assumptions about Live, so passing it doesn't prove behaviour in Ableton.
- A launch misses its bar line only if Live's main thread stalls for over 0.5 s (typically 1 beat) around a boundary. The launch then lands one bar late, and the status shows `LATE`. Closing plug-in windows and heavy UI work reduces this risk.
- Saving the device, or a preset load, reinitialises it mid-song. If a scene is still blinking, the pending launch is restored; otherwise it syncs from playing slots and may warn. Relaunch a scene if the bar count looks wrong.
- A launch that has fired can't be cancelled from the device. If Live drops it (Stop All Clips, or the blink clears with nothing playing that scene), the router forgets the pending launch instead of adopting it.
- **UNMUTE ALL timing.** Mute has no Live-side quantization (unlike clip fire), so the mixer writes unmute itself. A previous 50 ms tick that only ran after the boundary had passed could land about a tick late and clip the start of a drop. The mixer now arms a 10 ms `defer` metro (`mix_q_metro`, with a real `varname` so `getnamed` can find it) only while queued, starts and stops it with `message(1)` / `message(0)` against the patch's `metro 10`, fires about `UNMUTE_LEAD_MS` (20 ms in `device/mixer.js`) before the boundary, and skips per-return mute reads on the fire path. A press after that early fire is ignored until the served boundary has passed (stop, jump, or loop wrap clear the lock; stop or quantization None while queued do not set the lock). Remaining error is roughly the lead plus one short tick, Live's `current_song_time` update grain, and main-thread defer latency — estimate on the order of tens of milliseconds, not sample-accurate; raise `UNMUTE_LEAD_MS` if the drop still feels late, lower it if bleed before the hit is too obvious. Bar quantizations follow the current meter; note-value quantizations use fixed quarter-note lengths.
