#!/usr/bin/env python3
"""Generate device/SongJamRouter.amxd (a Max MIDI Effect) from the patch description below."""
import json, struct, pathlib

OUT = pathlib.Path(__file__).resolve().parent.parent / "device" / "SongJamRouter.amxd"
WIDTH = 300  # main section; the device is wider, to fit the mute buttons
# Live's device view is fixed at DEVICE_HEIGHT px tall. Group switches sit under the
# status text in the middle column; return switches and UNMUTE ALL keep their main layout.
DEVICE_HEIGHT = 169
DEVICE_WIDTH = 436
FONT = "Ableton Sans Medium Regular"  # the font in Ableton's own device template
boxes, lines = [], []


def add(box_id, **attrs):
    boxes.append({"box": {"id": box_id, **attrs}})


def obj(box_id, text, inlets, outlets, x, y, outlettype=None, varname=None):
    attrs = dict(
        maxclass="newobj",
        text=text,
        numinlets=inlets,
        numoutlets=outlets,
        outlettype=outlettype or [""] * outlets,
        patching_rect=[x, y, 150, 22],
    )
    # getnamed looks up varname, not the JSON box id. Set it when JS must find the object.
    if varname is not None:
        attrs["varname"] = varname
    add(box_id, **attrs)


def msg(box_id, text, x, y):
    add(
        box_id,
        maxclass="message",
        text=text,
        numinlets=2,
        numoutlets=1,
        outlettype=[""],
        patching_rect=[x, y, 80, 22],
    )


def wire(src, dst, src_out=0, dst_in=0):
    lines.append(
        {"patchline": {"source": [src, src_out], "destination": [dst, dst_in]}}
    )


def button(
    box_id,
    label,
    longname,
    short,
    rect,
    patch_x,
    fontsize=10.0,
    varname=None,
    mode=0,
    **extra,
):
    add(
        box_id,
        maxclass="live.text",
        text=label,
        texton=label,
        mode=mode,
        numinlets=1,
        numoutlets=2,
        outlettype=["", ""],
        parameter_enable=1,
        fontname=FONT,
        fontsize=fontsize,
        varname=varname or short.lower(),
        patching_rect=[patch_x, 300, 60, 20],
        presentation=1,
        presentation_rect=rect,
        saved_attribute_attributes={
            "valueof": {
                "parameter_enum": ["val1", "val2"],
                "parameter_longname": longname,
                "parameter_mmax": 1,
                "parameter_shortname": short,
                "parameter_type": 2,
            }
        },
        **extra,
    )


def label(box_id, text, rect, y, size=10.0):
    add(
        box_id,
        maxclass="comment",
        text=text,
        numinlets=1,
        numoutlets=0,
        fontname=FONT,
        fontsize=size,
        patching_rect=[500, y, 200, 20],
        presentation=1,
        presentation_rect=rect,
    )


WINDOW_BG = [0.09, 0.09, 0.09, 1.0]
WHITE, GREY = [1.0, 1.0, 1.0, 1.0], [0.6, 0.6, 0.6, 1.0]


def text(box_id, value, rect, y, size, color, **extra):
    add(
        box_id,
        maxclass="comment",
        text=value,
        numinlets=1,
        numoutlets=0,
        fontname=FONT,
        fontsize=size,
        textcolor=color,
        varname=box_id,
        patching_rect=[800, y, 200, 20],
        presentation=1,
        presentation_rect=rect,
        **extra,
    )


def big_button(box_id, value, rect, x, size, m, patch_y=300, **extra):
    add(
        box_id,
        maxclass="live.text",
        text=value,
        texton=value,
        mode=0,
        numinlets=1,
        numoutlets=2,
        outlettype=["", ""],
        parameter_enable=0,
        fontname=FONT,
        fontsize=size,
        varname=box_id,
        patching_rect=[x, patch_y, 80, 20],
        presentation=1,
        presentation_rect=rect,
        **extra,
    )
    msg("m_" + box_id, m, x, patch_y + 40)
    wire(box_id, "m_" + box_id)
    wire("m_" + box_id, "out")


