// Estimate the palm-to-wrist distance in CSS pixels at the current zoom.
// Capture one mapping per gesture so switching modes cannot jerk a held hand.
export function wristOffset(rect, distance, fov) {
  const scale=rect.height/(2*Math.tan(fov*Math.PI/360)*distance)
  const x=Math.min(rect.width*.18,82,Math.max(28,.038*scale))
  const y=Math.min(rect.height*.23,96,Math.max(38,.046*scale))
  // Keep the whole surface reachable. Taper to zero near both edges without
  // clamping several finger positions onto the same point.
  function shift(value,origin,span,amount) {
    const p=value-origin
    return value-Math.max(0,Math.min(amount,p*.55,(span-p)*1.5))
  }
  return ({clientX,clientY})=>({
    clientX:shift(clientX,rect.left,rect.width,x),
    clientY:shift(clientY,rect.top,rect.height,y),
  })
}
