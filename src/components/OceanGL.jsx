import { useEffect, useRef, useState } from 'react'
import OceanCanvas from './OceanCanvas'

/**
 * WebGL 程序化海洋：复刻原 hero 视频（30s 循环）
 * 0-7s 低机位日落海面（光线追踪波浪+镜面粼光+卷云）
 * 7-10s 镜头下沉（水线上移，水上失焦光斑）
 * 10-24s 水下（表面折射日光、体积光束、悬浮微粒）
 * 24-30s 回升出海面，无缝循环
 * 波浪渲染采用经典 heightmap raymarch 技法（参考 TDM "Seascape" 的公开算法思路）
 * WebGL 不可用时回退到 Canvas2D 版本
 */

const FRAG = `
precision highp float;
uniform vec2 uRes;
uniform float uT;
uniform float uCamY; // 相机高度：>0.55 全水上，<-0.55 全水下，中间为穿水转场

const vec3 SUN = vec3(0.3262, 0.0236, -0.9450); // normalize(0.62,0.045,-1.8) 太阳贴近海平线

float hash21(vec2 p){
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}
float noise2(vec2 p){
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = hash21(i);
  float b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0));
  float d = hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}
float fbm(vec2 p){
  float v = 0.0, a = 0.5;
  mat2 m = mat2(1.6, 1.2, -1.2, 1.6);
  for(int i = 0; i < 4; i++){
    v += a * noise2(p);
    p = m * p;
    a *= 0.5;
  }
  return v;
}

// ---------- 天空 ----------
vec3 sky(vec3 rd){
  float y = max(rd.y, 0.0);
  vec3 zen = vec3(0.14, 0.37, 0.66);
  vec3 mid = vec3(0.55, 0.70, 0.82);
  vec3 hor = vec3(1.0, 0.78, 0.55);
  vec3 col = mix(mid, zen, pow(y, 0.5));
  col = mix(hor, col, smoothstep(0.0, 0.20, y));
  float sd = max(dot(rd, SUN), 0.0);
  // 地平线暖色辉光（更宽更亮）
  col += vec3(1.0, 0.62, 0.28) * pow(sd, 4.0) * 0.40 * (1.0 - smoothstep(0.0, 0.26, y));
  col += vec3(1.0, 0.85, 0.6) * pow(sd, 60.0) * 0.45;
  // 日盘：小而清晰的圆，边缘柔化，无光柱
  col += vec3(1.0, 0.97, 0.9) * smoothstep(0.999955, 0.999985, sd) * 4.0;
  col += vec3(1.0, 0.90, 0.70) * pow(sd, 600.0) * 0.8;
  // 云：各向同性 fbm 成团状，横向轻微拉伸，随高度透视压缩
  if(rd.y > 0.015){
    vec2 cp = rd.xz / (rd.y + 0.16);
    cp = cp * vec2(0.8, 1.0) + vec2(uT * 0.010, 0.0);
    float warp = fbm(cp * 2.3);
    float f = fbm(cp * 1.6 + warp * 0.8);
    float cl = smoothstep(0.50, 0.74, f + warp * 0.12)
             * smoothstep(0.015, 0.08, rd.y)
             * (1.0 - smoothstep(0.5, 1.0, rd.y) * 0.45);
    // 云底暖光、云顶亮白，团块内明暗
    vec3 cc = mix(vec3(1.0, 0.83, 0.68), vec3(0.97, 0.98, 1.0), clamp(rd.y * 5.0, 0.0, 1.0));
    cc = mix(cc * 0.66, cc, smoothstep(0.5, 0.9, f));
    col = mix(col, cc, cl * 0.85);
  }
  return col;
}

// ---------- 海面几何 ----------
float seaOctave(vec2 uv, float choppy){
  uv += noise2(uv);
  vec2 wv = 1.0 - abs(sin(uv));
  vec2 swv = abs(cos(uv));
  wv = mix(wv, swv, wv);
  return pow(1.0 - pow(wv.x * wv.y, 0.65), choppy);
}
float mapGeo(vec3 p){
  float freq = 0.18, amp = 0.42, choppy = 3.6;
  vec2 uv = p.xz; uv.x *= 0.75;
  float h = 0.0, d;
  for(int i = 0; i < 3; i++){
    d  = seaOctave((uv + uT * 0.8) * freq, choppy);
    d += seaOctave((uv - uT * 0.6) * freq, choppy);
    h += d * amp;
    uv = mat2(1.6, 1.2, -1.2, 1.6) * uv;
    freq *= 1.9; amp *= 0.22; choppy = mix(choppy, 1.0, 0.2);
  }
  return p.y - h;
}
float mapDet(vec3 p){
  float freq = 0.18, amp = 0.42, choppy = 3.6;
  vec2 uv = p.xz; uv.x *= 0.75;
  float h = 0.0, d;
  for(int i = 0; i < 5; i++){
    d  = seaOctave((uv + uT * 0.8) * freq, choppy);
    d += seaOctave((uv - uT * 0.6) * freq, choppy);
    h += d * amp;
    uv = mat2(1.6, 1.2, -1.2, 1.6) * uv;
    freq *= 1.9; amp *= 0.22; choppy = mix(choppy, 1.0, 0.2);
  }
  return p.y - h;
}
vec3 getNormal(vec3 p, float eps){
  vec3 n;
  n.y = mapDet(p);
  n.x = mapDet(vec3(p.x + eps, p.y, p.z)) - n.y;
  n.z = mapDet(vec3(p.x, p.y, p.z + eps)) - n.y;
  n.y = eps;
  return normalize(n);
}
float trace(vec3 ro, vec3 rd, out vec3 hit){
  float tm = 0.0, tx = 80.0;
  float hx = mapGeo(ro + rd * tx);
  hit = ro + rd * tx;
  if(hx > 0.0) return tx;
  float hm = mapGeo(ro);
  float tmid = 0.0;
  for(int i = 0; i < 7; i++){
    tmid = mix(tm, tx, hm / (hm - hx));
    hit = ro + rd * tmid;
    float hmid = mapGeo(hit);
    if(hmid < 0.0){ tx = tmid; hx = hmid; }
    else { tm = tmid; hm = hmid; }
  }
  return tmid;
}

vec3 aboveScene(vec2 p, float camY){
  vec3 ro = vec3(0.0, camY + 0.05 * sin(uT * 0.5), uT * 0.9);
  vec3 rd = normalize(vec3(p.x, p.y - 0.12, -1.8));
  if(rd.y > 0.02) return sky(rd);
  vec3 hit;
  float t = trace(ro, rd, hit);
  vec3 dist = hit - ro;
  vec3 n = getNormal(hit, dot(dist, dist) * 0.00012);
  float fres = clamp(1.0 - dot(n, -rd), 0.0, 1.0);
  fres = pow(fres, 3.0) * 0.72;
  vec3 refl = sky(reflect(rd, n));
  vec3 deep = vec3(0.04, 0.13, 0.17);
  vec3 shallow = vec3(0.12, 0.34, 0.30);
  float diff = pow(dot(n, SUN) * 0.4 + 0.6, 3.0);
  vec3 refr = deep + diff * shallow * 0.24 + shallow * max(hit.y - 0.3, 0.0) * 0.2;
  vec3 col = mix(refr, refl, fres);
  // 太阳镜面高光：宽瓣 + 紧瓣叠加出粼光
  float rs = max(dot(reflect(rd, n), SUN), 0.0);
  float spec = pow(rs, 120.0) * 2.2 + pow(rs, 14.0) * 0.30;
  // 高频闪烁颗粒
  float az = pow(max(dot(normalize(vec3(rd.x, 0.0, rd.z)), normalize(vec3(SUN.x, 0.0, SUN.z))), 0.0), 20.0);
  float glit = pow(noise2(hit.xz * 26.0 + uT * 2.2), 10.0) * 6.0;
  col += vec3(1.0, 0.80, 0.50) * (spec + glit * az * 0.5);
  // 距离雾融入天际
  vec3 horCol = sky(normalize(vec3(rd.x, 0.012, rd.z)));
  col = mix(col, horCol, smoothstep(18.0, 60.0, t));
  // 前景失焦（镜头贴水）：屏幕下方近处海面模糊成暗色团块 + 焦外金色光斑
  float dof = smoothstep(-0.12, -0.85, p.y) * smoothstep(1.5, 0.65, camY);
  if(dof > 0.003){
    vec3 blur = vec3(0.045, 0.11, 0.135);
    float az2 = pow(max(dot(normalize(vec3(rd.x, 0.0, rd.z)), normalize(vec3(SUN.x, 0.0, SUN.z))), 0.0), 10.0);
    blur += vec3(0.55, 0.42, 0.24) * az2 * 0.5;
    blur += vec3(0.4, 0.5, 0.52) * pow(noise2(vec2(p.x * 2.6, p.y * 5.0) + uT * 0.5), 3.0) * 0.5;
    col = mix(col, blur, dof * 0.9);
    // 焦外光斑：贴水面的大颗柔和圆斑
    for(int i = 0; i < 8; i++){
      float fi = float(i);
      vec2 bp = vec2(-1.5 + 0.42 * fi + 0.06 * sin(uT * 0.4 + fi * 2.1),
                     -0.55 - 0.30 * hash21(vec2(fi, 11.0)));
      float r = 0.035 + 0.05 * hash21(vec2(fi, 12.0));
      float d = length(p - bp);
      float warm = step(0.3, hash21(vec2(fi, 13.0)));
      vec3 bc = mix(vec3(0.75, 0.88, 1.0), vec3(1.0, 0.82, 0.52), warm);
      float tw = 0.6 + 0.4 * sin(uT * (0.7 + hash21(vec2(fi, 14.0)) * 0.8) + fi * 3.0);
      col += bc * smoothstep(r, r * 0.45, d) * 0.20 * tw * dof;
    }
  }
  return col;
}

// ---------- 水下 ----------
vec3 underScene(vec2 uv, vec2 p, float surfY){
  float t = uT;
  float aspect = uRes.x / uRes.y;
  vec3 col = mix(vec3(0.02, 0.14, 0.24), vec3(0.10, 0.42, 0.46), pow(clamp(uv.y, 0.0, 1.0), 1.4));
  // 表面下方的亮区
  col += vec3(0.05, 0.17, 0.17) * exp(-max(surfY - uv.y, 0.0) * 5.5);
  // 悬浮微粒（先算，表面区域不叠加）
  vec3 parts = vec3(0.0);
  vec2 pp = vec2(uv.x * aspect, uv.y) * 22.0;
  pp.y -= t * 0.30;
  pp.x += sin(t * 0.4 + uv.y * 6.0) * 0.15;
  vec2 id = floor(pp);
  vec2 gv = fract(pp) - 0.5;
  float h = hash21(id);
  if(h > 0.80){
    vec2 off = vec2(hash21(id + 7.1), hash21(id + 3.7)) - 0.5;
    float d = length(gv - off * 0.6);
    float tw = 0.5 + 0.5 * sin(t * (1.5 + h * 2.0) + h * 40.0);
    float sz = 0.025 + h * 0.05;
    parts += vec3(0.75, 0.9, 0.9) * smoothstep(sz, sz * 0.3, d) * tw * 0.35;
    if(h > 0.96){
      parts += vec3(1.0, 0.85, 0.6) * smoothstep(0.18, 0.0, d) * 0.14 * tw;
    }
  }
  // 体积光束：角向 fbm 扭曲 + 径向柔化，宽扇形弥散而非直线
  vec2 gp = vec2((uv.x - 0.66) * aspect, uv.y - (surfY + 0.04));
  float r = length(gp);
  float ang = atan(gp.x, -gp.y);
  float down = smoothstep(0.0, 0.15, -gp.y);
  float angW = ang + (fbm(vec2(ang * 3.0, r * 2.0 - t * 0.06)) - 0.5) * 0.35;
  float shaft = smoothstep(0.30, 0.80, fbm(vec2(angW * 4.0, t * 0.05)));
  shaft *= exp(-r * 1.1) * down * smoothstep(1.2, 0.4, abs(ang));
  col += vec3(0.42, 0.72, 0.66) * shaft * 0.38;
  float shaft2 = smoothstep(0.45, 0.9, fbm(vec2(angW * 9.0 + 3.7, t * 0.08)));
  col += vec3(0.5, 0.78, 0.7) * shaft2 * exp(-r * 1.6) * down * smoothstep(1.0, 0.35, abs(ang)) * 0.18;
  // 中心弥散辉光（日光透过水面的整体亮晕）
  col += vec3(0.35, 0.62, 0.58) * exp(-r * 2.6) * 0.30;
  col += parts;
  // 水面（仰视折射图案 + 日光碎金，图案更细碎）
  float band = smoothstep(surfY - 0.02, surfY + 0.06, uv.y);
  if(band > 0.001){
    vec2 sp = vec2(uv.x * 11.0, (uv.y - surfY) * 30.0);
    float pat = fbm(sp + vec2(t * 0.30, t * 0.45) + fbm(sp * 1.8) * 0.7);
    float pat2 = noise2(sp * 4.3 - vec2(t * 0.4, 0.0));
    float sunM = exp(-pow((uv.x - 0.66) * 4.0, 2.0));
    vec3 sc = mix(vec3(0.06, 0.30, 0.36), vec3(0.34, 0.62, 0.60), pat);
    sc += vec3(1.0, 0.92, 0.62) * (pow(pat2, 8.0) * 2.4 + pow(pat, 10.0) * 1.5) * sunM;
    sc += vec3(0.5, 0.8, 0.75) * sunM * 0.25;
    col = mix(col, sc, band);
  }
  return col;
}

// 转场：真实相机连续下沉/上升（uCamY 驱动），水线=相机与水面的交线
void main(){
  vec2 uv = gl_FragCoord.xy / uRes;
  vec2 p = (gl_FragCoord.xy * 2.0 - uRes) / uRes.y;
  vec3 col;
  float camY = uCamY;
  if(camY > 0.55){
    col = aboveScene(p, camY);
  } else if(camY < -0.55){
    // 深度越大水面在画面中越高（视角上仰）
    float surfY = 0.80 + clamp(-camY - 0.55, 0.0, 1.0) * 0.06;
    col = underScene(uv, p, surfY);
  } else {
    // 水线：相机高度决定其在屏幕中的位置（camY 0.55→屏幕底部, -0.55→顶部）
    float k = clamp((0.55 - camY) / 1.1, 0.0, 1.0);
    float ly = mix(-0.06, 1.06, k);
    float wob = sin(uv.x * 15.0 + uT * 1.1) * 0.012 + sin(uv.x * 37.0 - uT * 0.8) * 0.007
              + sin(uv.x * 6.0 + uT * 0.5) * 0.010;
    ly += wob;
    // 上方：真实海面场景，相机已贴近水面（保留前景失焦）
    vec3 above = aboveScene(p, max(camY, 0.62));
    // 下方：水下，水面即水线
    vec3 below = underScene(uv, p, ly);
    float m = smoothstep(ly - 0.008, ly + 0.008, uv.y);
    col = mix(below, above, m);
    // 水线：暗色弯月带（表面张力）+ 细亮线
    col *= 1.0 - 0.38 * exp(-abs(uv.y - ly - 0.016) * 70.0);
    col += vec3(0.9, 0.97, 1.0) * exp(-abs(uv.y - ly) * 240.0) * 0.28;
    // 水线附近的焦外光斑（镜头上的水珠感）
    float nearLine = exp(-abs(uv.y - ly) * 9.0);
    for(int i = 0; i < 6; i++){
      float fi = float(i);
      vec2 bp = vec2(-0.85 + 0.34 * fi + 0.04 * sin(uT * 0.45 + fi * 2.4),
                     ly + 0.02 + 0.05 * hash21(vec2(fi, 21.0)));
      float r = 0.016 + 0.02 * hash21(vec2(fi, 22.0));
      float d = length((uv - bp) * vec2(uRes.x / uRes.y, 1.0));
      float warm = step(0.35, hash21(vec2(fi, 23.0)));
      vec3 bc = mix(vec3(0.8, 0.92, 1.0), vec3(1.0, 0.85, 0.58), warm);
      col += bc * smoothstep(r, r * 0.5, d) * 0.20 * nearLine;
    }
  }
  col = pow(max(col, 0.0), vec3(0.92));
  col *= 1.0 - 0.22 * dot(p * 0.42, p * 0.42);
  gl_FragColor = vec4(col, 1.0);
}
`

