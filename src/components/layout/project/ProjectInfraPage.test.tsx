// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ComputeTier, DeploymentArchitecture } from '@/types/common.enum';
import type {
  GetProjectCostBudgetResType,
  GetProjectInfrastructureConfigurationResType,
} from '@/types/projectSettings.type';

/*
  인프라 탭의 "인프라 구성" 카드(#187).

  - 칸이 저장된 구성을 읽지 않고 늘 SMALL·SERVERLESS 로 시작했다. 그 상태로 다른 칸 하나만
    바꿔 저장하면 보이지 않던 등급까지 SMALL 로 덮어쓴다.
  - 등급을 골라도 실제로 어떤 서버가 뜨는지 말하지 않았다. 서버(Dvely/Dvely_springboot#597)는
    적용된 등급을 서버 생성의 기본 사양으로 쓴다.
  - 예상 비용이 무엇을 기준으로 한 값인지 알 수 없었다.

  다른 섹션(런타임·DB·서버)과 연결 시트는 이 카드와 무관해서 비운다.
*/

const putProjectInfrastructureConfiguration = vi.fn();
let configuration: GetProjectInfrastructureConfigurationResType;
let budget: GetProjectCostBudgetResType;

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
  getProjectChatSettings: async () => null,
  getProjectCostBudget: async () => budget,
  putProjectInfrastructureConfiguration: (...a: unknown[]) =>
    putProjectInfrastructureConfiguration(...a),
  putProjectInfrastructureSettings: vi.fn(),
  deleteProjectInfrastructureSettings: vi.fn(),
  patchProjectChatSettings: vi.fn(),
  putProjectCostBudget: vi.fn(),
  deleteProjectCostBudget: vi.fn(),
}));

vi.mock('@/api/cloudConnections', () => ({
  useCloudConnectionListQuery: () => ({ data: [], isLoading: false }),
}));

vi.mock('@/hooks/useLeaveForSetup', () => ({
  useCurrentPath: () => '/project/demo/infra',
}));

vi.mock('@tanstack/react-router', () => ({
  Link: ({ children }: { children: ReactNode }) => <a href="/onboarding/cloud">{children}</a>,
}));

vi.mock('@/components/layout/project/ProjectRuntimeSection', () => ({ default: () => null }));
vi.mock('@/components/layout/project/ProjectDatabaseSection', () => ({ default: () => null }));
vi.mock('@/components/layout/project/ProjectServerSection', () => ({ default: () => null }));
vi.mock('@/components/layout/project/CloudConnectSheet', () => ({ default: () => null }));

const { default: ProjectInfraPage } = await import('@/components/layout/project/ProjectInfraPage');

function values(computeTier: ComputeTier, deploymentArchitecture: DeploymentArchitecture) {
  return {
    deploymentArchitecture,
    computeTier,
    storageType: 'OBJECT_STORAGE' as const,
    networkAccess: 'PRIVATE' as const,
  };
}

function withConfiguration(
  applied: { tier: ComputeTier; arch?: DeploymentArchitecture } | null,
  pending: ComputeTier | null = null,
): GetProjectInfrastructureConfigurationResType {
  return {
    projectId: 7,
    configurable: true,
    settings: applied
      ? { ...values(applied.tier, applied.arch ?? 'SERVER'), updatedAt: null }
      : null,
    pendingChange: pending
      ? {
          changeId: 3,
          approvalId: 9,
          action: applied ? 'UPDATED' : 'CREATED',
          ...values(pending, applied?.arch ?? 'SERVER'),
          createdAt: '2026-11-18T10:00:00',
        }
      : null,
  };
}

function budgetFor(costAvailable: boolean): GetProjectCostBudgetResType {
  return {
    projectId: 7,
    costAvailable,
    provider: costAvailable ? 'AWS' : null,
    currency: 'USD',
    estimatedMonthlyCost: costAvailable ? 72 : null,
    resourceCosts: [],
    assumptions: [],
    priceTableVersion: '2026-10',
    budget: null,
    budgetStatus: 'NO_BUDGET',
    budgetUsagePercent: null,
  };
}

function renderPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <ProjectInfraPage projectId={7} />
    </QueryClientProvider>,
  );
}

function selectWithOption(value: string): HTMLSelectElement {
  const select = screen
    .getAllByRole('combobox')
    .find((el) => [...(el as HTMLSelectElement).options].some((o) => o.value === value));
  if (!select) throw new Error(`${value} 를 고를 수 있는 칸이 없습니다`);
  return select as HTMLSelectElement;
}

const tierSelect = () => selectWithOption('LARGE');

beforeEach(() => {
  configuration = withConfiguration({ tier: 'LARGE' });
  budget = budgetFor(false);
  putProjectInfrastructureConfiguration.mockResolvedValue(undefined);
});

