/**
 * input_v012.js
 * Body facing and camera facing are separate.
 *   bodyYaw    - left stick X. Movement follows this.
 *   lookOffset - right stick X, clamped. Added to bodyYaw for the camera only.
 *   pitch      - right stick Y.
 * R3 (right stick click) zeroes lookOffset and pitch. L3 attaches to a ladder.
 */

export const DEFAULT_PROFILE = {
  profile: "pad_profile_v012",
  axes: {
    turn:  { index: 0, invert: false },
    move:  { index: 1, invert: true  },
    lookX: { index: 2, invert: false },
    lookY: { index: 3, invert: true  }
  },
  actions: {
    charge: 7, slowReel: 6, reel: 1, cancel: 0, pause: 9,
    alignBody: 10, recenter: 11, interact: 2, toolToggle: 3, cameraView: 5, armLaunch: 4, fireLaunch: 8, viewCycle: 9,
    menuUp: 12, menuDown: 13, menuLeft: 14, menuRight: 15, resetAll: ">=16"
  },
  settings: {
    deadzone: 0.12,
    expo: 1.35,
    leftStickMode: "turn",
    turnRateLeft: 90,
    turnRateRight: 180,
    pitchRate: 120,
    pitchMin: -80, pitchMax: 80,
    lookOffsetMax: 120,
    autoRecenter: false,
    autoRecenterRate: 60,
    invertLookY: false,
    rumbleMaster: 1.0
  },
  rumble: {
    cues: {
      splash:  { ms: 90,  intensity: 0.85, bias: 0.85 },
      bottom:  { ms: 90,  intensity: 0.60, bias: 0.20 },
      contact: { ms: 110, intensity: 1.00, bias: 0.50 }
    },
    reel: {
      idleIntensity: 0.08, base: 0.12, span: 0.73, exponent: 0.6,
      maxMassKg: 60, refreshMs: 90, durationMs: 150
    }
  }
};

function motors(intensity, bias) {
  const i = Math.max(0, Math.min(1, intensity));
  const b = Math.max(0, Math.min(1, bias === undefined ? 0.5 : bias));
  return { strong: i * (1 - b * 0.85), weak: i * (0.15 + b * 0.85) };
}

export class Rumble {
  constructor(profile) {
    this.cfg = profile.rumble; this.settings = profile.settings;
    this.continuous = 0; this.lockUntil = 0; this.nextRefresh = 0; this.lastSent = -1;
    this.actuator = null; this.supported = false;
  }
  attach(gp) {
    this.actuator = gp && gp.vibrationActuator ? gp.vibrationActuator : null;
    this.supported = !!(this.actuator && this.actuator.playEffect);
    return this.supported;
  }
  _play(strong, weak, ms) {
    if (!this.supported) return;
    const m = this.settings.rumbleMaster;
    this.actuator.playEffect("dual-rumble", {
      startDelay: 0, duration: ms,
      strongMagnitude: Math.max(0, Math.min(1, strong * m)),
      weakMagnitude: Math.max(0, Math.min(1, weak * m))
    }).catch(() => { this.supported = false; });
  }
  pulse(name, now) {
    const c = this.cfg.cues[name]; if (!c) return;
    const t = now === undefined ? performance.now() : now;
    const m = motors(c.intensity, c.bias);
    this._play(m.strong, m.weak, c.ms);
    this.lockUntil = t + c.ms; this.lastSent = -1;
  }
  setContinuous(v) { this.continuous = Math.max(0, Math.min(1, v || 0)); }
  reelIntensity(massKg) {
    const r = this.cfg.reel;
    if (massKg === null || massKg === undefined) return r.idleIntensity;
    const t = Math.max(0, Math.min(1, massKg / r.maxMassKg));
    return r.base + Math.pow(t, r.exponent) * r.span;
  }
  update(now) {
    if (!this.supported) return;
    const t = now === undefined ? performance.now() : now;
    if (t < this.lockUntil) return;
    if (this.continuous <= 0.001) {
      if (this.lastSent !== 0) {
        if (this.actuator.reset) this.actuator.reset().catch(() => {});
        this.lastSent = 0;
      }
      return;
    }
    if (t >= this.nextRefresh || Math.abs(this.continuous - this.lastSent) > 0.08) {
      const m = motors(this.continuous, 0.4);
      this._play(m.strong, m.weak, this.cfg.reel.durationMs);
      this.nextRefresh = t + this.cfg.reel.refreshMs;
      this.lastSent = this.continuous;
    }
  }
  stop() {
    this.continuous = 0; this.lastSent = 0;
    if (this.supported && this.actuator.reset) this.actuator.reset().catch(() => {});
  }
}

