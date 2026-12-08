import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { Crosshair, ExternalLink, RotateCcw, X } from 'lucide-react';
import { extractApiErrorMessage } from '@/utils/response';
import type { AgentPreviewPhase } from '@/components/layout/project/agentPreview.utils';
import {
  PREVIEW_CLOSE_CONSEQUENCE,
  PREVIEW_CLOSE_LABEL,
  type PreviewCloseState,
} from '@/lib/previewClose';
import type { PreviewPinMark, PreviewShot } from '@/lib/previewPin';
import { PreviewPinOverlay } from '@/components/layout/project/PreviewPinLayer';
import { usePreviewPinBridge } from '@/components/layout/project/usePreviewPinBridge';

type AgentSitePreviewPanelProps = {
  phase: AgentPreviewPhase;
  previewUrl: string;
  frameKey: number;
  isLoading: boolean;
  isProvisioning: boolean;
  /** 다시 띄우기가 새로 빌드하지 않고 살던 컨테이너에 도로 붙었는지 */
  didReattach: boolean;
  failureReason: string;
  onLoadPreview: () => void;
  /** 떠 있던 컨테이너를 버리고 처음부터 다시 짓는다. 멀쩡한 프리뷰도 죽는다 */
  onForceRebuild: () => void;
  /** 지금 닫아도 되는지. 잠겼으면 그 이유를 버튼 옆에 보여준다(`derivePreviewCloseState`) */
  closeState: PreviewCloseState;
  isClosingPreview: boolean;
  /** 닫기가 실패했을 때 보여줄 문장. 없으면 빈 문자열 */
  closeError: string;
  /**
   * 프리뷰가 떠 있는 채로 다시 띄우기·버리고 새로 빌드가 실패했을 때의 문장. 없으면 빈 문자열.
   * 떠 있는 동안에는 아래 실패 화면(failureReason)이 그려지지 않아, 여기 따로 보여 준다
   */
  rebuildError?: string;
  /** 실패 화면에서 다음 행동으로 보낼 곳(상한 → 설정 > 프리뷰). 없으면 버튼을 그리지 않는다 */
  failureAction?: { label: string; onClick: () => void } | null;
  /** 컨테이너를 끈다. 되돌릴 수 없으므로 확인을 받은 뒤에만 부른다 */
  onClosePreview: () => void;
  /**
   * 프리뷰에서 짚기(#211, 설계 §16.5). 짚은 곳은 대화 입력창의 칩이 되므로 상태는 페이지가 갖는다. 없으면 짚기 버튼을
   * 그리지 않는다
   */
  pin?: {
    marks: PreviewPinMark[];
    setMarks: Dispatch<SetStateAction<PreviewPinMark[]>>;
    active: boolean;
    onActiveChange: (active: boolean) => void;
  };
  /**
   * 화면 찍기(변경 전후 비교). 새 문서의 브리지가 찍기를 알면 찍는 함수를, 아니면 null 을 준다 — 문서가 새로
   * 뜰 때마다 다시 부른다. 그래서 부르는 쪽은 "고친 뒤 새로 뜬 화면" 이 언제 준비됐는지 안다.
   */
  onCaptureReady?: (capture: (() => Promise<PreviewShot | null>) | null) => void;
};

function PreviewSkeleton() {
  return (
    <div aria-hidden="true" className="flex min-h-0 flex-1 flex-col bg-white">
      <div className="h-10 border-b border-[#e2e8f0] bg-[#f8fafc]" />
      <div className="flex min-h-0 flex-1 flex-col gap-3 p-6">
        <div className="h-8 w-1/3 rounded-lg bg-[#e2e8f0]" />
        <div className="h-4 w-2/3 rounded bg-[#e2e8f0]" />
        <div className="h-4 w-1/2 rounded bg-[#e2e8f0]" />
        <div className="mt-4 min-h-0 flex-1 rounded-xl bg-[#f1f5f9]" />
      </div>
    </div>
  );
}

