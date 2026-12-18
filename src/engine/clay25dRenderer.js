/**
 * CLAY-2.5D WebGL2 Scratch Engine Renderer (Mesh-Backed Edition)
 * "Design in 3D, display as a 2D layer" — Style #04: Jingdezhen Wet Kaolin Slip
 *
 * Pure GLSL ES 3.00 · RGBA8 MRT + DEPTH_COMPONENT16 · 0 Compute Shaders · <= 12 Draw Calls / Frame
 *
 * Architecture:
 *   Pass 1 (30Hz alternating cache, 0-frame force-bake on move/hit/dent/sever):
 *     Rasterizes each fighter's procedural sculpted 3D porcelain anatomical mesh
 *     (~1,700–2,000 tris/fighter, 4 cached VAOs for crestType 0..3) with bone-local
 *     twist-free frames, severed stump collapse, vertex-displaced raised-rim craters,
 *     and flowing Ming-cobalt veining into 3x RGBA8 MRT textures + DEPTH_COMPONENT16:
 *       RT0: albedo.rgb + wetness (a)
 *       RT1: octNormal.rg + cavityAO (b) + coverageAlpha (a)
 *       RT2: packedDepth16.rg + crack/morphGlow (b) + fighterZoneID (a, NEAREST filtered)
 *
 *   Pass 2 (True World-Space 3D Parallax Jingdezhen Diorama Stage):
 *     - Far wall plane (z = -5.2): kilns, brick chimneys, curved clay roofs, plaster walls
 *     - Floor plane (y = 0): perspective wet kiln-slate flagstones + celadon/cobalt puddles
 *       + analytical skew-projected 2D cast shadows & puddle reflection tints
 *     - Mid prop plane (z = -2.65): alpha-cutout trestle drying tables, celadon pottery, crates
 *
 *   Pass 3 (Unified 2D Relit MatCap Sprite Blit):
 *     - Writes exact gl_FragDepth from packed 16-bit depth for pixel-perfect limb-over-limb
 *       occlusion with the opponent, debris wads, and liquid slip VFX!
 *     - Wet Kaolin MatCap + sharp clearcoat specular + Fresnel rim + cobalt morph/crack glow
 *       + 5-tap Sobel depth/normal/zone ink creases!
 */

import { mat4, clamp } from './math3d.js';
import {
  DENTS_PER_FIGHTER,
  PATCHES_PER_FIGHTER,
  STAGE_CONFIGS,
} from './clayConstants.js';
import {
  buildWetKaolinMatCap,
  buildKaolinDetailTile,
  buildJingdezhenDioramaStage,
  buildSlipVfxAtlas,
} from './clayAtlases.js';
import { buildPorcelainFighterMesh } from '../fighter/clayFighterMesh.js';
import { getArchetype } from '../combat/clayMoveset.js';

const MESH_BONES = 11; // 0 torso, 1 head, 2 butt, 3..10 limbs

// ======================== PASS 1: SCULPTED 3D MESH -> 3x RGBA8 MRT ========================
const BAKE_VS = `#version 300 es
precision highp float;

layout(location = 0) in vec3 aPos;
layout(location = 1) in vec3 aNorm;
layout(location = 2) in vec3 aLocalUv;  // xy=marbling UV, z=flag (0 porcelain, 1 seam, 2 eye)
layout(location = 3) in vec2 aBoneZone; // x=boneIdx (0..10), y=combatZoneId (0..6)

uniform mat4 uBakeVP;
uniform vec4 uNdcRect; // minX, minY, maxX, maxY

uniform vec3 uBoneOrigin[11];
uniform vec3 uBoneX[11];
uniform vec3 uBoneY[11];
uniform vec3 uBoneZ[11];
uniform float uBoneLen[11];
uniform vec3 uBoneMeta[11]; // x=morphScale, y=squash, z=intact (1 or 0)

uniform int uDentCount;
uniform vec4 uDentPosR[12]; // xyz=worldCenter, w=radius
uniform vec4 uDentDirD[12]; // xyz=worldInwardDir, w=depth

out vec3 vWorldPos;
out vec3 vWorldNorm;
out vec2 vMarbUv;
flat out float vFlag;
flat out float vZoneId;
out float vCrack;
out float vHeight01;

void main() {
  int bi = int(aBoneZone.x + 0.5);
  bi = clamp(bi, 0, 10);

  vec3 origin = uBoneOrigin[bi];
  vec3 bx = uBoneX[bi];
  vec3 by = uBoneY[bi];
  vec3 bz = uBoneZ[bi];
  float bLen = max(uBoneLen[bi], 0.05);
  float morph = max(0.85, uBoneMeta[bi].x);
  float intact = uBoneMeta[bi].z;

  float crack = 0.0;
  vec3 wp;
  vec3 wn;

  // Handle severed limbs cleanly
  if (intact < 0.5) {
    if (bi == 1 || bi == 4 || bi == 6 || bi == 8 || bi == 10) {
      // Collapse detached lower segments / head offscreen
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      vWorldPos = origin;
      vWorldNorm = vec3(0.0, 1.0, 0.0);
      vMarbUv = aLocalUv.xy;
      vFlag = 0.0;
      vZoneId = aBoneZone.y;
      vCrack = 0.0;
      vHeight01 = 0.5;
      return;
    }
    // Upper segment (3, 5, 7, 9): rounded fractured porcelain stump cap at joint origin
    vec3 dirLocal = normalize(aPos - vec3(0.0, 0.5, 0.0) + aNorm * 0.4 + vec3(0.0001));
    wn = normalize(bx * dirLocal.x + by * dirLocal.y + bz * dirLocal.z);
    wp = origin + wn * 0.072;
    crack = 0.92;
  } else {
    float rScale = 1.0;
    float yScale = bLen;
    if (bi == 0) {
      rScale = mix(1.0, morph, 0.20);
    } else if (bi == 1) {
      // Metric head bone scaled uniformly so Headbutt morph enlarges full cranium
      float hScale = mix(1.0, morph, 0.55);
      rScale = hScale;
      yScale = hScale;
    } else if (bi == 2) {
      // Compact resting glutes (butt) scaling symmetrically on Butt Bash / Sumo Slam
      float gScale = 0.88 + max(0.0, morph - 0.90) * 0.55;
      rScale = gScale;
      yScale = gScale;
    } else if (bi == 4 || bi == 6 || bi == 8 || bi == 10) {
      rScale = mix(1.0, morph, 0.65);
    } else {
      rScale = mix(1.0, morph, 0.28);
    }

    wp = origin + bx * (aPos.x * rScale) + by * (aPos.y * yScale) + bz * (aPos.z * rScale);
    // Exact inverse-transpose world normal for non-uniform (rScale, yScale, rScale)
    wn = normalize(
      bx * (aNorm.x / max(rScale, 0.05)) +
      by * (aNorm.y / max(yScale, 0.05)) +
      bz * (aNorm.z / max(rScale, 0.05)) +
      vec3(0.0001)
    );
  }

  // Permanent vertex-displaced raised-rim impact craters
  for (int k = 0; k < 12; k++) {
    if (k >= uDentCount) break;
    vec3 delta = wp - uDentPosR[k].xyz;
    float r = max(0.04, uDentPosR[k].w);
    float depth = uDentDirD[k].w;
    float dist = length(delta);
    if (dist < r * 1.48) {
      float inner = pow(max(0.0, 1.0 - dist / r), 1.45) * depth;
      float indent = inner * 0.054;
      float rimBand = (dist - r * 0.94) / (r * 0.28);
      float rim = exp(-rimBand * rimBand) * depth * 0.025;
      vec3 pushDir = normalize(mix(-wn, normalize(uDentDirD[k].xyz + vec3(0.0001)), 0.25));
      wp += pushDir * indent + wn * rim;
      // Tilt vertex normal sharply across crater slope so MatCap clearcoat catches raised slip rim
      vec3 radDir = delta / max(dist, 0.005);
      float tiltAmt = (dist < r * 0.94 ? -inner * 0.95 : exp(-rimBand * rimBand) * 0.55) * depth;
      wn = normalize(wn + radDir * tiltAmt);
      crack = max(crack, smoothstep(r * 1.28, r * 0.30, dist) * depth);
    }
  }

  vWorldPos = wp;
  vWorldNorm = wn;
  vMarbUv = aLocalUv.xy;
  vFlag = aLocalUv.z;
  vZoneId = aBoneZone.y;
  vCrack = clamp(crack, 0.0, 1.0);
  vHeight01 = clamp(wp.y / 1.9, 0.0, 1.0);

  vec4 clip = uBakeVP * vec4(wp, 1.0);
  vec2 rectCenter = 0.5 * (uNdcRect.xy + uNdcRect.zw);
  vec2 rectHalf = max(0.5 * (uNdcRect.zw - uNdcRect.xy), vec2(0.02));
  gl_Position = vec4((clip.xy - rectCenter * clip.w) / rectHalf, clip.z, clip.w);
}
`;

