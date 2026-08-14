/**
 * kart_v003.js
 * Drivable go-kart. Arcade handling, not a simulation.
 *
 * Staying off the lighthouse needs exactly one rule: all four corners must sit on
 * ground within tolerance of Y=1.0. The ramp climbs to 1.47 and the terrace is at
 * 1.48, so both are excluded automatically with no hand-drawn no-drive zones.
 *
 * Obstacle probes fire from every corner at several heights, because the dock's
 * lower rail bar sits 0.39 m above the deck and a single low probe slid under it.
 *
 * Exiting searches a ring around the kart for a spot with valid ground, no wall in
 * between, and a footprint the player can actually stand on, so pulling up against
 * a railing never drops you inside it.
 */

import * as THREE from "three";

const DEG = Math.PI / 180;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

export class Kart {
  constructor(cfg, gltfScene, player, colliders, groundColliders) {
    this.c = cfg;
    this.player = player;
    this.colliders = colliders;                       // everything, for wall probes
    this.ground = groundColliders || colliders;       // terrain only, for wheel contact

    this.root = gltfScene;
    this.body = gltfScene.getObjectByName("Kart_Body");
    this.wheels = {
      fl: gltfScene.getObjectByName("Kart_Wheel_FrontLeft"),
      fr: gltfScene.getObjectByName("Kart_Wheel_FrontRight"),
      rl: gltfScene.getObjectByName("Kart_Wheel_RearLeft"),
      rr: gltfScene.getObjectByName("Kart_Wheel_RearRight")
    };
    for (const k in this.wheels) {
      const w = this.wheels[k];
      if (!w) continue;
      w.userData.rest = w.position.clone();
      w.userData.spin = 0;
    }

    this.x = cfg.spawn.x;
    this.z = cfg.spawn.z;
    this.y = cfg.ground.level;
    this.yaw = cfg.spawn.yaw;
    this.speed = 0;
    this.steer = 0;
    this.driving = false;

    this.ray = new THREE.Raycaster();
    this.o = new THREE.Vector3();
    this.d = new THREE.Vector3();
    this.place();
  }

  place() {
    this.root.position.set(this.x, this.y, this.z);
    this.root.rotation.set(0, this.yaw * DEG, 0);
  }

  groundAt(x, z, ceil) {
    this.o.set(x, ceil, z);
    this.ray.set(this.o, new THREE.Vector3(0, -1, 0));
    this.ray.far = 40;
    const h = this.ray.intersectObjects(this.ground, false);
    return h.length ? h[0].point.y : null;
  }

  corners(x, z, yaw) {
    const s = Math.sin(yaw * DEG), c = Math.cos(yaw * DEG);
    const L = this.c.body.halfLength, W = this.c.body.halfWidth;
    const out = [];
    for (const [dx, dz] of [[-W, -L], [W, -L], [-W, L], [W, L]]) {
      out.push([x + dx * c - dz * s, z + dx * s + dz * c]);
    }
    return out;
  }

  /** All four wheels on flat ground at the island level, and nothing in the way. */
  canOccupy(x, z, yaw, dx, dz) {
    const g = this.c.ground;
    for (const [cx, cz] of this.corners(x, z, yaw)) {
      const h = this.groundAt(cx, cz, g.level + 0.6);
      if (h === null || Math.abs(h - g.level) > g.tolerance) return false;
    }
    // Probe from all four corners at several heights. A single centre probe at
    // 0.30 passed underneath the dock's lower rail bar (0.39 above the deck),
    // so a wheel could slide under the railing and jam.
    const len = Math.hypot(dx, dz);
    if (len > 1e-6) {
      this.d.set(dx / len, 0, dz / len);
      const reach = len + 0.20;
      const pts = this.corners(this.x, this.z, yaw);
      pts.push([this.x, this.z]);
      for (const [px, pz] of pts) {
        for (const h of this.c.body.probeHeights) {
          this.o.set(px, g.level + h, pz);
          this.ray.set(this.o, this.d);
          this.ray.far = reach;
          if (this.ray.intersectObjects(this.colliders, false).length) return false;
        }
      }
    }
    return true;
  }

  nearPlayer() {
    return Math.hypot(this.player.x - this.x, this.player.z - this.z) < this.c.enter.radius
        && Math.abs(this.player.y - this.y) < 1.2;
  }

  enter(input) {
    this.driving = true;
    this.speed = 0;
    if (input) { input.lookOffset = 0; input.pitch = 0; }
  }

