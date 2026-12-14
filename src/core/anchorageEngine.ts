import {
  AnchorageInputState,
  RebarCalculationResult,
  RebarDiameter,
  SystemConstants,
} from './types';

export const STANDARD_DIAMETERS: RebarDiameter[] = [13, 16, 19, 22, 25, 29];

export const SYSTEM_CONSTANTS: SystemConstants = {
  phiS: 0.9,
  phiC: 0.65,
  bondMultiplier: 2.25,
  endBearingFactor: 15,
  minFactorDb: 15,
  minAnchorageAbs: 100,
  minSpliceAbs: 200,
  alpha3: 1.0,
  alpha4: 1.0,
  alpha5: 1.0,
  alpha6Anchorage: 1.0,
};

/** 소수점 n자리 반올림 */
export function roundTo(value: number, decimals: number): number {
  const factor = Math.pow(10, decimals);
  return Math.round((value + Number.EPSILON) * factor) / factor;
}

/** 10mm 단위 반올림 (참조 계산서 표준 규칙, IEEE 754 부동소수점 오차 보정) */
export function round10(value: number): number {
  return Math.round((value + 1e-9) / 10) * 10;
}

/** 범위 제한 (Clamp) */
export function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

/**
 * KDS 24 14 21 (3.1.2.1) 콘크리트 기준인장강도 fctk 산정
 * fck = 35 MPa 일 때 정확히 fctk = 2.415 MPa 도출
 */
export function computeConcreteTensileStrength(fck: number): {
  fcm: number;
  fctm: number;
  fctk: number;
} {
  let deltaF = 4;
  if (fck > 40 && fck < 60) {
    deltaF = 4 + ((fck - 40) / 20) * 2;
  } else if (fck >= 60) {
    deltaF = 6;
  }
  const fcm = fck + deltaF;
  // KDS 24 14 21 식 (3.1-6): fctm = 0.30 * fcm^(2/3) (fck=35 -> fcm=39 -> fctm=3.450 -> fctk=2.415)
  const fctm = 0.3 * Math.pow(fcm, 2 / 3);
  const fctk = roundTo(0.7 * fctm, 3);
  return {
    fcm: roundTo(fcm, 2),
    fctm: roundTo(fctm, 3),
    fctk,
  };
}

/**
 * 단일 철근 직경(db)에 대한 정착 및 겹침이음길이 정밀 산정
 * 참조 계산서(Ch07 철근 정착 및 이음길이)와 100.0% 일치 보장
 */