const BAKE_FS = `#version 300 es
precision highp float;

in vec3 vWorldPos;
in vec3 vWorldNorm;
in vec2 vMarbUv;
flat in float vFlag;
flat in float vZoneId;
in float vCrack;
in float vHeight01;

layout(location = 0) out vec4 outRT0; // albedo.rgb + wetness
layout(location = 1) out vec4 outRT1; // octNormal.rg + cavityAO + alpha
layout(location = 2) out vec4 outRT2; // packedDepth16.rg + crackGlow + zoneID

uniform vec3 uBakeCamPos;
uniform float uSlabMin;
uniform float uSlabMax;
uniform vec3 uBaseColor;
uniform vec3 uVeinColor;
uniform float uChargeGlow;
uniform int uFighterId;

uniform int uPatchCount;
uniform vec4 uPatchPosR[8];
uniform vec3 uPatchCol[8];

uniform sampler2D uDetailTile;

vec2 octEncode(vec3 n) {
  n /= (abs(n.x) + abs(n.y) + abs(n.z) + 1e-6);
  if (n.z < 0.0) {
    vec2 s = vec2(n.x >= 0.0 ? 1.0 : -1.0, n.y >= 0.0 ? 1.0 : -1.0);
    n.xy = (1.0 - abs(n.yx)) * s;
  }
  return n.xy * 0.5 + 0.5;
}

vec2 packDepth16(float d) {
  float v = clamp(d, 0.0, 1.0) * 65535.0;
  float hi = floor(v / 256.0);
  float lo = v - hi * 256.0;
  return vec2(hi / 255.0, lo / 255.0);
}

void main() {
  vec3 N = normalize(vWorldNorm);
  vec4 det = texture(uDetailTile, vMarbUv);

  // Bold flowing Ming-cobalt mineral marbling veins matching Style #04
  float veinMask = smoothstep(0.24, 0.66, det.g) * (0.76 + 0.24 * smoothstep(0.30, 0.85, det.r));
  float craze = det.b * 0.28;
  float wetness = clamp(0.80 + det.a * 0.20 + vCrack * 0.14, 0.0, 1.0);
  float ao = clamp(0.70 + 0.24 * vHeight01 + 0.14 * max(N.y, 0.0), 0.34, 1.0);

  vec3 albedo = mix(uBaseColor, uVeinColor, veinMask * 0.84);
  // Subtle wheel-throwing sheen ripple
  albedo *= 0.92 + det.r * 0.12;
  // Fine porcelain craze hairlines
  albedo = mix(albedo, vec3(0.14, 0.24, 0.28), craze);

  // Patchwork clay regrowth blobs from absorbing opponent's/floor's clay
  for (int i = 0; i < 8; i++) {
    if (i >= uPatchCount) break;
    float dp = length(vWorldPos - uPatchPosR[i].xyz);
    if (dp < uPatchPosR[i].w * 1.35) {
      float pm = smoothstep(uPatchPosR[i].w * 1.35, uPatchPosR[i].w * 0.45, dp);
      albedo = mix(albedo, uPatchCol[i], pm * 0.84);
    }
  }

  // Flag 1: fine glazed ceramic articulation crease
  if (vFlag > 0.5 && vFlag < 1.5) {
    albedo = mix(albedo, vec3(0.24, 0.34, 0.34), 0.26);
    ao *= 0.86;
  }

  // Flag 2: glossy recessed Ming-cobalt almond eyes
  if (vFlag > 1.5) {
    albedo = vec3(0.07, 0.20, 0.56);
    wetness = 1.0;
    ao = 0.95;
  } else {
    // Subtle micro-normal perturbation from throwing rings & mineral veins for wet highlights
    N = normalize(N + vec3(det.r - 0.5, det.g - 0.5, det.b - 0.5) * 0.07);
  }

  // Dark wet raw slip core inside crater interiors & fractured stumps
  float crackGlow = clamp(vCrack + uChargeGlow * 0.45, 0.0, 1.0);
  if (vCrack > 0.05) {
    albedo = mix(albedo, vec3(0.18, 0.24, 0.23), vCrack * 0.76);
    ao *= 1.0 - vCrack * 0.34;
    wetness = max(wetness, 0.96);
  }

  float tDist = length(vWorldPos - uBakeCamPos);
  float d01 = clamp((tDist - uSlabMin) / max(uSlabMax - uSlabMin, 0.01), 0.0, 1.0);
  vec2 dPacked = packDepth16(d01);
  // Zone ID packed uniquely: fighter 0 -> zones 1..7, fighter 1 -> zones 8..14
  float zonePacked = (float(uFighterId * 7) + vZoneId + 1.0) / 32.0;

  outRT0 = vec4(albedo, wetness);
  outRT1 = vec4(octEncode(N), ao, 1.0);
  outRT2 = vec4(dPacked, crackGlow, zonePacked);
}
`;

// ======================== PASS 2A/2C: WORLD-SPACE 3D PARALLAX STAGE PLANES ========================
const STAGE_PLANE_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec3 aPos;
layout(location = 1) in vec2 aUv;
uniform mat4 uViewProj;
out vec3 vWorldPos;
out vec2 vUv;
void main() {
  vWorldPos = aPos;
  vUv = aUv;
  gl_Position = uViewProj * vec4(aPos, 1.0);
}
`;

const STAGE_PLANE_FS = `#version 300 es
precision mediump float;

in vec3 vWorldPos;
in vec2 vUv;

uniform sampler2D uAlbedo;
uniform sampler2D uNormal;
uniform vec3 uSunDir;
uniform vec3 uKeyColor;
uniform vec3 uAmbient;
uniform float uAlphaCutoff;
uniform int uLightCount;
uniform vec4 uLightsPosR[4];
uniform vec4 uLightsColI[4];

out vec4 outColor;

void main() {
  vec4 tex = texture(uAlbedo, vUv);
  if (tex.a < uAlphaCutoff) discard;

  vec3 N = normalize(texture(uNormal, vUv).rgb * 2.0 - 1.0);
  float ndl = max(dot(N, normalize(vec3(uSunDir.x, uSunDir.y * 0.85, uSunDir.z + 0.5))), 0.0);

  vec3 lit = tex.rgb * (mix(0.84, 1.0, ndl) * 0.86 + uAmbient * 0.28) * mix(vec3(1.0), uKeyColor, 0.28);

  // Dynamic flash relighting from impacts/parries on workshop walls & drying racks
  for (int i = 0; i < 4; i++) {
    if (i >= uLightCount) break;
    vec3 ld = uLightsPosR[i].xyz - vWorldPos;
    float dist = length(ld);
    float att = pow(max(0.0, 1.0 - dist / max(uLightsPosR[i].w * 1.45, 0.5)), 2.0) * uLightsColI[i].w;
    lit += tex.rgb * uLightsColI[i].rgb * att * 0.35;
  }

  outColor = vec4(lit, tex.a);
}
`;

// ======================== PASS 2B: PERSPECTIVE WET FLAGSTONE FLOOR + 2D SHADOWS ========================
const FLOOR_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec3 aPos;
layout(location = 1) in vec2 aUv;
uniform mat4 uViewProj;
out vec3 vWorldPos;
out vec2 vUv;
void main() {
  vWorldPos = aPos;
  vUv = aUv;
  gl_Position = uViewProj * vec4(aPos, 1.0);
}
`;

