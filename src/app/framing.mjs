// Mobile frame limits in metres at z=0. Keep the lower edge anchored
// when a narrow viewport needs extra height to fit the full width.
const torsoViews = {
  home:  { bottom:1.000, top:1.670, fov:17.18 },
  focus: { bottom:.992,  top:1.384, fov:13.93 },
}

// The default clothed mesh spans 232 mm at the focus plane. Allow room for
// motion on both sides and follow the width of the larger shape presets.
export function torsoFrame(view,aspect,size=.6) {
  const base=torsoViews[view]
  if (!base) return null
  const width=.256+.24*Math.max(0,size-.6)
  const slope=Math.tan(base.fov*Math.PI/360)
  const height=Math.max(base.top-base.bottom,width/aspect)
  return {center:base.bottom+height/2,distance:height/(2*slope)}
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
  if (torsoViews[view]) return (compact ? .969 : .995) + Math.min(0,rise)
  return 1.035 + rise
}
