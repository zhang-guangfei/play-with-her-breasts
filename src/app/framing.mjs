// Keep vertical landmarks in frame independently of screen aspect.
// Leave enough room below the navel to hide even the far side of the cut.
const torsoViews = {
  home:  { center:1.345, distance:2.15, fov:17.18 },
  focus: { center:1.198, distance:1.52, fov:13.93 },
}

// The default clothed mesh spans 232 mm at the focus plane. Allow room for
// motion on both sides and follow the width of the larger shape presets.
export function torsoFrame(view,aspect,size=.6) {
  const base=torsoViews[view]
  if (!base) return null
  const width=.256+.24*Math.max(0,size-.6)
  const slope=Math.tan(base.fov*Math.PI/360)
  const distance=Math.max(base.distance,width/(2*aspect*slope))
  // Keep the same lower sight line as the viewport gets taller.
  return {center:base.center+(distance-base.distance)*slope,distance}
}

export function fieldOfView(view,aspect,compact) {
  if (!compact) return 25
  if (torsoViews[view]) return torsoViews[view].fov
  const minAspect=view==='portrait' ? .84 : .6
  return 360/Math.PI*Math.atan(Math.tan(25*Math.PI/360)*Math.max(1,minAspect/aspect))
}

// A jump can lift the cut plane into the viewport. Keep it below the
// bottom of these two presets while allowing the actual jump to stay visible.
export function waistCut(view,compact,rise) {
  if (view==='full') return -1
  if (compact && torsoViews[view]) return .989 + Math.min(0,rise)
  return 1.035 + rise
}
