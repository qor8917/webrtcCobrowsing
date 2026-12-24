"""Chrome's screen and its encoder in one GStreamer pipeline; frames stay in GPU memory until they are H.264.

usage: pipeline.py WIDTH HEIGHT  (started by ../compositor.js)
stdout: "ready <wayland socket>" once Chrome can connect
stdin, one JSON per line: {"size": [w, h]} resizes the screen, {"dest": [host, port]} starts encoding to that RTP port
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
    return Gst.Caps.from_string(f'video/x-raw(memory:CUDAMemory),width={w},height={h},framerate=24/1')


Gst.init(None)
# Encoder settings follow stream.js ffmpegArgs (the reasons are there): constant quality capped at 1.5Mbps with a
# 500kbit burst, a keyframe every 24 frames = 1s, no added latency. The profile is what server/janus.js announces.
pipe = Gst.parse_launch(
    f'waylanddisplaysrc name=src render-node={nvidia_node()} cuda-device-id=0 ! capsfilter name=size ! valve name=valve drop=true'
    ' ! nvh264enc preset=p4 tune=ultra-low-latency zerolatency=true rc-mode=vbr const-quality=28 max-bitrate=1500'
    ' vbv-buffer-size=500 gop-size=24 ! video/x-h264,profile=constrained-baseline'
    ' ! rtph264pay pt=96 mtu=1200 config-interval=-1 aggregate-mode=zero-latency ! udpsink name=udp sync=false async=false')
size, valve, udp = (pipe.get_by_name(n) for n in ('size', 'valve', 'udp'))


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
os._exit(0)  # not a clean teardown: nothing outlives this process
