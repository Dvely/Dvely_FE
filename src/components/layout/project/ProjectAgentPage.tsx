import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from '@tanstack/react-router';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  ChevronLeft,
  ChevronRight,
  Code,
  MessageSquare,
  Pencil,
  RefreshCw,
  RotateCcw,
  Share2,
} from 'lucide-react';
import {
  deleteConversation,
  getConversationMessageList,
  useProjectConversationListQuery,
} from '@/api/chat';
import {
  deleteProjectRepository,
  postProjectRepository,
  useProjectRepositorySettingsQuery,
} from '@/api/projects';
import {
  postProjectPreviewSession,
  useClosePreviewMutation,
  usePreviewAccessQuery,
  useProjectPreviewQuery,
} from '@/api/preview';
import { refreshUserInfoInBackground } from '@/api/user';
import {
  composeApiErrorMessage,
  dispatchApiErrorAction,
  findApiErrorGuide,
} from '@/lib/apiErrorGuide';
import { derivePreviewCloseState } from '@/lib/previewClose';
import { agentReturnPath } from '@/lib/setupReturn';
import {
  postProjectRepositoryReqSchema,
  type GetProjectDetailResType,
  type GithubRepository,
  type PostProjectRepositoryCreateFormType,
  type PostProjectRepositoryReqType,
} from '@/types/projects.type';
import { toGithubRepositoryFromBinding } from '@/components/layout/project/githubRepository.utils';
import {
  AGENT_CHAT_QUERY_KEY,
  consumePendingHomeAgentPrompt,
  formatProjectDisplayName,
} from '@/components/layout/project/agentChat.utils';
import {
  deriveAgentPreviewPhase,
  resolvePreviewFrameUrl,
} from '@/components/layout/project/agentPreview.utils';
import AgentChatListPanel from '@/components/layout/project/AgentChatListPanel';
import AgentConversationPanel from '@/components/layout/project/AgentConversationPanel';
import { postAgentTaskInput, usePreviewOwnerTaskQuery } from '@/api/agent';
import AgentSitePreviewPanel from '@/components/layout/project/AgentSitePreviewPanel';
import { usePreviewCompare } from '@/components/layout/project/usePreviewCompare';
import type { PreviewPinMark } from '@/lib/previewPin';
import CloudConnectGuidePanel from '@/components/layout/project/CloudConnectGuidePanel';
import GithubRepositoryPicker from '@/components/layout/project/GithubRepositoryPicker';
import ProjectCodeExplorerPanel from '@/components/layout/project/ProjectCodeExplorerPanel';
import { useHorizontalPanelResize } from '@/hooks/useHorizontalPanelResize';
import { useLeaveForSetup } from '@/hooks/useLeaveForSetup';
import { cn } from '@/lib/utils';

/** 태스크 종료 후 배포 완료를 지켜보는 시간 */
const DEPLOY_WATCH_MS = 3 * 60 * 1000;

const AGENT_CHAT_PANEL_MIN_WIDTH = 280;
const AGENT_CHAT_PANEL_MAX_WIDTH = 640;
const AGENT_CHAT_PANEL_DEFAULT_WIDTH = 380;

type AgentSidebarTab = 'list' | 'conversation';
type RightPanelView = 'preview' | 'code';
/*
  lg 미만에서는 대화·프리뷰를 나란히 둘 폭이 없다. 두 패널 중 하나만 띄우고
  상단 전환 바로 오간다. lg 이상은 기존 좌우 분할 그대로다.
*/
type MobilePane = 'chat' | 'preview';

type ProjectAgentPageProps = {
  projectId: number;
  project: GetProjectDetailResType;
  /** 설정에 다녀오기 전에 보던 대화. 새 대화였으면 'new' */
  returnedConversation?: number | 'new';
};

