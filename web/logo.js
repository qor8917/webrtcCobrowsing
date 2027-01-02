// The logo: two handsets hooked into each other, one for each side of a call. Drawn in 3D by the device itself
// (a small ray marcher, no library). Without WebGL, or with reduced motion, the still picture stays. scripts/logo.mjs makes the pictures.
const VERT = 'attribute vec2 p; void main() { gl_Position = vec4(p, 0., 1.); }';
const FRAG = `precision highp float;
uniform vec2 size; uniform vec3 turn; uniform float apart; uniform float aa;
mat2 rot(float a) { float c = cos(a), s = sin(a); return mat2(c, -s, s, c); }
// a smooth arc open to the right, swelling towards both ends: a handset
float handset(vec3 p) {
  p.y = abs(p.y);
  const float A = 2.25; const float R = .9;
  vec2 e = vec2(cos(3.14159 - A), sin(3.14159 - A)) * R;
  float ang = atan(p.y, -p.x);
  float arc = ang < A ? length(vec2(length(p.xy) - R, p.z)) : length(p - vec3(e, 0.));
  return (arc - .25 - .11 * smoothstep(.9, A, min(ang, A))) * .9;
}
vec3 pa(vec3 p) { p.x += .46 + apart; p.x = -p.x; p.yz = rot(.785) * p.yz; return p; }
vec3 pb(vec3 p) { p.x -= .46 + apart; p.yz = rot(-.785) * p.yz; return p; }
vec3 world(vec3 p) { p.xy = rot(turn.z) * p.xy; p.yz = rot(turn.x) * p.yz; p.xz = rot(turn.y) * p.xz; return p; }
vec2 map(vec3 p) { p = world(p); float a = handset(pa(p)), b = handset(pb(p)); return a < b ? vec2(a, 0.) : vec2(b, 1.); }
vec3 normal(vec3 p) { vec2 e = vec2(.002, -.002); return normalize(e.xyy * map(p + e.xyy).x + e.yyx * map(p + e.yyx).x + e.yxy * map(p + e.yxy).x + e.xxx * map(p + e.xxx).x); }
// a studio: a wide light above, a narrow one at the side
float studio(vec3 r) { return smoothstep(.55, .95, r.y) * .9 + smoothstep(.80, .97, dot(r, normalize(vec3(-.8, .35, .5)))) * .8 + .12 * smoothstep(-.2, .6, r.y); }
vec4 shade(vec2 uv) {
  vec3 o = vec3(uv * 1.0, 6.), d = normalize(vec3(uv * .16, -1.));
  float t = 3.5; vec2 h;
  for (int i = 0; i < 72; i++) { h = map(o + d * t); if (h.x < .001 || t > 9.) break; t += h.x * .9; }
  if (t > 9. || h.x > .02) return vec4(0.);
  vec3 p = o + d * t, n = normal(p), l = normalize(vec3(-.45, .8, .6)), r = reflect(d, n);
  vec3 deep = mix(vec3(.008, .03, .30), vec3(0., .10, .08), h.y), base = mix(vec3(.012, .10, .74), vec3(.0, .42, .22), h.y), high = mix(vec3(.05, .25, 1.), vec3(.04, .66, .38), h.y);
  float diff = dot(n, l) * .5 + .5, sh = 1., s = .06;
  for (int i = 0; i < 18; i++) { float m = map(p + n * .02 + l * s).x; sh = min(sh, 7. * m / s); s += clamp(m, .04, .2); if (sh < .01 || s > 2.4) break; }
  sh = mix(.45, 1., clamp(sh, 0., 1.));
  float ao = 1.; for (int i = 1; i < 5; i++) { float k = float(i) * .09; ao -= (k - map(p + n * k).x) * .7 / float(i); }
  ao = clamp(ao, .25, 1.);
  float f = .04 + .96 * pow(1. - max(dot(n, -d), 0.), 5.);
  vec3 c = mix(deep, base, smoothstep(.1, .65, diff * sh)); c = mix(c, high, smoothstep(.62, 1., diff * sh) * .75);
  c *= mix(.55, 1., ao);
  c += vec3(1.) * studio(r) * (.16 + f) * sh * ao + high * f * .35;
  c += pow(max(dot(r, l), 0.), 90.) * .7 * sh;
  c = c / (1. + c * .12);
  return vec4(pow(clamp(c, 0., 1.), vec3(1. / 2.2)), 1.);
}
void main() {
  vec4 sum = vec4(0.);
  for (int y = 0; y < 3; y++) for (int x = 0; x < 3; x++) {
    if (float(x) >= aa || float(y) >= aa) continue;
    vec2 px = gl_FragCoord.xy + (vec2(float(x), float(y)) + .5) / aa - .5;
    sum += shade((px * 2. - size) / min(size.x, size.y) * 1.0);
  }
  gl_FragColor = sum / (aa * aa);
}`;

