import * as THREE from "three";
import type { VehicleState } from "./game";

export type RollingGear = { hubs: THREE.Group[]; offset: number };

// A short, fixed shutter in seconds. Keep only the last camera pose, never
// a history of colours. Subtract the UTM positions in double precision.
export function shutter(camera: THREE.PerspectiveCamera) {
  const lastEye = new THREE.Vector3();
  const lastRotation = new THREE.Quaternion();
  const rotation = new THREE.Quaternion();
  const cameraTravel = new THREE.Vector3();
  const cameraTurn = new THREE.Vector3();
  const sweep = new THREE.Vector4();
  const centers = Array.from({ length: 4 }, () => new THREE.Vector3());
  const axes = centers.map(() => new THREE.Vector3());
  const hubView = new THREE.Matrix4();
  const wheelOffset = { value: 0 };
  const exposure = { value: 0 };
  const { smoothstep } = THREE.MathUtils;
  let ready = false;
  return {
    uniforms: {
      cameraTravel: { value: cameraTravel }, cameraTurn: { value: cameraTurn }, exposure,
      sweep: { value: sweep }, centers: { value: centers }, axes: { value: axes }, wheelOffset,
    },
    update(state: VehicleState, dt: number, reducedMotion: boolean, rolling?: RollingGear) {
      // Zero dt on pause, camera cuts and route seeks.
      // Also reject a wrap at the end of the rolling portrait.
      const turn = lastRotation.angleTo(camera.quaternion);
      const continuous = ready && dt > 0 && dt <= .12 && turn < .5 &&
        lastEye.distanceTo(camera.position) < 1 + 95 * dt;
      exposure.value = 0;
      if (continuous && !reducedMotion) {
        // Ease the shutter closed at rest so a parked orbit finishes sharp.
        // At driving speed let the projected motion set the strength.
        const speed = Math.hypot(state.vx, state.vz);
        exposure.value = .0045 * smoothstep(speed, .5, 5) / dt;
        // Express translation and the shortest rotation in the current
        // eye. The angular velocity also moves the infinitely distant sky.
        rotation.copy(camera.quaternion).invert();
        cameraTravel.subVectors(camera.position, lastEye).applyQuaternion(rotation);
        rotation.multiply(lastRotation);
        const scale = turn > 1e-6 ? turn / Math.sin(.5 * turn) : 2;
        cameraTurn.set(rotation.x, rotation.y, rotation.z)
          .multiplyScalar(rotation.w < 0 ? scale : -scale);
      }
      // Read the rendered pivots after the scene draw. This includes suspension,
      // steering, wheel fit and any impact displacement in the same eye space.
      sweep.setScalar(0);
      if (continuous && rolling) {
        wheelOffset.value = rolling.offset;
        for (let i = 0; i < 4; ++i) {
          const speed = Math.abs(state.wheels[i].omega);
          if (!speed || state.damage?.wheels[i] === 1) continue;
          hubView.multiplyMatrices(camera.matrixWorldInverse, rolling.hubs[i].matrixWorld);
          centers[i].setFromMatrixPosition(hubView);
          axes[i].set(0, 0, i % 2 ? -1 : 1).transformDirection(hubView);
          // Keep the 9 ms exposure through highway speeds. Bound the
          // sampling arc only at extreme wheelspin (about 150 km/h).
          sweep.setComponent(i, Math.min(1.2, speed * .009));
        }
      }
      lastEye.copy(camera.position);
      lastRotation.copy(camera.quaternion);
      ready = true;
    },
  };
}

