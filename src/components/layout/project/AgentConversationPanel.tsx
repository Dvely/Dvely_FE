import {
  Fragment,
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, SendHorizontal, X } from 'lucide-react';
import { circled, markLabel, toPinPayload, type PreviewPinMark } from '@/lib/previewPin';
import PreviewCompareCard from '@/components/layout/project/PreviewCompareCard';
import AgentSkillsChip from '@/components/layout/agentSkills/AgentSkillsChip';
import type { PreviewCompareController } from '@/components/layout/project/usePreviewCompare';
import {
  postConversationMessageCreate,
  postProjectConversationCreate,
  useConversationMessageListQuery,
} from '@/api/chat';
import {
  AgentPollTimeoutError,
  deleteAgentTask,
  pollAgentTask,
  postAgentTaskInput,
  postAgentTaskRetry,
  SETTLED_AGENT_TASK_STATUSES,
  useAiProviderListQuery,
  getConversationActiveTask,
  getAgentTask,
} from '@/api/agent';
import {
  getProjectApprovalList,
  postApprovalApprove,
  postApprovalReject,
  useApprovalDetailQuery,
  useConversationPendingApprovalQuery,
} from '@/api/approvals';
import { isNearBottom } from '@/lib/scrollAnchor';
import type { RejectOption } from '@/types/resultScope.type';
import {
  composeApiErrorMessage,
  dispatchApiErrorAction,
  findApiErrorGuide,
  type ApiErrorAction,
} from '@/lib/apiErrorGuide';
import {
  isActiveRunLimitError,
  shouldResendClarificationAsMessage,
  shouldReturnInputToUser,
} from '@/lib/runLimit';
import { takeComposerDraft } from '@/lib/composerDraft';
import { agentReturnPath } from '@/lib/setupReturn';
import { useLeaveForSetup } from '@/hooks/useLeaveForSetup';
import { refreshUserInfoInBackground } from '@/api/user';
import AppAlertDialog from '@/components/common/AppAlertDialog';
import AiKeySheet from '@/components/layout/project/AiKeySheet';
import { ChunkErrorBoundary } from '@/components/common/ChunkErrorBoundary';
import AgentApprovalCard from '@/components/layout/project/AgentApprovalCard';
import AgentRetryCard from '@/components/layout/project/AgentRetryCard';
import { useAgentTaskEventStream } from '@/hooks/useAgentTaskEventStream';
import type {
  AgentTaskEvent,
  AnsweredClarification,
  GetAgentTaskResType,
  TaskClarification,
} from '@/types/agent.type';
import AgentClarificationForm from '@/components/layout/project/AgentClarificationForm';
import AgentAnsweredClarificationCard from '@/components/layout/project/AgentAnsweredClarificationCard';
import AgentTaskTimeline from '@/components/layout/project/AgentTaskTimeline';

import {
  canRenderAnsweredChoices,
  canRenderAsChoices,
} from '@/components/layout/project/agentClarification.utils';
import {
  findCardCoveredMessageId,
  toMessageTone,
} from '@/components/layout/project/chatMessageKind.utils';
import type { ConversationMessage, PostConversationMessageCreateReqType } from '@/types/chat.type';
import AgentTaskLogHistory from '@/components/layout/project/AgentTaskLogHistory';
import { findTaskLogAnchors } from '@/lib/agentTaskLog';

/*
  마크다운 렌더러는 따로 받는다.

  파서가 통째로 들어가 번들이 150KB 가까이 늘었는데, 그 무게를 랜딩 페이지 방문자까지
  받고 있었다. 이 패널은 로그인하고 프로젝트에 들어와야 열리므로 여기서만 받으면 된다.

  경로 문자열을 아래 preload 와 똑같이 적는 것이 중요하다 — 번들러가 같은 청크로 묶어
  주어야 미리 받아 둔 것이 그대로 쓰인다.
*/
const MessageMarkdown = lazy(() => import('@/components/layout/project/MessageMarkdown'));
import { aiProviderLabel, isCodingAgentProvider } from '@/types/aiProvider.type';
import {
  AGENT_CHAT_QUERY_KEY,
  clearHomeAgentPromptSendGuard,
  createLocalMessage,
  mergeConversationMessages,
  migrateSessionMessages,
  readConversationTaskId,
  readSessionMessages,
  rememberConversationTaskId,
  shouldSendHomeAgentPromptOnce,
  writeSessionMessages,
} from '@/components/layout/project/agentChat.utils';

const suggestedPrompts = [
  {
    label: '포트폴리오 만들기',
    prompt: 'React + Vite로 포트폴리오 사이트를 만들어줘.',
  },
  {
    label: '기존 레포 수정',
    prompt: '현재 프로젝트에서 수정하고 싶은 부분을 알려줄게.',
  },
] as const;

type AgentConversationPanelProps = {
  /**
   * 클라우드 연결이 없어서 멈춘 되묻기를 바깥에 알린다.
   *
   * 이 안내는 프리뷰 위로 덮어야 해서 이 패널이 그릴 수 없다. 상태만 올려 보내고
   * 그리는 것은 페이지가 맡는다.
   */
  onCloudConnectRequired?: (payload: { taskId: string; question: string } | null) => void;
  /**
   * 값이 바뀌면 서버에 진행 상태를 다시 묻는다.
   *
   * 연결을 마치고 재시도한 뒤 이 패널이 들고 있던 "답을 기다리는 중" 이 그대로 남으면
   * 안 된다. 화면이 스스로 지우는 대신 서버에 다시 물어 맞춘다.
   */
  restoreToken?: number;
  /**
   * 맡겨 둔 입력을 지금 찾아가도 되는지. 어느 대화를 열지 아직 모를 때는 false 다.
   *
   * 찾아가는 순간 맡김이 지워진다. 대화 목록을 읽는 동안 잠깐 뜨는 빈 패널이 먼저 찾아가면
   * 자리가 안 맞아 그대로 버려지고, 정작 그 대화가 열렸을 때는 남은 것이 없다.
   */
  canRestoreDraft?: boolean;
  projectId: number;
  projectName: string;
  conversationId: number | null;
  isNewConversation: boolean;
  initialPrompt?: string | null;
  onConversationCreated: (conversationId: number) => void;
  onConversationActivity?: (conversationId: number) => void;
  /** Agent 태스크가 도는 중인지 알린다. 프리뷰 세션 폴링을 열어 두는 데 쓰인다 */
  onAgentTaskActiveChange?: (isActive: boolean) => void;
  /** 배포 중이면 서버가 완료 안내를 나중에 덧붙이므로 메시지를 계속 다시 읽는다 */
  isDeployInFlight?: boolean;
  /**
   * 프리뷰에서 짚은 곳(#211, 설계 §16.5). 입력창 위 칩으로 보이고 다음 메시지와 함께 간다. 짚기는 프리뷰 패널이 하고
   * 상태는 페이지가 갖는다
   */
  previewPins?: PreviewPinMark[];
  onRemovePreviewPin?: (ref: string) => void;
  /** 짚은 곳이 메시지와 함께 서버에 닿았다 — 칩을 비운다 */
  onPreviewPinsSent?: () => void;
  /**
   * 변경 전후 비교. 보내기 직전에 프리뷰를 찍고, 작업이 끝나면 알린다. 비교 카드는 그 작업의 마지막 답 아래에 그린다
   */
  previewCompare?: PreviewCompareController;
  /** 비교 카드에서 그대로 두기·되돌리기를 고르는가. 저장소가 있으면 결과 승인이 정한다 */
  canDecidePreviewCompare?: boolean;
};

type PinPayload = NonNullable<PostConversationMessageCreateReqType['pins']>[number];

/** 보낼 것. 짚은 곳이 없으면 글만 넘겨도 된다(홈 프롬프트·되묻기 답 되돌리기) */
type SendInput = string | { content: string; pins: PinPayload[]; pinLabels: { position: number; label: string }[] };

function readSendInput(input: SendInput) {
  return typeof input === 'string' ? { content: input, pins: [] as PinPayload[], pinLabels: [] } : input;
}

// 태스크 상태를 사람이 읽을 문구로 옮기던 formatAgentTaskReply 는 없앴다.
// 서버가 모든 종료 상태를 chat_messages 에 남기므로 FE 가 같은 사건을 다시 서술하면
// 문구만 다른 두 벌이 된다. 서술은 서버 하나가 소유한다.

const APPROVAL_WAIT_STATUSES = new Set(['WAITING_APPROVAL', 'WAITING_RESULT_APPROVAL']);

/** 답이 아니라 화면이 무언가를 해 줘야 하는 되묻기 — 클라우드 연결이 없을 때 온다 */
const CLOUD_CONNECT_ACTION = 'CONNECT_CLOUD';

/**
 * 진행 중 상태 문구.
 *
 * 빌드는 몇 분 걸리는데 그동안 화면에는 글자 없는 스켈레톤만 있었다. 사용자는 멈춘
 * 줄 알고 새로고침하거나 같은 요청을 다시 보낸다. 이미 2초마다 받고 있는 status 를
 * 한 줄로 보여주면 그 오해가 사라진다.
 *
 * 종료 상태(DONE·FAILED·CANCELLED)는 여기 없다 — 그때는 스켈레톤 자체가 사라지고
 * 서버가 적은 결과 메시지가 자리를 대신한다.
 */
const TASK_PROGRESS_LABEL: Record<string, string> = {
  PENDING: '요청을 접수했습니다',
  QUEUED: '작업을 기다리는 중',
  RUNNING: '작업 중',
  RETRY_WAIT: '재시도를 기다리는 중',
  WAITING_APPROVAL: '승인을 기다리는 중',
  WAITING_RESULT_APPROVAL: '결과 확인을 기다리는 중',
  WAITING_INPUT: '질문에 답해 주세요',
};

/**
 * 되묻는 중이면 taskId 와 질문을 **짝으로** 만든다.
 *
 * 둘을 따로 들면 태스크가 바뀌는 순간 앞 질문이 새 태스크의 것처럼 잠깐 보인다.
 * 그러면 사용자가 엉뚱한 질문에 답을 보내게 되므로 항상 같이 세운다.
 */
function toAwaitingInput(
  task: { status?: string; clarification?: TaskClarification | null } | null | undefined,
  taskId: string | null | undefined,
) {
  if (!task || task.status !== 'WAITING_INPUT' || !taskId) return null;
  return { taskId, clarification: task.clarification ?? null };
}

/**
 * 이어서 다시 돌릴 수 있는 실패인가.
 *
 * `retryable` 은 서버가 승인 대기 여부까지 반영해 계산해 준다. 다만 그 값은 읽는 시점에
 * 따라 잠깐 낡을 수 있다고 서버가 밝혀 두었다 — 진짜 관문은 `/retry` 호출이고, 거기서
 * 막히면 409 가 온다. 그래서 여기서는 화면에 버튼을 내보낼지만 정하고, 실패는 호출부가
 * 정상 경로로 받는다.
 */
function isRetryableFailure(task: GetAgentTaskResType | null): boolean {
  return task?.status === 'FAILED' && task.retryable === true && task.pendingApprovalId == null;
}

/**
 * 스켈레톤 옆에 붙일 한 줄. 모르는 상태가 와도 "작업 중"으로 떨어진다 —
 * status 는 열린 문자열이라 서버가 단계를 늘리면 여기 없는 값이 온다.
 */
function describeTaskProgress(task: GetAgentTaskResType | null): string {
  if (!task) return '작업 중';

  const label = TASK_PROGRESS_LABEL[task.status] ?? '작업 중';
  // 재시도는 몇 번째인지가 정보다. "재시도를 기다리는 중"만 있으면 언제 끝날지 모른다
  if (task.status === 'RETRY_WAIT' && task.attempt != null && task.maxAttempts != null) {
    return `${label} (${task.attempt}/${task.maxAttempts})`;
  }
  return label;
}

async function resolvePendingApprovalId(
  task: GetAgentTaskResType,
  projectId: number,
  conversationId: number | null,
) {
  if (task.pendingApprovalId != null) return task.pendingApprovalId;

  /*
    태스크가 끝났어도 승인을 찾는다.

    예전에는 태스크가 승인 대기 상태일 때만 찾았다. 그런데 배포는 승인을 만들어 놓고
    태스크를 그 자리에서 끝낸다 — 실제 프로비저닝은 워커가 비동기로 돌기 때문이다.
    그러면 채팅은 승인이 생긴 것을 모른 채 "승인해주세요" 라고만 말하고 누를 것을 주지
    않았다. 사용자가 승인 탭을 스스로 찾아가야 했다.

    말은 해 놓고 방법을 안 주는 화면이었다. 상태 조건을 걷어내면 그 자리에 카드가 뜬다.
  */
  const approvals = await getProjectApprovalList(projectId);
  const pending = approvals.find((approval) => {
    if (approval.status !== 'PENDING') return false;
    if (approval.taskId && approval.taskId === task.taskId) return true;
    if (conversationId != null && approval.conversationId === conversationId) return true;
    return false;
  });

  // 이 태스크·대화에 속한 승인만 쓴다. 예전에는 매칭이 실패하면 프로젝트 안 아무 PENDING이나
  // 집어왔는데, 스캐폴딩 승인이 WAITING_APPROVAL로 남아 쌓이는 구조라 다른 대화의 승인 카드가
  // 뜰 수 있었다. 승인은 되돌리기 어려우므로 엉뚱한 것을 띄우느니 아무것도 안 띄운다.
  //
  // 상태 조건을 걷어낸 뒤에도 이 범위 제한이 남아 있어야 안전하다. 넓히는 것은 "언제
  // 찾나" 이지 "무엇을 고르나" 가 아니다.
  //
  // 배포처럼 승인이 둘 이상 생기면 하나씩 뜬다. 하나를 결정하면 그 자리에서 다시 찾아
  // 다음 것을 세우므로(승인 mutation 참고) 순서대로 이어진다.
  return pending?.approvalId ?? null;
}

