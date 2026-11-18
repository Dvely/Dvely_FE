import type { CloudProvider, ComputeTier, DeploymentArchitecture } from '@/types/common.enum';

/*
  컴퓨트 등급이 실제로 어떤 서버로 뜨는지(#187).

  서버(Dvely/Dvely_springboot#597)는 서버 생성 요청에 instanceType 이 없으면 프로젝트 인프라
  설정의 **적용된** 등급을 EC2 유형으로 바꿔 쓴다. 설정이 없으면 t3.micro 다. 그 표는 서버의
  `project/domain/value/AwsComputeTierTable.java` 에 있고, 비용 추정의 AWS SERVER 행도 같은
  표를 읽는다.

  #597 은 BE develop 에 머지됐고(PR #700) 이 글을 쓸 때(2026-11-18) 운영 배포 트리거인 BE
  main 에는 아직 없다. 그 전의 서버는 instanceType 이 없으면 등급과 상관없이 t3.micro 로 띄운다.
  서비스를 다시 열기 전에 BE main 에 들어갔는지 확인한다.

  아래 표는 그 표를 **보여 주기 위한** 사본이다. 실제 사양은 서버가 정한다 — 화면은 기본값일 때
  instanceType 을 보내지 않으므로, 이 사본이 낡으면 문구만 틀리고 뜨는 서버는 틀리지 않는다.
  서버 표가 바뀌면 여기도 같이 고친다.
*/
const TIER_INSTANCE_TYPE: Record<ComputeTier, string> = {
  MICRO: 't3.micro',
  SMALL: 't3.small',
  MEDIUM: 't3.medium',
  LARGE: 't3.large',
};

/** 인프라 설정이 없을 때 서버가 띄우는 유형. 가장 작은 등급과 같다 */
const FALLBACK_INSTANCE_TYPE = TIER_INSTANCE_TYPE.MICRO;

/**
 * 서버 생성 화면의 유형 선택지에서 "인프라 설정을 따른다" 를 뜻하는 값.
 *
 * 서버 계약에 없는 값이다 — 이걸 고르면 instanceType 을 **보내지 않는다.** 그래야 서버가 누른
 * 순간의 적용된 설정으로 정하고, 승인 카드에도 "인프라 설정 LARGE" 처럼 진짜 출처가 적힌다.
 */
const SERVER_SIZE_FOLLOW_SETTING = 'FOLLOW_SETTING';

/** 직접 고를 수 있는 유형. 등급 표의 네 크기와 같다 */
const SERVER_INSTANCE_TYPES = Object.values(TIER_INSTANCE_TYPE);

function instanceTypeForTier(tier: ComputeTier): string {
  return TIER_INSTANCE_TYPE[tier];
}

type ServerSizing = {
  /** 이 요청으로 뜰 유형. 설정을 아직 못 읽었고 설정을 따르면 null(모르는 것을 지어내지 않는다) */
  instanceType: string | null;
  /** 설정을 따를 때 뜨는 유형. 설정을 아직 못 읽었으면 null */
  settingInstanceType: string | null;
  /** 설정을 따를 때의 출처. 서버 승인 카드의 출처 문구와 같은 말을 쓴다 */
  sourceLabel: string;
  /** 직접 고른 유형이 설정을 따를 때와 다른지 */
  differsFromSetting: boolean;
  /** 보낼 instanceType. 설정을 따르면 undefined — 서버가 정한다 */
  requestInstanceType: string | undefined;
};

/**
 * 서버 생성 화면의 유형 선택을 풀어 쓴다.
 *
 * @param appliedTier 적용된 인프라 설정의 등급. 설정이 없으면 null, 아직 못 읽었으면 undefined.
 *   승인 대기 중인 변경(pendingChange)은 넘기지 않는다 — 서버가 그 값을 쓰지 않는다.
 * @param selection 선택지 값. SERVER_SIZE_FOLLOW_SETTING 이거나 EC2 유형.
 */
