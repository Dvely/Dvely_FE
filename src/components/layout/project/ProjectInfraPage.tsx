import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useCloudConnectionListQuery } from '@/api/cloudConnections';
import { useCurrentPath } from '@/hooks/useLeaveForSetup';
import {
  deleteProjectCostBudget,
  deleteProjectInfrastructureSettings,
  getProjectChatSettings,
  getProjectCostBudget,
  getProjectInfrastructureConfiguration,
  getProjectInfrastructureSettings,
  patchProjectChatSettings,
  putProjectCostBudget,
  putProjectInfrastructureConfiguration,
  putProjectInfrastructureSettings,
} from '@/api/projects';
import CloudConnectSheet from '@/components/layout/project/CloudConnectSheet';
import ProjectDatabaseSection from '@/components/layout/project/ProjectDatabaseSection';
import ProjectRuntimeSection from '@/components/layout/project/ProjectRuntimeSection';
import ProjectServerSection from '@/components/layout/project/ProjectServerSection';
import {
  FALLBACK_INSTANCE_TYPE,
  describeEstimateBasis,
  describePendingTier,
  instanceTypeForTier,
} from '@/lib/computeTier';
import {
  computeTierSchema,
  type ComputeTier,
  type DeploymentArchitecture,
  type NetworkAccess,
  type StorageType,
} from '@/types/common.enum';

type InfraConfigurationForm = {
  deploymentArchitecture: DeploymentArchitecture;
  computeTier: ComputeTier;
  storageType: StorageType;
  networkAccess: NetworkAccess;
};

/** 저장된 구성이 없을 때 칸의 처음 값 */
const INFRA_FORM_DEFAULTS: InfraConfigurationForm = {
  deploymentArchitecture: 'SERVERLESS',
  computeTier: 'SMALL',
  storageType: 'NONE',
  networkAccess: 'PUBLIC',
};

function pickInfraForm(values: InfraConfigurationForm): InfraConfigurationForm {
  return {
    deploymentArchitecture: values.deploymentArchitecture,
    computeTier: values.computeTier,
    storageType: values.storageType,
    networkAccess: values.networkAccess,
  };
}

/**
 * 에이전트가 어느 단계에서 사용자를 멈춰 세울지. 서버 스키마에 다섯 개가 다 있는데
 * 화면에는 둘만 나와 있어서, 나머지 셋은 켜고 끌 방법이 없었다.
 */
const CHAT_APPROVAL_GATES = [
  { field: 'changeApprovalRequired', label: '코드 변경 승인' },
  { field: 'deploymentApprovalRequired', label: '배포 승인' },
  { field: 'domainApprovalRequired', label: '도메인 승인' },
  { field: 'infraApprovalRequired', label: '인프라 승인' },
  { field: 'resultApprovalRequired', label: '결과 승인' },
] as const;

type ChatApprovalField = (typeof CHAT_APPROVAL_GATES)[number]['field'];

type ProjectInfraPageProps = {
  projectId: number;
};

