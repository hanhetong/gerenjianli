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

const vec3 SUN = vec3(0.4550, 0.0222, -0.8900); // normalize(0.92,0.045,-1.8) 太阳在画面约76%宽、贴海平线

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
  // 色值对齐原视频采样：顶部灰蓝#3f648f、中部#5f84a8、地平线灰绿#989f9d
  vec3 zen = vec3(0.22, 0.37, 0.56);
  vec3 mid = vec3(0.37, 0.52, 0.66);
  vec3 horBlue = vec3(0.62, 0.65, 0.64);
  vec3 col = mix(mid, zen, pow(y, 0.45));
  col = mix(horBlue, col, smoothstep(0.0, 0.18, y));
  float sd = max(dot(rd, SUN), 0.0);
  // 太阳侧暖沙色#e1c3ab（非饱和橙）
  float az = pow(max(dot(normalize(vec3(rd.x, 0.0, rd.z)), normalize(vec3(SUN.x, 0.0, SUN.z))), 0.0), 3.0);
  float horBand = 1.0 - smoothstep(0.0, 0.20, y);
  col = mix(col, vec3(0.90, 0.76, 0.62), az * horBand * 0.8);
  col += vec3(0.95, 0.70, 0.45) * pow(sd, 10.0) * 0.20 * horBand;
  col += vec3(1.0, 0.88, 0.68) * pow(sd, 150.0) * 0.35;
  // 日盘：小、亮、清晰
  col += vec3(1.0, 0.97, 0.9) * smoothstep(0.999965, 0.99999, sd) * 4.5;
  if(rd.y > 0.012){
    vec2 cp = rd.xz / (rd.y + 0.16);
    cp = cp * vec2(0.8, 1.0) + vec2(uT * 0.010, 0.0);
    float warp = fbm(cp * 2.3);
    float f = fbm(cp * 1.6 + warp * 0.8);
    // 高空丝缕卷云（横向拉伸的高频 fbm）
    float wisp = fbm(vec2(cp.x * 1.1, cp.y * 4.5) + warp * 1.2);
    float cirrus = smoothstep(0.55, 0.8, wisp) * smoothstep(0.10, 0.35, rd.y) * 0.5;
    col = mix(col, vec3(0.96, 0.97, 1.0), cirrus * 0.5);
    // 中低空碎积云：小而分散、有暗底（提高阈值让云更稀疏分明）
    float cl = smoothstep(0.60, 0.76, f + warp * 0.08)
             * smoothstep(0.012, 0.05, rd.y)
             * (1.0 - smoothstep(0.26, 0.55, rd.y));
    // 云体：向阳面亮白偏暖，背光底灰蓝
    float lit = smoothstep(0.55, 0.9, f);
    vec3 cc = mix(vec3(0.55, 0.58, 0.66), vec3(1.0, 0.92, 0.82), lit);
    cc = mix(cc, vec3(1.0, 0.80, 0.60), az * 0.5 * (1.0 - lit));
    col = mix(col, cc, cl * 0.9);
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
  float freq = 0.18, amp = 0.52, choppy = 3.6;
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
  float freq = 0.18, amp = 0.52, choppy = 3.6;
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
  vec3 rd = normalize(vec3(p.x, p.y - 0.04, -1.8));
  if(rd.y > 0.02) return sky(rd);
  vec3 hit;
  float t = trace(ro, rd, hit);
  vec3 dist = hit - ro;
  // 法线采样尺度随距离增大：近处细节、远处平滑（消除满屏金属碎皱）
  float epsN = max(dot(dist, dist) * 0.00012, 0.004 + t * 0.0012);
  vec3 n = getNormal(hit, epsN);
  float fres = clamp(1.0 - dot(n, -rd), 0.0, 1.0);
  fres = pow(fres, 3.0) * 0.72;
  vec3 refl = sky(reflect(rd, n));
  // 色值对齐采样：中景#314253、近处#1e2930（更暗更灰）
  vec3 deep = vec3(0.085, 0.125, 0.155);
  vec3 shallow = vec3(0.16, 0.22, 0.26);
  float diff = pow(dot(n, SUN) * 0.4 + 0.6, 3.0);
  vec3 refr = deep + diff * shallow * 0.20 + shallow * max(hit.y - 0.3, 0.0) * 0.15;
  vec3 col = mix(refr, refl, fres);
  // 太阳镜面高光：宽瓣 + 紧瓣叠加出粼光（收敛强度避免大面积过曝）
  float rs = max(dot(reflect(rd, n), SUN), 0.0);
  float spec = pow(rs, 200.0) * 1.6 + pow(rs, 20.0) * 0.22;
  float az = pow(max(dot(normalize(vec3(rd.x, 0.0, rd.z)), normalize(vec3(SUN.x, 0.0, SUN.z))), 0.0), 20.0);
  col += vec3(1.0, 0.80, 0.50) * spec;

  // ---- 反光细节：稀疏闪烁颗粒（数量少而精，避免满屏亮斑）----
  float near = clamp(1.0 - t / 30.0, 0.0, 1.0);
  float g1 = pow(noise2(hit.xz * 30.0 + uT * 2.2), 16.0) * 5.0;
  float g2 = pow(noise2(hit.xz * 13.0 - uT * 1.6 + 4.7), 14.0) * 3.5;
  float glit = g1 * (1.0 - near * 0.4) + g2 * 0.8;
  vec3 glitCol = mix(vec3(1.0, 0.92, 0.72), vec3(1.0, 0.78, 0.46), near);
  col += glitCol * glit * az * 0.35;
  // 反光带外零星冷色闪光（极微弱）
  float gAll = pow(noise2(hit.xz * 20.0 - uT * 1.8 + 2.3), 18.0) * 3.0;
  col += vec3(0.75, 0.85, 0.95) * gAll * 0.10;
  // 反光带内柔和拉丝（低频，宽而淡）
  float streak = pow(abs(sin(hit.z * 1.4 + noise2(hit.xz * 1.2) * 3.0 + uT * 0.7)), 4.0);
  col += vec3(1.0, 0.84, 0.55) * streak * az * 0.10;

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
    col = mix(col, blur, dof * 0.85);
    // 焦外光斑：双层（大颗柔斑 + 小颗亮芯），暖金为主，随波浮动
    for(int i = 0; i < 10; i++){
      float fi = float(i);
      float hx = hash21(vec2(fi, 11.0));
      vec2 bp = vec2(-1.6 + 0.36 * fi + 0.07 * sin(uT * 0.4 + fi * 2.1),
                     -0.50 - 0.38 * hx + 0.02 * sin(uT * 0.6 + fi));
      float r = 0.030 + 0.055 * hash21(vec2(fi, 12.0));
      float d = length(p - bp);
      float warm = step(0.22, hash21(vec2(fi, 13.0)));
      vec3 bc = mix(vec3(0.75, 0.88, 1.0), vec3(1.0, 0.80, 0.48), warm);
      float tw = 0.55 + 0.45 * sin(uT * (0.7 + hash21(vec2(fi, 14.0)) * 0.9) + fi * 3.0);
      // 柔边光晕 + 亮芯
      float halo = smoothstep(r, r * 0.35, d);
      float core = smoothstep(r * 0.45, r * 0.12, d);
      col += bc * (halo * 0.16 + core * 0.22) * tw * dof;
    }
  }
  return col;
}

