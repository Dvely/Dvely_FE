// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

/*
  DB 섹션의 DOCKER(#161).

  서버는 DOCKER DB 를 RDS 와 같은 모양으로 열어 두었다(CONNECTED 연결 · 승인 · 과금). 화면이
  "곧 지원" 으로 막아 두고 있었다. 이 선택지는 **DB 전용 EC2 를 하나 더** 만든다 — 서버 생성의
  번들 DB(같은 EC2 안)와 자원 수·비용이 다르다는 것이 문구로 드러나야 한다.

  API 는 고정 응답으로 바꾼다. 실제 DB 생성(과금)은 일어나지 않는다.
*/

const postProjectDatabase = vi.fn();
let cloudConnected = true;

vi.mock('@/api/databases', () => ({
  postProjectDatabase: (...a: unknown[]) => postProjectDatabase(...a),
  deleteProjectDatabase: vi.fn(),
  useProjectDatabaseListQuery: () => ({ data: [], isLoading: false }),
}));

vi.mock('@/api/preview', () => ({
  useProjectPreviewQuery: () => ({ data: { status: 'ACTIVE' } }),
}));

vi.mock('@/api/previewRuntime', () => ({
  usePreviewRuntimeConfigQuery: () => ({ data: { runtimeType: 'STATIC' } }),
}));

vi.mock('@/api/projects', () => ({
  getProjectInfrastructureSettings: async () => ({
    projectId: 7,
    cloudConnectionId: cloudConnected ? 1 : null,
    provider: 'AWS',
    displayName: '내 AWS',
    region: 'ap-northeast-2',
    status: cloudConnected ? 'CONNECTED' : 'NOT_CONFIGURED',
    lastCheckedAt: null,
    updatedAt: null,
  }),
}));

vi.mock('@tanstack/react-router', () => ({
  Link: ({ children }: { children: ReactNode }) => <a href="/onboarding/cloud">{children}</a>,
}));

vi.mock('@/hooks/useLeaveForSetup', () => ({
  useCurrentPath: () => '/project/demo/infra',
}));

const { default: ProjectDatabaseSection } =
  await import('@/components/layout/project/ProjectDatabaseSection');

function renderSection() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <ProjectDatabaseSection projectId={7} />
    </QueryClientProvider>,
  );
}

function methodSelect(): HTMLSelectElement {
  const select = screen
    .getAllByRole('combobox')
    .find((el) => [...(el as HTMLSelectElement).options].some((o) => o.value === 'DOCKER'));
  if (!select) throw new Error('방식 선택칸을 찾지 못했습니다');
  return select as HTMLSelectElement;
}

const addButton = () => screen.getByRole('button', { name: 'DB 추가' }) as HTMLButtonElement;

beforeEach(() => {
  cloudConnected = true;
  postProjectDatabase.mockResolvedValue({
    requiresApproval: true,
    database: null,
    approvalIds: [],
  });
});

afterEach(() => {
  cleanup();
  postProjectDatabase.mockReset();
});

describe('ProjectDatabaseSection — DB 전용 EC2 (#161)', () => {
  it('DOCKER 를 고를 수 있고, 이름에서 DB 전용 EC2 라는 것이 보인다', () => {
    renderSection();

    const docker = [...methodSelect().options].find((o) => o.value === 'DOCKER');
    expect(docker?.disabled).toBe(false);
    expect(docker?.textContent).toContain('DB 전용 EC2');
  });

  it('고르면 EC2 를 하나 더 만든다는 것과 번들 DB 와 다르다는 것을 적는다', () => {
    renderSection();

    fireEvent.change(methodSelect(), { target: { value: 'DOCKER' } });

    expect(screen.getByText(/번들 DB/)).toBeTruthy();
    expect(screen.getByText(/하나 더/)).toBeTruthy();
  });

  it('클라우드 연결이 없으면 RDS 처럼 연결부터 하라고 하고 막는다', async () => {
    cloudConnected = false;
    renderSection();

    fireEvent.change(methodSelect(), { target: { value: 'DOCKER' } });

    expect(await screen.findByText(/연결된 클라우드 계정이 있어야/)).toBeTruthy();
    expect(addButton().disabled).toBe(true);
  });

  it('연결돼 있으면 DOCKER 로 요청한다', async () => {
    renderSection();
    fireEvent.change(methodSelect(), { target: { value: 'DOCKER' } });
    await waitFor(() => expect(addButton().disabled).toBe(false));

    fireEvent.click(addButton());

    await waitFor(() => expect(postProjectDatabase).toHaveBeenCalledTimes(1));
    expect(postProjectDatabase.mock.calls[0][1]).toMatchObject({ method: 'DOCKER' });
  });
});
