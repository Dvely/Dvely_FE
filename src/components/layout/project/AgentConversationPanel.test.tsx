// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ApiError } from '@/utils/response';
import { DRAFT_STASH_KEY } from '@/lib/composerDraft';

/*
  **분할 전에 걸어 두는 고정 테스트다.**

  `AgentConversationPanel` 을 훅과 하위 컴포넌트로 쪼갤 예정인데, 순수 함수로 꺼내 둔
  판단(`runLimit`·`composerDraft`·`scrollAnchor`)은 이미 각자 테스트가 있다. 남는 위험은
  **그 판단을 화면에 잇는 배선**이다 — 조각을 옮기다 `onError` 분기 하나를 빠뜨리거나
  `data-*` 속성을 흘리면, 타입도 빌드도 통과하고 **화면만 조용히 망가진다.**

  그래서 여기서는 내부 구현이 아니라 **밖에서 보이는 약속**만 본다. 분할 뒤에도 이 파일은
  한 글자도 바뀌지 않아야 한다 — 그것이 "동작 변경 없음" 의 증거다.
*/

const postConversationMessageCreate = vi.fn();
const pollAgentTask = vi.fn();
const postAgentTaskInput = vi.fn();
const postApprovalApprove = vi.fn();

/*
  승인 카드를 띄우려면 두 조회가 같은 승인을 돌려줘야 한다. 테스트마다 갈아끼울 수 있게
  바깥 변수로 둔다 — `vi.mock` 은 호이스팅되므로 안에서 바로 쓰면 초기화 전에 읽힌다.
*/
let approvalFixture: Record<string, unknown> | null = null;

vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => vi.fn(),
  Link: ({ children }: { children?: unknown }) => children,
}));

vi.mock('@/api/chat', () => ({
  postConversationMessageCreate: (...a: unknown[]) => postConversationMessageCreate(...a),
  useConversationMessageListQuery: () => ({ data: [], isLoading: false }),
  AGENT_CHAT_QUERY_KEY: 'agent-chat',
}));

vi.mock('@/api/agent', () => ({
  pollAgentTask: (...a: unknown[]) => pollAgentTask(...a),
  postAgentTaskInput: (...a: unknown[]) => postAgentTaskInput(...a),
  postAgentTaskRetry: vi.fn(),
  postAgentTaskCancel: vi.fn(),
  AgentPollTimeoutError: class AgentPollTimeoutError extends Error {},
  /*
    본인 키 제공자가 하나는 있어야 한다. 비우면 BYOK 게이트가 입력창을 잠그는데,
    그건 의도된 동작이라(무분별한 토큰 사용을 막는 장치) 여기서는 전송 경로를 보려고
    제공자를 하나 둔다.
  */
  useAiProviderListQuery: () => ({
    data: { providers: [{ provider: 'ANTHROPIC', label: 'Anthropic', models: [] }] },
    isLoading: false,
  }),
  openAgentTaskEventStream: () => () => {},
}));

vi.mock('@/api/approvals', () => ({
  postApprovalApprove: (...a: unknown[]) => postApprovalApprove(...a),
  postApprovalReject: vi.fn(),
  getProjectApprovalList: vi.fn(async () => []),
  useApprovalDetailQuery: () => ({ data: approvalFixture }),
  useConversationPendingApprovalQuery: () => ({ data: approvalFixture?.approvalId ?? null }),
  useApprovalResultScopeQuery: () => ({ data: null }),
}));

vi.mock('@/api/user', () => ({ refreshUserInfoInBackground: vi.fn() }));
// 기본 스킬 칩(#226)은 따로 본다(AgentSkills.test.tsx). 여기서는 설정을 못 읽은 것처럼 칩을 감춘다
vi.mock('@/api/agentSkills', () => ({ useAgentSkillSettingsQuery: () => ({ data: undefined }) }));

const { default: AgentConversationPanel } =
  await import('@/components/layout/project/AgentConversationPanel');

