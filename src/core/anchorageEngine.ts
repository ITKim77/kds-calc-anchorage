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

/** 소수점 n자리 반올림 (표시용) */
export function roundTo(value: number, decimals: number): number {
  const factor = Math.pow(10, decimals);
  return Math.round((value + 1e-12) * factor) / factor;
}

/** 10mm 단위 반올림 (최종 설계정착길이 및 설계겹이음길이 산정 시에만 적용) */
export function round10(value: number): number {
  return Math.round((value + 1e-9) / 10) * 10;
}

/** 범위 제한 (Clamp) */
export function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

/**
 * KDS 24 14 21 (3.1.2.1) 콘크리트 기준인장강도 fctk 산정
 * fck = 35 MPa 일 때 fcm = 39, fctm = 3.450, fctk = 2.415 MPa
 */
export function computeConcreteTensileStrength(fck: number): {
  fcm: number;
  fctm: number;
  fctk: number;
  fctkRaw: number;
} {
  let deltaF = 4;
  if (fck > 40 && fck < 60) {
    deltaF = 4 + ((fck - 40) / 20) * 2;
  } else if (fck >= 60) {
    deltaF = 6;
  }
  const fcm = fck + deltaF;
  // KDS 24 14 21 식 (3.1-6): fctm = 0.30 * fcm^(2/3)
  const fctmRaw = 0.3 * Math.pow(fcm, 2 / 3);
  const fctkRaw = 0.7 * fctmRaw;
  return {
    fcm: roundTo(fcm, 2),
    fctm: roundTo(fctmRaw, 3),
    fctk: roundTo(fctkRaw, 3),
    fctkRaw,
  };
}

/**
 * 단일 철근 직경(db)에 대한 정착 및 겹침이음길이 정밀 산정
 * 원칙: 모든 중간값(fbd, lb, Cd, α1, α2, α, αo, l_calc, l_min)은 반올림 없이 원시값 그대로 연산하며,
 *       오직 최종 단계의 설계정착길이(l_bd)와 설계겹이음길이(l_o)만 10mm 단위 반올림 처리한다.
 */
