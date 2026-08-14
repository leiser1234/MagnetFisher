/**
 * player_v009.js
 *
 * Ground from downward raycast; walls from horizontal probe rays (a downward ray
 * cannot see a railing, which is why v003 walked through them).
 *
 * Ladders interpolate between a bottom and top endpoint because the tower tapers,
 * then push the body off the rungs by bodyOffset.
 *
 * Stations are per-level zones that bind the climb buttons directly and may
 * override eye height and player radius. The crow's nest uses both.
 *
 * Step-ups are footprint-validated: before accepting a rise, the ground is
 * sampled around the player's radius and most samples must agree on the new
 * height. A 0.10 m railing bar fails that test, so it can no longer be
 * ratcheted up one bar at a time, while real floors and stairs pass freely.
 *
 * Wall probes were previously fired from the player's CURRENT height before the
 * ground height at the destination was even known. On stairs this let the probe
 * clip the riser directly ahead of you -- a legitimate step you could climb --
 * and reject the move as if it were a wall, in both directions. The vertical
 * ground test now runs first, and wall probes use the LOWER of the current and
 * destination heights as their base, so they track your feet across a step
 * instead of a fixed horizontal plane.
 */

import * as THREE from "three";

/**
 * Build invisible ramp surfaces from world.ramps and hand them back so the caller
 * can add them to the scene and the collider set. The lighthouse stairs are three
 * separate treads in a 1.2 m channel; walking them as discrete steps kept tripping
 * the footprint validator at the top. A single smooth quad laid over them means the
 * ground raycast returns a continuous slope and the steps stop mattering.
 */
export function buildRamps(world) {
  const out = [];
  for (const r of (world.ramps || [])) {
    const g = new THREE.BufferGeometry();
    const v = new Float32Array([
      ...r.a, ...r.b, ...r.c,
      ...r.a, ...r.c, ...r.d
    ]);
    g.setAttribute("position", new THREE.BufferAttribute(v, 3));
    g.computeVertexNormals();
    const m = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ visible: false }));
    m.name = "ramp_" + (r.name || out.length);
    m.updateMatrixWorld(true);
    out.push(m);
  }
  return out;
}

const DEG = Math.PI / 180;
const DOWN = new THREE.Vector3(0, -1, 0);
const lerp = (a, b, t) => a + (b - a) * t;

export class Player {
  constructor(world, input, colliders) {
    this.w = world;
    this.input = input;
    this.colliders = colliders || [];

    this.ray = new THREE.Raycaster();
    this.o = new THREE.Vector3();
    this.d = new THREE.Vector3();

    this.x = world.spawn.x;
    this.z = world.spawn.z;
    this.y = world.spawn.y;
    this.bodyYaw = world.spawn.yaw;

    this.station = null;
    this.ladder = null;
    this.climbDir = 1;
    this.groundOk = true;
    this.stuckFor = 0;
    this.lastGood = null;
    this.inFishingZone = false;
    this.zoneChanged = false;

    if (input) input.bodyYaw = this.bodyYaw;
    const g = this.groundAt(this.x, this.z, this.y + 3);
    if (g !== null) this.y = g;
    this.smoothEye = this.y + this.eyeHeight;
  }

  get eyeHeight()   { return (this.station && this.station.eyeHeight)   || this.w.eyeHeight; }
  get radius()      { return (this.station && this.station.playerRadius) || this.w.playerRadius; }

  ladderByName(n) { return this.w.ladders.find(l => l.name === n) || null; }

  groundAt(x, z, ceilingY) {
    if (!this.colliders.length) return null;
    this.o.set(x, ceilingY, z);
    this.ray.set(this.o, DOWN);
    this.ray.far = 60;
    for (const h of this.ray.intersectObjects(this.colliders, false)) {
      if (h.face) {
        const n = h.face.normal.clone().applyNormalMatrix(
          new THREE.Matrix3().getNormalMatrix(h.object.matrixWorld));
        // Use the ABSOLUTE vertical component. Several surfaces in the lighthouse
        // model have inverted winding -- the terrace top reports normal.y = -1.0 --
        // and a signed test silently discards them, so the floor is not seen as
        // floor at all. Flatness is what matters here, not winding direction.
        if (Math.abs(n.y) < this.w.minGroundNormalY) continue;
      }
      return h.point.y;
    }
    return null;
  }

