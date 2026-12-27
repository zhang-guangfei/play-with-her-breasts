// One tangential spring per contact patch. Positions and path length use
// metres in a common tangent frame. These are lab response parameters.
// Calibrated for the pad travel of each tool. The user multiplier remains
// independent of contact area and of the dynamic/static friction ratio.
export const FRICTION_PROFILES = Object.freeze({
  single: Object.freeze({ fullDepth: .016, staticTravel: .070, kineticRatio: .64, coefficient: .85 }),
  multi: Object.freeze({ fullDepth: .023, staticTravel: .072, kineticRatio: .74, coefficient: 1 }),
  hold: Object.freeze({ fullDepth: .014, staticTravel: .075, kineticRatio: .84, coefficient: 1.15 }),
})
const clamp = (x, max) => Math.min(max, Math.max(0, x))

export function createFriction({fullDepth=.010, staticTravel=.050, kineticRatio=.78, coefficient: base=1}={}) {
  if (![fullDepth, staticTravel, kineticRatio, base].every(Number.isFinite) || fullDepth<=0 ||
    staticTravel<=0 || kineticRatio<=0 || kineticRatio>1 || base<0 || base>2) throw new RangeError('Invalid friction profile')
  let touching, previousX, previousY, slipX, slipY, ratio, distance, sliding

  function reset() {
    touching = sliding = false
    previousX = previousY = slipX = slipY = distance = 0
    ratio = 1
  }

  function result() {
    return {
      stickX: previousX - slipX, stickY: previousY - slipY,
      slipX, slipY, sliding, distance,
    }
  }

  function step(dt, { x = 0, y = 0, pressure = 0, depth = 0, coefficient = base }) {
    if (dt < 0 || ![dt, x, y, pressure, depth, coefficient].every(Number.isFinite)) {
      throw new RangeError('Expected non-negative elapsed seconds and finite friction inputs')
    }
    const contact = pressure > 0 && depth > 0
    if (!contact || !touching) {
      // Anchor at touchdown. Air travel and a new contact location never
      // become stored force or count towards the in-contact sliding distance.
      touching = contact
      sliding = false
      previousX = slipX = x
      previousY = slipY = y
      ratio = 1
      return result()
    }
    if (!dt) {
      const state = result()
      // A paused preview can move the pointer, but cannot advance history.
      return { ...state, slipX: x - state.stickX, slipY: y - state.stickY }
    }

    // |k * stick| <= mu * N. Estimate normal load from pressure and measured
    // penetration, and express the Coulomb bound in spring travel units.
    const load = clamp(pressure, 1) * clamp(depth / fullDepth, 1)
    const limit = staticTravel * load * clamp(coefficient, 2)
    const dx = x - previousX, dy = y - previousY
    const travel = Math.hypot(dx, dy)
    sliding = false
    if (!limit) {
      const delta = Math.hypot(x - slipX, y - slipY)
      distance += delta
      sliding = delta > 0
      slipX = x
      slipY = y
      ratio = 1
    } else {
      // Resolve curved strokes with short increments. Keep the work bounded
      // when the browser delivers a large pointer or frame step.
      const steps = Math.min(64, Math.ceil(Math.max(1, dt * 360, travel / .0005)))
      const relax = 1 - Math.exp(-30 * dt / steps)
      for (let i = 1; i <= steps; i++) {
        const tx = previousX + dx * (i / steps) - slipX
        const ty = previousY + dy * (i / steps) - slipY
        const stretch = Math.hypot(tx, ty)
        if (stretch <= limit * ratio + 1e-12) {
          // A reversal first unloads the existing spring. Increasing the
          // load at rest never recovers slip accumulated on earlier strokes.
          ratio = 1
          continue
        }
        // Radial projection preserves direction. Ease towards the kinetic
        // limit, bounding the weakening by hand travel to avoid a start jerk.
        ratio -= Math.min((ratio - kineticRatio) * relax, .5 * travel / (steps * limit))
        const delta = stretch - limit * ratio
        slipX += tx * (delta / stretch)
        slipY += ty * (delta / stretch)
        distance += delta
        sliding = true
      }
    }
    previousX = x
    previousY = y
    return result()
  }

  reset()
  return { reset, step }
}
