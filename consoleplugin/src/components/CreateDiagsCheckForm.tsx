import * as React from 'react';
import {
  Button, Checkbox, FormSelect, FormSelectOption,
  TextInput, Spinner,
} from '@patternfly/react-core';
import { TimesIcon, SyncIcon } from '@patternfly/react-icons';
import { consoleFetch, useK8sWatchResource, type K8sResourceCommon } from '@openshift-console/dynamic-plugin-sdk';
import type { CatalogEntry, CheckPhase } from '../types';

// MUO's HTTP service creates the CR using the operator's service account,
// bypassing the sre-regular-user-validation admission webhook.
const UPGRADEDIAGS_API = '/api/proxy/plugin/managed-upgrade-operator/muo-api/api/v1/upgrade-diags';
const AVAILABLE_VERSIONS_API = '/api/proxy/plugin/managed-upgrade-operator/muo-api/api/v1/available-versions';
const MUO_NS = 'openshift-managed-upgrade-operator';

const T = {
  danger:      'var(--pf-t--global--color--status--danger--default)',
  warning:     'var(--pf-t--global--color--status--warning--default)',
  success:     'var(--pf-t--global--color--status--success--default)',
  textSubtle:  'var(--pf-t--global--color--text--subtle)',
  textMuted:   'var(--pf-t--global--color--text--placeholder)',
  border:      'var(--pf-t--global--border--color--default)',
  bgSecondary: 'var(--pf-t--global--background--color--secondary--default)',
  bgPrimary:   'var(--pf-t--global--background--color--primary--default)',
  dangerBg:    'var(--pf-t--global--background--color--status--danger--default)',
  warningBg:   'var(--pf-t--global--background--color--status--warning--default)',
  shadow:      'var(--pf-t--global--shadow--md)',
  radiusLg:    'var(--pf-t--global--border--radius--lg)',
  radiusSm:    'var(--pf-t--global--border--radius--sm)',
} as const;

const PHASE_ORDER: CheckPhase[] = ['pre-checks', 'control-plane', 'operators', 'worker-upgrade'];
const PHASE_LABELS: Record<string, string> = {
  'pre-checks':     'Pre-Checks',
  'control-plane':  'Control Plane',
  'operators':      'Operators',
  'worker-upgrade': 'Worker Upgrade',
};

interface ClusterVersion extends K8sResourceCommon {
  spec?: { channel?: string };
  status?: {
    desired?: { version?: string };
    history?: Array<{ version: string; state: string }>;
    availableUpdates?: Array<{ version: string }>;
    conditionalUpdates?: Array<{ release: { version: string }; risks?: Array<{ name: string }> }>;
  };
}

interface UpgradeConfig extends K8sResourceCommon {
  spec?: { type?: string };
}

interface Infrastructure extends K8sResourceCommon {
  status?: { platformStatus?: { type?: string } };
}

export interface InitialValues {
  version: string;
  channel: string;
  platform: 'OSD' | 'ARO';
  description: string;
}

interface Props {
  isOpen: boolean;
  onClose: () => void;
  onCreated: () => void;
  initialValues?: InitialValues;
}

const SEMVER_RE = /^\d+\.\d+\.\d+$/;
const CHANNEL_RE = /^(stable|fast|candidate|eus)-\d+\.\d+$/;

interface AvailableVersionsData {
  channel: string;
  currentVersion: string;
  availableUpdates: Array<{ version: string }>;
  conditionalUpdates: Array<{ version: string; risks?: string[] }>;
  cachedAt: string;
  cacheExpiresAt: string;
}

function groupByPhase(catalog: CatalogEntry[]): Record<string, CatalogEntry[]> {
  const groups: Record<string, CatalogEntry[]> = {};
  for (const phase of PHASE_ORDER) groups[phase] = [];
  for (const entry of catalog) {
    if (!groups[entry.checkPhase]) groups[entry.checkPhase] = [];
    groups[entry.checkPhase].push(entry);
  }
  return groups;
}