afterEach(() => {
  cleanup();
  putProjectInfrastructureConfiguration.mockReset();
});

describe('ProjectInfraPage — 인프라 구성 (#187)', () => {
  it('칸을 저장된 구성으로 채운다', async () => {
    renderPage();

    await waitFor(() => expect(tierSelect().value).toBe('LARGE'));
    expect(selectWithOption('SERVERLESS').value).toBe('SERVER');
    expect(selectWithOption('OBJECT_STORAGE').value).toBe('OBJECT_STORAGE');
    expect(selectWithOption('PRIVATE').value).toBe('PRIVATE');
  });

  it('승인을 기다리는 변경이 있으면 그 값으로 채운다 — 마지막으로 고른 값이다', async () => {
    configuration = withConfiguration({ tier: 'SMALL' }, 'MEDIUM');
    renderPage();

    await waitFor(() => expect(tierSelect().value).toBe('MEDIUM'));
  });

  /*
    칸이 기본값(SMALL)으로 시작하던 때는, 네트워크 하나만 바꿔 저장해도 보이지 않는 등급이
    SMALL 로 덮였다. 서버 생성이 등급을 따르게 된 뒤로는 그 덮어쓰기가 다음 서버의 크기를
    조용히 바꾼다.
  */
  it('한 칸만 바꿔 저장해도 나머지는 저장된 값 그대로 보낸다', async () => {
    renderPage();
    await waitFor(() => expect(tierSelect().value).toBe('LARGE'));

    fireEvent.change(selectWithOption('PRIVATE'), { target: { value: 'PUBLIC' } });
    fireEvent.click(screen.getByRole('button', { name: '구성 저장' }));

    await waitFor(() => expect(putProjectInfrastructureConfiguration).toHaveBeenCalledTimes(1));
    expect(putProjectInfrastructureConfiguration.mock.calls[0][1]).toEqual({
      deploymentArchitecture: 'SERVER',
      computeTier: 'LARGE',
      storageType: 'OBJECT_STORAGE',
      networkAccess: 'PUBLIC',
    });
  });

  it('등급 선택지마다 실제로 뜨는 EC2 유형을 적는다', async () => {
    renderPage();
    await waitFor(() => expect(tierSelect().value).toBe('LARGE'));

    const labels = [...tierSelect().options].map((o) => o.textContent ?? '');
    expect(labels.find((l) => l.includes('MICRO'))).toContain('t3.micro');
    expect(labels.find((l) => l.includes('LARGE'))).toContain('t3.large');
  });

  it('지금 적용된 등급으로 새 백엔드 서버가 어떤 유형으로 뜨는지 말한다', async () => {
    renderPage();

    expect(await screen.findByText(/적용된 등급\(LARGE\)대로 t3\.large/)).toBeTruthy();
  });

  it('적용된 구성이 없으면 기본값 t3.micro 로 뜬다고 말한다', async () => {
    configuration = withConfiguration(null);
    renderPage();

    expect(await screen.findByText(/기본값인 t3\.micro/)).toBeTruthy();
  });

  it('등급 변경이 승인을 기다리면, 승인 전에는 적용된 등급으로 뜬다고 말한다', async () => {
    configuration = withConfiguration({ tier: 'SMALL' }, 'LARGE');
    renderPage();

    const notice = await screen.findByText(/승인을 기다리고 있습니다/);
    expect(notice.textContent).toContain('t3.large');
    expect(notice.textContent).toContain('t3.small');
  });

  it('다른 등급을 고르면 저장해 적용된 뒤부터 그 유형으로 뜬다고 말한다', async () => {
    renderPage();
    await waitFor(() => expect(tierSelect().value).toBe('LARGE'));

    fireEvent.change(tierSelect(), { target: { value: 'MEDIUM' } });

    const hint = screen.getByText(/고른 등급\(MEDIUM\)/);
    expect(hint.textContent).toContain('t3.medium');
    expect(hint.textContent).toContain('이미 떠 있는 서버');
  });

  it('예상 비용 옆에 무엇을 기준으로 한 추정인지 적는다', async () => {
    configuration = withConfiguration({ tier: 'LARGE', arch: 'SERVERLESS' });
    budget = budgetFor(true);
    renderPage();

    const note = await screen.findByText(/기준 추정입니다/);
    expect(note.textContent).toContain('SERVERLESS · LARGE');
    expect(note.textContent).toContain('t3.large');
  });

  it('추정할 수 없으면 기준도 말하지 않는다', async () => {
    budget = budgetFor(false);
    renderPage();
    await waitFor(() => expect(tierSelect().value).toBe('LARGE'));

    expect(screen.queryByText(/기준 추정입니다/)).toBeNull();
  });
});
