/**
 * input_v001.js
 * Gamepad input and rumble for the magnet fishing game.
 *
 * Assumes Gamepad API "standard" mapping (W3C). The VOYEE pad enumerates as
 * "Xbox 360 Controller (XInput STANDARD GAMEPAD)", so spec indices are authoritative:
 *
 *   axis 0  left stick X        button 0  bottom face  (Switch B / Xbox A)
 *   axis 1  left stick Y        button 1  right face   (Switch A / Xbox B)
 *   axis 2  right stick X       button 6  left trigger  (ZL)
 *   axis 3  right stick Y       button 7  right trigger (ZR)
 *                               button 9  start / plus
 *                               button 12..15  d-pad U/D/L/R
 *
 * World contract: Y-up, waterline Y=0, metres.
 */

export const DEFAULT_PROFILE = {
  profile: "pad_profile_v001",
  axes: {
    turn:  { index: 0, invert: false },  // left stick X  -> yaw
    move:  { index: 1, invert: true  },  // left stick Y  -> forward positive
    lookX: { index: 2, invert: false },  // right stick X -> yaw
    lookY: { index: 3, invert: true  }   // right stick Y -> pitch up positive
  },
  actions: {
    charge: 7, slowReel: 6, reel: 1, cancel: 0, pause: 9,
    menuUp: 12, menuDown: 13, menuLeft: 14, menuRight: 15
  },
  settings: {
    deadzone: 0.12,          // replace with the hands-off measurement when you have it
    expo: 1.35,              // >1 softens the centre, easier fine aiming
    leftStickMode: "turn",   // "turn" or "strafe"
    turnRateLeft: 90,        // deg/sec, body turn
    turnRateRight: 180,      // deg/sec, look turn
    pitchRate: 120,          // deg/sec
    pitchMin: -80, pitchMax: 80,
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
      idleIntensity: 0.08,   // reeling with nothing on the line
      base: 0.12,            // floor once something is hooked
      span: 0.73,
      exponent: 0.6,         // <1 lifts light catches clear of the noise floor
      maxMassKg: 60,
      refreshMs: 90,
      durationMs: 150        // longer than refresh so effects overlap instead of gapping
    }
  }
};

/** bias 0 = all low-frequency thud, 1 = all high-frequency buzz */
function motors(intensity, bias) {
  const i = Math.max(0, Math.min(1, intensity));
  const b = Math.max(0, Math.min(1, bias === undefined ? 0.5 : bias));
  return { strong: i * (1 - b * 0.85), weak: i * (0.15 + b * 0.85) };
}

/**
 * Rumble mixer. playEffect cancels whatever is already running, so continuous
 * rumble is a re-trigger on an interval and one-shots take priority via a lockout.
 */
export class Rumble {
  constructor(profile) {
    this.cfg = profile.rumble;
    this.settings = profile.settings;
    this.continuous = 0;
    this.lockUntil = 0;
    this.nextRefresh = 0;
    this.lastSent = -1;
    this.actuator = null;
    this.supported = false;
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
      startDelay: 0,
      duration: ms,
      strongMagnitude: Math.max(0, Math.min(1, strong * m)),
      weakMagnitude: Math.max(0, Math.min(1, weak * m))
    }).catch(() => { this.supported = false; });
  }

  /** Fire a named one-shot. Interrupts continuous rumble, which resumes after. */
  pulse(name, now) {
    const c = this.cfg.cues[name];
    if (!c) return;
    const t = now === undefined ? performance.now() : now;
    const m = motors(c.intensity, c.bias);
    this._play(m.strong, m.weak, c.ms);
    this.lockUntil = t + c.ms;
    this.lastSent = -1;
  }

  /** Continuous level, 0..1. Call every frame; 0 stops it. */
  setContinuous(v) {
    this.continuous = Math.max(0, Math.min(1, v || 0));
  }

  /** Continuous level for reeling a catch of the given mass. */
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
    this.continuous = 0;
    this.lastSent = 0;
    if (this.supported && this.actuator.reset) this.actuator.reset().catch(() => {});
  }
}

/** Radial deadzone with expo. Operates on the stick pair, not per axis. */
function stick(x, y, dz, expo) {
  const mag = Math.hypot(x, y);
  if (mag <= dz) return [0, 0, 0];
  const n = Math.min(1, (mag - dz) / (1 - dz));
  const c = Math.pow(n, expo);
  const s = c / mag;
  return [x * s, y * s, c];
}

