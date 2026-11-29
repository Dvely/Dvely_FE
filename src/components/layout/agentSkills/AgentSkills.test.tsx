// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AxiosError } from 'axios';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const httpGet = vi.fn();
const httpPut = vi.fn();

vi.mock('@/utils/httpClients', () => ({
  default: {
    instance: {
      get: (...a: unknown[]) => httpGet(...a),
      put: (...a: unknown[]) => httpPut(...a),
    },
  },
}));

const { default: AgentSkillsChip } = await import('@/components/layout/agentSkills/AgentSkillsChip');
const { default: AgentSkillsSettingsSection } = await import(
  '@/components/layout/agentSkills/AgentSkillsSettingsSection'
);

/*
  #226. 대화 입력창의 칩과 설정의 AI 키 화면이 같은 설정을 보이고 바꾼다. 서버가 아직 모르면(404) 둘 다 조용히 감춘다.
*/

const SETTINGS = {
  enabled: true,
  appliesTo: ['CLAUDE_CODE', 'CODEX'],
  skills: [
    {
      name: 'frontend-design',
      summary: '주제에 맞는 색·글꼴·배치를 먼저 정하고, 흔한 AI 티 나는 디자인을 피하게 합니다',
      source: 'anthropics/skills',
      sourceUrl:
        'https://github.com/anthropics/skills/tree/41bbe19d1a1a7eaab5e7bb9050a417e5c6cffc8f/skills/frontend-design',
      license: 'Apache-2.0',
    },
    {
      name: 'qeploy-web-quality',
      summary: '한국어 줄바꿈, 카드 단추 줄맞춤, 360~1440px 화면, 실제로 동작하는 단추를 끝내기 전에 점검하게 합니다',
      source: 'Qeploy',
      sourceUrl: null,
      license: 'Qeploy',
    },
  ],
};

/** 서버는 `ApiResponse` 봉투(`{status, code, message, data}`)에 담아 준다(ApiResponseAdvice) */
function ok(data: unknown) {
  return { status: 200, data: { status: 200, code: 'SUCCESS', message: '요청이 성공했습니다.', data } };
}

function httpError(status: number, message: string) {
  const error = new AxiosError(message);
  error.response = {
    status,
    statusText: message,
    headers: {},
    config: { headers: {} } as never,
    data: { status, message },
  };
  return error;
}

function renderWith(ui: React.ReactNode) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}

const chip = () => screen.getByRole('button', { name: /기본 스킬/ });

afterEach(() => {
  cleanup();
  httpGet.mockReset();
  httpPut.mockReset();
});

