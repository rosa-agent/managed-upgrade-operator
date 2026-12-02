import * as React from 'react';
import {
  Button, Checkbox, Form, FormGroup, FormSelect, FormSelectOption,
  FormHelperText, HelperText, HelperTextItem, TextInput, Spinner,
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
  const [selectedChecks, setSelectedChecks] = React.useState<Set<string>>(new Set());
  const [showCheckCatalog, setShowCheckCatalog] = React.useState(false);
  const [expandedPhases, setExpandedPhases] = React.useState<Set<string>>(new Set());
  const [expandedChecks, setExpandedChecks] = React.useState<Set<string>>(new Set());

  // ── Timing options ──
  const [showTimingOptions, setShowTimingOptions]   = React.useState(false);
  const [overallTimeout, setOverallTimeout]         = React.useState('');
  const [defaultCheckTimeout, setDefaultCheckTimeout] = React.useState('');
  const [showPerCheckTimeouts, setShowPerCheckTimeouts] = React.useState(false);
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
      .then((entries: CatalogEntry[]) => {
        setCatalog(entries);
        setSelectedChecks(new Set(entries.map(e => e.name)));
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
    setSelectedChecks(prev => {
      const next = new Set(prev);
      checked ? next.add(name) : next.delete(name);
      return next;
    });
  };

  const togglePhase = (phase: string, checked: boolean) => {
    const names = (catalog ?? []).filter(e => e.checkPhase === phase).map(e => e.name);
    setSelectedChecks(prev => {
      const next = new Set(prev);
      names.forEach(n => checked ? next.add(n) : next.delete(n));
      return next;
    });
  };

  const toggleAll = (checked: boolean) => {
    setSelectedChecks(checked ? new Set((catalog ?? []).map(e => e.name)) : new Set());
  };

  const togglePhaseExpand = (phase: string) => {
    setExpandedPhases(prev => {
      const next = new Set(prev);
      next.has(phase) ? next.delete(phase) : next.add(phase);
      return next;
    });
  };

  const toggleCheckExpand = (name: string) => {
    setExpandedChecks(prev => {
      const next = new Set(prev);
      next.has(name) ? next.delete(name) : next.add(name);
      return next;
    });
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
    setShowCheckCatalog(false);
    setShowTimingOptions(false);
    setShowPerCheckTimeouts(false);
    setOverallTimeout('');
    setDefaultCheckTimeout('');
    setCheckTimeouts({});
    setExpandedChecks(new Set());
    // Reset selection to all-selected (re-use cached catalog)
    if (catalog) setSelectedChecks(new Set(catalog.map(e => e.name)));
  };

  const handleClose = () => { resetForm(); onClose(); };

  // ── Submit ──
  const handleSubmit = async () => {
    setSubmitting(true);
    setError(null);
    try {
      const allNames = (catalog ?? []).map(e => e.name);
      const isAllSelected = catalog === null || allNames.every(n => selectedChecks.has(n));

      const body: Record<string, unknown> = {
        targetVersion: version,
        targetChannel: channel,
        platform,
        ...(description ? { description } : {}),
      };

      if (!isAllSelected) {
        const skipped = allNames.filter(n => !selectedChecks.has(n));
        if (skipped.length > 0) body.checksToSkip = skipped;
      }

      const ovt = parseInt(overallTimeout, 10);
      if (!isNaN(ovt) && ovt > 0) body.overallTimeoutSeconds = ovt;

      const dct = parseInt(defaultCheckTimeout, 10);
      if (!isNaN(dct) && dct > 0) body.defaultCheckTimeoutSeconds = dct;

      const timeoutOverrides: Record<string, number> = {};
      for (const [name, val] of Object.entries(checkTimeouts)) {
        const n = parseInt(val, 10);
        if (!isNaN(n) && n > 0 && selectedChecks.has(name)) timeoutOverrides[name] = n;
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
  const selectedCount = selectedChecks.size;

  // ── Render ──
  return (
    <div style={{
      marginTop: 16,
      padding: '20px 24px',
      border: `1px solid ${T.border}`,
      borderRadius: T.radiusLg,
      background: T.bgSecondary,
      boxShadow: T.shadow,
    }}>
      {/* Header */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 20 }}>
        <div>
          <div style={{ fontWeight: 700, fontSize: 18 }}>
            {initialValues ? 'Re-run Diagnostics' : 'Run Diagnostics'}
          </div>
          {currentVersion && (
            <div style={{ marginTop: 4, fontSize: 13, color: T.textSubtle }}>
              Current cluster version: <strong style={{ color: T.textSubtle }}>{currentVersion}</strong>
            </div>
          )}
        </div>
        <Button variant="plain" aria-label="Close form" onClick={handleClose} style={{ color: T.textSubtle }}>
          <TimesIcon />
        </Button>
      </div>

      {/* Error message */}
      {error && (
        <div style={{
          padding: '10px 14px', marginBottom: 16,
          background: T.dangerBg,
          borderLeft: `3px solid ${T.danger}`,
          borderRadius: T.radiusSm, color: T.danger, fontSize: 13,
        }}>
          {error}
        </div>
      )}

      <Form>
        {/* ── Version ── */}
        <FormGroup label="Target Version" isRequired fieldId="version">
          {(fetchingVersions || (!cvLoaded && !dynamicVersions)) && (
            <><Spinner size="sm" /> Loading available versions…</>
          )}

          {cvLoaded && !useCustomVersion && (
            <>
              <div style={{ display: 'flex', gap: 8, alignItems: 'flex-start' }}>
                <div style={{ flex: 1 }}>
                  <FormSelect
                    id="version"
                    value={version}
                    onChange={(_e, v) => {
                      if (v === '__custom__') { setUseCustomVersion(true); setVersion(''); }
                      else setVersion(v);
                    }}
                    aria-label="Select target version"
                    isDisabled={fetchingVersions}
                  >
                    <FormSelectOption value="" label="Select a version…" isPlaceholder />
                    {currentVersion && (
                      <FormSelectOption value={currentVersion} label={`${currentVersion} (current)`} isDisabled />
                    )}
                    {dynamicVersions && dynamicVersions.channel === channel ? (
                      <>
                        {dynamicVersions.availableUpdates.length > 0 && (
                          <>
                            <FormSelectOption value="" label="— Available Updates —" isDisabled />
                            {dynamicVersions.availableUpdates.map(u => (
                              <FormSelectOption key={u.version} value={u.version} label={u.version} />
                            ))}
                          </>
                        )}
                        {dynamicVersions.conditionalUpdates.length > 0 && (
                          <>
                            <FormSelectOption value="" label="— Conditional Updates —" isDisabled />
                            {dynamicVersions.conditionalUpdates.map(u => (
                              <FormSelectOption
                                key={u.version}
                                value={u.version}
                                label={`${u.version}${u.risks && u.risks.length > 0 ? ` — ${u.risks[0]}` : ''}`}
                              />
                            ))}
                          </>
                        )}
                      </>
                    ) : (
                      <>
                        {availableUpdates.length > 0 && (
                          <>
                            <FormSelectOption value="" label="— Available Updates —" isDisabled />
                            {availableUpdates.map(u => (
                              <FormSelectOption key={u.version} value={u.version} label={u.version} />
                            ))}
                          </>
                        )}
                        {conditionalUpdates.length > 0 && (
                          <>
                            <FormSelectOption value="" label="— Conditional Updates —" isDisabled />
                            {conditionalUpdates.map(u => (
                              <FormSelectOption
                                key={u.release.version}
                                value={u.release.version}
                                label={`${u.release.version}${u.risks?.[0]?.name ? ` — ${u.risks[0].name}` : ''}`}
                              />
                            ))}
                          </>
                        )}
                      </>
                    )}
                    <FormSelectOption value="" label="—" isDisabled />
                    <FormSelectOption value="__custom__" label="Custom version…" />
                  </FormSelect>
                </div>

                {channel && CHANNEL_RE.test(channel) && !useCustomChannel && (
                  <Button
                    variant="secondary"
                    onClick={() => fetchAvailableVersions(channel, true)}
                    isDisabled={fetchingVersions}
                    icon={<SyncIcon />}
                    aria-label="Refresh available versions"
                  >
                    {fetchingVersions ? 'Refreshing...' : 'Refresh'}
                  </Button>
                )}
              </div>

              <FormHelperText>
                <HelperText><HelperTextItem variant={versionsFetchError ? 'error' : 'default'}>
                  {versionsFetchError ? (
                    `Error: ${versionsFetchError}`
                  ) : dynamicVersions && dynamicVersions.channel === channel ? (
                    <>
                      Versions for <strong>{dynamicVersions.channel}</strong>
                      {' · '}
                      {dynamicVersions.availableUpdates.length + dynamicVersions.conditionalUpdates.length === 0 ? (
                        'No updates available'
                      ) : (
                        `${dynamicVersions.availableUpdates.length + dynamicVersions.conditionalUpdates.length} available`
                      )}
                      {' · '}
                      Cached {new Date(dynamicVersions.cachedAt).toLocaleTimeString()}
                    </>
                  ) : availableUpdates.length === 0 && conditionalUpdates.length === 0 && currentVersion ? (
                    'No updates available from CVO — use "Custom version…" to test any target.'
                  ) : (
                    'Select from available upgrade targets, or enter a custom version.'
                  )}
                </HelperTextItem></HelperText>
              </FormHelperText>
            </>
          )}

          {cvLoaded && (cvError || useCustomVersion) && (
            <>
              {cvError && (
                <div style={{ padding: '8px 12px', marginBottom: 8, background: T.warningBg, borderLeft: `3px solid ${T.warning}`, borderRadius: T.radiusSm, fontSize: 13, color: T.warning }}>
                  Unable to load available versions — enter manually
                </div>
              )}
              <TextInput
                id="version-custom"
                value={version}
                onChange={(_e, v) => setVersion(v)}
                placeholder="e.g. 4.22.22"
                validated={versionError ? 'error' : 'default'}
                isRequired
              />
              <FormHelperText>
                <HelperText>
                  <HelperTextItem variant={versionError ? 'error' : 'default'}>
                    {versionError || (
                      useCustomVersion
                        ? <Button variant="link" isInline onClick={() => { setUseCustomVersion(false); setVersion(''); }}>← Back to version list</Button>
                        : 'Enter the target version in X.Y.Z format'
                    )}
                  </HelperTextItem>
                </HelperText>
              </FormHelperText>
            </>
          )}
        </FormGroup>

        {/* ── Channel ── */}
        <FormGroup label="Target Channel" isRequired fieldId="channel">
          {!useCustomChannel ? (
            <>
              <FormSelect
                id="channel"
                value={channel}
                onChange={(_e, v) => {
                  if (v === '__custom__') { setUseCustomChannel(true); setChannel(''); }
                  else setChannel(v);
                }}
                aria-label="Select target channel"
              >
                <FormSelectOption value="" label="Select a channel…" isPlaceholder />
                {currentChannel && (
                  <FormSelectOption value={currentChannel} label={`${currentChannel} (current)`} />
                )}
                {channelXY && (
                  <>
                    <FormSelectOption value="" label="— Sibling Channels —" isDisabled />
                    {['stable', 'fast', 'candidate'].map(t => {
                      const c = `${t}-${channelXY}`;
                      return c !== currentChannel
                        ? <FormSelectOption key={c} value={c} label={c} />
                        : null;
                    })}
                  </>
                )}
                <FormSelectOption value="" label="—" isDisabled />
                <FormSelectOption value="__custom__" label="Custom channel…" />
              </FormSelect>
              <FormHelperText>
                <HelperText>
                  <HelperTextItem variant={channelError ? 'error' : 'default'}>
                    {channelError || 'stable (production), fast (early access), candidate (pre-release)'}
                  </HelperTextItem>
                </HelperText>
              </FormHelperText>
            </>
          ) : (
            <>
              <TextInput
                id="channel-custom"
                value={channel}
                onChange={(_e, v) => setChannel(v)}
                placeholder="e.g. stable-4.22"
                validated={channelError ? 'error' : 'default'}
                isRequired
              />
              <FormHelperText>
                <HelperText>
                  <HelperTextItem variant={channelError ? 'error' : 'default'}>
                    {channelError || (
                      <Button variant="link" isInline onClick={() => { setUseCustomChannel(false); setChannel(currentChannel); }}>← Back to channel list</Button>
                    )}
                  </HelperTextItem>
                </HelperText>
              </FormHelperText>
            </>
          )}
        </FormGroup>

        {/* ── Platform ── */}
        <FormGroup label="Platform" isRequired fieldId="platform">
          <FormSelect
            id="platform"
            value={platform}
            onChange={detectedPlatform ? undefined : ((_e, v) => setPlatform(v as 'OSD' | 'ARO'))}
            isDisabled={!!detectedPlatform}
            aria-label="Platform type"
          >
            <FormSelectOption value="OSD" label="OpenShift Dedicated (OSD)" />
            <FormSelectOption value="ARO" label="Azure Red Hat OpenShift (ARO)" />
          </FormSelect>
          {detectedPlatform && (
            <FormHelperText>
              <HelperText><HelperTextItem>Detected from cluster configuration</HelperTextItem></HelperText>
            </FormHelperText>
          )}
        </FormGroup>

        {/* ── Description (optional) ── */}
        <FormGroup label="Description" fieldId="description">
          <TextInput
            id="description"
            value={description}
            onChange={(_e, v) => setDescription(v)}
            placeholder="e.g. Pre-upgrade planning, in-progress upgrade diagnosis, post-failure analysis"
          />
          <FormHelperText>
            <HelperText><HelperTextItem>Optional label stored with this report — useful for identifying its purpose later</HelperTextItem></HelperText>
          </FormHelperText>
        </FormGroup>

        {/* ── Timing Options ── */}
        <div style={{ borderTop: `1px solid ${T.border}`, paddingTop: 16, marginTop: 4 }}>
          <button
            type="button"
            onClick={() => setShowTimingOptions(v => !v)}
            style={{ background: 'none', border: 'none', cursor: 'pointer', padding: 0, display: 'flex', alignItems: 'center', gap: 8, fontSize: 14, color: T.textSubtle }}
          >
            <span style={{ fontSize: 11 }}>{showTimingOptions ? '▼' : '▶'}</span>
            <span style={{ fontWeight: 600 }}>Timeout Options</span>
            {!showTimingOptions && (overallTimeout || defaultCheckTimeout || Object.values(checkTimeouts).some(v => v)) && (
              <span style={{ fontSize: 12, color: T.warning }}>· customized</span>
            )}
          </button>

          {showTimingOptions && (
            <div style={{ marginTop: 12, display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px 24px' }}>
              <FormGroup label="Overall Timeout (seconds)" fieldId="overall-timeout">
                <TextInput
                  id="overall-timeout"
                  type="number"
                  value={overallTimeout}
                  onChange={(_e, v) => setOverallTimeout(v)}
                  placeholder="0 = no limit"
                />
                <FormHelperText>
                  <HelperText><HelperTextItem>Wall-clock limit for all checks combined. Checks not yet started are recorded as TimedOut.</HelperTextItem></HelperText>
                </FormHelperText>
              </FormGroup>

              <FormGroup label="Default Check Timeout (seconds)" fieldId="default-check-timeout">
                <TextInput
                  id="default-check-timeout"
                  type="number"
                  value={defaultCheckTimeout}
                  onChange={(_e, v) => setDefaultCheckTimeout(v)}
                  placeholder="30 (operator default)"
                />
                <FormHelperText>
                  <HelperText><HelperTextItem>Per-check timeout fallback for checks that do not declare their own. Overrides the operator default of 30s.</HelperTextItem></HelperText>
                </FormHelperText>
              </FormGroup>

              {/* Per-check timeout overrides */}
              {catalog && catalog.length > 0 && (
                <div style={{ gridColumn: '1 / -1' }}>
                  <button
                    type="button"
                    onClick={() => setShowPerCheckTimeouts(v => !v)}
                    style={{ background: 'none', border: 'none', cursor: 'pointer', padding: 0, display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, color: T.textSubtle }}
                  >
                    <span style={{ fontSize: 10 }}>{showPerCheckTimeouts ? '▼' : '▶'}</span>
                    Per-check timeout overrides
                    {showPerCheckTimeouts && <span style={{ fontSize: 11, color: T.textMuted }}> — highest priority; enforced when set</span>}
                  </button>

                  {showPerCheckTimeouts && (
                    <div style={{ marginTop: 10, display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))', gap: '8px 16px' }}>
                      {catalog.filter(e => selectedChecks.has(e.name)).map(entry => (
                        <div key={entry.name} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                          <span style={{ fontSize: 13, flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={entry.name}>
                            {entry.name}
                          </span>
                          <TextInput
                            id={`timeout-${entry.name}`}
                            type="number"
                            value={checkTimeouts[entry.name] ?? ''}
                            onChange={(_e, v) => setCheckTimeouts(prev => ({ ...prev, [entry.name]: v }))}
                            placeholder={String(entry.timeoutSeconds)}
                            aria-label={`Timeout for ${entry.name}`}
                            style={{ width: 80 }}
                          />
                          <span style={{ fontSize: 11, color: T.textMuted }}>s</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        {/* ── Check Selection ── */}
        <div style={{ borderTop: `1px solid ${T.border}`, paddingTop: 16, marginTop: 4 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <button
              type="button"
              onClick={() => setShowCheckCatalog(v => !v)}
              style={{ background: 'none', border: 'none', cursor: 'pointer', padding: 0, display: 'flex', alignItems: 'center', gap: 8, fontSize: 14, color: T.textSubtle }}
            >
              <span style={{ fontSize: 11 }}>{showCheckCatalog ? '▼' : '▶'}</span>
              <span style={{ fontWeight: 600 }}>Check Selection</span>
            </button>

            {/* Summary badge */}
            <span style={{ fontSize: 12, color: T.textMuted }}>
              {fetchingCatalog ? (
                <><Spinner size="sm" /> Loading checks…</>
              ) : catalogError ? (
                <span style={{ color: T.warning }}>Could not load catalog — all checks will run</span>
              ) : catalog ? (
                selectedCount === totalChecks
                  ? <span style={{ color: T.success }}>All {totalChecks} checks selected</span>
                  : <span style={{ color: T.warning }}>{selectedCount} of {totalChecks} checks selected</span>
              ) : null}
            </span>
          </div>

          {showCheckCatalog && (
            <div style={{ marginTop: 12 }}>
              {catalogError && (
                <div style={{ padding: '10px 14px', marginBottom: 12, background: T.warningBg, borderLeft: `3px solid ${T.warning}`, borderRadius: T.radiusSm, fontSize: 13, color: T.warning }}>
                  {catalogError} — all checks will run. The catalog is used only for selective execution.
                </div>
              )}

              {fetchingCatalog && (
                <div style={{ padding: '12px', textAlign: 'center', color: T.textMuted }}>
                  <Spinner size="md" /> Loading check catalog…
                </div>
              )}

              {catalog && (
                <>
                  {/* Global select-all row */}
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '8px 12px', background: T.bgSecondary, borderRadius: T.radiusSm, marginBottom: 8 }}>
                    <Checkbox
                      id="select-all-checks"
                      label={<span style={{ fontWeight: 600 }}>All Checks ({selectedCount}/{totalChecks})</span>}
                      isChecked={selectedCount === totalChecks}
                      onChange={(_e, checked) => toggleAll(checked)}
                    />
                    {selectedCount < totalChecks && (
                      <Button variant="link" isInline style={{ fontSize: 12 }} onClick={() => toggleAll(true)}>
                        Select all
                      </Button>
                    )}
                  </div>

                  {/* Phase groups */}
                  {PHASE_ORDER.map(phase => {
                    const checks = catalogGroups[phase] ?? [];
                    if (checks.length === 0) return null;
                    const phaseSelectedCount = checks.filter(e => selectedChecks.has(e.name)).length;
                    const isExpanded = expandedPhases.has(phase);
                    const allPhaseSelected = phaseSelectedCount === checks.length;

                    return (
                      <div key={phase} style={{ marginBottom: 6, border: `1px solid ${T.border}`, borderRadius: T.radiusSm, overflow: 'hidden' }}>
                        {/* Phase header */}
                        <div style={{ display: 'flex', alignItems: 'center', padding: '8px 12px', background: T.bgSecondary, gap: 8 }}>
                          <div onClick={e => e.stopPropagation()} style={{ display: 'flex', alignItems: 'center' }}>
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
                            style={{ flex: 1, background: 'none', border: 'none', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 8, padding: 0, textAlign: 'left' }}
                          >
                            <span style={{ fontWeight: 600, fontSize: 13 }}>{PHASE_LABELS[phase]}</span>
                            <span style={{ fontSize: 11, color: T.textMuted }}>
                              {phaseSelectedCount}/{checks.length}
                            </span>
                            <span style={{ marginLeft: 'auto', fontSize: 11, color: T.textMuted }}>{isExpanded ? '▲' : '▼'}</span>
                          </button>
                        </div>

                        {/* Check rows */}
                        {isExpanded && (
                          <div style={{ background: T.bgPrimary }}>
                            {checks.map((entry, idx) => {
                              const isCheckExpanded = expandedChecks.has(entry.name);
                              const isSelected = selectedChecks.has(entry.name);
                              return (
                                <div
                                  key={entry.name}
                                  style={{
                                    padding: '8px 12px 8px 20px',
                                    borderTop: idx > 0 ? `1px solid ${T.border}` : undefined,
                                    opacity: isSelected ? 1 : 0.5,
                                  }}
                                >
                                  <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8 }}>
                                    <Checkbox
                                      id={`check-${entry.name}`}
                                      isChecked={isSelected}
                                      onChange={(_e, checked) => toggleCheck(entry.name, checked)}
                                      aria-label={entry.name}
                                    />
                                    <div style={{ flex: 1 }}>
                                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                                        <span style={{ fontWeight: 500, fontSize: 13 }}>{entry.name}</span>
                                        <span style={{
                                          fontSize: 10, padding: '1px 6px', borderRadius: 10,
                                          background: entry.owner === 'customer' ? 'var(--pf-t--global--background--color--status--warning--default)' : 'var(--pf-t--global--background--color--status--info--default)',
                                          color: entry.owner === 'customer' ? T.warning : 'var(--pf-t--global--color--status--info--default)',
                                        }}>
                                          {entry.owner === 'customer' ? 'Admin' : 'Red Hat'}
                                        </span>
                                        <span style={{ fontSize: 11, color: T.textMuted }}>{entry.timeoutSeconds}s default</span>
                                        {checkTimeouts[entry.name] && parseInt(checkTimeouts[entry.name], 10) > 0 && (
                                          <span style={{ fontSize: 11, color: T.warning }}>→ {checkTimeouts[entry.name]}s override</span>
                                        )}
                                      </div>
                                      <button
                                        type="button"
                                        onClick={() => toggleCheckExpand(entry.name)}
                                        style={{ background: 'none', border: 'none', cursor: 'pointer', padding: 0, fontSize: 12, color: T.textMuted, marginTop: 2 }}
                                      >
                                        {isCheckExpanded ? '▲ Hide description' : '▶ Show description'}
                                      </button>
                                      {isCheckExpanded && (
                                        <div style={{ marginTop: 6, fontSize: 13, color: T.textSubtle, lineHeight: 1.5, maxWidth: 560 }}>
                                          {entry.description}
                                        </div>
                                      )}
                                    </div>
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </>
              )}
            </div>
          )}
        </div>
      </Form>

      {/* Actions */}
      <div style={{ marginTop: 24, display: 'flex', gap: 12, alignItems: 'center' }}>
        <Button variant="primary" isLoading={submitting} isDisabled={!canSubmit} onClick={handleSubmit} style={{ borderRadius: T.radiusSm }}>
          {submitting ? 'Starting…' : selectedCount < totalChecks && catalog
            ? `Run ${selectedCount} Check${selectedCount !== 1 ? 's' : ''}`
            : 'Run Diagnostics'}
        </Button>
        <Button variant="link" onClick={handleClose} isDisabled={submitting}>
          Cancel
        </Button>
        {!fetchingCatalog && catalog && selectedCount < totalChecks && (
          <span style={{ fontSize: 12, color: T.warning, marginLeft: 'auto' }}>
            {totalChecks - selectedCount} check{totalChecks - selectedCount !== 1 ? 's' : ''} will be skipped
          </span>
        )}
      </div>
    </div>
  );
};
