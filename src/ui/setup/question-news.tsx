import { useEffect, useState } from 'react';
import { api, errors } from '../shared/gateway.ts';
import { Hint } from '../shared/hint.tsx';
import { failureMessage } from '../shared/engine-answers.ts';

const isOn = (answer: unknown) => (answer as { on?: unknown } | null)?.on === true;

/** The switch for waiting questions, under the AI 작업 설정 row (SPEC 3.11, ADR-045). */
export function QuestionNews({ disabled }: { disabled: boolean }) {
  const [on, setOn] = useState<boolean>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    void api('/setup/question-news').then(
      (answer) => setOn(isOn(answer)),
      (failure: unknown) => setError(failureMessage(failure, errors)),
    );
  }, []);
  const save = async (next: boolean) => {
    setSaving(true);
    setError('');
    try {
      setOn(isOn(await api('/setup/question-news', 'PUT', { on: next })));
    } catch (failure) {
      setError(failureMessage(failure, errors));
    } finally {
      setSaving(false);
    }
  };
  return (
    <>
      <div className="question-news">
        <label>
          <input
            type="checkbox"
            checked={!!on}
            disabled={disabled || saving || on === undefined}
            onChange={(event) => void save(event.target.checked)}
          />
          질문이 기다리면 project-manager에 알리기
        </label>
        <Hint label="질문 알림 안내">
          Claude Code가 고르는 질문을 하고 답을 기다리면 project-manager에 표시되고, 답하면
          사라집니다. 질문의 짧은 제목, 프로젝트, 시각만 보내고 질문 내용과 답은 보내지 않습니다.
          project-manager에서 받은 키를 키 탭의 직접 추가에 PROJECT_MANAGER_NEWS라는 이름으로 넣어야
          합니다.
        </Hint>
      </div>
      {error ? (
        <p className="step-note" data-tone="danger" role="alert">
          {error}
        </p>
      ) : null}
    </>
  );
}
