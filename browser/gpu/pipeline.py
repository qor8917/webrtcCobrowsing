"""Chrome's screen and its encoder in one GStreamer pipeline; frames stay in GPU memory until they are H.264.

usage: pipeline.py WIDTH HEIGHT  (started by ../compositor.js)
stdout: "ready <wayland socket>" once Chrome can connect
stdin, one JSON per line: {"size": [w, h]} resizes the screen, {"dest": [host, port]} starts encoding to that RTP port,
{"kbps": n} changes the most it sends,
{"mouse": ["down"|"move"|"up", x, y]}, {"wheel": [x, y, dy]} (pixels), {"keys": [[evdev code, pressed], ...]},
{"touch": [["down"|"move", id, x, y], ["up", id], ["cancel"]]} (0-1)
"""
import glob
import json
import os
import sys
import threading

import gi

gi.require_version('Gst', '1.0')
from gi.repository import Gst


def nvidia_node():
    # a laptop also has the integrated GPU's node, and the numbering varies: pick by PCI vendor
    for path in sorted(glob.glob('/sys/class/drm/renderD*/device/vendor')):
        node = '/dev/dri/' + path.split('/')[4]
        with open(path) as f:
            if f.read().strip() == '0x10de' and os.path.exists(node):
                return node
    sys.exit('no NVIDIA render node in /dev/dri')


def caps(w, h):
    return Gst.Caps.from_string(f'video/x-raw(memory:CUDAMemory),width={w},height={h},framerate=60/1')


Gst.init(None)
# Constant quality: spend only what the picture needs. Capped at 1.5Mbps (a customer's link also carries the 1Mbps call),
# with a burst of a third of a second on top. On a weak link the server lowers the cap (server/quality.js).
# A keyframe every 60 frames = 1s: a viewer whose packet loss NACK couldn't repair stays frozen until the next one. The profile is what server/janus.js announces.
pipe = Gst.parse_launch(
    f'waylanddisplaysrc name=src render-node={nvidia_node()} cuda-device-id=0 ! capsfilter name=size ! valve name=valve drop=true'
    ' ! nvh264enc name=enc preset=p4 tune=ultra-low-latency zerolatency=true rc-mode=vbr const-quality=28 max-bitrate=1500'
    ' vbv-buffer-size=500 gop-size=60 ! video/x-h264,profile=constrained-baseline'
    ' ! rtph264pay pt=96 mtu=1200 config-interval=-1 aggregate-mode=zero-latency ! udpsink name=udp sync=false async=false')
size, valve, enc, udp = (pipe.get_by_name(n) for n in ('size', 'valve', 'enc', 'udp'))


def watch():
    bus = pipe.get_bus()
    while True:
        m = bus.timed_pop_filtered(Gst.CLOCK_TIME_NONE, Gst.MessageType.ERROR | Gst.MessageType.EOS | Gst.MessageType.APPLICATION)
        if m.type == Gst.MessageType.APPLICATION:
            s = m.get_structure()
            if s.get_name() == 'wayland.src':
                print('ready', s.get_string('WAYLAND_DISPLAY'), flush=True)
            continue
        print('pipeline:', m.parse_error() if m.type == Gst.MessageType.ERROR else 'ended', file=sys.stderr, flush=True)
        os._exit(1)


src = pipe.get_by_name('src').get_static_pad('src')


def inject(event):  # e.g. 'TouchUp, id=(uint)0': the plugin's own upstream events
    src.send_event(Gst.Event.new_custom(Gst.EventType.CUSTOM_UPSTREAM, Gst.Structure.new_from_string(event)))


def mouse(phase, x, y):
    inject(f'MouseMoveAbsolute, pointer_x=(double){float(x)}, pointer_y=(double){float(y)}')
    if phase != 'move':
        inject(f'MouseButton, button=(uint)272, pressed=(boolean){"true" if phase == "down" else "false"}')  # BTN_LEFT


def wheel(x, y, dy):
    mouse('move', x, y)
    inject(f'MouseAxis, x=(double)0.0, y=(double){dy * 1.2}')  # a notch is 100px in a browser, 120 here


def touch(op, finger=0, x=0, y=0):
    if op == 'cancel':
        inject('TouchCancel')
    elif op == 'up':
        inject(f'TouchUp, id=(uint){int(finger)}')
    else:
        name = 'TouchDown' if op == 'down' else 'TouchMotion'
        inject(f'{name}, id=(uint){int(finger)}, x=(double){float(x)}, y=(double){float(y)}')


size.set_property('caps', caps(int(sys.argv[1]), int(sys.argv[2])))
threading.Thread(target=watch, daemon=True).start()
pipe.set_state(Gst.State.PLAYING)
for line in sys.stdin:  # ends when the agent goes away
    m = json.loads(line)
    if 'size' in m:
        size.set_property('caps', caps(*m['size']))
    if 'dest' in m:
        udp.set_property('host', m['dest'][0])
        udp.set_property('port', m['dest'][1])
        valve.set_property('drop', False)
    if 'kbps' in m:
        enc.set_property('max-bitrate', m['kbps'])
        enc.set_property('vbv-buffer-size', m['kbps'] // 3)
    if 'mouse' in m:
        mouse(*m['mouse'])
    if 'wheel' in m:
        wheel(*m['wheel'])
    for code, pressed in m.get('keys', ()):
        inject(f'KeyboardKey, key=(uint){int(code)}, pressed=(boolean){"true" if pressed else "false"}')
    for op in m.get('touch', ()):
        touch(*op)
os._exit(0)  # not a clean teardown: nothing outlives this process