# Painted by device/fader.js: steel blue on a dark track, distinct from the yellow mute.
FADER_W, FADER_GAP = 25, 4


def window_slider(box_id, rect, x, index):
    """A vertical fader in the floating window.

    A jsui, not live.slider. live.slider does not follow the mouse in this window, and a
    plain slider cannot see a double-click. fader.js drags like the old slider and a
    double-click asks mixer.js to restore the return's default volume.
    """
    add(
        box_id,
        maxclass="jsui",
        filename="fader.js",
        numinlets=1,
        numoutlets=2,
        outlettype=["", "bang"],
        border=0,
        bgcolor=[0.2, 0.2, 0.2, 1],
        parameter_enable=0,
        varname=box_id,
        patching_rect=[x, 600, FADER_W, 80],
        presentation=1,
        presentation_rect=rect,
    )
    msg("m_" + box_id, f"vol {index} $1", x, 690)
    msg("m_" + box_id + "_reset", f"volreset {index}", x, 720)
    wire(box_id, "m_" + box_id, 0)
    wire(box_id, "m_" + box_id + "_reset", 1)
    wire("m_" + box_id + "_reset", "mix_js")
    wire("m_" + box_id, "out")


def window_patcher(width, height, x=200.0, y=120.0):
    return {
        "fileversion": 1,
        "appversion": {
            "major": 9,
            "minor": 1,
            "revision": 5,
            "architecture": "x64",
            "modernui": 1,
        },
        "classnamespace": "box",
        "rect": [x, y, float(width), float(height)],
        "openinpresentation": 1,
        "bgcolor": WINDOW_BG,
        "editing_bgcolor": WINDOW_BG,
        "locked_bgcolor": WINDOW_BG,
        "toolbarvisible": 0,
        "statusbarvisible": 0,
        "default_fontsize": 12.0,
        "default_fontname": FONT,
        "boxes": boxes,
        "lines": lines,
    }


def scaling(width, height, names, x):
    """Scales the named objects with the window. Starts when the window is first opened.

    win_js has three inlets: 0 = poll/place, 1 = Section text (same as val_0), 2 = Next text
    (same as val_2). The label inlets mirror the router so font fit never reads a comment.
    """
    msg("m_win_on", "1", x, 60)
    obj("win_metro", "metro 150", 2, 1, x, 95, ["bang"])
    obj("win_defer", "deferlow", 1, 1, x, 125)
    msg("m_poll", "poll", x, 155)
    obj("win_js", f"js big_window.js {width} {height} " + " ".join(names), 3, 1, x, 185)
    wire("in_cfg", "m_win_on")
    wire("m_win_on", "win_metro")
    wire("win_metro", "win_defer")
    wire("win_defer", "m_poll")
    wire("m_poll", "win_js")


WINDOW_W, WINDOW_H = 1000, 736
CARD_BG = [0.135, 0.135, 0.145, 1.0]
# A step darker than the router card, still above the window, so the two panels separate.
MIXER_BG = [0.11, 0.11, 0.12, 1.0]
CARD_BORDER = [0.28, 0.28, 0.3, 1.0]
CAPTION = [0.78, 0.78, 0.78, 1.0]
AMBER = [1.0, 0.67, 0.25, 1.0]


def card(box_id, rect, y, fill=None):
    """A rounded panel behind a group of controls. "background" puts it in Max's background
    layer: without it Max can draw the panel over the controls and hide them."""
    fill = CARD_BG if fill is None else fill
    add(
        box_id,
        maxclass="panel",
        numinlets=1,
        numoutlets=0,
        bgcolor=fill,
        bgfillcolor_type="color",
        bgfillcolor_color=fill,
        rounded=12,
        border=1,
        bordercolor=CARD_BORDER,
        ignoreclick=1,
        background=1,
        varname=box_id,
        patching_rect=[1000, y, 100, 40],
        presentation=1,
        presentation_rect=rect,
    )


