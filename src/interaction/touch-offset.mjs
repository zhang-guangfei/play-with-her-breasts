// About half the visible length of the curled hand, from the point of
// contact down to the heel. Freeze the projection for the entire stroke.
export function wristOffset(rect, distance, fov) {
  const scale=rect.height/(2*Math.tan(fov*Math.PI/360)*distance)
  const offset=Math.min(rect.height*.23,.055*scale)
  return ({clientX,clientY})=>{
    // Taper only at the top and bottom. X is always the raw finger position.
    const y=clientY-rect.top
    const shift=Math.max(0,Math.min(offset,y*.55,(rect.height-y)*1.5))
    return {clientX,clientY:clientY-shift}
  }
}
