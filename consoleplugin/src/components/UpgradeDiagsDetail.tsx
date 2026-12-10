import * as React from 'react';
import { List, ListItem } from '@patternfly/react-core';
import { InfoCircleIcon } from '@patternfly/react-icons';
import { type UpgradeDiagsCheck, type DiagsCheckResult, type CheckResult, type StructuredFinding } from '../types';
import { StatusBadge } from './StatusBadge';

interface Props { pfc: UpgradeDiagsCheck; }

const T = {
  danger:      'var(--pf-t--global--color--status--danger--default)',
  warning:     'var(--pf-t--global--color--status--warning--default)',
  success:     'var(--pf-t--global--color--status--success--default)',
  info:        'var(--pf-t--global--color--status--info--default)',
  textSubtle:  'var(--pf-t--global--color--text--subtle)',
  textMuted:   'var(--pf-t--global--color--text--placeholder)',
  border:      'var(--pf-t--global--border--color--default)',
  bgSecondary: 'var(--pf-t--global--background--color--secondary--default)',
  dangerBg:    'var(--pf-t--global--background--color--status--danger--default)',
  warningBg:   'var(--pf-t--global--background--color--status--warning--default)',
  successBg:   'var(--pf-t--global--background--color--status--success--default)',
  infoBg:      'var(--pf-t--global--background--color--status--info--default)',
  radiusPill: 'var(--pf-t--global--border--radius--pill)',
  radiusLg:   'var(--pf-t--global--border--radius--lg)',
  radiusMd:   'var(--pf-t--global--border--radius--md)',
  radiusSm:   'var(--pf-t--global--border--radius--sm)',
} as const;

const UPGRADEDIAGS_DESCRIPTION_ANNOTATION = 'upgradediags.managed.openshift.io/description';

const SEVERITY: Record<CheckResult, number> = {
  Failed: 0, Error: 1, Warning: 2, Unknown: 3, Passed: 4, Skipped: 5, TimedOut: 6,
};

const PHASE_ORDER: Record<string, number> = {
  'pre-checks': 0, 'control-plane': 1, 'operators': 2, 'worker-upgrade': 3,
};

type SortKey = 'phase' | 'result' | 'name' | 'started';

function sortChecks(checks: DiagsCheckResult[], key: SortKey, dir: 'asc' | 'desc'): DiagsCheckResult[] {
  const d = dir === 'asc' ? 1 : -1;
  return [...checks].sort((a, b) => {
    let cmp = 0;
    switch (key) {
      case 'phase':
        cmp = (PHASE_ORDER[a.checkPhase ?? ''] ?? 99) - (PHASE_ORDER[b.checkPhase ?? ''] ?? 99);
        if (cmp === 0) cmp = (SEVERITY[a.result] ?? 3) - (SEVERITY[b.result] ?? 3);
        break;
      case 'result':
        cmp = (SEVERITY[a.result] ?? 3) - (SEVERITY[b.result] ?? 3);
        if (cmp === 0) cmp = (PHASE_ORDER[a.checkPhase ?? ''] ?? 99) - (PHASE_ORDER[b.checkPhase ?? ''] ?? 99);
        break;
      case 'name':
        cmp = a.name.localeCompare(b.name);
        break;
      case 'started':
        cmp = (a.startedAt ?? '').localeCompare(b.startedAt ?? '');
        break;
    }
    return cmp * d;
  });
}

const humanize = (s: string) => s.replace(/([a-z])([A-Z])/g, '$1 $2');
const fmt      = (ts?: string) => ts ? new Date(ts).toLocaleString() : '—';

