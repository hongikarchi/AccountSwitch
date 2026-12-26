import { type ReactNode } from 'react';
import type { CheckReport, SetupMode, SetupOverview } from '../../core/setup/types.ts';
import { cardDone, cardGroups, cardRequirement, toggleCard, usingGroups } from './setup-logic.ts';
import { cardFound } from './setup-sentences.ts';
import { ProgramCard, SummaryBar } from './setup-stepper.tsx';
import { Mark } from '../shared/icon.tsx';
import { TabScreen } from '../shared/tab-screen.tsx';

// The 설치 tab's own frame and its two question screens (DESIGN 5.6): the first screen, and auto
// mode's choice of programs. The checklist is in setup-checklist.tsx.

/** One screen of the tab: what scrolls, and its summary bar under it (DESIGN 7). */
export function SetupScreen({ foot, children }: { foot?: ReactNode; children: ReactNode }) {
  return (
    <TabScreen foot={foot}>
      <div className="setup-page">{children}</div>
    </TabScreen>
  );
}

/** The first screen (DESIGN 5.6). */
export function FirstScreen({
  choose,
  platform,
}: {
  choose: (mode: SetupMode) => void;
  platform: string;
}) {
  return (
    <div className="setup-first">
      <h1 className="setup-display" tabIndex={-1}>
        {platform === 'darwin' ? '이 Mac 준비' : '이 PC 준비'}
      </h1>
      <div className="choice-list">
        <button type="button" className="choice-row" onClick={() => choose('check')}>
          <span className="choice-text">
            <span className="choice-title">이미 세팅됨 (점검만)</span>
            <span className="choice-detail">확인만 하고 설치하지 않습니다.</span>
          </span>
          <Chevron />
        </button>
        <button type="button" className="choice-row" onClick={() => choose('auto')}>
          <span className="choice-text">
            <span className="choice-title">자동 설정</span>
            <span className="choice-detail">
              쓰는 프로그램을 고르면 필요한 것과 AI 작업 설정을 차례대로 설치합니다.
            </span>
          </span>
          <Chevron />
        </button>
      </div>
    </div>
  );
}

function Chevron() {
  return (
    <svg className="choice-chevron" width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M6 3.5L10.5 8 6 12.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
    </svg>
  );
}

export function PageHead({
  title,
  detail,
  back,
}: {
  title: string;
  detail?: string;
  back?: () => void;
}) {
  return (
    <div className="setup-head">
      <div className="setup-head-text">
        <h1 className="setup-title" tabIndex={-1}>
          {title}
        </h1>
        {detail ? <p className="setup-detail">{detail}</p> : null}
      </div>
      {back ? (
        <button type="button" className="text-button" onClick={back}>
          처음으로
        </button>
      ) : null}
    </div>
  );
}

/** Auto mode's first question (SPEC 3.2): nothing happens here until 다음 is pressed. */
export function ProgramScreen({
  overview,
  report,
  picked,
  setPicked,
  checking,
  busy,
  error,
  next,
  back,
}: {
  overview: SetupOverview;
  report: CheckReport | null;
  picked: ReadonlySet<string>;
  setPicked: (next: ReadonlySet<string>) => void;
  checking: boolean;
  busy: boolean;
  error: string;
  next: () => void;
  back: () => void;
}) {
  const { catalog } = overview;
  const using = usingGroups(catalog, report, picked);
  return (
    <SetupScreen
      foot={
        <SummaryBar {...(checking ? { line: '확인 중…' } : {})} error={error}>
          <button
            type="button"
            className="primary-button"
            disabled={checking || busy || !report}
            onClick={next}
          >
            다음
          </button>
        </SummaryBar>
      }
    >
      <PageHead title="쓰는 프로그램 고르기" back={back} />
      <div className="program-cards">
        {cardGroups(catalog).map((group) => {
          const need = cardRequirement(catalog, group.id, using);
          if (need) return <ProgramCard key={group.id} name={group.label} note={`${need} 필요`} />;
          const found = cardFound(catalog, report, group.id);
          return cardDone(catalog, report, group.id, picked) ? (
            <ProgramCard
              key={group.id}
              name={group.label}
              note={
                <>
                  <Mark name="check" label="설치됨" />
                  {found}
                </>
              }
            />
          ) : (
            <ProgramCard
              key={group.id}
              name={group.label}
              picked={picked.has(group.id)}
              toggle={(on) => setPicked(toggleCard(catalog, report, picked, group.id, on))}
            />
          );
        })}
      </div>
    </SetupScreen>
  );
}
