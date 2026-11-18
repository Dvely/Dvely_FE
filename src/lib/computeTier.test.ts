import { describe, expect, it } from 'vitest';
import {
  SERVER_SIZE_FOLLOW_SETTING,
  describeEstimateBasis,
  describePendingTier,
  instanceTypeForTier,
  resolveServerSizing,
} from '@/lib/computeTier';

/*
  #187 — 인프라 설정의 컴퓨트 등급과 서버 생성 화면이 같은 값을 말하게 한다.

  서버(Dvely/Dvely_springboot#597)는 서버 생성 요청에 instanceType 이 없으면 **적용된**
  인프라 설정의 등급을 유형으로 바꿔 쓴다. 설정이 없으면 t3.micro 다. 화면은 그 결정을
  미리 보여 주기만 하고, 기본값일 때는 instanceType 을 보내지 않아 서버가 정하게 한다.
*/

describe('instanceTypeForTier', () => {
  it('서버가 쓰는 표와 같다 — MICRO·SMALL·MEDIUM·LARGE 가 t3 의 네 크기로 뜬다', () => {
    expect(instanceTypeForTier('MICRO')).toBe('t3.micro');
    expect(instanceTypeForTier('SMALL')).toBe('t3.small');
    expect(instanceTypeForTier('MEDIUM')).toBe('t3.medium');
    expect(instanceTypeForTier('LARGE')).toBe('t3.large');
  });
});

describe('resolveServerSizing', () => {
  it('설정을 따르면 적용된 등급의 유형으로 뜨고, instanceType 은 보내지 않는다', () => {
    const sizing = resolveServerSizing({
      appliedTier: 'LARGE',
      selection: SERVER_SIZE_FOLLOW_SETTING,
    });

    expect(sizing.instanceType).toBe('t3.large');
    expect(sizing.sourceLabel).toBe('인프라 설정 LARGE');
    expect(sizing.differsFromSetting).toBe(false);
    expect(sizing.requestInstanceType).toBeUndefined();
  });

  it('인프라 설정이 없으면 서버 기본값 t3.micro 로 뜬다', () => {
    const sizing = resolveServerSizing({
      appliedTier: null,
      selection: SERVER_SIZE_FOLLOW_SETTING,
    });

    expect(sizing.instanceType).toBe('t3.micro');
    expect(sizing.sourceLabel).toBe('기본값');
    expect(sizing.requestInstanceType).toBeUndefined();
  });

  it('설정을 아직 못 읽었으면 유형을 지어내지 않는다 — 보내지 않으니 서버가 정한다', () => {
    const sizing = resolveServerSizing({
      appliedTier: undefined,
      selection: SERVER_SIZE_FOLLOW_SETTING,
    });

    expect(sizing.instanceType).toBeNull();
    expect(sizing.requestInstanceType).toBeUndefined();
  });

  it('다른 유형을 고르면 그 값을 보내고, 설정과 다르다고 표시한다', () => {
    const sizing = resolveServerSizing({ appliedTier: 'LARGE', selection: 't3.small' });

    expect(sizing.instanceType).toBe('t3.small');
    expect(sizing.requestInstanceType).toBe('t3.small');
    expect(sizing.differsFromSetting).toBe(true);
    expect(sizing.settingInstanceType).toBe('t3.large');
  });

  it('설정과 같은 유형을 직접 골랐으면 보내되 다르다고 하지 않는다', () => {
    const sizing = resolveServerSizing({ appliedTier: 'SMALL', selection: 't3.small' });

    expect(sizing.requestInstanceType).toBe('t3.small');
    expect(sizing.differsFromSetting).toBe(false);
  });

  it('설정이 없을 때 t3.micro 가 아닌 것을 고르면 기본값과 다르다고 표시한다', () => {
    const sizing = resolveServerSizing({ appliedTier: null, selection: 't3.medium' });

    expect(sizing.differsFromSetting).toBe(true);
    expect(sizing.settingInstanceType).toBe('t3.micro');
  });
});

describe('describePendingTier', () => {
  /*
    서버는 승인 대기 중인 설정 변경을 보지 않는다. 등급을 바꿔 저장만 하고 서버를 만들면
    바꾸기 전 등급으로 뜬다 — 사용자가 가장 오해하기 쉬운 순간이라 따로 알린다.
  */
  it('대기 중인 등급이 적용된 등급과 다르면, 승인 전에는 적용된 쪽으로 뜬다고 말한다', () => {
    const notice = describePendingTier({ appliedTier: 'SMALL', pendingTier: 'LARGE' });

    expect(notice).toContain('LARGE');
    expect(notice).toContain('t3.large');
    expect(notice).toContain('SMALL');
    expect(notice).toContain('t3.small');
  });

  it('처음 설정이 승인을 기다리는 중이면 기본값 t3.micro 로 뜬다고 말한다', () => {
    const notice = describePendingTier({ appliedTier: null, pendingTier: 'MEDIUM' });

    expect(notice).toContain('t3.medium');
    expect(notice).toContain('t3.micro');
  });

  it('대기 중인 변경이 없거나 등급이 같으면 말하지 않는다', () => {
    expect(describePendingTier({ appliedTier: 'SMALL', pendingTier: null })).toBeNull();
    expect(describePendingTier({ appliedTier: 'SMALL', pendingTier: 'SMALL' })).toBeNull();
  });
});

describe('describeEstimateBasis', () => {
  it('AWS 서버형이면 추정의 컴퓨트 금액이 새 서버와 같은 유형 기준이라고 말한다', () => {
    const note = describeEstimateBasis({
      provider: 'AWS',
      deploymentArchitecture: 'SERVER',
      computeTier: 'LARGE',
    });

    expect(note).toContain('SERVER · LARGE');
    expect(note).toContain('t3.large');
  });

  /*
    서버 생성은 아키텍처와 상관없이 등급대로 EC2 를 띄운다. 그런데 추정은 아키텍처별 표를
    쓰므로, SERVERLESS 로 두고 서버를 만들면 추정과 실제 청구가 갈린다.
  */
  it('서버형이 아니면 추정이 실제로 뜨는 EC2 금액과 다르다고 말한다', () => {
    const note = describeEstimateBasis({
      provider: 'AWS',
      deploymentArchitecture: 'SERVERLESS',
      computeTier: 'LARGE',
    });

    expect(note).toContain('SERVERLESS · LARGE');
    expect(note).toContain('t3.large');
    expect(note).toContain('다릅니다');
  });

  it('AWS 가 아니면 EC2 유형을 말하지 않는다 — 서버 생성은 AWS 에서만 된다', () => {
    const note = describeEstimateBasis({
      provider: 'GCP',
      deploymentArchitecture: 'SERVER',
      computeTier: 'LARGE',
    });

    expect(note).toContain('SERVER · LARGE');
    expect(note).not.toContain('t3.');
  });

  it('적용된 구성이 없으면 말할 기준이 없다', () => {
    expect(
      describeEstimateBasis({ provider: 'AWS', deploymentArchitecture: null, computeTier: null }),
    ).toBeNull();
  });
});