  /** Horizontal probes so railings and walls actually stop you. */
  wallBlocked(dx, dz, baseY) {
    const len = Math.hypot(dx, dz);
    if (len < 1e-6) return false;
    const by = baseY === undefined ? this.y : baseY;
    this.d.set(dx / len, 0, dz / len);
    this.ray.far = len + this.radius;
    for (const h of this.w.wallProbeHeights) {
      this.o.set(this.x, by + h, this.z);
      this.ray.set(this.o, this.d);
      if (this.ray.intersectObjects(this.colliders, false).length) return true;
    }
    return false;
  }

  /** True if a surface at height g under (x,z) is broad enough to stand on. */
  footprintOk(x, z, g) {
    const n = this.w.footprintProbes, r = this.radius;
    let pass = 0;
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2;
      const s = this.groundAt(x + Math.cos(a) * r, z + Math.sin(a) * r, g + this.w.stepMax);
      if (s !== null && Math.abs(s - g) <= this.w.footprintTolerance) pass++;
    }
    return pass >= this.w.footprintMinPass;
  }

  inBounds(x, z) {
    const p = this.radius;
    for (const b of this.w.bounds)
      if (x >= b.minX + p && x <= b.maxX - p && z >= b.minZ + p && z <= b.maxZ - p) return true;
    return false;
  }

  stationAt(x, z, y) {
    for (const s of this.w.stations) {
      if (y < s.yMin || y > s.yMax) continue;
      if (s.shape === "disc") {
        if (Math.hypot(x - s.cx, z - s.cz) <= s.radius) return s;
      } else if (x >= s.minX && x <= s.maxX && z >= s.minZ && z <= s.maxZ) return s;
    }
    return null;
  }

  ladderInReach() {
    for (const L of this.w.ladders) {
      const p = this.climbPos(L, Math.max(L.bottomY, Math.min(L.topY, this.y)));
      if (Math.hypot(this.x - p.x, this.z - p.z) > L.reach) continue;
      if (this.y < L.bottomY - 0.8 || this.y > L.topY + 0.8) continue;
      return L;
    }
    return null;
  }

  /** Where the body sits on ladder L at height y: along the rung line, pushed clear. */
  climbPos(L, y) {
    const t = (y - L.bottomY) / Math.max(1e-6, L.topY - L.bottomY);
    const c = Math.max(0, Math.min(1, t));
    const yr = L.facing * DEG;
    const back = L.bodyOffset || 0;
    return {
      x: lerp(L.bottom.x, L.top.x, c) + Math.sin(yr) * back,
      z: lerp(L.bottom.z, L.top.z, c) + Math.cos(yr) * back
    };
  }

  update(dt) {
    if (this.ladder) this.updateClimb(dt);
    else this.updateWalk(dt);

    this.station = this.stationAt(this.x, this.z, this.y);
    if (this.input) this.input.bodyYaw = this.bodyYaw;

    const target = this.y + this.eyeHeight;
    const k = 1 - Math.exp(-this.w.eyeSmoothing * dt);
    this.smoothEye += (target - this.smoothEye) * k;

    const wasIn = this.inFishingZone;
    const f = this.w.fishingZone;
    this.inFishingZone = !this.ladder && Math.abs(this.y - 1.0) < 0.3 &&
      this.x >= f.minX && this.x <= f.maxX && this.z >= f.minZ && this.z <= f.maxZ;
    this.zoneChanged = this.inFishingZone !== wasIn;
  }

  /** Which ladder each button offers right now, station first then proximity. */
  get climbOptions() {
    if (this.ladder) return { up: null, down: null };
    const s = this.station;
    if (s && (s.up || s.down))
      return { up: this.ladderByName(s.up), down: this.ladderByName(s.down) };
    const L = this.ladderInReach();
    if (!L) return { up: null, down: null };
    return {
      up:   this.y < L.topY - 0.15    ? L : null,
      down: this.y > L.bottomY + 0.15 ? L : null
    };
  }

  updateWalk(dt) {
    const inp = this.input;
    this.bodyYaw = inp ? inp.bodyYaw : this.bodyYaw;

    const move = inp ? inp.move : 0;
    const strafe = inp ? inp.strafe : 0;
    const yr = this.bodyYaw * DEG;
    const sp = this.w.walkSpeed;
    const dx = (-Math.sin(yr) * move + Math.cos(yr) * strafe) * sp * dt;
    const dz = (-Math.cos(yr) * move - Math.sin(yr) * strafe) * sp * dt;

    const moved = this.step(dx, dz) || this.step(dx, 0) || this.step(0, dz);
    const trying = Math.abs(move) > 0.05 || Math.abs(strafe) > 0.05;
    this.stuckFor = (trying && !moved) ? this.stuckFor + dt : 0;
    if (this.stuckFor > this.w.unstickSeconds) this.unstick();
    if (inp && inp.pressed("menuLeft")) this.unstick();

    if (!inp) return;
    const opt = this.climbOptions;
    if (inp.pressed("menuUp") && opt.up) this.attach(opt.up, 1);
    else if (inp.pressed("menuDown") && opt.down) this.attach(opt.down, -1);
    else if (inp.pressed("ladderAttach")) {
      if (opt.up) this.attach(opt.up, 1); else if (opt.down) this.attach(opt.down, -1);
    }
  }

  step(dx, dz) {
    if (Math.abs(dx) < 1e-9 && Math.abs(dz) < 1e-9) return false;
    const nx = this.x + dx, nz = this.z + dz;
    if (!this.inBounds(nx, nz)) return false;

    // ground test first: this tells us whether the destination is climbable at all
    const g = this.groundAt(nx, nz, this.y + this.w.stepMax);
    if (g === null) { this.groundOk = false; return false; }
    if (Math.abs(g - this.y) > this.w.stepMax) return false;

    // wall probes track the LOWER surface, so a riser you are legitimately
    // stepping up (or down) does not read as a wall in front of your chest
    if (this.wallBlocked(dx, dz, Math.min(this.y, g))) return false;

    if (g - this.y > this.w.stepUpThreshold && !this.footprintOk(nx, nz, g)) return false;
    this.x = nx; this.z = nz; this.y = g;
    this.groundOk = true;
    if (this.footprintOk(nx, nz, g)) this.lastGood = { x: nx, z: nz, y: g };
    return true;
  }

  /** Drop back to the last surface we knew was broad enough to stand on. */
  unstick() {
    this.stuckFor = 0;
    if (!this.lastGood) return;
    this.x = this.lastGood.x; this.z = this.lastGood.z; this.y = this.lastGood.y;
    this.groundOk = true;
  }

  attach(L, dir) {
    this.ladder = L;
    this.climbDir = dir;
    // stay clear of both ends. Attaching exactly at topY satisfied the top-exit
    // test on the very next frame, so pressing down on the mid platform grabbed
    // the ladder and instantly let go again -- which is why it never descended.
    const eps = 0.08;
    this.y = Math.max(L.bottomY + eps, Math.min(L.topY - eps, this.y));
    const p = this.climbPos(L, this.y);
    this.x = p.x; this.z = p.z;
    this.bodyYaw = L.facing;
    if (this.input) {
      this.input.lookOffset = 0;
      this.input.pitch = dir > 0 ? this.w.climbPitchUp : this.w.climbPitchDown;
    }
  }

  updateClimb(dt) {
    const inp = this.input;
    const L = this.ladder;
    this.bodyYaw = L.facing;

    let v = inp ? inp.move : 0;
    if (inp && inp.held("menuUp")) v = 1;
    if (inp && inp.held("menuDown")) v = -1;
    this.y += v * this.w.climbSpeed * dt;

    const p = this.climbPos(L, this.y);
    this.x = p.x; this.z = p.z;

    if (this.y >= L.topY)    { this.y = L.topY;    return this.detach(L.exitTop); }
    if (this.y <= L.bottomY) { this.y = L.bottomY; return this.detach(L.exitBottom); }
    if (inp && (inp.pressed("cancel") || inp.pressed("ladderAttach")))
      this.detach(this.y - L.bottomY < 0.5 ? L.exitBottom : L.exitTop);
  }

  detach(exit) {
    if (exit) {
      this.x = exit.x; this.z = exit.z;
      const g = this.groundAt(exit.x, exit.z, this.y + 0.25);
      if (g !== null) this.y = g;
    }
    this.ladder = null;
  }

  get eyeY() { return this.smoothEye; }

  applyTo(camera) {
    const inp = this.input;
    camera.position.set(this.x, this.smoothEye, this.z);
    camera.rotation.order = "YXZ";
    camera.rotation.y = (this.bodyYaw + (inp ? inp.lookOffset : 0)) * DEG;
    camera.rotation.x = (inp ? inp.pitch : 0) * DEG;
    camera.rotation.z = 0;
  }
}

export async function loadWorld(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error("world load failed: " + r.status);
  return r.json();
}