function AgentSitePreviewPanel({
  phase,
  previewUrl,
  frameKey,
  isLoading,
  isProvisioning,
  didReattach,
  failureReason,
  onLoadPreview,
  onForceRebuild,
  closeState,
  isClosingPreview,
  closeError,
  rebuildError = '',
  failureAction = null,
  onClosePreview,
  pin,
  onCaptureReady,
}: AgentSitePreviewPanelProps) {
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const [ownMarks, setOwnMarks] = useState<PreviewPinMark[]>([]);
  const pinMarks = pin?.marks ?? ownMarks;
  const setPinMarks = pin?.setMarks ?? setOwnMarks;
  const bridge = usePreviewPinBridge({ iframeRef, frameKey, previewUrl, setMarks: setPinMarks });
  const canPin = Boolean(pin) && bridge.status === 'ready';
  const { canCapture, capture } = bridge;
  useEffect(() => {
    onCaptureReady?.(canCapture ? capture : null);
  }, [canCapture, capture, frameKey, previewUrl, onCaptureReady]);
  const isPinning = Boolean(pin?.active) && canPin;
  /*
    닫기 확인을 연 프리뷰 주소. 주소가 바뀌면(다시 띄움·토큰 회전) 확인이 저절로 걷힌다 —
    다른 프리뷰를 두고 연 확인이 새 프리뷰 위에 남아 있으면 엉뚱한 것을 닫게 된다.
  */
  const [confirmingCloseUrl, setConfirmingCloseUrl] = useState<string | null>(null);
  const isConfirmingClose = confirmingCloseUrl !== null && confirmingCloseUrl === previewUrl;
  const closeBlockedReason = closeState.kind === 'blocked' ? closeState.reason : null;

  if (isLoading || isProvisioning) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <PreviewSkeleton />
        {isProvisioning ? (
          <p className="border-t border-[#e2e8f0] bg-white px-4 py-3 text-center text-[12px] text-[#64748b]">
            프리뷰 컨테이너를 준비하고 있습니다. 완료되면 자동으로 열립니다.
          </p>
        ) : null}
      </div>
    );
  }

  if (phase === 'ready') {
    /*
      프레임이 살아 있는지 화면은 알 수 없다.

      프리뷰는 다른 오리진이라 iframe 이 404·502 를 받아도 onload 는 그냥 성공으로
      불린다. 서버 세션이 ACTIVE 인 채 뒤의 컨테이너만 정리된 경우가 실제로 생기는데
      (레포 연결 뒤 임시 프리뷰가 회수된다), 그때 화면에는 죽은 프레임이 남고 되살릴
      버튼은 없는 상태였다 — 중앙 CTA 는 ready 가 아닐 때만 나오기 때문이다.

      자동 감지가 불가능하니 사람이 누를 수 있는 길을 항상 열어 둔다.
    */
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        {/*
          도구줄은 늘 한 줄이고 높이가 정해져 있다(#225).

          안내 문구가 길어져 두 줄이 되면 아래 미리보기가 작업 도중에 통째로 내려간다 — 짚은 자리와 실제 단추가
          어긋나 보이고, 고치기 전·후 찍은 화면의 크기도 달라진다. 그래서 문구는 한 줄로 자르고(전체는 title),
          단추는 줄바꿈도 줄어들지도 않는다. 폭이 모자라면(휴대폰) 문구는 앞머리만 남기고 도구줄을 옆으로 민다.
        */}
        <div
          data-testid="preview-toolbar"
          className="flex h-12 shrink-0 flex-nowrap items-center gap-2 overflow-x-auto overflow-y-hidden border-b border-[#e2e8f0] bg-white px-4"
        >
          {/*
            잠근 이유는 버튼 옆에 그대로 적는다. 이유 없이 잠그면 고장과 구별되지 않는다(#173 과 같은 원칙).
          */}
          {closeBlockedReason ? (
            <p
              className="min-w-24 flex-1 truncate text-[12px] leading-relaxed text-[#64748b]"
              role="status"
              title={closeBlockedReason}
            >
              {closeBlockedReason}
            </p>
          ) : null}
          {/* 안내가 없을 때도 단추는 오른쪽에 붙는다. 넘칠 때는 auto 여백이 0 이 되어 왼쪽이 잘리지 않는다 */}
          <div className="ml-auto flex shrink-0 items-center gap-2">
            {pin ? (
              <button
                type="button"
                aria-pressed={isPinning}
                onClick={() => pin.onActiveChange(!isPinning)}
                disabled={!canPin}
                title={
                  bridge.status === 'unavailable'
                    ? '이 프리뷰에서는 짚을 수 없습니다 — 다시 띄우기를 눌러 보세요'
                    : bridge.status === 'pending'
                      ? '프리뷰를 확인하는 중입니다'
                      : '프리뷰에서 고칠 곳을 짚어 대화에 붙입니다'
                }
                data-ga-label="프리뷰 짚기"
                className={`inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-lg border px-3 whitespace-nowrap py-1.5 text-[12px] font-medium transition disabled:cursor-not-allowed disabled:opacity-50 ${
                  isPinning
                    ? 'border-[#7c3aed] bg-[#7c3aed] text-white hover:bg-[#6d28d9]'
                    : 'border-[#e2e8f0] bg-white text-[#334155] hover:bg-[#f8fafc]'
                }`}
              >
                <Crosshair className="size-3.5" />
                {isPinning ? '짚기 끝내기' : '짚기'}
              </button>
            ) : null}
            <button
              type="button"
              onClick={onLoadPreview}
              // 닫는 동안 다시 띄우면 닫히는 세션에 도로 붙거나 새로 띄우는 것과 엇갈린다
              disabled={isClosingPreview}
              className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-lg border border-[#e2e8f0] bg-white px-3 py-1.5 whitespace-nowrap text-[12px] font-medium text-[#334155] transition hover:bg-[#f8fafc] disabled:cursor-not-allowed disabled:opacity-50"
            >
              <RotateCcw className="size-3.5" />
              다시 띄우기
            </button>
            <a
              href={previewUrl}
              target="_blank"
              rel="noopener noreferrer"
              /*
                프리뷰 주소에는 열람 토큰이 실린다. 지금은 같은 오리진이라 link_url 로 나가지 않지만,
                게이트웨이를 다른 호스트로 옮기는 순간 외부 링크가 되어 토큰째 나간다 — 미리 막는다
              */
              data-ga-ignore
              data-ga-label="프리뷰 새 탭에서 보기"
              className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-lg border border-[#e2e8f0] bg-white px-3 py-1.5 whitespace-nowrap text-[12px] font-medium text-[#334155] transition hover:bg-[#f8fafc]"
            >
              <ExternalLink className="size-3.5" />새 탭에서 보기
            </a>
            <button
              type="button"
              onClick={() => setConfirmingCloseUrl(previewUrl)}
              disabled={closeBlockedReason !== null || isClosingPreview || isConfirmingClose}
              className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-lg border border-[#e2e8f0] bg-white px-3 py-1.5 whitespace-nowrap text-[12px] font-medium text-[#b91c1c] transition hover:bg-[#fef2f2] disabled:cursor-not-allowed disabled:opacity-50"
            >
              <X className="size-3.5" />
              {isClosingPreview ? '닫는 중' : PREVIEW_CLOSE_LABEL}
            </button>
          </div>
        </div>
        {/*
          닫기 전에 무엇을 잃는지 말한다(#184).

          되돌릴 수 없다. 컨테이너가 꺼지면 새 탭으로 열어 둔 주소까지 죽고, 다시 보려면 처음부터
          빌드해야 한다(수십 초에서 수 분). 작업이 띄운 프리뷰면 잃는 것이 더 있을 수 있어
          `closeState.warning` 을 덧붙인다.
        */}
        {isConfirmingClose ? (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#fecaca] bg-[#fef2f2] px-4 py-2">
            <div className="flex min-w-0 flex-col gap-1">
              <p className="text-[12px] leading-relaxed text-[#991b1b]">
                {PREVIEW_CLOSE_CONSEQUENCE}
              </p>
              {closeState.kind === 'allowed' && closeState.warning ? (
                <p className="text-[12px] leading-relaxed text-[#991b1b]">{closeState.warning}</p>
              ) : null}
            </div>
            <div className="flex shrink-0 gap-2">
              <button
                type="button"
                onClick={() => setConfirmingCloseUrl(null)}
                className="cursor-pointer rounded-lg border border-[#e2e8f0] bg-white px-3 py-1.5 text-[12px] font-semibold text-[#64748b] transition hover:bg-[#f8fafc]"
              >
                취소
              </button>
              <button
                type="button"
                onClick={() => {
                  setConfirmingCloseUrl(null);
                  onClosePreview();
                }}
                className="cursor-pointer rounded-lg bg-[#b91c1c] px-3 py-1.5 text-[12px] font-semibold text-white transition hover:bg-[#991b1b]"
              >
                닫기
              </button>
            </div>
          </div>
        ) : null}
        {closeError || rebuildError ? (
          <p
            className="border-b border-[#fecaca] bg-[#fef2f2] px-4 py-2 text-[12px] leading-relaxed whitespace-pre-line text-[#991b1b]"
            role="alert"
          >
            {closeError || rebuildError}
          </p>
        ) : null}
        {/*
          다시 붙기만 하고 끝났을 때의 안내다.

          여기까지 왔다는 건 컨테이너가 살아 있고 그 안의 앱도 응답한다는 뜻이다 —
          안쪽이 죽어 있으면 게이트웨이가 알아채고 세션을 내리므로 애초에 붙지 않는다.

          그래서 남는 이유는 **코드가 낡은 것** 하나다. 저장소를 막 연결했거나 그 뒤로
          코드가 바뀌었으면 브랜치에는 새 것이 있는데 컨테이너는 옛 것을 서빙한다.
          서버가 보기에는 "떠 있고 응답하니 붙이면 된다" 라서 다시 붙기만 한다.

          화면은 멀쩡해 보인다 — 그래서 사용자가 스스로 알아채기 어렵고, 이 안내가 없으면
          "왜 바뀐 게 안 보이지" 로 남는다.
        */}
        {didReattach ? (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#fde68a] bg-[#fffbeb] px-4 py-2">
            <p className="text-[12px] leading-relaxed text-[#92400e]">
              이미 떠 있는 컨테이너에 다시 연결했습니다 — 새로 빌드하지 않았습니다. 저장소를 막
              연결했거나 그 뒤로 코드가 바뀌었다면 아직 옛 화면입니다.
            </p>
            {/*
              버리는 것도 닫는 것이다 — 서버는 이 프로젝트에 떠 있는 것을 모두 닫고 새로 짓는다.
              닫기가 잠긴 이유(작업이 쓰는 중)가 그대로 이 버튼에도 해당한다. 잠근 이유는 위
              도구줄에 이미 적혀 있다
            */}
            <button
              type="button"
              onClick={onForceRebuild}
              disabled={closeBlockedReason !== null || isClosingPreview}
              title="떠 있는 컨테이너를 버리고 preview 브랜치를 처음부터 다시 빌드합니다"
              className="shrink-0 cursor-pointer rounded-lg border border-[#f59e0b] bg-white px-3 py-1.5 text-[12px] font-semibold text-[#92400e] transition hover:bg-[#fffbeb] disabled:cursor-not-allowed disabled:opacity-50"
            >
              버리고 새로 빌드
            </button>
          </div>
        ) : null}
        {/*
          주소에 **회전 accessToken 이 경로로 들어 있다**(`/previews/{sessionId}/{accessToken}/`).
          프리뷰 문서가 외부 리소스를 하나라도 부르면 그 주소가 Referer 로 따라 나간다.

          `sandbox` 속성은 **일부러 넣지 않는다.** 게이트웨이가 이미 같은 플래그를 응답
          헤더로 강제하고 있고(`Content-Security-Policy: sandbox allow-scripts allow-forms
          allow-popups allow-modals`, allow-same-origin 없음), 같은 플래그라도 자리가 다르면
          결과가 다르다 — CSP 는 응답이 온 **뒤** 적용돼 문서 요청에 소유권 쿠키가 실리지만,
          속성은 요청 **전** 프레임에 적용돼 그 탐색이 cross-site 로 계산된다. 쿠키가
          `SameSite=Lax` 라 거기서 빠지고, 게이트웨이는 문서 탐색에만 쿠키를 요구하므로
          401 → 빈 화면이 된다. 불투명 오리진이라 **그 실패를 여기서 감지할 수도 없다.**
          근본 해소는 프리뷰 전용 오리진 분리이고 서버 쪽 백로그다.
        */}
        {/*
          짚기(#211): 덮개는 iframe 위에만 깐다. 이 동안 앱은 누름을 받지 않고, 휠은 브리지로 넘겨 프리뷰를 스크롤한다.
          브리지의 답은 이 iframe 의 창에서 온 것만 받는다(usePreviewPinBridge).
        */}
        <div className="relative flex min-h-0 flex-1 flex-col">
          <iframe
            ref={iframeRef}
            key={frameKey}
            src={previewUrl}
            title="사이트 미리보기"
            referrerPolicy="no-referrer"
            className="min-h-0 flex-1 border-0 bg-white"
          />
          {isPinning && pin ? (
            <PreviewPinOverlay
              bridge={bridge}
              marks={pinMarks}
              setMarks={setPinMarks}
              onExit={() => pin.onActiveChange(false)}
            />
          ) : null}
        </div>
      </div>
    );
  }

  const trimmedFailure = extractApiErrorMessage(failureReason) ?? failureReason.trim();

  return (
    <div className="flex flex-1 items-center justify-center p-8">
      <div className="max-w-md text-center">
        <p className="text-[15px] font-semibold leading-relaxed whitespace-pre-line text-[#334155]">
          {trimmedFailure ? trimmedFailure : '아직 띄워 둔 프리뷰가 없습니다.'}
        </p>
        {trimmedFailure ? null : (
          <p className="mt-2 text-[13px] leading-relaxed text-[#94a3b8]">
            미리보기 불러오기를 누르면 preview 브랜치를 컨테이너로 띄웁니다.
          </p>
        )}
        <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
          {trimmedFailure && failureAction ? (
            <button
              type="button"
              onClick={failureAction.onClick}
              className="inline-flex h-9 cursor-pointer items-center rounded-lg border border-[#e2e8f0] bg-white px-4 text-[13px] font-semibold text-[#334155] transition hover:bg-[#f8fafc]"
            >
              {failureAction.label}
            </button>
          ) : null}
          <button
            type="button"
            onClick={onLoadPreview}
            className="inline-flex h-9 cursor-pointer items-center rounded-lg bg-[#0f172a] px-4 text-[13px] font-semibold text-white"
          >
            미리보기 불러오기
          </button>
        </div>
      </div>
    </div>
  );
}

export default AgentSitePreviewPanel;
