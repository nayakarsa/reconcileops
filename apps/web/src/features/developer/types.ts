export type AutomationStepKind =
  | "TRIGGER"
  | "VALIDATE"
  | "TRANSFORM"
  | "ACTION"
  | "CONDITION";

export type AutomationFlowStatus =
  | "DRAFT"
  | "PENDING_APPROVAL"
  | "ACTIVE"
  | "NEEDS_ATTENTION"
  | "PAUSED";

export interface AutomationFlowStep {
  id: string;
  kind: AutomationStepKind;
  title: string;
  subtitle: string;
  config?: Record<string, unknown>;
  branches?: Array<{ label: string; target: string }>;
}

export interface AutomationFlowTestStepResult {
  stepId: string;
  title: string;
  status: "PASSED" | "SKIPPED" | "BRANCHED";
  summary: string;
}

export interface AutomationFlowTestRun {
  ranAt: string;
  durationMs: number;
  recordCount: number;
  passedSteps: number;
  totalSteps: number;
  finalOutcome: string;
  stepResults: AutomationFlowTestStepResult[];
}

export interface AutomationFlowRecord {
  id: string;
  name: string;
  trigger: string;
  status: AutomationFlowStatus;
  subtitle?: string;
  runs7d: number;
  successRate: number | null;
  editedBy: string;
  updatedAt: string;
  steps: AutomationFlowStep[];
  lastTestRun?: AutomationFlowTestRun;
  submittedAt?: string;
  submittedBy?: string;
}

export interface AutomationFlowTemplate {
  id: string;
  name: string;
  description: string;
  trigger: string;
  domain: string;
  steps: AutomationFlowStep[];
}

export interface DeveloperFlowsResponse {
  flows: AutomationFlowRecord[];
  templates: AutomationFlowTemplate[];
}

export type DevTab = "sandbox" | "flows" | "apps" | "webhooks";

export interface StepCatalogItem {
  id: string;
  category: "NOTIFY" | "LOGIC" | "RECONCILE";
  kind: AutomationStepKind;
  title: string;
  subtitle: string;
  description: string;
}
