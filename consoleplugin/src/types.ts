import type { K8sResourceCommon } from '@openshift-console/dynamic-plugin-sdk';

export type CheckResult = 'Passed' | 'Warning' | 'Failed' | 'Error' | 'Skipped' | 'TimedOut' | 'Unknown';
export type CheckOwner = 'customer' | 'service-team';
export type CheckPhase = 'pre-checks' | 'control-plane' | 'operators' | 'worker-upgrade';
export type FindingSeverity = 'critical' | 'high' | 'medium' | 'low';

export interface ResourceReference {
  kind: string;
  namespace?: string;
  name: string;
  apiVersion?: string;
}

/**
 * StructuredFinding — field reference (mirrors api/v1alpha1/upgradediagscheck_types.go)
 *
 * Field            Type               UI rendering                               When set by backend
 * ───────────────  ─────────────────  ─────────────────────────────────────────  ───────────────────────────────────────
 * message          string (required)  Main finding text in the finding card      Always
 * severity         FindingSeverity    Color-coded badge left of the message      Actionable findings
 *                                       critical/high → red                      (omitted on pure info rows)
 *                                       medium        → yellow
 *                                       low           → blue
 * isBlocking       boolean            (not currently rendered)                   Single finding is a hard blocker
 * owner            CheckOwner         Owner pill in the finding card             Per-finding ownership differs from check
 *                                       customer      → yellow "Admin action…"
 *                                       service-team  → blue  "OpenShift…"
 * ownerLabel       string             Override text for the owner pill           Custom owner label text
 * action           string             Italicised "⚑ …" line below the message   Per-finding remediation step
 * resources        ResourceReference[]  Monospace resource chip (kind/ns/name)   Finding tied to a specific k8s object
 * documentationURL string             (reserved — not yet rendered)              SOP or docs URL
 * metadata         Record<string,str> Not rendered — available in raw JSON       Programmatic context (tier, gracePeriod…)
 *
 * Backend builder: NewFinding(msg).WithSeverity(...).WithOwner(...).Build()  (finding_builders.go)
 * Simple rows with message only: Infos([]string{...})  (check_helpers.go)
 */
export interface StructuredFinding {
  message: string;
  severity?: FindingSeverity;
  isBlocking?: boolean;
  owner?: CheckOwner;
  ownerLabel?: string;
  action?: string;
  resources?: ResourceReference[];
  documentationURL?: string;
  metadata?: Record<string, string>;
}

export interface DiagsCheckResult {
  name: string;
  description?: string;
  result: CheckResult;
  isBlocking: boolean;
  owner?: CheckOwner;
  ownerLabel?: string;
  action?: string;
  checkPhase?: CheckPhase;
  timeoutSeconds: number;
  startedAt?: string;
  completedAt?: string;
  summary?: string;
  error?: string;
  maxSeverity?: FindingSeverity;
  findings?: StructuredFinding[];
  labels?: Record<string, string>;
}

export interface UpgradeDiagsCheckStatus {
  clusterInfraName?: string;
  apiServerURL?: string;
  targetMatchesCurrent?: boolean;
  startedAt?: string;
  completedAt?: string;
  overallResult?: CheckResult;
  checksPassed?: number;
  checksWarned?: number;
  checksFailed?: number;
  checksErrored?: number;
  checksSkipped?: number;
  checks?: DiagsCheckResult[];
}

export interface UpgradeDiagsCheck extends K8sResourceCommon {
  spec: {
    desired: { version: string; channel: string };
    type: 'OSD' | 'ARO';
    checks?: string[];
  };
  status?: UpgradeDiagsCheckStatus;
}

export interface CatalogEntry {
  name: string;
  description: string;
  owner: CheckOwner;
  checkPhase: CheckPhase;
  timeoutSeconds?: number;
  labels?: Record<string, string>;
}

export interface UpgradeHistoryEntry {
  version: string;
  fromVersion?: string;
  state: string;           // "Completed" | "Partial"
  startedAt?: string;
  completedAt?: string;
  elapsedSeconds?: number;
  message?: string;        // AcceptedRisks, if any
}

export interface UpgradeHistoryResponse {
  currentVersion: string;
  currentChannel: string;
  history: UpgradeHistoryEntry[];
  total: number;
}
