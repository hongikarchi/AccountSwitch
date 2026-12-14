import { useCallback, useEffect, useState } from 'react';
import { api, errors } from './gateway.ts';
import { failureMessage } from './setup-logic.ts';
import {
  CLOUDFLARE_TOKEN_PREFIX,
  KIND_TITLES,
  canSave,
  cloudflareLabel,
  cloudflareLabelProblem,
  isCloudflareToken,
  emptyDraft,
  nameProblem,
  parseSecrets,
  rowLines,
  rowTooltip,
  saveRequest,
  stateText,
  type Draft,
  type SecretKind,
  type SecretList,
  type SecretRow,
} from './secrets-logic.ts';
import { EmptyState } from './usage.tsx';
import { ServiceConnections } from './service-connect.tsx';
import './secrets.css';

// The 키 tab (SPEC 8.5, DESIGN 5.8). Values go to the engine and never come back: fields
// always start empty, and a draft is dropped once saved or cancelled.

const message = (error: unknown) => failureMessage(error, errors);

type Open = { kind: SecretKind; name?: string; cloudflare?: boolean } | null;

function Fields({
  kind,
  adding,
  draft,
  change,
  taken,
  knownSite,
}: {
  kind: SecretKind;
  adding: boolean;
  draft: Draft;
  change: (next: Partial<Draft>) => void;
  taken: readonly string[];
  knownSite?: string;
}) {
  const problem = adding ? nameProblem(draft.name, taken) : '';
  return (
    <div className="secret-fields">
      {adding ? (
        <>
          <label className="secret-field">
            <span>이름</span>
            <input
              className="secret-mono"
              value={draft.name}
              autoComplete="off"
              spellCheck={false}
              placeholder={kind === 'key' ? 'EXAMPLE_API_KEY' : 'EXAMPLE_LOGIN'}
              onChange={(event) => change({ name: event.target.value.toUpperCase() })}
            />
          </label>
          {problem ? <p className="secret-error">{problem}</p> : null}
          <label className="secret-field">
            <span>설명</span>
            <input
              value={draft.description}
              maxLength={200}
              placeholder="어디에 쓰는지 한 줄로"
              onChange={(event) => change({ description: event.target.value })}
            />
          </label>
        </>
      ) : null}
      {kind === 'key' ? (
        <label className="secret-field">
          <span>값</span>
          <input
            type="password"
            value={draft.value}
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => change({ value: event.target.value })}
          />
        </label>
      ) : (
        <>
          <label className="secret-field">
            <span>사이트 주소</span>
            <input
              value={draft.site}
              readOnly={!!knownSite}
              placeholder="https://"
              spellCheck={false}
              onChange={(event) => change({ site: event.target.value })}
            />
          </label>
          <label className="secret-field">
            <span>아이디</span>
            <input
              value={draft.id}
              autoComplete="off"
              spellCheck={false}
              onChange={(event) => change({ id: event.target.value })}
            />
          </label>
          <label className="secret-field">
            <span>비밀번호</span>
            <input
              type="password"
              value={draft.password}
              autoComplete="new-password"
              onChange={(event) => change({ password: event.target.value })}
            />
          </label>
        </>
      )}
    </div>
  );
}

/** A stored value, as a check; the words and the last four letters are its tooltip (DESIGN 5.8). */
function StoredMark({ label }: { label: string }) {
  return (
    <span className="secret-stored" role="img" aria-label={label} title={label}>
      <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path
          d="M3.5 8.5l3 3 6-7"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </span>
  );
}

