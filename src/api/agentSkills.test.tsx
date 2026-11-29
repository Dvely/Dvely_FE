// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { AxiosError } from 'axios';
import { act, renderHook, waitFor } from '@testing-library/react';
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

const { AGENT_SKILL_SETTINGS_QUERY_KEY, getAgentSkillSettings, useAgentSkillToggleMutation } =
  await import('@/api/agentSkills');

/*
  #226. 서버(BE #725)는 `GET /agent/ai-providers` 처럼 ApiResponse 봉투에 설정을 담아 준다. 켜고 끄기는 누르는 즉시 바뀐 모습으로
  그리고, 서버가 거절하면 누르기 전 값으로 되돌린다.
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

afterEach(() => {
  httpGet.mockReset();
  httpPut.mockReset();
});

describe('기본 스킬 조회 (#226)', () => {
  it('ApiResponse 봉투를 벗겨 data 를 읽는다', async () => {
    httpGet.mockResolvedValue(ok(SETTINGS));

    await expect(getAgentSkillSettings()).resolves.toEqual(SETTINGS);
    expect(httpGet).toHaveBeenCalledWith('/agent/skills');
  });

  it('enabled 가 없으면 켜짐·꺼짐을 알 수 없어 실패로 본다 — 화면은 감춘다', async () => {
    httpGet.mockResolvedValue(ok({ appliesTo: [], skills: [] }));

    await expect(getAgentSkillSettings()).rejects.toBeTruthy();
  });

  it('아직 없는 서버(404)는 실패로 끝난다', async () => {
    httpGet.mockRejectedValue(httpError(404, 'Not Found'));

    await expect(getAgentSkillSettings()).rejects.toBeTruthy();
  });
});

describe('기본 스킬 켜고 끄기 (#226)', () => {
  function setup() {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    client.setQueryData(AGENT_SKILL_SETTINGS_QUERY_KEY, SETTINGS);
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    const { result } = renderHook(() => useAgentSkillToggleMutation(), { wrapper });
    const enabledNow = () =>
      (client.getQueryData(AGENT_SKILL_SETTINGS_QUERY_KEY) as typeof SETTINGS | undefined)?.enabled;
    return { result, enabledNow };
  }

  it('누르는 즉시 바뀌어 보이고, 서버가 준 값으로 맞춘다', async () => {
    let resolvePut: (value: unknown) => void = () => {};
    httpPut.mockReturnValue(new Promise((resolve) => (resolvePut = resolve)));
    const { result, enabledNow } = setup();

    act(() => result.current.mutate(false));

    await waitFor(() => expect(enabledNow()).toBe(false));
    expect(httpPut).toHaveBeenCalledWith('/agent/skills', { enabled: false });

    act(() => resolvePut(ok({ ...SETTINGS, enabled: false })));
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(enabledNow()).toBe(false);
  });

  it('서버가 거절하면 누르기 전 값으로 되돌린다', async () => {
    httpPut.mockRejectedValue(httpError(500, 'Internal Server Error'));
    const { result, enabledNow } = setup();

    act(() => result.current.mutate(false));

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(enabledNow()).toBe(true);
  });
});
