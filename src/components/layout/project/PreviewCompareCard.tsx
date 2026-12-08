import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Expand, RotateCcw, X } from 'lucide-react';
import type { PreviewShot } from '@/lib/previewPin';

/**
 * 변경 전후 비교.
 *
 * 요청을 보내는 순간의 프리뷰(고치기 전)와 작업이 끝나 다시 뜬 프리뷰(고친 뒤)를 겹쳐 두고, 가운데 막대를 끌어
 * 비교한다. 크게 보기에서는 두 장을 나란히 놓고 볼 수도 있다. 반영할지는 여기서 정한다: 저장소가 없는 프로젝트는
 * 그대로 두기·되돌리기, 저장소가 있으면 아래 결과 승인 카드가 정한다.
 *
 * 짚은 자리는 그리지 않는다(#225). 그림 위에 점선을 얹으면 "고치기 전 화면에 점선이 찍혀 있다" 로 읽혔고, 짚을 때의
 * 자리라 그 뒤 도구줄 높이가 바뀌면 실제 단추와 어긋났다. 무엇을 짚었는지는 대화의 말풍선이 이미 말한다.
 */

export type PreviewCompareState = 'waiting' | 'ready' | 'reverting' | 'reverted' | 'kept';

export type PreviewCompare = {
  taskId: string;
  before: PreviewShot;
  after: PreviewShot | null;
  state: PreviewCompareState;
  error: string | null;
};

type PreviewCompareCardProps = {
  compare: PreviewCompare;
  /** 그대로 두기·되돌리기를 여기서 고르는가. 저장소가 있으면 결과 승인이 정하므로 false */
  canDecide: boolean;
  onKeep: () => void;
  onRevert: () => void;
};

const prefersReducedMotion = () =>
  typeof window !== 'undefined' &&
  typeof window.matchMedia === 'function' &&
  window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** 고치기 전·고친 뒤 이름표. 밀어 보기와 나란히 보기가 같은 색을 쓴다 */
const BEFORE_TAG = 'rounded bg-[#0f172a]/70 px-1.5 py-0.5 font-semibold text-white';
const AFTER_TAG = 'rounded bg-[#7c3aed] px-1.5 py-0.5 font-semibold text-white';

/** 크게 보기에서 두 장을 보는 방식 */
export type CompareView = 'slide' | 'side';

const COMPARE_VIEW_KEY = 'qeploy.preview-compare-view';

/** 이 브라우저에서 고른 방식. 저장소를 못 쓰면(사생활 보호 창·막힘) 밀어 보기 */
function readCompareView(): CompareView {
  try {
    return window.localStorage.getItem(COMPARE_VIEW_KEY) === 'side' ? 'side' : 'slide';
  } catch {
    return 'slide';
  }
}

function writeCompareView(view: CompareView) {
  try {
    window.localStorage.setItem(COMPARE_VIEW_KEY, view);
  } catch {
    // 기억하지 못해도 이번에는 고른 대로 보인다
  }
}

/** 겹친 두 장과 끄는 막대. 처음 그려질 때 한 번 훑어 바뀐 곳을 보여 준다 */
function CompareSlider({
  before,
  after,
  large = false,
}: {
  before: PreviewShot;
  after: PreviewShot;
  large?: boolean;
}) {
  const [position, setPosition] = useState(prefersReducedMotion() ? 50 : 100);
  const frame = useRef(0);

  useEffect(() => {
    if (prefersReducedMotion()) return;
    // 고치기 전(100)에서 시작해 반으로 — "여기가 이렇게 바뀌었다" 를 한 번 보여 준다
    const start = performance.now();
    const duration = 900;
    const tick = (now: number) => {
      const t = Math.min(1, (now - start) / duration);
      const eased = 1 - Math.pow(1 - t, 3);
      setPosition(100 - 50 * eased);
      if (t < 1) frame.current = requestAnimationFrame(tick);
    };
    frame.current = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame.current);
  }, []);

  return (
    <div
      className="relative w-full overflow-hidden rounded-lg border border-[#e2e8f0] bg-[#f8fafc] select-none"
      style={{ aspectRatio: `${after.width} / ${after.height}` }}
    >
      <img src={after.image} alt="고친 뒤 화면" className="absolute inset-0 h-full w-full object-cover object-top" draggable={false} />
      <img
        src={before.image}
        alt="고치기 전 화면"
        className="absolute inset-0 h-full w-full object-cover object-top"
        style={{ clipPath: `inset(0 ${100 - position}% 0 0)` }}
        draggable={false}
      />
      <span
        aria-hidden="true"
        className="pointer-events-none absolute inset-y-0 w-0.5 bg-white shadow-[0_0_0_1px_rgba(15,23,42,0.25)]"
        style={{ left: `${position}%` }}
      >
        <span className="absolute top-1/2 left-1/2 flex size-6 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full bg-white text-[10px] font-bold text-[#7c3aed] shadow ring-1 ring-[#e2e8f0]">
          ⇆
        </span>
      </span>
      <span className={`pointer-events-none absolute top-2 left-2 ${BEFORE_TAG} ${large ? 'text-[13px]' : 'text-[10px]'}`}>
        고치기 전
      </span>
      <span className={`pointer-events-none absolute top-2 right-2 ${AFTER_TAG} ${large ? 'text-[13px]' : 'text-[10px]'}`}>
        고친 뒤
      </span>
      <input
        type="range"
        min={0}
        max={100}
        value={Math.round(position)}
        onChange={(event) => {
          cancelAnimationFrame(frame.current);
          setPosition(Number(event.target.value));
        }}
        aria-label="고치기 전과 고친 뒤를 나누는 위치"
        className="absolute inset-0 h-full w-full cursor-ew-resize opacity-0"
      />
    </div>
  );
}