export class Input {
  constructor(profile) {
    this.p = profile || DEFAULT_PROFILE;
    this.s = this.p.settings;
    this.rumble = new Rumble(this.p);
    this.index = null;
    this.connected = false;
    this.mappingWarning = null;

    this.prev = {};
    this.curr = {};
    this.edgeDown = {};
    this.edgeUp = {};

    this.move = 0;
    this.strafe = 0;
    this.yawRate = 0;
    this.pitchRate = 0;
    this.yaw = 0;
    this.pitch = 0;
    this.charge = 0;
    this.slowReel = 0;

    this._onConn = (e) => { this.index = e.gamepad.index; };
    this._onDisc = () => { this.index = null; this.connected = false; this.rumble.stop(); };
    window.addEventListener("gamepadconnected", this._onConn);
    window.addEventListener("gamepaddisconnected", this._onDisc);
  }

  dispose() {
    window.removeEventListener("gamepadconnected", this._onConn);
    window.removeEventListener("gamepaddisconnected", this._onDisc);
    this.rumble.stop();
  }

  pad() {
    const list = navigator.getGamepads ? navigator.getGamepads() : [];
    if (this.index !== null && list[this.index]) return list[this.index];
    for (let i = 0; i < list.length; i++) if (list[i]) { this.index = i; return list[i]; }
    return null;
  }

  axis(gp, name) {
    const a = this.p.axes[name];
    if (!a || gp.axes[a.index] === undefined) return 0;
    return a.invert ? -gp.axes[a.index] : gp.axes[a.index];
  }

  /** Call once per frame. dt in seconds. */
  update(dt, now) {
    const gp = this.pad();
    const t = now === undefined ? performance.now() : now;

    if (!gp) {
      this.connected = false;
      this.move = this.strafe = this.yawRate = this.pitchRate = 0;
      this.charge = this.slowReel = 0;
      this.rumble.setContinuous(0);
      this.rumble.update(t);
      return;
    }

    if (!this.connected) {
      this.connected = true;
      this.rumble.attach(gp);
      this.mappingWarning = gp.mapping === "standard" ? null
        : "Gamepad reports mapping '" + gp.mapping + "'. Indices may not match the standard map.";
    }

    const [lx, ly] = stick(this.axis(gp, "turn"), this.axis(gp, "move"), this.s.deadzone, this.s.expo);
    const [rx, ry] = stick(this.axis(gp, "lookX"), this.axis(gp, "lookY"), this.s.deadzone, this.s.expo);

    this.move = ly;
    if (this.s.leftStickMode === "strafe") {
      this.strafe = lx;
      this.yawRate = rx * this.s.turnRateRight;
    } else {
      this.strafe = 0;
      this.yawRate = lx * this.s.turnRateLeft + rx * this.s.turnRateRight;
    }

    const pitchSign = this.s.invertLookY ? -1 : 1;
    this.pitchRate = ry * this.s.pitchRate * pitchSign;

    this.yaw -= this.yawRate * dt;
    this.pitch = Math.max(this.s.pitchMin,
                 Math.min(this.s.pitchMax, this.pitch + this.pitchRate * dt));

    this.prev = this.curr;
    this.curr = {};
    this.edgeDown = {};
    this.edgeUp = {};
    for (const name in this.p.actions) {
      const b = gp.buttons[this.p.actions[name]];
      const v = b ? b.value : 0;
      const down = b ? (b.pressed || v > 0.5) : false;
      this.curr[name] = { down, value: v };
      const was = this.prev[name] ? this.prev[name].down : false;
      if (down && !was) this.edgeDown[name] = true;
      if (!down && was) this.edgeUp[name] = true;
    }

    this.charge = this.curr.charge ? this.curr.charge.value : 0;
    this.slowReel = this.curr.slowReel ? this.curr.slowReel.value : 0;

    this.rumble.update(t);
  }

  held(name)     { return !!(this.curr[name] && this.curr[name].down); }
  pressed(name)  { return !!this.edgeDown[name]; }
  released(name) { return !!this.edgeUp[name]; }
  value(name)    { return this.curr[name] ? this.curr[name].value : 0; }
}

/** Load a profile JSON and merge it over the defaults. */
export async function loadProfile(url) {
  try {
    const res = await fetch(url);
    if (!res.ok) throw new Error(res.status + " " + res.statusText);
    const j = await res.json();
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