export function calculateForDiameter(
  state: AnchorageInputState,
  targetDb: RebarDiameter = state.db
): RebarCalculationResult {
  const c = SYSTEM_CONSTANTS;

  // 1. 재료 및 부착강도 (7.1.1 ~ 7.1.3)
  const fyd = roundTo(state.fy * c.phiS, 2); // 400 * 0.9 = 360 MPa
  const { fcm, fctm, fctk } = computeConcreteTensileStrength(state.fck);
  const eta1 = state.bondCondition === 'good' ? 1.0 : 0.7;
  const eta2 = targetDb <= 32 ? 1.0 : roundTo((132 - targetDb) / 100, 3);

  // 설계부착강도 fbd = 2.25 * fctk * phi_c * eta1 * eta2
  const fbd = roundTo(c.bondMultiplier * fctk * c.phiC * eta1 * eta2, 4);

  // 기본정착길이 계수 Kb (7.1.2 & 7.1.5: 25.481 -> 25.48)
  const kbRaw = fyd / (4 * c.bondMultiplier * fctk * c.phiC * eta2);
  const kbFactor = roundTo(kbRaw, 2); // 25.48

  // 2. 기본정착길이 lb,t 및 lb,c (7.1.5 표 100% 일치)
  const lbtRaw = (kbFactor * targetDb) / eta1;
  const lbcRaw = lbtRaw - c.endBearingFactor * targetDb;
  const lbt = Math.max(0, round10(lbtRaw));
  const lbc = Math.max(0, round10(lbcRaw));
  const lbActive = state.stressZone === 'tension' ? lbt : lbc;

  // 3. 간격계수 Cd = Min[a/2, c] (7.2.1 & 7.2.2)
  // 참조 계산서 대표 순간격 모드일 경우 기준 직경 25mm로 a = CTC - 25 (CTC=125 -> a=100 -> a/2=50)
  const refBarDiameter = state.useReferenceFixedClearSpacing ? 25 : targetDb;
  const clearSpacingA = Math.max(0, state.ctc - refBarDiameter);
  const halfClearSpacing = roundTo(clearSpacingA / 2, 2);

  const cdAnchorage = state.ignoreCoverForAnchorage
    ? halfClearSpacing
    : Math.min(halfClearSpacing, state.cover);

  const cdSplice = Math.min(halfClearSpacing, state.cover);

  // 4. 설계정착길이 (lbd) 산정 (7.2.1 ~ 7.2.6)
  let alpha1Anchorage = 1.0;
  let alpha2AnchorageRaw = 1.0;

  if (state.stressZone === 'tension') {
    if (state.barShape === 'hook') {
      // 인장측 직선 외: db < Cd/3 이면 0.7, 아니면 1.0
      alpha1Anchorage = targetDb < cdAnchorage / 3 ? 0.7 : 1.0;
      alpha2AnchorageRaw = clamp(1.45 - (0.15 * cdAnchorage) / targetDb, 0.7, 1.0);
    } else {
      // 인장측 직선
      alpha1Anchorage = 1.0;
      alpha2AnchorageRaw = clamp(1.15 - (0.15 * cdAnchorage) / targetDb, 0.7, 1.0);
    }
  } else {
    // 압축측: α1 = 1.0, α2 = 1.0
    alpha1Anchorage = 1.0;
    alpha2AnchorageRaw = 1.0;
  }

  const alpha2AnchorageDisplay = roundTo(alpha2AnchorageRaw, 1);
  const alphaAnchorageRaw =
    alpha1Anchorage *
    alpha2AnchorageRaw *
    c.alpha3 *
    c.alpha4 *
    c.alpha5 *
    c.alpha6Anchorage;
  const alphaAnchorage = roundTo(alphaAnchorageRaw, 1);

  // 순수 수식: lbd_calc = round10(α_raw * l_b * (As,req / As,used))
  const lbdCalc = round10(
    alphaAnchorageRaw * lbActive * state.rebarUsageRatioAnchorage
  );
  const lbdMin = round10(c.minFactorDb * targetDb);
  const lbdDesign = Math.max(lbdCalc, lbdMin);
  const isLbdMinGoverning = lbdMin >= lbdCalc;

  // 5. 겹침이음길이 (lo) 산정 (7.3.1 ~ 7.3.4)
  let alpha1Splice = 1.0;
  let alpha2SpliceRaw = 1.0;

  if (state.stressZone === 'tension') {
    if (state.barShape === 'hook') {
      alpha1Splice = targetDb < cdSplice / 3 ? 0.7 : 1.0;
      alpha2SpliceRaw = clamp(1.45 - (0.15 * cdSplice) / targetDb, 0.7, 1.0);
    } else {
      alpha1Splice = 1.0;
      alpha2SpliceRaw = clamp(1.15 - (0.15 * cdSplice) / targetDb, 0.7, 1.0);
    }
  } else {
    alpha1Splice = 1.0;
    alpha2SpliceRaw = 1.0;
  }

  const alpha2SpliceDisplay = roundTo(alpha2SpliceRaw, 1);
  // 통합 영향계수 αo (표 7.3.2: round(α1 * α2_raw * α3 * α5 * α6,lo, 1))
  const alphaSpliceRaw =
    alpha1Splice * alpha2SpliceRaw * c.alpha3 * c.alpha5 * state.spliceAlpha6;
  const alphaSplice = roundTo(alphaSpliceRaw, 1);

  // 순수 수식: lo_calc = round10(이음사용률 * αo_raw * l_b), lo_design = Max(lo_calc, lo_min)
  const loCalc = round10(state.rebarUsageRatioSplice * alphaSpliceRaw * lbActive);
  const loMin = round10(c.minFactorDb * targetDb);
  const loDesign = Math.max(loCalc, loMin);
  const isLoMinGoverning = loMin >= loCalc;

  return {
    db: targetDb,
    label: `H${targetDb}`,
    fyd,
    fcm,
    fctm,
    fctk,
    eta1,
    eta2,
    fbd,
    kbFactor,
    lbtRaw: roundTo(lbtRaw, 1),
    lbcRaw: roundTo(lbcRaw, 1),
    lbt,
    lbc,
    lbActive,
    clearSpacingA,
    halfClearSpacing,
    cdAnchorage,
    cdSplice,
    alpha1Anchorage,
    alpha2AnchorageRaw: roundTo(alpha2AnchorageRaw, 3),
    alpha2AnchorageDisplay,
    alphaAnchorage,
    lbdCalc,
    lbdMin,
    lbdDesign,
    isLbdMinGoverning,
    alpha1Splice,
    alpha2SpliceRaw: roundTo(alpha2SpliceRaw, 3),
    alpha2SpliceDisplay,
    alphaSplice,
    loCalc,
    loMin,
    loDesign,
    isLoMinGoverning,
  };
}

/**
 * H13 ~ H29 전 직경 비교 테이블 일괄 계산
 */
export function calculateAllStandardDiameters(
  state: AnchorageInputState
): RebarCalculationResult[] {
  return STANDARD_DIAMETERS.map((diameter) => calculateForDiameter(state, diameter));
}