const FLOOR_FS = `#version 300 es
precision highp float;

in vec3 vWorldPos;
in vec2 vUv;

uniform sampler2D uAlbedo;
uniform sampler2D uNormal;
uniform vec3 uSunDir;
uniform vec3 uKeyColor;
uniform vec3 uAmbient;
uniform vec3 uSkyTop;
uniform vec3 uSkyHorizon;
uniform vec3 uCamPos;
uniform float uTime;

uniform vec3 uF0Pos;
uniform vec3 uF0Color;
uniform vec3 uF1Pos;
uniform vec3 uF1Color;
uniform int uLightCount;
uniform vec4 uLightsPosR[4];
uniform vec4 uLightsColI[4];

out vec4 outColor;

float fighterShadow(vec2 xz, vec3 fPos, vec2 sunXZ) {
  vec2 dc = xz - fPos.xz;
  float contact = exp(-(dc.x * dc.x * 2.1 + dc.y * dc.y * 5.2)) * (1.0 - clamp(fPos.y * 0.35, 0.0, 0.8));
  vec2 shift = sunXZ * (0.95 + fPos.y * 0.55);
  vec2 sp = xz - (fPos.xz - shift);
  float bodyDist = length(vec2(sp.x / 0.85, sp.y / 0.42));
  float bodySh = smoothstep(1.18, 0.25, bodyDist) * (1.0 - clamp(fPos.y * 0.22, 0.0, 0.65));
  return clamp(max(contact * 0.58, bodySh * 0.38), 0.0, 0.62);
}

void main() {
  vec4 tex = texture(uAlbedo, vUv);
  float wet = tex.a;
  vec3 albedo = tex.rgb;

  // World-space organic Jingdezhen celadon & Ming-cobalt slip puddles right in combat zone (zero stretch!)
  vec2 p = vWorldPos.xz;
  float warpA = sin(p.x * 1.9 + sin(p.y * 2.4) * 1.1) * 0.28 + cos(p.y * 3.1 - p.x * 1.3) * 0.18;
  float warpB = sin(p.x * 4.3 + p.y * 3.7) * 0.12 + cos(p.x * 5.2 - p.y * 4.8) * 0.09;
  float celField = length(vec2((p.x - 0.1) / 2.25, (p.y - 0.22) / 0.88)) + warpA + warpB * 0.7;
  float celMask = smoothstep(0.92, 0.56, celField);
  if (celMask > 0.01) {
    albedo = mix(albedo, vec3(0.81, 0.87, 0.83), celMask * 0.68);
    wet = max(wet, 0.78 + celMask * 0.22);
  }
  float cb1 = length(vec2((p.x + 1.05) / 0.82, (p.y - 0.34) / 0.42)) + warpA * 0.65 + warpB;
  float cb2 = length(vec2((p.x - 1.15) / 0.76, (p.y - 0.16) / 0.38)) - warpA * 0.55 + warpB;
  float cbMask = max(smoothstep(0.82, 0.48, cb1), smoothstep(0.78, 0.44, cb2));
  if (cbMask > 0.01) {
    albedo = mix(albedo, vec3(0.14, 0.34, 0.63), cbMask * 0.78);
    wet = max(wet, 0.94 + cbMask * 0.06);
  }

  vec3 Nraw = texture(uNormal, vUv).rgb * 2.0 - 1.0;
  vec3 N = normalize(vec3(Nraw.x * mix(0.45, 0.08, celMask), 1.0, Nraw.y * mix(0.45, 0.08, celMask)));
  vec3 V = normalize(uCamPos - vWorldPos);
  vec3 L = normalize(uSunDir);

  float ndl = max(dot(N, L), 0.0);
  vec3 lit = albedo * (uAmbient * 0.72 + uKeyColor * ndl * 0.62);

  vec3 R = reflect(-V, N);
  float skyMix = clamp(R.y * 1.8, 0.0, 1.0);
  vec3 envCol = mix(uSkyHorizon, uSkyTop, skyMix);
  float fresnel = pow(1.0 - max(dot(N, V), 0.0), 3.2);
  float puddleSpec = pow(max(dot(N, normalize(L + V)), 0.0), mix(24.0, 96.0, wet)) * (0.18 + wet * 0.55);

  float refl0 = exp(-((vWorldPos.x - uF0Pos.x) * (vWorldPos.x - uF0Pos.x) * 1.8 + (vWorldPos.z - (uF0Pos.z + 0.55)) * (vWorldPos.z - (uF0Pos.z + 0.55)) * 1.1));
  float refl1 = exp(-((vWorldPos.x - uF1Pos.x) * (vWorldPos.x - uF1Pos.x) * 1.8 + (vWorldPos.z - (uF1Pos.z + 0.55)) * (vWorldPos.z - (uF1Pos.z + 0.55)) * 1.1));
  vec3 puddleRefl = envCol * (0.12 + fresnel * 0.55) * wet;
  puddleRefl += uF0Color * refl0 * wet * 0.16 + uF1Color * refl1 * wet * 0.16;

  lit = mix(lit, puddleRefl + lit * 0.65, wet * 0.42) + uKeyColor * puddleSpec;

  for (int i = 0; i < 4; i++) {
    if (i >= uLightCount) break;
    vec3 ld = uLightsPosR[i].xyz - vWorldPos;
    float dist = length(ld);
    float att = pow(max(0.0, 1.0 - dist / max(uLightsPosR[i].w, 0.5)), 2.0) * uLightsColI[i].w;
    lit += uLightsColI[i].rgb * att * (0.18 + wet * 0.34);
  }

  vec2 sunXZ = normalize(uSunDir.xz + vec2(0.001));
  float sh = max(fighterShadow(vWorldPos.xz, uF0Pos, sunXZ), fighterShadow(vWorldPos.xz, uF1Pos, sunXZ));
  lit *= (1.0 - sh);

  // Damp wall-base slate-shadow seam where flagstones meet the courtyard wall
  float edgeFade = smoothstep(-5.2, -3.6, vWorldPos.z);
  lit = mix(vec3(0.16, 0.22, 0.21), lit, edgeFade);

  outColor = vec4(lit, 1.0);
}
`;

// ======================== PASS 3: UNIFIED 2D RELIT MATCAP SPRITE BLIT + SOBEL ========================
const BLIT_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec2 aPos;

uniform vec4 uNdcRect;
uniform mat4 uBakeInvVP;
uniform mat4 uCurViewProj;
uniform vec3 uBakeCamPos;
uniform vec3 uPlaneAnchor;
uniform vec3 uPlaneNormal;

out vec2 vUv;
out vec2 vBakeNdc;

void main() {
  vUv = aPos * 0.5 + 0.5;
  vBakeNdc = vec2(mix(uNdcRect.x, uNdcRect.z, vUv.x), mix(uNdcRect.y, uNdcRect.w, vUv.y));

  vec4 pFar = uBakeInvVP * vec4(vBakeNdc, 1.0, 1.0);
  pFar.xyz /= max(pFar.w, 1e-5);
  vec3 rd = normalize(pFar.xyz - uBakeCamPos);
  float denom = dot(rd, uPlaneNormal);
  float tPlane = abs(denom) > 1e-4 ? dot(uPlaneAnchor - uBakeCamPos, uPlaneNormal) / denom : 7.0;
  vec3 wp = uBakeCamPos + rd * max(0.5, tPlane);
  gl_Position = uCurViewProj * vec4(wp, 1.0);
}
`;

const BLIT_FS = `#version 300 es
precision highp float;

in vec2 vUv;
in vec2 vBakeNdc;

uniform sampler2D uRT0;
uniform sampler2D uRT1;
uniform sampler2D uRT2;
uniform sampler2D uMatCap;

uniform vec2 uTexelSize;
uniform mat4 uBakeInvVP;
uniform mat4 uCurViewProj;
uniform mat4 uCurView;
uniform vec3 uBakeCamPos;
uniform vec3 uCurCamPos;
uniform float uSlabMin;
uniform float uSlabMax;
uniform vec3 uSunDir;
uniform vec3 uKeyColor;
uniform vec3 uAmbient;
uniform vec3 uVeinColor;
uniform int uLightCount;
uniform vec4 uLightsPosR[4];
uniform vec4 uLightsColI[4];

out vec4 outColor;

vec3 octDecode(vec2 f) {
  f = f * 2.0 - 1.0;
  vec3 n = vec3(f.x, f.y, 1.0 - abs(f.x) - abs(f.y));
  float t = max(-n.z, 0.0);
  n.x += n.x >= 0.0 ? -t : t;
  n.y += n.y >= 0.0 ? -t : t;
  return normalize(n);
}

float unpackDepth16(vec2 p) {
  return (p.x * 255.0 * 256.0 + p.y * 255.0) / 65535.0;
}

