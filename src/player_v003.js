/**
 * player_v003.js
 * Ground height is raycast against the actual model geometry, so stairs, ramps,
 * kerbs and every platform work without being described by hand.
 *
 * Walls need no blockers: walking into the tower puts the downward ray on the
 * tower's roof, which is far more than stepMax above you, so the move is rejected.
 * Bounds rectangles exist only to stop you strolling onto open water.
 */

import * as THREE from "three";

const DEG = Math.PI / 180;
const DOWN = new THREE.Vector3(0, -1, 0);

export class Player {
  constructor(world, input, colliders) {
    this.w = world;
    this.input = input;
    this.colliders = colliders || [];

    this.ray = new THREE.Raycaster();
    this.ray.far = 60;
    this.origin = new THREE.Vector3();

    this.x = world.spawn.x;
    this.z = world.spawn.z;
    this.y = world.spawn.y;
    this.bodyYaw = world.spawn.yaw;

    this.groundOk = true;
    this.inFishingZone = false;
    this.zoneChanged = false;
    this.ladder = null;
    this.nearLadder = null;

    if (input) input.bodyYaw = this.bodyYaw;
    const g = this.groundAt(this.x, this.z, this.y + 3);
    if (g !== null) this.y = g;
  }

  /** Highest surface at (x,z) at or below ceilingY, or null. */
  groundAt(x, z, ceilingY) {
    if (!this.colliders.length) return null;
    this.origin.set(x, ceilingY, z);
    this.ray.set(this.origin, DOWN);
    const hits = this.ray.intersectObjects(this.colliders, false);
    for (const h of hits) {
      if (h.face) {
        const n = h.face.normal.clone()
          .applyNormalMatrix(new THREE.Matrix3().getNormalMatrix(h.object.matrixWorld));
        if (n.y < this.w.minGroundNormalY) continue;
      }
      return h.point.y;
    }
    return null;
  }

  inBounds(x, z) {
    const p = this.w.playerRadius;
    for (const b of this.w.bounds)
      if (x >= b.minX + p && x <= b.maxX - p && z >= b.minZ + p && z <= b.maxZ - p) return true;
    return false;
  }

  ladderInReach() {
    for (const L of this.w.ladders) {
      if (Math.hypot(this.x - L.x, this.z - L.z) > L.reach) continue;
      if (this.y < L.bottomY - 0.8 || this.y > L.topY + 0.8) continue;
      return L;
    }
    return null;
  }

  update(dt) {
    if (this.ladder) this.updateClimb(dt);
    else this.updateWalk(dt);

    if (this.input) this.input.bodyYaw = this.bodyYaw;

    const wasIn = this.inFishingZone;
    const f = this.w.fishingZone;
    this.inFishingZone = !this.ladder && Math.abs(this.y - 1.0) < 0.3 &&
      this.x >= f.minX && this.x <= f.maxX && this.z >= f.minZ && this.z <= f.maxZ;
    this.zoneChanged = this.inFishingZone !== wasIn;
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

    if (!this.step(this.x + dx, this.z + dz)) {
      this.step(this.x + dx, this.z);
      this.step(this.x, this.z + dz);
    }

    this.nearLadder = this.ladderInReach();
    if (this.nearLadder && inp) {
      const L = this.nearLadder;
      const up = inp.pressed("menuUp") || inp.pressed("ladderAttach");
      const dn = inp.pressed("menuDown");
      if ((up && this.y < L.topY - 0.1) || (dn && this.y > L.bottomY + 0.1)) {
        this.ladder = L;
        this.x = L.x; this.z = L.z;
        this.y = Math.max(L.bottomY, Math.min(L.topY, this.y));
        this.bodyYaw = L.facing;
      }
    }
  }

  step(nx, nz) {
    if (!this.inBounds(nx, nz)) return false;
    const g = this.groundAt(nx, nz, this.y + this.w.stepMax);
    if (g === null) { this.groundOk = false; return false; }
    if (Math.abs(g - this.y) > this.w.stepMax) return false;
    this.x = nx; this.z = nz; this.y = g;
    this.groundOk = true;
    return true;
  }

  updateClimb(dt) {
    const inp = this.input;
    const L = this.ladder;
    this.bodyYaw = L.facing;

    let v = inp ? inp.move : 0;
    if (inp && inp.held("menuUp")) v = 1;
    if (inp && inp.held("menuDown")) v = -1;
    this.y += v * this.w.climbSpeed * dt;

    if (this.y >= L.topY)    { this.y = L.topY;    return this.detach(L.exitTop); }
    if (this.y <= L.bottomY) { this.y = L.bottomY; return this.detach(L.exitBottom); }
    if (inp && (inp.pressed("cancel") || inp.pressed("ladderAttach")))
      this.detach(this.y - L.bottomY < 0.5 ? L.exitBottom : L.exitTop);
  }

  detach(exit) {
    if (exit) {
      this.x = exit.x; this.z = exit.z;
      const g = this.groundAt(exit.x, exit.z, this.y + 1.5);
      if (g !== null) this.y = g;
    }
    this.ladder = null;
  }

  get eyeY() { return this.y + this.w.eyeHeight; }

  applyTo(camera) {
    const inp = this.input;
    camera.position.set(this.x, this.eyeY, this.z);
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
