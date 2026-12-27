import { BufferAttribute, ShaderMaterial, SkinnedMesh } from 'three'

// The contact layer owns a private geometry. Reuse its skin matrices for
// the colour pass. The layer releases the additional GPU buffers on dispose.
export function createHeatmap(mesh,layer) {
  const weights = layer.coverage()
  const values = new BufferAttribute(new Float32Array(weights.length),1)
  mesh.geometry.setAttribute('dentCoverage',new BufferAttribute(weights,1))
  mesh.geometry.setAttribute('dentMetres',values)
  const shader = new ShaderMaterial({
    transparent:true, depthWrite:false, polygonOffset:true, polygonOffsetFactor:-2, polygonOffsetUnits:-2,
    vertexShader:`
      #include <skinning_pars_vertex>
      attribute float dentMetres, dentCoverage;
      varying float amount, coverage;
      void main() {
        #include <skinbase_vertex>
        #include <begin_vertex>
        #include <skinning_vertex>
        #include <project_vertex>
        amount = dentMetres * 50.;
        coverage = dentCoverage;
      }`,
    fragmentShader:`
      varying float amount, coverage;
      void main() {
        float value = clamp(amount,0.,1.);
        // The blue resting field marks the responsive mesh. Only real
        // displacement changes the hue, on a fixed 0–20 mm scale.
        float base = .58*smoothstep(.001,.95,coverage);
        float alpha = max(base,.93*smoothstep(.001,.022,value));
        if (alpha < .001) discard;
        vec3 color = mix(vec3(.018,.13,.81),vec3(.03,.92,.79),smoothstep(0.,.26,value));
        color = mix(color,vec3(1.,.78,.015),smoothstep(.26,.50,value));
        color = mix(color,vec3(.98,.024,.05),smoothstep(.5,1.,value));
        gl_FragColor = vec4(color,alpha);
        #include <colorspace_fragment>
      }`,
  })
  const overlay = new SkinnedMesh(mesh.geometry,shader)
  overlay.bind(mesh.skeleton,mesh.bindMatrix)
  overlay.frustumCulled=false
  overlay.renderOrder=14
  overlay.visible=false
  mesh.add(overlay)
  let displaced=false
  return {
    refresh(enabled) {
      overlay.visible=enabled
      if (!enabled) return layer.measure()
      const peak=layer.measure(values.array)
      // Upload a final all-zero frame on release to clear the last hot spots.
      if (peak>0 || displaced) values.needsUpdate=true
      displaced=peak>0
      return peak
    },
    dispose() {
      overlay.removeFromParent()
      shader.dispose()
    },
  }
}