function ProjectInfraPage({ projectId }: ProjectInfraPageProps) {
  const currentPath = useCurrentPath();
  const [isConnectSheetOpen, setIsConnectSheetOpen] = useState(false);
  const [budgetAmount, setBudgetAmount] = useState('');
  /*
    인프라 구성 칸에서 사용자가 바꾼 것만 담는다. 바꾸지 않은 칸은 저장된 값을 보여 준다.

    전에는 네 칸이 저장된 값을 읽지 않고 SERVERLESS·SMALL·NONE·PUBLIC 으로 시작했다.
    그래서 한 칸만 바꿔 저장해도 **보이지 않던 나머지가 그 기본값으로 덮였다.** 서버 생성이
    등급을 따르게 된 뒤로는(#187) 그 덮어쓰기가 다음 서버의 크기를 조용히 바꾼다.
  */
  const [formDraft, setFormDraft] = useState<Partial<InfraConfigurationForm>>({});
  const [formError, setFormError] = useState<string | null>(null);

  const queryClient = useQueryClient();
  const { data: connections = [], isLoading: isConnectionsLoading } =
    useCloudConnectionListQuery('project-infra-page');
  const { data: infraSettings, isLoading: isInfraLoading } = useQuery({
    queryKey: ['project-infra-settings', projectId],
    queryFn: () => getProjectInfrastructureSettings(projectId),
    enabled: !!projectId,
    gcTime: 0,
  });
  const { data: configuration } = useQuery({
    queryKey: ['project-infra-configuration', projectId],
    queryFn: () => getProjectInfrastructureConfiguration(projectId),
    enabled: !!projectId,
    gcTime: 0,
  });
  const { data: chatSettings } = useQuery({
    queryKey: ['project-chat-settings', projectId],
    queryFn: () => getProjectChatSettings(projectId),
    enabled: !!projectId,
    gcTime: 0,
  });
  const { data: budget } = useQuery({
    queryKey: ['project-cost-budget', projectId],
    queryFn: () => getProjectCostBudget(projectId),
    enabled: !!projectId,
    gcTime: 0,
  });

  /*
    칸의 처음 값. 승인을 기다리는 변경이 있으면 그것이 사용자가 마지막으로 고른 값이다.
    적용된 값(settings)과 다를 수 있어서, 무엇이 지금 서버에 쓰이는지는 아래에 따로 적는다.
  */
  const savedForm = configuration?.pendingChange ?? configuration?.settings ?? null;
  const form: InfraConfigurationForm = {
    ...INFRA_FORM_DEFAULTS,
    ...(savedForm ? pickInfraForm(savedForm) : {}),
    ...formDraft,
  };
  const updateForm = (patch: Partial<InfraConfigurationForm>) =>
    setFormDraft((draft) => ({ ...draft, ...patch }));

  /*
    등급이 실제로 어떤 서버로 뜨는지(#187). 서버(Dvely/Dvely_springboot#597)는 서버 생성에
    instanceType 이 없으면 **적용된** 등급을 쓰고, 승인 대기 중인 변경은 보지 않는다.
  */
  const appliedTier = configuration?.settings?.computeTier ?? null;
  const pendingTierNotice = configuration
    ? describePendingTier({
        appliedTier,
        pendingTier: configuration.pendingChange?.computeTier ?? null,
      })
    : null;
  const isTierChanged = savedForm != null && form.computeTier !== savedForm.computeTier;
  const estimateBasis =
    budget?.costAvailable && budget.estimatedMonthlyCost != null
      ? describeEstimateBasis({
          provider: budget.provider,
          deploymentArchitecture: configuration?.settings?.deploymentArchitecture ?? null,
          computeTier: appliedTier,
        })
      : null;

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ['project-infra-settings', projectId] });
    void queryClient.invalidateQueries({ queryKey: ['project-infra-configuration', projectId] });
    void queryClient.invalidateQueries({ queryKey: ['project-chat-settings', projectId] });
    void queryClient.invalidateQueries({ queryKey: ['project-cost-budget', projectId] });
  };

  const selectConnectionMutation = useMutation({
    mutationFn: (cloudConnectionId: number) =>
      putProjectInfrastructureSettings(projectId, { cloudConnectionId }),
    onSuccess: invalidate,
  });
  const saveConfigMutation = useMutation({
    mutationFn: () => putProjectInfrastructureConfiguration(projectId, form),
    onSuccess: () => {
      // 저장한 값이 이제 저장된 값이다. 다시 읽은 구성을 보여 준다
      setFormDraft({});
      invalidate();
    },
  });
  const saveBudgetMutation = useMutation({
    mutationFn: () =>
      putProjectCostBudget(projectId, {
        monthlyBudgetAmount: Number(budgetAmount),
        currency: budget?.currency || 'USD',
      }),
    onSuccess: invalidate,
  });

  const handleToggleChat = async (field: ChatApprovalField) => {
    if (!chatSettings) return;
    try {
      await patchProjectChatSettings(projectId, {
        ...chatSettings,
        [field]: !chatSettings[field],
      });
      invalidate();
    } catch (error) {
      setFormError(error instanceof Error ? error.message : '승인 정책을 저장하지 못했습니다.');
    }
  };

  return (
    <div className="flex flex-col gap-5">
      {formError ? <p className="text-[12px] text-[#dc2626]">{formError}</p> : null}

      <section className="rounded-2xl border border-[#e2e8f0] bg-white p-5">
        <h2 className="text-[16px] font-bold text-[#0f172a]">클라우드 연결 선택</h2>
        <p className="mt-1 text-[13px] text-[#64748b]">
          계정에 등록된 BYOC 연결을 이 프로젝트에 사용합니다.
        </p>
        {isInfraLoading || isConnectionsLoading ? (
          <div className="mt-4 h-16 animate-pulse rounded-xl bg-[#f8fafc]" />
        ) : connections.length === 0 ? (
          /*
            연결이 없으면 이 카드가 통째로 비어 있었다. RDS·백엔드 서버가 여기서 막히는데
            어디서 연결을 만드는지는 다른 화면(설정)이라, 빈 카드만 보면 길이 끊긴다.
          */
          <div className="mt-4 rounded-xl border border-dashed border-[#e2e8f0] px-4 py-5 text-center">
            <p className="text-[13px] text-[#64748b]">등록된 클라우드 연결이 없습니다.</p>
            <p className="mt-1 text-[12px] leading-relaxed text-[#94a3b8]">
              AWS 계정을 등록하면 여기에서 고를 수 있습니다. 이 화면을 떠나지 않고 등록할 수
              있습니다.
            </p>
            <div className="mt-3 flex justify-center gap-3">
              {/* 탭을 떠나지 않고 시트에서 등록하고, 검증이 끝나면 그 자리에서 이 프로젝트에 붙인다 */}
              <button
                type="button"
                onClick={() => setIsConnectSheetOpen(true)}
                className="cursor-pointer text-[12px] font-semibold text-[#0f172a] underline underline-offset-2"
              >
                여기서 연결 등록하기
              </button>
              <Link
                to="/onboarding/cloud"
                search={{ returnTo: currentPath }}
                className="text-[12px] font-semibold text-[#7c3aed] underline underline-offset-2"
              >
                AWS가 처음이신가요?
              </Link>
            </div>
          </div>
        ) : (
          <ul className="mt-4 flex flex-col gap-2">
            {connections.map((connection) => {
              const selected = infraSettings?.cloudConnectionId === connection.cloudConnectionId;

              return (
                <li
                  key={connection.cloudConnectionId}
                  className="flex items-center justify-between rounded-xl border border-[#f1f5f9] px-4 py-3"
                >
                  <div>
                    <p className="text-[13px] font-semibold text-[#0f172a]">
                      {connection.displayName}
                    </p>
                    <p className="text-[11px] text-[#94a3b8]">
                      {connection.provider} · {connection.region} · {connection.status}
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={selected || selectConnectionMutation.isPending}
                    onClick={() => selectConnectionMutation.mutate(connection.cloudConnectionId)}
                    className="h-8 rounded-lg border border-[#e2e8f0] px-3 text-[12px] font-semibold disabled:opacity-50"
                  >
                    {selected ? '선택됨' : '선택'}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        {infraSettings?.cloudConnectionId ? (
          <button
            type="button"
            onClick={() => {
              void deleteProjectInfrastructureSettings(projectId).then(invalidate);
            }}
            className="mt-3 text-[12px] font-semibold text-[#dc2626]"
          >
            프로젝트 클라우드 연결 해제
          </button>
        ) : null}
      </section>

      {/* 런타임이 DB 소유 주체를 정하므로(서버형이면 자동 마련) DB 섹션보다 먼저 둔다 */}
      <ProjectRuntimeSection projectId={projectId} />

      {/* RDS·DOCKER 가 위 클라우드 연결에 의존하므로 그 아래에 둔다 */}
      <ProjectDatabaseSection projectId={projectId} />

      {/* 백엔드 서버는 DB 를 물고 뜨므로(DATABASE_URL 주입) DB 섹션 다음에 둔다 */}
      <ProjectServerSection projectId={projectId} />

      <section className="rounded-2xl border border-[#e2e8f0] bg-white p-5">
        <h2 className="text-[16px] font-bold text-[#0f172a]">인프라 구성</h2>
        <p className="mt-1 text-[13px] text-[#64748b]">
          현재 구성:{' '}
          {configuration?.settings
            ? `${configuration.settings.deploymentArchitecture} · ${configuration.settings.computeTier}`
            : '미설정'}
        </p>
        {/*
          컴퓨트 등급은 새 백엔드 서버의 기본 크기다(#187). 서버 섹션의 "설정대로" 와 같은 값을
          여기서도 말한다 — 두 자리가 서로 다른 말을 하면 사용자는 어느 쪽이 맞는지 모른다.
        */}
        <p className="mt-1 text-[12px] leading-relaxed text-[#64748b]">
          {configuration?.settings
            ? `새 백엔드 서버는 적용된 등급(${appliedTier})대로 ${instanceTypeForTier(configuration.settings.computeTier)} 인스턴스로 뜹니다.`
            : `아직 적용된 구성이 없어 새 백엔드 서버는 기본값인 ${FALLBACK_INSTANCE_TYPE} 인스턴스로 뜹니다.`}
        </p>
        {pendingTierNotice ? (
          <p className="mt-1 text-[12px] leading-relaxed text-[#b45309]">{pendingTierNotice}</p>
        ) : null}
        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          <select
            value={form.deploymentArchitecture}
            onChange={(event) =>
              updateForm({ deploymentArchitecture: event.target.value as DeploymentArchitecture })
            }
            className="h-9 rounded-lg border border-[#e5e7eb] px-3 text-[13px]"
          >
            <option value="SERVER">SERVER</option>
            <option value="CONTAINER">CONTAINER</option>
            <option value="SERVERLESS">SERVERLESS</option>
          </select>
          <select
            value={form.computeTier}
            onChange={(event) => updateForm({ computeTier: event.target.value as ComputeTier })}
            className="h-9 rounded-lg border border-[#e5e7eb] px-3 text-[13px]"
          >
            {computeTierSchema.options.map((tier) => (
              <option key={tier} value={tier}>
                {`${tier} · 서버 ${instanceTypeForTier(tier)}`}
              </option>
            ))}
          </select>
          <select
            value={form.storageType}
            onChange={(event) => updateForm({ storageType: event.target.value as StorageType })}
            className="h-9 rounded-lg border border-[#e5e7eb] px-3 text-[13px]"
          >
            <option value="NONE">NONE</option>
            <option value="OBJECT_STORAGE">OBJECT_STORAGE</option>
          </select>
          <select
            value={form.networkAccess}
            onChange={(event) => updateForm({ networkAccess: event.target.value as NetworkAccess })}
            className="h-9 rounded-lg border border-[#e5e7eb] px-3 text-[13px]"
          >
            <option value="PUBLIC">PUBLIC</option>
            <option value="PRIVATE">PRIVATE</option>
          </select>
        </div>
        {isTierChanged ? (
          <p className="mt-2 text-[12px] leading-relaxed text-[#64748b]">
            {`고른 등급(${form.computeTier})을 저장해 적용되면 새 백엔드 서버가 ${instanceTypeForTier(form.computeTier)} 인스턴스로 뜹니다. 이미 떠 있는 서버의 크기는 바뀌지 않습니다.`}
          </p>
        ) : null}
        <button
          type="button"
          disabled={saveConfigMutation.isPending}
          onClick={() => saveConfigMutation.mutate()}
          className="mt-3 h-9 rounded-lg bg-[#0f172a] px-4 text-[13px] font-semibold text-white disabled:opacity-50"
        >
          구성 저장
        </button>
      </section>

      <section className="rounded-2xl border border-[#e2e8f0] bg-white p-5">
        <h2 className="text-[16px] font-bold text-[#0f172a]">Chat 승인 정책</h2>
        {chatSettings ? (
          <div className="mt-3 flex flex-wrap gap-2">
            {CHAT_APPROVAL_GATES.map((gate) => {
              const isOn = chatSettings[gate.field];

              return (
                <button
                  key={gate.field}
                  type="button"
                  aria-pressed={isOn}
                  onClick={() => void handleToggleChat(gate.field)}
                  className={`h-8 cursor-pointer rounded-lg border px-3 text-[12px] font-semibold ${
                    isOn
                      ? 'border-[#c4b5fd] bg-[#faf5ff] text-[#4c1d95]'
                      : 'border-[#e2e8f0] text-[#64748b]'
                  }`}
                >
                  {gate.label} {isOn ? 'ON' : 'OFF'}
                </button>
              );
            })}
          </div>
        ) : (
          <div className="mt-3 h-8 w-48 animate-pulse rounded bg-[#f8fafc]" />
        )}
      </section>

      <section className="rounded-2xl border border-[#e2e8f0] bg-white p-5">
        <h2 className="text-[16px] font-bold text-[#0f172a]">월 예산</h2>
        <p className="mt-1 text-[13px] text-[#64748b]">
          상태 {budget?.budgetStatus ?? '-'} · 예상 비용 {budget?.estimatedMonthlyCost ?? '-'}
        </p>
        {/* 추정이 무엇을 기준으로 한 값인지(#187). 서버형이 아니면 실제 EC2 금액과 갈린다 */}
        {estimateBasis ? (
          <p className="mt-1 text-[12px] leading-relaxed text-[#64748b]">{estimateBasis}</p>
        ) : null}
        <div className="mt-3 flex flex-wrap gap-2">
          <input
            value={budgetAmount}
            onChange={(event) => setBudgetAmount(event.target.value)}
            placeholder="금액"
            className="h-9 w-full min-w-0 rounded-lg border border-[#e5e7eb] px-3 text-[13px] sm:w-40"
          />
          <button
            type="button"
            onClick={() => saveBudgetMutation.mutate()}
            className="h-9 rounded-lg bg-[#0f172a] px-4 text-[13px] font-semibold text-white"
          >
            예산 저장
          </button>
          <button
            type="button"
            onClick={() => {
              void deleteProjectCostBudget(projectId).then(invalidate);
            }}
            className="h-9 rounded-lg border border-[#e2e8f0] px-4 text-[13px] font-semibold"
          >
            예산 삭제
          </button>
        </div>
      </section>
      <CloudConnectSheet
        open={isConnectSheetOpen}
        onOpenChange={setIsConnectSheetOpen}
        projectId={projectId}
        returnPath={currentPath}
      />
    </div>
  );
}

export default ProjectInfraPage;
