import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useProjectDomainListQuery } from '@/api/domains';
import { postProjectServer, postServerTerminate, useProjectServerListQuery } from '@/api/servers';
import {
  getProjectInfrastructureConfiguration,
  getProjectInfrastructureSettings,
} from '@/api/projects';
import { useCurrentPath } from '@/hooks/useLeaveForSetup';
import ServerLogViewer from '@/components/layout/project/ServerLogViewer';
import {
  SERVER_INSTANCE_TYPES,
  SERVER_SIZE_FOLLOW_SETTING,
  describePendingTier,
  resolveServerSizing,
} from '@/lib/computeTier';
import { describeProvisionFailure } from '@/lib/provisionFailure';
import { formatActivityTime } from '@/lib/projectActivity';
import { toSafeHttpUrl } from '@/lib/safeUrl';
import { extractApiErrorMessage } from '@/utils/response';
import type { BundledDbEngine, ServerDeployMode, ServerLogSource } from '@/types/server.type';

const QUERY_KEY = 'project-infra-page';

/**
 * 직접 고를 수 있는 EC2 유형. 서버는 문자열을 그대로 EC2 에 넘기고 별도 허용목록을 두지
 * 않지만, 화면에서 자유입력을 받으면 오타 하나가 몇 분 뒤 PROVIDER_ERROR 로 돌아온다.
 *
 * 컴퓨트 등급 표의 네 크기와 같게 둔다. t3.medium 까지만 두었을 때는 LARGE 등급이 정하는
 * 크기를 여기서 고를 수 없었다.
 *
 * 맨 앞에는 "인프라 설정대로" 가 온다(SERVER_SIZE_FOLLOW_SETTING). 기본값이고, 고르면
 * instanceType 을 보내지 않아 서버가 적용된 등급으로 정한다(#187).
 */
const INSTANCE_TYPE_LABEL: Record<string, string> = {
  't3.micro': 't3.micro (프리티어 대상)',
};

/**
 * 배포 형태.
 *
 * 서버는 `deployMode` 가 없으면 NATIVE 로 만든다. 화면에 선택지가 없던 동안은 **DOCKER 를
 * 고를 길이 자체가 없었다** — 사용자에게는 그런 기능이 없는 것과 같았다.
 *
 * 라벨에 "Dockerfile" 을 적는 이유는 이것이 전제 조건이기 때문이다. 없는 저장소로 DOCKER 를
 * 고르면 승인까지 통과한 뒤 빌드 단계에서 실패한다 — 고르기 전에 알아야 한다.
 */
const DEPLOY_MODE_OPTIONS: { value: ServerDeployMode; label: string }[] = [
  { value: 'NATIVE', label: 'jar 실행 (기본)' },
  { value: 'DOCKER', label: 'Dockerfile 로 이미지 빌드' },
];

/**
 * 번들 DB — 같은 EC2 안에 함께 뜨는 DB 컨테이너.
 *
 * `NONE` 은 서버 계약에 없는 값이다(필드를 비우는 것이 "없음"이다). 화면에서는 "없음"도
 * 하나의 선택이라 셀렉트의 값이 필요하므로 여기서만 쓰고, 보낼 때 필드를 빼는 것으로 옮긴다.
 */
const BUNDLED_DB_NONE = 'NONE';

const BUNDLED_DB_OPTIONS: { value: BundledDbEngine | typeof BUNDLED_DB_NONE; label: string }[] = [
  { value: BUNDLED_DB_NONE, label: '없음' },
  { value: 'MYSQL', label: 'MySQL (같은 EC2 안)' },
  { value: 'POSTGRESQL', label: 'PostgreSQL (같은 EC2 안)' },
];

const STATUS_LABEL: Record<string, string> = {
  PENDING: '승인 대기',
  QUEUED: '대기 중',
  BUILDING: '빌드 중',
  PROVISIONING: '서버 준비 중',
  RUNNING: '실행 중',
  FAILED: '실패',
  TERMINATED: '종료됨',
};

