import { useEffect, useState, type ReactNode } from 'react';
import { api, errors } from '../shared/gateway.ts';
import { Hint } from '../shared/hint.tsx';
import { failureMessage } from '../shared/engine-answers.ts';

const isOn = (answer: unknown) => (answer as { on?: unknown } | null)?.on === true;

/** The switches under the AI 작업 설정 row (SPEC 3.11, ADR-045, ADR-048). */
export function HookSwitches({ disabled }: { disabled: boolean }) {
  return (
    <>
      <HookSwitch
        path="/setup/low-usage-notice"
        label="쓰는 계정이 부족해지면 채팅에서 알리기"
        hint="계정 알림 안내"
        disabled={disabled}
      >
        이 컴퓨터에서 쓰는 Claude 계정이 5시간이나 7일 한도의 90%를 넘으면, Claude Code가 다음 답
        끝에 한 번 알리고 어느 계정으로 바꿀지 묻습니다. 계정은 바꿀 계정을 말했을 때만 바뀝니다.
        창이 닫혀 있어도 알 수 있도록, 채팅에 말을 걸면 앱이 이 계정의 사용량을 5분에 한 번까지
        읽습니다. AI 작업 설정을 설치하면 켜지고, 끄면 다시 설치해도 꺼져 있습니다.
      </HookSwitch>
      <HookSwitch
        path="/setup/question-news"
        label="질문이 기다리면 project-manager에 알리기"
        hint="질문 알림 안내"
        disabled={disabled}
      >
        Claude Code가 고르는 질문을 하고 답을 기다리면 project-manager에 표시되고, 답하면
        사라집니다. 질문의 짧은 제목, 프로젝트, 시각만 보내고 질문 내용과 답은 보내지 않습니다.
        project-manager에서 받은 키를 키 탭의 직접 추가에 PROJECT_MANAGER_NEWS라는 이름으로 넣어야
        합니다.
      </HookSwitch>
    </>
  );
}

function HookSwitch({
  path,
  label,
  hint,
  disabled,
  children,
}: {
  path: string;
  label: string;
  hint: string;
  disabled: boolean;
  children: ReactNode;
}) {
  const [on, setOn] = useState<boolean>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    void api(path).then(
      (answer) => setOn(isOn(answer)),
      (failure: unknown) => setError(failureMessage(failure, errors)),
    );
  }, [path]);
  const save = async (next: boolean) => {
    setSaving(true);
    setError('');
    try {
      setOn(isOn(await api(path, 'PUT', { on: next })));
    } catch (failure) {
      setError(failureMessage(failure, errors));
    } finally {
      setSaving(false);
    }
  };
  return (
    <>
      <div className="hook-switch">
        <label>
          <input
            type="checkbox"
            checked={!!on}
            disabled={disabled || saving || on === undefined}
            onChange={(event) => void save(event.target.checked)}
          />
          {label}
        </label>
        <Hint label={hint}>{children}</Hint>
      </div>
      {error ? (
        <p className="step-note" data-tone="danger" role="alert">
          {error}
        </p>
      ) : null}
    </>
  );
}