function renderPanel(props: Record<string, unknown> = {}) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const tree = () => (
    <QueryClientProvider client={client}>
      <AgentConversationPanel
        projectId={42}
        projectName="데모"
        conversationId={7}
        isNewConversation={false}
        onConversationCreated={() => {}}
        {...props}
      />
    </QueryClientProvider>
  );
  const result = render(tree());
  // 같은 client 로 다시 그린다. 조회가 새 값을 돌려줘 화면이 다시 그려지는 순간을 흉내 낸다
  return { ...result, rerenderPanel: () => result.rerender(tree()) };
}

function composer(): HTMLTextAreaElement {
  const el = document.querySelector<HTMLTextAreaElement>('textarea[data-composer-draft]');
  if (!el) throw new Error('입력창을 찾지 못했습니다');
  return el;
}

beforeEach(() => {
  sessionStorage.clear();
  vi.clearAllMocks();
  approvalFixture = null;
});

afterEach(() => cleanup());

/*
  #169. 맡기는 쪽(전역 배너·자동 새로고침)은 라우트 바깥이라 React 로 대화를 알 수 없고
  **이 속성들을 읽어** 자리를 안다. 쪼개다 흘리면 맡기기가 조용히 멈춘다.
*/
describe('입력창이 자기 자리를 DOM 에 적어 둔다 (#169)', () => {
  it('data-composer-draft 와 프로젝트·대화 id 를 단다', () => {
    renderPanel();
    const el = composer();

    expect(el.getAttribute('data-composer-draft')).not.toBeNull();
    expect(el.dataset.projectId).toBe('42');
    expect(el.dataset.conversationId).toBe('7');
  });

  it('새 대화면 대화 id 자리를 비운다', () => {
    renderPanel({ conversationId: null, isNewConversation: true });
    expect(composer().dataset.conversationId).toBe('');
  });
});

/* #169. 새로고침으로 날아간 입력을 같은 자리로 돌아왔을 때 한 번 되돌린다 */
describe('맡겨 둔 입력을 되돌린다 (#169)', () => {
  it('같은 자리면 입력창에 채운다', async () => {
    sessionStorage.setItem(
      DRAFT_STASH_KEY,
      JSON.stringify({ scope: '42:7', text: '로그인 화면을 고쳐줘', at: Date.now() }),
    );

    renderPanel();

    await waitFor(() => expect(composer().value).toBe('로그인 화면을 고쳐줘'));
    // 한 번 쓰고 버린다 — 남겨두면 다음 방문에도 또 나타난다
    expect(sessionStorage.getItem(DRAFT_STASH_KEY)).toBeNull();
  });

  it('다른 대화의 것이면 채우지 않는다', async () => {
    sessionStorage.setItem(
      DRAFT_STASH_KEY,
      JSON.stringify({ scope: '42:999', text: '엉뚱한 말', at: Date.now() }),
    );

    renderPanel();

    await waitFor(() => expect(composer()).toBeTruthy());
    expect(composer().value).toBe('');
  });
});

/*
  #163. 동시 실행 상한(429)이면 메시지가 서버에 저장되지 않았다. 적은 말을 돌려주고
  저장도 안 된 낙관적 말풍선을 걷어낸다 — 기존 대화에서도 그래야 한다.
*/
describe('동시 실행 상한이면 적은 말을 돌려준다 (#163)', () => {
  it('기존 대화에서 429 가 오면 입력창에 되돌린다', async () => {
    postConversationMessageCreate.mockRejectedValue(
      new ApiError('동시에 2개까지 실행할 수 있습니다.', 'ACTIVE_RUN_LIMIT_EXCEEDED'),
    );

    renderPanel();

    fireEvent.change(composer(), { target: { value: '고쳐줘' } });
    await waitFor(() => expect(composer().value).toBe('고쳐줘'));

    const send = document.querySelector<HTMLButtonElement>('button[aria-label="전송"]');
    if (!send) throw new Error('전송 버튼을 찾지 못했습니다');
    expect(send.disabled).toBe(false);
    fireEvent.click(send);

    await waitFor(() => expect(postConversationMessageCreate).toHaveBeenCalled());

    // onMutate 가 입력창을 비웠다가, 429 를 받으면 되돌려 놓아야 한다
    await waitFor(() => expect(composer().value).toBe('고쳐줘'));
  });
});