def inlet(box_id, x):
    add(box_id, maxclass="inlet", numinlets=0, numoutlets=1, outlettype=[""], patching_rect=[x, 10, 30, 30])


def big_view():
    """The main window: the router on top, the mixer below. Built with its own box and line lists."""
    global boxes, lines
    outer_boxes, outer_lines = boxes, lines
    boxes, lines = [], []

    # Inlet order follows x position: pcontrol, window setup, the router's 7 displays, the
    # current scene for the mixer, then mixer commands from the device view.
    inlet("in_pc", 10)
    inlet("in_cfg", 60)
    for i in range(7):
        inlet(f"in_{i}", 110 + i * 50)
    inlet("in_scene", 460)
    inlet("in_cmd", 510)
    add("out", maxclass="outlet", numinlets=1, numoutlets=0, patching_rect=[10, 400, 30, 30])
    msg("m_cfg", 'presentation 1, topmost 1, title "Song Jam Router"', 60, 60)
    obj("thispatcher", "thispatcher", 1, 2, 60, 95, ["", ""])
    wire("in_cfg", "m_cfg")
    wire("m_cfg", "thispatcher")

    # ---- router card ----
    card("card_router", [12, 10, 976, 446], 20)
    card("card_mixer", [12, 466, 976, 258], 70, MIXER_BG)
    # Title spans the card. The group mutes sit beside LOOP, below this line.
    text("title", "--", [32, 18, 936, 50], 195, 40.0, WHITE)
    wire("in_6", "title")
    # SONG and LOOP leave the right side for the 2x2 group mutes, which share their height.
    big_button("song", "SONG", [32, 78, 332, 92], 10, 40.0, "reqsong")
    big_button("jam", "LOOP", [376, 78, 332, 92], 100, 40.0, "reqjam")
    obj("route", "route song jam", 3, 3, 110, 95)
    wire("in_5", "route")
    wire("route", "song", 0)
    wire("route", "jam", 1)
    # Bars left sits near NEXT (26pt), not at the section's 44pt, so the count does not compete.
    # Value width stops short of the group column so long names do not draw over UNMUTE ALL.
    rows = [("Section", 188, 44, 56, 0), ("Next", 250, 26, 38, 2), ("Bars left", 296, 28, 42, 3)]
    for cap, y, size, h, i in rows:
        text(f"cap_{i}", cap.upper(), [32, y + 10, 110, 22], 40 + i * 25, 12.0, CAPTION)
        text(f"val_{i}", "--", [142, y, 570, h], 52 + i * 25, size, WHITE)
        wire(f"in_{i}", f"val_{i}")
    # Mode (outlet 1) is shown by the lit lamp, so it goes nowhere.
    # Warnings leave the caption grey: amber, not the caption colour.
    text("val_4", "", [32, 358, 936, 28], 170, 15.0, AMBER)
    wire("in_4", "val_4")
    big_button("cancel", "CANCEL", [32, 394, 304, 50], 190, 20.0, "cancel")
    big_button("prev", "REPEAT", [348, 394, 304, 50], 370, 20.0, "prev")
    big_button("next", "NEXT", [664, 394, 304, 50], 280, 20.0, "next")
    router_names = ["card_router", "title", "song", "jam", "cancel", "prev", "next",
                    "cap_0", "val_0", "cap_2", "val_2", "cap_3", "val_3", "val_4"]

    # ---- mixer card ----
    # mixer.js hides unused strips and spreads the rest across the card. Its layout constants
    # (AREA_X, AREA_W, ROWS) must match the rects here.
    obj("mix_js", "js mixer.js", 1, 1, 1210, 190)
    msg("m_opened", "opened", 1210, 60)
    msg("m_mix_on", "1", 1300, 60)
    obj("mix_metro", "metro 200", 2, 1, 1300, 95, ["bang"])
    obj("mix_defer", "deferlow", 1, 1, 1300, 125)
    msg("m_mix_poll", "poll", 1300, 155)
    wire("in_cfg", "m_opened")
    wire("m_opened", "mix_js")
    wire("in_cfg", "m_mix_on")
    wire("m_mix_on", "mix_metro")
    wire("mix_metro", "mix_defer")
    wire("mix_defer", "m_mix_poll")
    wire("m_mix_poll", "mix_js")
    wire("in_scene", "mix_js")
    wire("in_cmd", "mix_js")

    # No MIXER heading. Status uses the full mixer width now that UNMUTE ALL lives with the groups.
    text("status", "", [32, 474, 936, 20], 280, 12.0, GREY)
    mixer_names = ["card_mixer", "status"]
    strip_w, gap = (936 - 11 * 8) / 12, 8
    for i in range(12):
        x = round(32 + i * (strip_w + gap))
        w = round(strip_w)
        bw = w - FADER_W - FADER_GAP
        text(f"name_{i}", "--", [x, 498, w, 30], 300 + i * 25, 12.0, WHITE, textjustification=1)
        big_button(f"mute_{i}", "M", [x, 532, bw, 56], 1400 + i * 100, 18.0, f"mute {i}", 500)
        window_slider(f"vol_{i}", [x + bw + FADER_GAP, 532, FADER_W, 180], 1400 + i * 100, i)
        mixer_names += [f"name_{i}", f"mute_{i}", f"vol_{i}"]
    # Group mutes: a 2x2 to the right of LOOP, top aligned with SONG and LOOP.
    # DRUMS BASS
    # MUS   VOX
    # UNMUTE ALL spans both columns underneath (router card, not the mixer card).
    groups = [
        ("g_drums", "DRUMS", "group drums", [720, 78, 118, 42]),
        ("g_bass", "BASS", "group bass", [850, 78, 118, 42]),
        ("g_mus", "MUS", "group mus", [720, 128, 118, 42]),
        ("g_vox", "VOX", "group vox", [850, 128, 118, 42]),
    ]
    for i, (box_id, label, message, rect) in enumerate(groups):
        big_button(box_id, label, rect, 2000 + i * 80, 16.0, message, 40)
        mixer_names.append(box_id)
    big_button("unmute_all", "UNMUTE ALL", [720, 176, 248, 36], 2700, 14.0, "unmuteall", 500)
    mixer_names.append("unmute_all")

    scaling(WINDOW_W, WINDOW_H, router_names + mixer_names, 400)
    wire("mix_js", "win_js")  # "place" messages for the strips (inlet 0)
    # Same Section/Next messages the comments get, for font fitting without getattr("text").
    wire("in_0", "win_js", 0, 1)
    wire("in_2", "win_js", 0, 2)

    # Mixer buttons reach mixer.js directly; only the router's buttons use the outlet.
    mixer_msgs = {"m_" + n for n in mixer_names}
    lines[:] = [l for l in lines
                if not (l["patchline"]["source"][0] in mixer_msgs and l["patchline"]["destination"][0] == "out")]
    for m in sorted(mixer_msgs):
        if any(b["box"]["id"] == m for b in boxes):
            wire(m, "mix_js")

    sub = window_patcher(WINDOW_W, WINDOW_H)
    boxes, lines = outer_boxes, outer_lines
    return sub