function ProjectAgentPage({ projectId, project, returnedConversation }: ProjectAgentPageProps) {
  const [homePrompt] = useState(() => consumePendingHomeAgentPrompt());
  const [sidebarTab, setSidebarTab] = useState<AgentSidebarTab>('conversation');
  const [activeConversationId, setActiveConversationId] = useState<number | null>(null);
  const [isNewConversation, setIsNewConversation] = useState(
    () => homePrompt !== null || returnedConversation === 'new',
  );
  const [deletingConversationId, setDeletingConversationId] = useState<number | null>(null);
  const [connectedRepo, setConnectedRepo] = useState<GithubRepository | null>(null);
  const [hasDisconnectedRepository, setHasDisconnectedRepository] = useState(false);
  const [rightPanelView, setRightPanelView] = useState<RightPanelView>('preview');
  const [mobilePane, setMobilePane] = useState<MobilePane>('chat');
  const [previewFrameKey, setPreviewFrameKey] = useState(0);
  /*
    프리뷰에서 짚은 곳(#211). 짚기는 프리뷰 패널이 하고 칩은 대화 입력창에 보이므로 여기서 갖는다. 대화를 바꿔도 남는다 —
    짚은 것은 프리뷰의 곳이지 대화의 것이 아니다.
  */
  const [previewPins, setPreviewPins] = useState<PreviewPinMark[]>([]);
  const [isPinningPreview, setIsPinningPreview] = useState(false);
  /*
    클라우드 연결이 없어서 멈춘 배포.

    대화 패널이 그 상태를 알려 주면 여기서 프리뷰 위로 안내를 덮는다 — 하던 대화를
    가리지 않으면서, 무엇을 해야 하는지 읽을 수 있는 자리가 그쪽이라서다.
  */
  const [cloudConnectRequest, setCloudConnectRequest] = useState<{
    taskId: string;
    question: string;
  } | null>(null);
  /*
    연결을 마친 뒤 서버에 다시 물어보게 하는 값.

    화면은 연결이 됐는지 스스로 알 수 없다. 재시도를 보내고 나면 이 값을 올려서 대화
    패널이 진행 상태를 서버에서 다시 읽게 한다 — 화면이 짐작해서 지우지 않는다.
  */
  const [conversationRestoreToken, setConversationRestoreToken] = useState(0);
  /** 다시 띄우기를 눌렀는데 살아 있던 컨테이너에 도로 붙은 경우. 화면이 그대로라 설명이 필요하다 */
  const [didReattachPreview, setDidReattachPreview] = useState(false);
  const [isAgentTaskActive, setIsAgentTaskActive] = useState(false);
  /*
    배포 완료 안내를 지켜보는 마감 시각. 상태 둘(시작시각 + 활성여부)을 하나로 합쳤다 —
    시작 시각은 effect 를 깨우는 데만 쓰였고, effect 안에서 활성 여부를 동기적으로 세우고
    있었다. 그러면 렌더가 한 번 더 도는 데다, 두 값이 어긋날 자리도 생긴다.
    지금은 켜는 쪽이 마감 시각을 적고 effect 는 끄는 타이머만 건다.
  */
  const [deployWatchUntil, setDeployWatchUntil] = useState<number | null>(null);
  const wasAgentTaskActiveRef = useRef(false);

  const { width: chatPanelWidth, handleResizeStart: handleChatPanelResizeStart } =
    useHorizontalPanelResize({
      defaultWidth: AGENT_CHAT_PANEL_DEFAULT_WIDTH,
      minWidth: AGENT_CHAT_PANEL_MIN_WIDTH,
      maxWidth: AGENT_CHAT_PANEL_MAX_WIDTH,
    });

  const queryClient = useQueryClient();
  const { data: repositorySettings } = useProjectRepositorySettingsQuery(
    'project-agent-page',
    projectId,
  );
  const connectRepositoryMutation = useMutation({
    mutationFn: (params: PostProjectRepositoryReqType) => postProjectRepository(projectId, params),
    onSuccess: async (result) => {
      setConnectedRepo(toGithubRepositoryFromBinding(result));
      setHasDisconnectedRepository(false);
      await queryClient.invalidateQueries({ queryKey: ['project-repository-settings'] });
      await queryClient.invalidateQueries({ queryKey: ['github-repository-list'] });
    },
    // GitHub 연동이 끊겼거나 App 이 이 저장소에 권한이 없어 실패했을 수 있다.
    // 서버가 코드를 붙였으면 바로 진입점을 띄우고, 없으면 사용자 정보를 다시 읽어
    // 재인증이 필요한지 확인한다 — 서버 오류 문구만 보고 막히지 않게 한다
    onError: (error) => {
      if (!dispatchApiErrorAction(error)) {
        void refreshUserInfoInBackground();
      }
    },
  });
  const disconnectRepositoryMutation = useMutation({
    mutationFn: () => deleteProjectRepository(projectId),
    onSuccess: async () => {
      setConnectedRepo(null);
      setHasDisconnectedRepository(true);
      await queryClient.invalidateQueries({ queryKey: ['project-repository-settings'] });
    },
  });

  const connectedRepoLabel = hasDisconnectedRepository
    ? null
    : (connectedRepo?.fullName ?? repositorySettings?.repositoryFullName);
  const isRepositoryConnected =
    !hasDisconnectedRepository && (connectedRepo != null || repositorySettings?.connected === true);
  const isRepositoryBusy =
    connectRepositoryMutation.isPending || disconnectRepositoryMutation.isPending;

  const handleDisconnectRepository = useCallback(async () => {
    await disconnectRepositoryMutation.mutateAsync();
  }, [disconnectRepositoryMutation]);

  const handleSelectRepository = useCallback(
    async (repository: GithubRepository) => {
      const payload = postProjectRepositoryReqSchema.parse({
        repositoryMode: 'existing',
        repositoryName: repository.name,
        repositoryFullName: repository.fullName,
        repositoryVisibility: repository.visibility,
      });
      await connectRepositoryMutation.mutateAsync(payload);
    },
    [connectRepositoryMutation],
  );

  const handleCreateRepository = useCallback(
    async (params: PostProjectRepositoryCreateFormType) => {
      const payload = postProjectRepositoryReqSchema.parse({
        repositoryMode: 'create',
        repositoryName: params.repositoryName,
        repositoryFullName: null,
        repositoryVisibility: params.repositoryVisibility,
      });
      await connectRepositoryMutation.mutateAsync(payload);
    },
    [connectRepositoryMutation],
  );

  // 마감이 지나면 지켜보기를 끝낸다. 켜는 것은 이 자리가 아니다
  useEffect(() => {
    if (deployWatchUntil == null) return;

    const remainingMs = Math.max(0, deployWatchUntil - Date.now());
    const timer = setTimeout(() => setDeployWatchUntil(null), remainingMs);
    return () => clearTimeout(timer);
  }, [deployWatchUntil]);

  const { data: conversations = [], isLoading: isConversationsLoading } =
    useProjectConversationListQuery(AGENT_CHAT_QUERY_KEY, projectId);

  const activeConversations = useMemo(
    () =>
      [...conversations]
        .filter((conversation) => !conversation.deleted)
        .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()),
    [conversations],
  );

  /*
    설정에 다녀오기 전에 보던 대화. 목록에 있을 때만 쓴다 — 그사이 지워졌으면 예전처럼
    최근 대화를 연다. 사용자가 다른 대화를 고르면 그쪽이 앞선다.
  */
  const returnedConversationId =
    typeof returnedConversation === 'number' &&
    activeConversations.some((conversation) => conversation.conversationId === returnedConversation)
      ? returnedConversation
      : null;

  // 어느 대화를 열지 목록이 와야 정해진다. 그 전에 뜨는 패널은 잠깐 머물다 바뀐다
  const isResolvingConversation =
    !isNewConversation && activeConversationId == null && isConversationsLoading;

  const resolvedConversationId = isNewConversation
    ? activeConversationId
    : (activeConversationId ??
      returnedConversationId ??
      activeConversations[0]?.conversationId ??
      null);

  const {
    data: projectPreview,
    isLoading: isPreviewLoading,
    isFetching: isPreviewFetching,
    refetch: refetchProjectPreview,
  } = useProjectPreviewQuery('project-agent-page', projectId, isAgentTaskActive);

  // 배포 완료는 태스크가 끝난 한참 뒤 GitHub 웹훅으로 확정된다. 이 쿼리가 배포 중에
  // 스스로 폴링하고, 그동안 서버가 대화에 덧붙이는 완료 안내도 같이 다시 읽게 한다
  // 배포 여부를 개요로 판단하지 않는다. 개요는 한 번 부를 때마다 서버가 GitHub 을 두 번
  // 때리므로(최근 커밋 · 저장소 상태) 상시 폴링하면 사용자 한 명이 화면 한 장으로
  // GitHub 레이트 리밋을 크게 갉아먹는다. 완료 안내를 실제로 실어오는 건 대화 메시지
  // 조회이고 그쪽은 순수 DB 라 싸다 — 그래서 그쪽만 상시 폴링한다.
  //
  // 감시 창은 태스크 종료 직후 메시지 간격을 좁히는 용도로만 남긴다. 창이 안 열려도
  // 기본 폴링이 받아내므로 이제 정확성이 여기에 걸려 있지 않다.
  const isDeployInFlight = deployWatchUntil != null;

  const activePreviewSessionId =
    projectPreview?.status === 'ACTIVE' && projectPreview.sessionId
      ? projectPreview.sessionId
      : null;

  // 게이트웨이는 URL만으로 열리지 않는다 — 표시 직전 열람 권한(소유권 쿠키)을 발급받고,
  // 토큰이 회전되므로 세션 응답이 아니라 이 응답의 previewUrl을 iframe에 쓴다 (Issue #77)
  const {
    data: previewAccess,
    isLoading: isPreviewAccessLoading,
    isError: isPreviewAccessError,
    error: previewAccessError,
  } = usePreviewAccessQuery('project-agent-page', activePreviewSessionId, previewFrameKey);

  const previewUrl = useMemo(
    () =>
      activePreviewSessionId && previewAccess
        ? resolvePreviewFrameUrl(previewAccess.previewUrl)
        : '',
    [activePreviewSessionId, previewAccess],
  );

  // 발급 실패(권한 만료·종료된 세션 등)면 세션 상태를 다시 동기화한다
  useEffect(() => {
    if (isPreviewAccessError) void refetchProjectPreview();
  }, [isPreviewAccessError, refetchProjectPreview]);

  const previewPhase = useMemo(
    () =>
      deriveAgentPreviewPhase({
        previewUrl,
        sessionStatus: projectPreview?.status,
      }),
    [previewUrl, projectPreview?.status],
  );

  /*
    닫아도 되는지는 이 프리뷰를 띄운 작업의 상태로 가른다(#184).

    이 자리의 세션은 사용자가 띄운 프로젝트 프리뷰일 수도, 에이전트 작업이 띄운 것일 수도 있다
    (서버가 둘 중 가장 최근 것을 준다). 작업이 띄운 것이면 그 컨테이너에 승인을 기다리는
    작업물이 있을 수 있어서, 닫는 API 가 상태를 보지 않는 대신 여기서 본다.
  */
  const previewTaskId = activePreviewSessionId ? projectPreview?.taskId?.trim() || null : null;
  const { data: previewOwnerTask } = usePreviewOwnerTaskQuery(previewTaskId);
  const previewCloseState = derivePreviewCloseState({
    isAgentTaskActive,
    previewTaskId,
    previewTaskStatus: previewOwnerTask?.status,
  });
  const closePreviewMutation = useClosePreviewMutation('project-agent-page', projectId);
  /*
    상한에 걸리면 설정 > 프리뷰로 보낸다(#184). 하나를 닫으면 이 대화로 돌아온다 — 적던 말도
    맡겨 두고 간다(대화 패널의 오류 안내와 같은 길).
  */
  const leaveForSetup = useLeaveForSetup(
    agentReturnPath(projectId, resolvedConversationId, isNewConversation),
  );

  /*
    "연결했어요" 를 누르면 서버에 다시 확인시킨다.

    보내는 값은 쓰이지 않는다 — 재시도 신호일 뿐이다. 연결이 아직이면 서버가 같은
    자리로 돌려보내고, 그때 안내가 다시 뜬다.
  */
  const retryCloudConnectMutation = useMutation({
    mutationFn: (taskId: string) => postAgentTaskInput(taskId, { value: '연결 완료' }),
    onSuccess: () => {
      setCloudConnectRequest(null);
      setConversationRestoreToken((token) => token + 1);
      handleConversationActivity();
    },
  });

  const provisionPreviewMutation = useMutation({
    mutationFn: ({ force }: { force: boolean }) => postProjectPreviewSession(projectId, { force }),
    onSuccess: ({ reattached }) => {
      /*
        200 은 "살아 있던 컨테이너에 도로 붙었다" 는 뜻이다. 서버는 컨테이너가 떠 있으면
        다시 빌드하지 않고 만료 시각만 늘린다.

        그때 화면상으로는 눌렀는데 아무 일도 안 일어난 것처럼 보인다. 그런데 이건 정보다 —
        컨테이너는 살아 있다는 뜻이고, 그런데도 안 열린다면 컨테이너가 아니라 **그 안의
        앱이 죽은 것**이다. 지금 화면에서 되살릴 방법이 없는 경우라 그렇게 말해 준다.
        아무 말 없이 그대로 두면 버튼이 고장 난 것처럼 보인다.
      */
      setDidReattachPreview(reattached);
      void queryClient.invalidateQueries({
        queryKey: ['project-preview-session', 'project-agent-page', projectId],
      });
    },
  });

  /*
    변경 전후 비교. 작업이 끝나면 프리뷰를 새로 읽어 고친 뒤를 찍고, 되돌린 뒤에도 새로 읽어 고치기 전 화면을 띄운다
  */
  const reloadPreviewFrame = useCallback(() => setPreviewFrameKey((key) => key + 1), []);
  const { controller: previewCompare, onCaptureReady } = usePreviewCompare({ reloadPreview: reloadPreviewFrame });

  const handleRefreshPreview = () => {
    setRightPanelView('preview');
    setPreviewFrameKey((key) => key + 1);
    void refetchProjectPreview();
  };

  const handleLoadPreview = () => {
    setRightPanelView('preview');
    setPreviewFrameKey((key) => key + 1);
    setDidReattachPreview(false);
    // 앞서 닫다 실패한 문장이 새 프리뷰 위에 남지 않게 한다
    closePreviewMutation.reset();
    provisionPreviewMutation.mutate({ force: false });
  };

  /*
    실패 화면이 띄우기 오류를 보여 줄 때만 그 다음 행동을 단다. 서버가 적은 실패 이유
    (projectPreview.failureReason)가 앞서면 그 문장이 보이므로 달지 않는다.
  */
  const provisionNavigation = projectPreview?.failureReason?.trim()
    ? null
    : findApiErrorGuide(provisionPreviewMutation.error)?.action;
  const previewFailureAction =
    provisionNavigation?.kind === 'navigate'
      ? {
          label: provisionNavigation.label,
          onClick: () =>
            leaveForSetup({ to: provisionNavigation.to, search: provisionNavigation.search }),
        }
      : null;

  const handleClosePreview = () => {
    if (!activePreviewSessionId) return;
    setDidReattachPreview(false);
    closePreviewMutation.mutate(activePreviewSessionId);
  };

  /*
    떠 있던 것을 버리고 처음부터 다시 짓는다.

    다시 붙는 것으로는 못 고치는 경우가 있다 — 컨테이너는 살아 있는데 그 안의 앱만 죽은
    상태, 그리고 저장소를 막 연결해서 브랜치에는 새 코드가 있는데 컨테이너는 옛 것인
    상태. 둘 다 서버가 보기에는 "컨테이너가 떠 있으니 붙이면 된다" 라서 다시 붙기만 한다.

    멀쩡한 프리뷰도 죽이고 빌드를 다시 하므로 사용자가 그러기로 정했을 때만 보낸다.
    자동 재시도에 물리면 잘 돌던 프리뷰를 스스로 무너뜨린다.
  */
  const handleForceRebuildPreview = () => {
    setPreviewFrameKey((key) => key + 1);
    setDidReattachPreview(false);
    closePreviewMutation.reset();
    provisionPreviewMutation.mutate({ force: true });
  };

  // AgentConversationPanel이 매 렌더에서 부르므로 identity를 고정한다.
  //
  // 태스크가 끝나는 순간 감시 창을 연다. 배포 태스크는 "접수했습니다"만 남기고 그 자리에서
  // 끝나고, 실제 배포는 그 뒤 워커가 비동기로 돌린다 — 즉 배포는 태스크 구간 **밖**에서
  // 시작해서 끝난다. 상태를 보고 폴링을 켜려 하면 "배포 시작을 알아야 폴링하고 폴링해야
  // 배포 시작을 안다"는 교착에 계속 걸리므로, 관측 가능한 사건(태스크 종료)을 기점으로
  // 일정 시간 무조건 지켜본다.
  const handleAgentTaskActiveChange = useCallback((isActive: boolean) => {
    setIsAgentTaskActive(isActive);
    // 실제로 돌던 태스크가 끝났을 때만 연다. 패널은 마운트 시에도 false를 알리는데
    // 거기에 반응하면 페이지를 열 때마다 3분씩 폴링하게 된다
    if (!isActive && wasAgentTaskActiveRef.current) {
      setDeployWatchUntil(Date.now() + DEPLOY_WATCH_MS);
    }
    wasAgentTaskActiveRef.current = isActive;
  }, []);

  const handleConversationActivity = () => {
    void queryClient.invalidateQueries({
      queryKey: ['project-preview-session', 'project-agent-page', projectId],
    });
  };

  const invalidateConversationQueries = () => {
    void queryClient.invalidateQueries({
      queryKey: ['project-conversation-list', AGENT_CHAT_QUERY_KEY, projectId],
    });
    void queryClient.invalidateQueries({
      queryKey: ['trash-conversation-list', AGENT_CHAT_QUERY_KEY],
    });
  };

  const deleteConversationMutation = useMutation({
    mutationFn: deleteConversation,
    onMutate: (conversationId) => {
      setDeletingConversationId(conversationId);
    },
    onSuccess: (_, conversationId) => {
      if (activeConversationId === conversationId) {
        setActiveConversationId(null);
        setIsNewConversation(false);
        if (sidebarTab === 'conversation') {
          setSidebarTab('list');
        }
      }
      invalidateConversationQueries();
    },
    onSettled: () => {
      setDeletingConversationId(null);
    },
  });

  const handleDeleteChat = (conversationId: number) => {
    if (deletingConversationId !== null) return;
    deleteConversationMutation.mutate(conversationId);
  };

  const tabButtonClass = (isActive: boolean) =>
    `flex flex-1 items-center justify-center gap-1 border-b-2 px-1.5 py-2.5 text-[11px] font-semibold transition ${
      isActive
        ? 'border-[#7c3aed] text-[#7c3aed]'
        : 'border-transparent text-[#94a3b8] hover:text-[#64748b]'
    }`;

  return (
    <div className="flex h-full min-h-0 w-full flex-col overflow-hidden bg-[#f4f5f7] lg:h-[calc(100vh)] lg:flex-row">
      {/* 모바일 전용 패널 전환 바 */}
      <div
        role="tablist"
        aria-label="작업 화면 전환"
        className="flex shrink-0 items-center gap-1 border-b border-[#e2e8f0] bg-white p-1.5 lg:hidden"
      >
        {(
          [
            { id: 'chat' as const, label: '대화' },
            { id: 'preview' as const, label: rightPanelView === 'code' ? '코드' : '미리보기' },
          ] as const
        ).map((pane) => (
          <button
            key={pane.id}
            type="button"
            role="tab"
            aria-selected={mobilePane === pane.id}
            onClick={() => setMobilePane(pane.id)}
            className={cn(
              'flex-1 rounded-lg px-3 py-2 text-[13px] font-semibold transition',
              mobilePane === pane.id
                ? 'bg-[#f1f5f9] text-[#0f172a]'
                : 'text-[#94a3b8] hover:text-[#64748b]',
            )}
          >
            {pane.label}
          </button>
        ))}
      </div>

      <section
        className={cn(
          'relative min-h-0 w-full min-w-0 flex-1 flex-col border-r border-[#e2e8f0] bg-white',
          'lg:flex lg:w-[var(--agent-chat-width)] lg:flex-none lg:shrink-0',
          mobilePane === 'chat' ? 'flex' : 'hidden',
        )}
        style={{ '--agent-chat-width': `${chatPanelWidth}px` } as React.CSSProperties}
      >
        <header className="flex items-center justify-between border-b border-[#f1f5f9] px-4 py-3">
          <h1 className="text-[14px] font-bold text-[#0f172a]">Qeploy 에이전트</h1>
          <button type="button" className="text-[12px] font-medium text-[#7c3aed] hover:underline">
            도움말 보기
          </button>
        </header>

        <div
          role="tablist"
          aria-label="에이전트 사이드바"
          className="flex border-b border-[#f1f5f9] px-2"
        >
          <button
            type="button"
            role="tab"
            aria-selected={sidebarTab === 'list'}
            onClick={() => setSidebarTab('list')}
            className={tabButtonClass(sidebarTab === 'list')}
          >
            <MessageSquare className="size-3.5 shrink-0" />
            채팅 목록
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={sidebarTab === 'conversation'}
            onClick={() => setSidebarTab('conversation')}
            className={tabButtonClass(sidebarTab === 'conversation')}
          >
            대화
          </button>
        </div>

        {sidebarTab === 'list' ? (
          <AgentChatListPanel
            conversations={activeConversations}
            isLoading={isConversationsLoading}
            deletingConversationId={deletingConversationId}
            activeConversationId={resolvedConversationId}
            onSelectChat={(conversationId) => {
              setIsNewConversation(false);
              setActiveConversationId(conversationId);
              setSidebarTab('conversation');
              void queryClient.invalidateQueries({
                queryKey: ['project-preview-session', 'project-agent-page', projectId],
              });
              void queryClient.prefetchQuery({
                queryKey: ['conversation-message-list', AGENT_CHAT_QUERY_KEY, conversationId],
                queryFn: () => getConversationMessageList(conversationId),
              });
            }}
            onDeleteChat={handleDeleteChat}
            onNewChat={() => {
              setIsNewConversation(true);
              setActiveConversationId(null);
              setSidebarTab('conversation');
            }}
          />
        ) : (
          <AgentConversationPanel
            key={String(resolvedConversationId ?? 'new')}
            projectId={projectId}
            projectName={formatProjectDisplayName(project.name, project.projectId)}
            conversationId={resolvedConversationId}
            isNewConversation={isNewConversation}
            initialPrompt={isNewConversation ? homePrompt : null}
            onConversationCreated={(conversationId) => {
              setActiveConversationId(conversationId);
              setIsNewConversation(false);
            }}
            onConversationActivity={handleConversationActivity}
            onCloudConnectRequired={setCloudConnectRequest}
            restoreToken={conversationRestoreToken}
            canRestoreDraft={!isResolvingConversation}
            onAgentTaskActiveChange={handleAgentTaskActiveChange}
            isDeployInFlight={isDeployInFlight}
            previewPins={previewPins}
            onRemovePreviewPin={(ref) => setPreviewPins((marks) => marks.filter((mark) => mark.ref !== ref))}
            onPreviewPinsSent={() => {
              setPreviewPins([]);
              setIsPinningPreview(false);
            }}
            previewCompare={previewCompare}
            canDecidePreviewCompare={!isRepositoryConnected}
          />
        )}
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="채팅 패널 너비 조절"
          onPointerDown={handleChatPanelResizeStart}
          className={cn(
            'absolute -right-1 top-0 z-20 hidden h-full w-2 touch-none lg:block',
            'cursor-col-resize bg-transparent',
            'hover:bg-[#7c3aed]/15 active:bg-[#7c3aed]/25',
          )}
        />
      </section>

      <section
        className={cn(
          'relative min-h-0 min-w-0 flex-1 flex-col bg-[#ececee] lg:flex',
          mobilePane === 'preview' ? 'flex' : 'hidden',
        )}
      >
        <header className="flex flex-wrap items-center justify-between gap-2 border-b border-[#e2e8f0] bg-white px-3 py-2.5 sm:px-4">
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <Link
              to="/project/$slug"
              params={{ slug: String(projectId) }}
              className="flex size-8 shrink-0 items-center justify-center rounded-lg text-[#64748b] transition hover:bg-[#f8fafc]"
              aria-label="프로젝트 상세로"
            >
              <ChevronLeft className="size-4" />
            </Link>
            <div className="flex min-w-0 items-center gap-1 rounded-lg border border-[#e2e8f0] bg-[#f8fafc] px-1">
              {/* 히스토리 이동은 아직 붙지 않았다 */}
              <button
                type="button"
                disabled
                title="준비 중입니다"
                aria-label="뒤로 (준비 중)"
                className="cursor-default rounded p-1.5 text-[#cbd5e1]"
              >
                <ChevronLeft className="size-3.5" />
              </button>
              <button
                type="button"
                disabled
                title="준비 중입니다"
                aria-label="앞으로 (준비 중)"
                className="cursor-default rounded p-1.5 text-[#cbd5e1]"
              >
                <ChevronRight className="size-3.5" />
              </button>
              <button
                type="button"
                onClick={handleRefreshPreview}
                className="cursor-pointer rounded p-1.5 text-[#94a3b8] hover:bg-white"
                aria-label="미리보기 새로고침"
              >
                <RotateCcw className="size-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setRightPanelView((view) => (view === 'code' ? 'preview' : 'code'))}
                aria-label="코드 보기"
                aria-pressed={rightPanelView === 'code'}
                className={cn(
                  'rounded p-1.5 transition',
                  rightPanelView === 'code'
                    ? 'bg-white text-[#0f172a] shadow-sm ring-1 ring-[#e2e8f0]'
                    : 'text-[#94a3b8] hover:bg-white',
                )}
              >
                <Code className="size-3.5" strokeWidth={1.75} />
              </button>
            </div>
            <div className="flex min-w-0 flex-1 items-center rounded-lg border border-[#e2e8f0] bg-[#f8fafc] px-3 py-1.5">
              {/*
                프리뷰 주소(게이트웨이 경로)는 보이지 않는다. 열람 토큰이 실려 있어 화면 녹화·공유에
                그대로 찍히고, 사람에게는 뜻이 없다. 새 탭에서 보기·공유가 그 주소를 쓴다
              */}
              <span className="truncate text-[12px] text-[#64748b]">
                {connectedRepoLabel
                  ? `/${connectedRepoLabel}`
                  : previewPhase === 'ready'
                    ? `${formatProjectDisplayName(project.name, project.projectId)} 미리보기`
                    : '/'}
              </span>
            </div>
            <span className="hidden shrink-0 rounded-full bg-[#ede9fe] px-2 py-0.5 text-[10px] font-semibold text-[#7c3aed] sm:inline">
              프리뷰 브랜치
            </span>
          </div>

          <div className="flex items-center gap-2">
            <GithubRepositoryPicker
              defaultRepositoryName={project.name}
              connectedRepositoryFullName={connectedRepoLabel}
              isConnected={isRepositoryConnected}
              isSubmitting={isRepositoryBusy}
              onSelect={handleSelectRepository}
              onCreate={handleCreateRepository}
              onDisconnect={handleDisconnectRepository}
            />
            {/* 공유·직접 편집은 아직 없다 */}
            <button
              type="button"
              disabled
              title="공유는 준비 중입니다"
              className="inline-flex h-8 cursor-default items-center gap-1.5 rounded-lg border border-[#e2e8f0] bg-[#f8fafc] px-2.5 text-[12px] font-semibold text-[#cbd5e1] sm:px-3"
            >
              <Share2 className="size-3.5" />
              <span className="hidden sm:inline">공유</span>
            </button>
            <button
              type="button"
              disabled
              title="직접 편집은 준비 중입니다"
              className="inline-flex h-8 cursor-default items-center gap-1 rounded-lg border border-[#e2e8f0] bg-[#f8fafc] px-2.5 text-[12px] font-semibold text-[#cbd5e1] sm:px-3"
            >
              <Pencil className="size-3.5" />
              <span className="hidden sm:inline">편집</span>
            </button>
            {/*
              프레임을 다시 그릴 뿐 컨테이너를 띄우지는 않는다. 라벨이 "미리보기 불러오기"
              였던 탓에, 프리뷰가 죽었을 때 이걸 눌러도 아무것도 살아나지 않았다.
              실제로 띄우는 것은 패널 안의 "다시 띄우기"·"미리보기 불러오기" 쪽이다.
            */}
            <button
              type="button"
              onClick={handleRefreshPreview}
              className="flex size-8 cursor-pointer items-center justify-center rounded-lg border border-[#e2e8f0] bg-white text-[#64748b]"
              aria-label="미리보기 새로고침"
            >
              <RefreshCw className={`size-3.5 ${isPreviewFetching ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </header>

        {/*
          연결이 없어서 배포가 멈췄을 때 프리뷰 위로 덮는다.

          대화를 가리지 않는 자리라 하던 이야기를 그대로 두고 읽을 수 있다. 프리뷰는
          어차피 볼 것이 없는 상태이기도 하다 — 배포가 시작도 못 했으니.
        */}
        {cloudConnectRequest ? (
          <CloudConnectGuidePanel
            question={cloudConnectRequest.question}
            projectId={projectId}
            returnPath={agentReturnPath(projectId, resolvedConversationId, isNewConversation)}
            isRetrying={retryCloudConnectMutation.isPending}
            onRetry={() => retryCloudConnectMutation.mutate(cloudConnectRequest.taskId)}
            onClose={() => setCloudConnectRequest(null)}
          />
        ) : null}

        {rightPanelView === 'code' ? (
          <ProjectCodeExplorerPanel />
        ) : (
          <AgentSitePreviewPanel
            phase={previewPhase}
            previewUrl={previewUrl}
            didReattach={didReattachPreview}
            onForceRebuild={handleForceRebuildPreview}
            closeState={previewCloseState}
            isClosingPreview={closePreviewMutation.isPending}
            closeError={
              closePreviewMutation.error ? composeApiErrorMessage(closePreviewMutation.error) : ''
            }
            rebuildError={
              // 버리고 새로 빌드가 409(작업이 쓰는 중)로 거절되면 프리뷰는 그대로 떠 있다
              previewUrl &&
              provisionPreviewMutation.variables?.force === true &&
              provisionPreviewMutation.error
                ? composeApiErrorMessage(provisionPreviewMutation.error)
                : ''
            }
            failureAction={previewFailureAction}
            onClosePreview={handleClosePreview}
            frameKey={previewFrameKey}
            onCaptureReady={onCaptureReady}
            isLoading={(isPreviewLoading || isPreviewAccessLoading) && !previewUrl}
            onLoadPreview={handleLoadPreview}
            failureReason={
              projectPreview?.failureReason?.trim() ||
              // 실행 환경(Docker) 문제면 "잠시 뒤 다시" 같은 안내가 함께 붙는다
              (provisionPreviewMutation.error
                ? composeApiErrorMessage(provisionPreviewMutation.error)
                : '') ||
              (previewAccessError ? composeApiErrorMessage(previewAccessError) : '') ||
              ''
            }
            isProvisioning={
              projectPreview?.status === 'PROVISIONING' || provisionPreviewMutation.isPending
            }
            pin={{
              marks: previewPins,
              setMarks: setPreviewPins,
              active: isPinningPreview,
              onActiveChange: setIsPinningPreview,
            }}
          />
        )}
      </section>
    </div>
  );
}

export default ProjectAgentPage;