// ---------- 水下 ----------
// 参考视频：仰视大透视水面占上半幅（波纹向远处压缩），深钢蓝水体，
// 太阳碎金在水面约76%宽处，细密光束自该点向下扇形展开
vec3 underScene(vec2 uv, vec2 p, float surfY){
  float t = uT;
  float aspect = uRes.x / uRes.y;
  // 色值对齐采样：中部青蓝#00465e、底部深藏青#001b31（更青更暗）
  float depth = clamp((surfY - uv.y) / max(surfY, 0.3), 0.0, 1.0);
  vec3 col = mix(vec3(0.02, 0.24, 0.33), vec3(0.0, 0.08, 0.16), pow(depth, 0.8));
  // 太阳正下方的透亮区（灰绿调，对齐采样光束#7b9a82）
  float sunCol = exp(-pow((uv.x - 0.76) * 3.2, 2.0));
  col += vec3(0.12, 0.20, 0.16) * sunCol * (1.0 - depth) * 0.7;
  // 悬浮微粒
  vec3 parts = vec3(0.0);
  vec2 pp = vec2(uv.x * aspect, uv.y) * 20.0;
  pp.y -= t * 0.25;
  pp.x += sin(t * 0.4 + uv.y * 6.0) * 0.15;
  vec2 id = floor(pp);
  vec2 gv = fract(pp) - 0.5;
  float h = hash21(id);
  if(h > 0.82){
    vec2 off = vec2(hash21(id + 7.1), hash21(id + 3.7)) - 0.5;
    float d = length(gv - off * 0.6);
    float tw = 0.5 + 0.5 * sin(t * (1.5 + h * 2.0) + h * 40.0);
    float sz = 0.02 + h * 0.04;
    parts += vec3(0.75, 0.88, 0.92) * smoothstep(sz, sz * 0.3, d) * tw * 0.30;
  }
  // 光束：参考视频——光幕从水面不同位置发出，近似平行、微向左下倾斜，
  // 宽窄不一、边缘弥散、穿透到底部；太阳侧最强，向左渐弱
  float d = max(surfY - uv.y, 0.0); // 距水面深度
  float down = smoothstep(0.0, 0.05, d);
  // 倾斜坐标：越深越向左偏（光线斜射），加慢摆
  float sway = sin(t * 0.16) * 0.015;
  float rx = uv.x + d * 0.22 + sway;
  // 每股光带：水面出发点 x0、宽度 w、强度 a（高斯软边）
  float shaft = 0.0;
  shaft += exp(-pow((rx - 0.80) / 0.055, 2.0)) * 1.0;
  shaft += exp(-pow((rx - 0.70) / 0.035, 2.0)) * 0.75;
  shaft += exp(-pow((rx - 0.63) / 0.065, 2.0)) * 0.55;
  shaft += exp(-pow((rx - 0.55) / 0.028, 2.0)) * 0.45;
  shaft += exp(-pow((rx - 0.47) / 0.05, 2.0)) * 0.30;
  shaft += exp(-pow((rx - 0.90) / 0.04, 2.0)) * 0.6;
  // 束内明暗丝 + 沿深度的缓慢波动（光在水中摇曳）
  float silk = 0.7 + 0.3 * fbm(vec2(rx * 30.0, d * 2.0 - t * 0.10));
  shaft *= silk;
  // 深度衰减放缓：光幕贯穿画面
  float atten = exp(-d * 1.1) * down;
  // 青绿弥散 + 上部暖白芯
  col += vec3(0.48, 0.64, 0.55) * shaft * atten * 0.30;
  col += vec3(0.80, 0.85, 0.68) * shaft * exp(-d * 2.6) * down * 0.14;
  // 太阳下方大范围弥散亮区
  col += vec3(0.40, 0.55, 0.46) * exp(-pow((uv.x - 0.74) * 2.2, 2.0)) * exp(-d * 1.6) * 0.22;
  vec2 gp = vec2((uv.x - 0.76) * aspect, uv.y - surfY);
  col += vec3(0.55, 0.62, 0.48) * exp(-length(gp) * 2.8) * 0.26;
  // 微粒在光束内被照亮
  col += parts * (1.0 - smoothstep(surfY - 0.05, surfY, uv.y)) * (0.7 + shaft * atten * 0.8);
  // 仰视水面：混乱细碎的网状光纹（caustics），非规则条纹；低对比，亮斑聚太阳侧
  float band = smoothstep(surfY - 0.04, surfY + 0.02, uv.y);
  if(band > 0.001){
    float rel = clamp((uv.y - surfY) / max(1.0 - surfY, 0.08), 0.0, 1.0);
    // 透视：越靠顶部纹理越细密（远处水面）
    float dens = mix(7.0, 26.0, rel * rel);
    vec2 sp = vec2(uv.x * aspect * dens * 0.55, rel * dens);
    sp += vec2(t * 0.18, t * 0.32);
    // 双层域扭曲噪声取"脊线"，两组不同方向相乘 → 不规则网纹
    vec2 w1 = vec2(fbm(sp * 0.7 + t * 0.10), fbm(sp * 0.7 + 5.2 - t * 0.08));
    vec2 w2 = vec2(fbm(sp * 1.3 - t * 0.12 + 2.7), fbm(sp * 1.3 + 8.1 + t * 0.09));
    float n1 = fbm(sp + w1 * 1.8);
    float n2 = fbm(sp * 1.7 + w2 * 1.5 + 3.3);
    // 脊线：靠近 0.5 等值线处亮，形成细网
    float ridge1 = 1.0 - abs(n1 - 0.5) * 2.0;
    float ridge2 = 1.0 - abs(n2 - 0.5) * 2.0;
    float net = pow(max(ridge1, 0.0), 5.0) * 0.6 + pow(max(ridge2, 0.0), 6.0) * 0.4;
    net *= 0.55 + 0.45 * fbm(sp * 0.5 + 1.1); // 大尺度明暗起伏，避免均匀
    // 基色：暗青水面，网纹只轻微提亮（低对比）
    vec3 sc = mix(vec3(0.015, 0.10, 0.17), vec3(0.09, 0.24, 0.30), net * 0.8);
    // 太阳侧碎金：亮斑聚太阳下方，随网纹闪烁（视频此处明显发金亮）
    float sunM = exp(-pow((uv.x - 0.76) * 3.6, 2.0)) * (1.0 - rel * 0.45);
    float spark = pow(net, 2.2) * pow(noise2(sp * 2.6 + t * 0.5), 3.0) * 9.0;
    sc += vec3(1.0, 0.88, 0.58) * spark * sunM;
    sc += vec3(0.95, 0.85, 0.62) * sunM * 0.38;
    // 太阳正下方水面整体提亮（透光感）
    sc = mix(sc, vec3(0.55, 0.60, 0.48), sunM * 0.30);
    // 非太阳侧偶有冷色小闪点
    sc += vec3(0.7, 0.85, 0.9) * pow(net, 4.0) * pow(noise2(sp * 3.1 - t * 0.4), 6.0) * 1.2 * (1.0 - sunM);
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
  // 统一水面线（分段但处处连续）：
  // camY 1.15→屏底外(-0.10)；降到 -0.3 时升至 0.86；继续下沉回落到 0.72（镜头上仰）
  float ly;
  if(camY > -0.3){
    ly = mix(-0.10, 0.90, clamp((0.95 - camY) / 1.25, 0.0, 1.0));
  } else {
    float s = clamp((-0.3 - camY) / 0.9, 0.0, 1.0);
    ly = mix(0.90, 0.80, s * s * (3.0 - 2.0 * s));
  }
  float wob = sin(uv.x * 15.0 + uT * 1.1) * 0.012 + sin(uv.x * 37.0 - uT * 0.8) * 0.007
            + sin(uv.x * 6.0 + uT * 0.5) * 0.010;
  ly += wob;
  if(camY > 0.92){
    col = aboveScene(p, camY);
  } else if(camY < -0.70){
    col = underScene(uv, p, ly);
  } else {
    // 上方：真实海面（低机位）
    vec3 above = aboveScene(p, max(camY, 0.60));
    vec3 below = underScene(uv, p, ly);
    float m = smoothstep(ly - 0.008, ly + 0.008, uv.y);
    col = mix(below, above, m);
    // 水线装饰在两端自然出屏，无需额外淡化
    col *= 1.0 - 0.38 * exp(-abs(uv.y - ly - 0.016) * 70.0);
    col += vec3(0.9, 0.97, 1.0) * exp(-abs(uv.y - ly) * 240.0) * 0.28;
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

// 五次缓动：端点速度加速度均为0，切换更柔和
const easeSmoother = (x) => x * x * x * (x * (x * 6 - 15) + 10)

// 相机高度时间轴（对齐视频：全程低机位贴水，浪头不时遮日）：
// 0-5.5s 贴水低机位 → 5.5-7s 微降 → 7-10s 穿水下沉
// 10-23.5s 水下悬停 → 23.5-26.5s 回升穿水 → 26.5-30s 回贴水机位
function camYAt(tc) {
  if (tc < 5.5) return 0.85 + Math.sin(tc * 0.5) * 0.06
  if (tc < 7) return lerp(0.85, 0.68, easeSmoother((tc - 5.5) / 1.5))
  if (tc < 10) return lerp(0.68, -1.2, easeSmoother((tc - 7) / 3))
  if (tc < 23.5) return -1.2 + Math.sin(tc * 0.4) * 0.08
  if (tc < 26.5) return lerp(-1.2, 0.68, easeSmoother((tc - 23.5) / 3))
  return lerp(0.68, 0.85, easeSmoother((tc - 26.5) / 3.5))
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
