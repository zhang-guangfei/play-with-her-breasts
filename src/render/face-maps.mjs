// Port of StylizedPBR/01_半写实卡通着色器/05_实验代码/半写实实验室/src/face-surface.mjs.
// 0000 shares UV0 with the lab's 00 head. Generate at half resolution so
// the offline build needs neither external images nor the other lab.
import {DataTexture,LinearFilter,LinearMipmapLinearFilter} from 'three'

// Original 00-only relief atlas. Units of the height field are fractions
// of UV span, not millimetres. The glTF V axis runs from brow to jaw.
// Store slopes, not direction vectors, for linear mip filtering and blending.
// R,G = 128 + 512 * (-dh/du,-dh/dv), B = roughness offset, A = diffusion.
const bite=x=>Math.max(0,Math.min(255,Math.round(x)))
const bell=x=>Math.exp(-x*x)
const dot=(x,y)=>Math.exp(-(x*x+y*y))
function texture(data,n,name){
  const t=new DataTexture(data,n,n)
  t.name=name
  t.magFilter=LinearFilter;t.minFilter=LinearMipmapLinearFilter
  t.anisotropy=2;t.generateMipmaps=true;t.needsUpdate=true
  return t
}
function gradients(data,h,n,unit){
  for(let j=0;j<n;j++){
    const up=(j+n-1)%n*n,down=(j+1)%n*n
    for(let i=0;i<n;i++){
      const k=j*n+i
      data[4*k]=bite(128+unit*(h[j*n+(i+n-1)%n]-h[j*n+(i+1)%n]))
      data[4*k+1]=bite(128+unit*(h[up+i]-h[down+i]))
    }
  }
}
export function faceReliefMap(n=1024){
  const data=new Uint8Array(n*n*4),h=new Float32Array(n*n)
  data.fill(128)
  for(let j=Math.floor(n*.40);j<n*.88;j++){
    const v=(j+.5)/n
    for(let i=n/2;i<n*.78;i++){
      const u=(i+.5)/n-.5
      const lid=dot((u-.126)/.061,(v-.614+.011*((u-.128)/.083)**2)/.0063)
      const cheek=dot((u-.127)/.061,(v-.654)/.036)
      const bridge=dot(u/.018,(v-.624)/.026)
      const tip=dot(u/.0105,(v-.653)/.008)
      const alar=dot((u-.0155)/.0065,(v-.661)/.0047)
      const philtrum=dot(u/.0052,(v-.691)/.013)
      // Stop on the interior side of the folded lip UV. Keep smile corners soft.
      const fade=bell((u/.029)**2)
      const upper=fade*bell((v-.724+.002*bell((u-.011)/.006))/.0038)
      const lower=fade*bell((v-.738+.002*(u/.024)**2)/.0054)
      const hollow=dot(u/.026,(v-.753)/.0063)
      const height=.00069*lid+.0041*cheek+.00140*bridge+.00178*tip+
        .00064*alar-.00019*philtrum+.00042*upper+.00082*lower-.00032*hollow
      const finish=-.105*cheek-.119*lid-.068*bridge-.164*tip-.084*alar-.11*upper-.174*lower
      const diffusion=.13*cheek-.23*lid+.09*tip+.11*alar-.24*(upper+lower)-.12*bridge
      const a=j*n+i,b=j*n+n-1-i
      h[b]=h[a]=height
      data[4*b+2]=data[4*a+2]=bite(128+finish*512)
      data[4*b+3]=data[4*a+3]=bite(128+diffusion*384)
    }
  }
  gradients(data,h,n,n*256)
  return texture(data,n,'00 · structure / finish / scatter')
}

// Independent response fields for the 00 face. UV0, no baked light direction.
// R shifts incidence on soft planes, G marks small recesses, B weights
// the narrower reflection lobe and A gives local diffusion permeability.
export function faceOpticsMap(n=512){
  const a=new Uint8Array(n*n*4)
  for(let j=0;j<n;j++){
    const v=(j+.5)/n
    for(let i=n/2;i<n;i++){
      const u=(i+.5)/n-.5
      const cheek=dot((u-.127)/.071,(v-.653)/.045)
      const lid=dot((u-.124)/.061,(v-.609+.009*((u-.128)/.077)**2)/.009)
      const bridge=dot(u/.018,(v-.623)/.030)
      const nose=dot(u/.010,(v-.654)/.0086)
      const under=dot(u/.027,(v-.666)/.014)
      const wing=dot((u-.011)/.007,(v-.662)/.004)
      const lip=dot(u/.032,(v-.736)/.009)
      const seam=dot(u/.036,(v-.731)/.0031)
      const lower=dot(u/.029,(v-.754)/.007)
      const k=4*(j*n+i),m=4*(j*n+n-1-i)
      a[k]=a[m]=bite(255*(under+.15*cheek+.16*bridge))
      a[k+1]=a[m+1]=bite(255*(.70*lid+.78*wing+.66*seam+.43*lower))
      a[k+2]=a[m+2]=bite(255*(.045+.40*lid+.38*cheek+.32*bridge+.91*nose+.91*lip))
      a[k+3]=a[m+3]=bite(255*(.76+.28*cheek-.52*under-.60*seam-.38*lip-.42*lid-.27*nose))
    }
  }
  return texture(a,n,'00 · incidence / recess / film / diffusion')
}