function stick(x, y, dz, expo) {
  const mag = Math.hypot(x, y);
  if (mag <= dz) return [0, 0];
  const n = Math.min(1, (mag - dz) / (1 - dz));
  const s = Math.pow(n, expo) / mag;
  return [x * s, y * s];
}
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

export class Input {
  constructor(profile) {
    this.p = profile || DEFAULT_PROFILE;
    this.s = this.p.settings;
    this.rumble = new Rumble(this.p);
    this.index = null; this.connected = false; this.mappingWarning = null;
    this.prev = {}; this.curr = {}; this.edgeDown = {}; this.edgeUp = {};
    this.move = 0; this.strafe = 0;
    this.steerAxis = 0; this.moveAxis = 0;
    this.bodyYaw = 0; this.lookOffset = 0; this.pitch = 0;
    this.lastButton = -1; this.buttonCount = 0;
    this.charge = 0; this.slowReel = 0;
    this._onConn = e => { this.index = e.gamepad.index; };
    this._onDisc = (e) => {
      if (e.gamepad.index !== this.index) return;   // some other device unplugged, ignore
      this.index = null; this.connected = false; this.rumble.stop();
    };
    addEventListener("gamepadconnected", this._onConn);
    addEventListener("gamepaddisconnected", this._onDisc);
  }
  dispose() {
    removeEventListener("gamepadconnected", this._onConn);
    removeEventListener("gamepaddisconnected", this._onDisc);
    this.rumble.stop();
  }
  pad() {
    const l = navigator.getGamepads ? navigator.getGamepads() : [];
    if (this.index !== null && l[this.index]) return l[this.index];
    for (let i = 0; i < l.length; i++) if (l[i]) { this.index = i; return l[i]; }
    return null;
  }
  axis(gp, name) {
    const a = this.p.axes[name];
    if (!a || gp.axes[a.index] === undefined) return 0;
    return a.invert ? -gp.axes[a.index] : gp.axes[a.index];
  }
  recenter() { this.lookOffset = 0; this.pitch = 0; }

  /** Turn the body to face wherever the camera is pointing, then zero the offset. */
  alignBodyToView() { this.bodyYaw += this.lookOffset; this.lookOffset = 0; }