# MIDI passes through untouched.
obj("midiin", "midiin", 1, 1, 20, 20, ["int"])
obj("midiout", "midiout", 1, 0, 20, 50)
wire("midiin", "midiout")

# Startup, device on/off and the 50 ms scheduler tick. deferlow moves the tick off the
# high-priority scheduler thread, where the Live API cannot be used.
obj("thisdevice", "live.thisdevice", 1, 3, 200, 20, ["bang", "int", "int"])
msg("m_init", "init", 200, 60)
msg("m_on", "1", 290, 60)
obj("metro", "metro 50", 2, 1, 290, 95, ["bang"])
obj("defer", "deferlow", 1, 1, 290, 125)
msg("m_tick", "tick", 290, 155)
obj("p_enabled", "prepend enabled", 1, 1, 400, 60)
obj("p_mix_enabled", "prepend enabled", 1, 1, 520, 60)
obj("js", "js song_jam_router.js", 1, 8, 200, 230)
wire("thisdevice", "m_init")
wire("thisdevice", "m_on")
wire("m_on", "metro")
wire("metro", "defer")
wire("defer", "m_tick")
wire("m_tick", "js")
wire("m_init", "js")
wire("thisdevice", "p_enabled", 1)
wire("p_enabled", "js")
# Mixer also sees device on/off so a queued UNMUTE ALL is cancelled when the device is off.
wire("thisdevice", "p_mix_enabled", 1)
wire("p_mix_enabled", "mix_cmd_defer")

