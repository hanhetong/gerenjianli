import { useEffect, useRef } from 'react'

/**
 * 程序化 Canvas 动画：复刻原 hero 视频镜头
 * 日落海面（低机位、金色粼光）→ 镜头下沉入水 → 水下体积光与气泡 → 循环
 * 零网络资源，首屏即绘；离屏/隐藏自动暂停；尊重 prefers-reduced-motion
 */

const CYCLE = 30 // 一个完整镜头循环（秒）
const PHASE = { aboveEnd: 13, sinkEnd: 17, underEnd: 25, riseEnd: 29 }

const easeInOut = (x) => x * x * (3 - 2 * x)
const lerp = (a, b, t) => a + (b - a) * t
const clamp = (v, a, b) => Math.min(b, Math.max(a, v))

// 可复现的伪随机，保证每次渲染画面一致
function mulberry32(seed) {
  let a = seed >>> 0
  return () => {
    a |= 0
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

// 预渲染羽化光束贴图（横向渐变消隐边缘 + 纵向渐隐），避免硬边多边形
function makeRaySprite(rgb = '200,240,240', peak = 0.5) {
  const c = document.createElement('canvas')
  c.width = 128
  c.height = 512
  const g = c.getContext('2d')
  // 横向高斯羽化 × 纵向渐隐，两次整体填充，无逐行接缝
  const h = g.createLinearGradient(0, 0, 128, 0)
  h.addColorStop(0, `rgba(${rgb},0)`)
  h.addColorStop(0.5, `rgba(${rgb},${peak})`)
  h.addColorStop(1, `rgba(${rgb},0)`)
  g.fillStyle = h
  g.fillRect(0, 0, 128, 512)
  g.globalCompositeOperation = 'destination-in'
  const v = g.createLinearGradient(0, 0, 0, 512)
  v.addColorStop(0, 'rgba(0,0,0,1)')
  v.addColorStop(0.55, 'rgba(0,0,0,0.45)')
  v.addColorStop(1, 'rgba(0,0,0,0)')
  g.fillStyle = v
  g.fillRect(0, 0, 128, 512)
  return c
}

function makeCloudSprite(rand, warm) {
  const c = document.createElement('canvas')
  c.width = 360
  c.height = 140
  const g = c.getContext('2d')
  const puffs = 14 + Math.floor(rand() * 8)
  for (let i = 0; i < puffs; i++) {
    const x = 40 + rand() * 280
    const y = 55 + rand() * 45 - (Math.abs(x - 180) / 180) * 22
    const r = 16 + rand() * 34
    const grad = g.createRadialGradient(x, y, 0, x, y, r)
    const top = warm ? '255,236,214' : '250,250,252'
    const bot = warm ? '255,190,140' : '214,228,240'
    grad.addColorStop(0, `rgba(${top},${0.16 + rand() * 0.14})`)
    grad.addColorStop(0.7, `rgba(${bot},0.08)`)
    grad.addColorStop(1, 'rgba(255,255,255,0)')
    g.fillStyle = grad
    g.beginPath()
    g.ellipse(x, y, r * 1.7, r * 0.62, 0, 0, Math.PI * 2)
    g.fill()
  }
  return c
}

export default function OceanCanvas({ className = '' }) {
  const canvasRef = useRef(null)

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d', { alpha: false })
    const rand = mulberry32(20261210)

    let W = 0
    let H = 0
    let raf = 0
    let clock = 4 // 从海面镜头中段开始，首帧即完整画面
    let last = 0
    let inView = true
    let pageVisible = !document.hidden
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches

    // ---- 预生成资产 ----
    const clouds = Array.from({ length: 7 }, (_, i) => ({
      sprite: makeCloudSprite(rand, i % 2 === 0),
      x: rand(),
      y: 0.04 + rand() * 0.3,
      s: 0.5 + rand() * 0.9,
      v: 0.004 + rand() * 0.006,
      a: 0.5 + rand() * 0.5
    }))
    const sparkles = Array.from({ length: 170 }, () => ({
      u: rand(),
      v: rand(),
      r: 0.6 + rand() * 1.8,
      ph: rand() * Math.PI * 2,
      sp: 1.5 + rand() * 3
    }))
    const bokeh = Array.from({ length: 14 }, () => ({
      x: rand(),
      y: 0.78 + rand() * 0.22,
      r: 5 + rand() * 14,
      ph: rand() * Math.PI * 2,
      sp: 0.4 + rand() * 0.8,
      warm: rand() > 0.35
    }))
    const bubbles = Array.from({ length: 64 }, () => ({
      x: rand(),
      y: rand(),
      r: 0.8 + rand() * 2.6,
      v: 0.02 + rand() * 0.05,
      ph: rand() * Math.PI * 2,
      bokeh: rand() > 0.82
    }))
    const raySprite = makeRaySprite()
    const reflSprite = makeRaySprite('255,195,115', 0.3)
    const rays = Array.from({ length: 7 }, (_, i) => ({
      off: (i - 3) * 0.09 + (rand() - 0.5) * 0.04,
      w: 0.02 + rand() * 0.05,
      ph: rand() * Math.PI * 2,
      sp: 0.25 + rand() * 0.4,
      a: 0.5 + rand() * 0.5
    }))

    let skyGrad = null
    let seaGrad = null
    let uwGrad = null
    let horizon = 0
    let sunX = 0
    let sunY = 0

    function resize() {
      const rect = canvas.getBoundingClientRect()
      const dpr = clamp(window.devicePixelRatio || 1, 1, 1.75)
      W = Math.max(1, Math.round(rect.width))
      H = Math.max(1, Math.round(rect.height))
      canvas.width = Math.round(W * dpr)
      canvas.height = Math.round(H * dpr)
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)

      horizon = H * 0.58
      sunX = W * 0.72
      sunY = horizon - H * 0.035

      skyGrad = ctx.createLinearGradient(0, 0, 0, horizon)
      skyGrad.addColorStop(0, '#2b6ba6')
      skyGrad.addColorStop(0.42, '#6fa9cf')
      skyGrad.addColorStop(0.72, '#c9d3cf')
      skyGrad.addColorStop(0.9, '#f6c98d')
      skyGrad.addColorStop(1, '#ffb763')

      seaGrad = ctx.createLinearGradient(0, horizon, 0, H)
      seaGrad.addColorStop(0, '#2a5a70')
      seaGrad.addColorStop(0.35, '#173d52')
      seaGrad.addColorStop(1, '#0a2436')

      uwGrad = ctx.createLinearGradient(0, 0, 0, H)
      uwGrad.addColorStop(0, '#177086')
      uwGrad.addColorStop(0.4, '#0d4a60')
      uwGrad.addColorStop(1, '#06283c')
    }

    // ---- 水上场景 ----
    function drawAbove(t) {
      ctx.fillStyle = skyGrad
      ctx.fillRect(0, 0, W, horizon + 1)

      // 太阳与光晕
      const glow = ctx.createRadialGradient(sunX, sunY, 0, sunX, sunY, H * 0.34)
      glow.addColorStop(0, 'rgba(255,236,190,0.95)')
      glow.addColorStop(0.12, 'rgba(255,205,130,0.55)')
      glow.addColorStop(0.45, 'rgba(255,170,90,0.16)')
      glow.addColorStop(1, 'rgba(255,170,90,0)')
      ctx.fillStyle = glow
      ctx.fillRect(sunX - H * 0.36, sunY - H * 0.36, H * 0.72, H * 0.72)
      ctx.fillStyle = '#fff3d8'
      ctx.beginPath()
      ctx.arc(sunX, sunY, H * 0.022, 0, Math.PI * 2)
      ctx.fill()

      // 云（缓慢漂移）
      for (const c of clouds) {
        const cw = W * 0.3 * c.s
        const ch = cw * 0.39
        const x = (((c.x + t * c.v) % 1.3) - 0.15) * W
        ctx.globalAlpha = c.a
        ctx.drawImage(c.sprite, x, c.y * horizon - ch / 2, cw, ch)
      }
      ctx.globalAlpha = 1

      // 海面基底
      ctx.fillStyle = seaGrad
      ctx.fillRect(0, horizon, W, H - horizon)

      // 太阳倒影：逐行横向高斯衰减光带（无硬边）
      ctx.save()
      ctx.globalCompositeOperation = 'lighter'
      const seaH = H - horizon
      // 整体光带：横向高斯羽化 + 纵向渐隐，一次成型无横纹
      const shimmer = 0.85 + 0.15 * Math.sin(t * 1.7)
      const rw = W * 0.34
      ctx.globalAlpha = shimmer
      ctx.drawImage(reflSprite, sunX - rw / 2, horizon, rw, seaH)
      ctx.globalAlpha = 1

      // 金色粼光（集中在光带内，高斯分布）
      for (const s of sparkles) {
        const y = horizon + s.v * seaH
        const sigma = W * (0.018 + s.v * s.v * 0.1)
        const gauss = (s.u + s.v + s.ph / 6.283 - 1.5) / 1.5 // 近似正态 [-1,1]
        const x = sunX + gauss * sigma * 1.8 + Math.sin(t * 0.7 + s.ph) * 4
        const tw = 0.5 + 0.5 * Math.sin(t * s.sp + s.ph)
        const a = tw * tw * (0.3 + 0.6 * s.v)
        if (a < 0.04) continue
        ctx.fillStyle = `rgba(255,228,175,${a.toFixed(3)})`
        ctx.beginPath()
        ctx.arc(x, y, s.r * (0.7 + s.v), 0, Math.PI * 2)
        ctx.fill()
      }
      ctx.restore()

      // 层叠波浪（远→近）
      for (let i = 0; i < 5; i++) {
        const depth = (i + 1) / 5
        const baseY = horizon + Math.pow(depth, 1.7) * (H - horizon) * 0.96
        const amp = 2 + depth * depth * H * 0.02
        const k1 = 0.008 + i * 0.002
        const k2 = 0.021 - i * 0.002
        const sp = (0.5 + i * 0.35) * (i % 2 ? 1 : -1)
        ctx.beginPath()
        ctx.moveTo(0, H)
        for (let x = 0; x <= W; x += 8) {
          const y =
            baseY +
            Math.sin(x * k1 + t * sp + i * 2.1) * amp +
            Math.sin(x * k2 - t * sp * 0.7 + i) * amp * 0.5
          ctx.lineTo(x, y)
        }
        ctx.lineTo(W, H)
        ctx.closePath()
        const shade = 0.1 + depth * 0.22
        ctx.fillStyle = `rgba(8,30,46,${shade.toFixed(3)})`
        ctx.fill()
        // 浪尖高光
        ctx.strokeStyle = `rgba(190,225,240,${(0.1 - depth * 0.05).toFixed(3)})`
        ctx.lineWidth = 1.2
        ctx.stroke()
      }

      // 前景失焦光斑（贴近水面的镜头感）
      ctx.save()
      ctx.globalCompositeOperation = 'lighter'
      for (const b of bokeh) {
        const a = 0.05 + 0.06 * (0.5 + 0.5 * Math.sin(t * b.sp + b.ph))
        const x = b.x * W + Math.sin(t * 0.3 + b.ph) * 10
        const y = b.y * H
        const g = ctx.createRadialGradient(x, y, 0, x, y, b.r)
        const col = b.warm ? '255,205,140' : '210,235,250'
        g.addColorStop(0, `rgba(${col},${a.toFixed(3)})`)
        g.addColorStop(1, `rgba(${col},0)`)
        ctx.fillStyle = g
        ctx.beginPath()
        ctx.arc(x, y, b.r, 0, Math.PI * 2)
        ctx.fill()
      }
      ctx.restore()
    }

    // ---- 水下场景 ----
    function drawUnder(t, surfaceY) {
      // 水体
      ctx.fillStyle = uwGrad
      ctx.fillRect(0, 0, W, H)

      // 水面之上：仰视的模糊天空与太阳
      if (surfaceY > 2) {
        const sky = ctx.createLinearGradient(0, 0, 0, surfaceY)
        sky.addColorStop(0, '#7fb2d4')
        sky.addColorStop(0.75, '#e8c79a')
        sky.addColorStop(1, '#f8d9a4')
        ctx.fillStyle = sky
        ctx.fillRect(0, 0, W, surfaceY)
        const g = ctx.createRadialGradient(sunX, surfaceY * 0.7, 0, sunX, surfaceY * 0.7, H * 0.14)
        g.addColorStop(0, 'rgba(255,240,205,0.9)')
        g.addColorStop(1, 'rgba(255,220,160,0)')
        ctx.fillStyle = g
        ctx.fillRect(sunX - H * 0.15, 0, H * 0.3, surfaceY)
      }

      // 水面亮带（波动）
      ctx.save()
      ctx.globalCompositeOperation = 'lighter'
      ctx.beginPath()
      for (let x = 0; x <= W; x += 8) {
        const y = surfaceY + Math.sin(x * 0.014 + t * 1.1) * 4 + Math.sin(x * 0.033 - t * 0.7) * 2.5
        x === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)
      }
      ctx.strokeStyle = 'rgba(220,245,250,0.35)'
      ctx.lineWidth = 2.4
      ctx.stroke()
      const band = ctx.createLinearGradient(0, surfaceY, 0, surfaceY + H * 0.16)
      band.addColorStop(0, 'rgba(150,220,230,0.22)')
      band.addColorStop(1, 'rgba(150,220,230,0)')
      ctx.fillStyle = band
      ctx.fillRect(0, surfaceY, W, H * 0.16)

      // 丁达尔体积光（羽化贴图，边缘柔和）
      const rayH = H - surfaceY
      for (const r of rays) {
        const sway = Math.sin(t * r.sp + r.ph) * 0.06
        const ox = sunX + r.off * W * 0.45
        const dx = (r.off + sway) * W
        const wTop = r.w * W * 1.1
        const wBot = r.w * W * 4
        const alpha = r.a * (0.55 + 0.45 * Math.sin(t * r.sp * 1.3 + r.ph))
        ctx.save()
        ctx.globalAlpha = clamp(alpha, 0, 1)
        // 剪切变换：把羽化光束贴图整体斜切+梯形展开，一次绘制无接缝
        const shear = dx / rayH
        const scale = wBot / 128
        ctx.transform(scale, 0, shear * scale, rayH / 512, ox - (128 * scale) / 2 + 0, surfaceY)
        // 顶窄底宽：用两段重叠剪切绘制近似（顶段窄、底段宽），羽化边缘掩盖过渡
        ctx.drawImage(raySprite, 0, 0, 128, 512)
        ctx.restore()
      }

      // 上升气泡与光斑
      for (const b of bubbles) {
        const y = (((b.y - t * b.v) % 1) + 1) % 1
        const py = surfaceY + y * (H - surfaceY)
        const px = b.x * W + Math.sin(t * 0.8 + b.ph) * 8
        const tw = 0.5 + 0.5 * Math.sin(t * 1.6 + b.ph)
        if (b.bokeh) {
          const r = 6 + b.r * 4
          const g = ctx.createRadialGradient(px, py, 0, px, py, r)
          const col = b.ph > 3 ? '255,215,160' : '200,235,245'
          g.addColorStop(0, `rgba(${col},${(0.1 + tw * 0.12).toFixed(3)})`)
          g.addColorStop(1, `rgba(${col},0)`)
          ctx.fillStyle = g
          ctx.beginPath()
          ctx.arc(px, py, r, 0, Math.PI * 2)
          ctx.fill()
        } else {
          ctx.fillStyle = `rgba(215,240,248,${(0.12 + tw * 0.3).toFixed(3)})`
          ctx.beginPath()
          ctx.arc(px, py, b.r, 0, Math.PI * 2)
          ctx.fill()
        }
      }
      ctx.restore()
    }

    // ---- 转场水线 ----
    function waterlinePath(lineY, t) {
      ctx.beginPath()
      ctx.moveTo(0, lineY + Math.sin(t * 1.3) * 6)
      for (let x = 0; x <= W; x += 8) {
        const y =
          lineY +
          Math.sin(x * 0.011 + t * 1.4) * 9 +
          Math.sin(x * 0.027 - t * 0.9) * 5 +
          Math.sin(t * 1.3) * 6
        ctx.lineTo(x, y)
      }
      ctx.lineTo(W, H + 40)
      ctx.lineTo(0, H + 40)
      ctx.closePath()
    }

    function lineYAt(tc) {
      if (tc < PHASE.aboveEnd) return H + 80
      if (tc < PHASE.sinkEnd)
        return lerp(H + 80, H * 0.05, easeInOut((tc - PHASE.aboveEnd) / (PHASE.sinkEnd - PHASE.aboveEnd)))
      if (tc < PHASE.underEnd) return H * 0.05
      if (tc < PHASE.riseEnd)
        return lerp(H * 0.05, H + 80, easeInOut((tc - PHASE.underEnd) / (PHASE.riseEnd - PHASE.underEnd)))
      return H + 80
    }

    function render(t) {
      const tc = t % CYCLE
      const lineY = lineYAt(tc)
      if (lineY >= H + 60) {
        drawAbove(t)
      } else {
        drawAbove(t)
        const surfaceY = Math.max(lineY, H * 0.05)
        ctx.save()
        waterlinePath(lineY, t)
        ctx.clip()
        drawUnder(t, surfaceY)
        ctx.restore()
        // 水线泡沫高光
        ctx.save()
        ctx.globalCompositeOperation = 'lighter'
        ctx.beginPath()
        for (let x = 0; x <= W; x += 8) {
          const y =
            lineY +
            Math.sin(x * 0.011 + t * 1.4) * 9 +
            Math.sin(x * 0.027 - t * 0.9) * 5 +
            Math.sin(t * 1.3) * 6
          x === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)
        }
        ctx.strokeStyle = 'rgba(235,250,255,0.4)'
        ctx.lineWidth = 2
        ctx.stroke()
        ctx.restore()
      }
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
    render(clock) // 首帧立即绘制，无加载等待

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
    }
  }, [])

  return <canvas ref={canvasRef} className={className} aria-hidden="true" />
}
