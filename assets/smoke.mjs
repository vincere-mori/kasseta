import {deflateSync, crc32} from 'node:zlib'
import {writeFileSync} from 'node:fs'

// node assets/smoke.mjs пересобирает 90 кадров для режима «Турбо»
const width = 400, height = 90, frames = 90
const atlas = Buffer.alloc((width + 1) * height * frames)
const density = new Float32Array(width * height)
let seed = 12777
const random = () => ((seed = Math.imul(seed, 1664525) + 1013904223 >>> 0) / 4294967296)
const normal = () => random()+random()+random()+random()-2
const fade = x => Math.min(1, Math.max(0, x))
const mix = (a,b,t) => a + (b-a)*t

// воздушные вихри поднимаются медленнее самой струи
function plume(cx, side, start, strength) {
  const vortices = []
  for (let j = 0; j < 24; j++) {
    const k = j % 2 ? 1 : -1
    const radius = 5 + random() * 12
    vortices.push({x:normal()*24, y:random()*140-80, radius, speed: .55+.42*random(), spin:k*(.48+random()*.82)})
  }
  const particles = []
  const phase = side*2.2+1
  return frame => {
    const time = frame-start
    if (time < 0) return
    for (let sub = 0; sub < 2; sub++) {
      const t = time+sub*.5
      const pressure = fade((t+1)/7)*fade((52-t)/24) * (.65+.35*Math.sin(t*.21+phase))
      if (pressure>0) for(let i=0;i<150;i++){
        const vent = random()<.68 ? 0 : side ? -12 : 16
        const spread = normal()*4.5
        particles.push({x:vent+spread, y:-random()*4-1, z:normal(), vx:0, vy:1.84+random()*.46,
          mass:pressure*strength*(vent ? .72 : 1)})
      }
      for (const v of vortices) {
        v.y+=v.speed*.5
        v.x-=.17
      }
      for(const p of particles) {
        if(p.y>height+6) continue
        const shear = fade((p.y+2)/38)
        let u = -.15 + .36*Math.sin(.17*t+phase + p.z*.5) - .48*shear
        let v = 2.1 - .82*shear + .2*p.z
        for(const eddy of vortices) {
          const x = p.x-eddy.x, y=p.y-eddy.y
          const d = (x*x+y*y)/(eddy.radius*eddy.radius)
          if (d>6) continue
          const w = shear * eddy.spin * (1-d/6)**2 / ((1+d)*eddy.radius)
          u -= y*w*3.25
          v += x*w*2.3
        }
        u += shear*.39*Math.sin(.16*p.y-.31*t+phase+p.z)
        v += shear*.33*Math.sin(.27*p.x+.12*t+p.z)
        p.vx = mix(p.vx,u,.28)
        p.vy = mix(p.vy,v,.24)
        p.x += .5*p.vx + shear*normal()*.42
        p.y += .5*p.vy + shear*normal()*.25
        p.mass *= .997-.008*shear
      }
    }
    const end = fade((frames-1-frame)/24)
    for(const p of particles) {
      const x=cx+1.24*p.x, y=height-1-p.y
      if(x<2||x>=width-2||y<1||y>=height-1)continue
      const mass = p.mass*end*fade((y-(side?13:0))/32)*fade((height-y)/4)
      const ix=Math.floor(x),iy=Math.floor(y),fx=x-ix,fy=y-iy
      const n=iy*width+ix
      density[n]+=mass*(1-fx)*(1-fy)
      density[n+1]+=mass*fx*(1-fy)
      density[n+width]+=mass*(1-fx)*fy
      density[n+width+1]+=mass*fx*fy
    }
  }
}

const left = plume(101,0,0,1.22)
const right = plume(352,1,5,.95)
const temp = new Float32Array(density.length)
for(let f=0;f<frames;f++){
  density.fill(0)
  left(f)
  right(f)
  for(let pass=0;pass<2;pass++) {
    for(let i=1;i<density.length-1;i++)temp[i]=(density[i-1]+2*density[i]+density[i+1])*.25
    for(let i=width;i<density.length-width;i++)density[i]=(temp[i-width]+2*temp[i]+temp[i+width])*.25
  }
  for(let i=0;i<density.length;i++) {
    const x=i%width,y=Math.floor(i/width)
    const light = 1 - Math.exp(-density[i]*.125)
    const a = Math.round(126*light*fade((width-1-x)/16))
    atlas[(height*f+y)*(width+1)+1+x] = a ? a + (x<235?0:128) : 0
  }
}

function chunk(type, bytes) {
  const buf = Buffer.alloc(bytes.length+12)
  buf.writeUInt32BE(bytes.length)
  buf.write(type,4)
  bytes.copy(buf,8)
  buf.writeUInt32BE(crc32(buf.subarray(4,buf.length-4)),buf.length-4)
  return buf
}
const header=Buffer.alloc(13)
header.writeUInt32BE(width)
header.writeUInt32BE(frames*height,4)
header.set([8,3],8)
// в палитре по 128 уровней прозрачности на каждый оттенок подсветки
const colors=Buffer.alloc(768),alpha=Buffer.alloc(256)
for(let i=0;i<256;i++){
  const k=i%128
  colors.set(i<128?[192,224,235]:[235,211,224],i*3)
  alpha[i]=Math.round(k*1.55)
}
writeFileSync(new URL('../extension/smoke.png', import.meta.url), Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),chunk('IHDR',header),
  chunk('PLTE',colors),chunk('tRNS',alpha),chunk('IDAT',deflateSync(atlas,{level:9})),chunk('IEND',Buffer.alloc(0))]))
