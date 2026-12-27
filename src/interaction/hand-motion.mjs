// Display-only filtering. The collision pass reconstructs its own hand from
// the current surface every step. Keep filter history separate for each side.
export function createHandMotion() {
  const previous=new WeakMap()
  function show(mesh,dt,tau,resting=false) {
    const bones=mesh.skeleton.bones
    let state=previous.get(mesh)
    if (!tau) {
      if(state) previous.delete(mesh)
      return 1
    }
    if (!state) {
      state={position:mesh.position.clone(),rotation:mesh.quaternion.clone(),
        joints:bones.map(b=>b.quaternion.clone()),fade:1}
      previous.set(mesh,state)
      return 1
    }
    // A hand fading out may have a raw pose left by an earlier substep.
    // Preserve its last displayed position all the way through the fade.
    if (resting) dt=0
    const distance=state.position.distanceTo(mesh.position)
    // After a cut to a remote location, fade in there instead of drawing
    // a hand travelling through the model. The other hand fades separately.
    if (dt && distance>.16) {
      previous.delete(mesh)
      show(mesh,0,tau)
      previous.get(mesh).fade=0
      return 0
    }
    const t=-Math.expm1(-dt/tau)
    state.fade+=t*(1-state.fade)
    // Bound visual lag to a few millimetres, including during quick
    // reversals. Dampen joint chatter with shortest-arc interpolation.
    const follow=dt?Math.max(t,1-.005/Math.max(.005,distance)):0
    state.position.lerp(mesh.position,follow)
    // A fast translation shouldn't also snap the wrist. Give the wrist a
    // shorter, independent response to limit the resulting fingertip lag.
    state.rotation.slerp(mesh.quaternion,-Math.expm1(-dt/Math.min(.03,tau*.5)))
    mesh.position.copy(state.position)
    mesh.quaternion.copy(state.rotation)
    for(let i=1;i<bones.length;i++) {
      const q=bones[i].quaternion
      state.joints[i].slerp(q,t)
      q.copy(state.joints[i])
    }
    mesh.updateMatrixWorld(true)
    return state.fade
  }
  return {show,forget:mesh=>previous.delete(mesh)}
}