  update(dt, now) {
    const gp = this.pad();
    const t = now === undefined ? performance.now() : now;
    if (!gp) {
      this.connected = false;
      this.move = this.strafe = this.charge = this.slowReel = 0;
      this.steerAxis = this.moveAxis = 0;
      this.rumble.setContinuous(0); this.rumble.update(t);
      return;
    }
    if (!this.connected) {
      this.connected = true; this.rumble.attach(gp);
      this.mappingWarning = gp.mapping === "standard" ? null
        : "mapping '" + gp.mapping + "' is not standard";
    }

    const dz = this.s.deadzone, ex = this.s.expo;
    const [lx, ly] = stick(this.axis(gp, "turn"),  this.axis(gp, "move"),  dz, ex);
    const [rx, ry] = stick(this.axis(gp, "lookX"), this.axis(gp, "lookY"), dz, ex);

    // raw stick values, needed by anything that steers rather than turns
    this.steerAxis = lx;
    this.moveAxis = ly;

    this.move = ly;
    if (this.s.leftStickMode === "strafe") {
      this.strafe = lx;
      this.bodyYaw -= rx * this.s.turnRateRight * dt;
      this.lookOffset = 0;
    } else {
      this.strafe = 0;
      this.bodyYaw -= lx * this.s.turnRateLeft * dt;
      this.lookOffset = clamp(this.lookOffset - rx * this.s.turnRateRight * dt,
                              -this.s.lookOffsetMax, this.s.lookOffsetMax);
      if (this.s.autoRecenter && Math.abs(this.move) > 0.05 && Math.abs(rx) < 0.05) {
        const d = this.s.autoRecenterRate * dt;
        this.lookOffset += this.lookOffset > 0 ? -Math.min(d, this.lookOffset)
                                               : Math.min(d, -this.lookOffset);
      }
    }
    const sgn = this.s.invertLookY ? -1 : 1;
    this.pitch = clamp(this.pitch + ry * this.s.pitchRate * sgn * dt,
                       this.s.pitchMin, this.s.pitchMax);

    this.prev = this.curr; this.curr = {}; this.edgeDown = {}; this.edgeUp = {};
    // track the highest-numbered button seen, so unusual pads (Switch Capture, etc.)
    // can be identified without a separate harness
    this.buttonCount = gp.buttons.length;
    this.lastButton = -1;
    for (let bi = 0; bi < gp.buttons.length; bi++)
      if (gp.buttons[bi].pressed || gp.buttons[bi].value > 0.5) this.lastButton = bi;

    for (const name in this.p.actions) {
      const spec = this.p.actions[name];
      let v = 0, down = false;
      if (typeof spec === "string" && spec.startsWith(">=")) {
        // any button at or above this index. Extra paddles and vendor buttons land
        // in unpredictable slots, so match the whole tail rather than guess one.
        const from = parseInt(spec.slice(2), 10);
        for (let ix = from; ix < gp.buttons.length; ix++) {
          const b = gp.buttons[ix];
          if (!b) continue;
          v = Math.max(v, b.value);
          if (b.pressed || b.value > 0.5) down = true;
        }
      } else {
        for (const ix of (Array.isArray(spec) ? spec : [spec])) {
          const b = gp.buttons[ix];
          if (!b) continue;
          v = Math.max(v, b.value);
          if (b.pressed || b.value > 0.5) down = true;
        }
      }
      this.curr[name] = { down, value: v };
      const was = this.prev[name] ? this.prev[name].down : false;
      if (down && !was) this.edgeDown[name] = true;
      if (!down && was) this.edgeUp[name] = true;
    }
    if (this.edgeDown.recenter) this.recenter();
    if (this.edgeDown.alignBody) this.alignBodyToView();

    this.charge = this.curr.charge ? this.curr.charge.value : 0;
    this.slowReel = this.curr.slowReel ? this.curr.slowReel.value : 0;
    this.rumble.update(t);
  }

  held(n)     { return !!(this.curr[n] && this.curr[n].down); }
  pressed(n)  { return !!this.edgeDown[n]; }
  released(n) { return !!this.edgeUp[n]; }
  value(n)    { return this.curr[n] ? this.curr[n].value : 0; }
}

export async function loadProfile(url) {
  try {
    const r = await fetch(url);
    if (!r.ok) throw new Error(r.status + "");
    const j = await r.json();
    return {
      profile: j.profile || DEFAULT_PROFILE.profile,
      axes:     Object.assign({}, DEFAULT_PROFILE.axes, j.axes),
      actions:  Object.assign({}, DEFAULT_PROFILE.actions, j.actions),
      settings: Object.assign({}, DEFAULT_PROFILE.settings, j.settings),
      rumble: {
        cues: Object.assign({}, DEFAULT_PROFILE.rumble.cues, (j.rumble || {}).cues),
        reel: Object.assign({}, DEFAULT_PROFILE.rumble.reel, (j.rumble || {}).reel)
      }
    };
  } catch (e) {
    console.warn("[input] profile load failed, using defaults:", e.message);
    return DEFAULT_PROFILE;
  }
}