/*
  #173. 승인 카드가 "응답 중" 이 풀리기 전에 먼저 뜨는 순간이 있다.

  `handleDecideApproval` 은 `isAssistantReplying` 이면 그냥 돌아가는데, 카드에는 그 사실이
  넘어가지 않아 **버튼이 활성으로 그려졌다.** 눌러도 아무 일도 없고 안내도 없었다.

  고친 뒤에는 그 구간 동안 버튼이 잠기고 이유가 보여야 한다. "눌러도 되는가" 가 아니라
  **"눌러도 되는 것처럼 보이는가"** 를 보는 테스트다.
*/
describe('승인 카드는 누를 수 없을 때 그렇게 보인다 (#173)', () => {
  const PENDING_APPROVAL = {
    approvalId: 7,
    projectId: 42,
    conversationId: 7,
    taskId: 'task-1',
    type: 'RESULT',
    status: 'PENDING',
    summary: '변경 결과를 반영할까요?',
    input: null,
    createdAt: '2026-11-03T10:00:00+09:00',
    decidedAt: null,
    rejectOption: null,
  };

  function approveButton(): HTMLButtonElement {
    const el = [...document.querySelectorAll('button')].find((b) =>
      /^(승인|처리 중)$/.test(b.textContent?.trim() ?? ''),
    );
    if (!el) throw new Error('승인 버튼을 찾지 못했습니다');
    return el as HTMLButtonElement;
  }

  it('응답을 기다리는 동안 승인 버튼이 잠기고 이유가 보인다', async () => {
    approvalFixture = PENDING_APPROVAL;
    // 보내기를 끝나지 않게 두면 isAssistantReplying 이 참으로 남는다 — 문제의 그 구간이다
    postConversationMessageCreate.mockReturnValue(new Promise(() => {}));

    renderPanel();
    await waitFor(() => expect(approveButton()).toBeTruthy());
    expect(approveButton().disabled).toBe(false);

    fireEvent.change(composer(), { target: { value: '고쳐줘' } });
    const send = document.querySelector<HTMLButtonElement>('button[aria-label="전송"]');
    fireEvent.click(send!);

    await waitFor(() => expect(approveButton().disabled).toBe(true));
    expect(document.body.textContent).toContain('곧 결정할 수 있습니다');
  });

  it('평소에는 승인 버튼이 눌린다', async () => {
    approvalFixture = PENDING_APPROVAL;

    renderPanel();

    await waitFor(() => expect(approveButton()).toBeTruthy());
    expect(approveButton().disabled).toBe(false);
    expect(document.body.textContent).not.toContain('곧 결정할 수 있습니다');
  });

  function sendButton(): HTMLButtonElement {
    const el = document.querySelector<HTMLButtonElement>('button[aria-label="전송"]');
    if (!el) throw new Error('전송 버튼을 찾지 못했습니다');
    return el;
  }

  it('되묻기에 답하고 기다리는 동안에도 승인 버튼이 잠기고 이유가 보인다', async () => {
    approvalFixture = PENDING_APPROVAL;
    postConversationMessageCreate.mockResolvedValue({ taskId: 'task-1' });
    // 첫 폴링은 되묻기로 끝난다. 답한 뒤의 폴링은 끝나지 않게 둬서 응답 대기를 남긴다
    pollAgentTask
      .mockResolvedValueOnce({
        taskId: 'task-1',
        status: 'WAITING_INPUT',
        clarification: null,
        pendingApprovalId: null,
      })
      .mockReturnValueOnce(new Promise(() => {}));

    renderPanel();
    fireEvent.change(composer(), { target: { value: '고쳐줘' } });
    fireEvent.click(sendButton());

    // 되물은 상태에서는 응답 대기가 풀려 있으니 승인 버튼이 눌린다
    await waitFor(() =>
      expect(document.body.textContent).toContain('에이전트가 답을 기다리고 있습니다'),
    );
    expect(approveButton().disabled).toBe(false);

    fireEvent.change(composer(), { target: { value: '네' } });
    fireEvent.click(sendButton());

    // 새 메시지가 아니라 되묻기의 답으로 나갔다. 이 경로를 보는 테스트다
    await waitFor(() => expect(postAgentTaskInput).toHaveBeenCalledWith('task-1', { value: '네' }));
    expect(postConversationMessageCreate).toHaveBeenCalledTimes(1);

    await waitFor(() => expect(approveButton().disabled).toBe(true));
    expect(document.body.textContent).toContain('곧 결정할 수 있습니다');
  });

  /*
    승인을 보내면 그 결정의 폴링이 끝날 때까지 결정 요청이 처리 중이다. 누른 카드는 그 즉시
    사라진다(결정한 승인은 목록에서 뺀다). 그 사이 승인 조회가 **다음 승인**을 먼저 집으면 새
    카드가 뜨는데, 예전에는 처리 중 상태를 그대로 받아 아직 누르지도 않은 카드가 "처리 중"
    으로 보였다. 이미 보낸 것처럼 읽힌다. 다른 두 경로처럼 잠그고 이유를 말해야 한다.
  */
  it('결정을 보내고 이어 달리는 동안 새로 뜬 승인 카드는 "처리 중" 이 아니라 잠긴 이유를 보인다', async () => {
    approvalFixture = PENDING_APPROVAL;
    // 결정 뒤 이어 달리는 폴링을 끝나지 않게 둔다. 그동안 결정 요청은 처리 중이다
    pollAgentTask.mockReturnValue(new Promise(() => {}));

    const { rerenderPanel } = renderPanel();
    await waitFor(() => expect(approveButton().disabled).toBe(false));
    fireEvent.click(approveButton());
    await waitFor(() => expect(postApprovalApprove).toHaveBeenCalled());
    expect(postApprovalApprove.mock.calls[0]?.[0]).toBe(7);

    // 승인 조회가 이어 달리기보다 먼저 다음 승인을 집었다
    approvalFixture = { ...PENDING_APPROVAL, approvalId: 8, summary: '다음 단계를 진행할까요?' };
    rerenderPanel();

    await waitFor(() => expect(document.body.textContent).toContain('다음 단계를 진행할까요?'));
    expect(approveButton().textContent?.trim()).toBe('승인');
    expect(approveButton().disabled).toBe(true);
    expect(document.body.textContent).toContain('곧 결정할 수 있습니다');
  });

  /*
    #231. 서버·DB 생성 승인은 백엔드가 작업 없이 만든다(taskId 가 없다). 작업 ID 는 이 창의 메모리에만 있어
    새로고침한 대화에서는 찾을 곳이 없는데, 예전에는 그때 "작업 ID 를 찾지 못했습니다" 만 띄우고 승인을 보내지
    않았다. 결정만 보내고, 이어 달릴 작업이 없으니 폴링하지 않는다.
  */
  it('작업에 묶이지 않은 승인(서버 생성)은 새로 연 대화에서도 결정을 보내고 작업을 폴링하지 않는다', async () => {
    approvalFixture = {
      ...PENDING_APPROVAL,
      approvalId: 9,
      taskId: null,
      type: 'SERVER_PROVISION',
      conversationId: 231,
      summary: 'EC2 백엔드 서버 생성',
    };

    // 이 창에서 한 번도 작업을 돌리지 않은 대화 — 새로고침한 뒤와 같다. 대화 7 은 앞 테스트들이 작업 ID 를
    // 이 모듈 메모리에 남겨 둔다
    renderPanel({ conversationId: 231 });
    await waitFor(() => expect(approveButton().disabled).toBe(false));
    fireEvent.click(approveButton());

    await waitFor(() => expect(postApprovalApprove).toHaveBeenCalled());
    expect(postApprovalApprove.mock.calls[0]?.[0]).toBe(9);
    expect(pollAgentTask).not.toHaveBeenCalled();
    expect(document.body.textContent).not.toContain('작업 ID를 찾지 못했습니다');
  });
});