const elapsed = (start?: string, end?: string): string => {
  if (!start) return '—';
  const ms = (end ? new Date(end) : new Date()).getTime() - new Date(start).getTime();
  if (ms < 0) return '—';
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${s}s`;
  return `${Math.floor(s / 60)}m ${s % 60}s`;
};

const truncate = (s: string, max = 100): string =>
  s.length > max ? s.slice(0, max) + '…' : s;

const checkBorderColor = (result: CheckResult): string => {
  if (result === 'Failed')  return T.danger;
  if (result === 'Error')   return T.danger;
  if (result === 'Warning') return T.warning;
  if (result === 'Passed')  return T.success;
  return 'transparent';
};

// ── Phase pipeline ──────────────────────────────────────────────────────────

const PIPELINE_PHASES: Array<{ key: string; label: string }> = [
  { key: 'pre-checks',     label: 'Pre-checks' },
  { key: 'control-plane',  label: 'Control Plane' },
  { key: 'operators',      label: 'Operators' },
  { key: 'worker-upgrade', label: 'Worker Upgrade' },
];

function aggregatePhaseResult(checks: DiagsCheckResult[]): CheckResult {
  if (checks.length === 0) return 'Unknown';
  if (checks.some(c => c.result === 'Failed')) return 'Failed';
  if (checks.some(c => c.result === 'Error' || c.result === 'TimedOut')) return 'Error';
  if (checks.some(c => c.result === 'Warning')) return 'Warning';
  if (checks.every(c => c.result === 'Skipped')) return 'Skipped';
  if (checks.some(c => c.result === 'Unknown')) return 'Unknown';
  return 'Passed';
}

function phaseNodeStyle(result: CheckResult): { bg: string; border: string; textColor: string; icon: string } {
  switch (result) {
    case 'Passed':  return { bg: T.successBg, border: T.success, textColor: T.success, icon: '✓' };
    case 'Failed':
    case 'Error':   return { bg: T.dangerBg,  border: T.danger,  textColor: T.danger,  icon: '✕' };
    case 'Warning': return { bg: T.warningBg, border: T.warning, textColor: T.warning, icon: '⚠' };
    case 'Skipped': return { bg: T.bgSecondary, border: T.border, textColor: T.textMuted, icon: '—' };
    default:        return { bg: T.bgSecondary, border: T.border, textColor: T.textSubtle, icon: '○' };
  }
}

const PhasePipeline: React.FC<{ checks: DiagsCheckResult[] }> = ({ checks }) => {
  const phases = PIPELINE_PHASES.map(ph => {
    const phChecks = checks.filter(c => c.checkPhase === ph.key);
    return { ...ph, checks: phChecks, result: aggregatePhaseResult(phChecks) };
  });

  // Only render when at least one phase has checks assigned
  if (phases.every(p => p.checks.length === 0)) return null;

  return (
    <div style={{
      display: 'flex',
      alignItems: 'center',
      flexWrap: 'nowrap',
      overflowX: 'auto',
      gap: 0,
      marginBottom: 20,
      padding: '14px 16px',
      background: T.bgSecondary,
      border: `1px solid ${T.border}`,
      borderRadius: T.radiusMd,
    }}>
      {phases.map((ph, idx) => {
        const { bg, border, textColor, icon } = phaseNodeStyle(ph.result);
        const passedCount = ph.checks.filter(
          c => c.result === 'Passed' || c.result === 'Skipped'
        ).length;
        const hasIssue = ph.result === 'Failed' || ph.result === 'Error' || ph.result === 'Warning';
        return (
          <React.Fragment key={ph.key}>
            {idx > 0 && (
              <div style={{
                flex: '1 1 24px',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                minWidth: 24,
                padding: '0 4px',
                position: 'relative',
              }}>
                <div style={{ flex: 1, height: 2, background: T.border }} />
                <span style={{ color: T.textMuted, fontSize: 14, lineHeight: 1, padding: '0 2px' }}>›</span>
              </div>
            )}
            <div style={{
              flex: '0 0 auto',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              gap: 3,
              padding: '8px 16px',
              background: bg,
              border: `2px solid ${border}`,
              borderRadius: T.radiusPill,
              minWidth: 110,
              textAlign: 'center' as const,
            }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                <span style={{ color: textColor, fontWeight: 700, fontSize: 13, lineHeight: 1 }}>
                  {icon}
                </span>
                <span style={{ fontWeight: hasIssue ? 700 : 600, fontSize: 13, color: textColor }}>
                  {ph.label}
                </span>
              </div>
              <div style={{ fontSize: 11, color: T.textSubtle }}>
                {ph.checks.length === 0
                  ? 'no checks'
                  : `${passedCount} / ${ph.checks.length} ok`}
              </div>
            </div>
          </React.Fragment>
        );
      })}
    </div>
  );
};

// ── Summary banner ───────────────────────────────────────────────────────────

// Custom inline banner — avoids PF Alert whose variant text shows as literal
// "Danger alert:" in the console plugin iframe when PF CSS is not fully loaded.
const SummaryBanner: React.FC<{
  issueCount: number;
  customerItems: DiagsCheckResult[];
  openShiftItems: DiagsCheckResult[];
  otherItems: DiagsCheckResult[];
  hasErrors: boolean;
}> = ({ issueCount, customerItems, openShiftItems, otherItems, hasErrors }) => {
  const borderColor = hasErrors ? T.danger : T.warning;
  const bg          = hasErrors ? T.dangerBg : T.warningBg;
  const icon        = hasErrors ? '✕' : '⚠';

  return (
    <div style={{
      padding: '12px 16px',
      marginBottom: 16,
      borderLeft: `4px solid ${borderColor}`,
      background: bg,
      borderRadius: T.radiusSm,
    }}>
      <div style={{ fontWeight: 700, color: borderColor, marginBottom: 8 }}>
        {icon} {issueCount} issue{issueCount !== 1 ? 's' : ''} found — upgrade may be blocked
      </div>
      {customerItems.length > 0 && (
        <div style={{ fontSize: 13, marginBottom: 4 }}>
          <strong>Admin action required:</strong>{' '}
          {customerItems.map(c => humanize(c.name)).join(', ')}
        </div>
      )}
      {openShiftItems.length > 0 && (
        <div style={{ fontSize: 13, marginBottom: 4 }}>
          <strong>OpenShift action:</strong>{' '}
          {openShiftItems.map(c => humanize(c.name)).join(', ')}
        </div>
      )}
      {otherItems.length > 0 && (
        <div style={{ fontSize: 13 }}>
          <strong>Needs attention:</strong>{' '}
          {otherItems.map(c => humanize(c.name)).join(', ')}
        </div>
      )}
    </div>
  );
};

// Severity color mapping for structured findings.
const sevColor = (sev?: StructuredFinding['severity']): string => {
  if (sev === 'critical' || sev === 'high') return T.danger;
  if (sev === 'medium') return T.warning;
  if (sev === 'low') return T.info;
  return T.textSubtle;
};

// Rich card list for structured findings — groups per-finding severity, owner, resource, and action.
const StructuredFindingsList: React.FC<{ findings: StructuredFinding[] }> = ({ findings }) => (
  <div style={{ marginBottom: 8 }}>
    <div style={{ fontWeight: 600, marginBottom: 6, fontSize: 13 }}>
      Findings ({findings.length}):
    </div>
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      {findings.map((sf, i) => {
        const color = sevColor(sf.severity);
        const ownerLabel = sf.ownerLabel
          ?? (sf.owner === 'customer' ? 'Admin action required'
            : sf.owner === 'service-team' ? 'OpenShift action required'
            : null);
        const primaryResource = sf.resources?.[0];
        return (
          <div key={i} style={{
            padding: '8px 12px',
            borderLeft: `3px solid ${color}`,
            background: `${color}08`,
            borderRadius: T.radiusSm,
          }}>
            {/* Badges row */}
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center', marginBottom: 4 }}>
              {sf.severity && (
                <span style={{
                  display: 'inline-flex', padding: '1px 7px', borderRadius: T.radiusPill,
                  fontSize: 10, fontWeight: 700, textTransform: 'uppercase' as const,
                  background: `${color}22`, color, border: `1px solid ${color}55`,
                }}>
                  {sf.severity}
                </span>
              )}
              {ownerLabel && (
                <span style={{
                  display: 'inline-flex', padding: '1px 7px', borderRadius: T.radiusPill,
                  fontSize: 10, fontWeight: 600,
                  background: sf.owner === 'customer' ? T.warningBg : T.infoBg,
                  color: sf.owner === 'customer' ? T.warning : T.info,
                  border: `1px solid ${T.border}`,
                }}>
                  {ownerLabel}
                </span>
              )}
              {primaryResource && (
                <span style={{
                  display: 'inline-flex', alignItems: 'center', padding: '1px 7px',
                  borderRadius: T.radiusPill, fontSize: 10, fontFamily: 'monospace',
                  background: T.bgSecondary, color: T.textSubtle, border: `1px solid ${T.border}`,
                }}>
                  {primaryResource.kind}
                  {primaryResource.namespace ? `/${primaryResource.namespace}` : ''}
                  /{primaryResource.name}
                </span>
              )}
            </div>
            {/* Message */}
            <div style={{ fontSize: 13 }}>{sf.message}</div>
            {/* Per-finding action */}
            {sf.action && (
              <div style={{ marginTop: 4, fontSize: 12, color: T.textSubtle, fontStyle: 'italic' }}>
                ⚑ {sf.action}
              </div>
            )}
          </div>
        );
      })}
    </div>
  </div>
);

// Expanded check row content
const CheckRowDetail: React.FC<{ c: DiagsCheckResult }> = ({ c }) => {
  // Prefer backend-provided ownerLabel, fall back to client-side translation for backwards compatibility
  const ownerLabel = c.ownerLabel || (
    c.owner === 'customer'
      ? 'Admin action required'
      : c.owner === 'service-team'
      ? 'OpenShift action required'
      : null
  );

  const hasContent = c.summary || c.action || c.error ||
    (c.findings && c.findings.length > 0) || ownerLabel;

  if (!hasContent) {
    return <div style={{ padding: '8px 0', color: T.textMuted, fontSize: 13 }}>No additional details.</div>;
  }

  return (
    <div style={{ padding: '10px 0 10px 16px' }}>
      {/* Full description */}
      {c.description && (
        <div style={{
          marginBottom: 12, fontSize: 13, color: T.textSubtle,
          lineHeight: 1.6, fontStyle: 'italic',
        }}>
          {c.description}
        </div>
      )}

      {/* Owner badge */}
      {ownerLabel && (c.result === 'Failed' || c.result === 'Error' || c.result === 'Warning') && (
        <div style={{ marginBottom: 10 }}>
          <span style={{
            display: 'inline-flex', alignItems: 'center', gap: 4,
            padding: '3px 10px', borderRadius: T.radiusPill, fontWeight: 600, fontSize: 12,
            background: c.owner === 'customer' ? T.warningBg : T.infoBg,
            color: c.owner === 'customer' ? T.warning : T.info,
            border: `1px solid ${T.border}`,
          }}>
            {ownerLabel}
          </span>
        </div>
      )}

      {/* Summary text */}
      {c.summary && (
        <div style={{ marginBottom: 8, fontSize: 14 }}>{c.summary}</div>
      )}

      {/* Error */}
      {c.error && (
        <div style={{
          marginBottom: 10, padding: '8px 12px',
          background: T.dangerBg,
          borderLeft: `3px solid ${T.danger}`,
          borderRadius: T.radiusSm, fontSize: 13, fontFamily: 'monospace',
          wordBreak: 'break-word',
        }}>
          {c.error}
        </div>
      )}

      {/* Structured findings */}
      {c.findings && c.findings.length > 0 && (
        <StructuredFindingsList findings={c.findings} />
      )}

      {/* Action required */}
      {c.action && (
        <div style={{
          marginTop: 8, padding: '8px 12px',
          background: c.owner === 'customer' ? T.warningBg : T.infoBg,
          borderLeft: `3px solid ${c.owner === 'customer' ? T.warning : T.info}`,
          borderRadius: T.radiusSm, fontSize: 13,
        }}>
          <strong>Action required:</strong> {c.action}
        </div>
      )}

      {/* Started timestamp (duration is shown inline in the results table row) */}
      {c.startedAt && (
        <div style={{ marginTop: 10, fontSize: 12, color: T.textMuted }}>
          Started: {fmt(c.startedAt)}
        </div>
      )}
    </div>
  );
};

export const UpgradeDiagsDetail: React.FC<Props> = ({ pfc }) => {
  const [expanded, setExpanded] = React.useState<Record<string, boolean>>({});
  const [sortKey, setSortKey]   = React.useState<SortKey>('phase');
  const [sortDir, setSortDir]   = React.useState<'asc' | 'desc'>('asc');
  const [showRaw, setShowRaw]   = React.useState(false);
  const [copied, setCopied]     = React.useState(false);
  const toggle = (name: string) => setExpanded(prev => ({ ...prev, [name]: !prev[name] }));
  const handleSort = (key: SortKey) => {
    if (key === sortKey) setSortDir(d => d === 'asc' ? 'desc' : 'asc');
    else { setSortKey(key); setSortDir('asc'); }
  };
  const rawJson = React.useMemo(() => JSON.stringify(pfc, null, 2), [pfc]);
  const handleCopy = () => {
    navigator.clipboard.writeText(rawJson).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    });
  };

  const description = pfc.metadata?.annotations?.[UPGRADEDIAGS_DESCRIPTION_ANNOTATION];
  const s           = pfc.status;
  const sorted      = sortChecks(s?.checks ?? [], sortKey, sortDir);

  const platformLabel = pfc.spec.type === 'OSD'
    ? 'OpenShift Dedicated'
    : pfc.spec.type === 'ARO'
    ? 'Azure Red Hat OpenShift'
    : pfc.spec.type;

  const issueChecks    = sorted.filter(c => c.result === 'Failed' || c.result === 'Error' || c.result === 'Warning');
  const customerItems  = issueChecks.filter(c => c.owner === 'customer');
  const openShiftItems    = issueChecks.filter(c => c.owner === 'service-team');

  // Backend computes targetMatchesCurrent; fall back to checking the UpgradeTarget check result
  // for older CR versions that predate the status field.
  const targetMatchesCurrent =
    s?.targetMatchesCurrent ??
    s?.checks?.find(c => c.name === 'UpgradeTarget')?.result === 'Skipped';

  const otherItems     = issueChecks.filter(c => !c.owner || (c.owner !== 'customer' && c.owner !== 'service-team'));
  const issueCount     = issueChecks.length;
  const hasErrors      = sorted.some(c => c.result === 'Error' || c.result === 'Failed');
  const adminAcksResult = sorted.find(c => c.name === 'AdminAcks');
  const needsAdminAck  = adminAcksResult && (adminAcksResult.result === 'Warning' || adminAcksResult.result === 'Failed');

  // Invalid target version: either UpgradeTarget check failed (version not in graph)
  const targetVersionInvalid = sorted.some(
    c => (c.name === 'UpgradeTarget' || c.name === 'UpgradeTargetExtended') && c.result === 'Failed'
  );
  const targetVersionCheck = sorted.find(c => c.name === 'UpgradeTargetExtended') ?? sorted.find(c => c.name === 'UpgradeTarget');

  const labelStyle: React.CSSProperties = {
    fontSize: 11, fontWeight: 700, textTransform: 'uppercase',
    letterSpacing: '0.06em', color: T.textSubtle, marginBottom: 2,
  };

  const metaItems: Array<{ label: string; value: React.ReactNode }> = [
    { label: 'Target version', value: <strong style={{ fontSize: 15 }}>{pfc.spec.desired.version}</strong> },
    { label: 'Channel',        value: pfc.spec.desired.channel },
    { label: 'Platform',       value: platformLabel },
    { label: 'Overall result', value: s?.overallResult ? <StatusBadge result={s.overallResult} /> : '—' },
    { label: 'Started',        value: fmt(s?.startedAt) },
    { label: 'Completed',      value: fmt(s?.completedAt) },
    { label: 'Duration',       value: elapsed(s?.startedAt, s?.completedAt) },
    ...(description ? [{ label: 'Description', value: description }] : []),
  ];

  const thStyle: React.CSSProperties = {
    padding: '8px 12px',
    textAlign: 'left' as const,
    fontWeight: 700,
    fontSize: 11,
    textTransform: 'uppercase' as const,
    letterSpacing: '0.05em',
    color: T.textSubtle,
    borderBottom: `1px solid ${T.border}`,
    whiteSpace: 'nowrap' as const,
  };

  const tdBase: React.CSSProperties = {
    padding: '10px 12px',
    verticalAlign: 'top',
    borderBottom: `1px solid ${T.border}`,
    fontSize: 13,
  };

  return (
    <div style={{ padding: '16px 20px' }}>

      {/* Invalid target version banner — shown when UpgradeTarget check failed */}
      {targetVersionInvalid && (
        <div style={{
          padding: '12px 16px',
          marginBottom: 16,
          borderLeft: `4px solid ${T.danger}`,
          background: T.dangerBg,
          borderRadius: T.radiusSm,
          display: 'flex',
          gap: 10,
          alignItems: 'flex-start',
        }}>
          <span style={{ color: T.danger, fontWeight: 700, fontSize: 15, lineHeight: 1.4 }}>✕</span>
          <div>
            <div style={{ fontWeight: 700, color: T.danger, fontSize: 13, marginBottom: 3 }}>
              Target version {pfc.spec.desired.version} is not a valid upgrade path from this cluster
            </div>
            <div style={{ fontSize: 13, color: T.textSubtle, lineHeight: 1.5 }}>
              {targetVersionCheck?.summary ?? 'This version was not found in the Cincinnati update graph or CVO cache.'}
            </div>
            <div style={{ marginTop: 5, fontSize: 12, color: T.textSubtle, fontStyle: 'italic' }}>
              Health check results below (including MUOUpgradeGate) reflect current cluster state only — they do not confirm this upgrade can proceed. MUOUpgradeGate tests cluster health, not version graph validity; a passing result here is not meaningful until a valid target version is selected.
            </div>
          </div>
        </div>
      )}

      {/* Current-version notice — shown when diagnostics target the installed cluster version */}
      {targetMatchesCurrent && (
        <div style={{
          padding: '10px 16px',
          marginBottom: 16,
          borderLeft: `4px solid ${T.warning}`,
          background: T.warningBg,
          borderRadius: T.radiusSm,
          display: 'flex',
          gap: 10,
          alignItems: 'flex-start',
        }}>
          <span style={{ color: T.warning, fontWeight: 700, fontSize: 15, lineHeight: 1.4 }}>⚠</span>
          <div>
            <div style={{ fontWeight: 700, color: T.warning, fontSize: 13, marginBottom: 3 }}>
              Running against the currently installed cluster version
            </div>
            <div style={{ fontSize: 13, color: T.textSubtle, lineHeight: 1.5 }}>
              These diagnostics target{' '}
              <strong style={{ color: T.warning }}>{pfc.spec.desired.version}</strong>
              {' '}— the version currently installed on this cluster.
              Upgrade-path checks are skipped; the remaining checks assess general cluster health.
            </div>
          </div>
        </div>
      )}

      {/* Admin ack banner — shown prominently when acks are missing for a y-stream upgrade */}
      {needsAdminAck && adminAcksResult && (
        <div style={{
          padding: '12px 16px',
          marginBottom: 16,
          borderLeft: `4px solid ${T.warning}`,
          background: T.warningBg,
          borderRadius: T.radiusSm,
          display: 'flex',
          gap: 10,
          alignItems: 'flex-start',
        }}>
          <span style={{ color: T.warning, fontWeight: 700, fontSize: 15, lineHeight: 1.4 }}>⚠</span>
          <div>
            <div style={{ fontWeight: 700, color: T.warning, fontSize: 13, marginBottom: 3 }}>
              Admin acknowledgement required for upgrade
            </div>
            <div style={{ fontSize: 13, color: T.textSubtle, lineHeight: 1.5 }}>
              {adminAcksResult.summary || 'Required admin acks are missing or incomplete for this y-stream upgrade.'}
            </div>
            {adminAcksResult.action && (
              <div style={{ marginTop: 6, fontSize: 13, color: T.textSubtle }}>
                {adminAcksResult.action}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Summary banner */}
      {issueCount > 0 && (
        <SummaryBanner
          issueCount={issueCount}
          customerItems={customerItems}
          openShiftItems={openShiftItems}
          otherItems={otherItems}
          hasErrors={hasErrors}
        />
      )}

      {/* Metadata two-column grid */}
      <div style={{
        display: 'grid',
        gridTemplateColumns: '1fr 1fr',
        gap: '14px 32px',
        marginBottom: 20,
        padding: '14px 16px',
        background: T.bgSecondary,
        border: `1px solid ${T.border}`,
        borderRadius: T.radiusMd,
      }}>
        {metaItems.map(({ label, value }) => (
          <div key={label}>
            <div style={labelStyle}>{label}</div>
            <div style={{ fontSize: 14 }}>{value}</div>
          </div>
        ))}
      </div>

      {/* Phase pipeline */}
      <PhasePipeline checks={sorted} />

      {/* Individual checks table */}
      {sorted.length > 0 ? (
        <div style={{ border: `1px solid ${T.border}`, borderRadius: T.radiusMd, overflow: 'hidden' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead>
              <tr style={{ background: T.bgSecondary }}>
                <th style={{ ...thStyle, width: 28, padding: '8px 6px' }} />
                {(['name', 'result', 'phase', 'started'] as SortKey[]).map((col) => {
                  const active = sortKey === col;
                  const label = col === 'name' ? 'Check' : col === 'started' ? 'Duration' : col.charAt(0).toUpperCase() + col.slice(1);
                  const width = col === 'result' ? 110 : col === 'phase' ? 100 : col === 'started' ? 110 : undefined;
                  return (
                    <th
                      key={col}
                      style={{ ...thStyle, width, cursor: 'pointer', userSelect: 'none' as const,
                        color: active ? 'var(--pf-t--global--color--text--default)' : T.textSubtle }}
                      onClick={() => handleSort(col)}
                    >
                      {label}
                      <span style={{ marginLeft: 4, fontSize: 9, opacity: active ? 1 : 0.35 }}>
                        {active ? (sortDir === 'asc' ? '▲' : '▼') : '⇅'}
                      </span>
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              {sorted.map((c) => {
                const isExpanded   = !!expanded[c.name];
                const borderColor  = checkBorderColor(c.result);
                const hasDetail    = c.error || c.action || c.summary ||
                  (c.findings?.length ?? 0) > 0;

                return (
                  <React.Fragment key={c.name}>
                    <tr
                      style={{ borderLeft: `3px solid ${borderColor}`, cursor: hasDetail ? 'pointer' : 'default' }}
                      onClick={() => hasDetail && toggle(c.name)}
                    >
                      <td style={{ ...tdBase, padding: '10px 6px', textAlign: 'center', color: T.textMuted, fontSize: 11 }}>
                        {hasDetail ? (isExpanded ? '▾' : '▸') : ''}
                      </td>
                      <td style={tdBase}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                          <span style={{ fontWeight: 600 }}>{humanize(c.name)}</span>
                          {c.labels?.category && (
                            <span style={{
                              fontSize: 10, fontWeight: 600, padding: '1px 6px',
                              borderRadius: 'var(--pf-t--global--border--radius--pill)',
                              background: T.bgSecondary, color: T.textMuted,
                              border: `1px solid ${T.border}`, letterSpacing: '0.03em',
                              whiteSpace: 'nowrap',
                            }}>
                              {c.labels.category}
                            </span>
                          )}
                        </div>
                        {c.description && (
                          <div style={{ display: 'flex', alignItems: 'flex-start', gap: 4, marginTop: 2 }}>
                            <span style={{ fontSize: 12, color: T.textMuted }}>
                              {truncate(c.description)}
                            </span>
                            {c.description.length > 100 && (
                              <button
                                title={c.description}
                                aria-label="Full description"
                                style={{
                                  background: 'none', border: 'none', cursor: 'pointer',
                                  padding: 0, color: T.info, fontSize: 11,
                                  lineHeight: 1, flexShrink: 0, marginTop: 1,
                                }}
                              >
                                <InfoCircleIcon />
                              </button>
                            )}
                          </div>
                        )}
                      </td>
                      <td style={{ ...tdBase, whiteSpace: 'nowrap' }}>
                        <StatusBadge result={c.result} />
                      </td>
                      <td style={{ ...tdBase, color: T.textSubtle, fontSize: 12 }}>{c.checkPhase ?? '—'}</td>
                      <td
                        style={{ ...tdBase, fontSize: 12, whiteSpace: 'nowrap' }}
                        title={c.startedAt ? `Started: ${fmt(c.startedAt)}` : undefined}
                      >
                        {(() => {
                          const elapsedMs = c.startedAt
                            ? (c.completedAt ? new Date(c.completedAt) : new Date()).getTime() - new Date(c.startedAt).getTime()
                            : null;
                          const elapsedS  = elapsedMs != null ? Math.max(0, Math.floor(elapsedMs / 1000)) : null;
                          const timeoutS  = c.timeoutSeconds ?? 0;
                          const pct       = elapsedS != null && timeoutS > 0 ? elapsedS / timeoutS : null;
                          const color     = c.result === 'TimedOut' ? T.danger
                            : pct == null       ? T.textMuted
                            : pct >= 1          ? T.danger
                            : pct >= 0.75       ? T.warning
                            :                     T.success;
                          const elapsedLabel = elapsedS != null
                            ? (elapsedS < 60 ? `${elapsedS}s` : `${Math.floor(elapsedS / 60)}m ${elapsedS % 60}s`)
                            : '—';
                          return (
                            <span>
                              <span style={{ color, fontWeight: 600 }}>{elapsedLabel}</span>
                              {timeoutS > 0 && (
                                <span style={{ color: T.textMuted }}>{' '}/ {timeoutS}s</span>
                              )}
                            </span>
                          );
                        })()}
                      </td>
                    </tr>
                    {isExpanded && (
                      <tr style={{ borderLeft: `3px solid ${borderColor}`, background: T.bgSecondary }}>
                        <td colSpan={5} style={{ padding: 0 }}>
                          <CheckRowDetail c={c} />
                        </td>
                      </tr>
                    )}
                  </React.Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <div style={{ color: T.textMuted, fontSize: 13 }}>Checks have not started yet.</div>
      )}

      {/* Raw JSON accordion — header always visible, content toggles */}
      <div style={{
        marginTop: 20,
        border: `1px solid ${T.border}`,
        borderRadius: T.radiusMd,
        overflow: 'hidden',
      }}>
        <div
          onClick={() => setShowRaw(r => !r)}
          style={{
            display: 'flex', alignItems: 'center', justifyContent: 'space-between',
            padding: '10px 14px',
            background: T.bgSecondary,
            borderBottom: showRaw ? `1px solid ${T.border}` : 'none',
            cursor: 'pointer',
            userSelect: 'none' as const,
          }}
        >
          <span style={{ fontSize: 12, fontWeight: 700, color: T.textSubtle, letterSpacing: '0.05em', textTransform: 'uppercase' as const }}>
            <span style={{ marginRight: 6, fontSize: 11 }}>{showRaw ? '▾' : '▸'}</span>
            Raw JSON
          </span>
          <div style={{ display: 'flex', gap: 8 }} onClick={e => e.stopPropagation()}>
            {showRaw && (
              <button
                onClick={handleCopy}
                style={{
                  background: 'none', border: `1px solid ${T.border}`, borderRadius: T.radiusSm,
                  cursor: 'pointer', padding: '4px 14px', fontSize: 12, fontWeight: 600,
                  color: copied ? T.success : T.textSubtle,
                }}
              >
                {copied ? '✓ Copied' : 'Copy'}
              </button>
            )}
            <button
              onClick={() => setShowRaw(r => !r)}
              style={{
                background: 'none', border: `1px solid ${T.border}`, borderRadius: T.radiusSm,
                cursor: 'pointer', padding: '4px 14px', fontSize: 12, fontWeight: 600,
                color: T.textSubtle,
              }}
            >
              {showRaw ? 'Hide' : 'View raw'}
            </button>
          </div>
        </div>
        {showRaw && (
          <pre style={{
            margin: 0, padding: '12px 16px',
            fontSize: 11, fontFamily: 'monospace',
            overflowX: 'auto', overflowY: 'auto',
            maxHeight: 500,
            background: 'var(--pf-t--global--background--color--primary--default)',
            color: 'var(--pf-t--global--color--text--regular)',
            lineHeight: 1.5,
            whiteSpace: 'pre',
          }}>
            {rawJson}
          </pre>
        )}
      </div>
    </div>
  );
};