export function painter(canvas, { aa = 2, keep = false } = {}) {
  const gl = canvas.getContext('webgl', { alpha: true, premultipliedAlpha: true, antialias: false, preserveDrawingBuffer: keep });
  if (!gl) return null;
  const prog = gl.createProgram();
  for (const [type, src] of [[gl.VERTEX_SHADER, VERT], [gl.FRAGMENT_SHADER, FRAG]]) {
    const s = gl.createShader(type);
    gl.shaderSource(s, src); gl.compileShader(s);
    if (keep && !gl.getShaderParameter(s, gl.COMPILE_STATUS)) console.log(gl.getShaderInfoLog(s));
    gl.attachShader(prog, s);
  }
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return null;
  gl.useProgram(prog);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0); gl.bindAttribLocation(prog, 0, 'p');
  gl.vertexAttribPointer(gl.getAttribLocation(prog, 'p'), 2, gl.FLOAT, false, 0, 0);
  const at = n => gl.getUniformLocation(prog, n), [size, turn, apart, aaAt] = ['size', 'turn', 'apart', 'aa'].map(at);
  return ({ turn: a, apart: gap }, fine = aa) => {
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.uniform2f(size, canvas.width, canvas.height); gl.uniform3f(turn, ...a); gl.uniform1f(apart, gap); gl.uniform1f(aaAt, fine);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  };
}

// ---- how it moves: a whole turn, in which the two slacken and pull tight again, then a rest
export const TURN = 2400, EVERY = 7000;
const REST = [0, 0, .7];
export function pose(ms, ringing = false) {
  const t = ringing ? ms % TURN : ms % EVERY;
  if (!ringing && t >= TURN) return { turn: REST, apart: 0, rest: true, left: EVERY - t };
  const k = t / TURN, eased = ringing ? k : k < .5 ? 8 * k ** 4 : 1 - (2 - 2 * k) ** 4 / 2;
  const slack = Math.sin(Math.PI * k) ** 2;
  return { turn: [slack * .35, REST[1] + eased * 2 * Math.PI, REST[2]], apart: -.2 * slack, rest: false };
}

// <span class="logo"> holds the still picture; the moving one takes its place once it is drawn.
export function mountLogo(box, { ringing = false } = {}) {
  let img = box.querySelector('img'); // there already where the logo must not wait for this script
  if (!img) box.append(img = Object.assign(document.createElement('img'), { src: '/logo.png', alt: '' }));
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const canvas = document.createElement('canvas');
  canvas.setAttribute('aria-hidden', 'true');
  let draw = null, start = null, last = 0, slow = 0, fine = 2, over = false;
  const stay = () => { over = true; canvas.remove(); img.style.visibility = ''; }; // the picture will do
  canvas.addEventListener('webglcontextlost', stay);
  function frame(now) {
    if (over) return;
    if (!box.offsetParent) { start = null; return setTimeout(requestAnimationFrame, 300, frame); } // hidden, like the ringing screen
    if (!draw) {
      canvas.width = canvas.height = Math.min(320, Math.round(box.clientWidth * Math.min(devicePixelRatio, 3)));
      if (!(draw = painter(canvas))) return;
    }
    start ??= last = now;
    const took = now - last;
    if (took > 1000) start += took; // the page was out of sight
    else slow = took > 70 ? slow + 1 : 0;
    if (slow > 8) { // too much for this device: coarser first, then not at all
      if (fine === 1) return stay();
      fine = 1; slow = 0;
      canvas.width = canvas.height = Math.round(canvas.width / 2);
    }
    last = now;
    const p = pose(now - start, ringing);
    draw(p, fine);
    if (!canvas.isConnected) { box.append(canvas); img.style.visibility = 'hidden'; }
    if (p.rest) return setTimeout(() => { last = performance.now(); requestAnimationFrame(frame); }, p.left);
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
}