export function motion(mobile: boolean) {
  return /* glsl */ `
    uniform vec3 cameraTravel;
    uniform vec3 cameraTurn;
    uniform float exposure;
    uniform vec4 sweep;
    uniform vec3 centers[4];
    uniform vec3 axes[4];
    uniform float wheelOffset;
    uniform bool seated;

    // Through tinted glass the car still writes zero, while the scenery
    // writes the fraction of light transmitted by the pane.
    float sceneryMask(float alpha) {
      return seated ? smoothstep(0.,.08,alpha) : alpha;
    }

    // Follow the circular path in eye space, projecting each shutter sample.
    // The projected travel determines the sample budget, even at a crawl.
    vec3 integrateWheel(vec3 col, vec3 point, vec3 radial, vec3 axis, float angle, bool face, out float amount) {
      vec3 tangent = cross(axis,radial);
      vec2 scale = .5/vec2(invProj[0][0],invProj[1][1]);
      vec2 origin = .5-invProj[3].xy*scale;
      vec2 velocity = scale*(tangent.xy-tangent.z*point.xy/point.z)/(-point.z);
      float pixels = angle*length(velocity*viewport);
      amount = smoothstep(.4,1.6,pixels);
      if (amount == 0.) return col;
      int steps = min(${mobile ? 32 : 56},int(ceil(.48*pixels)));
      // Midpoint samples, paired around the current pose. Rotate by an
      // equal increment on the unit circle without trig inside the loop.
      float delta = angle/float(2*steps+1);
      vec2 rotation = vec2(cos(delta),sin(delta));
      mat2 advance = mat2(rotation,-rotation.y,rotation.x);
      vec2 cs = rotation;
      float total = 1.;
      for (int j=0; j<steps; ++j) {
        vec3 mid = point+(cs.x-1.)*radial;
        vec3 span = cs.y*tangent;
        for (int k=-1; k<=1; k+=2) {
          vec3 p = mid+float(k)*span;
          vec2 uv = origin-scale*p.xy/p.z;
          if (any(greaterThan(abs(uv-.5),vec2(.5)))) continue;
          vec4 tap = textureLod(colorBuffer,uv,0.);
          if (hdrBad4(tap)) continue;
          float weight = 1.;
          // Keep the road in spoke gaps. On the tire, reject the road,
          // overhanging fender and nearby highlights on the body.
          if (!face) {
            float error = abs(positionAt(uv).z-p.z);
            weight = (1.-tap.a)*(1.-smoothstep(.006,.025,error));
          }
          col += weight*tap.rgb;
          total += weight;
        }
        cs = advance*cs;
      }
      return col/total;
    }

    // The V710 casting recedes 40 mm from lip to cap. Fit the smooth dish
    // along the eye ray so that the cap stays centred even between spokes.
    void followDish(inout vec3 point, inout vec3 radial, vec3 axle, float distanceToFace, float radius) {
      vec3 recess = .04*point/distanceToFace;
      vec3 shift = recess+.04*axle;
      float capRadius = length(radial+shift);
      float t = 1.-smoothstep(.04,.14,capRadius);
      for (int j=0; j<5; ++j) {
        float r = length(radial+t*shift);
        t = mix(t,1.-smoothstep(.035,.155,r),.6);
      }
      t = mix(1.,t,smoothstep(.035,.09,capRadius));
      // At grazing incidence the outer spokes hide the cap. Follow the
      // far intersection with the spoke ring instead, fading out at the lip.
      float span = max(length(shift),.001);
      float x = dot(radial,shift)/span;
      float chord = sqrt(max(0.,.19*.19-radius*radius+x*x));
      float farSide = clamp((chord-x)/span,0.,1.);
      t = mix(t,farSide*(1.-smoothstep(.15,.225,radius)),smoothstep(.155,.235,span));
      radial += t*shift;
      point += t*recess;
    }

    vec3 rollWheel(vec4 image, vec3 pos, out float amount) {
      amount = 0.;
      // The 18-inch set sits further out than both 17-inch sets.
      bool wide = wheelOffset > 0.;
      float faceOffset = wide ? .129 : .103;
      float lip = wide ? .242 : .233;
      for (int i=0; i<4; ++i) {
        if (sweep[i] == 0.) continue;
        // Reject rays outside the bounding sphere before tracing the face.
        vec3 hub = centers[i];
        vec3 miss = cross(pos,hub);
        if (dot(miss,miss) > .36*.36*dot(pos,pos)) continue;
        vec3 axle = axes[i];
        float facing = -dot(hub,axle);
        float side = dot(pos-hub,axle);
        if (side > faceOffset+.014) continue;

        // The visible depth between spokes belongs to the brakes or arch.
        // Intersect the eye ray with the alloy face across the whole opening.
        if (facing > faceOffset+.03) {
          vec3 point = pos*((facing-faceOffset)/(facing-side));
          vec3 radial = point-(hub+faceOffset*axle);
          float radius = length(radial);
          if (radius < lip+.005) {
            if (wide) followDish(point,radial,axle,facing-faceOffset,radius);
            vec3 color = integrateWheel(image.rgb,point,radial,axle,sweep[i],true,amount);
            amount *= 1.-smoothstep(lip,lip+.005,radius);
            return color;
          }
        }

        // Only lettering and cross grooves vary around the tire. Two tread
        // pitches suffice to average the grooves while preserving local light.
        float across = abs(side-wheelOffset);
        if (image.a > .1 || across < .044 || across > (wide ? .128 : .115)) continue;
        vec3 radial = pos-hub-axle*side;
        float r = length(radial);
        float shoulder = wide ? .307 : .319;
        if (r > lip && r < shoulder+.004) {
          vec3 color = integrateWheel(image.rgb,pos,radial,axle,min(.18,sweep[i]),false,amount);
          amount *= smoothstep(lip,lip+.01,r)*(1.-smoothstep(shoulder+.001,shoulder+.004,r));
          return color;
        }
      }
      return image.rgb;
    }

    // Derivative of perspective projection at the centre of the exposure.
    // Translation scales with inverse depth. Pan and roll affect the whole ray.
    vec2 projected(vec3 v, vec2 ray) {
      return (v.xy+ray*v.z)*(.5*exposure*viewport)/vec2(invProj[0][0],invProj[1][1]);
    }

    float inverseDepth(vec2 uv) {
      float z = textureLod(depthBuffer,uv,0.).r;
      return invProj[2].w*(2.*z-1.)+invProj[3].w;
    }

    vec3 scenery(vec3 col, vec3 pos) {
      vec3 ray = pos/(-pos.z);
      vec2 pan = projected(cross(cameraTurn,ray),ray.xy);
      vec2 travel = projected(cameraTravel,ray.xy);
      float invDepth = -1./pos.z;
      vec2 path = pan+travel*invDepth;
      float pixels = length(path);

      // A passing fence or tree can cover a neighbouring background pixel.
      // Probe either side along the expected motion of a near object.
      vec2 probe = pan+travel*max(invDepth,.18);
      probe *= min(.25,2.5/max(length(probe),.01));
      vec2 duv = probe/viewport;
      float a = inverseDepth(st-duv), b = inverseDepth(st+duv);
      float nearest = max(a,b);
      vec2 foreground = pan+travel*nearest;
      if (nearest > invDepth && length(foreground) > pixels+.25) {
        // A tracked panel or mirror can be close without moving in frame.
        vec2 nearUV = st+(a > b ? -duv : duv);
        if (sceneryMask(textureLod(colorBuffer,nearUV,0.).a) > .8) path = foreground;
      }
      float span = length(path);
      const float spacing = ${mobile ? "1.25" : "1."};
      if (span <= spacing) return col;

      // Ease into a screen-relative limit for objects passing very close
      // to the camera. Add samples as the streak grows to avoid duplicates.
      float limit = min(viewport.y*.016,${mobile ? "7." : "14."});
      float excess = max(0.,span-.5*limit);
      float width = span-excess+excess/(1.+2.*excess/limit);
      // Keep the sample grid fixed and give the two end pixels partial
      // coverage so a change in sample count cannot shift the whole pattern.
      int steps = int(ceil(.5*(width/spacing-1.)));
      vec2 axis = path/span;
      vec2 offset = spacing*axis/viewport;
      float total = 1.;
      vec3 sum = col;
      for (int i=-steps; i<=steps; ++i) {
        if (i == 0) continue;
        vec2 uv = st+float(i)*offset;
        if (any(greaterThan(abs(uv-.5),vec2(.5)))) continue;
        vec4 tap = textureLod(colorBuffer,uv,0.);
        if (hdrBad4(tap)) continue;
        float depth = inverseDepth(uv);
        float distancePx = abs(float(i))*spacing;
        // The nearer surface controls coverage at a depth break. Permit
        // only the portion of a faster foreground stroke reaching this pixel.
        float along = abs(dot(pan+travel*depth,axis));
        float reach = depth > invDepth ? along : pixels;
        float coverage = clamp(.5+(.5*min(reach,width)-distancePx)/spacing,0.,1.);
        float weight = smoothstep(.65,.99,sceneryMask(tap.a))*coverage;
        if (depth > invDepth) weight *= clamp(max(1.,pixels)/max(1.,along),.12,1.);
        sum += weight*tap.rgb;
        total += weight;
      }
      return sum/total;
    }
  `;
}