export function calculateForDiameter(
  state: AnchorageInputState,
  targetDb: RebarDiameter = state.db
): RebarCalculationResult {
  const c = SYSTEM_CONSTANTS;

  // 1. 재료 및 부착강도 (원시값 유지)
  const fydRaw = state.fy * c.phiS;
  const { fcm, fctm, fctk, fctkRaw } = computeConcreteTensileStrength(state.fck);
  const eta1 = state.bondCondition === 'good' ? 1.0 : 0.7;
  const eta2Raw = targetDb <= 32 ? 1.0 : (132 - targetDb) / 100;

  // 설계부착강도 fbd = 2.25 * fctk * phi_c * eta1 * eta2 (원시값 유지)
  const fbdRaw = c.bondMultiplier * fctkRaw * c.phiC * eta1 * eta2Raw;

  // 기본정착길이 계수 Kb = fyd / (4 * 2.25 * fctk * phi_c * eta2) (원시값 유지)
  const kbRaw = fydRaw / (4 * c.bondMultiplier * fctkRaw * c.phiC * eta2Raw);

  // 2. 기본정착길이 lb,t 및 lb,c (원시값 유지 — 중간 10mm 반올림 금지)
  const lbtRawExact = (targetDb * fydRaw) / (4 * fbdRaw);
  const lbcRawExact = Math.max(0, lbtRawExact - c.endBearingFactor * targetDb);
  const lbActiveRawExact = state.stressZone === 'tension' ? lbtRawExact : lbcRawExact;

  // 3. 간격계수 Cd = Min[a/2, c] (원시값 유지)
  const refBarDiameter = state.useReferenceFixedClearSpacing ? 25 : targetDb;
  const clearSpacingA = Math.max(0, state.ctc - refBarDiameter);
  const halfClearSpacingRaw = clearSpacingA / 2;

  const cdAnchorageRaw = state.ignoreCoverForAnchorage
    ? halfClearSpacingRaw
    : Math.min(halfClearSpacingRaw, state.cover);

  const cdSpliceRaw = Math.min(halfClearSpacingRaw, state.cover);

  // 4. 정착 철근영향계수(α) 및 설계정착길이(lbd) 산정 (원시값 그대로 곱셈)
  let alpha1Anchorage = 1.0;
  let alpha2AnchorageRawExact = 1.0;

  if (state.stressZone === 'tension') {
    if (state.barShape === 'hook') {
      alpha1Anchorage = targetDb < cdAnchorageRaw / 3 ? 0.7 : 1.0;
      alpha2AnchorageRawExact = clamp(
        1.45 - (0.15 * cdAnchorageRaw) / targetDb,
        0.7,
        1.0
      );
    } else {
      alpha1Anchorage = 1.0;
      alpha2AnchorageRawExact = clamp(
        1.15 - (0.15 * cdAnchorageRaw) / targetDb,
        0.7,
        1.0
      );
    }
  } else {
    alpha1Anchorage = 1.0;
    alpha2AnchorageRawExact = 1.0;
  }

  const alphaAnchorageRawExact =
    alpha1Anchorage *
    alpha2AnchorageRawExact *
    c.alpha3 *
    c.alpha4 *
    c.alpha5 *
    c.alpha6Anchorage;

  const lbdCalcRawExact =
    alphaAnchorageRawExact * lbActiveRawExact * state.rebarUsageRatioAnchorage;
  const lbdMinRawExact = c.minFactorDb * targetDb;
  const isLbdMinGoverning = lbdMinRawExact >= lbdCalcRawExact;
  // 최종 단계에서만 10mm 단위 반올림
  const lbdDesign = round10(Math.max(lbdCalcRawExact, lbdMinRawExact));

  // 5. 겹침이음 철근영향계수(αo) 및 설계겹이음길이(lo) 산정 (원시값 그대로 곱셈)
  let alpha1Splice = 1.0;
  let alpha2SpliceRawExact = 1.0;

  if (state.stressZone === 'tension') {
    if (state.barShape === 'hook') {
      alpha1Splice = targetDb < cdSpliceRaw / 3 ? 0.7 : 1.0;
      alpha2SpliceRawExact = clamp(
        1.45 - (0.15 * cdSpliceRaw) / targetDb,
        0.7,
        1.0
      );
    } else {
      alpha1Splice = 1.0;
      alpha2SpliceRawExact = clamp(
        1.15 - (0.15 * cdSpliceRaw) / targetDb,
        0.7,
        1.0
      );
    }
  } else {
    alpha1Splice = 1.0;
    alpha2SpliceRawExact = 1.0;
  }

  const alphaSpliceRawExact =
    alpha1Splice *
    alpha2SpliceRawExact *
    c.alpha3 *
    c.alpha5 *
    state.spliceAlpha6;

  const loCalcRawExact =
    alphaSpliceRawExact * lbActiveRawExact * state.rebarUsageRatioSplice;
  const loMinRawExact = c.minFactorDb * targetDb;
  const isLoMinGoverning = loMinRawExact >= loCalcRawExact;
  // 최종 단계에서만 10mm 단위 반올림
  const loDesign = round10(Math.max(loCalcRawExact, loMinRawExact));

  return {
    db: targetDb,
    label: `H${targetDb}`,
    fyd: roundTo(fydRaw, 2),
    fcm,
    fctm,
    fctk,
    eta1,
    eta2: roundTo(eta2Raw, 3),
    fbd: roundTo(fbdRaw, 4),
    kbFactor: roundTo(kbRaw, 2),
    lbtRaw: roundTo(lbtRawExact, 1),
    lbcRaw: roundTo(lbcRawExact, 1),
    lbActiveRaw: roundTo(lbActiveRawExact, 1),
    lbt: round10(lbtRawExact),
    lbc: round10(lbcRawExact),
    lbActive: round10(lbActiveRawExact),
    clearSpacingA: roundTo(clearSpacingA, 1),
    halfClearSpacing: roundTo(halfClearSpacingRaw, 2),
    cdAnchorage: roundTo(cdAnchorageRaw, 2),
    cdSplice: roundTo(cdSpliceRaw, 2),
    alpha1Anchorage,
    alpha2AnchorageRaw: roundTo(alpha2AnchorageRawExact, 3),
    alpha2AnchorageDisplay: roundTo(alpha2AnchorageRawExact, 1),
    alphaAnchorageRaw: roundTo(alphaAnchorageRawExact, 3),
    alphaAnchorage: roundTo(alphaAnchorageRawExact, 1),
    lbdCalcRaw: roundTo(lbdCalcRawExact, 1),
    lbdCalc: round10(lbdCalcRawExact),
    lbdMinRaw: roundTo(lbdMinRawExact, 1),
    lbdMin: round10(lbdMinRawExact),
    lbdDesign,
    isLbdMinGoverning,
    alpha1Splice,
    alpha2SpliceRaw: roundTo(alpha2SpliceRawExact, 3),
    alpha2SpliceDisplay: roundTo(alpha2SpliceRawExact, 1),
    alphaSpliceRaw: roundTo(alphaSpliceRawExact, 3),
    alphaSplice: roundTo(alphaSpliceRawExact, 1),
    loCalcRaw: roundTo(loCalcRawExact, 1),
    loCalc: round10(loCalcRawExact),
    loMinRaw: roundTo(loMinRawExact, 1),
    loMin: round10(loMinRawExact),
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
