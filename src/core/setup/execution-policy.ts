// Whether Windows lets scripts run (SPEC 3.5): one rule for the check and for the install step.

type PolicyPlan =
  /** Nothing to do: scripts are allowed. */
  | 'fine'
  | 'set'
  /** A group policy wins over CurrentUser, and the user cannot change it from here. */
  | 'blocked-by-group'
  /** The user chose something else on purpose. */
  | 'left-alone';

export const POLICY_BLOCKED =
  '회사나 학교의 정책이 스크립트 실행을 막고 있습니다. 관리자에게 문의하세요.';

/** Set only from `Undefined` or `Restricted`, and only with no group policy over it. */
export function planExecutionPolicy(
  policies: Record<string, string>,
  allowed: string[],
): PolicyPlan {
  const enforced = [policies.MachinePolicy, policies.UserPolicy].find(
    (policy) => policy && policy !== 'Undefined',
  );
  if (enforced) return allowed.includes(enforced) ? 'fine' : 'blocked-by-group';
  const current = policies.CurrentUser ?? 'Undefined';
  if (allowed.includes(current)) return 'fine';
  return current === 'Undefined' || current === 'Restricted' ? 'set' : 'left-alone';
}