/**
 * 두 장을 나란히. 같은 배율로 그리고 위를 맞춘다.
 *
 * 두 칸은 같은 크기이고, 칸의 비율은 두 그림을 모두 담는 크기(가장 넓은 폭 × 가장 큰 높이)를 따른다. 그림은 칸 안에
 * 자기 크기 비율대로 왼쪽 위에 붙는다 — 그래서 한 장이 조금 크거나 작아도 둘의 배율은 같고, 어느 쪽도 잘리지 않는다
 * (남는 자리는 바탕색으로 비워 둔다). 칸의 폭은 화면 높이에 들어오도록 줄인다.
 */
function CompareSideBySide({ before, after }: { before: PreviewShot; after: PreviewShot }) {
  const boxWidth = Math.max(before.width, after.width, 1);
  const boxHeight = Math.max(before.height, after.height, 1);
  const shots = [
    { shot: before, label: '고치기 전', tag: BEFORE_TAG, alt: '고치기 전 화면' },
    { shot: after, label: '고친 뒤', tag: AFTER_TAG, alt: '고친 뒤 화면' },
  ];

  return (
    <div className="flex items-start justify-center gap-3" data-testid="compare-side-by-side">
      {shots.map(({ shot, label, tag, alt }) => (
        <figure
          key={label}
          className="m-0 flex min-w-0 flex-col gap-1.5"
          // 둘이 한 줄에 들어오는 폭과, 머리·고르기 줄을 뺀 화면 높이에 들어오는 폭 중 작은 쪽
          style={{ width: `min(calc((100% - 0.75rem) / 2), calc((100dvh - 15rem) * ${boxWidth / boxHeight}))` }}
        >
          <figcaption>
            <span className={`inline-block text-[13px] ${tag}`}>{label}</span>
          </figcaption>
          <div
            className="relative w-full overflow-hidden rounded-lg border border-[#e2e8f0] bg-[#f8fafc]"
            style={{ aspectRatio: `${boxWidth} / ${boxHeight}` }}
          >
            <img
              src={shot.image}
              alt={alt}
              className="absolute top-0 left-0"
              style={{ width: `${(shot.width / boxWidth) * 100}%`, height: `${(shot.height / boxHeight) * 100}%` }}
              draggable={false}
            />
          </div>
        </figure>
      ))}
    </div>
  );
}

const VIEW_OPTIONS: { view: CompareView; label: string }[] = [
  { view: 'slide', label: '밀어 보기' },
  { view: 'side', label: '나란히 보기' },
];