const VERT = `
attribute vec2 aPos;
void main(){ gl_Position = vec4(aPos, 0.0, 1.0); }
`

const CYCLE = 30
const easeInOut = (x) => x * x * (3 - 2 * x)
const lerp = (a, b, t) => a + (b - a) * t

// 相机高度时间轴（对齐原视频）：
// 0-5s 高机位 1.35 → 5-7.5s 缓降至贴水 0.7 → 7.5-10s 穿水下沉至 -1.2
// 10-24s 水下悬停（轻微浮动）→ 24-27s 回升穿水 → 27-30s 回到高机位
function camYAt(tc) {
  if (tc < 5) return 1.35
  if (tc < 7.5) return lerp(1.35, 0.7, easeInOut((tc - 5) / 2.5))
  if (tc < 10) return lerp(0.7, -1.2, easeInOut((tc - 7.5) / 2.5))
  if (tc < 24) return -1.2 + Math.sin(tc * 0.4) * 0.08
  if (tc < 27) return lerp(-1.2, 0.7, easeInOut((tc - 24) / 3))
  return lerp(0.7, 1.35, easeInOut((tc - 27) / 3))
}

export default function OceanGL({ className = '' }) {
  const canvasRef = useRef(null)
  const [fallback, setFallback] = useState(false)

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const gl =
      canvas.getContext('webgl', { alpha: false, antialias: false, depth: false, stencil: false }) ||
      canvas.getContext('experimental-webgl')
    if (!gl) {
      setFallback(true)
      return
    }

    function compile(type, src) {
      const s = gl.createShader(type)
      gl.shaderSource(s, src)
      gl.compileShader(s)
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
        console.warn('shader:', gl.getShaderInfoLog(s))
        return null
      }
      return s
    }
    const vs = compile(gl.VERTEX_SHADER, VERT)
    const fs = compile(gl.FRAGMENT_SHADER, FRAG)
    if (!vs || !fs) {
      setFallback(true)
      return
    }
    const prog = gl.createProgram()
    gl.attachShader(prog, vs)
    gl.attachShader(prog, fs)
    gl.linkProgram(prog)
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      setFallback(true)
      return
    }
    gl.useProgram(prog)

    const buf = gl.createBuffer()
    gl.bindBuffer(gl.ARRAY_BUFFER, buf)
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW)
    const loc = gl.getAttribLocation(prog, 'aPos')
    gl.enableVertexAttribArray(loc)
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0)

    const uRes = gl.getUniformLocation(prog, 'uRes')
    const uT = gl.getUniformLocation(prog, 'uT')
    const uCamY = gl.getUniformLocation(prog, 'uCamY')

    let raf = 0
    let clock = 2
    let last = 0
    let inView = true
    let pageVisible = !document.hidden
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches

    function resize() {
      const rect = canvas.getBoundingClientRect()
      const dpr = Math.min(window.devicePixelRatio || 1, 1.5)
      let w = Math.max(1, Math.round(rect.width * dpr))
      let h = Math.max(1, Math.round(rect.height * dpr))
      const cap = 1920 // 分辨率上限，保帧率
      if (w > cap) {
        h = Math.round((h * cap) / w)
        w = cap
      }
      canvas.width = w
      canvas.height = h
      gl.viewport(0, 0, w, h)
    }

    function render(t) {
      gl.uniform2f(uRes, canvas.width, canvas.height)
      gl.uniform1f(uT, t)
      gl.uniform1f(uCamY, camYAt(t % CYCLE))
      gl.drawArrays(gl.TRIANGLES, 0, 3)
    }

    function tick(now) {
      raf = 0
      if (!inView || !pageVisible) return
      const dt = last ? Math.min((now - last) / 1000, 0.05) : 0
      last = now
      clock += dt
      render(clock)
      raf = requestAnimationFrame(tick)
    }
    function start() {
      if (reduced || raf || !inView || !pageVisible) return
      last = 0
      raf = requestAnimationFrame(tick)
    }
    function stop() {
      if (raf) cancelAnimationFrame(raf)
      raf = 0
    }

    resize()
    render(clock)

    const ro = new ResizeObserver(() => {
      resize()
      render(clock)
    })
    ro.observe(canvas)
    const io = new IntersectionObserver(
      ([e]) => {
        inView = e.isIntersecting
        inView ? start() : stop()
      },
      { threshold: 0.02 }
    )
    io.observe(canvas)
    const onVis = () => {
      pageVisible = !document.hidden
      pageVisible ? start() : stop()
    }
    document.addEventListener('visibilitychange', onVis)
    if (!reduced) start()

    return () => {
      stop()
      ro.disconnect()
      io.disconnect()
      document.removeEventListener('visibilitychange', onVis)
      gl.deleteProgram(prog)
      gl.deleteShader(vs)
      gl.deleteShader(fs)
      gl.deleteBuffer(buf)
    }
  }, [])

  if (fallback) return <OceanCanvas className={className} />
  return <canvas ref={canvasRef} className={className} aria-hidden="true" />
}