  /** Ring search for somewhere safe to stand, driver's side first. */
  findExit() {
    const e = this.c.exit;
    const order = [90, -90, 180, 135, -135, 45, -45, 0];
    for (const r of [e.radius, e.fallbackRadius]) {
      for (const rel of order) {
        const a = (this.yaw + rel) * DEG;
        const px = this.x - Math.sin(a) * r;
        const pz = this.z - Math.cos(a) * r;

        const g = this.player.groundAt(px, pz, this.c.ground.level + 0.6);
        if (g === null || Math.abs(g - this.c.ground.level) > 0.45) continue;
        if (!this.player.inBounds(px, pz)) continue;
        if (!this.player.footprintOk(px, pz, g)) continue;

        this.d.set(px - this.x, 0, pz - this.z);
        const len = this.d.length();
        this.d.normalize();
        this.o.set(this.x, this.c.ground.level + 0.9, this.z);
        this.ray.set(this.o, this.d);
        this.ray.far = len;
        if (this.ray.intersectObjects(this.colliders, false).length) continue;

        return { x: px, z: pz, y: g };
      }
    }
    return { x: this.x, z: this.z, y: this.y };
  }

  exit(input) {
    this.driving = false;
    this.speed = 0;
    const spot = this.findExit();
    this.player.x = spot.x;
    this.player.z = spot.z;
    this.player.y = spot.y;
    this.player.bodyYaw = this.yaw + 90;
    if (input) { input.bodyYaw = this.player.bodyYaw; input.lookOffset = 0; input.pitch = 0; }
    return spot;
  }

  update(dt, input) {
    if (this.driving && input) this.drive(dt, input);
    this.place();
    this.spinWheels(dt);
  }

  drive(dt, input) {
    const d = this.c.drive;
    const th = input.moveAxis;

    if (th > 0.05)        this.speed += d.accel * th * dt;
    else if (th < -0.05)  this.speed -= d.brake * -th * dt;
    else {
      const drop = d.coastDrag * dt;
      this.speed -= Math.sign(this.speed) * Math.min(Math.abs(this.speed), drop);
    }
    this.speed = clamp(this.speed, -d.reverseSpeed, d.topSpeed);

    // steering authority grows with speed, so no pivoting on the spot
    this.steer = -input.steerAxis;
    const grip = Math.min(1, Math.abs(this.speed) / d.turnSpeedRef);
    const dir = this.speed >= 0 ? 1 : -1;
    this.yaw += this.steer * d.maxTurnRate * grip * dir * dt;

    const a = this.yaw * DEG;
    const dx = -Math.sin(a) * this.speed * dt;
    const dz = -Math.cos(a) * this.speed * dt;

    if (this.canOccupy(this.x + dx, this.z + dz, this.yaw, dx, dz)) {
      this.x += dx; this.z += dz;
      this.distance = (this.distance || 0) + Math.hypot(dx, dz) * Math.sign(this.speed);
    } else {
      this.speed *= -0.15;                 // bump back off the obstacle
      this.stuckFor = (this.stuckFor || 0) + dt;
      if (this.stuckFor > 1.0) {           // wedged: reverse straight out
        const back = 0.35;
        if (this.canOccupy(this.x - dx / (Math.hypot(dx, dz) || 1) * back, 
                           this.z - dz / (Math.hypot(dx, dz) || 1) * back, this.yaw, 0, 0)) {
          this.x -= dx / (Math.hypot(dx, dz) || 1) * back;
          this.z -= dz / (Math.hypot(dx, dz) || 1) * back;
        }
        this.stuckFor = 0;
      }
    }
    if (this.canOccupy(this.x, this.z, this.yaw, 0, 0)) this.stuckFor = 0;

    this.player.x = this.x;
    this.player.z = this.z;
    this.player.y = this.y;
  }

  spinWheels(dt) {
    const w = this.c.wheels;
    const roll = this.speed * dt;
    for (const k of ["fl", "fr", "rl", "rr"]) {
      const o = this.wheels[k];
      if (!o) continue;
      const r = k[0] === "f" ? w.frontRadius : w.rearRadius;
      o.userData.spin += roll / r;
      const steerRad = (k[0] === "f" ? this.steer * this.c.drive.maxSteerDeg : 0) * DEG;
      o.rotation.set(o.userData.spin, steerRad, 0, "YXZ");
    }
  }

  applyCamera(camera, input) {
    const a = this.yaw * DEG;
    camera.position.set(
      this.x - Math.sin(a) * this.c.seat.offsetZ,
      this.y + this.c.seat.eyeHeight,
      this.z - Math.cos(a) * this.c.seat.offsetZ);
    camera.rotation.order = "YXZ";
    camera.rotation.y = (this.yaw + (input ? input.lookOffset : 0)) * DEG;
    camera.rotation.x = (input ? input.pitch : 0) * DEG;
    camera.rotation.z = 0;
  }

  get speedKph() { return Math.abs(this.speed) * 3.6; }
}