function CompareViewSwitch({ view, onChange }: { view: CompareView; onChange: (view: CompareView) => void }) {
  return (
    <div role="group" aria-label="비교 방식" className="inline-flex rounded-lg bg-[#f1f5f9] p-0.5">
      {VIEW_OPTIONS.map((option) => {
        const selected = option.view === view;
        return (
          <button
            key={option.view}
            type="button"
            aria-pressed={selected}
            onClick={() => onChange(option.view)}
            className={`rounded-md px-2.5 py-1 text-[12px] font-semibold whitespace-nowrap transition focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#7c3aed] ${
              selected ? 'bg-white text-[#0f172a] shadow-sm' : 'text-[#64748b] hover:text-[#334155]'
            }`}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

function PreviewCompareCard({ compare, canDecide, onKeep, onRevert }: PreviewCompareCardProps) {
  const [expanded, setExpanded] = useState(false);
  const [view, setView] = useState<CompareView>(readCompareView);
  const { before, after, state, error } = compare;
  const busy = state === 'reverting';
  const changeView = (next: CompareView) => {
    setView(next);
    writeCompareView(next);
  };

  useEffect(() => {
    if (!expanded) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setExpanded(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [expanded]);

  const decision =
    state === 'reverted' ? (
      <p className="text-[12px] font-medium text-[#475569]">되돌렸어요. 프리뷰가 고치기 전 화면으로 다시 떴어요.</p>
    ) : state === 'kept' ? (
      <p className="text-[12px] font-medium text-[#475569]">바뀐 화면을 그대로 두었어요.</p>
    ) : !after ? null : !canDecide ? (
      <p className="text-[12px] text-[#64748b]">반영할지는 아래 결과 승인에서 정해요.</p>
    ) : (
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={onKeep}
          disabled={busy}
          className="rounded-lg bg-[#0f172a] px-3 py-1.5 text-[12px] font-semibold text-white transition hover:bg-[#1e293b] disabled:opacity-50"
        >
          그대로 두기
        </button>
        <button
          type="button"
          onClick={onRevert}
          disabled={busy}
          className="inline-flex items-center gap-1 rounded-lg border border-[#e2e8f0] bg-white px-3 py-1.5 text-[12px] font-semibold text-[#334155] transition hover:bg-[#f8fafc] disabled:opacity-50"
        >
          <RotateCcw className="size-3.5" />
          {busy ? '되돌리는 중…' : '되돌리기'}
        </button>
      </div>
    );

  return (
    <section aria-label="바뀐 화면 비교" className="mx-1 my-2 rounded-xl border border-[#ede9fe] bg-white p-3 shadow-sm">
      <header className="mb-2 flex items-center justify-between">
        <h3 className="text-[13px] font-bold text-[#0f172a]">바뀐 화면 비교</h3>
        {after ? (
          <button
            type="button"
            onClick={() => setExpanded(true)}
            className="inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-[11px] font-medium text-[#7c3aed] hover:bg-[#f5f3ff]"
          >
            <Expand className="size-3.5" />
            크게 보기
          </button>
        ) : null}
      </header>
      {after ? (
        <CompareSlider before={before} after={after} />
      ) : (
        <div className="relative overflow-hidden rounded-lg border border-[#e2e8f0]">
          <img src={before.image} alt="고치기 전 화면" className="w-full opacity-60" draggable={false} />
          <span className="absolute inset-x-0 bottom-0 bg-white/90 px-2 py-1.5 text-center text-[11px] text-[#64748b]">
            고친 화면이 뜨면 여기서 비교해요
          </span>
        </div>
      )}
      {decision ? <div className="mt-2.5">{decision}</div> : null}
      {error ? <p className="mt-1.5 text-[12px] text-[#dc2626]">{error}</p> : null}

      {expanded && after
        ? createPortal(
            <div
              role="dialog"
              aria-modal="true"
              aria-label="바뀐 화면 비교 크게 보기"
              className="fixed inset-0 z-[80] flex items-center justify-center bg-[#0f172a]/70 p-6"
              onClick={() => setExpanded(false)}
            >
              {/*
                높이를 화면에 맞춰 고정한다. 내용 높이를 따르면 밀어 보기·나란히 보기를 바꿀 때마다 창이 줄었다 늘며
                머리의 전환 단추가 누른 자리에서 달아난다.
              */}
              <div
                className="flex h-full max-h-full w-full max-w-[1200px] flex-col gap-3 rounded-2xl bg-white p-4 shadow-2xl"
                onClick={(event) => event.stopPropagation()}
              >
                <div className="flex items-center gap-3">
                  <h3 className="text-[15px] font-bold text-[#0f172a]">바뀐 화면 비교</h3>
                  <div className="ml-auto flex items-center gap-2">
                    <CompareViewSwitch view={view} onChange={changeView} />
                    <button
                      type="button"
                      onClick={() => setExpanded(false)}
                      aria-label="크게 보기 닫기"
                      className="rounded-md p-1 text-[#64748b] hover:bg-[#f1f5f9]"
                    >
                      <X className="size-4" />
                    </button>
                  </div>
                </div>
                <div className="flex min-h-0 flex-1 flex-col overflow-auto">
                  {/* 남는 높이는 위아래로 나눈다. 넘치면 auto 여백이 0 이 되어 위가 잘리지 않는다 */}
                  <div className="my-auto">
                    {view === 'side' ? (
                      <CompareSideBySide before={before} after={after} />
                    ) : (
                      <CompareSlider before={before} after={after} large />
                    )}
                  </div>
                </div>
                <div>{decision}</div>
              </div>
            </div>,
            document.body,
          )
        : null}
    </section>
  );
}

export default PreviewCompareCard;
