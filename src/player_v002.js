/**
 * player_v002.js
 * Multi-level first person walker: rect / ramp / disc regions, blockers, ladders.
 *
 * Body facing and camera facing are separate. Movement follows bodyYaw (left stick);
 * the camera adds input.lookOffset (right stick) on top. Y-up, metres, waterline Y=0.
 */

const DEG = Math.PI / 180;

function insideRect(r, x, z, pad) {
  return x >= r.minX + pad && x <= r.maxX - pad && z >= r.minZ + pad && z <= r.maxZ - pad;
}
function insideDisc(r, x, z, pad) {
  const d = Math.hypot(x - r.cx, z - r.cz);
  const inner = r.innerRadius || 0;
  return d <= r.radius - pad && d >= inner + pad;
}

export class Player {
  constructor(world, input) {
    this.w = world;
    this.input = input;
    this.x = world.spawn.x;
    this.z = world.spawn.z;
    this.y = 1.0;
    this.bodyYaw = world.spawn.yaw;

    this.region = null;
    this.inFishingZone = false;
    this.zoneChanged = false;

    this.ladder = null;         // currently attached ladder, or null
    this.nearLadder = null;     // ladder in reach, or null
    this.justAttached = false;
    this.justDetached = false;

    if (input) input.bodyYaw = this.bodyYaw;
  }

  regionHeight(r, x, z) {
    if (r.type === "ramp") {
      const t = r.axis === "x"
        ? (x - r.minX) / (r.maxX - r.minX)
        : (z - r.minZ) / (r.maxZ - r.minZ);
      return r.y0 + (r.y1 - r.y0) * Math.max(0, Math.min(1, t));
    }
    return r.y;
  }

  contains(r, x, z, pad) {
    if (r.type === "disc") return insideDisc(r, x, z, pad);
    return insideRect(r, x, z, pad);
  }

  blocked(x, z, y) {
    const pad = this.w.playerRadius;
    for (const b of this.w.blockers) {
      if (y < b.yMin - 0.01 || y > b.yMax + 0.01) continue;
      if (b.type === "disc") {
        if (Math.hypot(x - b.cx, z - b.cz) < b.radius + pad) return true;
      } else if (x > b.minX - pad && x < b.maxX + pad && z > b.minZ - pad && z < b.maxZ + pad) {
        return true;
      }
    }
    return false;
  }

  /** Best region under (x,z) reachable from height fromY, or null. */
  regionAt(x, z, fromY) {
    const pad = this.w.playerRadius;
    let best = null, bestD = Infinity;
    for (const r of this.w.regions) {
      if (!this.contains(r, x, z, pad)) continue;
      const h = this.regionHeight(r, x, z);
      const d = Math.abs(h - fromY);
      if (d > this.w.stepMax) continue;
      if (d < bestD) { bestD = d; best = r; }
    }
    return best;
  }

  ladderInReach() {
    for (const L of this.w.ladders) {
      if (Math.hypot(this.x - L.x, this.z - L.z) > L.reach) continue;
      if (this.y < L.bottomY - 0.6 || this.y > L.topY + 0.6) continue;
      return L;
    }
    return null;
  }

  update(dt) {
    const inp = this.input;
    this.justAttached = this.justDetached = false;

    if (this.ladder) { this.updateClimb(dt); }
    else { this.updateWalk(dt); }

    if (inp) inp.bodyYaw = this.bodyYaw;

    const wasIn = this.inFishingZone;
    const f = this.w.fishingZone;
    this.inFishingZone = !this.ladder && Math.abs(this.y - 1.0) < 0.2 &&
      this.x >= f.minX && this.x <= f.maxX && this.z >= f.minZ && this.z <= f.maxZ;
    this.zoneChanged = this.inFishingZone !== wasIn;
  }

  updateWalk(dt) {
    const inp = this.input;
    this.bodyYaw = inp ? inp.bodyYaw : this.bodyYaw;

    const move = inp ? inp.move : 0;
    const strafe = inp ? inp.strafe : 0;
    const yr = this.bodyYaw * DEG;
    const fx = -Math.sin(yr), fz = -Math.cos(yr);
    const rx =  Math.cos(yr), rz = -Math.sin(yr);
    const sp = this.w.walkSpeed;
    const dx = (fx * move + rx * strafe) * sp * dt;
    const dz = (fz * move + rz * strafe) * sp * dt;

    this.tryMove(dx, dz);

    this.nearLadder = this.ladderInReach();
    if (this.nearLadder && inp) {
      const up = inp.pressed("menuUp") || inp.pressed("ladderAttach");
      const dn = inp.pressed("menuDown");
      const canUp = this.y < this.nearLadder.topY - 0.1;
      const canDn = this.y > this.nearLadder.bottomY + 0.1;
      if ((up && canUp) || (dn && canDn)) {
        this.ladder = this.nearLadder;
        this.x = this.ladder.x;
        this.z = this.ladder.z;
        this.y = Math.max(this.ladder.bottomY, Math.min(this.ladder.topY, this.y));
        this.bodyYaw = this.ladder.facing;
        this.justAttached = true;
      }
    }
  }

  tryMove(dx, dz) {
    const step = (nx, nz) => {
      const r = this.regionAt(nx, nz, this.y);
      if (!r) return false;
      const h = this.regionHeight(r, nx, nz);
      if (this.blocked(nx, nz, h)) return false;
      this.x = nx; this.z = nz; this.y = h; this.region = r;
      return true;
    };
    if (step(this.x + dx, this.z + dz)) return;
    step(this.x + dx, this.z);
    step(this.x, this.z + dz);
  }

  updateClimb(dt) {
    const inp = this.input;
    const L = this.ladder;
    this.bodyYaw = L.facing;

    let v = 0;
    if (inp) {
      v = inp.move;
      if (inp.held("menuUp")) v = 1;
      if (inp.held("menuDown")) v = -1;
    }
    this.y += v * this.w.climbSpeed * dt;

    if (this.y >= L.topY) { this.y = L.topY; this.detach(L.exitTop); return; }
    if (this.y <= L.bottomY) { this.y = L.bottomY; this.detach(L.exitBottom); return; }
    if (inp && (inp.pressed("cancel") || inp.pressed("ladderAttach"))) {
      this.detach(this.y - L.bottomY < 0.5 ? L.exitBottom : L.exitTop);
    }
  }

  detach(exit) {
    if (exit) {
      const r = this.regionAt(exit.x, exit.z, this.y);
      this.x = exit.x; this.z = exit.z;
      if (r) { this.y = this.regionHeight(r, exit.x, exit.z); this.region = r; }
    }
    this.ladder = null;
    this.justDetached = true;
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
  const res = await fetch(url);
  if (!res.ok) throw new Error("world load failed: " + res.status);
  return res.json();
}
