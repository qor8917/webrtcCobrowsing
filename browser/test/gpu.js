import fs from 'node:fs';
// the reason to skip outside the cobrowse-browser-gpu image on an NVIDIA host
export const skip = !(fs.existsSync('/dev/nvidia0') && fs.existsSync('/usr/lib/x86_64-linux-gnu/gstreamer-1.0/libgstwaylanddisplaysrc.so')) && 'needs the GPU image';
