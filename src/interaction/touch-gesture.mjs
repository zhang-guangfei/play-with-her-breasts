// OrbitControls must see the raw pointer stream from the first touchdown,
// even when the first finger is manipulating the model. Disable only its
// one-finger action so a second finger can use the current pan/pinch origin.
export function createTouchGesture(orbit, cancelContact) {
  const one=orbit.touches.ONE
  const active=new Set()
  let pending
  function discard() {
    if (!pending) return
    clearTimeout(pending.timer)
    pending=null
  }
  function commit() {
    const begin=pending?.begin
    discard()
    begin?.()
  }
  function down(id) {
    active.add(id)
    if (active.size===1) return true
    orbit.touches.ONE=null
    discard()
    if (active.size===2) cancelContact()
    return false
  }
  function contact(begin,playing) {
    orbit.touches.ONE=null
    // A two-finger camera gesture should not interrupt a playing routine.
    // Manual input stays immediate. A short single tap commits on lift.
    if (playing) pending={begin,timer:setTimeout(commit,90)}
    else begin()
  }
  function end(id,up) {
    if (!active.delete(id) || active.size) return
    if (up) commit()
    else discard()
    orbit.touches.ONE=one
  }
  function reset() {
    discard()
    active.clear()
    orbit.touches.ONE=one
  }
  return {down,contact,end,reset,discard}
}
