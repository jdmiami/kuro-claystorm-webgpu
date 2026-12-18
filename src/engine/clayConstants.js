/**
 * Shared Constants, Palette & Jingdezhen Stage Configs for CLAY-2.5D WebGL2 Engine
 * Style #04: Jingdezhen Wet Kaolin Slip
 */

export const BONES_PER_FIGHTER = 12;
export const DENTS_PER_FIGHTER = 12;
export const PATCHES_PER_FIGHTER = 8;

export const STYLE_04_PALETTE = Object.freeze({
  celadon: '#E4EFEA',
  kaolin: '#7B9890',
  slate: '#2A3D3B',
  cobalt: '#1A4E94',
  limewash: '#D2DFD7',
  timber: '#7E7261',
  brickWarm: '#BA9B83',
  brickDark: '#7C6250',
});

export const STAGE_CONFIGS = Object.freeze({
  shrine: {
    id: 'shrine',
    name: 'Kiln Drying Yard',
    subtitle: 'Sunlit Ming porcelain racks & wet slate',
    sunDir: [0.38, 0.84, 0.39],
    skyTop: '#DDE9E3',
    skyHorizon: '#EDF4F0',
    floorTint: '#2A3D3B',
    ambient: [0.62, 0.70, 0.68],
    keyColor: [1.05, 1.03, 0.98],
    mood: 'day',
  },
  courtyard: {
    id: 'courtyard',
    name: 'Cobalt Glaze Pavilion',
    subtitle: 'Overcast slip courtyard & cobalt vats',
    sunDir: [-0.25, 0.88, 0.40],
    skyTop: '#C8D8DC',
    skyHorizon: '#E2ECEF',
    floorTint: '#26383B',
    ambient: [0.58, 0.66, 0.72],
    keyColor: [0.96, 0.99, 1.04],
    mood: 'overcast',
  },
  sanctum: {
    id: 'sanctum',
    name: 'Moonlit Firing Courtyard',
    subtitle: 'Kiln-arch embers & cold wet celadon',
    sunDir: [0.45, 0.62, 0.64],
    skyTop: '#1E2F34',
    skyHorizon: '#354D50',
    floorTint: '#1F2F2E',
    ambient: [0.40, 0.50, 0.54],
    keyColor: [1.08, 0.84, 0.64],
    mood: 'twilight',
  },
});

export const STAGE_IDS = Object.freeze(['shrine', 'courtyard', 'sanctum']);