export const CreateDiagsCheckForm: React.FC<Props> = ({ isOpen, onClose, onCreated, initialValues }) => {
  // ── Target fields ──
  const [version, setVersion]               = React.useState('');
  const [channel, setChannel]               = React.useState('');
  const [platform, setPlatform]             = React.useState<'OSD' | 'ARO'>('OSD');
  const [description, setDescription]       = React.useState('');
  const [useCustomVersion, setUseCustomVersion] = React.useState(false);
  const [useCustomChannel, setUseCustomChannel] = React.useState(false);
  const [error, setError]                   = React.useState<string | null>(null);
  const [submitting, setSubmitting]         = React.useState(false);

  // ── Available versions ──
  const [dynamicVersions, setDynamicVersions] = React.useState<AvailableVersionsData | null>(null);
  const [fetchingVersions, setFetchingVersions] = React.useState(false);
  const [versionsFetchError, setVersionsFetchError] = React.useState<string | null>(null);

  // ── Catalog + check selection ──
  const [catalog, setCatalog]               = React.useState<CatalogEntry[] | null>(null);
  const [catalogError, setCatalogError]     = React.useState<string | null>(null);
  const [fetchingCatalog, setFetchingCatalog] = React.useState(false);
  const [selectedChecks, setSelectedChecks] = React.useState<string[]>([]);
  const [expandedPhases, setExpandedPhases] = React.useState<string[]>([]);
  const [expandedChecks, setExpandedChecks] = React.useState<string[]>([]);

  // ── Timing options ──
  const [overallTimeout, setOverallTimeout]         = React.useState('');
  const [defaultCheckTimeout, setDefaultCheckTimeout] = React.useState('');
  const [checkTimeouts, setCheckTimeouts]           = React.useState<Record<string, string>>({});

  // ── Cluster state ──
  const [cv, cvLoaded, cvError] = useK8sWatchResource<ClusterVersion>({
    groupVersionKind: { group: 'config.openshift.io', version: 'v1', kind: 'ClusterVersion' },
    name: 'version',
  });

  const [upgradeConfigs] = useK8sWatchResource<UpgradeConfig[]>({
    groupVersionKind: { group: 'upgrade.managed.openshift.io', version: 'v1alpha1', kind: 'UpgradeConfig' },
    namespace: MUO_NS,
    isList: true,
  });
  const [infra] = useK8sWatchResource<Infrastructure>({
    groupVersionKind: { group: 'config.openshift.io', version: 'v1', kind: 'Infrastructure' },
    name: 'cluster',
  });

  const ucPlatform = Array.isArray(upgradeConfigs) && upgradeConfigs.length > 0
    ? (upgradeConfigs[0].spec?.type as 'OSD' | 'ARO' | undefined)
    : undefined;
  const infraType = infra?.status?.platformStatus?.type;
  const infraPlatform = infraType === 'Azure' ? 'ARO' as const : infraType === 'AWS' ? 'OSD' as const : undefined;
  const detectedPlatform = ucPlatform ?? infraPlatform;

  const currentVersion = cv?.status?.desired?.version
    ?? cv?.status?.history?.find(h => h.state === 'Completed')?.version
    ?? '';
  const currentChannel      = cv?.spec?.channel ?? '';
  const availableUpdates    = cv?.status?.availableUpdates ?? [];
  const conditionalUpdates  = cv?.status?.conditionalUpdates ?? [];

  const channelMatch = currentChannel.match(/^(stable|fast|candidate|eus)-(\d+\.\d+)$/);
  const channelXY    = channelMatch?.[2] ?? '';

  // ── Fetch available versions for a channel ──
  const fetchAvailableVersions = React.useCallback(async (targetChannel: string, forceRefresh = false) => {
    if (!targetChannel || !CHANNEL_RE.test(targetChannel)) return;
    setFetchingVersions(true);
    setVersionsFetchError(null);
    try {
      const url = `${AVAILABLE_VERSIONS_API}?channel=${encodeURIComponent(targetChannel)}${forceRefresh ? '&refresh=true' : ''}`;
      const response = await consoleFetch(url);
      const data: AvailableVersionsData = await response.json();
      setDynamicVersions(data);
    } catch (e: unknown) {
      setVersionsFetchError(e instanceof Error ? e.message : 'Failed to fetch available versions');
    } finally {
      setFetchingVersions(false);
    }
  }, []);

  // ── Fetch check catalog on first open ──
  React.useEffect(() => {
    if (!isOpen || catalog || fetchingCatalog) return;
    setFetchingCatalog(true);
    setCatalogError(null);
    consoleFetch(`${UPGRADEDIAGS_API}/checks`)
      .then(r => r.json())
      .then((data: { checks: CatalogEntry[] }) => {
        setCatalog(data.checks);
        setSelectedChecks(data.checks.map(e => e.name));
        setExpandedPhases([...PHASE_ORDER]);
      })
      .catch(e => setCatalogError(e instanceof Error ? e.message : 'Failed to load check catalog'))
      .finally(() => setFetchingCatalog(false));
  }, [isOpen, catalog, fetchingCatalog]);

  // ── Fetch versions when channel changes ──
  React.useEffect(() => {
    if (!isOpen || !channel || useCustomChannel) return;
    if (dynamicVersions?.channel === channel) {
      const expiresAt = new Date(dynamicVersions.cacheExpiresAt).getTime();
      if (Date.now() < expiresAt) return;
    }
    fetchAvailableVersions(channel, false);
  }, [isOpen, channel, useCustomChannel, dynamicVersions, fetchAvailableVersions]);

  // ── Populate from initialValues or cluster defaults ──
  React.useEffect(() => {
    if (!isOpen) return;
    if (initialValues) {
      setVersion(initialValues.version);
      setChannel(initialValues.channel);
      setPlatform(detectedPlatform ?? initialValues.platform);
      setDescription(initialValues.description);
      setUseCustomVersion(true);
      setUseCustomChannel(true);
    } else {
      if (currentChannel && !channel) setChannel(currentChannel);
      if (detectedPlatform) setPlatform(detectedPlatform);
    }
  }, [isOpen, initialValues, detectedPlatform, currentChannel, channel]);

  // ── Validation ──
  const versionError = version && !SEMVER_RE.test(version) ? 'Version must be in X.Y.Z format (e.g. 4.22.22)' : '';
  const channelError = channel && !CHANNEL_RE.test(channel) ? 'Channel must be in {type}-X.Y format (e.g. stable-4.22)' : '';
  const canSubmit    = version && channel && !versionError && !channelError && !submitting && !fetchingCatalog;

  // ── Check selection helpers ──
  const toggleCheck = (name: string, checked: boolean) => {
    setSelectedChecks(prev => checked ? [...prev, name] : prev.filter(n => n !== name));
  };

  const togglePhase = (phase: string, checked: boolean) => {
    const names = (catalog ?? []).filter(e => e.checkPhase === phase).map(e => e.name);
    setSelectedChecks(prev => {
      const without = prev.filter(n => !names.includes(n));
      return checked ? [...without, ...names] : without;
    });
  };

  const toggleAll = (checked: boolean) => {
    setSelectedChecks(checked ? (catalog ?? []).map(e => e.name) : []);
  };

  const togglePhaseExpand = (phase: string) => {
    setExpandedPhases(prev =>
      prev.includes(phase) ? prev.filter(p => p !== phase) : [...prev, phase]
    );
  };

  const toggleCheckExpand = (name: string) => {
    setExpandedChecks(prev =>
      prev.includes(name) ? prev.filter(n => n !== name) : [...prev, name]
    );
  };

  // ── Form reset ──
  const resetForm = () => {
    setVersion('');
    setChannel(currentChannel);
    setDescription('');
    setUseCustomVersion(false);
    setUseCustomChannel(false);
    setError(null);
    setVersionsFetchError(null);
    setOverallTimeout('');
    setDefaultCheckTimeout('');
    setCheckTimeouts({});
    setExpandedChecks([]);
    if (catalog) setSelectedChecks(catalog.map(e => e.name));
  };

  const handleClose = () => { resetForm(); onClose(); };

  // ── Submit ──
  const handleSubmit = async () => {
    setSubmitting(true);
    setError(null);
    try {
      const allNames = (catalog ?? []).map(e => e.name);
      const isAllSelected = catalog === null || allNames.every(n => selectedChecks.includes(n));

      const body: Record<string, unknown> = {
        targetVersion: version,
        targetChannel: channel,
        platform,
        ...(description ? { description } : {}),
      };

      if (!isAllSelected) {
        const skipped = allNames.filter(n => !selectedChecks.includes(n));
        if (skipped.length > 0) body.checksToSkip = skipped;
      }

      const ovt = parseInt(overallTimeout, 10);
      if (!isNaN(ovt) && ovt > 0) body.overallTimeoutSeconds = ovt;

      const dct = parseInt(defaultCheckTimeout, 10);
      if (!isNaN(dct) && dct > 0) body.defaultCheckTimeoutSeconds = dct;

      const timeoutOverrides: Record<string, number> = {};
      for (const [name, val] of Object.entries(checkTimeouts)) {
        const n = parseInt(val, 10);
        if (!isNaN(n) && n > 0 && selectedChecks.includes(name)) timeoutOverrides[name] = n;
      }
      if (Object.keys(timeoutOverrides).length > 0) body.checkTimeouts = timeoutOverrides;

      await consoleFetch(UPGRADEDIAGS_API, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      resetForm();
      onClose();
      onCreated();
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'Failed to create upgrade diags check');
    } finally {
      setSubmitting(false);
    }
  };

  if (!isOpen) return null;

  const catalogGroups = catalog ? groupByPhase(catalog) : {};
  const totalChecks   = catalog?.length ?? 0;
  const selectedCount = selectedChecks.length;

  const fieldLabel = (text: string, required = false) => (
    <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 4, color: T.textSubtle }}>
      {text}{required && <span style={{ color: T.danger, marginLeft: 3 }}>*</span>}
    </div>
  );
  const helperText = (text: React.ReactNode, variant: 'default' | 'error' | 'warning' = 'default') => (
    <div style={{ fontSize: 12, marginTop: 4, color: variant === 'error' ? T.danger : variant === 'warning' ? T.warning : T.textMuted }}>
      {text}
    </div>
  );

  return (
    <div style={{
      marginTop: 16,
      padding: '20px 24px',
      border: `1px solid ${T.border}`,
      borderRadius: T.radiusLg,
      background: T.bgSecondary,
      boxShadow: T.shadow,
    }}>
      {/* ── Header ── */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 20 }}>
        <div>
          <div style={{ fontWeight: 700, fontSize: 18 }}>
            {initialValues ? 'Re-run Diagnostics' : 'Run Diagnostics'}
          </div>
          {currentVersion && (
            <div style={{ marginTop: 4, fontSize: 13, color: T.textSubtle }}>
              Current cluster version: <strong>{currentVersion}</strong>
            </div>
          )}
        </div>
        <Button variant="plain" aria-label="Close form" onClick={handleClose} style={{ color: T.textSubtle }}>
          <TimesIcon />
        </Button>
      </div>

      {error && (
        <div style={{ padding: '10px 14px', marginBottom: 16, background: T.dangerBg, borderLeft: `3px solid ${T.danger}`, borderRadius: T.radiusSm, color: T.danger, fontSize: 13 }}>
          {error}
        </div>
      )}

      {/* ── Basic fields: 2-column grid ── */}
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '16px 24px' }}>

        {/* Version */}
        <div>
          {fieldLabel('Target Version', true)}
          {(fetchingVersions || (!cvLoaded && !dynamicVersions)) && <><Spinner size="sm" /> Loading…</>}
          {cvLoaded && !useCustomVersion && (
            <>
              <div style={{ display: 'flex', gap: 6 }}>
                <FormSelect
                  id="version"
                  value={version}
                  onChange={(_e, v) => { if (v === '__custom__') { setUseCustomVersion(true); setVersion(''); } else setVersion(v); }}
                  aria-label="Select target version"
                  isDisabled={fetchingVersions}
                  style={{ flex: 1 }}
                >
                  <FormSelectOption value="" label="Select a version…" isPlaceholder />
                  {currentVersion && <FormSelectOption value={currentVersion} label={`${currentVersion} (current)`} isDisabled />}
                  {dynamicVersions && dynamicVersions.channel === channel ? (
                    <>
                      {dynamicVersions.availableUpdates.length > 0 && (<>
                        <FormSelectOption value="" label="— Available Updates —" isDisabled />
                        {dynamicVersions.availableUpdates.map(u => <FormSelectOption key={u.version} value={u.version} label={u.version} />)}
                      </>)}
                      {dynamicVersions.conditionalUpdates.length > 0 && (<>
                        <FormSelectOption value="" label="— Conditional Updates —" isDisabled />
                        {dynamicVersions.conditionalUpdates.map(u => (
                          <FormSelectOption key={u.version} value={u.version} label={`${u.version}${u.risks?.[0] ? ` — ${u.risks[0]}` : ''}`} />
                        ))}
                      </>)}
                    </>
                  ) : (
                    <>
                      {availableUpdates.length > 0 && (<>
                        <FormSelectOption value="" label="— Available Updates —" isDisabled />
                        {availableUpdates.map(u => <FormSelectOption key={u.version} value={u.version} label={u.version} />)}
                      </>)}
                      {conditionalUpdates.length > 0 && (<>
                        <FormSelectOption value="" label="— Conditional Updates —" isDisabled />
                        {conditionalUpdates.map(u => (
                          <FormSelectOption key={u.release.version} value={u.release.version} label={`${u.release.version}${u.risks?.[0]?.name ? ` — ${u.risks[0].name}` : ''}`} />
                        ))}
                      </>)}
                    </>
                  )}
                  <FormSelectOption value="" label="—" isDisabled />
                  <FormSelectOption value="__custom__" label="Custom version…" />
                </FormSelect>
                {channel && CHANNEL_RE.test(channel) && !useCustomChannel && (
                  <Button variant="plain" onClick={() => fetchAvailableVersions(channel, true)} isDisabled={fetchingVersions} aria-label="Refresh" title="Refresh available versions">
                    <SyncIcon />
                  </Button>
                )}
              </div>
              {helperText(
                versionsFetchError ? `Error: ${versionsFetchError}` :
                dynamicVersions?.channel === channel
                  ? `${dynamicVersions.availableUpdates.length + dynamicVersions.conditionalUpdates.length} available · cached ${new Date(dynamicVersions.cachedAt).toLocaleTimeString()}`
                  : 'Select from available upgrade targets',
                versionsFetchError ? 'error' : 'default'
              )}
            </>
          )}
          {cvLoaded && (cvError || useCustomVersion) && (
            <>
              {cvError && helperText('Could not load versions from CVO — enter manually', 'warning')}
              <TextInput id="version-custom" value={version} onChange={(_e, v) => setVersion(v)} placeholder="e.g. 4.22.22" validated={versionError ? 'error' : 'default'} isRequired />
              {helperText(versionError || <Button variant="link" isInline onClick={() => { setUseCustomVersion(false); setVersion(''); }}>← Back to list</Button>, versionError ? 'error' : 'default')}
            </>
          )}
        </div>

        {/* Channel */}
        <div>
          {fieldLabel('Target Channel', true)}
          {!useCustomChannel ? (
            <>
              <FormSelect id="channel" value={channel} onChange={(_e, v) => { if (v === '__custom__') { setUseCustomChannel(true); setChannel(''); } else setChannel(v); }} aria-label="Select target channel">
                <FormSelectOption value="" label="Select a channel…" isPlaceholder />
                {currentChannel && <FormSelectOption value={currentChannel} label={`${currentChannel} (current)`} />}
                {channelXY && (<>
                  <FormSelectOption value="" label="— Sibling Channels —" isDisabled />
                  {['stable', 'fast', 'candidate'].map(t => { const c = `${t}-${channelXY}`; return c !== currentChannel ? <FormSelectOption key={c} value={c} label={c} /> : null; })}
                </>)}
                <FormSelectOption value="" label="—" isDisabled />
                <FormSelectOption value="__custom__" label="Custom channel…" />
              </FormSelect>
              {helperText(channelError || 'stable · fast · candidate · eus', channelError ? 'error' : 'default')}
            </>
          ) : (
            <>
              <TextInput id="channel-custom" value={channel} onChange={(_e, v) => setChannel(v)} placeholder="e.g. stable-4.22" validated={channelError ? 'error' : 'default'} isRequired />
              {helperText(channelError || <Button variant="link" isInline onClick={() => { setUseCustomChannel(false); setChannel(currentChannel); }}>← Back to list</Button>, channelError ? 'error' : 'default')}
            </>
          )}
        </div>

        {/* Platform */}
        <div>
          {fieldLabel('Platform', true)}
          <FormSelect id="platform" value={platform} onChange={detectedPlatform ? undefined : ((_e, v) => setPlatform(v as 'OSD' | 'ARO'))} isDisabled={!!detectedPlatform} aria-label="Platform type">
            <FormSelectOption value="OSD" label="OpenShift Dedicated (OSD)" />
            <FormSelectOption value="ARO" label="Azure Red Hat OpenShift (ARO)" />
          </FormSelect>
          {detectedPlatform && helperText('Detected from cluster configuration')}
        </div>

        {/* Description */}
        <div>
          {fieldLabel('Description')}
          <TextInput id="description" value={description} onChange={(_e, v) => setDescription(v)} placeholder="e.g. pre-upgrade check, post-failure analysis" />
          {helperText('Optional label stored with this report')}
        </div>

        {/* Overall timeout */}
        <div>
          {fieldLabel('Overall Timeout (seconds)')}
          <TextInput id="overall-timeout" type="number" value={overallTimeout} onChange={(_e, v) => setOverallTimeout(v)} placeholder="0 = no limit" />
          {helperText('Wall-clock deadline for all checks combined')}
        </div>

        {/* Default check timeout */}
        <div>
          {fieldLabel('Default Check Timeout (seconds)')}
          <TextInput id="default-check-timeout" type="number" value={defaultCheckTimeout} onChange={(_e, v) => setDefaultCheckTimeout(v)} placeholder="30 (operator default)" />
          {helperText('Fallback per-check timeout; overrides the operator default of 30 s')}
        </div>
      </div>

      {/* ── Check list ── */}
      <div style={{ marginTop: 20, borderTop: `1px solid ${T.border}`, paddingTop: 16 }}>
        {/* Section header */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 10 }}>
          <span style={{ fontWeight: 700, fontSize: 14 }}>Checks to Run</span>
          {fetchingCatalog && <><Spinner size="sm" /><span style={{ fontSize: 12, color: T.textMuted }}>Loading…</span></>}
          {catalog && (
            <span style={{ fontSize: 12, color: selectedCount === totalChecks ? T.textMuted : T.warning }}>
              {selectedCount}/{totalChecks} selected
            </span>
          )}
          {catalog && selectedCount < totalChecks && (
            <Button variant="link" isInline style={{ fontSize: 12 }} onClick={() => toggleAll(true)}>Select all</Button>
          )}
          {catalog && selectedCount > 0 && selectedCount === totalChecks && (
            <Button variant="link" isInline style={{ fontSize: 12, color: T.textMuted }} onClick={() => toggleAll(false)}>Deselect all</Button>
          )}
          {catalogError && <span style={{ fontSize: 12, color: T.warning }}>Could not load catalog — all checks will run</span>}
        </div>

        {/* Column header row */}
        {catalog && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '4px 8px', fontSize: 11, fontWeight: 600, color: T.textMuted, textTransform: 'uppercase', letterSpacing: '0.05em' }}>
            <span style={{ width: 20, flexShrink: 0 }} />
            <span style={{ width: 20, flexShrink: 0 }} />
            <span style={{ flex: 1 }}>Check</span>
            <span style={{ width: 70, flexShrink: 0, textAlign: 'center' }}>Owner</span>
            <span style={{ width: 100, flexShrink: 0, textAlign: 'right' }}>Timeout (s)</span>
          </div>
        )}

        {/* Phase groups */}
        {catalog && PHASE_ORDER.map(phase => {
          const checks = catalogGroups[phase] ?? [];
          if (checks.length === 0) return null;
          const phaseSelectedCount = checks.filter(e => selectedChecks.includes(e.name)).length;
          const isExpanded = expandedPhases.includes(phase);
          const allPhaseSelected = phaseSelectedCount === checks.length;

          return (
            <div key={phase} style={{ marginBottom: 4, border: `1px solid ${T.border}`, borderRadius: T.radiusSm, overflow: 'hidden' }}>
              {/* Phase header */}
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 8px', background: T.bgSecondary }}>
                <div style={{ width: 20, flexShrink: 0, display: 'flex', alignItems: 'center' }}>
                  <Checkbox
                    id={`phase-${phase}`}
                    isChecked={allPhaseSelected}
                    onChange={(_e, checked) => togglePhase(phase, checked)}
                    aria-label={`Select all ${PHASE_LABELS[phase]} checks`}
                  />
                </div>
                <button
                  type="button"
                  onClick={() => togglePhaseExpand(phase)}
                  style={{ flex: 1, background: 'none', border: 'none', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 6, padding: 0, textAlign: 'left' }}
                >
                  <span style={{ fontWeight: 700, fontSize: 12, textTransform: 'uppercase', letterSpacing: '0.05em', color: T.textSubtle }}>{PHASE_LABELS[phase]}</span>
                  <span style={{ fontSize: 11, color: T.textMuted }}>{phaseSelectedCount}/{checks.length}</span>
                  <span style={{ marginLeft: 'auto', fontSize: 10, color: T.textMuted }}>{isExpanded ? '▲' : '▼'}</span>
                </button>
              </div>

              {/* Check rows */}
              {isExpanded && checks.map((entry, idx) => {
                const isCheckExpanded = expandedChecks.includes(entry.name);
                const isSelected = selectedChecks.includes(entry.name);
                const ownerIsCustomer = entry.owner === 'customer';
                return (
                  <div
                    key={entry.name}
                    style={{
                      borderTop: idx === 0 ? `1px solid ${T.border}` : `1px solid ${T.border}`,
                      opacity: isSelected ? 1 : 0.45,
                      background: T.bgPrimary,
                    }}
                  >
                    {/* Main row */}
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '7px 8px' }}>
                      {/* Expand toggle */}
                      <button
                        type="button"
                        onClick={() => toggleCheckExpand(entry.name)}
                        aria-label={isCheckExpanded ? 'Collapse' : 'Expand'}
                        style={{ width: 20, flexShrink: 0, background: 'none', border: 'none', cursor: 'pointer', color: T.textMuted, padding: 0, fontSize: 10, lineHeight: 1 }}
                      >
                        {isCheckExpanded ? '▼' : '▶'}
                      </button>
                      {/* Checkbox */}
                      <div style={{ width: 20, flexShrink: 0 }}>
                        <Checkbox
                          id={`check-${entry.name}`}
                          isChecked={isSelected}
                          onChange={(_e, checked) => toggleCheck(entry.name, checked)}
                          aria-label={entry.name}
                        />
                      </div>
                      {/* Name */}
                      <span style={{ flex: 1, fontSize: 13, fontWeight: isSelected ? 500 : 400 }}>{entry.name}</span>
                      {/* Owner badge */}
                      <span style={{
                        width: 70, flexShrink: 0, textAlign: 'center',
                        fontSize: 10, padding: '2px 0', borderRadius: 10,
                        background: ownerIsCustomer ? T.warningBg : T.dangerBg,
                        color: ownerIsCustomer ? T.warning : T.textSubtle,
                      }}>
                        {ownerIsCustomer ? 'Admin' : 'Red Hat'}
                      </span>
                      {/* Timeout input */}
                      <div style={{ width: 100, flexShrink: 0, display: 'flex', alignItems: 'center', gap: 4, justifyContent: 'flex-end' }}>
                        <TextInput
                          id={`timeout-${entry.name}`}
                          type="number"
                          value={checkTimeouts[entry.name] ?? ''}
                          onChange={(_e, v) => setCheckTimeouts(prev => ({ ...prev, [entry.name]: v }))}
                          placeholder={String(entry.timeoutSeconds)}
                          aria-label={`Timeout for ${entry.name}`}
                          style={{ width: 68, textAlign: 'right' }}
                        />
                        <span style={{ fontSize: 11, color: T.textMuted, whiteSpace: 'nowrap' }}>s</span>
                      </div>
                    </div>
                    {/* Description row */}
                    {isCheckExpanded && (
                      <div style={{ padding: '0 8px 10px 48px', fontSize: 13, color: T.textSubtle, lineHeight: 1.6 }}>
                        {entry.description}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          );
        })}
      </div>

      {/* ── Actions ── */}
      <div style={{ marginTop: 20, display: 'flex', gap: 12, alignItems: 'center' }}>
        <Button variant="primary" isLoading={submitting} isDisabled={!canSubmit} onClick={handleSubmit}>
          {submitting ? 'Starting…' : catalog && selectedCount < totalChecks
            ? `Run ${selectedCount} Check${selectedCount !== 1 ? 's' : ''}`
            : 'Run Diagnostics'}
        </Button>
        <Button variant="link" onClick={handleClose} isDisabled={submitting}>Cancel</Button>
        {catalog && selectedCount < totalChecks && (
          <span style={{ fontSize: 12, color: T.warning, marginLeft: 'auto' }}>
            {totalChecks - selectedCount} check{totalChecks - selectedCount !== 1 ? 's' : ''} will be skipped
          </span>
        )}
      </div>
    </div>
  );
};
