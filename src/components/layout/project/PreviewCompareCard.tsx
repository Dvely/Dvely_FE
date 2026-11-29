import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Expand, RotateCcw, X } from 'lucide-react';
import type { PinBounds, PreviewShot } from '@/lib/previewPin';

/**
 * 변경 전후 비교.
 *
 * 요청을 보내는 순간의 프리뷰(고치기 전)와 작업이 끝나 다시 뜬 프리뷰(고친 뒤)를 겹쳐 두고, 가운데 막대를 끌어
 * 비교한다. 짚었던 자리는 점선으로 그린다 — 짚을 때의 자리라, 고친 뒤 요소가 커졌으면 점선보다 커 보인다(그게
 * 바뀐 만큼이다). 반영할지는 여기서 정한다: 저장소가 없는 프로젝트는 그대로 두기·되돌리기, 저장소가 있으면 아래
 * 결과 승인 카드가 정한다.
 */

export type PreviewCompareState = 'waiting' | 'ready' | 'reverting' | 'reverted' | 'kept';

export type PreviewCompare = {
  taskId: string;
  before: PreviewShot;
  after: PreviewShot | null;
  /** 짚은 자리(화면 비율). 짚지 않고 보낸 요청이면 비어 있다 */
  pins: PinBounds[];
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

/** 겹친 두 장과 끄는 막대. 처음 그려질 때 한 번 훑어 바뀐 곳을 보여 준다 */
function CompareSlider({
  before,
  after,
  pins,
  large = false,
}: {
  before: PreviewShot;
  after: PreviewShot;
  pins: PinBounds[];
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
      {pins.map((pin, index) => (
        <span
          key={index}
          aria-hidden="true"
          className="pointer-events-none absolute rounded-sm border-2 border-dashed border-[#7c3aed]"
          style={{
            left: `${pin.x * 100}%`,
            top: `${pin.y * 100}%`,
            width: `${pin.w * 100}%`,
            height: `${pin.h * 100}%`,
          }}
        />
      ))}
      <span
        aria-hidden="true"
        className="pointer-events-none absolute inset-y-0 w-0.5 bg-white shadow-[0_0_0_1px_rgba(15,23,42,0.25)]"
        style={{ left: `${position}%` }}
      >
        <span className="absolute top-1/2 left-1/2 flex size-6 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full bg-white text-[10px] font-bold text-[#7c3aed] shadow ring-1 ring-[#e2e8f0]">
          ⇆
        </span>
      </span>
      <span
        className={`pointer-events-none absolute top-2 left-2 rounded bg-[#0f172a]/70 px-1.5 py-0.5 font-semibold text-white ${
          large ? 'text-[13px]' : 'text-[10px]'
        }`}
      >
        고치기 전
      </span>
      <span
        className={`pointer-events-none absolute top-2 right-2 rounded bg-[#7c3aed] px-1.5 py-0.5 font-semibold text-white ${
          large ? 'text-[13px]' : 'text-[10px]'
        }`}
      >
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

function PreviewCompareCard({ compare, canDecide, onKeep, onRevert }: PreviewCompareCardProps) {
  const [expanded, setExpanded] = useState(false);
  const { before, after, pins, state, error } = compare;
  const busy = state === 'reverting';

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
        <CompareSlider before={before} after={after} pins={pins} />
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
              <div
                className="flex max-h-full w-full max-w-[1200px] flex-col gap-3 rounded-2xl bg-white p-4 shadow-2xl"
                onClick={(event) => event.stopPropagation()}
              >
                <div className="flex items-center justify-between">
                  <h3 className="text-[15px] font-bold text-[#0f172a]">바뀐 화면 비교</h3>
                  <button
                    type="button"
                    onClick={() => setExpanded(false)}
                    aria-label="크게 보기 닫기"
                    className="rounded-md p-1 text-[#64748b] hover:bg-[#f1f5f9]"
                  >
                    <X className="size-4" />
                  </button>
                </div>
                <div className="min-h-0 overflow-auto">
                  <CompareSlider before={before} after={after} pins={pins} large />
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