function resolveServerSizing({
  appliedTier,
  selection,
}: {
  appliedTier: ComputeTier | null | undefined;
  selection: string;
}): ServerSizing {
  const settingInstanceType =
    appliedTier === undefined
      ? null
      : appliedTier === null
        ? FALLBACK_INSTANCE_TYPE
        : instanceTypeForTier(appliedTier);
  const sourceLabel =
    appliedTier === undefined
      ? '인프라 설정'
      : appliedTier === null
        ? '기본값'
        : `인프라 설정 ${appliedTier}`;

  if (selection === SERVER_SIZE_FOLLOW_SETTING) {
    return {
      instanceType: settingInstanceType,
      settingInstanceType,
      sourceLabel,
      differsFromSetting: false,
      requestInstanceType: undefined,
    };
  }

  return {
    instanceType: selection,
    settingInstanceType,
    sourceLabel,
    differsFromSetting: settingInstanceType !== null && selection !== settingInstanceType,
    requestInstanceType: selection,
  };
}

/**
 * 승인을 기다리는 등급 변경이 있을 때 한 줄.
 *
 * 서버는 대기 중인 변경을 보지 않고 적용된 값만 쓴다. 등급을 바꿔 저장한 직후 서버를 만들면
 * 바꾸기 전 등급으로 뜨는데, 화면이 말하지 않으면 사용자는 바꾼 등급으로 떴다고 여긴다.
 */
function describePendingTier({
  appliedTier,
  pendingTier,
}: {
  appliedTier: ComputeTier | null;
  pendingTier: ComputeTier | null;
}): string | null {
  if (!pendingTier || pendingTier === appliedTier) return null;

  const now = appliedTier
    ? `지금 적용된 ${appliedTier} 등급의 ${instanceTypeForTier(appliedTier)}`
    : `기본값인 ${FALLBACK_INSTANCE_TYPE}`;
  return `등급을 바꾸는 설정(${pendingTier} · ${instanceTypeForTier(pendingTier)})이 승인을 기다리고 있습니다. 승인 전에 만들면 ${now} 인스턴스로 뜹니다.`;
}

/**
 * 비용 추정이 무엇을 기준으로 한 값인지.
 *
 * 추정은 적용된 구성(아키텍처 · 등급)으로 계산된다. AWS 서버형이면 컴퓨트 금액이 서버 생성과
 * 같은 표에서 오지만, 서버형이 아니면 추정은 아키텍처별 표를 쓰는 반면 서버 생성은 아키텍처와
 * 상관없이 등급대로 EC2 를 띄운다 — 둘이 갈린다는 것을 말해야 한다.
 */
function describeEstimateBasis({
  provider,
  deploymentArchitecture,
  computeTier,
}: {
  provider: CloudProvider | null;
  deploymentArchitecture: DeploymentArchitecture | null;
  computeTier: ComputeTier | null;
}): string | null {
  if (!deploymentArchitecture || !computeTier) return null;

  const basis = `적용된 구성(${deploymentArchitecture} · ${computeTier}) 기준 추정입니다.`;
  if (provider !== 'AWS') return basis;

  const instanceType = instanceTypeForTier(computeTier);
  if (deploymentArchitecture === 'SERVER') {
    return `${basis} 컴퓨트 금액은 새 백엔드 서버가 뜨는 ${instanceType} 기준입니다.`;
  }
  return `${basis} 백엔드 서버(EC2)는 아키텍처와 상관없이 등급대로 ${instanceType} 인스턴스로 뜨는데, 이 추정의 컴퓨트 금액은 ${deploymentArchitecture} 기준이라 그 서버의 금액과 다릅니다.`;
}

export {
  FALLBACK_INSTANCE_TYPE,
  SERVER_INSTANCE_TYPES,
  SERVER_SIZE_FOLLOW_SETTING,
  describeEstimateBasis,
  describePendingTier,
  instanceTypeForTier,
  resolveServerSizing,
  type ServerSizing,
};