export function SecretsTab({ active }: { active: boolean }) {
  const [data, setData] = useState<SecretList>();
  const [loadError, setLoadError] = useState('');
  const [open, setOpen] = useState<Open>(null);
  const [draft, setDraft] = useState<Draft>(emptyDraft());
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState('');
  const [removing, setRemoving] = useState('');
  const [rowError, setRowError] = useState<{ name: string; text: string } | null>(null);

  const load = useCallback(async () => {
    setLoadError('');
    try {
      setData(parseSecrets(await api('/secrets')));
    } catch (error) {
      setLoadError(message(error));
    }
  }, []);

  useEffect(() => {
    if (active) void load();
  }, [active, load]);

  const close = () => {
    setOpen(null);
    setDraft(emptyDraft());
    setFormError('');
  };

  const begin = (kind: SecretKind, entry?: SecretRow, cloudflare = false) => {
    setRemoving('');
    setRowError(null);
    setFormError('');
    setOpen({
      kind,
      ...(entry ? { name: entry.name } : {}),
      ...(cloudflare ? { cloudflare } : {}),
    });
    setDraft(emptyDraft(entry?.site ?? ''));
  };

  const save = async (
    kind: SecretKind,
    entry?: SecretRow,
    request = saveRequest(kind, draft, entry),
  ) => {
    setBusy(true);
    setFormError('');
    try {
      setData(parseSecrets(await api('/secrets', 'POST', request)));
      close();
    } catch (error) {
      setFormError(message(error));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (name: string) => {
    setBusy(true);
    setRowError(null);
    try {
      setData(parseSecrets(await api('/secrets/remove', 'POST', { name })));
      setRemoving('');
    } catch (error) {
      setRowError({ name, text: message(error) });
    } finally {
      setBusy(false);
    }
  };

  const taken = data?.entries.map((entry) => entry.name) ?? [];
  const change = (next: Partial<Draft>) => setDraft((current) => ({ ...current, ...next }));

  const form = (kind: SecretKind, entry?: SecretRow) => (
    <div className="secret-form">
      <Fields
        kind={kind}
        adding={!entry}
        draft={draft}
        change={change}
        taken={taken}
        knownSite={entry?.known ? entry.site : undefined}
      />
      {formError ? <p className="secret-error">{formError}</p> : null}
      <div className="secret-form-actions">
        <button
          type="button"
          className="primary-button"
          disabled={busy || !canSave(kind, draft, !entry, taken)}
          onClick={() => void save(kind, entry)}
        >
          {busy ? '저장하는 중…' : '저장'}
        </button>
        <button type="button" className="text-button" disabled={busy} onClick={close}>
          취소
        </button>
      </div>
    </div>
  );

  const row = (entry: SecretRow) => {
    const editing = open?.name === entry.name;
    const lines = rowLines(entry);
    return (
      <li key={entry.name} className="secret-row">
        <div className="secret-line">
          <div className="secret-text" title={rowTooltip(entry)}>
            <p className="secret-name">
              <span className="secret-title">{lines.title}</span>
              {entry.url ? (
                <a
                  className="secret-open"
                  href={entry.url}
                  target="_blank"
                  rel="noreferrer"
                  aria-label={`${lines.title} 사이트 열기`}
                >
                  열기
                </a>
              ) : null}
            </p>
          </div>
          <div className="secret-actions">
            {removing === entry.name ? (
              <>
                <span className="secret-state">지울까요?</span>
                <button
                  type="button"
                  className="text-button secret-danger"
                  disabled={busy}
                  onClick={() => void remove(entry.name)}
                >
                  지우기
                </button>
                <button
                  type="button"
                  className="text-button"
                  disabled={busy}
                  onClick={() => setRemoving('')}
                >
                  취소
                </button>
              </>
            ) : (
              <>
                {entry.stored ? (
                  <StoredMark label={stateText(entry)} />
                ) : (
                  <span className="sr-only">{stateText(entry)}</span>
                )}
                {editing ? null : (
                  <button
                    type="button"
                    disabled={busy || !data?.supported}
                    onClick={() => begin(entry.kind, entry)}
                  >
                    {entry.stored ? '바꾸기' : '입력'}
                  </button>
                )}
                {entry.stored && !editing ? (
                  <button
                    type="button"
                    className="text-button"
                    disabled={busy}
                    onClick={() => {
                      close();
                      setRowError(null);
                      setRemoving(entry.name);
                    }}
                  >
                    지우기
                  </button>
                ) : null}
              </>
            )}
          </div>
        </div>
        {rowError?.name === entry.name ? <p className="secret-error">{rowError.text}</p> : null}
        {editing ? form(entry.kind, entry) : null}
      </li>
    );
  };

  const part = (kind: SecretKind) => {
    const entries =
      data?.entries.filter((entry) => entry.kind === kind && !isCloudflareToken(entry.name)) ?? [];
    const adding = open?.kind === kind && !open.name && !open.cloudflare;
    return (
      <section className="secret-part" aria-labelledby={`secret-part-${kind}`}>
        <h2 id={`secret-part-${kind}`} className="secret-part-title">
          {KIND_TITLES[kind]}
        </h2>
        {entries.length ? <ul className="secret-list">{entries.map(row)}</ul> : null}
        {adding ? (
          form(kind)
        ) : (
          <button
            type="button"
            className="text-button secret-add"
            disabled={busy || !data?.supported}
            onClick={() => begin(kind)}
          >
            + 직접 추가
          </button>
        )}
      </section>
    );
  };

  // Cloudflare 배포 (SPEC 8.5, DESIGN 5.8, #209): one row per Cloudflare account.
  const cloudflarePart = () => {
    const entries = data?.entries.filter((entry) => isCloudflareToken(entry.name)) ?? [];
    const adding = !!open?.cloudflare;
    const label = cloudflareLabel(draft.name);
    const problem = cloudflareLabelProblem(label, taken);
    return (
      <section className="secret-part" aria-labelledby="secret-part-cloudflare">
        <h2 id="secret-part-cloudflare" className="secret-part-title">
          Cloudflare 배포
        </h2>
        {entries.length ? <ul className="secret-list">{entries.map(row)}</ul> : null}
        {adding ? (
          <div className="secret-form">
            <div className="secret-fields">
              <label className="secret-field">
                <span>계정 이름</span>
                <input
                  className="secret-mono"
                  value={label}
                  autoComplete="off"
                  spellCheck={false}
                  placeholder="EXAMPLE"
                  onChange={(event) => change({ name: event.target.value })}
                />
              </label>
              {problem ? <p className="secret-error">{problem}</p> : null}
              <label className="secret-field">
                <span>토큰</span>
                <input
                  type="password"
                  value={draft.value}
                  autoComplete="off"
                  spellCheck={false}
                  onChange={(event) => change({ value: event.target.value })}
                />
              </label>
            </div>
            {formError ? <p className="secret-error">{formError}</p> : null}
            <div className="secret-form-actions">
              <button
                type="button"
                className="primary-button"
                disabled={busy || !label || !!problem || !draft.value.trim()}
                onClick={() =>
                  void save('key', undefined, {
                    name: CLOUDFLARE_TOKEN_PREFIX + label,
                    kind: 'key',
                    value: draft.value,
                  })
                }
              >
                {busy ? '저장하는 중…' : '저장'}
              </button>
              <button type="button" className="text-button" disabled={busy} onClick={close}>
                취소
              </button>
            </div>
          </div>
        ) : (
          <button
            type="button"
            className="text-button secret-add"
            disabled={busy || !data?.supported}
            onClick={() => begin('key', undefined, true)}
          >
            + 계정 추가
          </button>
        )}
      </section>
    );
  };

  const storeError = data?.error ? (errors[data.error] ?? errors.SECRET_STORE_UNREADABLE) : '';

  return (
    <div className="secrets-page">
      <div className="setup-head">
        <div className="setup-head-text">
          <h1 className="setup-title">키와 로그인</h1>
          <p className="setup-detail">스킬이 쓰는 키와 사이트 로그인을 이 PC에 잠가 둬요.</p>
        </div>
      </div>
      <ServiceConnections active={active} />
      {loadError ? (
        <EmptyState kind="error" title="불러오지 못했어요" detail={loadError}>
          <button type="button" onClick={() => void load()}>
            다시 시도
          </button>
        </EmptyState>
      ) : !data ? (
        <p className="setup-loading">불러오는 중이에요</p>
      ) : (
        <>
          {!data.supported ? (
            <EmptyState
              kind="error"
              title="이 시스템에서는 쓸 수 없어요"
              detail="키와 로그인은 Windows와 macOS에서만 잠가 저장할 수 있어요."
            />
          ) : storeError ? (
            <EmptyState kind="error" title="저장된 값을 열지 못했어요" detail={storeError} />
          ) : null}
          {part('key')}
          {cloudflarePart()}
          {part('login')}
        </>
      )}
    </div>
  );
}
