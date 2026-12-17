/**
 * Subtle HUD surface interaction layer (raindrop splashes bouncing off frosted-glass
 * card rims + clinging glass droplets). All falling rain curtains, rain streaks, snow,
 * and lightning are rendered natively on the GPU inside Cloud Lab's WebGL 2 shaders.
 */

export class WeatherFX {
  constructor(canvas, skyCanvas, getColliderRects) {
    this.canvas = canvas;
    this.skyCanvas = skyCanvas;
    this.ctx = canvas.getContext('2d');
    this.getColliderRects = getColliderRects;

    this.width = window.innerWidth;
    this.height = window.innerHeight;
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);

    this.mode = 'none'; // 'none' | 'drizzle' | 'rain' | 'heavy_rain' | 'storm' | 'hail' | 'snow'
    this.intensity = 0;
    this.windPx = 0;
    this.isDay = 1;

    this.splashes = [];
    this.surfaceGlints = [];
    this.glassDrops = [];
    this.colliders = [];
    this.colliderTimer = 0;
    this.splashAccum = 0;

    this.cloudSpec = null;
    this.camera = null;

    this.resize();
  }

  resize() {
    this.width = Math.max(1, window.innerWidth);
    this.height = Math.max(1, window.innerHeight);
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.canvas.width = Math.round(this.width * this.dpr);
    this.canvas.height = Math.round(this.height * this.dpr);
    this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    this.refreshColliders();
  }

  setCloudContext(cloudSpec, camera) {
    this.cloudSpec = cloudSpec;
    this.camera = camera;
  }

  refreshColliders() {
    this.colliders = this.getColliderRects ? this.getColliderRects() : [];
  }

  projectPoint(pt) {
    if (!this.camera) return null;
    const { position, yaw, pitch, fov } = this.camera;
    const dx = pt[0] - position[0];
    const dy = pt[1] - position[1];
    const dz = pt[2] - position[2];

    const sinY = Math.sin(yaw);
    const cosY = Math.cos(yaw);
    const sinP = Math.sin(pitch);
    const cosP = Math.cos(pitch);

    const fx = sinY;
    const fz = cosY;
    const rx = fz;
    const rz = -fx;

    const fwdX = fx * cosP;
    const fwdY = sinP;
    const fwdZ = fz * cosP;

    const upX = -fx * sinP;
    const upY = cosP;
    const upZ = -fz * sinP;

    const zCam = dx * fwdX + dy * fwdY + dz * fwdZ;
    if (zCam <= 0.1) return null;

    const xCam = dx * rx + dz * rz;
    const yCam = dx * upX + dy * upY + dz * upZ;

    const tanHalf = Math.tan(((fov || 45) * Math.PI) / 360);
    const uvX = xCam / (zCam * tanHalf);
    const uvY = yCam / (zCam * tanHalf);

    const aspect = this.width / Math.max(1, this.height);
    return {
      x: (0.5 + (uvX / aspect) * 0.5) * this.width,
      y: (0.5 - uvY * 0.5) * this.height,
    };
  }

  getCloudTopY() {
    if (!this.cloudSpec || !this.camera) return this.height * 0.35;
    const [sx, sy, sz] = this.cloudSpec.span;
    const cy = this.cloudSpec.center;
    let minY = this.height * 0.65;
    for (const ox of [-sx * 0.4, 0, sx * 0.4]) {
      for (const oy of [-sy * 0.3, sy * 0.2]) {
        for (const oz of [-sz * 0.4, 0, sz * 0.4]) {
          const p = this.projectPoint([ox, cy + oy, oz]);
          if (p && p.y < minY) minY = p.y;
        }
      }
    }
    return Math.max(0, Math.min(this.height * 0.72, minY));
  }

  getWetPanels() {
    const cloudTop = this.getCloudTopY();
    return this.colliders.filter((r) => r.top > cloudTop + 20);
  }

  setConditions(snapshot) {
    const code = snapshot.weatherCode ?? 0;
    const precip = Math.max(0, snapshot.precipitation ?? 0);
    const windKmh = Math.max(0, snapshot.windSpeed ?? 0);
    const windDir = snapshot.windDir ?? 220;
    this.isDay = snapshot.isDay ?? 1;

    const dirSign = Math.sin((windDir * Math.PI) / 180) >= 0 ? 1 : -1;
    this.windPx = dirSign * Math.min(200, 16 + windKmh * 4.0);

    let mode = 'none';
    let intensity = 0;

    if (code === 96 || code === 99) {
      mode = 'hail';
      intensity = code === 99 ? 1.0 : 0.85;
    } else if (code === 95 || code === 82) {
      mode = 'storm';
      intensity = Math.max(0.85, Math.min(1.0, 0.75 + precip * 0.08));
    } else if (code === 65 || code === 67 || code === 81 || precip >= 4) {
      mode = 'heavy_rain';
      intensity = Math.max(0.78, Math.min(1.0, 0.65 + precip * 0.06));
    } else if (code === 63 || code === 55 || code === 57 || code === 80 || precip >= 1.2) {
      mode = 'rain';
      intensity = Math.max(0.55, Math.min(0.85, 0.45 + precip * 0.1));
    } else if (code === 51 || code === 53 || code === 56 || code === 61 || code === 66 || precip > 0.05) {
      mode = 'drizzle';
      intensity = Math.max(0.32, Math.min(0.62, 0.3 + precip * 0.18));
    } else if ([71, 73, 75, 77, 85, 86].includes(code)) {
      mode = 'snow';
      intensity = code === 75 || code === 86 ? 0.95 : code === 73 ? 0.65 : 0.42;
    }

    if (mode !== this.mode) {
      this.glassDrops = [];
    }
    this.mode = mode;
    this.intensity = intensity;
    this.syncGlassDrops();
  }

  syncGlassDrops() {
    const isRain = ['drizzle', 'rain', 'heavy_rain', 'storm', 'hail'].includes(this.mode);
    const wet = this.getWetPanels();
    if (!isRain || !wet.length) {
      this.glassDrops.length = 0;
      return;
    }
    const isHeavy = ['heavy_rain', 'storm', 'hail'].includes(this.mode);
    const target = isHeavy ? 20 : this.mode === 'rain' ? 11 : 5;
    while (this.glassDrops.length < target) {
      this.glassDrops.push(this.spawnGlassDrop(wet));
    }
    if (this.glassDrops.length > target) {
      this.glassDrops.length = target;
    }
  }

  spawnGlassDrop(wetPanels) {
    const rect = wetPanels[Math.floor(Math.random() * wetPanels.length)];
    if (!rect) return { x: -10, y: -10, r: 0, vy: 0, life: 0, maxY: 0, age: 0 };
    return {
      x: rect.left + 14 + Math.random() * Math.max(10, rect.width - 28),
      y: rect.top + 6 + Math.random() * Math.min(34, rect.height * 0.35),
      r: 1.3 + Math.random() * 1.9,
      vy: 3.5 + Math.random() * 11,
      maxY: rect.bottom - 10,
      life: 2.8 + Math.random() * 4.5,
      age: 0,
    };
  }

  spawnRimSplash(rect, isHeavy, isHail, isSnow) {
    const x = rect.left + 14 + Math.random() * Math.max(10, rect.width - 28);
    const y = rect.top + 1;

    if (isSnow) {
      this.surfaceGlints.push({
        x,
        y,
        r: 1.8 + Math.random() * 2.2,
        age: 0,
        life: 0.7 + Math.random() * 0.6,
        isSnow: true,
      });
      return;
    }

    this.surfaceGlints.push({
      x,
      y,
      r: isHeavy ? 5.5 + Math.random() * 5.5 : 3.2 + Math.random() * 3.2,
      age: 0,
      life: isHeavy ? 0.26 : 0.2,
      isSnow: false,
    });

    const count = isHail ? 5 : isHeavy ? 4 + Math.floor(Math.random() * 3) : 2 + Math.floor(Math.random() * 2);
    for (let i = 0; i < count; i++) {
      const spread = (Math.random() - 0.5) * 2;
      const boost = isHail ? 1.55 : isHeavy ? 1.25 : 0.85;
      this.splashes.push({
        x: x + (Math.random() - 0.5) * 3,
        y: y - 1,
        vx: spread * (44 + Math.random() * 88) * boost + this.windPx * 0.14,
        vy: -(70 + Math.random() * 140) * boost,
        r: isHail ? 1.5 + Math.random() : isHeavy ? 1.15 + Math.random() * 0.95 : 0.85 + Math.random() * 0.65,
        age: 0,
        life: (isHeavy || isHail ? 0.34 : 0.24) + Math.random() * 0.16,
        isHail,
      });
    }

    if (this.splashes.length > 260) this.splashes.splice(0, this.splashes.length - 260);
    if (this.surfaceGlints.length > 100) this.surfaceGlints.splice(0, this.surfaceGlints.length - 100);
  }

  updateAndDraw(dt) {
    const ctx = this.ctx;
    ctx.clearRect(0, 0, this.width, this.height);

    if (this.mode === 'none' && this.splashes.length === 0 && this.surfaceGlints.length === 0) {
      return;
    }

    this.colliderTimer += dt;
    if (this.colliderTimer > 0.35) {
      this.colliderTimer = 0;
      this.refreshColliders();
    }

    const wetPanels = this.getWetPanels();
    const isSnow = this.mode === 'snow';
    const isHail = this.mode === 'hail';
    const isHeavy = this.mode === 'heavy_rain' || this.mode === 'storm' || isHail;
    const dropColor = this.isDay ? '220, 236, 255' : '188, 214, 248';

    // Spawn rim splashes along HUD panels sitting beneath the clouds
    if (wetPanels.length && this.mode !== 'none' && dt > 0) {
      const rate = isSnow ? 6 + this.intensity * 10 : isHeavy ? 28 + this.intensity * 34 : 10 + this.intensity * 18;
      this.splashAccum += dt * rate;
      while (this.splashAccum >= 1) {
        this.splashAccum -= 1;
        const panel = wetPanels[Math.floor(Math.random() * wetPanels.length)];
        this.spawnRimSplash(panel, isHeavy, isHail, isSnow);
      }
    }

    // 1. Bouncing micro-droplets arcing off HUD glass rims
    const gravity = 520;
    for (let i = this.splashes.length - 1; i >= 0; i--) {
      const s = this.splashes[i];
      s.age += dt;
      if (s.age >= s.life) {
        this.splashes.splice(i, 1);
        continue;
      }
      s.vy += gravity * dt;
      s.x += s.vx * dt;
      s.y += s.vy * dt;

      const fade = 1 - s.age / s.life;
      ctx.fillStyle = s.isHail
        ? `rgba(242, 250, 255, ${fade * 0.82})`
        : `rgba(${dropColor}, ${fade * (isHeavy ? 0.72 : 0.55)})`;
      ctx.beginPath();
      ctx.arc(s.x, s.y, s.r * (0.65 + fade * 0.35), 0, Math.PI * 2);
      ctx.fill();
    }

    // 2. Impact rim glints
    for (let i = this.surfaceGlints.length - 1; i >= 0; i--) {
      const g = this.surfaceGlints[i];
      g.age += dt;
      if (g.age >= g.life) {
        this.surfaceGlints.splice(i, 1);
        continue;
      }
      const p = g.age / g.life;
      const fade = 1 - p;
      if (g.isSnow) {
        ctx.fillStyle = `rgba(245, 250, 255, ${fade * 0.52})`;
        ctx.beginPath();
        ctx.arc(g.x, g.y, g.r, 0, Math.PI * 2);
        ctx.fill();
      } else {
        const rx = g.r * (0.4 + p * 1.2);
        ctx.strokeStyle = `rgba(235, 246, 255, ${fade * 0.5})`;
        ctx.lineWidth = 1.0;
        ctx.beginPath();
        ctx.ellipse(g.x, g.y, rx, rx * 0.28, 0, 0, Math.PI * 2);
        ctx.stroke();
      }
    }

    // 3. Subtle clinging & sliding droplets on wet HUD glass panels
    for (let i = 0; i < this.glassDrops.length; i++) {
      const d = this.glassDrops[i];
      d.age += dt;
      d.y += d.vy * dt;
      if (d.age >= d.life || d.y >= d.maxY) {
        if (wetPanels.length) this.glassDrops[i] = this.spawnGlassDrop(wetPanels);
        continue;
      }
      const fade = Math.min(1, d.age * 3) * Math.min(1, (d.life - d.age) * 1.5);
      ctx.fillStyle = `rgba(232, 245, 255, ${0.26 * fade})`;
      ctx.beginPath();
      ctx.ellipse(d.x, d.y, d.r * 0.85, d.r * 1.25, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = `rgba(255, 255, 255, ${0.52 * fade})`;
      ctx.beginPath();
      ctx.arc(d.x - d.r * 0.25, d.y - d.r * 0.3, d.r * 0.28, 0, Math.PI * 2);
      ctx.fill();
    }
  }
}