# Device view. Each button sends a bang on press, which drives a single js message.
button("b_song", "SONG", "Request Song", "Song", [6, 6, 47, 30], 20, 14.0)
button("b_jam", "LOOP", "Request Loop", "Loop", [56, 6, 46, 30], 100, 14.0)
button("b_toggle", "TOGGLE", "Song Jam Toggle", "Toggle", [6, 39, 96, 18], 180)
button("b_cancel", "CANCEL", "Cancel Pending", "Cancel", [6, 60, 96, 18], 260)
# Repeats the current section. The message is still "prev" inside the code.
# REPEAT at 9pt fits this 46px button; the window button is the same word at 20pt.
button("b_prev", "REPEAT", "Repeat Section", "Repeat", [6, 81, 46, 18], 660, 9.0)
button("b_next", "NEXT", "Manual Next", "Next", [56, 81, 46, 18], 340)
button("b_rescan", "RESCAN", "Rescan Set", "Rescan", [6, 149, 96, 18], 420)
for b, m, x in [
    ("b_song", "reqsong", 20),
    ("b_jam", "reqjam", 100),
    ("b_toggle", "toggle", 180),
    ("b_cancel", "cancel", 260),
    ("b_next", "next", 340),
    ("b_prev", "prev", 660),
    ("b_rescan", "rescan", 420),
]:
    msg("m_" + m, m, x, 340)
    wire(b, "m_" + m)
    wire("m_" + m, "js")

# js sends "set <text>" to each value comment, and "song|jam <attr> r g b a" to the lamps.
obj("route", "route song jam", 3, 3, 20, 270)
wire("js", "route", 5)
wire("route", "b_song", 0)
wire("route", "b_jam", 1)

rows = [
    ("Section", 22, 12.0),
    ("Mode", 40, 10.0),
    ("Next", 56, 10.0),
    ("Bars", 72, 10.0),
]
for i, (name, y, size) in enumerate(rows):
    label("cap_" + name, name, [108, y, 44, 18], 20 + i * 25)
    label("val_" + name, "--", [150, y, WIDTH - 154, 18], 20 + i * 25 + 12, size)
    wire("js", "val_" + name, i)
# Two-line status (40px): long router messages wrap here. Group 2x2 sits just below.
label("val_status", "Loading", [108, 90, WIDTH - 112, 40], 150)
wire("js", "val_status", 4)
label("val_title", "--", [108, 2, WIDTH - 112, 20], 175, 14.0)
wire("js", "val_title", 6)

# Main window (router and mixer): a subpatcher opened by pcontrol. It lives inside the device,
# so freezing needs no extra files. Its buttons have parameter_enable 0, so the mappable
# controls stay the ones in the device view. Its mixer runs from device load, so the device
# switches work with the window closed.
button("b_window", "OPEN WINDOW", "Open Window", "Window", [6, 104, 96, 40], 500)
add(
    "big",
    maxclass="newobj",
    text="p BigView",
    numinlets=11,
    numoutlets=1,
    outlettype=[""],
    patching_rect=[20, 400, 300, 22],
    patcher=big_view(),
)
msg("m_open", "open", 500, 340)
obj("pcontrol", "pcontrol", 1, 1, 500, 370)
obj("t_open", "t b b", 1, 2, 590, 340, ["bang", "bang"])
obj("defer_open", "deferlow", 1, 1, 590, 370)
wire("b_window", "t_open")
wire(
    "t_open", "defer_open", 0
)  # right outlet fires first: open, then configure the window
wire("t_open", "m_open", 1)
wire("m_open", "pcontrol")
wire("pcontrol", "big")
wire("defer_open", "big", 0, 1)
for i in range(7):
    wire("js", "big", i, i + 2)