/**
 * 지금 무슨 일이 일어나는 중인지. 빌드부터 헬스체크까지 수 분이라 상태 이름만 두면
 * 멈춘 것처럼 보인다 — 진행 중인 단계는 무엇을 기다리는지 한 줄 덧붙인다.
 */
const STATUS_HINT: Record<string, string> = {
  PENDING: '승인 탭에서 결정하면 배포가 시작됩니다.',
  QUEUED: '배포 워커를 기다리는 중입니다.',
  BUILDING: '소스를 빌드하는 중입니다. 몇 분 걸립니다.',
  PROVISIONING: '인스턴스를 띄우고 헬스체크를 기다리는 중입니다.',
};

/**
 * 앱이 살아 있는가.
 *
 * `status` 는 **인스턴스**가 떠 있는지만 말한다. 인스턴스는 멀쩡한데 그 안의 앱이 죽는
 * 일이 흔한데, 그때도 화면은 "실행 중" 이라고 말해왔다 — 사이트가 안 열리는데 정상이라고
 * 하는 셈이다. 그래서 상태와 별개로 갈라 보여준다.
 *
 * 무응답을 둘로 나누는 이유는 **사용자가 할 일이 다르기 때문**이다. 서버가 두 번 연속
 * 무응답이면 스스로 재시작하므로, 아직 시도 전이면 기다리면 된다. 시도했는데도 안
 * 살아났으면 그때는 사람이 재배포해야 한다.
 */
type HealthState = 'healthy' | 'down' | 'recovery-failed' | 'checking';

function resolveHealthState(server: {
  healthy: boolean | null;
  recoveryAttemptedAt: string | null;
}): HealthState {
  if (server.healthy === true) return 'healthy';
  if (server.healthy === null) return 'checking';
  return server.recoveryAttemptedAt ? 'recovery-failed' : 'down';
}

const HEALTH_BADGE: Record<HealthState, { label: string; className: string }> = {
  healthy: { label: '정상', className: 'bg-[#f0fdf4] text-[#15803d]' },
  down: { label: '앱 무응답', className: 'bg-[#fef2f2] text-[#dc2626]' },
  'recovery-failed': { label: '복구 실패', className: 'bg-[#991b1b] text-white' },
  checking: { label: '확인 중', className: 'bg-[#f1f5f9] text-[#64748b]' },
};

/** 배지만으로는 무엇을 해야 할지 모른다. 갈린 상태마다 다음 행동을 한 줄로 적는다 */
const HEALTH_HINT: Partial<Record<HealthState, string>> = {
  down: '인스턴스는 살아 있지만 앱이 응답하지 않습니다. 잠시 뒤 자동으로 다시 시작합니다.',
  'recovery-failed':
    '자동으로 다시 시작해봤지만 앱이 살아나지 않았습니다. 로그를 확인하고 다시 배포해야 합니다.',
};