describe('입력창의 기본 스킬 칩 (#226)', () => {
  it('스킬이 붙는 제공자(Claude Code·Codex)일 때만 보인다', async () => {
    httpGet.mockResolvedValue(ok(SETTINGS));
    renderWith(<AgentSkillsChip provider="CLAUDE_CODE" />);
    await waitFor(() => expect(chip().textContent).toMatch(/기본 스킬 켬\s*· 2/));
    cleanup();

    // 모델을 직접 부르는 Anthropic 에는 스킬이 붙지 않는다
    renderWith(<AgentSkillsChip provider="ANTHROPIC" />);
    await waitFor(() => expect(httpGet).toHaveBeenCalledTimes(2));
    await act(async () => {});
    expect(screen.queryByRole('button', { name: /기본 스킬/ })).toBeNull();
  });

  it('누르면 켜고 끄는 스위치·설명·스킬 목록(이름·설명·출처 링크·라이선스)을 보인다', async () => {
    httpGet.mockResolvedValue(ok(SETTINGS));
    renderWith(<AgentSkillsChip provider="CODEX" />);
    await waitFor(() => chip());

    fireEvent.click(chip());

    const popover = within(await screen.findByRole('dialog', { name: '기본 스킬' }));
    expect(popover.getByRole('switch', { name: '기본 스킬 붙이기' }).getAttribute('aria-checked')).toBe('true');
    expect(popover.getByText('Claude Code·Codex 가 작업할 때 디자인·품질 스킬을 함께 읽습니다')).toBeTruthy();
    expect(popover.getByText('frontend-design')).toBeTruthy();
    expect(popover.getByText(/흔한 AI 티 나는 디자인/)).toBeTruthy();
    const link = popover.getByRole('link', { name: /anthropics\/skills/ });
    expect(link.getAttribute('href')).toBe(SETTINGS.skills[0].sourceUrl);
    expect(link.getAttribute('target')).toBe('_blank');
    expect(popover.getByText('Apache-2.0')).toBeTruthy();
    // 출처 주소가 없는 스킬은 링크 없이 이름만
    expect(popover.getByText('qeploy-web-quality')).toBeTruthy();
    expect(popover.queryByRole('link', { name: /^Qeploy$/ })).toBeNull();
  });

  it('끄면 바로 "끔" 으로 바뀌고 서버에 보낸다', async () => {
    httpGet.mockResolvedValue(ok(SETTINGS));
    httpPut.mockResolvedValue(ok({ ...SETTINGS, enabled: false }));
    renderWith(<AgentSkillsChip provider="CLAUDE_CODE" />);
    await waitFor(() => chip());
    fireEvent.click(chip());

    fireEvent.click(await screen.findByRole('switch', { name: '기본 스킬 붙이기' }));

    await waitFor(() => expect(chip().textContent).toMatch(/기본 스킬 끔/));
    expect(httpPut).toHaveBeenCalledWith('/agent/skills', { enabled: false });
    await waitFor(() =>
      expect(screen.getByRole('switch', { name: '기본 스킬 붙이기' }).getAttribute('aria-checked')).toBe('false'),
    );
    expect(screen.getByText('켜면 붙는 스킬')).toBeTruthy();
  });

  it('서버가 거절하면 켬으로 되돌리고 그 자리에 말한다', async () => {
    httpGet.mockResolvedValue(ok(SETTINGS));
    let rejectPut: (error: unknown) => void = () => {};
    httpPut.mockReturnValue(new Promise((_resolve, reject) => (rejectPut = reject)));
    renderWith(<AgentSkillsChip provider="CLAUDE_CODE" />);
    await waitFor(() => chip());
    fireEvent.click(chip());

    fireEvent.click(await screen.findByRole('switch', { name: '기본 스킬 붙이기' }));
    // 기다리는 동안은 이미 꺼진 모습이다
    await waitFor(() => expect(chip().textContent).toMatch(/기본 스킬 끔/));

    act(() => rejectPut(httpError(500, 'Internal Server Error')));

    await waitFor(() => expect(chip().textContent).toMatch(/기본 스킬 켬/));
    expect(screen.getByRole('alert').textContent).toMatch(/끄지 못해 그대로 두었습니다/);
  });

  it('설정을 못 읽으면(서버가 아직 모르는 404) 칩을 그리지 않고 오류도 띄우지 않는다', async () => {
    httpGet.mockRejectedValue(httpError(404, 'Not Found'));
    renderWith(<AgentSkillsChip provider="CLAUDE_CODE" />);

    await waitFor(() => expect(httpGet).toHaveBeenCalled());
    await act(async () => {});
    expect(screen.queryByRole('button', { name: /기본 스킬/ })).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('설정 > AI API 키의 기본 스킬 (#226)', () => {
  it('같은 스위치와 목록을 보이고, 입력창의 칩과 같은 값을 본다', async () => {
    httpGet.mockResolvedValue(ok(SETTINGS));
    httpPut.mockResolvedValue(ok({ ...SETTINGS, enabled: false }));
    renderWith(
      <>
        <AgentSkillsChip provider="CLAUDE_CODE" />
        <AgentSkillsSettingsSection />
      </>,
    );

    const section = within(await screen.findByTestId('agent-skills-settings'));
    expect(section.getByText('frontend-design')).toBeTruthy();
    expect(section.getByText('qeploy-web-quality')).toBeTruthy();
    await waitFor(() => expect(chip().textContent).toMatch(/기본 스킬 켬/));

    fireEvent.click(section.getByRole('switch', { name: '기본 스킬 붙이기' }));

    await waitFor(() => expect(chip().textContent).toMatch(/기본 스킬 끔/));
    expect(section.getByRole('switch', { name: '기본 스킬 붙이기' }).getAttribute('aria-checked')).toBe('false');
    // 두 곳이 한 번만 물었다 — 같은 캐시를 본다
    expect(httpGet).toHaveBeenCalledTimes(1);
  });

  it('설정을 못 읽으면 절째 감춘다', async () => {
    httpGet.mockRejectedValue(httpError(404, 'Not Found'));
    renderWith(<AgentSkillsSettingsSection />);

    await waitFor(() => expect(httpGet).toHaveBeenCalled());
    await act(async () => {});
    expect(screen.queryByTestId('agent-skills-settings')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