void main() {
  vec4 rt1 = texture(uRT1, vUv);
  vec4 rt2 = texture(uRT2, vUv);
  if (rt1.a < 0.52 || rt2.a < 0.01) discard;

  vec4 rt0 = texture(uRT0, vUv);

  float d01 = unpackDepth16(rt2.rg);
  float crackGlow = rt2.b;
  float zoneId = rt2.a;
  float wetness = rt0.a;
  float ao = rt1.b;
  vec3 N = octDecode(rt1.rg);

  vec4 pFar = uBakeInvVP * vec4(vBakeNdc, 1.0, 1.0);
  pFar.xyz /= max(pFar.w, 1e-5);
  vec3 rd = normalize(pFar.xyz - uBakeCamPos);
  vec3 worldPos = uBakeCamPos + rd * (uSlabMin + d01 * (uSlabMax - uSlabMin));

  vec4 clip = uCurViewProj * vec4(worldPos, 1.0);
  gl_FragDepth = clamp((clip.z / max(clip.w, 1e-5)) * 0.5 + 0.5, 0.0, 1.0);

  // 5-tap Sobel depth / normal / zone crease outline
  vec2 tx = uTexelSize * 1.15;
  vec4 r1U = texture(uRT1, vUv + vec2(0.0, tx.y));
  vec4 r1D = texture(uRT1, vUv - vec2(0.0, tx.y));
  vec4 r1L = texture(uRT1, vUv - vec2(tx.x, 0.0));
  vec4 r1R = texture(uRT1, vUv + vec2(tx.x, 0.0));

  vec4 r2U = texture(uRT2, vUv + vec2(0.0, tx.y));
  vec4 r2D = texture(uRT2, vUv - vec2(0.0, tx.y));
  vec4 r2L = texture(uRT2, vUv - vec2(tx.x, 0.0));
  vec4 r2R = texture(uRT2, vUv + vec2(tx.x, 0.0));

  float edgeAlpha = (r1U.a < 0.5 || r1D.a < 0.5 || r1L.a < 0.5 || r1R.a < 0.5) ? 1.0 : 0.0;
  float dEdge = abs(unpackDepth16(r2U.rg) - d01) + abs(unpackDepth16(r2D.rg) - d01)
              + abs(unpackDepth16(r2L.rg) - d01) + abs(unpackDepth16(r2R.rg) - d01);
  float nEdge = length(octDecode(r1U.rg) - N) + length(octDecode(r1D.rg) - N)
              + length(octDecode(r1L.rg) - N) + length(octDecode(r1R.rg) - N);
  float zEdge = (abs(r2U.a - zoneId) + abs(r2D.a - zoneId) + abs(r2L.a - zoneId) + abs(r2R.a - zoneId)) > 0.02 ? 1.0 : 0.0;

  float inkEdge = clamp(edgeAlpha * 0.42 + smoothstep(0.032, 0.095, dEdge) * 0.65 + smoothstep(1.35, 2.55, nEdge) * 0.34 + zEdge * 0.08, 0.0, 0.58);

  // View-space Wet Kaolin MatCap reflection
  vec3 NV = normalize((uCurView * vec4(N, 0.0)).xyz);
  vec2 mcUv = vec2(NV.x * 0.48 + 0.5, 0.5 - NV.y * 0.48);
  vec3 matcap = texture(uMatCap, clamp(mcUv, 0.02, 0.98)).rgb;

  vec3 V = normalize(uCurCamPos - worldPos);
  vec3 L = normalize(uSunDir);
  vec3 H = normalize(L + V);

  float wrap = max((dot(N, L) + 0.42) / 1.42, 0.0);
  float specSharp = pow(max(dot(N, H), 0.0), mix(36.0, 92.0, wetness)) * (0.42 + wetness * 0.58);
  float specBroad = pow(max(dot(N, H), 0.0), 14.0) * 0.16;
  float fresnel = pow(1.0 - max(dot(N, V), 0.0), 3.0);

  vec3 baseLit = rt0.rgb * (uAmbient * 0.62 + uKeyColor * wrap * 0.66) * ao;
  vec3 col = mix(baseLit, rt0.rgb * matcap * 1.24, 0.38 * wetness);
  col += matcap * wetness * 0.08 + uKeyColor * (specSharp * 0.72 + specBroad);

  col += vec3(0.84, 0.93, 0.90) * fresnel * (0.28 + wetness * 0.25);

  col += uVeinColor * crackGlow * fresnel * 0.85;
  col += uVeinColor * crackGlow * 0.16;

  for (int i = 0; i < 4; i++) {
    if (i >= uLightCount) break;
    vec3 ld = uLightsPosR[i].xyz - worldPos;
    float dist = length(ld);
    vec3 lDir = ld / max(dist, 0.001);
    float att = pow(max(0.0, 1.0 - dist / max(uLightsPosR[i].w, 0.5)), 2.0) * uLightsColI[i].w;
    float lNdl = max(dot(N, lDir), 0.0);
    float lSpec = pow(max(dot(N, normalize(lDir + V)), 0.0), 42.0);
    col += uLightsColI[i].rgb * att * (rt0.rgb * lNdl * 0.55 + lSpec * 0.45);
  }

  col = mix(col, vec3(0.14, 0.22, 0.22), inkEdge * 0.68);

  col = (col * (2.51 * col + 0.03)) / (col * (2.43 * col + 0.59) + 0.14);
  col = pow(clamp(col, 0.0, 1.0), vec3(0.95));

  outColor = vec4(col, 1.0);
}
`;

export function createClay25dRenderer(gl2, opts = {}) {
  const gl = gl2.gl;

  const bakeProg = gl2.createProgram(BAKE_VS, BAKE_FS, 'clay25d.bakeMesh');
  const stageProg = gl2.createProgram(STAGE_PLANE_VS, STAGE_PLANE_FS, 'clay25d.stagePlane');
  const floorProg = gl2.createProgram(FLOOR_VS, FLOOR_FS, 'clay25d.floor');
  const blitProg = gl2.createProgram(BLIT_VS, BLIT_FS, 'clay25d.blit');

  const loc = (p, name) => gl.getUniformLocation(p, name);
  const bU = {
    bakeVP: loc(bakeProg, 'uBakeVP'),
    ndcRect: loc(bakeProg, 'uNdcRect'),
    boneOrigin: loc(bakeProg, 'uBoneOrigin'),
    boneX: loc(bakeProg, 'uBoneX'),
    boneY: loc(bakeProg, 'uBoneY'),
    boneZ: loc(bakeProg, 'uBoneZ'),
    boneLen: loc(bakeProg, 'uBoneLen'),
    boneMeta: loc(bakeProg, 'uBoneMeta'),
    dentCount: loc(bakeProg, 'uDentCount'),
    dentPosR: loc(bakeProg, 'uDentPosR'),
    dentDirD: loc(bakeProg, 'uDentDirD'),
    bakeCamPos: loc(bakeProg, 'uBakeCamPos'),
    slabMin: loc(bakeProg, 'uSlabMin'),
    slabMax: loc(bakeProg, 'uSlabMax'),
    baseColor: loc(bakeProg, 'uBaseColor'),
    veinColor: loc(bakeProg, 'uVeinColor'),
    chargeGlow: loc(bakeProg, 'uChargeGlow'),
    fighterId: loc(bakeProg, 'uFighterId'),
    patchCount: loc(bakeProg, 'uPatchCount'),
    patchPosR: loc(bakeProg, 'uPatchPosR'),
    patchCol: loc(bakeProg, 'uPatchCol'),
    detailTile: loc(bakeProg, 'uDetailTile'),
  };

  const lU = {
    viewProj: loc(stageProg, 'uViewProj'),
    albedo: loc(stageProg, 'uAlbedo'),
    normal: loc(stageProg, 'uNormal'),
    sunDir: loc(stageProg, 'uSunDir'),
    keyColor: loc(stageProg, 'uKeyColor'),
    ambient: loc(stageProg, 'uAmbient'),
    alphaCutoff: loc(stageProg, 'uAlphaCutoff'),
    lightCount: loc(stageProg, 'uLightCount'),
    lightsPosR: loc(stageProg, 'uLightsPosR'),
    lightsColI: loc(stageProg, 'uLightsColI'),
  };

  const fU = {
    viewProj: loc(floorProg, 'uViewProj'),
    albedo: loc(floorProg, 'uAlbedo'),
    normal: loc(floorProg, 'uNormal'),
    sunDir: loc(floorProg, 'uSunDir'),
    keyColor: loc(floorProg, 'uKeyColor'),
    ambient: loc(floorProg, 'uAmbient'),
    skyTop: loc(floorProg, 'uSkyTop'),
    skyHorizon: loc(floorProg, 'uSkyHorizon'),
    camPos: loc(floorProg, 'uCamPos'),
    time: loc(floorProg, 'uTime'),
    f0Pos: loc(floorProg, 'uF0Pos'),
    f0Color: loc(floorProg, 'uF0Color'),
    f1Pos: loc(floorProg, 'uF1Pos'),
    f1Color: loc(floorProg, 'uF1Color'),
    lightCount: loc(floorProg, 'uLightCount'),
    lightsPosR: loc(floorProg, 'uLightsPosR'),
    lightsColI: loc(floorProg, 'uLightsColI'),
  };

  const sU = {
    rt0: loc(blitProg, 'uRT0'),
    rt1: loc(blitProg, 'uRT1'),
    rt2: loc(blitProg, 'uRT2'),
    matCap: loc(blitProg, 'uMatCap'),
    texelSize: loc(blitProg, 'uTexelSize'),
    ndcRect: loc(blitProg, 'uNdcRect'),
    bakeInvVP: loc(blitProg, 'uBakeInvVP'),
    curViewProj: loc(blitProg, 'uCurViewProj'),
    curView: loc(blitProg, 'uCurView'),
    bakeCamPos: loc(blitProg, 'uBakeCamPos'),
    curCamPos: loc(blitProg, 'uCurCamPos'),
    planeAnchor: loc(blitProg, 'uPlaneAnchor'),
    planeNormal: loc(blitProg, 'uPlaneNormal'),
    slabMin: loc(blitProg, 'uSlabMin'),
    slabMax: loc(blitProg, 'uSlabMax'),
    sunDir: loc(blitProg, 'uSunDir'),
    keyColor: loc(blitProg, 'uKeyColor'),
    ambient: loc(blitProg, 'uAmbient'),
    veinColor: loc(blitProg, 'uVeinColor'),
    lightCount: loc(blitProg, 'uLightCount'),
    lightsPosR: loc(blitProg, 'uLightsPosR'),
    lightsColI: loc(blitProg, 'uLightsColI'),
  };

  // Prebuild & cache 4 static porcelain fighter mesh VAOs (crestType 0..3)
  const fighterMeshes = [0, 1, 2, 3].map((crestType) => {
    const geom = buildPorcelainFighterMesh(crestType);
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);

    const pBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, pBuf);
    gl.bufferData(gl.ARRAY_BUFFER, geom.positions, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);

    const nBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, nBuf);
    gl.bufferData(gl.ARRAY_BUFFER, geom.normals, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 0, 0);

    const uBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, uBuf);
    gl.bufferData(gl.ARRAY_BUFFER, geom.localCoords, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 3, gl.FLOAT, false, 0, 0);

    const bBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, bBuf);
    gl.bufferData(gl.ARRAY_BUFFER, geom.boneZone, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(3);
    gl.vertexAttribPointer(3, 2, gl.FLOAT, false, 0, 0);

    const iBuf = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, iBuf);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, geom.indices, gl.STATIC_DRAW);

    gl.bindVertexArray(null);
    return {
      vao,
      indexCount: geom.indices.length,
      triangleCount: geom.triangleCount,
    };
  });

  function createStageQuad(verts) {
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(verts), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 20, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 20, 12);
    gl.bindVertexArray(null);
    return vao;
  }

  // Sprite blit fullscreen/billboard quad
  const quadVao = gl.createVertexArray();
  gl.bindVertexArray(quadVao);
  const quadBuf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  gl.bindVertexArray(null);

  // World-space 3D parallax stage planes (v=0 top of canvas -> v=1 bottom resting on flagstones!)
  // Far wall UV [0,1] maps to x in [-8.0, 8.0], y in [-0.15, 5.40] so sky, treetops, brick chimneys,
  // curved clay roofs, timber eaves, firebox arch, alcove & porch frame cleanly on 16:9 desktop!
  const farU0 = (-24.0 + 8.0) / 16.0;
  const farU1 = (24.0 + 8.0) / 16.0;
  const farVao = createStageQuad([
    -24.0, -0.15, -5.2, farU0, 1.0,
     24.0, -0.15, -5.2, farU1, 1.0,
    -24.0,  5.40, -5.2, farU0, 0.0,
     24.0,  5.40, -5.2, farU1, 0.0,
  ]);

  // Repeating square-flagstone floor plane (y = 0, 10m x 5m world repeat matches 14x7 tiles on 1280x640!)
  // Extends forward to z=20 so tall iPhone portrait viewports never show sky below the courtyard!
  const floorVao = createStageQuad([
    -24.0, 0.0, -5.2, 0.0, 0.0,
     24.0, 0.0, -5.2, 4.8, 0.0,
    -24.0, 0.0, 20.0, 0.0, 5.04,
     24.0, 0.0, 20.0, 4.8, 5.04,
  ]);

  // Mid prop plane (z = -2.65): human-scale waist-high drying tables & stoneware urns grounded on flagstones!
  const midVao = createStageQuad([
    -6.4, -0.04, -2.65, 0.0, 1.0,
     6.4, -0.04, -2.65, 1.0, 1.0,
    -6.4,  4.60, -2.65, 0.0, 0.0,
     6.4,  4.60, -2.65, 1.0, 0.0,
  ]);

  // Procedural atlases built once at boot
  const matCapCanvas = buildWetKaolinMatCap(256);
  const detailCanvas = buildKaolinDetailTile(512);
  const vfxAtlasCanvas = buildSlipVfxAtlas(512, 256);

  const matCapTex = gl2.createTexture2D(256, 256, matCapCanvas, {
    filterMin: gl.LINEAR,
    filterMag: gl.LINEAR,
    wrapS: gl.CLAMP_TO_EDGE,
    wrapT: gl.CLAMP_TO_EDGE,
  });
  const detailTex = gl2.createTexture2D(512, 512, detailCanvas, {
    filterMin: gl.LINEAR_MIPMAP_LINEAR,
    filterMag: gl.LINEAR,
    wrapS: gl.REPEAT,
    wrapT: gl.REPEAT,
    mipmap: true,
  });

  let stageId = opts.stageId || 'shrine';
  let stageCfg = STAGE_CONFIGS[stageId] || STAGE_CONFIGS.shrine;
  let stageTex = null;

  function hexToRgbVec(hex) {
    const h = String(hex || '#DDE9E3').replace('#', '');
    const n = parseInt(h, 16) || 0xdde9e3;
    return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
  }

  function destroyStageTextures() {
    if (!stageTex) return;
    for (const k of ['farA', 'farN', 'midA', 'midN', 'floorA', 'floorN']) {
      if (stageTex[k]) gl.deleteTexture(stageTex[k]);
    }
    stageTex = null;
  }

  function uploadStage(id) {
    destroyStageTextures();
    stageId = STAGE_CONFIGS[id] ? id : 'shrine';
    stageCfg = STAGE_CONFIGS[stageId];
    const data = buildJingdezhenDioramaStage(stageId, gl2.isMobileHandset || gl2.efficiencyMode);
    const make = (c, repeat = false) => gl2.createTexture2D(c.width, c.height, c, {
      filterMin: repeat ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR,
      filterMag: gl.LINEAR,
      wrapS: repeat ? gl.REPEAT : gl.CLAMP_TO_EDGE,
      wrapT: repeat ? gl.REPEAT : gl.CLAMP_TO_EDGE,
      mipmap: repeat,
    });
    stageTex = {
      farA: make(data.far.albedo),
      farN: make(data.far.normal),
      midA: make(data.mid.albedo),
      midN: make(data.mid.normal),
      floorA: make(data.floor.albedo, true),
      floorN: make(data.floor.normal, true),
      skyTop: hexToRgbVec(data.skyTop),
      skyHorizon: hexToRgbVec(data.skyHorizon),
    };
  }
  uploadStage(stageId);

  let spriteRes = gl2.getSpriteResolution();
  let fbos = [
    gl2.createFighterFbo(spriteRes.w, spriteRes.h),
    gl2.createFighterFbo(spriteRes.w, spriteRes.h),
  ];

  const caches = [0, 1].map(() => ({
    valid: false,
    forceBake: true,
    bakeCount: 0,
    lastAnimState: '',
    bakeInvVP: mat4.create(),
    bakeCamPos: [0, 2, 7],
    planeAnchor: [0, 1, 0],
    planeNormal: [0, 0, -1],
    ndcRect: [-0.6, -0.8, 0.0, 0.8],
    slabMin: 4.0,
    slabMax: 10.0,
  }));

  const dents = [[], []];
  const patches = [[], []];
  let totalBakes = 0;
  let frameIdx = 0;

  // Reusable typed upload buffers
  const boneOriginFlat = new Float32Array(MESH_BONES * 3);
  const boneXFlat = new Float32Array(MESH_BONES * 3);
  const boneYFlat = new Float32Array(MESH_BONES * 3);
  const boneZFlat = new Float32Array(MESH_BONES * 3);
  const boneLenFlat = new Float32Array(MESH_BONES);
  const boneMetaFlat = new Float32Array(MESH_BONES * 3);
  const dentPosRFlat = new Float32Array(DENTS_PER_FIGHTER * 4);
  const dentDirDFlat = new Float32Array(DENTS_PER_FIGHTER * 4);
  const patchPosRFlat = new Float32Array(PATCHES_PER_FIGHTER * 4);
  const patchColFlat = new Float32Array(PATCHES_PER_FIGHTER * 3);
  const lightPosRFlat = new Float32Array(16);
  const lightColIFlat = new Float32Array(16);
  const vpMat = mat4.create();
  const invVpMat = mat4.create();

  function worldToBoneLocal(pt, bone) {
    if (!bone || !bone.axisX) return [0, 0, 0];
    const dx = pt[0] - bone.origin[0];
    const dy = pt[1] - bone.origin[1];
    const dz = pt[2] - bone.origin[2];
    return [
      dx * bone.axisX[0] + dy * bone.axisX[1] + dz * bone.axisX[2],
      dx * bone.axisY[0] + dy * bone.axisY[1] + dz * bone.axisY[2],
      dx * bone.axisZ[0] + dy * bone.axisZ[1] + dz * bone.axisZ[2],
    ];
  }

  function boneLocalToWorld(lp, bone) {
    if (!bone || !bone.axisX) return [0, 0, 0];
    return [
      bone.origin[0] + lp[0] * bone.axisX[0] + lp[1] * bone.axisY[0] + lp[2] * bone.axisZ[0],
      bone.origin[1] + lp[0] * bone.axisX[1] + lp[1] * bone.axisY[1] + lp[2] * bone.axisZ[1],
      bone.origin[2] + lp[0] * bone.axisX[2] + lp[1] * bone.axisY[2] + lp[2] * bone.axisZ[2],
    ];
  }

  function limbToBoneIdx(zone) {
    switch (zone) {
      case 'head': return 1;
      case 'butt': return 2;
      case 'lArm': return 4;
      case 'rArm': return 6;
      case 'lLeg': return 8;
      case 'rLeg': return 10;
      default: return 0;
    }
  }

  function recordDent(slot, worldHitPos, worldDir, radius = 0.14, depth = 0.65, zoneOrBoneIdx = 0, bones = null) {
    const s = slot === 1 ? 1 : 0;
    const boneIdx = typeof zoneOrBoneIdx === 'number' ? clamp(zoneOrBoneIdx, 0, 10) : limbToBoneIdx(zoneOrBoneIdx);
    const b = bones && bones[boneIdx];
    const localPos = b ? worldToBoneLocal(worldHitPos, b) : [...worldHitPos];
    const localDir = worldDir ? [...worldDir] : [0, 0, 1];
    dents[s].push({
      boneIdx,
      localPos,
      localDir,
      hasBone: Boolean(b),
      radius: clamp(radius, 0.08, 0.24),
      depth: clamp(depth, 0.25, 1.0),
    });
    if (dents[s].length > DENTS_PER_FIGHTER) dents[s].shift();
    caches[s].forceBake = true;
  }

  function recordPatchwork(slot, limbOrBoneIdx, colorRgb, worldPos = null, bones = null) {
    const s = slot === 1 ? 1 : 0;
    const boneIdx = typeof limbOrBoneIdx === 'number' ? clamp(limbOrBoneIdx, 0, 10) : limbToBoneIdx(limbOrBoneIdx);
    const b = bones && bones[boneIdx];
    const targetPos = worldPos || (b ? b.origin : [0, 1, 0]);
    const localPos = b ? worldToBoneLocal(targetPos, b) : [...targetPos];
    patches[s].push({
      boneIdx,
      localPos,
      hasBone: Boolean(b),
      radius: 0.12 + Math.random() * 0.05,
      color: [...(colorRgb || [0.48, 0.60, 0.56])],
    });
    if (patches[s].length > PATCHES_PER_FIGHTER) patches[s].shift();
    caches[s].forceBake = true;
  }

  function resetDamage() {
    dents[0].length = 0;
    dents[1].length = 0;
    patches[0].length = 0;
    patches[1].length = 0;
    caches[0].forceBake = true;
    caches[1].forceBake = true;
  }

  function setEfficiencyMode(enabled) {
    const nextRes = gl2.getSpriteResolution();
    if (nextRes.w !== spriteRes.w || nextRes.h !== spriteRes.h) {
      spriteRes = nextRes;
      fbos[0].destroy();
      fbos[1].destroy();
      fbos = [
        gl2.createFighterFbo(spriteRes.w, spriteRes.h),
        gl2.createFighterFbo(spriteRes.w, spriteRes.h),
      ];
      caches[0].forceBake = true;
      caches[1].forceBake = true;
    }
    void enabled;
  }

  function packLights(flashLights = []) {
    const n = Math.min(4, flashLights.length);
    for (let i = 0; i < n; i++) {
      const fl = flashLights[i];
      lightPosRFlat[i * 4 + 0] = fl.x;
      lightPosRFlat[i * 4 + 1] = fl.y;
      lightPosRFlat[i * 4 + 2] = fl.z;
      lightPosRFlat[i * 4 + 3] = fl.radius;
      lightColIFlat[i * 4 + 0] = fl.r;
      lightColIFlat[i * 4 + 1] = fl.g;
      lightColIFlat[i * 4 + 2] = fl.b;
      lightColIFlat[i * 4 + 3] = fl.intensity;
    }
    return n;
  }

  /**
   * Computes a twist-free right-handed orthonormal frame (xDir=forward, yDir=segment, zDir=x×y)
   * so chests, kneecaps, and bare feet always point cleanly toward `fDir` without twisting or flipping.
   */
  function writeRightHandedSegmentFrame(idx, a, b, fDir) {
    let yx = b[0] - a[0], yy = b[1] - a[1], yz = b[2] - a[2];
    const len = Math.hypot(yx, yy, yz);
    if (len < 1e-4) {
      yx = 0; yy = 1; yz = 0;
    } else {
      yx /= len; yy /= len; yz /= len;
    }

    // Project facing forward vector onto plane perpendicular to yDir
    let xx = fDir - (fDir * yx) * yx;
    let xy = -(fDir * yx) * yy;
    let xz = -(fDir * yx) * yz;
    let xl = Math.hypot(xx, xy, xz);
    if (xl < 0.16) {
      // Horizontal punch/kick aligned with X: anchor forward/up cleanly against world +Y
      const dotY = yy;
      xx = -dotY * yx;
      xy = 1.0 - dotY * yy;
      xz = -dotY * yz;
      xl = Math.hypot(xx, xy, xz) || 1;
    }
    xx /= xl; xy /= xl; xz /= xl;

    // Right-handed Z = X × Y
    const zx = xy * yz - xz * yy;
    const zy = xz * yx - xx * yz;
    const zz = xx * yy - xy * yx;

    boneOriginFlat[idx * 3 + 0] = a[0];
    boneOriginFlat[idx * 3 + 1] = a[1];
    boneOriginFlat[idx * 3 + 2] = a[2];
    boneXFlat[idx * 3 + 0] = xx;
    boneXFlat[idx * 3 + 1] = xy;
    boneXFlat[idx * 3 + 2] = xz;
    boneYFlat[idx * 3 + 0] = yx;
    boneYFlat[idx * 3 + 1] = yy;
    boneYFlat[idx * 3 + 2] = yz;
    boneZFlat[idx * 3 + 0] = zx;
    boneZFlat[idx * 3 + 1] = zy;
    boneZFlat[idx * 3 + 2] = zz;
    boneLenFlat[idx] = Math.max(len, 0.05);
  }

  function bakeFighter(slot, fighter, bones, viewMat, projMat, camPos) {
    const fbo = fbos[slot];
    const cache = caches[slot];
    const arch = getArchetype(fighter.archetypeId);
    const mesh = fighterMeshes[(arch.crestType ?? 0) & 3] || fighterMeshes[0];

    mat4.multiply(vpMat, projMat, viewMat);
    mat4.invert(invVpMat, vpMat);

    let minX = Infinity, maxX = -Infinity;
    let minY = Infinity, maxY = -Infinity;
    let minZ = Infinity, maxZ = -Infinity;
    const j = fighter.joints || {};
    const jList = Object.values(j);
    if (jList.length > 0) {
      for (const p of jList) {
        if (p[0] < minX) minX = p[0];
        if (p[0] > maxX) maxX = p[0];
        if (p[1] < minY) minY = p[1];
        if (p[1] > maxY) maxY = p[1];
        if (p[2] < minZ) minZ = p[2];
        if (p[2] > maxZ) maxZ = p[2];
      }
    } else {
      minX = fighter.pos[0] - 0.8; maxX = fighter.pos[0] + 0.8;
      minY = 0.0; maxY = 1.9;
      minZ = -0.5; maxZ = 0.5;
    }

    const cx = (minX + maxX) * 0.5;
    const cy = (minY + maxY) * 0.5 + 0.06;
    const cz = (minZ + maxZ) * 0.5;
    const padX = 0.62 + (fighter.chargeRatio || 0) * 0.25;
    const padY = 0.56;
    const padZ = 0.62;
    const bMinX = minX - padX, bMaxX = maxX + padX;
    const bMinY = Math.max(-0.08, minY - 0.22), bMaxY = maxY + padY;
    const bMinZ = minZ - padZ, bMaxZ = maxZ + padZ;
    const boundR = Math.hypot((bMaxX - bMinX) * 0.5, (bMaxY - bMinY) * 0.5, (bMaxZ - bMinZ) * 0.5) + 0.15;

    let ndcMinX = 1, ndcMaxX = -1, ndcMinY = 1, ndcMaxY = -1;
    const corners = [
      [bMinX, bMinY, bMinZ], [bMaxX, bMinY, bMinZ],
      [bMinX, bMaxY, bMinZ], [bMaxX, bMaxY, bMinZ],
      [bMinX, bMinY, bMaxZ], [bMaxX, bMinY, bMaxZ],
      [bMinX, bMaxY, bMaxZ], [bMaxX, bMaxY, bMaxZ],
    ];
    for (const c of corners) {
      const w = vpMat[3] * c[0] + vpMat[7] * c[1] + vpMat[11] * c[2] + vpMat[15];
      if (w <= 0.05) continue;
      const nx = (vpMat[0] * c[0] + vpMat[4] * c[1] + vpMat[8] * c[2] + vpMat[12]) / w;
      const ny = (vpMat[1] * c[0] + vpMat[5] * c[1] + vpMat[9] * c[2] + vpMat[13]) / w;
      if (nx < ndcMinX) ndcMinX = nx;
      if (nx > ndcMaxX) ndcMaxX = nx;
      if (ny < ndcMinY) ndcMinY = ny;
      if (ny > ndcMaxY) ndcMaxY = ny;
    }
    ndcMinX = clamp(ndcMinX, -1.14, 1.08);
    ndcMaxX = clamp(ndcMaxX, ndcMinX + 0.08, 1.14);
    ndcMinY = clamp(ndcMinY, -1.14, 1.08);
    ndcMaxY = clamp(ndcMaxY, ndcMinY + 0.08, 1.14);

    const centerDist = Math.hypot(cx - camPos[0], cy - camPos[1], cz - camPos[2]);
    const slabMin = Math.max(0.5, centerDist - boundR - 0.8);
    const slabMax = centerDist + boundR + 0.8;

    const fDir = fighter.facing >= 0 ? 1 : -1;

    // Upload per-bone right-handed orthonormal frames (0..10)
    for (let i = 0; i < MESH_BONES; i++) {
      const b = bones && bones[i];
      if (b && b.a && b.b) {
        writeRightHandedSegmentFrame(i, b.a, b.b, fDir);
        boneMetaFlat[i * 3 + 0] = b.morphScale ?? 1.0;
        boneMetaFlat[i * 3 + 1] = b.squash ?? 0.0;
        boneMetaFlat[i * 3 + 2] = b.intact ? 1.0 : 0.0;
      } else {
        writeRightHandedSegmentFrame(i, [cx, cy, cz], [cx, cy + 0.4, cz], fDir);
        boneMetaFlat[i * 3 + 0] = 1.0;
        boneMetaFlat[i * 3 + 1] = 0.0;
        boneMetaFlat[i * 3 + 2] = 0.0;
      }
    }

    // Override Bone 1 (Head): metric local frame centered at headPos, angled 3/4 toward camera!
    const neck = j.neck || [cx, cy + 0.45, cz];
    const head = j.head || [cx, cy + 0.65, cz];
    let hUpX = head[0] - neck[0], hUpY = head[1] - neck[1], hUpZ = head[2] - neck[2];
    const hLen = Math.hypot(hUpX, hUpY, hUpZ) || 1;
    hUpX /= hLen; hUpY /= hLen; hUpZ /= hLen;
    let hFwdX = fDir * 0.88, hFwdY = 0.0, hFwdZ = 0.47;
    const hfDot = hFwdX * hUpX + hFwdY * hUpY + hFwdZ * hUpZ;
    hFwdX -= hfDot * hUpX; hFwdY -= hfDot * hUpY; hFwdZ -= hfDot * hUpZ;
    const hfLen = Math.hypot(hFwdX, hFwdY, hFwdZ) || 1;
    hFwdX /= hfLen; hFwdY /= hfLen; hFwdZ /= hfLen;
    const hRightX = hFwdY * hUpZ - hFwdZ * hUpY;
    const hRightY = hFwdZ * hUpX - hFwdX * hUpZ;
    const hRightZ = hFwdX * hUpY - hFwdY * hUpX;
    boneOriginFlat[3] = head[0]; boneOriginFlat[4] = head[1]; boneOriginFlat[5] = head[2];
    boneXFlat[3] = hFwdX; boneXFlat[4] = hFwdY; boneXFlat[5] = hFwdZ;
    boneYFlat[3] = hUpX; boneYFlat[4] = hUpY; boneYFlat[5] = hUpZ;
    boneZFlat[3] = hRightX; boneZFlat[4] = hRightY; boneZFlat[5] = hRightZ;
    boneLenFlat[1] = 1.0;

    // Override Bone 2 (Butt): metric local frame centered at buttPos sharing torso orientation
    const buttPos = j.butt || [cx - fDir * 0.08, cy - 0.18, cz];
    boneOriginFlat[6] = buttPos[0]; boneOriginFlat[7] = buttPos[1]; boneOriginFlat[8] = buttPos[2];
    boneXFlat[6] = boneXFlat[0]; boneXFlat[7] = boneXFlat[1]; boneXFlat[8] = boneXFlat[2];
    boneYFlat[6] = boneYFlat[0]; boneYFlat[7] = boneYFlat[1]; boneYFlat[8] = boneYFlat[2];
    boneZFlat[6] = boneZFlat[0]; boneZFlat[7] = boneZFlat[1]; boneZFlat[8] = boneZFlat[2];
    boneLenFlat[2] = 1.0;

    // Transform dents & patches from bone-local into world coords on CPU
    const dList = dents[slot];
    for (let k = 0; k < dList.length; k++) {
      const d = dList[k];
      const b = bones && bones[d.boneIdx];
      const wp = d.hasBone && b ? boneLocalToWorld(d.localPos, b) : d.localPos;
      dentPosRFlat[k * 4 + 0] = wp[0];
      dentPosRFlat[k * 4 + 1] = wp[1];
      dentPosRFlat[k * 4 + 2] = wp[2];
      dentPosRFlat[k * 4 + 3] = d.radius;
      dentDirDFlat[k * 4 + 0] = d.localDir[0];
      dentDirDFlat[k * 4 + 1] = d.localDir[1];
      dentDirDFlat[k * 4 + 2] = d.localDir[2];
      dentDirDFlat[k * 4 + 3] = d.depth;
    }

    const pList = patches[slot];
    for (let k = 0; k < pList.length; k++) {
      const pt = pList[k];
      const b = bones && bones[pt.boneIdx];
      const wp = pt.hasBone && b ? boneLocalToWorld(pt.localPos, b) : pt.localPos;
      patchPosRFlat[k * 4 + 0] = wp[0];
      patchPosRFlat[k * 4 + 1] = wp[1];
      patchPosRFlat[k * 4 + 2] = wp[2];
      patchPosRFlat[k * 4 + 3] = pt.radius;
      patchColFlat[k * 3 + 0] = pt.color[0];
      patchColFlat[k * 3 + 1] = pt.color[1];
      patchColFlat[k * 3 + 2] = pt.color[2];
    }

    const anim = fighter.animState || 'idle';

    // Rasterize sculpted 3D mesh into 3x RGBA8 MRT + DEPTH_COMPONENT16 FBO
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo.fbo);
    gl.viewport(0, 0, fbo.width, fbo.height);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.depthMask(true);
    gl.disable(gl.BLEND);
    gl.disable(gl.CULL_FACE);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

    gl.useProgram(bakeProg);
    gl.uniformMatrix4fv(bU.bakeVP, false, vpMat);
    gl.uniform4f(bU.ndcRect, ndcMinX, ndcMinY, ndcMaxX, ndcMaxY);
    gl.uniform3fv(bU.boneOrigin, boneOriginFlat);
    gl.uniform3fv(bU.boneX, boneXFlat);
    gl.uniform3fv(bU.boneY, boneYFlat);
    gl.uniform3fv(bU.boneZ, boneZFlat);
    gl.uniform1fv(bU.boneLen, boneLenFlat);
    gl.uniform3fv(bU.boneMeta, boneMetaFlat);

    gl.uniform1i(bU.dentCount, dList.length);
    if (dList.length > 0) {
      gl.uniform4fv(bU.dentPosR, dentPosRFlat);
      gl.uniform4fv(bU.dentDirD, dentDirDFlat);
    }

    gl.uniform3fv(bU.bakeCamPos, camPos);
    gl.uniform1f(bU.slabMin, slabMin);
    gl.uniform1f(bU.slabMax, slabMax);
    gl.uniform3fv(bU.baseColor, arch.clayRgb);
    gl.uniform3fv(bU.veinColor, arch.veinRgb || [0.10, 0.31, 0.58]);
    gl.uniform1f(bU.chargeGlow, clamp(fighter.chargeRatio || (fighter.isAbsorbing ? 0.55 : 0), 0, 1));
    gl.uniform1i(bU.fighterId, slot);

    gl.uniform1i(bU.patchCount, pList.length);
    if (pList.length > 0) {
      gl.uniform4fv(bU.patchPosR, patchPosRFlat);
      gl.uniform3fv(bU.patchCol, patchColFlat);
    }

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, detailTex);
    gl.uniform1i(bU.detailTile, 0);

    gl.bindVertexArray(mesh.vao);
    gl.drawElements(gl.TRIANGLES, mesh.indexCount, gl.UNSIGNED_SHORT, 0);
    gl2.trackDrawCall(1);
    gl.bindVertexArray(null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);

    mat4.copy(cache.bakeInvVP, invVpMat);
    cache.bakeCamPos = [camPos[0], camPos[1], camPos[2]];
    cache.planeAnchor = [cx, cy, cz];
    cache.planeNormal = [-viewMat[2], -viewMat[6], -viewMat[10]];
    cache.ndcRect = [ndcMinX, ndcMinY, ndcMaxX, ndcMaxY];
    cache.slabMin = slabMin;
    cache.slabMax = slabMax;
    cache.valid = true;
    cache.forceBake = false;
    cache.bakeCount += 1;
    cache.lastAnimState = anim;
    totalBakes += 1;
  }

  function renderFrame({ viewMat, projMat, camPos, fighters, bones, simTime = 0, debris = null, vfx = null }) {
    frameIdx += 1;
    gl2.beginFrameStats();

    const flashLights = vfx ? vfx.getDynamicLights() : [];
    const lightCount = packLights(flashLights);

    // ---- PASS 1: 30Hz alternating sculpted 3D mesh bake -> 3x RGBA8 MRT ----
    for (let s = 0; s < 2; s++) {
      const f = fighters[s];
      if (!f) continue;
      const cache = caches[s];
      const scheduledTurn = (frameIdx & 1) === s;
      const urgent = cache.forceBake
        || !cache.valid
        || f.animState !== cache.lastAnimState
        || scheduledTurn;
      if (urgent) {
        bakeFighter(s, f, bones ? bones[s] : null, viewMat, projMat, camPos);
      }
    }

    // ---- PASS 2: World-Space 3D Parallax Jingdezhen Diorama Stage ----
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, gl2.width, gl2.height);
    gl.clearColor(stageTex.skyTop[0], stageTex.skyTop[1], stageTex.skyTop[2], 1.0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.disable(gl.CULL_FACE);

    mat4.multiply(vpMat, projMat, viewMat);

    // 2A. Far wall plane (z = -5.2) — sky above seamlessly matches clearColor(skyTop)
    gl.disable(gl.DEPTH_TEST);
    gl.depthMask(false);
    gl.disable(gl.BLEND);
    gl.useProgram(stageProg);
    gl.uniformMatrix4fv(lU.viewProj, false, vpMat);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, stageTex.farA);
    gl.uniform1i(lU.albedo, 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, stageTex.farN);
    gl.uniform1i(lU.normal, 1);
    gl.uniform3fv(lU.sunDir, stageCfg.sunDir);
    gl.uniform3fv(lU.keyColor, stageCfg.keyColor);
    gl.uniform3fv(lU.ambient, stageCfg.ambient);
    gl.uniform1f(lU.alphaCutoff, 0.0);
    gl.uniform1i(lU.lightCount, lightCount);
    if (lightCount > 0) {
      gl.uniform4fv(lU.lightsPosR, lightPosRFlat);
      gl.uniform4fv(lU.lightsColI, lightColIFlat);
    }
    gl.bindVertexArray(farVao);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl2.trackDrawCall(1);
    gl.bindVertexArray(null);

    // 2B. Perspective Kiln-Slate Floor Plane (y = 0) + Puddles + 2D Cast Shadows
    gl.enable(gl.DEPTH_TEST);
    gl.depthMask(true);
    gl.useProgram(floorProg);
    gl.uniformMatrix4fv(fU.viewProj, false, vpMat);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, stageTex.floorA);
    gl.uniform1i(fU.albedo, 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, stageTex.floorN);
    gl.uniform1i(fU.normal, 1);
    gl.uniform3fv(fU.sunDir, stageCfg.sunDir);
    gl.uniform3fv(fU.keyColor, stageCfg.keyColor);
    gl.uniform3fv(fU.ambient, stageCfg.ambient);
    gl.uniform3fv(fU.skyTop, stageTex.skyTop);
    gl.uniform3fv(fU.skyHorizon, stageTex.skyHorizon);
    gl.uniform3fv(fU.camPos, camPos);
    gl.uniform1f(fU.time, simTime);
    const f0 = fighters[0];
    const f1 = fighters[1];
    const a0 = getArchetype(f0?.archetypeId);
    const a1 = getArchetype(f1?.archetypeId);
    gl.uniform3fv(fU.f0Pos, f0 ? f0.pos : [-2, 0, 0]);
    gl.uniform3fv(fU.f0Color, a0.clayRgb);
    gl.uniform3fv(fU.f1Pos, f1 ? f1.pos : [2, 0, 0]);
    gl.uniform3fv(fU.f1Color, a1.clayRgb);
    gl.uniform1i(fU.lightCount, lightCount);
    if (lightCount > 0) {
      gl.uniform4fv(fU.lightsPosR, lightPosRFlat);
      gl.uniform4fv(fU.lightsColI, lightColIFlat);
    }
    gl.bindVertexArray(floorVao);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl2.trackDrawCall(1);
    gl.bindVertexArray(null);

    // 2C. Mid prop plane (z = -2.65) — grounded alpha-cutout drying tables & pottery
    gl.enable(gl.DEPTH_TEST);
    gl.depthMask(false);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.useProgram(stageProg);
    gl.uniformMatrix4fv(lU.viewProj, false, vpMat);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, stageTex.midA);
    gl.uniform1i(lU.albedo, 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, stageTex.midN);
    gl.uniform1i(lU.normal, 1);
    gl.uniform3fv(lU.sunDir, stageCfg.sunDir);
    gl.uniform3fv(lU.keyColor, stageCfg.keyColor);
    gl.uniform3fv(lU.ambient, stageCfg.ambient);
    gl.uniform1f(lU.alphaCutoff, 0.15);
    gl.uniform1i(lU.lightCount, lightCount);
    if (lightCount > 0) {
      gl.uniform4fv(lU.lightsPosR, lightPosRFlat);
      gl.uniform4fv(lU.lightsColI, lightColIFlat);
    }
    gl.bindVertexArray(midVao);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl2.trackDrawCall(1);
    gl.disable(gl.BLEND);
    gl.bindVertexArray(null);

    // ---- PASS 3: Unified 2D Relit MatCap Fighter Sprite Blits (gl_FragDepth + Sobel Creases) ----
    gl.useProgram(blitProg);
    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_2D, matCapTex);
    gl.uniform1i(sU.matCap, 3);
    gl.uniformMatrix4fv(sU.curViewProj, false, vpMat);
    gl.uniformMatrix4fv(sU.curView, false, viewMat);
    gl.uniform3fv(sU.curCamPos, camPos);
    gl.uniform3fv(sU.sunDir, stageCfg.sunDir);
    gl.uniform3fv(sU.keyColor, stageCfg.keyColor);
    gl.uniform3fv(sU.ambient, stageCfg.ambient);
    gl.uniform1i(sU.lightCount, lightCount);
    if (lightCount > 0) {
      gl.uniform4fv(sU.lightsPosR, lightPosRFlat);
      gl.uniform4fv(sU.lightsColI, lightColIFlat);
    }

    gl.enable(gl.DEPTH_TEST);
    gl.depthMask(true);
    gl.disable(gl.BLEND);
    gl.bindVertexArray(quadVao);

    for (let s = 0; s < 2; s++) {
      const f = fighters[s];
      const fbo = fbos[s];
      const cache = caches[s];
      if (!f || !cache.valid) continue;
      const arch = getArchetype(f.archetypeId);

      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, fbo.rt0);
      gl.uniform1i(sU.rt0, 0);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, fbo.rt1);
      gl.uniform1i(sU.rt1, 1);
      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, fbo.rt2);
      gl.uniform1i(sU.rt2, 2);

      gl.uniform2f(sU.texelSize, 1.0 / fbo.width, 1.0 / fbo.height);
      gl.uniform4fv(sU.ndcRect, cache.ndcRect);
      gl.uniformMatrix4fv(sU.bakeInvVP, false, cache.bakeInvVP);
      gl.uniform3fv(sU.bakeCamPos, cache.bakeCamPos);
      gl.uniform3fv(sU.planeAnchor, cache.planeAnchor);
      gl.uniform3fv(sU.planeNormal, cache.planeNormal);
      gl.uniform1f(sU.slabMin, cache.slabMin);
      gl.uniform1f(sU.slabMax, cache.slabMax);
      gl.uniform3fv(sU.veinColor, arch.veinRgb || [0.10, 0.31, 0.58]);

      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      gl2.trackDrawCall(1);
    }
    gl.bindVertexArray(null);

    // ---- PASS 4: Instanced Wet Kaolin Debris Wads + Tumbling Severed Limbs ----
    if (debris) {
      debris.encodeScenePass(viewMat, projMat, stageCfg, camPos);
    }

    // ---- PASS 5: Instanced Liquid Slip Smears, Droplets & Shockwaves ----
    if (vfx) {
      vfx.encodeScenePass(viewMat, projMat);
    }

    if (frameIdx % 60 === 1) {
      gl2.checkErrors('clay25d.renderFrame');
    }
  }

  return {
    matCapTex,
    vfxAtlasCanvas,
    renderFrame,
    recordDent,
    recordPatchwork,
    resetDamage,
    setStage: uploadStage,
    setEfficiencyMode,
    getStageId: () => stageId,
    getStageConfig: () => stageCfg,
    getStats() {
      return {
        engine: 'CLAY-2.5D-WebGL2',
        bakeMode: 'mesh-mrt',
        spriteRes: { ...spriteRes },
        meshTriangles: fighterMeshes.map((m) => m.triangleCount),
        totalBakes,
        drawCallsPerFrame: gl2.drawCallsThisFrame,
        computeDispatches: 0,
        dents: [dents[0].length, dents[1].length],
        patches: [patches[0].length, patches[1].length],
        stageId,
      };
    },
  };
}
