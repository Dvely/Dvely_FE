// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ComputeTier } from '@/types/common.enum';
import type { GetProjectInfrastructureConfigurationResType } from '@/types/projectSettings.type';

/*
  서버 생성 화면(#187·#161).

  #187: 서버는 instanceType 이 없으면 적용된 인프라 설정의 등급으로 띄운다. 화면은 그 값을
  기본으로 보여 주고, 기본값이면 instanceType 을 보내지 않는다. 다른 유형을 고르면 설정과
  다르게 만든다고 알린다.
  #161: 배포 방식(NATIVE/DOCKER)과 번들 DB 를 고를 수 있고, 번들 DB 는 DOCKER 일 때만 실린다.

  API 는 고정 응답으로 바꾼다. 실제 서버 생성(과금)은 일어나지 않는다.
*/

const postProjectServer = vi.fn();
let configuration: GetProjectInfrastructureConfigurationResType;

vi.mock('@/api/servers', () => ({
  postProjectServer: (...a: unknown[]) => postProjectServer(...a),
  postServerTerminate: vi.fn(),
  useProjectServerListQuery: () => ({ data: [], isLoading: false }),
}));

vi.mock('@/api/projects', () => ({
  getProjectInfrastructureSettings: async () => ({
    projectId: 7,
    cloudConnectionId: 1,
    provider: 'AWS',
    displayName: '내 AWS',
    region: 'ap-northeast-2',
    status: 'CONNECTED',
    lastCheckedAt: null,
    updatedAt: null,
  }),
  getProjectInfrastructureConfiguration: async () => configuration,
}));

vi.mock('@/api/domains', () => ({
  useProjectDomainListQuery: () => ({ data: [] }),
}));

vi.mock('@tanstack/react-router', () => ({
  Link: ({ children }: { children: ReactNode }) => <a href="/onboarding/cloud">{children}</a>,
}));

vi.mock('@/hooks/useLeaveForSetup', () => ({
  useCurrentPath: () => '/project/demo/infra',
}));

const { default: ProjectServerSection } =
  await import('@/components/layout/project/ProjectServerSection');

function settings(computeTier: ComputeTier) {
  return {
    deploymentArchitecture: 'SERVER' as const,
    computeTier,
    storageType: 'NONE' as const,
    networkAccess: 'PUBLIC' as const,
    updatedAt: null,
  };
}

function withConfiguration(
  applied: ComputeTier | null,
  pending: ComputeTier | null = null,
): GetProjectInfrastructureConfigurationResType {
  return {
    projectId: 7,
    configurable: true,
    settings: applied ? settings(applied) : null,
    pendingChange: pending
      ? {
          changeId: 3,
          approvalId: 9,
          action: applied ? 'UPDATED' : 'CREATED',
          ...settings(pending),
          createdAt: '2026-11-18T10:00:00',
        }
      : null,
  };
}

function renderSection() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <ProjectServerSection projectId={7} />
    </QueryClientProvider>,
  );
}

/** 유형 선택칸. 라벨이 바뀌어도 찾도록 선택지로 찾는다 */
function instanceTypeSelect(): HTMLSelectElement {
  const select = screen
    .getAllByRole('combobox')
    .find((el) => [...(el as HTMLSelectElement).options].some((o) => o.value === 't3.small'));
  if (!select) throw new Error('인스턴스 유형 선택칸을 찾지 못했습니다');
  return select as HTMLSelectElement;
}

function selectWithOption(value: string): HTMLSelectElement {
  const select = screen
    .getAllByRole('combobox')
    .find((el) => [...(el as HTMLSelectElement).options].some((o) => o.value === value));
  if (!select) throw new Error(`${value} 를 고를 수 있는 칸이 없습니다`);
  return select as HTMLSelectElement;
}

async function waitForSettingsLoaded() {
  // 연결과 인프라 설정을 읽은 뒤에야 만들기 버튼이 열린다
  await waitFor(() =>
    expect(
      (screen.getByRole('button', { name: '백엔드 서버 만들기' }) as HTMLButtonElement).disabled,
    ).toBe(false),
  );
}

async function submitAndGetPayload(): Promise<Record<string, unknown>> {
  fireEvent.click(screen.getByRole('button', { name: '백엔드 서버 만들기' }));
  await waitFor(() => expect(postProjectServer).toHaveBeenCalledTimes(1));
  return postProjectServer.mock.calls[0][1] as Record<string, unknown>;
}

beforeEach(() => {
  configuration = withConfiguration('LARGE');
  postProjectServer.mockResolvedValue({ requiresApproval: true, serverId: 1, approvalIds: [5] });
});

afterEach(() => {
  cleanup();
  postProjectServer.mockReset();
});