function ProjectServerSection({ projectId }: { projectId: number }) {
  // 처음 쓰는 사람용 안내를 다 읽고 연결까지 마치면 이 자리로 돌아온다
  const currentPath = useCurrentPath();
  const [sizeSelection, setSizeSelection] = useState<string>(SERVER_SIZE_FOLLOW_SETTING);
  const [deployMode, setDeployMode] = useState<ServerDeployMode>('NATIVE');
  const [bundledDb, setBundledDb] = useState<BundledDbEngine | typeof BUNDLED_DB_NONE>(
    BUNDLED_DB_NONE,
  );
  const [createError, setCreateError] = useState<string | null>(null);
  const [awaitingApproval, setAwaitingApproval] = useState(false);
  // 종료 확인을 받는 중인 서버. window.confirm 을 쓰지 않는 이유는 무엇을 잃는지
  // (데이터·과금·DB) 네 줄로 보여줘야 하는데 그 대화상자로는 못 하기 때문이다
  const [terminatingId, setTerminatingId] = useState<number | null>(null);
  const [terminateError, setTerminateError] = useState<string | null>(null);

  const queryClient = useQueryClient();
  const { data: servers = [], isLoading } = useProjectServerListQuery(QUERY_KEY, projectId);

  // EC2 는 사용자 AWS 에 실제 인스턴스를 만든다. 프로젝트에 CONNECTED 연결이 없으면
  // 서버가 404·409 로 막는데, 인프라 탭 맨 위에 그 선택이 있으니 미리 알린다
  const { data: infraSettings } = useQuery({
    queryKey: ['project-infra-settings', projectId],
    queryFn: () => getProjectInfrastructureSettings(projectId),
    enabled: !!projectId,
    gcTime: 0,
  });
  const isCloudConnected =
    infraSettings?.cloudConnectionId != null && infraSettings.status === 'CONNECTED';

  /*
    서버를 몇 크기로 띄울지(#187).

    서버는 instanceType 이 없으면 **적용된** 인프라 설정의 컴퓨트 등급으로 띄우고, 승인 대기
    중인 변경은 보지 않는다. 인프라 구성 카드와 같은 키라 그쪽에서 저장하면 여기도 다시 읽는다.

    읽기 전이거나 실패하면 등급을 모른다(undefined). 그때는 유형을 지어내지 않는다 —
    기본값이면 어차피 보내지 않으므로 서버가 정한다.
  */
  const { data: configuration } = useQuery({
    queryKey: ['project-infra-configuration', projectId],
    queryFn: () => getProjectInfrastructureConfiguration(projectId),
    enabled: !!projectId,
    gcTime: 0,
  });
  const appliedTier = configuration ? (configuration.settings?.computeTier ?? null) : undefined;
  const pendingTierNotice = configuration
    ? describePendingTier({
        appliedTier: configuration.settings?.computeTier ?? null,
        pendingTier: configuration.pendingChange?.computeTier ?? null,
      })
    : null;
  const sizing = resolveServerSizing({ appliedTier, selection: sizeSelection });
  const followSetting = resolveServerSizing({
    appliedTier,
    selection: SERVER_SIZE_FOLLOW_SETTING,
  });

  /*
    이 프로젝트의 EC2 서버에 붙은 도메인. 서버를 끄면 이 주소가 끊긴다.

    종료는 EIP 를 반납하는데, 그 주소를 가리키던 DNS 레코드도 함께 정리된다. 그걸 모르고
    끄면 "어제까지 되던 도메인이 왜 죽었지" 가 된다 — 종료 확인에서 미리 알린다.

    프론트 서버와 백엔드 서버가 같은 `AWS` 타깃을 쓰므로 여기서는 갈리지 않는다. 한
    프로젝트에 둘 다 있고 도메인도 둘이면 어느 쪽이 끊기는지 이 목록만으로는 모른다 —
    그래서 이름을 하나만 적을 때는 개수가 하나일 때로 제한한다.
  */
  const { data: domains = [] } = useProjectDomainListQuery(QUERY_KEY, projectId);
  const awsDomains = domains.filter((domain) => domain.hostingTarget === 'AWS');

  /*
    번들 DB 는 DOCKER 에서만 유효하다(NATIVE 와 함께 보내면 서버가 거절한다).

    고른 값을 effect 로 되돌리지 않는다 — 그러면 DOCKER 로 바꿨다 NATIVE 로 돌렸다 다시
    DOCKER 로 올 때 **사용자가 골라둔 엔진이 사라진다.** 대신 보낼 값만 여기서 갈라,
    화면의 선택은 그대로 두고 NATIVE 일 때는 필드를 빼서 보낸다.
  */
  const effectiveBundledDb = deployMode === 'DOCKER' ? bundledDb : BUNDLED_DB_NONE;

  const createMutation = useMutation({
    mutationFn: () =>
      postProjectServer(projectId, {
        // 인프라 설정대로면 보내지 않는다 — 서버가 누른 순간의 적용된 등급으로 정한다
        ...(sizing.requestInstanceType ? { instanceType: sizing.requestInstanceType } : {}),
        deployMode,
        ...(effectiveBundledDb === BUNDLED_DB_NONE ? {} : { bundledDbEngine: effectiveBundledDb }),
      }),
    onSuccess: (result) => {
      setCreateError(null);
      // 지금은 서버가 항상 승인을 요구하지만, 그 사실을 화면이 가정하지 않는다
      setAwaitingApproval(result.requiresApproval);
      void queryClient.invalidateQueries({ queryKey: ['project-server-list'] });
      void queryClient.invalidateQueries({ queryKey: ['project-approval-list'] });
    },
    onError: (error) => {
      setAwaitingApproval(false);
      setCreateError(extractApiErrorMessage(error) ?? '백엔드 서버를 만들지 못했습니다.');
    },
  });

  const terminateMutation = useMutation({
    mutationFn: (serverId: number) => postServerTerminate(serverId),
    onSuccess: () => {
      setTerminateError(null);
      setTerminatingId(null);
      void queryClient.invalidateQueries({ queryKey: ['project-server-list'] });
    },
    onError: (error) => {
      setTerminateError(extractApiErrorMessage(error) ?? '서버를 종료하지 못했습니다.');
    },
  });

  return (
    <section className="rounded-2xl border border-[#e2e8f0] bg-white p-5">
      <h2 className="text-[16px] font-bold text-[#0f172a]">백엔드 서버</h2>
      <p className="mt-1 text-[13px] leading-relaxed text-[#64748b]">
        당신의 AWS 계정에 EC2 인스턴스를 띄워 백엔드를 운영합니다. 프리뷰와 달리 계속 떠 있고,{' '}
        <b className="font-semibold text-[#475569]">켜져 있는 동안 과금됩니다.</b>
      </p>

      <div className="mt-4 grid max-w-2xl gap-3 sm:grid-cols-3">
        <label className="flex flex-col gap-1">
          <span className="text-[12px] font-medium text-[#475569]">인스턴스 유형</span>
          <select
            value={sizeSelection}
            onChange={(event) => setSizeSelection(event.target.value)}
            className="h-9 rounded-lg border border-[#e2e8f0] px-2.5 text-[13px]"
          >
            <option value={SERVER_SIZE_FOLLOW_SETTING}>
              {followSetting.settingInstanceType
                ? `설정대로 · ${followSetting.settingInstanceType} (${followSetting.sourceLabel})`
                : '인프라 설정대로'}
            </option>
            {SERVER_INSTANCE_TYPES.map((type) => (
              <option key={type} value={type}>
                {INSTANCE_TYPE_LABEL[type] ?? type}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-[12px] font-medium text-[#475569]">배포 방식</span>
          <select
            value={deployMode}
            onChange={(event) => setDeployMode(event.target.value as ServerDeployMode)}
            className="h-9 rounded-lg border border-[#e2e8f0] px-2.5 text-[13px]"
          >
            {DEPLOY_MODE_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-[12px] font-medium text-[#475569]">번들 DB</span>
          <select
            value={bundledDb}
            disabled={deployMode !== 'DOCKER'}
            onChange={(event) =>
              setBundledDb(event.target.value as BundledDbEngine | typeof BUNDLED_DB_NONE)
            }
            className="h-9 rounded-lg border border-[#e2e8f0] px-2.5 text-[13px] disabled:cursor-not-allowed disabled:bg-[#f8fafc] disabled:text-[#94a3b8]"
          >
            {BUNDLED_DB_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
      </div>

      {/*
        두 자리(인프라 구성의 등급, 이 칸)가 같은 값을 말하게 한다. 설정대로면 어떤 등급에서
        왔는지, 직접 골랐으면 설정과 다르다는 것을 적는다 — 말하지 않으면 사용자는 설정한
        등급으로 떴다고 여기고, 비용 추정과 실제 청구가 왜 다른지 모른다.
      */}
      {sizeSelection === SERVER_SIZE_FOLLOW_SETTING ? (
        appliedTier === undefined ? null : (
          <p className="mt-3 text-[12px] leading-relaxed text-[#64748b]">
            {appliedTier
              ? `인프라 구성의 컴퓨트 등급(${appliedTier})대로 ${followSetting.settingInstanceType} 인스턴스로 뜹니다. 등급은 아래 인프라 구성에서 바꿉니다.`
              : `인프라 구성이 아직 없어 기본값인 ${followSetting.settingInstanceType} 인스턴스로 뜹니다. 아래 인프라 구성에서 등급을 정하면 그 크기로 뜹니다.`}
          </p>
        )
      ) : sizing.differsFromSetting ? (
        <p className="mt-3 text-[12px] leading-relaxed text-[#b45309]">
          {`설정과 다르게 만듭니다 — ${followSetting.sourceLabel}(${sizing.settingInstanceType}) 대신 ${sizing.instanceType} 인스턴스로 뜹니다.${
            appliedTier ? ' 비용 추정은 설정 기준이라 이 서버의 실제 청구와 다릅니다.' : ''
          }`}
        </p>
      ) : null}
      {sizeSelection === SERVER_SIZE_FOLLOW_SETTING && pendingTierNotice ? (
        <p className="mt-2 text-[12px] leading-relaxed text-[#b45309]">{pendingTierNotice}</p>
      ) : null}

      {deployMode === 'DOCKER' ? (
        <p className="mt-3 text-[12px] leading-relaxed text-[#64748b]">
          저장소 루트에 <code className="font-mono text-[11px]">Dockerfile</code> 이 있어야 합니다.
          없으면 승인까지는 통과하고 빌드 단계에서 실패합니다.
        </p>
      ) : (
        <p className="mt-3 text-[12px] leading-relaxed text-[#64748b]">
          번들 DB는 <b className="font-semibold text-[#475569]">Dockerfile 로 이미지 빌드</b>를
          골라야 쓸 수 있습니다.
        </p>
      )}

      {effectiveBundledDb === BUNDLED_DB_NONE ? null : (
        <p className="mt-2 text-[12px] leading-relaxed text-[#64748b]">
          DB 컨테이너가 <b className="font-semibold text-[#475569]">이 EC2 안에</b> 함께 뜹니다 —
          인스턴스는 하나이고 과금도 하나입니다. 위 데이터베이스 섹션의{' '}
          <b className="font-semibold text-[#475569]">DB 전용 EC2</b>는 이것과 다릅니다. 그쪽은 앱과
          떨어진 EC2 를 <b className="font-semibold text-[#475569]">하나 더</b> 만들어서, 인스턴스가
          둘이 되고 서버를 끈 뒤에도 데이터가 남습니다.
        </p>
      )}

      {/* 실제로 뜰 유형을 본다. 등급이 MICRO 면 설정대로여도 t3.micro 다 */}
      {effectiveBundledDb !== BUNDLED_DB_NONE && sizing.instanceType === 't3.micro' ? (
        <p className="mt-2 text-[12px] leading-relaxed text-[#b45309]">
          t3.micro 는 메모리가 1GB 라 앱과 DB 를 함께 올리면 빠듯할 수 있습니다. 빌드나 기동이
          메모리 부족으로 죽으면 t3.small 로 올려보세요.
        </p>
      ) : null}

      {isCloudConnected ? null : (
        <p className="mt-3 text-[12px] leading-relaxed text-[#b45309]">
          백엔드 서버는 연결된 클라우드 계정이 있어야 만들 수 있습니다. 위 클라우드 연결 선택에서
          먼저 연결해 주세요.{' '}
          <Link
            to="/onboarding/cloud"
            search={{ returnTo: currentPath }}
            className="font-semibold underline underline-offset-2 hover:text-[#92400e]"
          >
            AWS가 처음이신가요?
          </Link>
        </p>
      )}

      <p className="mt-3 text-[12px] leading-relaxed text-[#64748b]">
        요청하면 승인 절차를 거칩니다. 승인 후 소스를 빌드하고 인스턴스를 띄우기까지 몇 분 걸립니다.
      </p>
      {createError ? <p className="mt-3 text-[12px] text-[#dc2626]">{createError}</p> : null}

      <button
        type="button"
        disabled={!isCloudConnected || createMutation.isPending}
        onClick={() => createMutation.mutate()}
        className="mt-3 h-9 cursor-pointer rounded-lg bg-[#0f172a] px-4 text-[13px] font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50"
      >
        {createMutation.isPending ? '요청하는 중...' : '백엔드 서버 만들기'}
      </button>

      {awaitingApproval ? (
        <div className="mt-4 rounded-xl border border-[#fcd34d] bg-[#fffbeb] px-4 py-3">
          <p className="text-[13px] font-semibold text-[#92400e]">승인을 기다리고 있습니다</p>
          <p className="mt-1 text-[12px] leading-relaxed text-[#b45309]">
            과금되는 자원이라 승인 절차를 거칩니다. 승인 탭에서 결정하면 빌드가 시작되고, 진행
            상황이 아래 목록에 나타납니다.
          </p>
          <button
            type="button"
            onClick={() => setAwaitingApproval(false)}
            className="mt-2 cursor-pointer text-[12px] font-medium text-[#b45309] hover:underline"
          >
            확인했습니다
          </button>
        </div>
      ) : null}

      {isLoading ? (
        <div className="mt-4 h-16 animate-pulse rounded-xl bg-[#f8fafc]" />
      ) : servers.length === 0 ? (
        <p className="mt-4 text-[13px] text-[#94a3b8]">마련된 백엔드 서버가 없습니다.</p>
      ) : (
        <ul className="mt-4 flex flex-col gap-2">
          {servers.map((server) => {
            const errorLabel = describeProvisionFailure(server);
            const hint = STATUS_HINT[server.status];
            /*
              도메인이 붙어 있으면 그쪽을 보여준다. 인스턴스의 Caddy 가 HTTPS 를 끝내므로
              https 에 포트도 없다 — 원시 EIP 주소(http · :8080)보다 사람이 쓰기 좋고,
              EIP 는 재배포 때 바뀔 수 있지만 도메인은 그대로다.
            */
            // 헬스는 RUNNING 일 때만 뜻이 있다. 빌드 중인 서버에 "앱 무응답" 은 당연한 말이다
            const healthState = server.status === 'RUNNING' ? resolveHealthState(server) : null;
            /*
              로그를 어디까지 볼 수 있는지는 서버가 살아 있는지에 달렸다.

              RUNNING 이면 인스턴스에 직접 물어 세 소스를 다 읽는다. FAILED 는 인스턴스가
              이미 없어서 원래는 아무것도 못 봤는데, 이제 종료 직전 부팅 로그를 남긴다 —
              **왜 안 떴는지 알 수 있는 유일한 자료**라 그것만 열어준다. 앱·HTTPS 를 함께
              열면 눌러도 오류만 본다.
            */
            const logSources: ServerLogSource[] =
              server.status === 'RUNNING'
                ? ['APP', 'BOOT', 'CADDY']
                : server.status === 'FAILED' && server.hasBootDiagnostics
                  ? ['BOOT']
                  : [];
            const healthHint = healthState ? HEALTH_HINT[healthState] : undefined;
            const safeUrl = toSafeHttpUrl(server.domainUrl) ?? toSafeHttpUrl(server.url);
            const hasDomain = toSafeHttpUrl(server.domainUrl) != null;
            const isConfirming = terminatingId === server.serverId;
            // 이미 종료된 서버는 지울 것이 없다. 실패한 서버는 자원이 일부 남아 있을 수
            // 있어 종료를 열어둔다 — 서버 쪽이 멱등이라 눌러서 손해 볼 일은 없다
            const canTerminate = server.status !== 'TERMINATED';

            return (
              // 도메인 화면에서 이 서버로 바로 건너오는 자리다
              <li
                key={server.serverId}
                id={`server-${server.serverId}`}
                className="scroll-mt-4 rounded-xl border border-[#f1f5f9] px-4 py-3"
              >
                <div className="flex items-center justify-between gap-2">
                  <p className="flex flex-wrap items-center gap-1.5 text-[13px] font-semibold text-[#0f172a]">
                    {server.instanceType ?? '인스턴스'}
                    {/*
                      한 프로젝트에 프론트 서버와 백엔드 서버가 함께 뜰 수 있다. 둘 다
                      "t3.micro" 로만 보이면 어느 쪽을 끄는지 모른 채 종료를 누르게 된다.
                      webOnly 가 null 인 옛 응답에는 아무것도 붙이지 않는다 — 모르면서
                      아는 척하느니 침묵하는 편이 낫다.
                    */}
                    {server.webOnly === true ? (
                      <span className="rounded-full bg-[#f0fdf4] px-2 py-0.5 text-[11px] font-medium text-[#15803d]">
                        프론트
                      </span>
                    ) : server.webOnly === false ? (
                      <span className="rounded-full bg-[#eff6ff] px-2 py-0.5 text-[11px] font-medium text-[#1d4ed8]">
                        백엔드
                      </span>
                    ) : null}
                  </p>
                  <div className="flex shrink-0 items-center gap-1.5">
                    {healthState ? (
                      <span
                        title={
                          server.lastHealthCheckAt
                            ? `마지막 확인 ${formatActivityTime(server.lastHealthCheckAt)}`
                            : undefined
                        }
                        className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${HEALTH_BADGE[healthState].className}`}
                      >
                        {HEALTH_BADGE[healthState].label}
                      </span>
                    ) : null}
                    <span className="rounded-full bg-[#f1f5f9] px-2 py-0.5 text-[11px] font-medium text-[#64748b]">
                      {STATUS_LABEL[server.status] ?? server.status}
                    </span>
                  </div>
                </div>

                {healthHint ? (
                  <p className="mt-1 text-[12px] leading-relaxed text-[#b91c1c]">{healthHint}</p>
                ) : null}

                {hint ? <p className="mt-1 text-[12px] text-[#64748b]">{hint}</p> : null}

                {safeUrl ? (
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <a
                      href={safeUrl}
                      target="_blank"
                      rel="noreferrer"
                      // 사용자 서버 주소(연결한 도메인일 수 있다)가 글자이자 링크다
                      data-ga-ignore
                      data-ga-label="서버 주소 열기"
                      className="break-all font-mono text-[12px] text-[#1d4ed8] underline underline-offset-2"
                    >
                      {safeUrl}
                    </a>
                    {hasDomain ? (
                      <span className="shrink-0 rounded-full bg-[#eff6ff] px-2 py-0.5 text-[11px] font-medium text-[#1d4ed8]">
                        연결된 도메인
                      </span>
                    ) : null}
                  </div>
                ) : null}

                {server.instanceId ? (
                  <p className="mt-1 font-mono text-[11px] text-[#94a3b8]">{server.instanceId}</p>
                ) : null}

                {errorLabel ? (
                  <p className="mt-2 text-[12px] text-[#b91c1c]">{errorLabel}</p>
                ) : null}
                {server.errorMessage ? (
                  <p className="mt-1 text-[11px] leading-relaxed text-[#94a3b8]">
                    {server.errorMessage}
                  </p>
                ) : null}

                {logSources.length > 0 ? (
                  <ServerLogViewer serverId={server.serverId} sources={logSources} />
                ) : null}

                {canTerminate ? (
                  isConfirming ? (
                    /*
                      되돌릴 수 없는 작업이라 무엇을 잃는지 먼저 읽히게 한다. 특히 DB 는
                      별개 자원이라 함께 사라지지 않는데, 적어두지 않으면 서버를 껐으니
                      DB 과금도 멈췄으리라 여기고 그대로 두게 된다.
                    */
                    <div className="mt-3 rounded-xl border border-[#fecaca] bg-[#fef2f2] px-3.5 py-3">
                      <p className="text-[13px] font-semibold text-[#991b1b]">
                        이 서버를 종료할까요?
                      </p>
                      <ul className="mt-1.5 flex list-disc flex-col gap-0.5 pl-4 text-[12px] leading-relaxed text-[#b91c1c]">
                        <li>되돌릴 수 없습니다. 다시 만들려면 처음부터 배포해야 합니다.</li>
                        <li>이 인스턴스 청구는 종료하는 순간 멈춥니다.</li>
                        {/*
                          프론트 서버와 백엔드 서버는 잃는 것이 다르다.

                          프론트(webOnly)는 정적 결과물만 서빙하고 그건 배포 때마다 다시
                          만들어진다 — **서버에 잃을 데이터가 없다.** 번들 DB 도 붙일 수
                          없어서(서버가 거절한다) "DB 는 별개" 도 이 서버와는 무관한 말이다.
                          그 두 줄을 그대로 두면 없는 걱정을 시키고, 정작 진짜 결과 —
                          사이트가 닫힌다는 것 — 는 안 적히게 된다.
                        */}
                        {server.webOnly === true ? (
                          <li>
                            이 서버로 서빙하던 프론트 사이트가 더 이상 열리지 않습니다. 다시
                            배포하면 새 서버가 뜨고 주소도 새로 받습니다.
                          </li>
                        ) : (
                          <>
                            <li>서버에 쌓인 데이터는 사라집니다.</li>
                            <li>
                              데이터베이스는 별개 자원이라 남습니다 — 필요하면 따로 정리하세요.
                            </li>
                          </>
                        )}
                        {awsDomains.length > 0 ? (
                          <li>
                            연결된 도메인이 끊깁니다
                            {awsDomains.length === 1 && awsDomains[0].hostname
                              ? ` — ${awsDomains[0].hostname}`
                              : ''}
                            . 서버를 다시 만들면 도메인도 다시 연결해야 합니다.
                          </li>
                        ) : null}
                      </ul>
                      {terminateError ? (
                        <p className="mt-2 text-[12px] text-[#dc2626]">{terminateError}</p>
                      ) : null}
                      <div className="mt-3 flex gap-2">
                        <button
                          type="button"
                          disabled={terminateMutation.isPending}
                          onClick={() => {
                            setTerminatingId(null);
                            setTerminateError(null);
                          }}
                          className="h-8 cursor-pointer rounded-lg border border-[#fecaca] bg-white px-3 text-[12px] font-semibold text-[#64748b] disabled:cursor-not-allowed disabled:opacity-50"
                        >
                          취소
                        </button>
                        <button
                          type="button"
                          disabled={terminateMutation.isPending}
                          onClick={() => terminateMutation.mutate(server.serverId)}
                          className="h-8 cursor-pointer rounded-lg bg-[#b91c1c] px-3 text-[12px] font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50"
                        >
                          {terminateMutation.isPending ? '종료하는 중...' : '종료합니다'}
                        </button>
                      </div>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        setTerminatingId(server.serverId);
                        setTerminateError(null);
                      }}
                      className="mt-3 cursor-pointer text-[12px] font-semibold text-[#dc2626] hover:underline"
                    >
                      서버 종료
                    </button>
                  )
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

export default ProjectServerSection;