/*
  #211. 프리뷰에서 짚은 곳은 입력창 위 칩으로 보이고, 다음 메시지와 함께 간다. 서버가 받으면 칩을 비운다 — 남겨 두면
  다음 메시지에 또 붙는다. 답을 기다리는 곳이 있으면 보내지 않는다(번호가 밀린다).
*/
describe('프리뷰에서 짚은 곳을 메시지에 붙인다 (#211)', () => {
  const result = {
    probeId: 'p1',
    ok: true,
    element: { type: 'button', text: '저장' },
    scopes: [
      { kind: 'element', type: 'button', text: '저장', bounds: { x: 0.2, y: 0.2, w: 0.1, h: 0.05 } },
      { kind: 'group', type: 'form', id: 'profile', bounds: { x: 0, y: 0.1, w: 1, h: 0.3 } },
    ],
    defaultScope: 0,
  };
  const pinned = { ref: 'p1', result, scope: 1, waiting: false, stale: false };

  function sendButton() {
    const send = document.querySelector<HTMLButtonElement>('button[aria-label="전송"]');
    if (!send) throw new Error('전송 버튼을 찾지 못했습니다');
    return send;
  }

  it('칩을 보이고, 보내면 결과 그대로와 고른 칸이 가고, 서버가 받으면 비운다', async () => {
    postConversationMessageCreate.mockResolvedValue({ taskId: '' });
    const onPreviewPinsSent = vi.fn();
    renderPanel({ previewPins: [pinned], onPreviewPinsSent });

    expect(document.body.textContent).toMatch(/① 폼 #profile/);

    fireEvent.change(composer(), { target: { value: '이걸 더 넓게' } });
    fireEvent.click(sendButton());

    await waitFor(() => expect(postConversationMessageCreate).toHaveBeenCalled());
    expect(postConversationMessageCreate.mock.calls[0][1]).toMatchObject({
      content: '이걸 더 넓게',
      pins: [{ result, scope: 1 }],
    });
    await waitFor(() => expect(onPreviewPinsSent).toHaveBeenCalled());
  });

  it('답을 기다리는 곳이 있으면 보내지 않는다', () => {
    renderPanel({ previewPins: [{ ref: 'p2', result: null, scope: 0, waiting: true, stale: false }] });

    fireEvent.change(composer(), { target: { value: '이것도' } });

    expect(sendButton().disabled).toBe(true);
    expect(document.body.textContent).toMatch(/① 찾는 중/);
  });

  it('칩의 × 로 뺀다', () => {
    const onRemovePreviewPin = vi.fn();
    renderPanel({ previewPins: [pinned], onRemovePreviewPin });

    fireEvent.click(document.querySelector('button[aria-label="① 빼기"]') as HTMLButtonElement);

    expect(onRemovePreviewPin).toHaveBeenCalledWith('p1');
  });

  it('짚은 곳이 없으면 지금처럼 글만 보낸다', async () => {
    postConversationMessageCreate.mockResolvedValue({ taskId: '' });
    renderPanel();

    fireEvent.change(composer(), { target: { value: '고쳐줘' } });
    fireEvent.click(sendButton());

    await waitFor(() => expect(postConversationMessageCreate).toHaveBeenCalled());
    expect(postConversationMessageCreate.mock.calls[0][1]).not.toHaveProperty('pins');
  });
});
