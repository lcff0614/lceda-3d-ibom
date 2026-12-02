import type { PcbAppearance, PcbColorPresetId, SurfaceFinishId } from '../../types/pcb';

export interface PcbThemePalette {
  id: PcbColorPresetId;
  label: string;
  swatchHex: string;
  /** 阻焊覆盖在 FR4 基材上的底色 */
  substrateHex: string;
  /** 阻焊覆盖在铜皮走线/覆铜上的颜色（通常略亮、饱和度稍高） */
  copperUnderMaskHex: string;
  /** 阻焊开窗且无铜时的裸 FR4 颜色 */
  fr4BareHex: string;
  /** PCB 切边颜色 */
  edgeHex: string;
  /** 丝印油墨颜色（白板自动切为深灰黑） */
  silkscreenHex: string;
  /** 开窗焊盘表面工艺颜色（沉金 / 喷锡） */
  padHex: string;
  /** 通孔孔壁铜/金环颜色 */
  viaRingHex: string;
  /** 钻孔暗洞颜色 */
  drillHoleHex: string;
  /** 阻焊表面粗糙度 */
  roughness: number;
}

export interface PcbColorPresetDef {
  id: Exclude<PcbColorPresetId, 'custom'>;
  label: string;
  swatchHex: string;
  substrateHex: string;
  copperUnderMaskHex: string;
  edgeHex: string;
  silkscreenHex: string;
  roughness: number;
}

export const PCB_COLOR_PRESETS: PcbColorPresetDef[] = [
  {
    id: 'blue',
    label: '嘉立创蓝',
    swatchHex: '#0b52a6',
    substrateHex: '#083f82',
    copperUnderMaskHex: '#1567c4',
    edgeHex: '#6b7e8c',
    silkscreenHex: '#f4f7fb',
    roughness: 0.36,
  },
  {
    id: 'green',
    label: '经典绿',
    swatchHex: '#0f6b3e',
    substrateHex: '#0a472a',
    copperUnderMaskHex: '#197f4c',
    edgeHex: '#5b725e',
    silkscreenHex: '#f4f7f5',
    roughness: 0.38,
  },
  {
    id: 'black',
    label: '哑光黑',
    swatchHex: '#20242a',
    substrateHex: '#13161b',
    copperUnderMaskHex: '#252b34',
    edgeHex: '#3f454d',
    silkscreenHex: '#f1f5f9',
    roughness: 0.56,
  },
  {
    id: 'white',
    label: '极光白',
    swatchHex: '#e6ebf0',
    substrateHex: '#dde3ea',
    copperUnderMaskHex: '#eef2f6',
    edgeHex: '#b8b19c',
    silkscreenHex: '#1c222b',
    roughness: 0.34,
  },
  {
    id: 'red',
    label: '中国红',
    swatchHex: '#a81c26',
    substrateHex: '#7d131b',
    copperUnderMaskHex: '#c22934',
    edgeHex: '#7e6862',
    silkscreenHex: '#f8fafc',
    roughness: 0.36,
  },
  {
    id: 'purple',
    label: '尊贵紫',
    swatchHex: '#522582',
    substrateHex: '#3a1861',
    copperUnderMaskHex: '#6a36a3',
    edgeHex: '#6a6278',
    silkscreenHex: '#f8fafc',
    roughness: 0.38,
  },
  {
    id: 'yellow',
    label: '明快黄',
    swatchHex: '#c79210',
    substrateHex: '#9e710a',
    copperUnderMaskHex: '#deb026',
    edgeHex: '#918359',
    silkscreenHex: '#171b22',
    roughness: 0.38,
  },
];

export const DEFAULT_PCB_APPEARANCE: PcbAppearance = {
  preset: 'blue',
  customHex: '#0b52a6',
  finish: 'enig',
  showCopper: true,
  showPads: true,
  showSilkscreen: true,
  showDrills: true,
  show3DComponents: true,
  componentVisibilityMode: 'soldered-only',
  hideSourceBoard: true,
  missingModelStrategy: 'empty',
  overlayRotateZ: 0,
  overlayFlipZ: false,
};

function parseHexRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '').trim();
  const full =
    clean.length === 3
      ? clean
          .split('')
          .map((c) => c + c)
          .join('')
      : clean.padEnd(6, '0').slice(0, 6);
  const num = Number.parseInt(full, 16);
  if (!Number.isFinite(num)) return [11, 82, 166];
  return [(num >> 16) & 255, (num >> 8) & 255, num & 255];
}

function rgbToHex(r: number, g: number, b: number): string {
  const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
  return (
    '#' +
    [clamp(r), clamp(g), clamp(b)]
      .map((v) => v.toString(16).padStart(2, '0'))
      .join('')
  );
}

function mixRgb(
  a: [number, number, number],
  b: [number, number, number],
  t: number
): [number, number, number] {
  return [
    a[0] + (b[0] - a[0]) * t,
    a[1] + (b[1] - a[1]) * t,
    a[2] + (b[2] - a[2]) * t,
  ];
}

function relativeLuminance([r, g, b]: [number, number, number]): number {
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
}

export function getFinishColors(finish: SurfaceFinishId): { padHex: string; viaRingHex: string } {
  if (finish === 'hasl') {
    return {
      padHex: '#cfd7e2',
      viaRingHex: '#bec7d4',
    };
  }
  return {
    padHex: '#dcb64d',
    viaRingHex: '#cfa43c',
  };
}

export function resolvePcbTheme(appearance: PcbAppearance): PcbThemePalette {
  const { padHex, viaRingHex } = getFinishColors(appearance.finish);

  if (appearance.preset !== 'custom') {
    const found = PCB_COLOR_PRESETS.find((p) => p.id === appearance.preset) ?? PCB_COLOR_PRESETS[0];
    return {
      id: found.id,
      label: found.label,
      swatchHex: found.swatchHex,
      substrateHex: found.substrateHex,
      copperUnderMaskHex: found.copperUnderMaskHex,
      fr4BareHex: '#8d8356',
      edgeHex: found.edgeHex,
      silkscreenHex: found.silkscreenHex,
      padHex,
      viaRingHex,
      drillHoleHex: '#090d12',
      roughness: found.roughness,
    };
  }

  const baseRgb = parseHexRgb(appearance.customHex || '#0b52a6');
  const lum = relativeLuminance(baseRgb);
  const subRgb = mixRgb(baseRgb, [0, 0, 0], lum > 0.65 ? 0.08 : 0.24);
  const copperRgb =
    lum > 0.7
      ? mixRgb(baseRgb, [255, 255, 255], 0.28)
      : mixRgb(baseRgb, [255, 255, 255], 0.19);
  const edgeRgb = mixRgb(baseRgb, [175, 165, 125], 0.55);

  return {
    id: 'custom',
    label: '自定义颜色',
    swatchHex: rgbToHex(...baseRgb),
    substrateHex: rgbToHex(...subRgb),
    copperUnderMaskHex: rgbToHex(...copperRgb),
    fr4BareHex: '#8d8356',
    edgeHex: rgbToHex(...edgeRgb),
    silkscreenHex: lum > 0.58 ? '#1a2029' : '#f4f7fb',
    padHex,
    viaRingHex,
    drillHoleHex: '#090d12',
    roughness: 0.4,
  };
}