/**
 * 오류 문구. 서버가 코드를 붙여 보냈으면 다음 행동을 한 줄 덧붙인다 —
 * "다른 AI 제공자를 골라 다시 보내보세요" 같은 것. 코드가 없거나 모르는
 * 코드면 서버 문장만 그대로 나간다.
 */
function formatApiErrorMessage(error: unknown) {
  return composeApiErrorMessage(error);
}

/**
 * 오류가 "어디로 가면 풀린다" 를 아는 경우 그 이동만 꺼낸다.
 *
 * AI_CREDENTIAL_NOT_REGISTERED 가 이 경우다 — 코딩 에이전트는 본인 키로만 돌고
 * 서버가 대신 채워 주지 않으므로, 키 등록 화면까지 데려다 주지 않으면 사용자가
 * 설정 어딘가를 직접 뒤져야 한다.
 */
function findApiErrorNavigation(error: unknown) {
  const action = findApiErrorGuide(error)?.action;
  return action?.kind === 'navigate' ? action : null;
}

function AgentConversationPanel({
  projectId,
  projectName,
  conversationId,
  isNewConversation,
  initialPrompt,
  onConversationCreated,
  onConversationActivity,
  onAgentTaskActiveChange,
  isDeployInFlight = false,
  previewPins,
  onRemovePreviewPin,
  onPreviewPinsSent,
  previewCompare,
  canDecidePreviewCompare = true,
  onCloudConnectRequired,
  restoreToken = 0,
  canRestoreDraft = true,
}: AgentConversationPanelProps) {
  /*
    홈에서 넘어온 요청은 입력창에 먼저 담아 둔다.

    아래 이펙트가 제공자가 정해지는 대로 자동으로 보내고, 보낼 때 `onMutate` 가 입력창을
    비운다. 보낼 수 없는 경우(등록한 키가 하나도 없을 때)에는 그대로 남아 있어서,
    키를 등록하고 돌아오면 쓰던 문장을 다시 치지 않아도 된다.
  */
  const [input, setInput] = useState(() => initialPrompt?.trim() ?? '');
  const [overlayMessages, setOverlayMessages] = useState<ConversationMessage[]>([]);
  const [isAssistantReplying, setIsAssistantReplying] = useState(false);
  // 폴링이 읽어오는 태스크. 진행 문구를 만드는 데만 쓴다
  const [progressTask, setProgressTask] = useState<GetAgentTaskResType | null>(null);
  /*
    에이전트가 되물어서 멈춰 선 태스크.
    "배포해줘"에 저장소 이름을, "도메인 연결해줘"에 도메인을 묻는 자리다.

    이때 사용자가 입력창에 적는 것은 **새 요청이 아니라 그 질문의 답**이다. 새 메시지로
    보내면 서버는 새 태스크를 만들고, 원래 태스크는 WAITING_INPUT 인 채 영원히 남는다
    — 배포가 되묻는 순간부터 빠져나올 길이 없어진다.
  */
  const [awaitingInput, setAwaitingInput] = useState<{
    taskId: string;
    clarification: TaskClarification | null;
  } | null>(null);
  const awaitingInputTaskId = awaitingInput?.taskId ?? null;
  /*
    답이 끝난 되묻기. **폼이 아니라 기록이다.**

    되묻기 폼은 답한 순간 사라진다 — 서버가 `clarification` 을 null 로 만들어 이중 제출을
    막기 때문이다. 그 동작은 그대로 둔다. 되살리면 폼이 다시 떠서 두 번 보낼 창이 열린다.

    그런데 그러고 나면 **무엇을 골랐는지 확인할 길이 없었다.** 서버가 답한 시점의
    스냅샷을 따로 남기기 시작했으므로(`answeredClarification`), 그것을 읽기 전용 카드로
    세운다.

    taskId 와 짝으로 든다 — 되묻기 폼과 같은 이유다. 따로 들면 태스크가 바뀌는 순간 앞
    태스크의 결정이 새 태스크의 것처럼 보인다.
  */
  const [answeredClarification, setAnsweredClarification] = useState<{
    taskId: string;
    answered: AnsweredClarification;
  } | null>(null);

  /*
    연결이 없어서 멈춘 되묻기는 답을 받을 게 아니다.

    사용자가 여기 적을 수 있는 것이 없다 — 다른 화면에서 계정을 연결하고 프로젝트에
    골라야 한다. 그래서 질문 폼 대신 안내를 띄우는데, 그 안내는 프리뷰 위로 덮어야
    해서 이 패널이 그릴 수 없다. 상태만 올려 보낸다.

    모르는 actionType 은 여기 안 걸린다 — 지금까지처럼 자유 입력으로 다뤄진다.
  */
  const cloudConnectRequest = useMemo(() => {
    if (!awaitingInput || awaitingInput.clarification?.actionType !== CLOUD_CONNECT_ACTION) {
      return null;
    }
    return { taskId: awaitingInput.taskId, question: awaitingInput.clarification.question };
    // 값이 같으면 같은 객체를 유지한다 — 매 렌더 새 객체를 올려 보내면 바깥이 계속 다시 그린다
  }, [awaitingInput]);

  useEffect(() => {
    onCloudConnectRequired?.(cloudConnectRequest);
  }, [cloudConnectRequest, onCloudConnectRequired]);

  /*
    마크다운 청크를 패널이 열리는 순간 미리 받는다.

    첫 답변을 그릴 때 받기 시작하면 그동안 원문(`**2**`)이 잠깐 보인다 — 고치려던 화면이
    한 번 스쳐 지나가는 셈이다. 메시지는 조회가 끝나야 오므로, 그 왕복 동안 같이 받아
    두면 실제로 기다리는 일이 거의 없다.

    실패해도 대화는 읽을 수 있다 — 아래 경계가 원문을 그대로 그린다. 사용자에게 알리는
    일은 여기서 하지 않는다. Vite 가 window 로 쏘는 신호를 앱 전체가 하나로 본다.
  */
  useEffect(() => {
    void import('@/components/layout/project/MessageMarkdown').catch(() => {});
  }, []);
  /*
    상한까지 기다렸는데 아직 도는 중. 실패가 아니라서 오류 알림을 띄우면 안 된다 —
    서버는 계속 돌고 결과는 채팅에 올라온다. 조용한 안내로 남긴다.

    불리언이 아니라 **그때의 메시지 수**를 담는다. 새 메시지가 붙으면 그게 곧 결과가
    도착했다는 뜻이라 안내가 저절로 사라진다 — "끝나면 올라옵니다"라고 해놓고 정작
    올라온 뒤에도 그 말이 남아 있으면 아직 안 끝난 것처럼 읽힌다.
  */
  const [longRunningBaseline, setLongRunningBaseline] = useState<number | null>(null);
  /*
    실패했지만 이어서 다시 돌릴 수 있는 작업.

    서버가 plan 과 실패한 스텝을 들고 있어 그 지점부터 재개한다. 이 카드가 없으면
    사용자는 요청 전체를 처음부터 다시 적어야 했다 — 몇 분짜리 빌드를 통째로 다시 도는
    셈이다. postAgentTaskRetry 는 만들어져 있었지만 부르는 곳이 없었다.
  */
  const [retryableTask, setRetryableTask] = useState<GetAgentTaskResType | null>(null);
  /*
    지금 도는 태스크. 취소 대상이다.

    progressTask 로도 알 수 있지만 그건 첫 폴링이 돌아온 뒤에야 채워진다. 요청을 보내고
    첫 응답이 오기까지도 몇 초 걸리는데, 그동안 멈출 방법이 없으면 잘못 보낸 걸 알아챈
    사용자가 할 수 있는 게 없다.
  */
  const [runningTaskId, setRunningTaskId] = useState<string | null>(null);
  /*
    고른 AI 제공자. 비어 있으면 서버 기본값으로 보낸다.

    목록이 없거나(엔드포인트 미배포·조회 실패) 하나뿐이면 셀렉트를 아예 안 그린다 —
    고를 게 없는 셀렉트는 자리만 차지하고, 그때 동작은 지금과 똑같다.
  */
  const [selectedProvider, setSelectedProvider] = useState<string>('');
  const [alertMessage, setAlertMessage] = useState<string | null>(null);
  /** 오류 안내가 데려다 줄 곳. 없으면 확인 버튼만 나온다 */
  const [alertNavigation, setAlertNavigation] = useState<Extract<
    ApiErrorAction,
    { kind: 'navigate' }
  > | null>(null);

  /*
    키를 넣으러 설정에 갔다가 이 대화로 돌아온다. 적던 말도 맡겨 두고 간다 —
    AI_CREDENTIAL_NOT_REGISTERED 로 막히면 보내려던 말이 입력창에 돌아와 있는데, 그대로
    떠나면 그 말이 사라진다.
  */
  const returnPath = agentReturnPath(projectId, conversationId, isNewConversation);
  const leaveForSetup = useLeaveForSetup(returnPath);
  /*
    키는 대화를 떠나지 않고 시트에서 넣는다. 저장하면 시트가 닫히고, 배너가 있던 자리에
    무엇이 바뀌었는지 한 줄을 남긴다 — 화면이 조용히 바뀌면 됐는지 알 수 없다. 다음
    말을 보내면 걷힌다.
  */
  const [isKeySheetOpen, setIsKeySheetOpen] = useState(false);
  const [keyNotice, setKeyNotice] = useState<string | null>(null);

  const showApiError = useCallback((error: unknown) => {
    setAlertMessage(formatApiErrorMessage(error));
    setAlertNavigation(findApiErrorNavigation(error));
  }, []);
  // 승인 대기 여부는 서버만 안다 — 채팅 본문에서 유추하지 않는다
  const [pendingApprovalId, setPendingApprovalId] = useState<number | null>(null);

  /*
    실행 이벤트 스트림. 도는 태스크가 있을 때만 연다.

    상태 문구("빌드 중")는 지금 무엇을 기다리는지만 말한다. 이벤트는 **여기까지 왔다**를
    말한다 — 몇 분짜리 빌드에서 그 차이가 크다. 서버가 결과를 chat_messages 에 적는 것과
    별개라 겹치지 않는다: 이건 진행이고 그건 결과다.
  */
  const { events: taskEvents } = useAgentTaskEventStream(runningTaskId, {
    enabled: isAssistantReplying,
  });

  /**
   * 태스크에 답이 끝난 되묻기가 실려 있으면 카드로 세운다.
   *
   * 값이 그대로면 상태를 바꾸지 않는다 — 폴링이 2초마다 같은 값을 새 객체로 넣으면
   * 카드가 매번 다시 그려진다.
   */
  const captureAnsweredClarification = (task: GetAgentTaskResType) => {
    const answered = task.answeredClarification;
    // 자유 입력으로 물은 되묻기는 카드로 그리지 않는다 — 답 문장은 이미 말풍선으로 남아
    // 있어서, 질문과 나머지 선택지가 없으면 같은 문장을 두 번 보여줄 뿐이다
    if (!answered || !canRenderAnsweredChoices(answered) || !task.taskId) return;

    setAnsweredClarification((prev) =>
      prev && prev.taskId === task.taskId && prev.answered.answer === answered.answer
        ? prev
        : { taskId: task.taskId, answered },
    );
  };

  /**
   * 폴링이 태스크를 읽을 때마다 부른다. 진행 문구와 "이렇게 정했습니다" 를 같이 세운다.
   *
   * 둘을 한 자리에서 받는 이유는, 되묻기에 답한 뒤 이어 도는 구간을 지켜보는 것이 곧
   * 폴링이기 때문이다. 폴링 밖에서 따로 조회하면 같은 것을 두 번 묻게 된다.
   */
  const captureTaskProgress = (task: GetAgentTaskResType) => {
    setProgressTask(task);
    captureAnsweredClarification(task);
  };

  const { data: aiProviders, isLoading: isProvidersLoading } =
    useAiProviderListQuery(AGENT_CHAT_QUERY_KEY);
  /*
    서버가 내려준 목록을 그대로 쓴다.

    BE #364(운영 릴리스 #366) 이후 이 응답은 **본인이 키를 등록한 제공자만** 담는다.
    배포에 벤더 키가 없고 키를 읽는 갈래가 UserAiKeyResolver 하나뿐이라, 여기 온 것은
    전부 본인 키로 돈다 — FE 가 다시 거를 이유가 없다.

    예전에는 `models: []` 로 서버 키 벤더를 걸러냈다. 그 조건은 이제 "코드 생성 모델을
    벤더 CLI 가 정해 고를 것이 없다" 는 뜻일 뿐이라, 목록 필터로 쓰면 코딩 에이전트가
    없는 GLM 만 등록한 사용자가 아무것도 못 쓴다(#101). 기본 선택에만 쓴다.
  */
  // `?? []` 는 매 렌더 새 배열이라, 아래 기본 선택 이펙트가 끝없이 다시 돈다
  const providerOptions = useMemo(() => aiProviders?.providers ?? [], [aiProviders]);
  const canChooseProvider = providerOptions.length > 1;
  /** 쓸 수 있는 본인 키 제공자가 하나도 없다. 키를 넣기 전에는 보낼 수 없다 */
  const hasNoByokProvider = !isProvidersLoading && providerOptions.length === 0;

  /*
    제공자를 비워 보내지 않는다.

    aiProvider 를 생략하면 서버가 400 을 낸다(BE #364). 예전에는 그것이 서버 기본
    제공자 = 운영자 과금으로 이어졌고, 지금은 그 경로 자체가 없어졌다. 어느 쪽이든
    화면은 언제나 고른 제공자를 명시해서 보낸다.
  */
  useEffect(() => {
    if (providerOptions.length === 0) return;
    if (providerOptions.some((option) => option.provider === selectedProvider)) return;
    /*
      벤더 키 하나를 등록하면 벤더와 코딩 에이전트가 함께 내려온다(ANTHROPIC →
      ANTHROPIC + CLAUDE_CODE). 이 패널은 코드를 고쳐 배포까지 가는 자리라 CLI 로 도는
      쪽을 먼저 고른다 — 서버 순서대로 두면 벤더 채팅 모델이 기본이 되어, 예전부터
      쓰던 사용자에게는 말없이 실행 방식이 바뀐 것이 된다.
    */
    const preferred = providerOptions.find(isCodingAgentProvider) ?? providerOptions[0];
    setSelectedProvider(preferred.provider);
  }, [providerOptions, selectedProvider]);

  const queryClient = useQueryClient();
  const { data: serverMessages, isLoading: isMessagesLoading } = useConversationMessageListQuery(
    AGENT_CHAT_QUERY_KEY,
    conversationId ?? 0,
    // 오래 걸려 폴링을 놓은 동안에는 결과 메시지를 더 자주 확인한다. "끝나면 여기에
    // 올라옵니다"라고 안내해 놓고 15초씩 늦게 올리면 그 말이 무색해진다
    isDeployInFlight || longRunningBaseline != null,
  );
  // 기준보다 메시지가 늘었으면 결과가 도착한 것이다
  const isLongRunning =
    longRunningBaseline != null && (serverMessages?.length ?? 0) <= longRunningBaseline;

  const displayMessages = useMemo(() => {
    const merged = mergeConversationMessages(serverMessages ?? [], overlayMessages);

    /*
      "이렇게 정했습니다" 카드가 떠 있으면 같은 답을 말하는 줄을 접는다.

      본문을 보고 고르지 않는다 — 서버가 붙여 주는 `kind` 와 `taskId` 로만 찾는다
      (BE #310·#315). 카드는 새로고침하면 사라지고 이 줄은 남으므로, 지우는 게 아니라
      카드가 있는 동안만 감추는 것이다.
    */
    const coveredId = findCardCoveredMessageId(merged, answeredClarification?.taskId ?? null);
    return coveredId == null ? merged : merged.filter((m) => m.messageId !== coveredId);
  }, [serverMessages, overlayMessages, answeredClarification]);

  /*
    지난 작업의 진행 기록을 펼칠 자리. 작업마다 마지막으로 매듭지은 줄 하나다.

    지금 도는 작업은 빼고 그린다(아래 liveTaskId) — 그 기록은 대화 끝에서 실시간으로
    보이고 있어서, 위 줄에서 또 펼치면 같은 것이 두 군데 뜬다.
  */
  const taskLogAnchors = useMemo(() => findTaskLogAnchors(displayMessages), [displayMessages]);
  const compares = useMemo(() => previewCompare?.compares ?? {}, [previewCompare?.compares]);
  /** 답 메시지에 붙지 못한(아직 서버 목록에 없는) 작업의 비교 */
  const unanchoredCompareIds = useMemo(() => {
    const anchored = new Set(taskLogAnchors.values());
    return Object.keys(compares).filter((taskId) => !anchored.has(taskId));
  }, [compares, taskLogAnchors]);
  const renderCompare = (taskId: string) => {
    const compare = compares[taskId];
    if (!compare || !previewCompare) return null;
    return (
      <PreviewCompareCard
        key={`compare-${taskId}`}
        compare={compare}
        canDecide={canDecidePreviewCompare}
        onKeep={() => previewCompare.onKeep(taskId)}
        onRevert={() => previewCompare.onRevert(taskId)}
      />
    );
  };
  const pollAbortRef = useRef<AbortController | null>(null);

  /*
    태스크가 끝난 뒤에 생기는 승인을 놓치지 않는다.

    태스크 종료 시점에 한 번 묻는 것만으로는 그보다 늦게 생기는 승인을 못 잡는다.
    계속 지켜보면 언제 생기든 다음 주기에 걸린다.

    대화 ID 가 실린 승인만 걸린다. 화면 쪽에서 시작한 것(도메인 해제 등)은 그 값이
    없어 승인 화면에서 눌러야 한다. 범위를 넓혀 잡으려 하면 다른 대화의 승인이 뜨던
    예전 문제로 돌아가므로 넓히지 않는다.

    이미 결정한 것은 뺀다 — 서버가 상태를 바꾸기 전에 한 번 더 조회가 돌면 방금 누른
    카드가 잠깐 되살아나고, 그 사이 두 번 누를 수 있다.
  */
  const { data: watchedApprovalId } = useConversationPendingApprovalQuery(
    AGENT_CHAT_QUERY_KEY,
    projectId,
    conversationId,
  );
  const decidedApprovalIdsRef = useRef<Set<number>>(new Set());
  const visibleApprovalId =
    pendingApprovalId ??
    (watchedApprovalId != null && !decidedApprovalIdsRef.current.has(watchedApprovalId)
      ? watchedApprovalId
      : null);

  const { data: pendingApproval } = useApprovalDetailQuery(AGENT_CHAT_QUERY_KEY, visibleApprovalId);
  const activeApproval = pendingApproval?.status === 'PENDING' ? pendingApproval : null;

  // 대화를 열거나 바꿀 때 미결 승인을 서버에서 복원한다.
  //
  // taskId로 복원하면 안 된다 — taskId는 메시지 생성 응답에만 실려 오고 메모리에만 남아서,
  // 새로고침하면 사라진다. 그러면 승인은 PENDING인데 카드가 없어 결정할 방법이 없어진다.
  // 승인 목록에는 conversationId·taskId·input이 다 들어 있으므로 이쪽으로 찾는다.
  useEffect(() => {
    // 대화가 바뀌면 초기화한다. 남겨두면 다른 대화의 질문에 답을 보내게 된다
    setAwaitingInput(null);
    setLongRunningBaseline(null);
    setRetryableTask(null);
    setRunningTaskId(null);
    setAnsweredClarification(null);

    if (conversationId == null) {
      setPendingApprovalId(null);
      return;
    }

    let cancelled = false;
    void (async () => {
      try {
        const approvals = await getProjectApprovalList(projectId);
        // 반드시 conversationId로 거른다. 프로젝트 단위로 찾으면 conversationId가 null인
        // 고아 스캐폴딩 승인이 잡혀서, 다른 대화의 승인 카드가 뜨던 문제가 재현된다
        const pending = approvals.find(
          (approval) => approval.status === 'PENDING' && approval.conversationId === conversationId,
        );
        if (!cancelled) setPendingApprovalId(pending?.approvalId ?? null);
      } catch {
        // 복원에 실패하면 승인 없음으로 둔다 — 없는 승인을 띄우는 것보다 낫다
        if (!cancelled) setPendingApprovalId(null);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [conversationId, projectId]);

  /*
    보내지 못한 낙관적 말풍선을 걷어낸다.

    오버레이만 비우면 되는 게 아니다. `onMutate` 는 세션 저장소에도 함께 적어둔다 —
    새로고침해도 방금 적은 말이 남아 있게 하려는 것이다. 그래서 거기서도 지워야 하고,
    빠뜨리면 **서버에 없는 말풍선이 새로고침할 때 되살아난다.** 적어둔 자리가 둘이니
    지우는 자리도 둘이다.
  */
  const discardUnsentMessage = useCallback(
    (context: { userMessage: ConversationMessage; draftConversationId: number } | undefined) => {
      if (!context) return;

      const { userMessage, draftConversationId } = context;
      setOverlayMessages((prev) => {
        const next = prev.filter((message) => message.messageId !== userMessage.messageId);
        writeSessionMessages(draftConversationId, next);
        return next;
      });
    },
    [],
  );

  /*
    새로고침으로 날아간 입력을 되돌린다.

    배포로 조각이 사라지면 화면이 새로고침되는데(자동이든 배너 버튼이든) 그때 적던 말이
    사라진다. 맡겨 둔 값이 **이 자리의 것일 때만** 한 번 되돌린다.

    입력창이 비어 있을 때만 넣는다. 사용자가 이미 다시 적기 시작했다면 그 말이 더 최신이고,
    덮어쓰면 방금 친 글자를 잃는다.

    `takeComposerDraft` 가 읽는 즉시 지우므로 같은 말이 두 번 나타나지 않는다. 대화를 옮겨
    다닐 때마다 돌아보지만, 자리가 맞지 않으면 아무 일도 하지 않는다.
  */
  useEffect(() => {
    if (!canRestoreDraft) return;
    const restored = takeComposerDraft({ projectId, conversationId });
    if (!restored) return;

    setInput((current) => (current.trim() ? current : restored));
  }, [projectId, conversationId, canRestoreDraft]);

  const sendMessageMutation = useMutation({
    mutationFn: async (input: SendInput) => {
      const { content, pins } = readSendInput(input);
      let targetConversationId = conversationId;

      if (isNewConversation || targetConversationId === null) {
        const created = await postProjectConversationCreate(projectId);
        targetConversationId = created.conversationId;
      }

      /*
        제공자 없이는 보내지 않는다.

        비워 보내면 서버가 자기 기본 제공자(= 운영자 키)로 실행한다. 입력 잠금이
        이미 막고 있지만, 목록이 늦게 오거나 선택이 비는 순간이 한 번이라도 생기면
        그 요청은 운영자 과금으로 나간다 — 잠금과 별개로 여기서 한 번 더 끊는다.
      */
      if (!selectedProvider) {
        throw new Error('AI 제공자가 선택되지 않았습니다. 본인 AI API 키를 먼저 등록해 주세요.');
      }

      // 고치기 전 화면. 프리뷰가 떠 있고 브리지가 찍기를 알 때만 — 못 찍으면 비교 없이 보낸다
      const beforeShot = previewCompare ? await previewCompare.captureBeforeSend() : null;

      const createdMessage = await postConversationMessageCreate(targetConversationId, {
        content,
        aiProvider: selectedProvider,
        // 짚은 곳은 서버에 닿은 뒤에만 칩에서 지운다(onSuccess). 400 이면 아무것도 저장되지 않는다
        ...(pins.length ? { pins } : {}),
      });
      // 서버가 받았다. 작업이 끝날 때까지 기다리지 않고 칩을 비운다 — 남겨 두면 다음 메시지에 또 붙는다
      if (pins.length) onPreviewPinsSent?.();

      const taskId = createdMessage.taskId?.trim() || '';
      if (!taskId) {
        return {
          conversationId: targetConversationId,
          task: null,
          taskId: '',
          pendingApprovalId: null,
        };
      }

      rememberConversationTaskId(targetConversationId, taskId);
      setRunningTaskId(taskId);
      onConversationActivity?.(targetConversationId);
      if (beforeShot) previewCompare?.onStarted(taskId, beforeShot);

      const sessionMessages = readSessionMessages(targetConversationId);
      const lastUserIndex = [...sessionMessages]
        .map((message, index) => ({ message, index }))
        .reverse()
        .find(({ message }) => message.role === 'user' && message.content === content)?.index;
      if (lastUserIndex != null) {
        const nextMessages = sessionMessages.map((message, index) =>
          index === lastUserIndex ? { ...message, taskId } : message,
        );
        writeSessionMessages(targetConversationId, nextMessages);
      }

      pollAbortRef.current?.abort();
      const controller = new AbortController();
      pollAbortRef.current = controller;
      const task = await pollAgentTask(taskId, {
        signal: controller.signal,
        onProgress: captureTaskProgress,
      });
      previewCompare?.onSettled(taskId, task.status);

      const pendingApprovalId = await resolvePendingApprovalId(
        task,
        projectId,
        targetConversationId,
      );

      return {
        conversationId: targetConversationId,
        task,
        taskId,
        pendingApprovalId,
      };
    },
    onMutate: (input) => {
      const { content, pinLabels } = readSendInput(input);
      const draftConversationId = conversationId ?? 0;
      const userMessage = createLocalMessage(draftConversationId, 'user', content, { pins: pinLabels });
      setOverlayMessages((prev) => {
        const next = [...mergeConversationMessages(serverMessages ?? [], prev), userMessage];
        writeSessionMessages(draftConversationId, next);
        return next;
      });
      setInput('');
      setIsAssistantReplying(true);
      setLongRunningBaseline(null);
      setRetryableTask(null);
      // 앞선 실행의 문구가 남아 있으면 새 요청이 그 상태인 것처럼 보인다
      setProgressTask(null);
      // 새 요청은 새 태스크다. 앞 태스크의 결정을 남기면 이번에 그렇게 정한 것처럼 읽힌다
      setAnsweredClarification(null);
      return { content, userMessage, draftConversationId };
    },
    onSuccess: (result, _input, context) => {
      const targetConversationId = result.conversationId;

      if (context?.userMessage && context.draftConversationId !== targetConversationId) {
        migrateSessionMessages(context.draftConversationId, targetConversationId);
      }

      const pendingApprovalId = result.task?.pendingApprovalId ?? result.pendingApprovalId ?? null;
      setPendingApprovalId(pendingApprovalId);
      setRetryableTask(isRetryableFailure(result.task) ? result.task : null);
      // 에이전트가 되물었으면 다음 입력은 새 요청이 아니라 그 답이다
      setAwaitingInput(toAwaitingInput(result.task, result.taskId));

      // 어시스턴트 답변을 task.summary 로 직접 만들지 않는다. 서버가 같은 사건을
      // chat_messages 에 이미 적어두는데 문구가 달라서(요약 전문 vs 짧은 안내) 병합에
      // 걸리지 않고 두 벌로 보였다. 새로고침하면 서버 것만 남아 하나로 줄던 게 그 증거다.
      // 사용자 메시지는 오버레이에 남겨 둔다 — 서버 목록이 도착하면 본문이 같아 병합된다.
      const sessionMessages = readSessionMessages(targetConversationId);
      setOverlayMessages(sessionMessages);

      if (isNewConversation || conversationId === null) {
        onConversationCreated(targetConversationId);
      }

      if (result.taskId) {
        rememberConversationTaskId(targetConversationId, result.taskId);
      }

      void queryClient.invalidateQueries({
        queryKey: ['project-conversation-list', AGENT_CHAT_QUERY_KEY, projectId],
      });
      void queryClient.invalidateQueries({
        queryKey: ['conversation-message-list', AGENT_CHAT_QUERY_KEY, targetConversationId],
      });

      if (!result.task && context?.userMessage) {
        console.warn('[agent] message created without taskId', {
          conversationId: targetConversationId,
          taskId: result.taskId,
        });
        setAlertMessage('메시지는 저장됐지만 작업이 시작되지 않았습니다. 다시 요청해 주세요.');
      }

      setIsAssistantReplying(false);
      setProgressTask(null);
      setRunningTaskId(null);
      onConversationActivity?.(targetConversationId);
    },
    onError: (error, input, context) => {
      const { content } = readSendInput(input);
      /*
        상한까지 기다렸지만 작업은 아직 돈다 — 실패가 아니다. 오류 알림을 띄우면
        성공할 작업을 실패로 오해하게 된다. 조용히 알리고 물러난다. 결과는 서버가
        채팅에 적고 메시지 목록 폴링이 가져온다.
      */
      if (error instanceof AgentPollTimeoutError) {
        setIsAssistantReplying(false);
        setProgressTask(null);
        setRunningTaskId(null);
        setLongRunningBaseline(serverMessages?.length ?? 0);
        return;
      }

      if (error instanceof DOMException && error.name === 'AbortError') {
        setIsAssistantReplying(false);
        setProgressTask(null);
        setRunningTaskId(null);
        return;
      }

      // 동시 실행 상한은 정상 경로다 — 서버가 "지금은 자리가 없다"고 알려준 것이라
      // 로그에 남길 고장이 아니다
      if (!isActiveRunLimitError(error)) {
        console.error('[agent] send/poll failed', error);
      }

      showApiError(error);
      // GitHub App 권한이 원인이면 여기서 설정 진입점을 띄운다. 문구만 보여주면
      // 사용자가 GitHub 설정까지 스스로 찾아가야 한다
      dispatchApiErrorAction(error);

      /*
        적은 말을 돌려줄지는 "서버가 이 메시지를 받았는가" 에 달렸다 — 판단은
        `shouldReturnInputToUser` 에 적어 뒀다.

        돌려줄 때는 낙관적 말풍선도 함께 걷어낸다. 입력창에 말이 돌아왔는데 같은 말이
        말풍선으로도 남아 있으면 보낸 것인지 아닌지 알 수 없게 된다.
      */
      if (shouldReturnInputToUser(error, conversationId != null)) {
        setInput(content);
        discardUnsentMessage(context);
      }

      setIsAssistantReplying(false);
      setProgressTask(null);
      setRunningTaskId(null);
    },
  });

  const decideApprovalMutation = useMutation({
    mutationFn: async ({
      approvalId,
      action,
      taskId,
      payload,
      rejectOption,
    }: {
      approvalId: number;
      action: 'approve' | 'reject';
      taskId: string | null;
      payload?: Record<string, string>;
      rejectOption?: RejectOption['option'];
    }) => {
      if (action === 'approve') {
        await postApprovalApprove(approvalId, payload);
      } else {
        await postApprovalReject(approvalId, rejectOption);
      }

      /*
        작업에 묶이지 않은 승인(서버·DB 생성 — 서버가 taskId 없이 만든다)은 결정을 보내면 끝이다.
        이어 달릴 작업이 없고, 실제 생성은 워커가 비동기로 돌린다. 예전에는 여기서도 작업 ID 를
        요구해, 새로고침했거나 다른 창에서 연 대화에서는 "작업 ID 를 찾지 못했습니다" 만 뜨고 승인을
        보낼 수 없었다(작업 ID 는 이 창의 메모리에만 있다)
      */
      if (!taskId) {
        return { task: null, pendingApprovalId: null, decidedApprovalId: approvalId };
      }

      pollAbortRef.current?.abort();
      const controller = new AbortController();
      pollAbortRef.current = controller;
      rememberConversationTaskId(conversationId ?? 0, taskId);
      setRunningTaskId(taskId);
      const task = await pollAgentTask(taskId, {
        signal: controller.signal,
        onProgress: captureTaskProgress,
        until: (nextTask) => {
          const stillSameApproval =
            nextTask.pendingApprovalId === approvalId &&
            APPROVAL_WAIT_STATUSES.has(nextTask.status);
          if (stillSameApproval) return false;
          return SETTLED_AGENT_TASK_STATUSES.has(nextTask.status);
        },
      });
      previewCompare?.onSettled(taskId, task.status);
      const nextPendingApprovalId = await resolvePendingApprovalId(task, projectId, conversationId);
      const pendingApprovalId = nextPendingApprovalId === approvalId ? null : nextPendingApprovalId;

      return { task, pendingApprovalId, decidedApprovalId: approvalId };
    },
    onMutate: ({ approvalId }) => {
      // 누른 즉시 적어 둔다. 감시 조회가 서버 상태보다 먼저 한 번 더 돌면 방금 누른
      // 카드가 되살아나는데, 그 사이 두 번 누르면 같은 승인을 두 번 보내게 된다
      decidedApprovalIdsRef.current.add(approvalId);
      setIsAssistantReplying(true);
      setLongRunningBaseline(null);
      setRetryableTask(null);
      // 앞선 실행의 문구가 남아 있으면 새 요청이 그 상태인 것처럼 보인다
      setProgressTask(null);
      setPendingApprovalId(null);
    },
    onSuccess: ({ task, pendingApprovalId }) => {
      const targetConversationId = conversationId;
      if (targetConversationId == null) return;

      if (task) rememberConversationTaskId(targetConversationId, task.taskId);

      // 찾았으면 띄운다. 태스크가 끝났어도 승인이 남아 있으면 사용자가 눌러야 할 것이다
      setPendingApprovalId(pendingApprovalId);
      setRetryableTask(isRetryableFailure(task) ? task : null);
      // 승인 뒤 이어 달리다 되물을 수도 있다
      setAwaitingInput(task ? toAwaitingInput(task, task.taskId) : null);

      // 태스크가 끝났으면 게이트 안내와 결과가 서버에 기록돼 있다.
      // 로컬 임시 메시지를 덧붙이면 곧 도착할 서버 메시지와 겹치므로 오버레이를 비우고
      // 서버 목록을 단일 출처로 삼는다 (기존 메시지는 그대로 남아 화면이 비지 않는다)
      setOverlayMessages([]);
      writeSessionMessages(targetConversationId, []);

      void queryClient.invalidateQueries({ queryKey: ['project-approval-list'] });
      // 승인은 서버 쪽 상태를 바꾼다 — 결정 뒤 화면에 남아 있는 옛 값을 걷어낸다.
      // 메시지: 게이트 안내와 결과가 서버에 기록되므로 다시 읽어야 이력이 보인다
      // 저장소 설정·프로젝트: REPOSITORY_BINDING 승인이 저장소를 붙인다
      void queryClient.invalidateQueries({
        queryKey: ['conversation-message-list', AGENT_CHAT_QUERY_KEY, targetConversationId],
      });
      void queryClient.invalidateQueries({ queryKey: ['project-repository-settings'] });
      void queryClient.invalidateQueries({ queryKey: ['project-detail'] });
      // DEPLOYMENT 승인이면 이 시점부터 배포가 돈다. 개요를 다시 읽어야 IN_PROGRESS 를
      // 보고 폴링이 켜지고, 그래야 웹훅이 나중에 붙이는 완료 안내를 받는다
      void queryClient.invalidateQueries({ queryKey: ['project-overview'] });
      setIsAssistantReplying(false);
      setProgressTask(null);
      setRunningTaskId(null);
      onConversationActivity?.(targetConversationId);
    },
    onError: (error, variables) => {
      // onMutate에서 낙관적으로 감췄던 승인을 되돌린다 — 실패했으면 아직 대기 중이다.
      // 다만 방치 승인은 서버가 TTL로 CANCELLED 처리하므로(409) 상태를 다시 읽는다.
      // PENDING이면 카드가 돌아오고, 이미 닫혔으면 사라진다
      setPendingApprovalId(variables.approvalId);
      void queryClient.invalidateQueries({ queryKey: ['approval-detail'] });

      /*
        동시 실행 상한이면 승인이 서버에 닿지 않았다 — 카드는 PENDING 그대로이고 다시
        누르면 된다. onMutate 가 "이미 결정했다"고 적어둔 것을 지워야 한다. 남겨두면
        `pendingApprovalId` 가 다른 경로로 비는 순간(다음 메시지의 onSuccess 등) 감시
        조회가 이 카드를 다시 띄우지 못해, PENDING 인 승인에 손댈 길이 없어진다.
      */
      if (isActiveRunLimitError(error)) {
        decidedApprovalIdsRef.current.delete(variables.approvalId);
      }

      /*
        상한까지 기다렸지만 작업은 아직 돈다 — 실패가 아니다. 오류 알림을 띄우면
        성공할 작업을 실패로 오해하게 된다. 조용히 알리고 물러난다. 결과는 서버가
        채팅에 적고 메시지 목록 폴링이 가져온다.
      */
      if (error instanceof AgentPollTimeoutError) {
        setIsAssistantReplying(false);
        setProgressTask(null);
        setRunningTaskId(null);
        setLongRunningBaseline(serverMessages?.length ?? 0);
        return;
      }

      if (error instanceof DOMException && error.name === 'AbortError') {
        setIsAssistantReplying(false);
        setProgressTask(null);
        setRunningTaskId(null);
        return;
      }

      showApiError(error);
      setIsAssistantReplying(false);
      setProgressTask(null);
      setRunningTaskId(null);
      // 서버가 코드로 원인을 알려줬으면 그것으로 바로 진입점을 띄운다
      if (!dispatchApiErrorAction(error)) {
        // 코드가 없으면 예전 방식으로 — 저장소 연결 승인은 서버가 GitHub 을 호출하므로
        // 사용자 정보를 다시 읽어 재인증이 필요한지 확인한다
        void refreshUserInfoInBackground();
      }
    },
  });

  /**
   * 에이전트 질문에 대한 답을 제출한다.
   *
   * 새 메시지가 아니라 `POST /agent/tasks/{taskId}/input` 으로 보낸다 — 서버는 이 값을
   * 받아 멈춰 있던 태스크를 그 자리에서 이어 달리게 한다(WAITING_INPUT → QUEUED).
   * 새 메시지로 보내면 새 태스크가 생기고 원래 태스크는 영영 멈춰 있는다.
   *
   * 서버는 이 답을 채팅에 남기지 않는다(이벤트만 남긴다). 그래서 여기서 화면에 얹어
   * 준다 — 안 그러면 대화가 "질문 → (공백) → 결과" 로 읽힌다.
   */
  const submitInputMutation = useMutation({
    mutationFn: async ({ taskId, value }: { taskId: string; value: string }) => {
      await postAgentTaskInput(taskId, { value });
      setRunningTaskId(taskId);

      /*
        답이 닿자마자 대화를 다시 읽는다.

        서버가 답을 대화에 남기므로(#305) 화면이 그것을 그대로 쓰면 되는데, 메시지 목록은
        기본 15초 주기라 그냥 두면 **답한 뒤 최대 15초 동안 자기가 뭘 보냈는지 화면에서
        사라진다.** 폴링이 끝난 뒤(=작업이 다 끝난 뒤) 무효화하는 것으로는 늦다 — 그
        사이가 몇 분이다.
      */
      if (conversationId != null) {
        void queryClient.invalidateQueries({
          queryKey: ['conversation-message-list', AGENT_CHAT_QUERY_KEY, conversationId],
        });
      }

      pollAbortRef.current?.abort();
      const controller = new AbortController();
      pollAbortRef.current = controller;
      const task = await pollAgentTask(taskId, {
        signal: controller.signal,
        onProgress: captureTaskProgress,
      });

      const pendingApprovalId = await resolvePendingApprovalId(task, projectId, conversationId);
      return { task, taskId, pendingApprovalId };
    },
    onMutate: () => {
      /*
        답을 말풍선으로 미리 얹지 않는다.

        예전에는 여기서 사용자 메시지를 하나 만들어 붙였다. 서버가 답을 대화에 안 남기던
        때라 그러지 않으면 대화가 "질문 → (공백) → 결과" 로 읽혔기 때문이다. 지금은 서버가
        남긴다(#305) — 그런데 문구가 다르고("답변을 반영해 작업을 이어갑니다: X") role 도
        달라서 병합에 안 걸린다. 그대로 두면 같은 답이 두 줄로 보인다.

        서술은 서버 하나가 소유한다는 이 파일의 규칙을 그대로 따른다. 대신 답이 닿는 즉시
        대화를 다시 읽어(mutationFn 참고) 빈 구간을 짧게 만든다.
      */
      // 답이 서버에 닿지도 못하는 경우가 있다(동시 실행 상한). 그때 폼을 되살리려면
      // 무엇을 묻고 있었는지가 필요한데, 아래에서 비우고 나면 그 값이 없다
      const previousAwaitingInput = awaitingInput;

      setInput('');
      setIsAssistantReplying(true);
      setLongRunningBaseline(null);
      setRetryableTask(null);
      setProgressTask(null);
      // 답을 보냈으니 대기 상태를 푼다. 이어 달리다 또 물으면 onSuccess 가 다시 세운다
      setAwaitingInput(null);

      return { previousAwaitingInput };
    },
    onSuccess: ({ task, taskId, pendingApprovalId }) => {
      if (conversationId == null) return;

      rememberConversationTaskId(conversationId, taskId);
      setPendingApprovalId(pendingApprovalId);
      setAwaitingInput(toAwaitingInput(task, task.taskId));
      setRetryableTask(isRetryableFailure(task) ? task : null);

      void queryClient.invalidateQueries({
        queryKey: ['conversation-message-list', AGENT_CHAT_QUERY_KEY, conversationId],
      });
      void queryClient.invalidateQueries({ queryKey: ['project-approval-list'] });
      void queryClient.invalidateQueries({ queryKey: ['project-detail'] });
      setIsAssistantReplying(false);
      setProgressTask(null);
      setRunningTaskId(null);
      onConversationActivity?.(conversationId);
    },
    onError: (error, variables, context) => {
      setIsAssistantReplying(false);
      setProgressTask(null);
      setRunningTaskId(null);

      if (error instanceof DOMException && error.name === 'AbortError') return;

      // 상한까지 기다렸지만 아직 도는 중 — 실패가 아니다. 답은 이미 서버가 받았다
      if (error instanceof AgentPollTimeoutError) {
        setLongRunningBaseline(serverMessages?.length ?? 0);
        return;
      }

      /*
        다시 보내면 안 되는 실패가 있다 — 판단은 `shouldResendClarificationAsMessage` 에
        적어 뒀다. 그때는 묻고 있던 질문을 되살려 두고(폼을 닫지 않는다) 적은 말을 돌려준
        뒤 안내만 한다. 답은 아직 갈 곳이 있다.
      */
      if (!shouldResendClarificationAsMessage(error)) {
        setInput(variables.value);
        setAwaitingInput(context?.previousAwaitingInput ?? null);
        showApiError(error);
        return;
      }

      /*
        태스크가 더 이상 입력을 기다리지 않으면(취소됐거나 만료) 서버가 400·404 를 준다.
        그때는 사용자가 적은 말을 잃지 않도록 평범한 메시지로 다시 보낸다 — 답이 갈 곳이
        없어졌다고 사용자에게 되돌려주면 같은 말을 두 번 적게 된다.
      */
      setAwaitingInput(null);
      sendMessageMutation.mutate(variables.value);
    },
  });

  /**
   * 실패한 작업을 이어서 다시 돌린다.
   *
   * 서버는 저장된 plan 의 실패한 스텝부터 재개한다 — 요청을 처음부터 다시 보내는 것과
   * 다르다. 재시도가 등록되면(202) 태스크가 다시 큐에 들어가므로 같은 taskId 를 계속
   * 폴링하면 된다.
   */
  const retryMutation = useMutation({
    mutationFn: async (taskId: string) => {
      await postAgentTaskRetry(taskId);
      setRunningTaskId(taskId);

      pollAbortRef.current?.abort();
      const controller = new AbortController();
      pollAbortRef.current = controller;
      const task = await pollAgentTask(taskId, {
        signal: controller.signal,
        onProgress: captureTaskProgress,
      });

      const pendingApprovalId = await resolvePendingApprovalId(task, projectId, conversationId);
      return { task, taskId, pendingApprovalId };
    },
    onMutate: () => {
      // 재시도 자체가 상한에 막힐 수 있다. 그때 카드를 되살리려면 원래 값이 필요하다
      const previousRetryableTask = retryableTask;

      setRetryableTask(null);
      setIsAssistantReplying(true);
      setLongRunningBaseline(null);
      setProgressTask(null);

      return { previousRetryableTask };
    },
    onSuccess: ({ task, taskId, pendingApprovalId }) => {
      if (conversationId == null) return;

      rememberConversationTaskId(conversationId, taskId);
      setPendingApprovalId(pendingApprovalId);
      setAwaitingInput(toAwaitingInput(task, task.taskId));
      // 또 실패하면 카드를 다시 띄운다. 남은 시도 횟수가 줄어든 채로 온다
      setRetryableTask(isRetryableFailure(task) ? task : null);

      void queryClient.invalidateQueries({
        queryKey: ['conversation-message-list', AGENT_CHAT_QUERY_KEY, conversationId],
      });
      void queryClient.invalidateQueries({ queryKey: ['project-approval-list'] });
      void queryClient.invalidateQueries({ queryKey: ['project-detail'] });
      setIsAssistantReplying(false);
      setProgressTask(null);
      setRunningTaskId(null);
      onConversationActivity?.(conversationId);
    },
    onError: (error, taskId, context) => {
      setIsAssistantReplying(false);
      setProgressTask(null);
      setRunningTaskId(null);

      if (error instanceof DOMException && error.name === 'AbortError') return;

      if (error instanceof AgentPollTimeoutError) {
        setLongRunningBaseline(serverMessages?.length ?? 0);
        return;
      }

      /*
        동시 실행 상한은 아래 409 와 다르다. 재시도가 막힌 것이 아니라 **지금 자리가 없을
        뿐**이고 남은 시도 횟수도 그대로다 — 진행 중인 작업이 끝나면 같은 버튼이 통한다.
        그래서 이쪽만 카드를 되살린다.
      */
      if (isActiveRunLimitError(error)) {
        setRetryableTask(context?.previousRetryableTask ?? null);
        showApiError(error);
        return;
      }

      /*
        409 는 정상 경로다. `retryable` 은 읽는 시점에 따라 잠깐 낡을 수 있어서(서버가
        그렇게 밝혀 두었다), 버튼을 눌렀을 때 이미 재시도가 막혀 있을 수 있다 — 승인이
        새로 생겼거나 시도 횟수를 다 썼거나. 그때는 서버 문구를 그대로 보여주고 카드를
        되살리지 않는다. 다시 눌러도 같은 결과라 버튼을 남기면 사용자만 헛돈다.
      */
      showApiError(error);
      void queryClient.invalidateQueries({ queryKey: ['project-approval-list'] });
      // 승인이 생겨서 막혔을 수 있다 — 그 카드를 띄워 주면 사용자가 나아갈 길이 생긴다
      void (async () => {
        try {
          const approvals = await getProjectApprovalList(projectId);
          const pending = approvals.find(
            (approval) =>
              approval.status === 'PENDING' &&
              (approval.taskId === taskId ||
                (conversationId != null && approval.conversationId === conversationId)),
          );
          if (pending) setPendingApprovalId(pending.approvalId);
        } catch {
          // 못 찾으면 그냥 둔다 — 없는 승인을 띄우는 것보다 낫다
        }
      })();
    },
  });

  /**
   * 도는 작업을 멈춘다.
   *
   * 서버는 태스크를 CANCELLED 로 닫고 **딸린 PENDING 승인도 함께 취소한다** — 그래서
   * 승인 카드가 남아 있으면 안 된다. 그리고 "작업을 취소했습니다."를 채팅에 남기므로
   * 여기서 따로 메시지를 만들지 않는다.
   *
   * 확인 대화상자는 두지 않았다. 되돌릴 수 없는 것도, 돈이 드는 것도 아니고 — 다시
   * 보내면 그만이다. 잘못 보낸 걸 알아챈 사용자를 한 번 더 붙잡을 이유가 없다.
   */
  /*
    새로고침하면 진행 중이던 태스크를 통째로 잊는다.

    화면은 그 기억을 메모리에만 들고 있어서, 페이지를 다시 열면 답을 기다리던 질문도
    취소 버튼도 사라진다. 그러면 그 태스크는 **영원히 대기로 남는다** — 새로 적은 글은
    새 태스크가 되고, 원래 것은 아무도 못 건드린다. 되묻기가 생기면서 이 자리에 설 일이
    많아졌다.

    그래서 마운트할 때 서버에 묻는다. 서버는 안 끝난 것만 주므로 받은 것만 믿으면 되고,
    낡은 폼이 뜰 걱정이 없다.

    실패해도 조용히 넘어간다 — 복구는 있으면 좋은 것이지, 없다고 화면을 막을 일이 아니다.
  */
  useEffect(() => {
    if (conversationId == null) return;
    let cancelled = false;

    void (async () => {
      try {
        const active = await getConversationActiveTask(conversationId);
        if (cancelled || !active) return;

        const task = await getAgentTask(active.taskId);
        if (cancelled) return;

        rememberConversationTaskId(conversationId, task.taskId);
        setRunningTaskId(task.taskId || null);
        setAwaitingInput(toAwaitingInput(task, task.taskId));
        // 새로고침해도 무엇을 정했는지는 남아 있어야 한다 — 서버가 들고 있는 기록이라
        // 다시 물으면 그대로 온다
        captureAnsweredClarification(task);

        /*
          아직 도는 중이면 지켜보는 것까지 되살린다.

          예전에는 태스크 ID 와 되묻기만 되살리고 **진행 표시는 안 세웠다.** 그런데
          진행 스켈레톤도 이벤트 스트림도 `isAssistantReplying` 이 켜져 있어야 뜬다
          (스트림 훅의 `enabled` 가 그 값이다). 그래서 작업이 도는 중에 새로고침하거나
          화면을 옮겼다 돌아오면 **단계 막대도 경과 시간도 통째로 사라졌다.**

          "진행 중인지 오류인지 알 수가 없다" 는 것이 이 표시를 만든 이유인데, 화면을
          한 번 옮기면 그 상태로 되돌아갔다. 게다가 입력창까지 열려 있어서, 도는 작업
          위에 새 요청을 겹쳐 보낼 수 있었다.

          끝난 것에는 켜지 않는다. 서버가 안 끝난 태스크만 주지만 그중에는 사람 결정을
          기다리는 것(WAITING_*)도 있고, 그건 "도는 중" 이 아니라 "네 차례" 다 —
          스켈레톤을 띄우면 기다리라는 뜻이 되어 반대로 읽힌다.
        */
        if (SETTLED_AGENT_TASK_STATUSES.has(task.status)) return;

        setIsAssistantReplying(true);
        captureTaskProgress(task);

        pollAbortRef.current?.abort();
        const controller = new AbortController();
        pollAbortRef.current = controller;

        const settled = await pollAgentTask(task.taskId, {
          signal: controller.signal,
          onProgress: captureTaskProgress,
        });
        if (cancelled) return;

        const pendingApprovalId = await resolvePendingApprovalId(
          settled,
          projectId,
          conversationId,
        );
        if (cancelled) return;

        setPendingApprovalId(pendingApprovalId);
        setAwaitingInput(toAwaitingInput(settled, settled.taskId));
        setRetryableTask(isRetryableFailure(settled) ? settled : null);
        setIsAssistantReplying(false);
        setProgressTask(null);
        setRunningTaskId(null);

        // 끝나는 사이 서버가 대화에 적은 결과를 가져온다
        void queryClient.invalidateQueries({
          queryKey: ['conversation-message-list', AGENT_CHAT_QUERY_KEY, conversationId],
        });
        void queryClient.invalidateQueries({ queryKey: ['project-approval-list'] });
      } catch (error) {
        // 못 되살려도 대화는 그대로 쓸 수 있다. 다만 켜 둔 진행 표시는 반드시 끈다 —
        // 안 끄면 끝난 작업이 영영 "작업 중" 으로 남는다
        setIsAssistantReplying(false);
        setProgressTask(null);

        /*
          상한까지 기다렸는데 아직 도는 중이면 실패가 아니다. 결과는 서버가 채팅에 적고
          메시지 목록 폴링이 가져오므로, 다른 경로와 같은 안내로 넘긴다.
        */
        if (error instanceof AgentPollTimeoutError) {
          setRunningTaskId(null);
          setLongRunningBaseline(serverMessages?.length ?? 0);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
    /*
      대화가 바뀔 때와 바깥이 다시 물어보라고 할 때만 돈다.

      본문이 쓰는 나머지(`captureTaskProgress`·`projectId`·`queryClient`·메시지 수)를
      의존성에 넣으면 렌더마다 effect 가 다시 돈다 — 특히 메시지 수는 폴링이 2초마다
      바꾸므로, 그때마다 복원 조회와 폴링이 새로 시작된다. 같은 태스크를 여러 번
      지켜보게 되고 abort 가 서로를 끊는다.
    */
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conversationId, restoreToken]);

  const cancelTaskMutation = useMutation({
    mutationFn: (taskId: string) => deleteAgentTask(taskId),
    onSuccess: () => {
      // 로컬 폴링을 끊는다. mutationFn 이 아니라 여기서 끊는 이유는, 서버가 실제로
      // 받아들인 뒤에 멈춰야 "화면만 멈추고 작업은 계속 도는" 상태가 안 생기기 때문이다
      pollAbortRef.current?.abort();
      setIsAssistantReplying(false);
      setProgressTask(null);
      setRunningTaskId(null);
      setLongRunningBaseline(null);
      setRetryableTask(null);
      setAwaitingInput(null);
      setAnsweredClarification(null);
      // 서버가 딸린 승인도 함께 취소했다 — 카드를 남기면 이미 닫힌 승인을 누르게 된다
      setPendingApprovalId(null);

      if (conversationId != null) {
        void queryClient.invalidateQueries({
          queryKey: ['conversation-message-list', AGENT_CHAT_QUERY_KEY, conversationId],
        });
      }
      void queryClient.invalidateQueries({ queryKey: ['project-approval-list'] });
    },
    onError: (error) => {
      // 404 는 이미 끝났거나 취소된 것이다 — 사용자가 원한 결과와 같으니 조용히 정리한다
      pollAbortRef.current?.abort();
      setIsAssistantReplying(false);
      setProgressTask(null);
      setRunningTaskId(null);
      if (import.meta.env.DEV) {
        console.debug('[agent] 취소 실패 — 이미 끝난 작업일 수 있습니다', error);
      }
    },
  });

  const isSending = sendMessageMutation.isPending;
  // 세 경로 모두 mutationFn 안에서 태스크가 끝날 때까지 폴링하므로, 이 값이 참인 동안이 곧 작업 구간이다
  const isTaskInFlight =
    isSending || isAssistantReplying || submitInputMutation.isPending || retryMutation.isPending;
  const isInputLocked = hasNoByokProvider || isTaskInFlight;

  /*
    키가 없어 입력을 막은 것은 작업이 아니다. 예전에는 입력 잠금을 그대로 썼는데, 그러면 키를
    등록하지 않은 사용자의 프로젝트 화면이 "에이전트 작업이 컨테이너를 쓰는 중" 으로 프리뷰 닫기를
    잠갔다(#184 로컬 실측). 그 사용자도 직접 띄운 프리뷰로 상한에 걸린다.
  */
  const isAgentTaskActive = isTaskInFlight || decideApprovalMutation.isPending;

  useEffect(() => {
    onAgentTaskActiveChange?.(isAgentTaskActive);
  }, [isAgentTaskActive, onAgentTaskActiveChange]);

  // 작업 중에 패널이 사라지면 부모가 참인 채로 남아 폴링이 멈추지 않는다
  useEffect(() => () => onAgentTaskActiveChange?.(false), [onAgentTaskActiveChange]);

  /*
    대화를 바닥에 붙여 두되, 사용자가 위로 올라가 있으면 놓아 준다.

    예전에는 목록 끝에 1px 센티널을 두고 `ref={(node) => node?.scrollIntoView(...)}`
    로 내렸다. 인라인 콜백 ref 는 렌더마다 새 함수라 React 가 매번 떼었다 다시 붙이고,
    그때마다 scrollIntoView 가 다시 돌았다. 작업 중에는 SSE 이벤트와 진행 폴링으로
    리렌더가 잦으니 **위로 올라가 읽으려 하면 곧바로 끌려 내려왔다.**

    scrollIntoView 를 버리고 컨테이너의 scrollTop 을 직접 쓴다. scrollIntoView 는
    스크롤 가능한 조상을 모두 움직일 수 있어서, 바깥 레이아웃까지 따라 움직일 여지가 있다.
  */
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);

  /** 바닥 근처인지. state 로 두면 스크롤할 때마다 리렌더가 돌아서 ref 에 담는다 */
  const isNearBottomRef = useRef(true);

  /** 높이 변화를 지켜볼 대상. 컨테이너가 아니라 그 안의 내용이 자란다 */
  const contentRef = useRef<HTMLDivElement | null>(null);

  /** 위로 올라가 있는 동안 새 내용이 생겼다 — 이때만 따라잡기 버튼을 띄운다 */
  const [hasUnseenBelow, setHasUnseenBelow] = useState(false);

  const scrollToBottom = useCallback(() => {
    const container = scrollContainerRef.current;
    if (!container) return;

    container.scrollTop = container.scrollHeight;
    isNearBottomRef.current = true;
    setHasUnseenBelow(false);
  }, []);

  /*
    지난 작업의 기록을 펼치면 바닥에서 놓아 준다.

    펼친 사람은 그 줄을 읽으려는 것이다. 바닥에 붙어 있던 채로 두면 기록이 아래로
    자라는 만큼 아래 ResizeObserver 가 바닥으로 끌어내려서, 방금 누른 줄과 기록의 앞부분이
    위로 밀려 사라진다. 다시 바닥으로 내려오면 handleScroll 이 도로 붙인다.
  */
  const releaseBottomPin = useCallback(() => {
    isNearBottomRef.current = false;
  }, []);

  const handleScroll = useCallback(() => {
    const container = scrollContainerRef.current;
    if (!container) return;

    isNearBottomRef.current = isNearBottom(container);

    // 사용자가 스스로 바닥까지 내려왔으면 따라잡기 버튼은 할 일이 없다
    if (isNearBottomRef.current) setHasUnseenBelow(false);
  }, []);

  /*
    내용이 자랄 때마다 판단한다. 바닥에 있던 사람은 계속 따라 내려가고, 위로 올라가
    있던 사람은 그 자리에 머문 채 새 내용이 있다는 것만 알게 된다.

    taskEvents 와 진행 라벨까지 의존성에 넣는 이유는, 메시지 수가 그대로인 채로
    진행 표시만 길어지는 구간이 작업 중 대부분이기 때문이다.

    useEffect 가 아니라 useLayoutEffect 다. useEffect 는 페인트가 끝난 뒤에 돌아서,
    새 내용이 한 프레임 동안 어긋난 위치로 보였다가 제자리를 찾는다. 자주 갱신되는
    화면이라 그 깜빡임이 쌓인다.
  */
  useLayoutEffect(() => {
    if (isNearBottomRef.current) {
      scrollToBottom();
      return;
    }
    setHasUnseenBelow(true);
  }, [displayMessages.length, taskEvents.length, isAssistantReplying, isSending, scrollToBottom]);

  /*
    개수는 그대로인데 높이만 자라는 경우를 따라간다.

    위 효과는 메시지·이벤트 개수가 바뀔 때만 돈다. 그런데 개수가 그대로인 채 높이만
    커지는 구간이 있다 — MessageMarkdown 이 lazy 라 Suspense 가 풀린 뒤에야 본문이
    그려지고, 이미지나 코드 블록도 늦게 올라온다. 대화를 처음 열 때가 대표적이다.

    예전 센티널은 매 렌더마다 다시 내려 줘서 이게 가려져 있었다. 그걸 걷어내자
    **대화를 새로 열면 마지막 메시지 높이만큼 위에 멈추는** 것이 드러났다(실측 183px).

    높이가 자랄 때 hasUnseenBelow 는 켜지 않는다. 위로 올라가 있는 사람에게 이건
    새 소식이 아니라 **이미 있던 내용이 뒤늦게 그려진 것**이라, 배지를 띄우면 거짓
    신호가 된다. 새 내용 알림은 위 효과가 개수로 판단한다.
  */
  useEffect(() => {
    const content = contentRef.current;
    if (!content || typeof ResizeObserver === 'undefined') return;

    const observer = new ResizeObserver(() => {
      if (!isNearBottomRef.current) return;
      scrollToBottom();
    });
    observer.observe(content);

    return () => observer.disconnect();
  }, [scrollToBottom]);

  const showMessageSkeletons = isMessagesLoading && displayMessages.length === 0;
  /** 지금 대화 끝에서 실시간으로 기록을 보여 주는 작업. 그 작업의 줄에는 펼치기를 붙이지 않는다 */
  const liveTaskId = isSending || isAssistantReplying ? runningTaskId : null;
  /*
    대화가 하나도 없는 프로젝트에서도 띄운다. 예전에는 "새 대화" 를 눌렀을 때만 떠서, 막
    만든 프로젝트에 처음 들어온 사람에게는 빈 화면만 보였다 — 가장 안내가 필요한 순간이다.
  */
  const showWelcome =
    !showMessageSkeletons &&
    (isNewConversation || conversationId == null) &&
    !isSending &&
    !isAssistantReplying &&
    displayMessages.length === 0;

  const handleSend = () => {
    const content = input.trim();
    if (!content || isInputLocked) return;
    setKeyNotice(null);

    // 내가 방금 보낸 말은 어디에 있었든 보여야 한다. 위로 올라가 읽던 중이었대도
    // 전송은 "지금 여기로 돌아가겠다"는 뜻이다
    isNearBottomRef.current = true;

    // 에이전트가 되물어 놓은 상태면 이건 새 요청이 아니라 그 질문의 답이다
    if (awaitingInputTaskId) {
      submitInputMutation.mutate({ taskId: awaitingInputTaskId, value: content });
      return;
    }

    const marks = previewPins ?? [];
    if (marks.some((mark) => mark.waiting)) return;
    sendMessageMutation.mutate(
      marks.length
        ? {
            content,
            pins: toPinPayload(marks),
            pinLabels: marks.map((mark, index) => ({ position: index + 1, label: markLabel(mark) })),
          }
        : content,
    );
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      handleSend();
    }
  };

  const handleAlertOpenChange = (open: boolean) => {
    if (open) return;
    setAlertMessage(null);
    setAlertNavigation(null);
  };

  /*
    지금 보이는 카드가 방금 결정을 보낸 그 카드인가(#173).

    결정 요청은 이어 달리는 폴링이 끝날 때까지 처리 중이다. 그 사이 승인 조회가 **다음 승인**을
    먼저 집으면 새 카드가 뜨는데, 처리 중을 그대로 넘기면 아직 누르지 않은 카드가 "처리 중"
    으로 보인다 — 이미 보낸 것처럼 읽힌다. "처리 중" 은 보낸 카드에만 쓰고, 나머지는
    `blockedReason` 으로 잠근다.
  */
  const isDecidingActiveApproval =
    decideApprovalMutation.isPending &&
    decideApprovalMutation.variables?.approvalId === activeApproval?.approvalId;

  const handleDecideApproval = (
    action: 'approve' | 'reject',
    payload?: Record<string, string>,
    rejectOption?: RejectOption['option'],
  ) => {
    if (decideApprovalMutation.isPending || isAssistantReplying || !activeApproval) {
      return;
    }

    // 없으면 작업에 묶이지 않은 승인이다 — 결정만 보낸다(위 mutationFn 참고)
    const taskId = activeApproval.taskId?.trim() || readConversationTaskId(conversationId) || null;

    decideApprovalMutation.mutate({
      approvalId: activeApproval.approvalId,
      action,
      rejectOption,
      taskId,
      payload,
    });
  };

  useEffect(() => {
    const content = initialPrompt?.trim();
    if (!content) return;

    /*
      제공자가 정해지기 전에는 보내지 않는다.

      이 이펙트는 마운트 직후에 도는데 그때 `/ai-credentials` 는 아직 오는 중이라
      `selectedProvider` 가 비어 있다. 그대로 보내면 mutation 이 "AI 제공자가 선택되지
      않았습니다" 로 끊고, 홈에서 넘어온 요청은 말없이 사라진다. 특히 **방금 만든
      프로젝트로 넘어오는 길은 언제나 이 상태다** — 목록이 캐시에 있을 리 없다.

      목록이 도착할 때까지 기다린다. 쓸 수 있는 키가 하나도 없어서 끝내 안 정해지면
      보내지 않는다 — 그 문장은 입력창에 남아 있고, 옆에 키를 등록하라는 안내가 뜬다.
    */
    if (isProvidersLoading || !selectedProvider) return;
    if (!shouldSendHomeAgentPromptOnce(content)) return;

    sendMessageMutation.mutate(content, {
      onError: () => clearHomeAgentPromptSendGuard(content),
    });
    // 홈에서 넘어온 프롬프트는 한 번만 전송한다(보낼 수 있게 된 순간에).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialPrompt, isProvidersLoading, selectedProvider]);

  useEffect(() => {
    return () => {
      pollAbortRef.current?.abort();
    };
  }, []);

  return (
    <>
      <div className="relative flex min-h-0 flex-1 flex-col">
        <div
          role="tabpanel"
          ref={scrollContainerRef}
          onScroll={handleScroll}
          className="flex min-h-0 flex-1 flex-col overflow-y-auto px-4 py-4"
        >
          <div ref={contentRef} className="flex flex-col gap-3">
            {showWelcome ? (
              <div className="rounded-xl border border-[#e2e8f0] bg-[#f8fafc] px-3.5 py-3 text-[13px] leading-relaxed text-[#475569]">
                안녕하세요! <span className="font-semibold text-[#0f172a]">{projectName}</span>{' '}
                워크스페이스입니다. 메시지를 입력하면 대화가 시작됩니다.
                {/*
                  무엇을 적어야 하는지와, 보내면 무슨 일이 일어나는지. 뒤의 것은 기본 승인
                  정책 기준이다(프로젝트를 만들면 모두 켜져 있다). 끄면 묻지 않고 진행한다.
                */}
                <p className="mt-2.5 text-[12px] font-semibold text-[#334155]">
                  이렇게 적으면 원하는 것에 가깝게 만듭니다
                </p>
                <ul className="mt-1 flex flex-col gap-0.5 text-[12px] text-[#64748b]">
                  <li>· 누가 무엇을 하는 서비스인지 — "팀원이 할 일을 나눠 맡는 앱"</li>
                  <li>· 꼭 있어야 할 기능 — 회원가입, 마감일, 검색 같은 것</li>
                  <li>· 원하는 분위기 — "차분한 남색, 카드형 목록"</li>
                </ul>
                <p className="mt-2 text-[12px] text-[#64748b]">
                  보내면 에이전트가 모르는 것은 먼저 묻고, 계획을 보여 주고 승인을 받은 뒤 만듭니다.
                  결과는 오른쪽 프리뷰에서 바로 확인할 수 있습니다.
                </p>
              </div>
            ) : null}
            {showMessageSkeletons
              ? [0, 1, 2, 3].map((item) => (
                  <AssistantReplySkeleton key={`message-skeleton-${item}`} />
                ))
              : displayMessages.map((message) => {
                  const logTaskId = taskLogAnchors.get(message.messageId) ?? null;
                  const compare = logTaskId ? compares[logTaskId] : undefined;
                  return (
                    <Fragment key={message.messageId}>
                      <MessageBubble
                        message={message}
                        logTaskId={logTaskId !== liveTaskId ? logTaskId : null}
                        onTaskLogExpand={releaseBottomPin}
                      />
                      {compare ? renderCompare(compare.taskId) : null}
                    </Fragment>
                  );
                })}
            {/* 답 메시지가 아직 오지 않은 작업의 비교는 결정할 것들 앞에 둔다 */}
            {showMessageSkeletons ? null : unanchoredCompareIds.map((taskId) => renderCompare(taskId))}
            {/*
            무엇을 정했는지. 답하는 폼이 사라진 자리를 대신하는 **읽기 전용** 기록이다.

            메시지 다음, 결정할 것들(승인·재시도) 앞에 둔다 — 이건 방금 지나온 일이고
            아래 둘은 지금 눌러야 할 일이라, 순서가 곧 읽는 순서가 된다.
          */}
            {answeredClarification ? (
              <AgentAnsweredClarificationCard
                key={answeredClarification.taskId}
                answered={answeredClarification.answered}
              />
            ) : null}
            {activeApproval ? (
              <AgentApprovalCard
                key={activeApproval.approvalId}
                approval={activeApproval}
                isBusy={isDecidingActiveApproval}
                /*
                  `handleDecideApproval` 은 `isAssistantReplying` 이면 그냥 돌아간다. 그런데
                  카드에 그 사실을 넘기지 않아서, 그동안 버튼이 **멀쩡히 활성으로 그려졌다.**
                  눌러도 아무 일도 안 일어나고 안내도 없었다(#173).

                  이 구간은 길지 않다. 승인을 보는 조회(10초 주기)가 태스크 폴링(2초, 뒤에는
                  5초)보다 먼저 승인을 집으면 생기는 틈이고, `WAITING_APPROVAL` 은 폴링을
                  멈추는 상태라 다음 주기에 곧 풀린다 — 길어야 한 주기다.

                  그래서 **보낼 수 있게 푸는 대신 잠그고 이유를 말한다.** 응답 상태를 무시하고
                  보내려면 도는 폴링을 중단시켜야 하는데, 그 중단이 일으키는 상태 되돌림과
                  경쟁하게 된다 — 조용히 무시하던 문제를 조용히 어긋나는 문제로 바꾸는 셈이다.

                  잠그는 조건은 `handleDecideApproval` 이 돌아가는 조건과 같다. 하나라도 어긋나면
                  그 틈에서 다시 조용히 무시된다. 결정을 보낸 뒤 이어 달리는 동안 뜬 새 카드도
                  여기서 잠긴다(`isDecidingActiveApproval` 참고).
                */
                blockedReason={
                  (decideApprovalMutation.isPending || isAssistantReplying) &&
                  !isDecidingActiveApproval
                    ? '진행 중인 작업 상태를 확인하는 중입니다. 곧 결정할 수 있습니다.'
                    : null
                }
                onApprove={(payload) => handleDecideApproval('approve', payload)}
                onReject={(option) => handleDecideApproval('reject', undefined, option)}
              />
            ) : null}
            {/*
            승인 카드와 같은 자리에 둔다 — 둘 다 "지금 사용자가 결정할 일"이고, 대화의
            마지막에 있어야 실패 메시지 바로 아래에서 읽힌다.
          */}
            {retryableTask ? (
              <AgentRetryCard
                key={retryableTask.taskId}
                task={retryableTask}
                isBusy={retryMutation.isPending}
                onRetry={() => retryMutation.mutate(retryableTask.taskId)}
                onDismiss={() => setRetryableTask(null)}
              />
            ) : null}
            {isSending || isAssistantReplying ? (
              <AssistantReplySkeleton
                progressLabel={describeTaskProgress(progressTask)}
                events={taskEvents}
                onCancel={
                  runningTaskId && !cancelTaskMutation.isPending
                    ? () => cancelTaskMutation.mutate(runningTaskId)
                    : undefined
                }
              />
            ) : null}
          </div>
        </div>

        {/*
          위로 올라가 읽는 동안 작업이 끝나도 모르면, 고쳐 놓은 스크롤이 도리어 불편해진다.
          따라잡을 길을 하나 둔다 — 누르기 전에는 화면을 건드리지 않는다.
        */}
        {hasUnseenBelow ? (
          <button
            type="button"
            onClick={scrollToBottom}
            className="absolute bottom-4 left-1/2 z-10 -translate-x-1/2 rounded-full border border-[#e2e8f0] bg-white px-3.5 py-1.5 text-[12px] font-medium text-[#0f172a] shadow-[0_4px_12px_rgba(15,23,42,0.12)] transition hover:bg-[#f8fafc]"
          >
            ↓ 새 진행 상황
          </button>
        ) : null}
      </div>

      <footer className="border-t border-[#f1f5f9] p-3">
        {/*
          지금 적는 말이 새 요청이 아니라 위 질문의 답이라는 것을 알린다. 이 표시가 없으면
          사용자는 평소처럼 말을 걸었다고 생각하는데, 실제로는 멈춰 선 작업이 이어 달린다
        */}
        {isLongRunning ? (
          /*
            실패 알림(모달)이 아니라 조용한 줄로 둔다. 작업은 돌고 있고 사용자가 할 일도
            없다 — 모달로 막아 세우면 실패한 것처럼 읽힌다.
          */
          <div className="mb-2 flex items-start justify-between gap-2 rounded-lg bg-[#f8fafc] px-2.5 py-1.5">
            <p className="text-[12px] leading-relaxed text-[#64748b]">
              작업이 오래 걸리고 있습니다. 계속 진행 중이며, 끝나면 결과가 여기에 올라옵니다.
            </p>
            <button
              type="button"
              onClick={() => setLongRunningBaseline(null)}
              className="shrink-0 cursor-pointer text-[12px] font-medium text-[#94a3b8] hover:text-[#64748b]"
            >
              닫기
            </button>
          </div>
        ) : null}
        {/*
          되묻기가 선택형이면 고르게 하고, 아니면 지금까지처럼 채팅창으로 답하게 둔다.

          선택형인데도 채팅창은 계속 살아 있다 — 적어서 보내도 같은 태스크의 답으로 간다.
          고르는 쪽이 서버가 아는 이름과 어긋나지 않아 편할 뿐, 막을 이유는 없다.
        */}
        {cloudConnectRequest ? null : awaitingInput &&
          canRenderAsChoices(awaitingInput.clarification) ? (
          <AgentClarificationForm
            key={awaitingInput.taskId}
            clarification={awaitingInput.clarification as TaskClarification}
            isSubmitting={submitInputMutation.isPending}
            onSubmit={(value) =>
              submitInputMutation.mutate({ taskId: awaitingInput.taskId, value })
            }
            onCancel={() => cancelTaskMutation.mutate(awaitingInput.taskId)}
          />
        ) : awaitingInputTaskId ? (
          <div className="mb-2 flex items-center justify-between gap-2 rounded-lg bg-[#faf5ff] px-2.5 py-1.5">
            <p className="text-[12px] font-medium text-[#6d28d9]">
              에이전트가 답을 기다리고 있습니다. 여기에 적으면 하던 작업을 이어서 진행합니다.
            </p>
            <button
              type="button"
              onClick={() => cancelTaskMutation.mutate(awaitingInputTaskId)}
              disabled={cancelTaskMutation.isPending}
              className="shrink-0 cursor-pointer text-[12px] font-medium text-[#a78bfa] underline underline-offset-2 hover:text-[#7c3aed] disabled:cursor-not-allowed"
            >
              작업 취소
            </button>
          </div>
        ) : null}
        {/*
          본인 키로 도는 제공자만 담긴다(위 providerOptions 참고). 둘 이상일 때만
          고를 의미가 있다.

          같은 키로 도는 실행 방식이 둘 다 온다 — 벤더(Anthropic)는 모델을 직접 부르고,
          코딩 에이전트(Claude Code)는 벤더 CLI 를 돌린다. 어느 쪽이든 과금은 본인
          계정이므로 둘 다 열어 두고 고르게 한다(#101).

          "기본값" 항목은 두지 않는다 — 비워 보내면 서버가 400 을 낸다. 예전에는 그것이
          서버 키 실행으로 이어졌고, 지금은 그 경로 자체가 없다.

          크레딧이 없는 키는 서버도 미리 알 수 없어 보낸 뒤에야 드러난다. 그때는 오류
          안내가 다른 제공자를 권하는데, 이 셀렉트가 그 말이 가리키는 자리다.
        */}
        {keyNotice && !hasNoByokProvider ? (
          <p
            role="status"
            className="mb-2 flex items-center gap-1.5 rounded-xl border border-[#bbf7d0] bg-[#f0fdf4] px-3 py-2 text-[12px] font-medium text-[#15803d]"
          >
            <CheckCircle2 className="size-3.5 shrink-0" aria-hidden />
            {keyNotice}
          </p>
        ) : null}
        {hasNoByokProvider ? (
          <div className="mb-2 flex flex-col gap-2 rounded-xl border border-[#fde68a] bg-[#fffbeb] px-3 py-2.5">
            <p className="text-[12px] leading-relaxed text-[#92400e]">
              <b className="font-semibold">본인 AI API 키를 등록해야 사용할 수 있습니다.</b>{' '}
              에이전트는 등록한 키로 실행되고 사용량은 본인 계정으로 청구됩니다.
            </p>
            <button
              type="button"
              onClick={() => setIsKeySheetOpen(true)}
              className="h-8 cursor-pointer self-start rounded-lg bg-[#7c3aed] px-3 text-[12px] font-semibold text-white transition hover:bg-[#6d28d9]"
            >
              AI API 키 등록하러 가기
            </button>
          </div>
        ) : null}
        {/*
          고른 AI 옆에 기본 스킬 칩(#226). 스킬이 붙는 제공자(Claude Code·Codex)일 때만 칩이 그려진다 — 셀렉트도
          칩도 없으면 빈 줄이 자리를 먹지 않게 감춘다(empty:hidden).
        */}
        <div className="mb-2 flex flex-wrap items-center gap-2 empty:hidden">
          {canChooseProvider ? (
            <label className="flex items-center gap-2">
              <span className="text-[12px] text-[#94a3b8]">AI</span>
              <select
                value={selectedProvider}
                disabled={isInputLocked}
                onChange={(event) => setSelectedProvider(event.target.value)}
                className="h-7 rounded-lg border border-[#e2e8f0] bg-white px-2 text-[12px] text-[#334155] disabled:cursor-not-allowed disabled:opacity-50"
              >
                {providerOptions.map((option) => (
                  <option key={option.provider} value={option.provider}>
                    {aiProviderLabel(option.provider)}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          {selectedProvider ? <AgentSkillsChip provider={selectedProvider} /> : null}
        </div>
        <div className="mb-2 flex flex-wrap gap-2">
          {suggestedPrompts.map(({ label, prompt }) => (
            <button
              key={label}
              type="button"
              disabled={isInputLocked}
              onClick={() => setInput(prompt)}
              className="rounded-full border border-[#e2e8f0] bg-white px-3 py-1.5 text-[11px] font-semibold text-[#475569] transition hover:border-[#c4b5fd] hover:text-[#7c3aed] disabled:cursor-not-allowed disabled:opacity-50"
            >
              {label}
            </button>
          ))}
        </div>
        {previewPins && previewPins.length > 0 ? (
          /*
            프리뷰에서 짚은 곳(#211). 다음 메시지와 함께 간다. 되묻기에 답하는 중에는 붙지 않는다 — 답은 그 질문의 것이다.
            글에 ①② 를 쓰면 에이전트도 같은 번호로 읽는다.
          */
          <div className="mb-2 flex flex-wrap items-center gap-1.5" aria-label="프리뷰에서 짚은 곳">
            {previewPins.map((mark, index) => (
              <span
                key={mark.ref}
                className="inline-flex max-w-full items-center gap-1 rounded-full border border-[#c4b5fd] bg-[#f5f3ff] py-1 pr-1 pl-2.5 text-[11px] font-semibold text-[#5b21b6]"
              >
                <span className="truncate">
                  {circled(index + 1)} {markLabel(mark)}
                </span>
                <button
                  type="button"
                  onClick={() => onRemovePreviewPin?.(mark.ref)}
                  aria-label={`${circled(index + 1)} 빼기`}
                  className="flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-full text-[#7c3aed] transition hover:bg-[#ede9fe]"
                >
                  <X className="size-3" />
                </button>
              </span>
            ))}
            {awaitingInputTaskId ? (
              <span className="text-[11px] text-[#94a3b8]">질문에 답한 뒤 다음 메시지에 붙습니다</span>
            ) : null}
          </div>
        ) : null}
        <div className="flex items-end gap-2 rounded-xl border border-[#e2e8f0] bg-[#f8fafc] px-3 py-2 focus-within:border-[#a5b4fc] focus-within:bg-white focus-within:ring-2 focus-within:ring-[#6366f1]/15">
          <textarea
            rows={2}
            value={input}
            disabled={isInputLocked}
            /*
              새로고침 직전에 적던 말을 맡기는 쪽은 라우트 바깥(전역 배너·자동 새로고침)에
              있어서 React 로는 지금 어느 대화인지 알 수 없다. 그래서 이 자리를 여기에
              적어 둔다 — 맡기는 쪽이 이 표시로 입력창을 찾고 자리까지 함께 읽는다.
            */
            data-composer-draft=""
            data-project-id={projectId}
            data-conversation-id={conversationId ?? ''}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder={awaitingInputTaskId ? '위 질문에 답해 주세요' : '메시지를 입력하세요'}
            className="min-h-[40px] flex-1 resize-none bg-transparent text-[13px] text-[#0f172a] outline-none placeholder:text-[#94a3b8] disabled:opacity-60"
          />
          <button
            type="button"
            disabled={!input.trim() || isInputLocked || Boolean(previewPins?.some((mark) => mark.waiting))}
            onClick={handleSend}
            className="mb-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg bg-[#7c3aed] text-white transition hover:bg-[#6d28d9] disabled:cursor-not-allowed disabled:opacity-40"
            aria-label="전송"
          >
            <SendHorizontal className="size-4" />
          </button>
        </div>
      </footer>

      <AiKeySheet
        open={isKeySheetOpen}
        onOpenChange={setIsKeySheetOpen}
        returnPath={returnPath}
        onSaved={(vendorLabel) => {
          setAlertMessage(null);
          setAlertNavigation(null);
          setKeyNotice(`${vendorLabel} 키를 등록했습니다. 이제 보내면 이 키로 실행됩니다.`);
        }}
      />
      <AppAlertDialog
        open={alertMessage != null}
        message={alertMessage ?? ''}
        action={
          alertNavigation
            ? {
                label: alertNavigation.label,
                onClick: () => {
                  // 키 등록은 시트에서 끝난다. 다른 화면으로 가야 하는 안내만 화면을 옮긴다
                  if (
                    alertNavigation.to === '/settings' &&
                    alertNavigation.search?.section === 'ai-credentials'
                  ) {
                    setIsKeySheetOpen(true);
                    return;
                  }
                  leaveForSetup({ to: alertNavigation.to, search: alertNavigation.search });
                },
              }
            : undefined
        }
        onOpenChange={handleAlertOpenChange}
      />
    </>
  );
}

type MessageBubbleProps = {
  message: ConversationMessage;
  /** 이 줄 아래에 펼칠 지난 작업. 없으면 펼치기를 그리지 않는다 */
  logTaskId?: string | null;
  onTaskLogExpand?: () => void;
};

const MESSAGE_URL_REGEX = /(https?:\/\/[^\s]+)/g;

function normalizeMessageUrl(url: string) {
  return url.replace(/[.,;:!?)]+$/, '');
}

function linkifyMessageContent(content: string, linkClassName: string) {
  return content.split(MESSAGE_URL_REGEX).map((part, index) => {
    if (!part.startsWith('http://') && !part.startsWith('https://')) {
      return part;
    }

    const href = normalizeMessageUrl(part);

    return (
      <a
        key={`${href}-${index}`}
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        className={linkClassName}
      >
        {part}
      </a>
    );
  });
}

/**
 * 두 곳에서 쓴다 — 메시지 목록을 처음 읽는 동안과, 에이전트가 도는 동안.
 * 앞쪽은 곧 끝나므로 문구가 없고, 뒤쪽은 몇 분 걸릴 수 있어 지금 무슨 단계인지 적는다.
 */
function AssistantReplySkeleton({
  progressLabel,
  events = [],
  onCancel,
}: {
  progressLabel?: string;
  events?: AgentTaskEvent[];
  onCancel?: () => void;
}) {
  return (
    <div className="px-3.5 py-3">
      {progressLabel ? (
        <div className="mb-2 flex items-center justify-between gap-2">
          {/*
            aria-live 로 읽어준다. 몇 분 걸리는 작업이라 화면을 계속 보고 있지 않은
            사용자에게도 단계가 바뀌는 것이 전달돼야 한다
          */}
          <p aria-live="polite" className="text-[12px] font-medium text-[#7c3aed]">
            {progressLabel}
          </p>
          {/* 멈출 방법은 기다리는 자리에 있어야 한다 — 다른 화면을 찾아다니게 하지 않는다 */}
          {onCancel ? (
            <button
              type="button"
              onClick={onCancel}
              className="shrink-0 cursor-pointer text-[12px] font-medium text-[#94a3b8] underline underline-offset-2 hover:text-[#64748b]"
            >
              작업 중단
            </button>
          ) : null}
        </div>
      ) : null}
      {/*
        지나온 단계와 지금 도는 단계. 서버가 이벤트마다 사용자 말로 문장을 적어 보내므로
        그대로 보여준다 — FE 가 다시 서술하면 서버 문구와 두 벌이 된다.
      */}
      <AgentTaskTimeline events={events} />
      <div aria-hidden="true" className="flex flex-col gap-2">
        <div className="h-3 w-[78%] animate-pulse rounded bg-[#e2e8f0]" />
        <div className="h-3 w-[92%] animate-pulse rounded bg-[#e2e8f0]" />
        <div className="h-3 w-[64%] animate-pulse rounded bg-[#f1f5f9]" />
      </div>
    </div>
  );
}

/**
 * 어시스턴트 줄의 무게별 모양.
 *
 * 실패만 배경까지 준다 — 대화를 훑을 때 걸려야 하는 유일한 줄이라서다. 흐린 것은
 * 색만 낮춘다: 진행 안내는 안 읽어도 되지만 찾으면 읽을 수는 있어야 한다.
 */
const ASSISTANT_TONE_CLASS = {
  default: 'px-3.5 py-3 text-[#475569]',
  muted: 'px-3.5 py-3 text-[#94a3b8]',
  failed: 'rounded-xl border-l-2 border-[#fca5a5] bg-[#fef2f2] px-3.5 py-3 text-[#b91c1c]',
} as const;

function MessageBubble({ message, logTaskId = null, onTaskLogExpand }: MessageBubbleProps) {
  const isUser = message.role === 'user';
  const isAssistant = message.role === 'assistant';
  // 종류는 서버가 알려준 것만 믿는다. 모르는 값이면 지금까지와 똑같이 그려진다
  const tone = isAssistant ? toMessageTone(message.kind) : 'default';
  const linkClassName = isUser
    ? 'underline underline-offset-2 hover:text-[#5b21b6]'
    : tone === 'failed'
      ? 'underline underline-offset-2 hover:text-[#7f1d1d]'
      : 'text-[#7c3aed] underline underline-offset-2 hover:text-[#6d28d9]';

  /*
    서식 없이 원문만 그린 것. 세 자리에서 같은 것을 쓴다 — 사용자 말풍선, 조각을
    기다리는 동안, 그리고 끝내 못 받았을 때. 한 번만 만들어야 셋이 어긋나지 않는다.
  */
  const plainText = (
    // 대화 본문은 사용자가 쓴 말과 그것을 옮긴 답변이다. 안의 링크 글자·주소를 GA 로 보내지 않는다
    <p data-ga-ignore className="whitespace-pre-wrap">
      {linkifyMessageContent(message.content, linkClassName)}
    </p>
  );

  return (
    <div className={isUser ? 'ml-6' : undefined}>
      <div
        className={`text-[13px] leading-relaxed ${
          isUser
            ? 'rounded-xl border border-[#c4b5fd] bg-[#ede9fe] px-3.5 py-3 text-[#4c1d95]'
            : isAssistant
              ? ASSISTANT_TONE_CLASS[tone]
              : 'rounded-xl border border-[#e2e8f0] bg-white px-3.5 py-3 text-[#64748b]'
        }`}
      >
        {/*
          마크다운은 에이전트 답변에만 쓴다.

          사용자 줄은 적은 그대로 보여준다 — 내가 친 `**` 가 화면에서 사라지면 무엇을
          보냈는지 확인할 수 없고, 그 줄은 다시 보낼 때 쓰는 원문이기도 하다.
        */}
        {isAssistant ? (
          /*
            기다리는 동안과 끝내 못 받았을 때 보여줄 것이 같다 — 원문 그대로다. 그래서
            한 번만 만들어 둘 다에 넘긴다(plainText). 빈 자리로 두면 답변이 통째로
            깜빡이고 높이가 0 이라 스크롤이 튄다.

            **경계가 Suspense 바깥에 있어야 한다.** Suspense 는 기다리는 것만 다루고,
            조각을 못 받은 것은 렌더 중 throw 라 경계가 받는다. 이게 없으면 React 가
            트리를 통째로 버려서 대화가 빈 화면이 된다.

            경계를 줄마다 두는 이유는 목록 전체가 한꺼번에 비는 것을 막기 위해서다.
          */
          <ChunkErrorBoundary fallback={plainText} resetKey={message.content}>
            <Suspense fallback={plainText}>
              <MessageMarkdown content={message.content} linkClassName={linkClassName} />
            </Suspense>
          </ChunkErrorBoundary>
        ) : (
          plainText
        )}
        {isUser && message.pins.length > 0 ? (
          <div className="mt-2 flex flex-wrap gap-1" aria-label="프리뷰에서 짚은 곳">
            {message.pins.map((pin) => (
              <span
                key={pin.position}
                className="max-w-full truncate rounded-full border border-[#c4b5fd] bg-white/70 px-2 py-0.5 text-[11px] font-medium text-[#5b21b6]"
              >
                {circled(pin.position)} {pin.label}
              </span>
            ))}
          </div>
        ) : null}
        {isAssistant && logTaskId ? (
          <AgentTaskLogHistory taskId={logTaskId} onExpand={onTaskLogExpand} />
        ) : null}
      </div>
    </div>
  );
}

export default AgentConversationPanel;
