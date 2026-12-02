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