wire("js", "big", 7, 9)  # current scene, for the mixer
wire("big", "js")

# MIDI-mappable on/off switches, one per return track: on (yellow) = return playing, off (grey)
# = muted. Live can only map parameters in the device view, and maps notes and buttons onto
# on/off switches natively, so one press is one change. mixer.js names them after the returns,
# hides spares and mirrors Live's mute state. Commands reach it via deferlow, so a
# MIDI-mapped press is never treated as a notification.
YELLOW, OFF_GREY, LIGHT_GREY = (
    [1.0, 0.85, 0.0, 1.0],
    [0.3, 0.3, 0.3, 1.0],
    [0.75, 0.75, 0.75, 1.0],
)
SWITCH_COLORS = {
    "activebgoncolor": YELLOW,
    "bgoncolor": YELLOW,
    "activetextoncolor": [0.0, 0.0, 0.0, 1.0],
    "textcolor": [0.0, 0.0, 0.0, 1.0],
    "activebgcolor": OFF_GREY,
    "bgcolor": OFF_GREY,
    "activetextcolor": LIGHT_GREY,
    "textoffcolor": LIGHT_GREY,
}
obj("mix_cmd_defer", "deferlow", 1, 1, 900, 400)
wire("mix_cmd_defer", "big", 0, 10)
msg("m_mix_init", "init", 900, 340)
wire("thisdevice", "m_mix_init")
wire("m_mix_init", "mix_cmd_defer")
# Quantised UNMUTE ALL: mixer.js arms this metro only while a unmute is queued (no idle
# load). Mute has no Live-side quantisation, unlike clip fire, so the mixer schedules the
# write itself. Use defer (not deferlow) and skip the shared command deferlow so the fire
# path is one low-priority hop; LiveAPI still cannot run on the high-priority scheduler.
# varname is required: getnamed does not see the JSON box id.
obj("mix_q_metro", "metro 10", 2, 1, 1050, 95, ["bang"], varname="mix_q_metro")
obj("mix_q_defer", "defer", 1, 1, 1050, 125)
msg("m_mix_tick", "tick", 1050, 155)
wire("mix_q_metro", "mix_q_defer")
wire("mix_q_defer", "m_mix_tick")
wire("m_mix_tick", "big", 0, 10)
for i in range(12):
    col, row = i % 2, i // 2
    button(
        f"b_dmute_{i}",
        "--",
        f"Return {i + 1} Active",
        f"Return {i + 1}",
        [WIDTH + 4 + col * 66, 4 + row * 23, 62, 20],
        900 + i * 70,
        9.0,
        varname=f"dmute_{i}",
        mode=1,
        **SWITCH_COLORS,
    )
    msg(f"m_dmute_{i}", f"active {i} $1", 900 + i * 70, 340)
    wire(f"b_dmute_{i}", f"m_dmute_{i}")
    wire(f"m_dmute_{i}", "mix_cmd_defer")