describe('ProjectServerSection — 등급과 같은 값을 말한다 (#187)', () => {
  it('기본값은 적용된 등급이 정하는 유형이고, 그 출처를 함께 보여 준다', async () => {
    renderSection();
    await waitForSettingsLoaded();

    await waitFor(() =>
      expect(instanceTypeSelect().selectedOptions[0].textContent).toContain('t3.large'),
    );
    expect(instanceTypeSelect().selectedOptions[0].textContent).toContain('인프라 설정 LARGE');
  });

  it('기본값 그대로 만들면 instanceType 을 보내지 않는다 — 서버가 적용된 설정으로 정한다', async () => {
    renderSection();
    await waitForSettingsLoaded();

    const payload = await submitAndGetPayload();

    expect(payload).not.toHaveProperty('instanceType');
  });

  it('LARGE 등급과 같은 크기(t3.large)를 직접 고를 수도 있다', async () => {
    renderSection();
    await waitForSettingsLoaded();

    expect([...instanceTypeSelect().options].map((o) => o.value)).toContain('t3.large');
  });

  it('다른 유형을 고르면 설정과 다르게 만든다고 알리고, 그 유형을 보낸다', async () => {
    renderSection();
    await waitForSettingsLoaded();

    fireEvent.change(instanceTypeSelect(), { target: { value: 't3.small' } });

    expect(screen.getByText(/설정과 다르게/)).toBeTruthy();
    const payload = await submitAndGetPayload();
    expect(payload.instanceType).toBe('t3.small');
  });

  it('인프라 설정이 없으면 기본값 t3.micro 로 뜬다고 말한다', async () => {
    configuration = withConfiguration(null);
    renderSection();
    await waitForSettingsLoaded();

    await waitFor(() =>
      expect(instanceTypeSelect().selectedOptions[0].textContent).toContain('t3.micro'),
    );
    expect(instanceTypeSelect().selectedOptions[0].textContent).toContain('기본값');
  });

  it('승인을 기다리는 등급 변경은 아직 반영되지 않는다고 알린다', async () => {
    configuration = withConfiguration('SMALL', 'LARGE');
    renderSection();
    await waitForSettingsLoaded();

    const notice = await screen.findByText(/승인을 기다리고 있습니다/);
    expect(notice.textContent).toContain('t3.large');
    expect(notice.textContent).toContain('t3.small');
  });
});

describe('ProjectServerSection — 배포 방식과 번들 DB (#161)', () => {
  it('Docker 로 고르고 번들 DB 를 고르면 둘 다 요청에 실린다', async () => {
    renderSection();
    await waitForSettingsLoaded();

    fireEvent.change(selectWithOption('DOCKER'), { target: { value: 'DOCKER' } });
    fireEvent.change(selectWithOption('MYSQL'), { target: { value: 'MYSQL' } });

    const payload = await submitAndGetPayload();
    expect(payload.deployMode).toBe('DOCKER');
    expect(payload.bundledDbEngine).toBe('MYSQL');
  });

  it('jar 실행(NATIVE)이면 번들 DB 를 고를 수 없고, 골라 둔 엔진도 싣지 않는다', async () => {
    renderSection();
    await waitForSettingsLoaded();

    fireEvent.change(selectWithOption('DOCKER'), { target: { value: 'DOCKER' } });
    fireEvent.change(selectWithOption('MYSQL'), { target: { value: 'MYSQL' } });
    fireEvent.change(selectWithOption('DOCKER'), { target: { value: 'NATIVE' } });

    expect(selectWithOption('MYSQL').disabled).toBe(true);
    const payload = await submitAndGetPayload();
    expect(payload.deployMode).toBe('NATIVE');
    expect(payload).not.toHaveProperty('bundledDbEngine');
  });

  it('번들 DB 는 같은 EC2 안이고, DB 섹션의 DB 전용 EC2 와 다르다고 적는다', async () => {
    renderSection();
    await waitForSettingsLoaded();

    fireEvent.change(selectWithOption('DOCKER'), { target: { value: 'DOCKER' } });
    fireEvent.change(selectWithOption('MYSQL'), { target: { value: 'MYSQL' } });

    // 선택지 이름("MySQL (같은 EC2 안)")이 아니라 설명 문단을 본다
    expect(screen.getByText(/인스턴스는 하나/)).toBeTruthy();
    expect(screen.getAllByText(/DB 전용 EC2/).length).toBeGreaterThan(0);
  });

  /*
    t3.micro 는 1GB 라 앱과 DB 를 함께 올리면 빠듯하다. 이 경고는 **실제로 뜰 유형**을 봐야
    한다 — 등급이 LARGE 인데 경고가 뜨거나, MICRO 인데 안 뜨면 틀린 안내다.
  */
  it('앱과 DB 를 함께 올릴 때 메모리 경고는 실제로 뜰 유형이 t3.micro 일 때만 낸다', async () => {
    configuration = withConfiguration('MICRO');
    renderSection();
    await waitForSettingsLoaded();
    fireEvent.change(selectWithOption('DOCKER'), { target: { value: 'DOCKER' } });
    fireEvent.change(selectWithOption('MYSQL'), { target: { value: 'MYSQL' } });
    await waitFor(() => expect(screen.getByText(/메모리가 1GB/)).toBeTruthy());

    cleanup();
    configuration = withConfiguration('LARGE');
    renderSection();
    await waitForSettingsLoaded();
    fireEvent.change(selectWithOption('DOCKER'), { target: { value: 'DOCKER' } });
    fireEvent.change(selectWithOption('MYSQL'), { target: { value: 'MYSQL' } });
    await waitFor(() =>
      expect(instanceTypeSelect().selectedOptions[0].textContent).toContain('t3.large'),
    );
    expect(screen.queryByText(/메모리가 1GB/)).toBeNull();
  });
});