# Group mutes: compact 2x2 under the status text in the middle column (left of the return
# switches). On/off switches like dmute_*: on (yellow) = any return in the group playing,
# off = all muted. mode 1 outputs 0/1; mixer.js sets the mute state (groupactive), so a
# release or a set-load cannot double-toggle. varname is required: getnamed does not see
# the JSON box id.
DEVICE_GROUPS = [
    ("drums", "DRUMS", "DRUMS Group Active"),
    ("bass", "BASS", "BASS Group Active"),
    ("mus", "MUS", "MUS Group Active"),
    ("vox", "VOX", "VOX Group Active"),
]
# Under the 40px status (ends y=130); ends at y=168 inside DEVICE_HEIGHT.
GROUP_X0, GROUP_Y0, GROUP_W, GROUP_H, GROUP_GAP = 108, 132, 92, 16, 4
for i, (gid, label, longname) in enumerate(DEVICE_GROUPS):
    col, row = i % 2, i // 2
    button(
        f"b_dgroup_{gid}",
        label,
        longname,
        label,
        [
            GROUP_X0 + col * (GROUP_W + GROUP_GAP),
            GROUP_Y0 + row * (GROUP_H + GROUP_GAP),
            GROUP_W,
            GROUP_H,
        ],
        1800 + i * 70,
        9.0,
        varname=f"dgroup_{gid}",
        mode=1,
        **SWITCH_COLORS,
    )
    msg(f"m_dgroup_{gid}", f"groupactive {gid} $1", 1800 + i * 70, 340)
    wire(f"b_dgroup_{gid}", f"m_dgroup_{gid}")
    wire(f"m_dgroup_{gid}", "mix_cmd_defer")
# Unmutes every return, under the return switches (same place as on main). MIDI-mappable.
button("b_unmute_all", "UNMUTE ALL", "Unmute All Returns", "Unmute All", [WIDTH + 4, 142, 128, 20], 1740, 9.0)
msg("m_dunmute_all", "unmuteall", 1740, 340)
wire("b_unmute_all", "m_dunmute_all")
wire("m_dunmute_all", "mix_cmd_defer")

# Debugging: prints every device button's raw output to the Max Console, as "BUTTON b_song: 1",
# to check that one press (mouse, key or MIDI) sends exactly one message. Set to False to remove.
DEBUG_BUTTONS = True
if DEBUG_BUTTONS:
    for n, b in enumerate([b["box"]["id"] for b in boxes if b["box"]["id"].startswith("b_")]):
        obj("print_" + b, f"print BUTTON_{b}", 1, 0, 20 + n * 60, 1000)
        wire(b, "print_" + b)

patcher = {
    "fileversion": 1,
    "appversion": {
        "major": 9,
        "minor": 1,
        "revision": 5,
        "architecture": "x64",
        "modernui": 1,
    },
    "classnamespace": "box",
    "rect": [100.0, 100.0, 760.0, 480.0],
    "openrect": [0.0, 0.0, float(DEVICE_WIDTH), float(DEVICE_HEIGHT)],
    "openinpresentation": 1,
    "default_fontsize": 10.0,
    "default_fontname": FONT,
    "devicewidth": float(DEVICE_WIDTH),
    "title": "Song Jam Router",
    # Same structure as Ableton's Max MIDI Effect template. Max's freeze and project code
    # expects it, and fails with "a project without a name..." if it's missing.
    "project": {
        "version": 1,
        "creationdate": 3590052786,
        "modificationdate": 3590052786,
        "viewrect": [0.0, 0.0, 300.0, 500.0],
        "autoorganize": 1,
        "hideprojectwindow": 1,
        "showdependencies": 1,
        "autolocalize": 0,
        "contents": {"patchers": {}},
        "layout": {},
        "searchpath": {},
        "detailsvisible": 0,
        "amxdtype": 1835887981,  # "mmmm": MIDI effect
        "readonly": 0,
        "devpathtype": 0,
        "devpath": ".",
        "sortmode": 0,
        "viewmode": 0,
    },
    "boxes": boxes,
    "lines": lines,
    "dependency_cache": [],
    "latency": 0,
    "autosave": 0,
}
body = json.dumps({"patcher": patcher}, indent="\t").encode("utf8") + b"\n\0"
data = (
    b"ampf"
    + struct.pack("<I", 4)
    + b"mmmm"
    + b"meta"
    + struct.pack("<I", 4)
    + struct.pack("<I", 0)
    + b"ptch"
    + struct.pack("<I", len(body))
    + body
)
OUT.write_bytes(data)
print(f"wrote {OUT} ({len(data)} bytes)")
